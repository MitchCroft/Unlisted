import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  AccountRole,
  AnswerProgress,
  AppEvent,
  ConsentFor,
  DeliveryProblem,
  EventKind,
  EventSeverity,
  HowOften,
  JobArguments,
  JobFailure,
  JobKind,
  JobOrigin,
  JobState,
  News,
  LetterPart,
  LetterState,
  MailUse,
  NoContentBecause,
  PersonRight,
  ReminderProgress,
  ReplyOrigin,
  ReplyTexts,
  Said,
  SendEnded,
  SendStop,
  SignInMethod,
  StartingSet,
  UpstreamRequest,
  WaitingForm,
  WaitingLetter,
} from '@unlisted/core';
import type {
  AuditDetails,
  AuthProviderKind,
  Settings,
  StoredDetails,
  StoredNotSent,
} from './types.js';

/**
 * The Postgres schema. It mirrors `sqlite.ts`, which carries the comments on each column; a test
 * fails if the two differ. After a change run `npm run generate -w @unlisted/db`.
 */

const time = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });
const flag = boolean;
const json = jsonb;

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    displayName: text('display_name').notNull(),
    email: text('email').notNull(),
    role: text('role').$type<AccountRole>().notNull(),
    status: text('status').notNull(),
    createdAt: time('created_at').notNull(),
    updatedAt: time('updated_at').notNull(),
    addressKnownBy: text('address_known_by').notNull().default('nobody'),
  },
  (table) => [
    index('account_email_idx').on(table.email),
    check('account_role_check', sql`${table.role} in ('admin', 'user')`),
  ],
);

export const localLogin = pgTable(
  'local_login',
  {
    accountId: text('account_id')
      .primaryKey()
      .references(() => account.id, { onDelete: 'cascade' }),
    loginName: text('login_name').notNull(),
    passwordHash: text('password_hash').notNull(),
  },
  (table) => [uniqueIndex('local_login_name_idx').on(table.loginName)],
);

export const session = pgTable(
  'session',
  {
    tokenHash: text('token_hash').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    method: text('method').$type<SignInMethod>().notNull(),
    startedAt: time('started_at').notNull(),
    lastSeenAt: time('last_seen_at').notNull(),
    encryptedRefreshToken: text('encrypted_refresh_token'),
    answeredAt: time('answered_at'),
    askedAt: time('asked_at'),
  },
  (table) => [
    index('session_account_idx').on(table.accountId),
    check('session_method_check', sql`${table.method} in ('local', 'service')`),
  ],
);

export const accountLink = pgTable(
  'account_link',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    purpose: text('purpose').notNull(),
    accountId: text('account_id').references(() => account.id, { onDelete: 'cascade' }),
    email: text('email'),
    sentByMail: flag('sent_by_mail').notNull(),
    madeBy: text('made_by').references(() => account.id, { onDelete: 'cascade' }),
    madeAt: time('made_at').notNull(),
    endsAt: time('ends_at').notNull(),
  },
  (table) => [
    uniqueIndex('account_link_token_idx').on(table.tokenHash),
    index('account_link_account_idx').on(table.accountId),
    index('account_link_ends_idx').on(table.endsAt),
  ],
);

export const authProvider = pgTable(
  'auth_provider',
  {
    id: text('id').primaryKey(),
    kind: text('kind').$type<AuthProviderKind>().notNull(),
    config: json('config').$type<Settings>().notNull(),
    encryptedSecret: text('encrypted_secret'),
    enabled: flag('enabled').notNull(),
    autoProvision: flag('auto_provision').notNull().default(false),
    allowedEmailDomains: json('allowed_email_domains').$type<readonly string[]>().notNull(),
    groupRules: json('group_rules').$type<Settings>().notNull(),
    defaultRole: text('default_role').$type<AccountRole>().notNull().default('user'),
  },
  (table) => [
    check('auth_provider_kind_check', sql`${table.kind} in ('local', 'oidc')`),
    check('auth_provider_default_role_check', sql`${table.defaultRole} in ('admin', 'user')`),
  ],
);

export const identity = pgTable(
  'identity',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    emailAtLogin: text('email_at_login').notNull(),
    emailVerified: flag('email_verified').notNull(),
  },
  (table) => [
    uniqueIndex('identity_issuer_subject_idx').on(table.issuer, table.subject),
    /** One person of a service for each account. */
    uniqueIndex('identity_account_issuer_idx').on(table.accountId, table.issuer),
  ],
);

