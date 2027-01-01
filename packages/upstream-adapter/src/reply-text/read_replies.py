"""Gets the text of replies out of a person's mailbox. It only looks, and never changes anything there.

Upstream reads the replies and keeps only the id of each mail. This looks those mails up again, by their
ids, and gives the text of one only when the mail itself names a request: in its subject, by the letter that
it answers, or, marked as `only-in-text`, in the text that a person sees. Mail about something else is never
given out. Which mail that is, and what the id of a
mail is, goes by the rules of upstream (inbound.py, `match_header`, `read_message` and `inbox`), and a live
test compares the two. See docs/upstream/versioning.md for what to look at in a new release.

The app starts it through sandbox/launcher.py. It gets the settings for reading as upstream does, in its
environment, and the question as JSON on its standard input:

    {"mails": ["<1@broker.example.org>"], "seconds": 240, "each": 10,
     "requests": [{"ref": "req-1a2b3c4d", "letters": ["<2@example.org>"], "sent": 1767139200}]}

Without "mails" it only signs in, opens the folders and leaves.

It prints one line of JSON for each mail, and one at the end that says how far it got. Everything in a mail
comes from strangers, and what the server says can hold an address. So requests and mails are named by
their place in the question, an error has no words of anybody, and the app checks all of it again.
"""

import base64
import contextlib
import email
import email.policy
import email.utils
import hashlib
import html
import html.parser
import imaplib
import json
import os
import re
import resource
import signal
import ssl
import sys
import time
import unicodedata

# How long the server gets to say goodbye. The answer is printed by then.
SECONDS_TO_LEAVE = 5
# How long the server may be silent.
SECONDS_OF_SILENCE = 60
# What this process may use. An ordinary mail needs a tenth of it.
MOST_MEMORY = 768 * 1024 * 1024

# What a server may answer to one command, beside a mail.
MOST_ANSWER = 4 * 1024 * 1024
# So much of a mail is read. Its text comes before its attachments.
MOST_OF_A_MAIL = 2 * 1024 * 1024
# Mail servers let through about 100 KB. Longer ones only cost time.
MOST_HEADERS = 128 * 1024
# So much of the few lines that say what a mail is.
MOST_LINES = 16 * 1024
# As much as upstream reads of a reply.
MOST_TEXT = 100_000
MOST_LINE = 1_000
# All texts of one run together.
MOST_IN_ALL = 12_000_000
# An honest line of a mail is not longer.
MOST_ID = 900
MOST_WITH_ONE_ID = 20
# For mail without an id, the newest ones since the first letter.
MOST_LOOKED_THROUGH = 20_000
MOST_WITHOUT_ID = 200
AT_ONCE = 200
MOST_FOLDERS = 50

REFERENCE = re.compile(r'req-[0-9a-f]{8}')
HASH = re.compile(r'sha256:[0-9a-f]{64}')
# What a mail server says when the login may be right (gateway/failures.ts reads the same words).
NOT_NOW = re.compile(
    r'\[(?:UNAVAILABLE|LIMIT|INUSE|SERVERBUG|CONTACTADMIN)\]|too many|temporar|try again', re.I
)


class TooSlow(BaseException):
    """The time for all is over. Not an `Exception`, so that no library goes on after it."""


class TooHard(BaseException):
    """The time for taking one mail apart is over. As `TooSlow`."""


class TooMuch(BaseException):
    """The server says more than it was asked. As `TooSlow`."""


class Full(Exception):
    """There is more text than one run may bring."""


class NotOffered(Exception):
    """The server offers no encryption, or no way to sign in."""


class LoginRefused(Exception):
    def __init__(self, for_now):
        super().__init__()
        self.for_now = for_now


# Time ---------------------------------------------------------------------------------------------


