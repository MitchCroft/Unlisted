import {
  REPLY_DAMAGED,
  SIGNED_OUT_ADDRESS,
  mailProblemCode,
  mapStatus,
  type DeliveryProblemAnswer,
  type MailProblem,
  type OnHoldAnswer,
  type Stuck,
  type WaitingLetterAnswer,
  type WhyNotSend,
} from '@unlisted/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../ui/ui.css';
import { App } from '../../App.js';
import { NO_OTHER_TABS } from '../../auth/tabs.js';
import { LinkInAddress } from '../../links/link-in-address.js';
import { countSomeAsSent } from './counted.js';
import { SIGN_OUT_THERE } from './account-answers.js';
import { giveLetters, giveRequests } from './many-requests.js';
import { giveTrails } from './made-up-trails.js';
import { ENDS } from './made-up-sends.js';
import { PretendServer } from './pretend-server.js';
import { keepRemindersBack } from './request-answers.js';
import {
  BEN,
  NADIA,
  NOW,
  ZOE,
  day,
  mapped,
  nameOf,
  newPerson,
  onHold,
  refOf,
  run,
  waitingLetter,
  type PersonWorld,
  type World,
} from './world.js';

/*
 * The whole app with the pretend server, for developers: `/pretend-app.html`. In the address,
 * `at` is the page to begin with, `new` begins without any people, and `slow` waits for each answer.
 * `out` begins signed out, and `first` before there is an admin. Any password and code but "wrong" is right.
 * `with=Our home` has a sign-in service of that name, and `with` one without a name. `only` has no passwords, and
 * `code` takes the code although there is an admin. `second=ann@example.org` is the address of an account from the
 * service, so an admin made with it is a second account. Its button signs somebody in at once, and whoever came in
 * like this also signs out there at once. `at=/?service=denied`
 * comes back from it, with one of the words in `SERVICE_OUTCOMES`, and `away` has a service that is not there.
 * With `waits`, whoever is there is to be connected with an account, and with `waits=unconfirmed` the service does
 * not vouch for the address. `loses` takes the right of an admin from that account, `connected` has one that is
 * connected, and with `connected=only` there is no other way to sign in to it. `others=3` has so many accounts of
 * another service. With `anew` beside `connected=only`, they have just signed in there to choose a first password.
 * `companies=900` gives Zoe so many, none of them with `companies=0`. `work` is `running`, `held`, or a
 * reason why nothing goes on, such as `no-mailbox`. `on-hold` is the reason on the page of the admins, such as
 * `cut-off`, or several with commas between, each of another person.
 * With `accounts`, one more of them is an admin, and there are some of each kind. `group` lets a group of the
 * service say who is an admin.
 * `invited` has some invitations. One is for `at=/link%23made-up`, which with `out` is the page of somebody who
 * was invited. `at=/link%23new-password` is the page of somebody who chooses a new password.
 * `servers` has some mail servers that an admin allowed, one of which cannot be read.
 * `written=44` says how many letters there are while `work=running`. `check=data` has something wrong there on
 * the page with the settings (`/admin/start-check`), and `check=limits` something that could be better, as `check=large` does.
 * `large` shows an overview whose record gets too large.
 * With `damaged`, the reply to one of her requests cannot be read, no answer went to another one, and jobs say
 * what they brought. With `unfinished`, her set-up is not finished.
 * `mailbox=none` shows Zoe's set-up before there is one, and `mailbox=wrong-password`, or another problem,
 * lets each test of it end that way. With `by-hand`, she has none and chose to send every letter herself.
 * `helper=manage` or `helper=view` gives Ben 12 letters, and the account that right about him.
 * `letters=700` gives her so many letters to check. `ends` names what a send ends with, as in `ENDS`, and
 * `why` a reason why nothing can be sent. `going=6` shows a send that is on, with so many gone. With `left=4`,
 * only so many more may go today. With `folder=unreadable`, nobody can read which letters went for certain after a
 * send that was cut off.
 * With `not-covered`, the removal tool has no checked way for the first of her letters.
 * With `answered`, the company of each reminder did answer, and nobody can tell what that means.
 * With `again`, the fourth letter goes once more, to a new address, and the one that waits for the first company
 * too. To `Quiet Example Lists` such a letter did not go.
 * With `old`, she has another name and lives elsewhere, and some letters and a form have the old details. An answer
 * was set aside by the removal tool because of that.
 * With `old-subject`, she has another name, and the subject of each follow-up still has the one before.
 * With `undone`, the fourth letter was to be set aside and the fifth was sent by somebody, and that did not
 * work. `acting` shows such work that goes on. `behind` has details that the letters do not have yet, and
 * `behind=now` shows them being put in.
 * `trail=120` has so many entries of who did what for Zoe and of her own sign-ins, some of which cannot be read, and
 * `kept=90` says that they go after so many days.
 * `look=failed` has a look for replies that did not work, so reminders wait, and with `look=on` a look that
 * goes on until the page is loaded again. `link` has a reply that wants a link opened, and `damaged-choice`
 * what is stored of the choice about the texts cannot be read. With `old-texts`, her replies came in November,
 * and the first one in May, so a time for the texts asks first when it is not long enough.
 * With `left-out`, she set the reminder to `Quiet Example Lists` aside. With `left-out=unclear` nobody can tell
 * any more whether she did, and with `left-out=over` the time after it is over too.
 * With `meaning=reminder`, a reminder waits for `Test Address Book`, which did answer, and nobody can tell what that
 * means. With `meaning=helper` whoever is there only helps her, so they cannot say it while the reminder waits.
 * `meaning=fails` has the removal tool write no answer.
 * `messages=45` gives so many messages, and with `channels=none` they go nowhere outside. Each test message fails
 * with `test=not-reached`, or another problem.
 * Loading the page again leads to the real app, because the address is that of a page then.
 */
