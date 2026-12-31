"""Asks a person's mail server whether it takes letters from them. It sends nothing to anybody.

It signs in as upstream does (outbound.py, `smtp_send`), names the sender and a few addresses, takes that
back and leaves. A letter begins with the command DATA, and nothing here sends that. A live test compares
what the two say to a server. See docs/upstream/versioning.md for what to look at in a new release.

The app starts it through sandbox/launcher.py. It gets the settings for sending as upstream does, in its
environment, and the question as JSON on its standard input:

    {"sender": "zoe@example.org", "addresses": ["privacy@broker.example.org"], "seconds": 120}

It prints one line of JSON: how far it got, and what the server answered. That is only numbers, marks, and
words of this file. The words of the server can hold an address, so they never leave this process, and
neither do those of an error, which can hold the password.
"""

import json
import os
import re
import signal
import smtplib
import ssl
import sys

# How long the server gets to say goodbye. The answer is printed by then.
SECONDS_TO_LEAVE = 5
# All that a server may say in one talk. An ordinary one needs less than 1 KB.
MOST_BYTES = 64 * 1024

# What upstream takes for a limit, and for a full mailbox (`sending_limit` and `mailbox_full`).
LIMIT = re.compile(r'limit|begrenzt|quota|\brate\b|too many|exceed|try again later|temporar|throttl', re.I)
FULL = re.compile(r'\b[45]\.2\.2\b')
NOT_FULL = re.compile(r'submission|sending|\brate\b', re.I)
# Of those, the words that really name a limit.
NAMES_LIMIT = re.compile(r'limit|begrenzt|quota|\brate\b|too many|exceed|throttl', re.I)
# What it takes for a refusal of the sender or by the server's rules, and not of the address
# (`not_the_address`). It keeps such a letter too.
OF_SENDER = re.compile(
    r'\bsender (?:address )?(?:rejected|refused|verif)|\bnot owned by user\b|\brelay(?:ing)? (?:access )?denied\b'
    r'|\bsend as this sender\b',
    re.I,
)
SENDER_CODE = re.compile(r'#?5\.1\.[78]\b')
RULES_CODE = re.compile(r'#?5\.7\.\d')
# Some servers give such a code to an address that does not exist.
NO_ADDRESS = re.compile(
    r'\buser unknown\b|\bunknown user\b|\bno such (?:user|recipient|mailbox|address)\b'
    r'|\bmailbox (?:is )?(?:disabled|not found)\b|\bmailbox owner has changed\b|\bdoes not exist\b'
    r'|\b(?:unknown|invalid) recipient\b|\brecipient (?:is )?(?:unknown|invalid|not found)\b'
    r'|\bundeliverable address\b|\bmailbox unavailable\b',
    re.I,
)


class TooSlow(BaseException):
    """Not an `Exception`, so that nothing in smtplib takes it for a lost connection and goes on."""


class TooMuch(BaseException):
    """As `TooSlow`."""


class Counted:
    """What the server says, up to `MOST_BYTES`. smtplib limits each line, and not how many there are."""

    def __init__(self, lines, talk):
        self.lines, self.talk = lines, talk

    def readline(self, size):
        line = self.lines.readline(size)
        self.talk.heard += len(line)
        if self.talk.heard > MOST_BYTES:
            raise TooMuch
        return line

    def close(self):
        self.lines.close()


class Limited:
    heard = 0
    # What `ask` tells about the talk, and whether the next line that goes out holds the password.
    told = None
    has_password = False

    def getreply(self):
        if self.file is None and self.sock is not None:
            self.file = Counted(self.sock.makefile('rb'), self)
        return super().getreply()

    def send(self, line):
        super().send(line)
        if self.has_password:
            self.told['password_sent'] = True
            self.has_password = False

    def auth(self, way, answer, **more):
        # `login` tries each way that the server offers once, and tells only how the last one ended.
        def watched(challenge=None):
            words = answer(challenge)
            # LOGIN gives the username by itself first, and CRAM-MD5 nothing. All else has the password in
            # it, or what is made from it.
            self.has_password = words is not None and words != self.user
            return words

        self.told['password_sent'] = False
        try:
            return super().auth(way, watched, **more)
        except smtplib.SMTPAuthenticationError as error:
            self.told['logins'].append(in_numbers(error.smtp_code, error.smtp_error))
            raise


class Plain(Limited, smtplib.SMTP):
    """Encrypted later, with STARTTLS."""


class Encrypted(Limited, smtplib.SMTP_SSL):
    """Encrypted from the start."""