/**
 * Whom somebody has disconnected from their account, so that the next sign-in there makes no other account.
 * It is a table of its own, and no mark on the identity: whatever looks for a way to sign in does not find it
 * there, whether or not it knows of this.
 */
export const disconnectedIdentity = pgTable(
  'disconnected_identity',
  {
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.issuer, table.subject] }),
    index('disconnected_identity_account_idx').on(table.accountId),
  ],
);

export const person = pgTable(
  'person',
  {
    id: text('id').primaryKey(),
    ownerAccountId: text('owner_account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'restrict' }),
    displayName: text('display_name').notNull(),
    fullName: text('full_name'),
    email: text('email'),
    otherEmails: json('other_emails').$type<readonly string[]>().notNull().default([]),
    replyOnly: flag('reply_only').notNull().default(false),
    city: text('city'),
    region: text('region'),
    country: text('country'),
    jurisdiction: text('jurisdiction'),
    profileVersion: integer('profile_version').notNull().default(0),
    startingSet: text('starting_set').$type<StartingSet>().notNull().default('people-search'),
    workContacts: flag('work_contacts').notNull().default(false),
    replyTexts: text('reply_texts').$type<ReplyTexts>().notNull().default('read-by-the-app'),
    /** For how many days they are kept (`KeptFor`). Empty: until somebody deletes them. As `replyTexts`. */
    replyTextsKeptFor: integer('reply_texts_kept_for').default(365),
    reviewMode: text('review_mode').notNull(),
    autopilot: flag('autopilot').notNull().default(false),
    status: text('status').notNull(),
    sendsByHand: flag('sends_by_hand').notNull().default(false),
    folderMadeAt: time('folder_made_at'),
    folderProfileVersion: integer('folder_profile_version'),
  },
  (table) => [index('person_owner_idx').on(table.ownerAccountId)],
);

export const consent = pgTable(
  'consent',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    profileVersion: integer('profile_version').notNull(),
    givenBy: text('given_by').notNull(),
    givenAt: time('given_at').notNull(),
    givenFor: text('given_for').$type<ConsentFor>().notNull(),
    wording: text('wording').notNull(),
  },
  (table) => [
    primaryKey({ name: 'consent_pk', columns: [table.personId, table.number] }),
    check('consent_given_for_check', sql`${table.givenFor} in ('self', 'guardian')`),
  ],
);

export const consentTakenBack = pgTable(
  'consent_taken_back',
  {
    personId: text('person_id').notNull(),
    number: integer('number').notNull(),
    takenBackBy: text('taken_back_by').notNull(),
    takenBackAt: time('taken_back_at').notNull(),
  },
  (table) => [
    primaryKey({ name: 'consent_taken_back_pk', columns: [table.personId, table.number] }),
    foreignKey({
      name: 'consent_taken_back_consent_fk',
      columns: [table.personId, table.number],
      foreignColumns: [consent.personId, consent.number],
    }).onDelete('cascade'),
  ],
);

export const personAccess = pgTable(
  'person_access',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    rights: text('rights').$type<PersonRight>().notNull(),
  },
  (table) => [
    primaryKey({ name: 'person_access_pk', columns: [table.personId, table.accountId] }),
    index('person_access_account_idx').on(table.accountId),
    check('person_access_rights_check', sql`${table.rights} in ('view', 'manage')`),
  ],
);

export const personPermission = pgTable(
  'person_permission',
  {
    personId: text('person_id').notNull(),
    accountId: text('account_id').notNull(),
    permission: text('permission').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'person_permission_pk',
      columns: [table.personId, table.accountId, table.permission],
    }),
    foreignKey({
      name: 'person_permission_share_fk',
      columns: [table.personId, table.accountId],
      foreignColumns: [personAccess.personId, personAccess.accountId],
    }).onDelete('cascade'),
  ],
);

export const mailConnection = pgTable(
  'mail_connection',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    preset: text('preset'),
    settings: json('settings').$type<Settings>().notNull(),
    encryptedSecret: text('encrypted_secret'),
    lastTestAt: time('last_test_at'),
    lastTestResult: text('last_test_result'),
  },
  (table) => [index('mail_connection_person_idx').on(table.personId)],
);

