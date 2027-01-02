import {
  CredentialStore,
  Secret,
  approvalFingerprint,
  asAuditEntryId,
  asEventId,
  asJobId,
  asPersonId,
  asReplyId,
  asRequestRef,
  asSendId,
  formFingerprint,
  newEvent,
  storeMailTest,
  type PasswordHasher,
  type SecretBox,
  whatToAct,
  type WaitingLetter,
} from '@unlisted/core';
import {
  createAllowedMailServers,
  createAuditRepository,
  createChannelRepository,
  createEventRepository,
  createJobRepository,
  createKnownPeople,
  createMailboxLookRepository,
  createPersonRepository,
  createReplyRepository,
  createRequestRepository,
  createSendingRepository,
  credentialRepositoryFor,
  type SqliteAppDatabase,
} from '@unlisted/db';
import { RandomTokenGenerator } from '@unlisted/auth-local';
import { eq } from 'drizzle-orm';
import { NodeTextHash } from '../../infrastructure/node-text-hash.js';
import { markOfAnswer } from '../../replies/reply-meanings.js';
import {
  ANN,
  CALLERS,
  HELPERS,
  HOUSEHOLDS,
  NOW,
  consentOf,
  emailOf,
  mailSettingsOf,
  waitingLetterOf,
  type Household,
  type Things,
} from './callers.test-helper.js';

/**
 * What the database holds when a request of the access matrix comes: the accounts, and for Ann, for her second
 * person Cleo and for Ben everything that the app stores about somebody.
 *
 * A route that shows something new needs that thing here, for all of them. Put the mark that fits
 * (`Household.marks`) into every text of it: the matrix finds it by that. If an address or a body names the
 * thing, its id goes into `Things`.
 */

/** Of every account. */
export const PASSWORD = 'marker horse battery staple';

/** What stands behind the # of the link that somebody was invited with. */
export const invitationTokenOf = ({ invitation }: Things): string => `token-of-${invitation}`;

/** The same for the link for a new password. */
export const accountLinkTokenOf = ({ link }: Things): string => `token-of-${link}`;

export async function store(
  database: SqliteAppDatabase,
  { hasher, secretBox }: { readonly hasher: PasswordHasher; readonly secretBox: SecretBox },
): Promise<void> {
  const { db, schema } = database;
  for (const caller of CALLERS) {
    if (caller.kind === 'nobody') continue;
    const { accountId: id, kind } = caller;
    const email = emailOf(id);
    await db.insert(schema.account).values({
      id,
      displayName: email.replace('@example.org', ''),
      email,
      role: kind === 'admin' ? 'admin' : 'user',
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    });
    const passwordHash = await hasher.hash(new Secret(PASSWORD));
    await db.insert(schema.localLogin).values({ accountId: id, loginName: email, passwordHash });
    await createAuditRepository(database, { now: () => NOW }).add({
      ...{ id: asAuditEntryId(id), personId: undefined, accountId: id },
      action: 'login',
      details: {},
    });
  }
  for (const its of HOUSEHOLDS) await storeHousehold(database, its, secretBox);
  // By an admin who asks for nothing here, so that it is clear that using one is about nobody else.
  const madeBy = 'eeeeeeee-0000-4000-8000-000000000001';
  await db.insert(schema.account).values({
    ...{ id: madeBy, displayName: 'Whoever invites', email: 'whoever.invites@example.org' },
    ...{ role: 'admin', status: 'active', createdAt: NOW, updatedAt: NOW },
  });
  const hashOf = (token: string) => new RandomTokenGenerator().hashOf(new Secret(token));
  const open = {
    ...{ sentByMail: false, madeBy, madeAt: NOW, endsAt: new Date(NOW.getTime() + 86_000_000) },
  };
  // Cleo has the same owner as Ann, so the two share the link of that account.
  const withLink = new Set<string>();
  for (const { name, accountId, things } of HOUSEHOLDS) {
    await db.insert(schema.accountLink).values({
      ...{ id: things.invitation, purpose: 'invitation', email: `invited-${name}@example.org` },
      ...{ tokenHash: hashOf(invitationTokenOf(things)), ...open },
    });
    if (withLink.has(accountId)) continue;
    withLink.add(accountId);
    await db.insert(schema.accountLink).values({
      ...{ id: things.link, purpose: 'new-password', accountId },
      ...{ tokenHash: hashOf(accountLinkTokenOf(things)), ...open },
    });
  }
  const { host, port } = mailSettingsOf('').sending;
  await createAllowedMailServers(database).add({ host, port, use: 'sending' });
}