const asked = new URLSearchParams(window.location.search);
const pretend = new PretendServer();
if (asked.has('new')) pretend.world.people.clear();
if (asked.has('out')) pretend.world.signedIn = false;
if (asked.has('first')) Object.assign(pretend.world, { signedIn: false, needsFirstAdmin: true });
pretend.world.signOutAtService = SIGN_OUT_THERE;
const service = asked.get('with');
if (service !== null) pretend.world.service = service === '' ? {} : { name: service };
if (asked.has('only')) pretend.world.takesPasswords = false;
const waits = asked.get('waits');
if (waits !== null) {
  const isVerified = waits !== 'unconfirmed';
  pretend.world.waits = { email: 'zoe@example.org', isVerified, displayName: 'Zoe Example' };
}
const messages = asked.get('messages');
if (messages !== null) {
  const some = pretend.world.messages;
  const numbers = Array.from({ length: Number(messages) }, (_, at) => at);
  pretend.world.messages = numbers.flatMap((at) => {
    const message = some[at % some.length];
    const its = { id: `message-${String(at + 1)}`, at: day(20 - Math.floor(at / 4)) };
    return message === undefined ? [] : [{ ...message, ...its }];
  });
}
if (asked.get('channels') === 'none') pretend.world.channels = [];
const testFails = asked.get('test');
if (testFails !== null) pretend.world.testFails = testFails as DeliveryProblemAnswer;
if (asked.has('loses')) pretend.world.losesAdminRight = true;
const connected = asked.get('connected');
if (connected !== null) {
  Object.assign(pretend.world, {
    ...{ connectedWith: { email: 'zoe@example.org' }, signedInWith: 'service' },
    canDisconnect: connected !== 'only',
  });
}
if (asked.has('anew')) pretend.world.hasSignedInAnew = true;
if (asked.has('others')) {
  pretend.world.signInSettings = {
    takesPasswords: pretend.world.takesPasswords,
    service: {
      ...{ accountsOfOthers: Number(asked.get('others')), name: service ?? undefined },
      ...{ address: 'https://auth.example.org/application/o/unlisted/', clientId: 'unlisted' },
      returnAddress: 'https://unlisted.example.org/api/oidc/callback',
      signedOutAddress: 'https://unlisted.example.org/signed-out',
      scopes: ['openid', 'profile', 'email'],
      fields: { email: 'email', emailVerified: 'email_verified', name: 'name', groups: 'groups' },
      ...{ adminGroup: 'unlisted-admins', makesAccounts: true },
      ...{ allowsHttp: false, allowsPrivateAddress: false, askAgainMinutes: 15 },
    },
  };
}
if (asked.has('code')) pretend.world.takesCode = true;
pretend.world.addressFromService = asked.get('second') ?? undefined;
if (asked.has('away')) {
  const away = { reason: 'service-not-ready', details: {}, problemCode: 'APP-01' };
  const body = { statusCode: 503, error: 'Error', message: 'No', ...away };
  pretend.behave({ kind: 'answers', status: 503, body }, 'beginAtService');
}
if (asked.has('slow')) pretend.behave({ kind: 'slow', ms: 1500 });
const companies = asked.get('companies');
const zoe = pretend.world.people.get(ZOE);
if (companies !== null && zoe !== undefined) giveRequests(zoe, Number(companies));
const work = asked.get('work');
if (work !== null && zoe !== undefined) zoe.work = workLike(work, companies === '0');
const written = asked.get('written');
if (written !== null && zoe?.work?.running !== undefined) {
  zoe.work = { running: { ...zoe.work.running, lettersWritten: Number(written) } };
}
const check = asked.get('check');
if (check === 'data') pretend.world.checks = [{ data: ['wrong', 'DISK-02'] }];
if (check === 'large') pretend.world.checks = [{ data: ['weaker', 'RECORD-03'] }];
if (asked.has('large') && zoe !== undefined) zoe.work = { ...zoe.work, isHistoryLarge: true };
if (check === 'limits') pretend.world.checks = [{ limits: ['weaker', 'JOB-03'] }];
if (asked.has('unfinished') && zoe !== undefined) zoe.person.setUp = 'reply-texts';
if (asked.has('damaged') && zoe !== undefined) {
  zoe.work = { ...zoe.work, damagedReplies: 1 };
  zoe.requests = zoe.requests.map((request, at) =>
    at === 10
      ? {
          ...request,
          status: mapped('needs_you', REPLY_DAMAGED),
          toDo: 'reply-damaged',
          next: undefined,
          damagedReplies: 1,
          damagedToRead: ['made-up-damaged'],
        }
      : at === 5
        ? { ...request, status: mapped('needs_you', 'Answer not sent'), toDo: 'answer-missing' }
        : request,
  );
  zoe.runs = [
    { ...run('run-7', 'send_approved'), outcome: '2 letters went. 1 letter did not go.' },
    { ...run('run-6', 'prepare'), outcome: '3 new letters were written.' },
    { ...run('run-5', 'prepare'), outcome: 'Unlisted has looked which letters to write.' },
    ...zoe.runs,
  ];
}
const mailbox = asked.get('mailbox');
if (mailbox !== null && zoe !== undefined) {
  zoe.person.setUp = 'mailbox';
  zoe.mailbox = { state: 'none', settings: undefined, test: { state: 'never' } };
  if (mailbox !== 'none') {
    const problem = mailbox as MailProblem;
    const problemCode = mailProblemCode(problem);
    zoe.testEnds = { state: 'failed', at: NOW, about: 'sending', problem, problemCode };
  }
}
if (asked.has('by-hand') && zoe !== undefined) {
  zoe.mailbox = newPerson(ZOE, '').mailbox;
  zoe.sendsByHand = true;
}
const reasons = asked.get('on-hold');
if (reasons !== null) {
  pretend.world.onHold = reasons.split(',').map((each, at) => {
    const isNothing = each === 'lost' || each === 'cannot-read' || each === 'jobs-left';
    return onHold({
      why: each as OnHoldAnswer['why'],
      ...(isNothing ? { fingerprint: undefined, lastEntryOn: undefined } : {}),
      ...(at === 0
        ? {}
        : { id: `made-up-${String(at)}`, name: `Person ${String(at + 1)} Example` }),
    });
  });
}
if (asked.has('group')) pretend.world.adminGroup = 'unlisted-admins';
if (asked.has('accounts')) giveAccounts(pretend.world);
if (asked.has('servers')) {
  const host = 'mail.example.org';
  pretend.world.allowedServers = {
    servers: [
      { number: 1, host, port: 587, use: 'sending', mailboxes: 2 },
      { number: 2, host, port: 993, use: 'reading', mailboxes: 2 },
      { number: 4, host: '192.168.1.10', port: 1025, use: 'sending', mailboxes: 0 },
    ],
    unreadable: [3],
  };
}
const letters = asked.get('letters');
if (letters !== null && zoe !== undefined) giveLetters(zoe, Number(letters));
const left = asked.get('left');
if (left !== null && zoe !== undefined) {
  zoe.today = { limit: 50, left: Number(left), isOneMoreUsed: false };
}
const ends = Object.entries(ENDS).find(([name]) => name === asked.get('ends'))?.[1];
if (ends !== undefined && zoe !== undefined) zoe.sendEnds = ends;
if (asked.get('folder') === 'unreadable' && zoe !== undefined) zoe.folderUnreadable = true;
const why = asked.get('why');
if (why !== null && zoe !== undefined) {
  zoe.whyNotSend = why as WhyNotSend;
  if (why === 'no-mailbox') zoe.mailbox = newPerson(ZOE, '').mailbox;
}
const helper = asked.get('helper');
const ben = pretend.world.people.get(BEN);
if ((helper === 'manage' || helper === 'view') && zoe !== undefined && ben !== undefined) {
  const details = { ...zoe.person.details, name: 'Ben Example', email: 'ben@example.org' };
  const { hasConsent, givenFor, detailsVersion, setUp } = zoe.person;
  const person = { ...ben.person, ...{ details, hasConsent, givenFor, detailsVersion, setUp } };
  Object.assign(ben, { person: { ...person, mayDo: helper }, mailbox: zoe.mailbox });
  giveLetters(ben, 12);
}
const going = asked.get('going');
if (going !== null && zoe !== undefined) {
  const went = zoe.letters.slice(0, Number(going)).map(nameOf);
  const of = Math.min(zoe.today?.left ?? zoe.letters.length, zoe.letters.length);
  const later = zoe.letters.length - of;
  const held = later === 0 ? {} : { forAnotherDay: later };
  zoe.sending = { state: 'running', id: 'send-1', went, of, ...held };
}
if (asked.has('counted') && zoe !== undefined) countSomeAsSent(zoe);
if (asked.has('answered') && zoe !== undefined) {
  zoe.letters = zoe.letters.map((letter) =>
    letter.kind === 'reminder'
      ? { ...letter, answeredUnclearly: { at: '2026-12-12T10:00:00.000Z' } }
      : letter,
  );
}
if (asked.has('again') && zoe !== undefined) {
  const again = (letter: WaitingLetterAnswer): WaitingLetterAnswer => ({
    ...letter,
    to: 'privacy@new-address.example.org',
    goesAgain: { at: '2026-12-04T10:00:00.000Z' },
  });
  zoe.letters = zoe.letters.map((letter, at) => (at === 3 ? again(letter) : letter));
  zoe.requests = zoe.requests.map((request, at) => {
    if (at === 0) return { ...request, waiting: request.waiting.map(again) };
    if (at !== 10) return request;
    const notSent = { at: day(20), letter: again(waitingLetter(at)) };
    const lost = { kind: 'letter-not-sent', at: notSent.at, to: notSent.letter.to } as const;
    return { ...request, notSent, timeline: [...request.timeline, lost] };
  });
}
if (asked.has('old') && zoe !== undefined) {
  const old = { isCertain: true, changed: ['name', 'place'] } as const;
  const unsure = { isCertain: false, changed: [] } as const;
  const withOld = (letter: WaitingLetterAnswer): WaitingLetterAnswer => ({
    ...letter,
    subject: letter.subject.replaceAll('Zoe Example', 'Zoe Before'),
    text: letter.text.replaceAll('Zoe Example', 'Zoe Before').replaceAll('York', 'Leeds'),
    oldDetails: old,
    // Of a first letter that went to nobody, the removal tool writes a new one.
    ...(letter.kind === 'first-letter' ? { goesAgain: { at: day(4) } } : {}),
  });
  zoe.letters = zoe.letters.map((letter, at) =>
    at === 0 || at === 3 ? withOld(letter) : at === 1 ? { ...letter, oldDetails: unsure } : letter,
  );
  zoe.requests = zoe.requests.map((request, at) => ({
    ...request,
    ...(at === 4 ? { waiting: request.waiting.map(withOld) } : {}),
    ...(at === 6
      ? { waiting: request.waiting.map((letter) => ({ ...letter, oldDetails: unsure })) }
      : {}),
    ...(request.form && {
      sentAt: day(3),
      form: { ...request.form, oldDetails: { ...old, changed: ['name'] as const } },
    }),
    ...(at === 5 ? { setAsideByMove: { kind: 'answer', at: day(28) } as const } : {}),
  }));
}
if (asked.has('old-subject') && zoe !== undefined) {
  const withOld = (letter: WaitingLetterAnswer): WaitingLetterAnswer =>
    letter.kind === 'first-letter'
      ? letter
      : {
          ...letter,
          subject: `Re: UK GDPR erasure and objection from Zoe Before [${letter.ref}]`,
          subjectHasOldName: true,
        };
  const byHand = waitingLetter(1, {
    ...{ byHandOnly: true, kind: 'reminder', followUp: 'reminder' },
  });
  zoe.letters = [...zoe.letters, byHand].map(withOld);
  zoe.requests = zoe.requests.map((request) => ({
    ...request,
    waiting: request.waiting.map(withOld),
  }));
}
if (asked.has('undone') && zoe !== undefined) {
  const [aside, sent] = zoe.letters.slice(3, 5);
  zoe.letters = zoe.letters.map((letter) =>
    letter === aside
      ? { ...letter, didNotWork: 'set-aside' }
      : letter === sent
        ? { ...letter, didNotWork: 'mark-sent' }
        : letter,
  );
  zoe.mayArriveTwice = sent === undefined ? [] : [nameOf(sent)];
}
if (asked.has('not-covered') && zoe !== undefined) {
  const ref = refOf(0);
  const withMark = (letter: WaitingLetterAnswer): WaitingLetterAnswer =>
    letter.ref === ref ? { ...letter, notCovered: true } : letter;
  zoe.letters = zoe.letters.map(withMark);
  zoe.requests = zoe.requests.map((request) =>
    request.ref === ref
      ? {
          ...request,
          status: mapStatus({
            ...{ upstreamState: 'draft', hasFormSheet: false, ownPhoneCompany: false },
            ...{ byHandOnly: false, answer: 'not_sent', reminderAfterDays: 30, regulator: null },
            ...{ reminder: 'none', noLongerHandled: 'not-covered' },
          }),
          toDo: undefined,
          waiting: request.waiting.map(withMark),
        }
      : request,
  );
}
if (asked.has('acting') && zoe !== undefined) {
  zoe.runs = [{ ...run('run-9', 'act'), state: 'running' }];
}
const behind = asked.get('behind');
if (behind !== null && zoe !== undefined) {
  zoe.folderBehind = true;
  const oldDetails = { isCertain: false, changed: [], isBehind: true } as const;
  const mayBeOld = (letter: WaitingLetterAnswer) => ({ ...letter, oldDetails });
  zoe.letters = zoe.letters.map(mayBeOld);
  zoe.requests = zoe.requests.map((request) => ({
    ...request,
    waiting: request.waiting.map(mayBeOld),
    form: request.form && { ...request.form, oldDetails },
  }));
  if (behind === 'now') zoe.runs = [{ ...run('run-9', 'update_profile'), state: 'running' }];
}
const trail = asked.get('trail');
if (trail !== null && zoe !== undefined) giveTrails(pretend.world, zoe, Number(trail));
pretend.world.auditKeptForDays = Number(asked.get('kept') ?? 0) || undefined;
const look = asked.get('look');
if (look !== null && zoe !== undefined) {
  const begun = { ...run('run-9', 'read_replies'), outcome: undefined };
  zoe.runs = [
    look === 'on'
      ? { ...begun, state: 'running' }
      : {
          ...begun,
          state: 'failed',
          outcome:
            'The mail server did not answer, or offers no safe connection. Nothing was read, and nothing is lost.',
          problemCode: 'MAILBOX-01',
        },
    ...zoe.runs,
  ];
  zoe.remindersWait = true;
}
if (asked.has('link') && zoe !== undefined) {
  const wantsLink = { kind: 'click_link' } as const;
  zoe.replies = zoe.replies.map((one) => (one.waitsToBeRead ? { ...one, ...wantsLink } : one));
  zoe.requests = zoe.requests.map((request) => ({
    ...request,
    timeline: request.timeline.map((entry) =>
      entry.kind === 'reply' && entry.reply.waitsToBeRead
        ? { ...entry, reply: { ...entry.reply, ...wantsLink } }
        : entry,
    ),
  }));
}
if (asked.has('old-texts') && zoe !== undefined) {
  zoe.replies = zoe.replies.map((reply, at) => ({
    ...reply,
    receivedAt: at === 0 ? '2026-05-20T08:00:00.000Z' : '2026-11-20T08:00:00.000Z',
  }));
}
if (asked.has('damaged-choice') && zoe !== undefined) {
  zoe.person.replyTexts = 'nothing';
  zoe.choiceIsDamaged = true;
}
const leftOut = asked.get('left-out');
if (leftOut !== null && zoe !== undefined) {
  if (leftOut === 'over') {
    // Its letter went so long ago that the 30 days before a reminder and the 14 after it are over.
    const sentAt = '2026-11-02T10:00:00.000Z';
    zoe.requests = zoe.requests.map((one) =>
      one.ref === refOf(10)
        ? { ...one, sentAt, timeline: one.timeline.map((entry) => ({ ...entry, at: sentAt })) }
        : one,
    );
  }
  const why = leftOut === 'unclear' ? 'unclear' : 'left-out';
  keepRemindersBack(zoe, [{ ref: refOf(10), followUp: 'reminder' }], why);
}
const meaning = asked.get('meaning');
if (meaning !== null && zoe !== undefined) {
  if (meaning === 'helper') zoe.person.mayDo = 'manage';
  if (meaning === 'fails') {
    zoe.cannotAct = true;
    zoe.actEnds = {
      outcome: 'The removal tool wrote no answer to this company, so none waits here.',
    };
  } else {
    const unclear = { kind: 'reminder', followUp: 'reminder' } as const;
    const waiting = [waitingLetter(5, { ...unclear, answeredUnclearly: { at: day(20) } })];
    zoe.letters = [...zoe.letters, ...waiting];
    zoe.requests = zoe.requests.map((one) => (one.ref === refOf(5) ? { ...one, waiting } : one));
  }
}
if (asked.has('invited')) giveInvitations(pretend.world);
window.history.replaceState(null, '', asked.get('at') ?? '/');
const links = new LinkInAddress();

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
const drawn = createRoot(root);
const draw = (time: number): void => {
  drawn.render(
    <StrictMode>
      {/* It tells the tabs of the real app nothing, and hears nothing from them. */}
      <App
        key={time}
        fetch={pretend.fetch}
        tabs={NO_OTHER_TABS}
        links={links}
        leaveTo={(address) => {
          // There is no page of a service here, so this is already the way back.
          if (address === SIGN_OUT_THERE.goTo) {
            const back = `${SIGNED_OUT_ADDRESS}?state=${SIGN_OUT_THERE.sentBackWith}`;
            window.history.replaceState(null, '', back);
          } else {
            Object.assign(pretend.world, {
              ...{ signedIn: true, signedInWith: 'service', hasSignedInAnew: true },
            });
          }
          draw(time + 1);
        }}
      />
    </StrictMode>,
  );
};
draw(0);