export const allowedMailServer = pgTable(
  'allowed_mail_server',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    host: text('host').notNull(),
    port: integer('port').notNull(),
    use: text('use').$type<MailUse>().notNull(),
  },
  (table) => [uniqueIndex('allowed_mail_server_idx').on(table.host, table.port, table.use)],
);

export const notificationChannel = pgTable(
  'notification_channel',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    settings: json('settings').$type<Settings>().notNull(),
    encryptedSecret: text('encrypted_secret'),
    enabled: flag('enabled').notNull(),
    eventFilters: json('event_filters').$type<readonly EventKind[]>().notNull(),
    failedAt: time('failed_at'),
    failure: text('failure').$type<DeliveryProblem>(),
  },
  (table) => [index('notification_channel_account_idx').on(table.accountId)],
);

export const job = pgTable(
  'job',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<JobKind>().notNull(),
    state: text('state').$type<JobState>().notNull(),
    arguments: json('arguments').$type<JobArguments>().notNull().default({}),
    origin: text('origin').$type<JobOrigin | 'person'>().notNull().default('person'),
    requestedBy: text('requested_by').references(() => account.id, { onDelete: 'set null' }),
    createdAt: time('created_at').notNull(),
    startedAt: time('started_at'),
    finishedAt: time('finished_at'),
    exitCode: integer('exit_code'),
    logRef: text('log_ref'),
    attempt: integer('attempt').notNull().default(1),
    sequence: integer('sequence').notNull().default(0),
    mark: text('mark').notNull().default(''),
    beat: integer('beat').notNull().default(0),
    failure: text('failure').$type<JobFailure>(),
    toldAt: time('told_at'),
  },
  (table) => [
    index('job_person_idx').on(table.personId, table.createdAt),
    index('job_state_idx').on(table.state, table.createdAt),
    index('job_untold_idx')
      .on(table.finishedAt)
      .where(sql`${table.failure} is not null and ${table.toldAt} is null`),
    uniqueIndex('job_one_running_per_person')
      .on(table.personId)
      .where(sql`${table.state} = 'running'`),
    uniqueIndex('job_one_open_of_schedule')
      .on(table.origin)
      .where(sql`${table.origin} = 'schedule' and ${table.state} in ('queued', 'running')`),
  ],
);

export const event = pgTable(
  'event',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<EventKind>().notNull(),
    severity: text('severity').$type<EventSeverity>().notNull(),
    payload: json('payload').$type<AppEvent['payload']>().notNull(),
    occurredAt: time('occurred_at').notNull(),
    jobId: text('job_id'),
  },
  (table) => [
    index('event_person_idx').on(table.personId, table.occurredAt),
    uniqueIndex('event_once_per_job').on(table.personId, table.kind, table.jobId),
  ],
);

export const notification = pgTable(
  'notification',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    eventId: text('event_id')
      .notNull()
      .references(() => event.id, { onDelete: 'cascade' }),
    readAt: time('read_at'),
  },
  (table) => [
    primaryKey({ name: 'notification_pk', columns: [table.accountId, table.eventId] }),
    index('notification_event_idx').on(table.eventId),
  ],
);

export const requestView = pgTable(
  'request_view',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    brokerName: text('broker_name').notNull(),
    state: text('state').notNull(),
    sentAt: time('sent_at'),
    dueAt: time('due_at'),
    nextAction: text('next_action'),
    brokerKey: text('broker_key').notNull().default(''),
    ownPhoneCompany: flag('own_phone_company').notNull().default(false),
    via: text('via').$type<UpstreamRequest['via']>().notNull().default('unknown'),
    law: text('law'),
    reminderAfterDays: integer('reminder_after_days'),
    answer: text('answer').$type<AnswerProgress>().notNull().default('unknown'),
    reminder: text('reminder').$type<ReminderProgress>().notNull().default('unknown'),
    remindedAt: time('reminded_at'),
    noticeDueAt: time('notice_due_at'),
    sendRefused: flag('send_refused').notNull().default(false),
    byHandOnly: flag('by_hand_only').notNull().default(false),
    lastEvent: text('last_event'),
    theirRef: text('their_ref'),
    bouncedTo: text('bounced_to'),
    formText: text('form_text'),
    log: json('log').$type<readonly string[]>().notNull().default([]),
    /** The `Message-ID` of the newest letter that upstream sent. */
    lastLetterId: text('last_letter_id'),
    /** `LetterNotSent`: its letter was taken for one that went. Nothing else says so. */
    notSent: json('not_sent').$type<StoredNotSent>(),
    /** `KnownDetails`: with which details of the person its texts were written. Nothing else says so. */
    details: json('details').$type<StoredDetails>(),
    checksum: text('checksum').notNull().default(''),
  },
  (table) => [primaryKey({ name: 'request_view_pk', columns: [table.personId, table.requestRef] })],
);