async function storeHousehold(
  database: SqliteAppDatabase,
  { name, accountId, things, marks }: Household,
  secretBox: SecretBox,
): Promise<void> {
  const { db, schema } = database;
  const personId = asPersonId(things.personId);
  const [[text], [ofChannel], [secret]] = [marks.person, marks.channel, marks.secret];
  const helpers = name === ANN.name ? HELPERS : [];

  await createPersonRepository(database).add({
    id: personId,
    owner: accountId,
    displayName: text,
    startingSet: 'people-search',
    workContacts: false,
    reviewMode: 'every_batch',
    profile: { name: text, email: `${text}@example.org`, city: text, place: 'uk' },
    consent: consentOf(text, accountId),
  });
  await createKnownPeople(database, { now: () => NOW }).recordFolder(personId);
  for (const helper of helpers) {
    const share = { personId, accountId: helper.accountId };
    await db.insert(schema.personAccess).values({ ...share, rights: helper.right });
    for (const permission of helper.permissions) {
      await db.insert(schema.personPermission).values({ ...share, permission });
    }
  }

  const ref = asRequestRef(things.ref);
  const reminder = waitingLetterOf(text, things.ref);
  const { byHandOnly: _, followUp: __, ...letter } = reminder;
  await createRequestRepository(database).save(personId, '', {
    readAt: NOW,
    readFrom: undefined,
    changed: [
      {
        ref,
        brokerKey: `broker-${name}`,
        brokerName: text,
        ownPhoneCompany: false,
        state: 'sent',
        via: 'email',
        sentAt: NOW,
        answer: 'not_sent',
        reminder: 'none',
        sendRefused: false,
        byHandOnly: false,
        lastEvent: text,
        log: [text],
      },
    ],
    removed: [],
    waiting: [reminder],
    sent: [{ ...letter, kind: 'first-letter', sentAt: NOW }],
  });
  await storeSend(database, { accountId, things }, reminder);
  // A page that goes on from the newer one has the older one on it, with the name of the company.
  for (const [id, minutes] of [
    [things.auditId, 1],
    [things.auditId.replace(/2$/, 'c'), 2],
  ] as const) {
    const before = new Date(NOW.getTime() - minutes * 60_000);
    await createAuditRepository(database, { now: () => before }).add({
      ...{ id: asAuditEntryId(id), personId, accountId },
      action: 'letter-skipped',
      details: { request: ref },
    });
  }

  const jobId = asJobId(things.jobId);
  const job = { id: jobId, personId, kind: 'prepare', arguments: {}, createdAt: NOW } as const;
  await createJobRepository(database).add({ ...job, requestedBy: accountId });

  await createReplyRepository(database).add(personId, [
    {
      mailId: `<${things.replyId}@example.org>`,
      reply: {
        id: asReplyId(things.replyId),
        ref,
        receivedAt: NOW,
        storedAt: NOW,
        kind: 'wants_id',
        content: { sender: text, subject: text, text, isCut: false, hasAttachments: false },
      },
    },
  ]);
  await createMailboxLookRepository(database).save(personId, {
    ...{ jobId, startedAt: NOW, gotToEnd: true, whyNot: undefined },
    ...{ newReplies: 1, unclearMail: 0, hadMore: false },
  });
  await createEventRepository(database).add(
    {
      ...newEvent('reply_received', personId, NOW, { requests: [ref] }),
      id: asEventId(things.messageId),
      jobId,
    },
    [accountId, ...helpers.map((helper) => helper.accountId)],
  );

  const ids = { newId: () => things.connectionId };
  const credentials = new CredentialStore(credentialRepositoryFor(database), secretBox, ids);
  await credentials.saveMailConnection({
    id: undefined,
    personId,
    kind: 'smtp',
    preset: undefined,
    settings: mailSettingsOf(text),
    secret: new Secret(secret),
  });
  // Their folder is empty now, so they are on hold.
  const left = { kind: 'left', fingerprint: 'made-up' } as const;
  await createRequestRepository(database).replaceMark(personId, { kind: 'none' }, left);
  // For the page of the admins. Nobody else is told.
  const admins = CALLERS.flatMap((caller) => (caller.kind === 'admin' ? [caller.accountId] : []));
  const held = newEvent('work_on_hold', personId, NOW);
  await createEventRepository(database).add(
    { ...held, id: asEventId(`hold-of-${name}`), jobId },
    admins,
  );
  const repository = credentialRepositoryFor(database);
  const [saved] = await repository.listMailConnections(personId);
  const passed = storeMailTest({ state: 'passed', refused: 0 }, NOW);
  await repository.recordMailTest(personId, saved?.id ?? '', saved?.sealedSecret ?? '', passed);
  await createChannelRepository(database).add({
    id: things.channelId,
    accountId,
    kind: 'ntfy',
    settings: { server: 'https://ntfy.example.org', topic: ofChannel },
    isEnabled: true,
    kinds: ['job_failed'],
  });
  await credentials.saveChannelSecret(accountId, things.channelId, new Secret(secret));
}