class Alarm:
    """Ends the run after so many seconds, and the work on one mail after fewer."""

    def __init__(self, seconds):
        self.end = time.monotonic() + seconds
        self.is_over = False
        signal.signal(signal.SIGALRM, self.ring)
        self.wait_for_end()

    def wait_for_end(self):
        if not self.is_over:
            signal.setitimer(signal.ITIMER_REAL, max(self.end - time.monotonic(), 0.001))

    def ring(self, *_):
        if time.monotonic() < self.end - 0.01:
            raise TooHard
        self.is_over = True
        raise TooSlow

    @contextlib.contextmanager
    def at_most(self, seconds):
        signal.setitimer(signal.ITIMER_REAL, max(min(seconds, self.end - time.monotonic()), 0.001))
        try:
            yield
        finally:
            self.wait_for_end()


# The mail server ----------------------------------------------------------------------------------


class Counted:
    """What the server says, up to a limit for each command. imaplib takes texts of any length."""

    left = MOST_ANSWER

    def read(self, size):
        self.count(size)
        return super().read(size)

    def readline(self):
        try:
            line = super().readline()
        except imaplib.IMAP4.error:
            raise TooMuch from None  # A line that is too long, and its rest would come as the next answer.
        self.count(len(line))
        return line

    def count(self, size):
        self.left -= size
        if self.left < 0:
            raise TooMuch


class Plain(Counted, imaplib.IMAP4):
    """Encrypted right after the greeting, with STARTTLS."""


class Encrypted(Counted, imaplib.IMAP4_SSL):
    """Encrypted from the start."""


def connect():
    settings = os.environ
    host = settings['FDB_IMAP_HOST'].removeprefix('[').removesuffix(']')
    port = int(settings['FDB_IMAP_PORT'])
    context = ssl.create_default_context()
    context.load_verify_locations(cafile=settings['FDB_MAIL_CA_FILE'])
    if settings['FDB_IMAP_SECURITY'] == 'ssl':
        return Encrypted(host, port, ssl_context=context, timeout=SECONDS_OF_SILENCE)
    box = Plain(host, port, timeout=SECONDS_OF_SILENCE)
    if 'STARTTLS' not in box.capabilities or box.state != 'NONAUTH':
        raise NotOffered
    try:
        box.starttls(ssl_context=context)
    except imaplib.IMAP4.abort:
        raise
    except imaplib.IMAP4.error:
        raise NotOffered from None
    # Nothing that was said before the encryption counts: anybody on the way could have said it.
    box.untagged_responses = {}
    return box


def sign_in(box):
    """Once. A second try with a wrong password can lock the account."""
    if box.state != 'NONAUTH':
        raise NotOffered
    try:
        # Upstream uses the password for sending here as well.
        box.login(os.environ['FDB_IMAP_USER'], os.environ['FDB_SMTP_PASS'])
    except imaplib.IMAP4.abort:
        raise
    except imaplib.IMAP4.error as error:
        if box.state != 'NONAUTH':
            raise
        if str(error).startswith('LOGIN command error'):
            raise NotOffered from None
        raise LoginRefused(bool(NOT_NOW.search(str(error)))) from None


def answer_to(box, *command, room=0):
    """What the server gives for a command, or None when it refuses. Raises when the connection is lost."""
    box.left = MOST_ANSWER + room
    try:
        status, given = box.uid(*command)
    except imaplib.IMAP4.abort:
        raise
    except imaplib.IMAP4.error:
        return None
    return [each for each in given if each is not None] if status == 'OK' else None


def quoted(text):
    return '"' + text.replace('\\', '\\\\').replace('"', '\\"') + '"'


def found_by(box, *criteria):
    """The numbers of the mails that fit, oldest first, or None when the server does not search for that."""
    lines = answer_to(box, 'SEARCH', *criteria)
    if lines is None:
        return None
    return [each for line in lines if isinstance(line, bytes) for each in line.split() if each.isdigit()]


def fetched(box, numbers, what, room=0):
    """Pairs of what the server says about a mail and the piece of it that was asked for."""
    given = answer_to(box, 'FETCH', numbers, '(UID ' + what + ')', room=room)
    pairs = []
    for item in given or ():
        if isinstance(item, tuple):
            pairs.append([item[0], item[1]])
        elif pairs and isinstance(item, bytes):
            pairs[-1][0] += b' ' + item  # A server may say the rest after the mail.
    return None if given is None else pairs


# What the folders are called: `mail_folders`, `junk_folders` and `imap_folder` of upstream.