function giveInvitations(world: World): void {
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  world.invitations = [
    { id: 'link-a', email: 'kim@example.org', endsAt: inDays(6.9), isOpen: true, token: 'made-up' },
    { id: 'link-b', email: 'lee@example.org', endsAt: inDays(0.5), isOpen: true, token: 'b' },
    { id: 'link-c', email: 'max@example.org', endsAt: inDays(-2), isOpen: false, token: 'c' },
  ];
  world.damagedLinks = [{ id: 'link-d' }];
  world.passwordLinks = [
    { id: 'link-e', account: NADIA, endsAt: inDays(0.9), token: 'new-password' },
  ];
}

function giveAccounts(world: World): void {
  const more = (
    [
      ['Alexandra Constantinopoulos-Example', 'admin', 'active', ['password', 'service']],
      ['Mia Example', 'user', 'active', ['service']],
      ['Omar Example', 'admin', 'disabled', ['service']],
      ['Paul Example', 'user', 'active', ['another-service']],
    ] as const
  ).map(([displayName, role, status, has], at) => ({
    ...{ id: `00000000-0000-4000-8000-0000000000b${String(at)}`, displayName, role, status, has },
    email: `${displayName.toLowerCase().replaceAll(' ', '.')}@example.org`,
  }));
  world.otherAccounts = [...world.otherAccounts, ...more];
}

function workLike(work: string, isFirst: boolean): NonNullable<PersonWorld['work']> {
  if (work === 'running') {
    return { running: { ...run('run-9', isFirst ? 'prepare' : 'read_replies'), state: 'running' } };
  }
  if (work !== 'held') return { stuck: work as Stuck };
  return { stuck: 'on-hold', hold: { why: 'cut-off', since: NOW, adminsWereTold: true } };
}