/** Somebody approved a letter, and the mail server did not take it, so it waits again. */
async function storeSend(
  database: SqliteAppDatabase,
  { accountId, things }: Pick<Household, 'accountId' | 'things'>,
  { to: _, subject: __, text: ___, byHandOnly: ____, ...letter }: WaitingLetter,
): Promise<void> {
  const { db, schema } = database;
  const [personId, sendId] = [asPersonId(things.personId), asSendId(things.sendId)];
  const { listVersion } = things;
  // Known from the start, because a page sends it back.
  const setVersion = () =>
    db
      .insert(schema.readModel)
      .values({ personId, version: 1, lettersVersion: listVersion })
      .onConflictDoUpdate({
        target: schema.readModel.personId,
        set: { lettersVersion: listVersion },
      });
  await setVersion();
  const approval = {
    ...{ id: sendId, personId, listVersion, profileVersion: 1, sendAllTheSame: false },
    ...{ consent: things.consent, mailbox: things.mailbox, approvedBy: accountId, approvedAt: NOW },
    letters: [{ ...letter, part: 'send', fingerprint: things.letter }],
  } as const;
  const id = asJobId(things.sendId.replace(/9$/, 'a'));
  const sendings = createSendingRepository(database, { now: () => NOW });
  const entry = { accountId, action: 'batch-approved', details: { letters: 1 } } as const;
  await sendings.approve(
    { ...approval, fingerprint: approvalFingerprint(approval, new NodeTextHash()) },
    { id, requestedBy: accountId, createdAt: NOW },
    { ...entry, id: asAuditEntryId(things.sendId.replace(/9$/, 'b')), personId },
  );
  const jobs = createJobRepository(database);
  await jobs.claimNext({ mark: 'mark', startedAt: NOW, except: [] });
  const { ref, followUp } = letter;
  const outcomes = [
    { ref, ...(followUp === undefined ? {} : { followUp }), state: 'refused' },
  ] as const;
  const end = { at: NOW, mayHaveGone: 'none', tries: 1, isOneMore: false, outcomes } as const;
  await sendings.end(personId, sendId, end, []);
  await jobs.finish({ id, mark: 'mark' }, { state: 'done', exitCode: 0, finishedAt: NOW });
  // The end of a send makes another one, and nobody knows it before.
  await setVersion();
}