def on_the_wire(name):
    """The name as IMAP takes it: letters outside ASCII in a form of UTF-7 (RFC 3501, 5.1.3)."""

    def in_utf_7(found):
        letters = base64.b64encode(found[0].encode('utf-16-be')).decode('ascii')
        return '&' + letters.rstrip('=').replace('/', ',') + '-'

    return quoted(re.sub('[^ -~]+', in_utf_7, name.replace('&', '&-')))


def folders_of(box):
    """What to call each folder in a command, and its place in the settings. None for one that they do not name."""
    names = os.environ.get('FDB_IMAP_FOLDERS')
    if names is not None:
        return [(on_the_wire(name.strip()), place) for place, name in enumerate(names.split(','))]
    folders = [('INBOX', 0)]
    box.left = MOST_ANSWER
    try:
        status, lines = box.list()
    except imaplib.IMAP4.abort:
        raise
    except imaplib.IMAP4.error:
        return folders
    for line in lines if status == 'OK' else ():
        found = re.match(rb'\(([^)]*)\) (?:"[^"]*"|NIL) ([ -~]+)$', line if isinstance(line, bytes) else b'')
        if found and b'\\junk' in found[1].lower():
            folders.append((found[2].decode('ascii'), None))
    return folders[:MOST_FOLDERS]


def opened(box, folder):
    """Opens it so that nothing in it can change. False when there is no such folder."""
    box.left = MOST_ANSWER
    try:
        return box.select(folder, readonly=True)[0] == 'OK'
    except imaplib.IMAP4.abort:
        raise
    except imaplib.IMAP4.error:
        return False


def arrival(said):
    """When the server got the mail, in seconds since 1970. None when it does not say so."""
    try:
        moment = imaplib.Internaldate2tuple(said)
        return moment and int(time.mktime(moment))
    except (ValueError, OverflowError):
        return None


MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split()


def day_before(seconds):
    """As upstream looks: a server goes by its own time zone."""
    moment = time.gmtime(seconds - 24 * 60 * 60)
    return f'{moment.tm_mday:02}-{MONTHS[moment.tm_mon - 1]}-{moment.tm_year}'


# One mail -----------------------------------------------------------------------------------------


def ids_in(text):
    """The ids of mails in a line, as upstream compares them (`thread_ids`)."""
    parts = re.findall(r'<([^<>]+)>', text) or text.split()
    return [each for each in (part.strip().strip('<>').strip().lower() for part in parts) if each]


class Requests:
    """The requests that mail can be about, by what names them."""

    def __init__(self, requests):
        self.refs = [request['ref'] for request in requests]
        self.by_ref = {request['ref']: place for place, request in enumerate(requests)}
        self.by_letter = {}
        for place, request in enumerate(requests):
            for letter in request['letters']:
                self.by_letter.setdefault(letter.strip().strip('<>').strip().lower(), place)
        self.by_letter.pop('', None)

    def named_by(self, mail):
        """The request that the mail names in its subject, or whose letter it answers."""
        for ref in REFERENCE.findall(str(mail['Subject']).lower()):
            if ref in self.by_ref:
                return self.by_ref[ref]
        lines = (str(line) for name in ('In-Reply-To', 'References') for line in mail.get_all(name, ()))
        for letter in ids_in(' '.join(lines)):
            if letter in self.by_letter:
                return self.by_letter[letter]
        return None

    def named_in(self, text):
        """The request that is named anywhere else, such as in a copy of the letter below the answer."""
        for ref in REFERENCE.findall(text):
            if ref in self.by_ref:
                return self.by_ref[ref]
        for letter in re.findall(r'<([^<>]+)>', text):
            if letter in self.by_letter:
                return self.by_letter[letter]
        return None

    def is_only_one(self, request, words, text):
        """Whether a person can see the request in the text, and nothing in the mail names another one. One that is
        not known here counts too: it can be that of somebody else who has this mailbox."""
        letters = {self.by_letter[each] for each in re.findall(r'<([^<>]+)>', words) if each in self.by_letter}
        ref = self.refs[request]
        return set(REFERENCE.findall(words)) == {ref} and letters <= {request} and ref in text.lower()