export const complaintPutAway = pgTable(
  'complaint_put_away',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    about: text('about').notNull(),
  },
  (table) => [
    primaryKey({ name: 'complaint_put_away_pk', columns: [table.personId, table.requestRef] }),
  ],
);

export const reminderKeptBack = pgTable(
  'reminder_kept_back',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    reason: text('reason').notNull(),
    since: time('since').notNull(),
    checksum: text('checksum').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'reminder_kept_back_pk',
      columns: [table.personId, table.requestRef, table.reason],
    }),
  ],
);

export const letter = pgTable(
  'letter',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    status: text('status').$type<'waiting' | 'sent'>().notNull(),
    number: integer('number').notNull(),
    requestRef: text('request_ref').notNull(),
    followUp: text('follow_up'),
    kind: text('kind').$type<WaitingLetter['kind']>().notNull(),
    brokerName: text('broker_name').notNull(),
    recipient: text('recipient'),
    subject: text('subject'),
    sentAt: time('sent_at'),
    byHandOnly: flag('by_hand_only').notNull().default(false),
    text: text('text').notNull(),
  },
  (table) => [
    primaryKey({ name: 'letter_pk', columns: [table.personId, table.status, table.number] }),
    index('letter_request_idx').on(table.personId, table.requestRef),
    check('letter_status_check', sql`${table.status} in ('waiting', 'sent')`),
  ],
);

export const readModel = pgTable('read_model', {
  personId: text('person_id')
    .primaryKey()
    .references(() => person.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  readAt: time('read_at'),
  readFrom: text('read_from'),
  fingerprint: text('fingerprint'),
  lettersVersion: text('letters_version').notNull().default(''),
});

export const sending = pgTable(
  'sending',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    jobId: text('job_id').notNull(),
    approvedBy: text('approved_by').notNull(),
    approvedAt: time('approved_at').notNull(),
    listVersion: text('list_version').notNull(),
    profileVersion: integer('profile_version').notNull(),
    sendAllTheSame: flag('send_all_the_same').notNull(),
    consent: text('consent').notNull(),
    mailbox: text('mailbox').notNull(),
    fingerprint: text('fingerprint').notNull(),
    beganAt: time('began_at'),
    keptBefore: integer('kept_before').notNull().default(0),
    tries: integer('tries').notNull().default(0),
    isOneMore: flag('is_one_more').notNull().default(false),
    endedAt: time('ended_at'),
    stopped: text('stopped').$type<SendStop>(),
    stoppedAtRef: text('stopped_at_ref'),
    stoppedAtFollowUp: text('stopped_at_follow_up'),
    mayHaveGone: text('may_have_gone').$type<SendEnded['mayHaveGone']>(),
  },
  (table) => [
    uniqueIndex('sending_number_unique').on(table.personId, table.number),
    uniqueIndex('sending_one_unfinished_per_person')
      .on(table.personId)
      .where(sql`${table.endedAt} is null`),
  ],
);

export const sendingLetter = pgTable(
  'sending_letter',
  {
    sendId: text('send_id')
      .notNull()
      .references(() => sending.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    part: text('part').$type<LetterPart>().notNull(),
    requestRef: text('request_ref').notNull(),
    followUp: text('follow_up'),
    kind: text('kind').$type<WaitingLetter['kind']>().notNull(),
    brokerName: text('broker_name').notNull(),
    fingerprint: text('fingerprint').notNull(),
    state: text('state').$type<LetterState>().notNull(),
    said: text('said').$type<Said>(),
    recipient: text('recipient'),
    subject: text('subject'),
    text: text('text'),
  },
  (table) => [primaryKey({ name: 'sending_letter_pk', columns: [table.sendId, table.number] })],
);

export const untoldNews = pgTable(
  'untold_news',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    jobId: text('job_id').notNull(),
    startedAt: time('started_at'),
    happened: json('happened').$type<News['happened']>().notNull(),
  },
  (table) => [index('untold_news_person_idx').on(table.personId)],
);