/** Nobody knows whether the letter of the last send went. Then nothing else can be sent. */
export async function withAnOpenQuestion({ db, schema }: SqliteAppDatabase): Promise<void> {
  await db.update(schema.sendingLetter).set({ state: 'open' });
}

/** The same, and somebody has said that they cannot tell. */
export async function withAnUnsureAnswer({ db, schema }: SqliteAppDatabase): Promise<void> {
  await db.update(schema.sendingLetter).set({ state: 'cannot-tell' });
}

/** The last look into each mailbox is over and failed, so reminders wait. */
export async function withAFailedLook({ db, schema }: SqliteAppDatabase): Promise<void> {
  await db.update(schema.job).set({ state: 'failed', finishedAt: NOW });
  await db.update(schema.mailboxLook).set({ gotToEnd: false });
}

/** Nobody has a mailbox, so somebody can choose to send every letter by hand. */
export async function withoutAMailbox({ db, schema }: SqliteAppDatabase): Promise<void> {
  await db.delete(schema.mailConnection);
}

/** Nobody looks into a mailbox before that. */
export async function afterTheSetUp({ db, schema }: SqliteAppDatabase): Promise<void> {
  await db.update(schema.person).set({ status: 'set-up' });
}

/** Nobody has fetched the text of the reply, so somebody can paste it. */
export async function withoutTheText({ db, schema }: SqliteAppDatabase): Promise<void> {
  const none = {
    sender: null,
    subject: null,
    text: null,
    noContentBecause: 'not-fetched',
  } as const;
  await db.update(schema.reply).set(none);
}

const FORM_TEXT = 'Please delete what you have about me.';
/** The company of this request has a form, and it waits. */
export const formOf = (ref: string): string =>
  formFingerprint({ ref: asRequestRef(ref), formText: FORM_TEXT }, new NodeTextHash());
export async function withAForm({ db, schema }: SqliteAppDatabase): Promise<void> {
  await db.update(schema.requestView).set({ state: 'draft', via: 'form', formText: FORM_TEXT });
}

/** Every request ended with a refusal, and no letter waits, so all that is left is to complain. */
export async function withAComplaint({ db, schema }: SqliteAppDatabase): Promise<void> {
  await db.update(schema.requestView).set({ state: 'refused' });
  await db.delete(schema.letter).where(eq(schema.letter.status, 'waiting'));
}

/** Everybody set the reminder aside that waits, so none goes to that company until they undo it. */
export async function withAReminderLeftOut(database: SqliteAppDatabase): Promise<void> {
  const sendings = createSendingRepository(database, { now: () => NOW });
  for (const { accountId, things } of HOUSEHOLDS) {
    const reminder = {
      ...{ ref: asRequestRef(things.ref), followUp: 'reminder' },
      fingerprint: things.letter,
    };
    await sendings.act(asPersonId(things.personId), whatToAct('set-aside', [reminder]), {
      ...{ id: asJobId(`set-aside-${things.ref}`), requestedBy: accountId, createdAt: NOW },
    });
  }
}

/** The app cannot tell what the answer means, and no letter waits. So somebody can say what it means. */
export async function withAnUnclearAnswer({ db, schema }: SqliteAppDatabase): Promise<void> {
  await db.update(schema.reply).set({ class: 'unclear' });
  await db.delete(schema.letter).where(eq(schema.letter.status, 'waiting'));
}
/** What the page of that answer sends back. */
export const seenOf = ({ replyId }: Things): string => {
  const text = HOUSEHOLDS.find(({ things }) => things.replyId === replyId)?.marks.person[0] ?? '';
  const content = { sender: text, subject: text, text, isCut: false, hasAttachments: false };
  const answer = { id: asReplyId(replyId), content };
  return markOfAnswer(answer, { state: 'sent' }, [], new NodeTextHash());
};