def parsed(raw):
    return email.message_from_bytes(raw, policy=email.policy.default)


def line_of(mail, name):
    try:
        return str(mail[name] or '')
    except Exception:
        return ''  # Python cannot read every line that strangers write.


def id_of(mail):
    return line_of(mail, 'Message-ID').strip()


def hashes_of(mail, raw):
    """What upstream takes in place of an id, for a mail without one (`read_message` and `unreadable`)."""
    names = {'sha256:' + hashlib.sha256(raw).hexdigest()}
    try:
        part = mail.get_body(('plain', 'html'))
        body = part.get_content() if part else ''
        parts = (mail['From'], mail['Date'], mail['Subject'], body)
        stable = '\0'.join(str(each or '') for each in parts).encode()
        names.add('sha256:' + hashlib.sha256(stable).hexdigest())
    except Exception:
        pass
    return names


def words_of(part):
    try:
        return part.get_content()
    except (LookupError, ValueError):
        # A character set that nobody knows. Most of the letters are the same in all of them.
        return (part.get_payload(decode=True) or b'').decode('utf-8', 'replace')


def read_plainly(words):
    """All words of a page, also those that nobody sees, without what stands between them."""
    return tidy(html.unescape(re.sub(r'<[^<>]*>', '', words)))


def text_of(mail):
    """The text that a person sees, and the part of the mail that it is from."""
    for kind in ('plain', 'html'):
        part = mail.get_body((kind,))
        if part is None:
            continue
        words = words_of(part)
        text = tidy(visible(words) if part.get_content_subtype() == 'html' else words)
        if text or kind == 'html':
            return text, part
    return '', mail.get_body(('plain', 'html'))


def is_attachment(part):
    if part.is_multipart() and part.get_content_maintype() != 'message':
        return False
    if part.is_attachment() or part.get_content_maintype() == 'message':
        return True
    if part.get_content_maintype() == 'image' and part['Content-ID']:
        return False  # A picture in the text, such as a logo.
    return part.get_content_type() not in ('text/plain', 'text/html') or bool(part.get_filename())


def is_report(mail, address):
    """Whether it can be a report about a letter, such as that it did not arrive. That has a copy of the letter."""
    kinds = {part.get_content_type() for part in mail.walk()}
    return (
        address.split('@')[0] in ('mailer-daemon', 'postmaster')
        or mail['X-Failed-Recipients'] is not None
        or not kinds.isdisjoint(('multipart/report', 'text/rfc822-headers'))
        or any(kind.startswith('message/') for kind in kinds)
    )


def take_apart(raw, requests):
    """What the app gets to know about a mail, if it names a request. Else only that it does not."""
    is_whole = len(raw) < MOST_OF_A_MAIL
    headers = re.search(rb'\r?\n\r?\n', raw)
    if (headers.start() if headers else len(raw)) > MOST_HEADERS:
        return {'is': 'unreadable'}
    mail = parsed(raw)
    parts = list(mail.walk())
    text, part = text_of(mail)
    if not is_whole:
        text = text.rstrip('\ufffd').rstrip()  # Half of a letter, where the mail was cut.
    sender = line_of(mail, 'From')
    told = {
        'from': one_line(sender),
        'address': one_line(email.utils.parseaddr(sender)[1].strip().lower()),
        'subject': one_line(line_of(mail, 'Subject')),
        'text': text[:MOST_TEXT],
        'cut': len(text) > MOST_TEXT or (not is_whole and part is parts[-1]),
        'attachments': any(is_attachment(each) for each in parts if each is not part),
    }
    request = requests.named_by(mail)
    if request is None:
        pieces = [raw.decode('utf-8', 'replace')]
        pieces += [words_of(each) for each in parts if each.get_content_maintype() == 'text']
        words = ' '.join(pieces).lower()
        request = requests.named_in(words)
        # Two copies of it are told apart from two mails by this, which stays here.
        said = tuple(told.values())
        if request is None:
            return {'is': 'something-else', 'request': None, 'said': said}
        # Also as a person reads it: a page can write a name with an entity, or with a tag inside of it.
        pieces = [words, told['subject'], text]
        pieces += [read_plainly(words_of(each)) for each in parts if each.get_content_maintype() == 'text']
        words = ' '.join(pieces).lower()
        is_sure = is_whole and requests.is_only_one(request, words, told['text'])
        is_given = is_sure and not is_report(mail, told['address'])
        return {'is': 'only-in-text', 'request': request, **(told if is_given else {}), 'said': said}
    if part is None and not is_whole:
        return {'is': 'too-large', 'request': request}
    return {'is': 'read', 'request': request, **told, 'said': (request, *told.values())}


