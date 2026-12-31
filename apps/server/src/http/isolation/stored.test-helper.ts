import {
  CredentialStore,
  Secret,
  asEventId,
  asJobId,
  asPersonId,
  asReplyId,
  asRequestRef,
  newEvent,
  type PasswordHasher,
  type SecretBox,
} from '@unlisted/core';
import {
  createChannelRepository,
  createEventRepository,
  createJobRepository,
  createKnownPeople,
  createPersonRepository,
  createReplyRepository,
  createRequestRepository,
  credentialRepositoryFor,
  type SqliteAppDatabase,
} from '@unlisted/db';
import { FakeClock } from '@unlisted/testing';
import {
  ANN,
  CALLERS,
  HELPERS,
  HOUSEHOLDS,
  emailOf,
  type Household,
} from './callers.test-helper.js';

/**
 * What the database holds when a request of the access matrix comes: the accounts, and for Ann, for her second
 * person Cleo and for Ben everything that the app stores about somebody.
 *
 * A route that shows something new needs that thing here, for all of them. Put the mark that fits
 * (`Household.marks`) into every text of it: the matrix finds it by that. If an address or a body names the
 * thing, its id goes into `Things`.
 */

export const NOW = new Date('2026-12-31T08:00:00Z');
/** Of every account. */
export const PASSWORD = 'marker horse battery staple';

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
  }
  for (const its of HOUSEHOLDS) await storeHousehold(database, its, secretBox);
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
    consent: { givenBy: accountId, givenAt: NOW, givenFor: 'self', wording: text },
  });
  for (const helper of helpers) {
    const share = { personId, accountId: helper.accountId };
    await db.insert(schema.personAccess).values({ ...share, rights: helper.right });
    for (const permission of helper.permissions) {
      await db.insert(schema.personPermission).values({ ...share, permission });
    }
  }

  const jobId = asJobId(things.jobId);
  const job = { id: jobId, personId, kind: 'prepare', arguments: {}, createdAt: NOW } as const;
  await createJobRepository(database).add({ ...job, requestedBy: accountId });

  const ref = asRequestRef(things.ref);
  const letter = { ref, kind: 'first-letter', brokerName: text, subject: text, text } as const;
  const to = 'privacy@broker.example.org';
  await createRequestRepository(database).save(personId, '', {
    readAt: NOW,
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
    waiting: [{ ...letter, kind: 'reminder', followUp: 'reminder', to, byHandOnly: false }],
    sent: [{ ...letter, to, sentAt: NOW }],
  });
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
    settings: { user: text },
    secret: new Secret(secret),
  });
  // Their folder is empty now, so they are on hold.
  const left = { kind: 'left', fingerprint: 'made-up' } as const;
  await createRequestRepository(database).replaceMark(personId, { kind: 'none' }, left);
  await createKnownPeople(database, new FakeClock(NOW)).recordFolder(personId);
  // For the page of the admins. Nobody else is told.
  const admins = CALLERS.flatMap((caller) => (caller.kind === 'admin' ? [caller.accountId] : []));
  const held = newEvent('work_on_hold', personId, NOW);
  await createEventRepository(database).add(
    { ...held, id: asEventId(`hold-of-${name}`), jobId },
    admins,
  );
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