def in_numbers(code, words):
    text = words.decode('utf-8', 'replace') if isinstance(words, bytes) else str(words)
    # Upstream looks at so much of it.
    begin = ' '.join(text.split())[:300]
    full = bool(FULL.search(begin)) and not NOT_FULL.search(begin)
    limit = not full and (400 <= code < 500 or bool(LIMIT.search(text)))
    of_sender = OF_SENDER.search(begin) or SENDER_CODE.match(begin)
    by_rules = of_sender or (RULES_CODE.match(begin) and not NO_ADDRESS.search(begin))
    return {
        'code': code,
        'full': full,
        'limit': limit,
        'by_rules': not limit and bool(by_rules),
        'names_limit': not full and bool(NAMES_LIMIT.search(text)),
    }


def failure_of(error, step):
    if isinstance(error, TooSlow):
        return {'kind': 'slow'}
    if isinstance(error, TooMuch) or isinstance(getattr(error, 'smtp_error', None), str):
        # The second one is for a line that is too long. An answer of the server is never a `str`.
        return {'kind': 'too-much'}
    if isinstance(error, ssl.SSLCertVerificationError):
        return {'kind': 'certificate'}
    if isinstance(error, smtplib.SMTPResponseException):
        return {'kind': 'refused', 'reply': in_numbers(error.smtp_code, error.smtp_error)}
    if isinstance(error, smtplib.SMTPServerDisconnected):
        # smtplib says the same of a server that is silent, which is no sign of a wrong password.
        is_silent = step == 'login' and isinstance(error.__context__, TimeoutError)
        return {'kind': 'slow' if is_silent else 'lost'}
    if isinstance(error, smtplib.SMTPNotSupportedError) or type(error) is smtplib.SMTPException:
        # The second one is for a server that offers no way of signing in that smtplib knows.
        return {'kind': 'not-offered'}
    if isinstance(error, OSError) and not isinstance(error, smtplib.SMTPException):
        kind = 'no-connection' if step == 'connect' else 'lost'
        # The number of an error of SSL is of another kind.
        number = None if isinstance(error, ssl.SSLError) else error.errno
        return {'kind': kind, 'number': number}
    return {'kind': 'other', 'error': type(error).__name__}


def ask(question, told):
    """Notes in `told` what happens, so that it is known also when this fails."""
    settings = os.environ
    host = settings['FDB_SMTP_HOST'].removeprefix('[').removesuffix(']')
    port = int(settings['FDB_SMTP_PORT'])
    try:
        context = ssl.create_default_context()
        context.load_verify_locations(cafile=settings['FDB_MAIL_CA_FILE'])
    except (OSError, ValueError):
        # Upstream says the same of a file with no certificate in it.
        told['failure'] = {'kind': 'certificate'}
        return None
    if settings['FDB_SMTP_SECURITY'] == 'ssl':
        server = Encrypted(host, port, local_hostname='localhost', timeout=60, context=context)
    else:
        server = Plain(host, port, local_hostname='localhost', timeout=60)
    try:
        if settings['FDB_SMTP_SECURITY'] != 'ssl':
            server.starttls(context=context)
        # `login` would do it too. Until here the server knows nothing about the password.
        server.ehlo_or_helo_if_needed()
        told['step'] = 'login'
        server.told = told
        server.login(settings['FDB_SMTP_USER'], settings['FDB_SMTP_PASS'])
        told['step'] = 'ask'
        told['sender'] = in_numbers(*server.mail(question['sender']))
        if told['sender']['code'] == 250:
            for address in question['addresses']:
                answer = in_numbers(*server.rcpt(address))
                told['addresses'].append(answer)
                # One is enough. After 421 the server is gone.
                if answer['code'] in (250, 251, 421):
                    break
    except (Exception, TooSlow, TooMuch) as error:
        told['failure'] = failure_of(error, told['step'])
    return server


def leave(server, told):
    """Takes back what it named, and says goodbye. Whatever happens here changes nothing any more."""
    signal.signal(signal.SIGALRM, lambda *_: os._exit(0))
    signal.setitimer(signal.ITIMER_REAL, SECONDS_TO_LEAVE)
    try:
        if told['sender'] is not None:
            server.rset()
        server.quit()
    except (Exception, TooMuch):
        pass


def too_slow(*_):
    raise TooSlow


def main():
    question = json.load(sys.stdin)
    told = {'step': 'connect', 'logins': [], 'password_sent': False}
    told.update({'sender': None, 'addresses': [], 'failure': None})
    server = None
    # The limit of 60 seconds is for each piece of an answer. This one is for the whole talk.
    signal.signal(signal.SIGALRM, too_slow)
    signal.setitimer(signal.ITIMER_REAL, question['seconds'])
    try:
        server = ask(question, told)
    except (Exception, TooSlow, TooMuch) as error:
        told['failure'] = failure_of(error, told['step'])
    signal.setitimer(signal.ITIMER_REAL, 0)
    print(json.dumps(told), flush=True)
    if server is not None:
        leave(server, told)


if __name__ == '__main__':
    main()