# Text ---------------------------------------------------------------------------------------------

# Letters that look like nothing. Beside them go all control and format characters, which nobody sees, or
# which turn around the ones after them. The app has the same rule in seen-text.ts.
BLANK = frozenset('\u034f\u115f\u1160\u17b4\u17b5\u180b\u180c\u180d\u180f\u3164\uffa0')
# Of those characters, a new line, a tab, the two that join letters in some scripts, and signs that are seen.
STAY = frozenset(
    '\n\t\u200c\u200d\u0600\u0601\u0602\u0603\u0604\u0605\u06dd\u070f\u0890\u0891\u08e2'
)
NEW_LINE = re.compile('\r\n|[\r\x0b\x0c\x85\u2028\u2029]')
HALF = re.compile('[\ud800-\udfff]')


def is_unseen(letter):
    if letter in STAY:
        return False
    is_variant = 0xE0100 <= ord(letter) <= 0xE01EF
    return letter in BLANK or is_variant or unicodedata.category(letter) in ('Cc', 'Cf', 'Zl', 'Zp')


def tidy(text):
    text = NEW_LINE.sub('\n', HALF.sub('\ufffd', text))
    text = text.translate({ord(letter): None for letter in set(text) if is_unseen(letter)})
    lines = '\n'.join(line.rstrip() for line in text.split('\n'))
    return re.sub('\n{3,}', '\n\n', lines).strip()


def one_line(text):
    return ' '.join(tidy(text).split())[:MOST_LINE]


BLOCKS = frozenset(
    'address article blockquote center dd div dl dt fieldset footer form h1 h2 h3 h4 h5 h6 header hr li'
    ' main ol p pre section table tr ul'.split()
)
EMPTY = frozenset('area base br col embed hr img input link meta param source track wbr'.split())
NOT_TEXT = frozenset('head title script style template iframe object noframes svg math'.split())
# What ends without a word when one of these begins, and what it cannot be inside of.
ENDED_BY = {
    'li': (('li',), ('ul', 'ol')),
    'dt': (('dt', 'dd'), ('dl',)),
    'dd': (('dt', 'dd'), ('dl',)),
    'td': (('td', 'th'), ('table',)),
    'th': (('td', 'th'), ('table',)),
    'tr': (('tr', 'td', 'th'), ('table',)),
}
MOST_NESTED = 500


class Look:
    """How an element looks. What is inside of it looks the same, unless it says something else."""

    __slots__ = ('back', 'front', 'gone', 'href', 'name', 'shows', 'tiny')

    def __init__(self, name, inside):
        self.name, self.href = name, None
        self.gone = inside.gone if inside else False
        self.tiny = inside.tiny if inside else False
        self.shows = inside.shows if inside else True
        self.front = inside.front if inside else None
        self.back = inside.back if inside else None

    @property
    def is_seen(self):
        same = self.front is not None and self.front == self.back
        return not self.gone and not self.tiny and self.shows and not same

    def read(self, attributes):
        if self.name in NOT_TEXT or 'hidden' in attributes:
            self.gone = True
        if 'class' in attributes or 'background' in attributes:
            self.back = None  # A style sheet or a picture can give it another one.
        self.colour(attributes.get('color') if self.name == 'font' else None, attributes.get('bgcolor'))
        style = {}
        for rule in (attributes.get('style') or '').lower().split(';'):
            name, _, value = rule.partition(':')
            style[name.strip()] = value.replace('!important', '').strip()
        # An element inside of these cannot be seen, whatever it says.
        self.gone = self.gone or (
            style.get('display') == 'none'
            or is_zero(style.get('opacity'))
            or (style.get('overflow') == 'hidden' and (is_zero(style.get('max-height')) or is_zero(style.get('height'))))
            or any(re.match(r'-\d{3,}', style.get(name, '')) for name in ('left', 'top', 'margin-left', 'text-indent'))
        )
        if 'visibility' in style:
            self.shows = style['visibility'] not in ('hidden', 'collapse')
        # Newsletters write "font-size:0" around a text that has a size of its own.
        size = style.get('font-size', '')
        if is_zero(size) or re.match(r'(?:1|0?\.\d+)px', size):
            self.tiny = True
        elif size and not re.search(r'%|em$|larger|smaller|inherit', size):
            self.tiny = False
        self.colour(style.get('color'), style.get('background-color') or style.get('background'))

    def colour(self, front, back):
        if front:
            self.front = plain_colour(front)
        if back:
            self.back = plain_colour(back)