export const reply = pgTable(
  'reply',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    number: integer('number').notNull().default(0),
    receivedAt: time('received_at').notNull(),
    storedAt: time('stored_at').notNull(),
    class: text('class').notNull(),
    readAt: time('read_at'),
    oldNotedAt: time('old_noted_at'),
    noContentBecause: text('no_content_because').$type<NoContentBecause>(),
    isCut: flag('is_cut').notNull().default(false),
    hasAttachments: flag('has_attachments').notNull().default(false),
    sender: text('sender'),
    subject: text('subject'),
    text: text('text'),
    historyLine: integer('history_line'),
    lineHash: text('line_hash'),
    origin: text('origin').$type<ReplyOrigin>().notNull().default('mailbox'),
    forOwnerOnly: flag('for_owner_only').notNull().default(false),
    meaning: text('meaning'),
    meaningBy: text('meaning_by'),
    meaningAt: time('meaning_at'),
    meaningChecksum: text('meaning_checksum'),
  },
  (table) => [
    index('reply_request_idx').on(table.personId, table.requestRef),
    uniqueIndex('reply_line_idx').on(
      table.personId,
      table.requestRef,
      table.historyLine,
      table.lineHash,
    ),
  ],
);

export const seenMail = pgTable(
  'seen_mail',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    mail: text('mail').notNull(),
    tries: integer('tries').notNull().default(0),
    isDone: flag('is_done').notNull().default(true),
  },
  (table) => [primaryKey({ name: 'seen_mail_pk', columns: [table.personId, table.mail] })],
);

export const mailboxLook = pgTable('mailbox_look', {
  personId: text('person_id')
    .primaryKey()
    .references(() => person.id, { onDelete: 'cascade' }),
  jobId: text('job_id').notNull(),
  startedAt: time('started_at').notNull(),
  gotToEnd: flag('got_to_end').notNull().default(false),
  whyNot: text('why_not').$type<JobFailure>(),
  newReplies: integer('new_replies').notNull().default(0),
  unclearMail: integer('unclear_mail').notNull().default(0),
  hadMore: flag('had_more').notNull().default(false),
  lookedMyselfAt: time('looked_myself_at'),
});

export const personSchedule = pgTable('person_schedule', {
  personId: text('person_id')
    .primaryKey()
    .references(() => person.id, { onDelete: 'cascade' }),
  minute: integer('minute').notNull(),
  begunOn: text('begun_on').notNull(),
  begunThatDay: integer('begun_that_day').notNull(),
  wroteNewOn: text('wrote_new_on').notNull(),
  jobId: text('job_id'),
  behindSince: text('behind_since'),
  version: integer('version').notNull(),
});

export const appSetting = pgTable('app_setting', {
  id: text('id').primaryKey(),
  howOften: text('how_often').$type<HowOften>().notNull(),
});

export const requestDoubt = pgTable(
  'request_doubt',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    since: time('since').notNull(),
  },
  (table) => [
    primaryKey({ name: 'request_doubt_pk', columns: [table.personId, table.requestRef] }),
  ],
);

export const pastedReply = pgTable(
  'pasted_reply',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    pastedBy: text('pasted_by').notNull(),
    pastedAt: time('pasted_at').notNull(),
    text: text('text').notNull(),
  },
  (table) => [index('pasted_reply_person_idx').on(table.personId)],
);

export const waitingForm = pgTable(
  'waiting_form',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    fingerprint: text('fingerprint').notNull(),
    form: json('form').$type<WaitingForm>().notNull(),
  },
  (table) => [primaryKey({ name: 'waiting_form_pk', columns: [table.personId, table.requestRef] })],
);

export const auditEvent = pgTable(
  'audit_event',
  {
    id: text('id').primaryKey(),
    personId: text('person_id'),
    accountId: text('account_id'),
    action: text('action').notNull(),
    details: json('details').$type<AuditDetails>().notNull(),
    occurredAt: time('occurred_at').notNull(),
  },
  (table) => [
    index('audit_event_person_idx').on(table.personId, table.occurredAt),
    index('audit_event_occurred_idx').on(table.occurredAt),
  ],
);

/** See the SQLite schema. */
export const databaseVersion = pgTable('database_version', {
  version: integer('version').primaryKey(),
  appVersion: text('app_version'),
  appliedAt: time('applied_at'),
});