def is_zero(value):
    return bool(re.fullmatch(r'0*\.?0+(?:[a-z]+|%)?', value or ''))


def plain_colour(text):
    """None for what is no single colour, such as a picture."""
    text = {'white': '#ffffff', 'black': '#000000'}.get(text.strip().lower(), text.strip().lower())
    short = re.fullmatch('#([0-9a-f])([0-9a-f])([0-9a-f])', text)
    if short:
        return '#' + ''.join(each * 2 for each in short.groups())
    numbers = re.fullmatch(r'rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)', text)
    if numbers:
        return '#' + ''.join(f'{int(each):02x}' for each in numbers.groups())
    return text if re.fullmatch('#[0-9a-f]{6}', text) else None


class Visible(html.parser.HTMLParser):
    """The text of a page as it is seen. Nothing in it is run or loaded."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.inside = []
        self.pieces = []

    def is_seen(self):
        return not self.inside or self.inside[-1].is_seen

    def leave(self, how_many):
        for look in reversed(self.inside[len(self.inside) - how_many :]):
            if look.href and look.is_seen:
                self.pieces.append(' (' + look.href + ')')
        del self.inside[len(self.inside) - how_many :]

    def end(self, names, inside_of=()):
        """Leaves the nearest of these, with all that is still open in it."""
        for how_many, look in enumerate(reversed(self.inside), 1):
            if look.name in names:
                return self.leave(how_many)
            if look.name in inside_of:
                return None
        return None

    def handle_starttag(self, tag, attrs):
        if tag == 'body':
            self.end(('head',))
        if tag in ENDED_BY:
            self.end(*ENDED_BY[tag])
        elif tag in BLOCKS and self.inside and self.inside[-1].name == 'p':
            self.leave(1)
        if tag not in EMPTY and len(self.inside) < MOST_NESTED:
            look = Look(tag, self.inside[-1] if self.inside else None)
            attributes = dict(reversed(attrs))  # The first one counts.
            look.read(attributes)
            address = (attributes.get('href') or '').strip()
            if tag == 'a' and re.match('https?://', address, re.I):
                look.href = address[:MOST_LINE]
            self.inside.append(look)
        if tag in BLOCKS or tag == 'br':
            self.write('\n')
        elif tag in ('td', 'th'):
            self.write(' ')

    def handle_endtag(self, tag):
        self.end((tag,), () if tag == 'table' else ('table',))
        if tag in BLOCKS:
            self.write('\n')

    def handle_data(self, data):
        is_as_written = any(look.name in ('pre', 'textarea') for look in self.inside[-20:])
        self.write(re.sub(r'[^\S\n]+' if is_as_written else r'\s+', ' ', data))

    def write(self, text):
        if self.is_seen():
            self.pieces.append(text)

    def text(self):
        self.leave(len(self.inside))
        return '\n'.join(' '.join(line.split()) for line in ''.join(self.pieces).split('\n'))


def visible(page):
    reader = Visible()
    reader.feed(page)
    reader.close()
    return reader.text()


# The whole run ------------------------------------------------------------------------------------


class Search:
    """What was found of each mail that was asked for."""

    def __init__(self, box, question, alarm):
        self.box, self.alarm, self.each = box, alarm, question['each']
        self.mails = question['mails']
        self.requests = Requests(question['requests'])
        self.first_letter = min((request['sent'] for request in question['requests']), default=None)
        self.found = [[] for _ in self.mails]
        self.by_hash = {name: place for place, name in enumerate(self.mails) if HASH.fullmatch(name)}
        self.is_done = False
        # Mails that can be there although they were not found, because there was too much to look through.
        self.unsure = set()
        self.length = 0
        # The folder that is open, counted in the order in which they are read.
        self.folder = -1
        # The mails that it is looking for. When the connection ends, one of them can be the reason.
        self.at = []

    def look_into_folder(self):
        self.folder += 1
        for place, name in enumerate(self.mails):
            if place not in self.by_hash.values():
                self.at = [place]
                self.look_for(place, name)
        if self.by_hash and self.first_letter is not None:
            self.at = list(self.by_hash.values())
            self.look_for_mail_without_id()
        self.at = []

    def look_for(self, place, name):
        if len(name) > MOST_ID or not re.fullmatch('[ -~]+', name):
            return
        numbers = found_by(self.box, 'HEADER', 'Message-ID', quoted(name))
        if numbers is None:
            self.found[place].append({'is': 'refused'})
        elif len(numbers) > MOST_WITH_ONE_ID:
            self.unsure.add(place)
        for number in (numbers or ())[-MOST_WITH_ONE_ID:]:
            # The server gives every mail whose id has this one in it.
            lines = fetched(self.box, number, f'BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)]<0.{MOST_LINES}>')
            if lines and id_of(parsed(lines[0][1])) != name:
                continue
            found = self.download(number, lambda mail, _: id_of(mail) == name)
            if found:
                self.add(place, found)

    def look_for_mail_without_id(self):
        """Upstream has a hash of such a mail, which no server can look for. So this goes through the mail
        since the first letter, as upstream does, and downloads what has no id to compare the hash."""
        all_numbers = found_by(self.box, 'SINCE', day_before(self.first_letter))
        is_refused = all_numbers is None
        numbers = (all_numbers or [])[-MOST_LOOKED_THROUGH:]
        what = f'BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)]<0.{MOST_LINES}>'
        without = []
        for start in range(0, len(numbers), AT_ONCE):
            some = b','.join(numbers[start : start + AT_ONCE])
            pairs = fetched(self.box, some, what)
            is_refused = is_refused or pairs is None
            for said, lines in pairs or ():
                number = re.search(rb'\bUID (\d+)', said)
                if number and not id_of(parsed(lines)):
                    without.append(number[1])
        if is_refused:
            for place in self.by_hash.values():
                self.found[place].append({'is': 'refused'})
        if len(all_numbers or ()) > len(numbers) or len(without) > MOST_WITHOUT_ID:
            self.unsure.update(self.by_hash.values())
        for number in without[-MOST_WITHOUT_ID:]:
            places = []

            def is_asked_for(mail, raw, places=places):
                places += [self.by_hash[name] for name in hashes_of(mail, raw) if name in self.by_hash]
                return bool(places)

            found = self.download(number, is_asked_for)
            if places:
                self.add(places[0], found)

    def download(self, number, is_right):
        """A mail and what it says, or None when it is another one than the one that was asked for."""
        what = f'INTERNALDATE BODY.PEEK[]<0.{MOST_OF_A_MAIL}>'
        given = fetched(self.box, number, what, room=MOST_OF_A_MAIL)
        if not given:
            return {'is': 'refused'}
        said, raw = given[0]
        try:
            with self.alarm.at_most(self.each):
                if not is_right(parsed(raw), raw):
                    return None
                at = [self.folder, int(number)]
                return {**take_apart(raw, self.requests), 'arrived': arrival(said), 'at': at}
        except (Exception, TooHard):
            return {'is': 'unreadable'}

    def add(self, place, found):
        said = found.get('said')
        if said is not None and any(each.get('said') == said for each in self.found[place]):
            return  # The same mail in another folder.
        self.length += len(found.get('text', ''))
        if self.length > MOST_IN_ALL:
            raise Full
        self.found[place].append(found)

    def lines(self):
        """What to print: each text that was found for a mail, or else the best reason why there is none."""
        reasons = ('only-in-text', 'something-else', 'too-large', 'unreadable', 'refused')
        for place, found in enumerate(self.found):
            different = sum('said' in each for each in found)
            texts = [each for each in found if each['is'] == 'read']
            if not texts:
                kinds = {each['is']: each for each in reversed(found)}
                is_sure = self.is_done and place not in self.unsure
                nothing = {'is': 'not-found' if is_sure else 'not-reached'}
                texts = [next((kinds[each] for each in reasons if each in kinds), nothing)]
            if different == 0 and any(each['is'] != 'refused' for each in found):
                different = 1  # One that is there, and that cannot be read.
            for each in texts:
                rest = {name: value for name, value in each.items() if name != 'said'}
                yield {'mail': place, 'different': different, **rest}


def run(question, told, alarm):
    """Notes in `told` what happens, so that it is known also when this fails."""
    box = told['box'] = connect()
    told['step'] = 'login'
    sign_in(box)
    told['step'] = 'read'
    search = told['search'] = Search(box, question, alarm) if 'mails' in question else None
    for folder, place in folders_of(box):
        if not opened(box, folder):
            if place is not None:
                told['missing'].append(place)
        elif search is not None:
            search.look_into_folder()
    if search is not None:
        search.is_done = True


def failure_of(error, step):
    """Only words of this file and numbers. The words of an error can hold an address or the password."""
    if isinstance(error, TooSlow):
        return {'kind': 'slow'}
    if isinstance(error, TooMuch):
        return {'kind': 'too-much'}
    if isinstance(error, Full):
        return {'kind': 'full'}
    if isinstance(error, NotOffered):
        return {'kind': 'not-offered'}
    if isinstance(error, LoginRefused):
        return {'kind': 'not-now' if error.for_now else 'login'}
    if isinstance(error, ssl.SSLCertVerificationError):
        return {'kind': 'certificate'}
    if isinstance(error, imaplib.IMAP4.abort) or (step == 'connect' and isinstance(error, imaplib.IMAP4.error)):
        return {'kind': 'lost'}
    if isinstance(error, TimeoutError):
        return {'kind': 'slow'}
    if isinstance(error, OSError):
        kind = 'no-connection' if step == 'connect' else 'lost'
        # The number of an error of SSL is of another kind.
        return {'kind': kind, 'number': None if isinstance(error, ssl.SSLError) else error.errno}
    return {'kind': 'other', 'error': type(error).__name__}


def leave(box):
    """Says goodbye. Whatever happens here changes nothing any more."""
    signal.signal(signal.SIGALRM, lambda *_: os._exit(0))
    signal.setitimer(signal.ITIMER_REAL, SECONDS_TO_LEAVE)
    with contextlib.suppress(Exception, TooMuch):
        box.left = MOST_ANSWER
        box.logout()


def main():
    resource.setrlimit(resource.RLIMIT_AS, (MOST_MEMORY, MOST_MEMORY))
    question = json.load(sys.stdin.buffer)
    told = {'step': 'connect', 'missing': [], 'box': None, 'search': None}
    failure = None
    alarm = Alarm(question['seconds'])
    try:
        run(question, told, alarm)
    except (Exception, TooSlow, TooMuch, TooHard) as error:
        signal.setitimer(signal.ITIMER_REAL, 0)
        failure = failure_of(error, told['step'])
    signal.setitimer(signal.ITIMER_REAL, 0)
    sys.stdout.reconfigure(encoding='utf-8')
    for line in told['search'].lines() if told['search'] else ():
        print(json.dumps(line, ensure_ascii=False))
    at = told['search'].at if told['search'] else []
    print(json.dumps({'step': told['step'], 'missing': told['missing'], 'failure': failure, 'at': at}), flush=True)
    if told['box'] is not None and failure is None:
        leave(told['box'])


if __name__ == '__main__':
    main()
