import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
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
 * The SQLite schema for the entities in docs/design.md (Data model and isolation). Keep it in step
 * with `postgres.ts`; a test compares the two. After a change run `npm run generate -w @unlisted/db`
 * and commit the new migration. Never edit a migration that is already on `main`.
 *
 * Columns whose allowed values the design does not list yet (statuses) are plain text; the feature
 * that defines the values narrows them.
 */

const time = (name: string) => integer(name, { mode: 'timestamp_ms' });
const flag = (name: string) => integer(name, { mode: 'boolean' });
const json = (name: string) => text(name, { mode: 'json' });

export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    displayName: text('display_name').notNull(),
    /** Not unique: an email never identifies an account by itself (Matching and auto-provisioning). */
    email: text('email').notNull(),
    role: text('role').$type<AccountRole>().notNull(),
    /** An `AccountStatus`. Nobody can sign in with any other word than `active`. */
    status: text('status').notNull(),
    createdAt: time('created_at').notNull(),
    updatedAt: time('updated_at').notNull(),
    /** An `AddressKnownBy`. Any other word counts as `nobody`. */
    addressKnownBy: text('address_known_by').notNull().default('nobody'),
  },
  (table) => [
    index('account_email_idx').on(table.email),
    check('account_role_check', sql`${table.role} in ('admin', 'user')`),
  ],
);

/** The accounts that sign in with a password. Only `AccountRepository` uses it. */
export const localLogin = sqliteTable(
  'local_login',
  {
    accountId: text('account_id')
      .primaryKey()
      .references(() => account.id, { onDelete: 'cascade' }),
    /** What people type to sign in: their email address, in the form that `loginNameOf` gives it. */
    loginName: text('login_name').notNull(),
    /** Output of `PasswordHasher.hash`, never the password. */
    passwordHash: text('password_hash').notNull(),
  },
  (table) => [uniqueIndex('local_login_name_idx').on(table.loginName)],
);

/** Who is signed in. Only `SessionRepository` uses it, and `AccountRepository` to end sessions. */
export const session = sqliteTable(
  'session',
  {
    /** A hash. The token itself is only in the browser. */
    tokenHash: text('token_hash').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    method: text('method').$type<SignInMethod>().notNull(),
    startedAt: time('started_at').notNull(),
    lastSeenAt: time('last_seen_at').notNull(),
    /** What the app asks the sign-in service with about them, see `RefreshTokens` in core. */
    encryptedRefreshToken: text('encrypted_refresh_token'),
    /** When the service last vouched for them. */
    answeredAt: time('answered_at'),
    /** When the service was asked, while there is no answer. */
    askedAt: time('asked_at'),
  },
  (table) => [
    index('session_account_idx').on(table.accountId),
    check('session_method_check', sql`${table.method} in ('local', 'service')`),
  ],
);

/**
 * Links that work once. Only `LinkRepository` uses it, and the two repositories of accounts to end links. The
 * words for the purpose are in `LINK_RULES` in core, and the app refuses any other one.
 */
export const accountLink = sqliteTable(
  'account_link',
  {
    /** For lists and the audit trail. Nobody gets in with it. */
    id: text('id').primaryKey(),
    /** A hash. The token itself is only in the link, which was given out once. */
    tokenHash: text('token_hash').notNull(),
    purpose: text('purpose').notNull(),
    /** Empty when it is for somebody who has no account yet. */
    accountId: text('account_id').references(() => account.id, { onDelete: 'cascade' }),
    /** Only for an address that no account has yet. */
    email: text('email'),
    sentByMail: flag('sent_by_mail').notNull(),
    /** The admin who made it. Empty when it was made in another way. */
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

export const authProvider = sqliteTable(
  'auth_provider',
  {
    id: text('id').primaryKey(),
    kind: text('kind').$type<AuthProviderKind>().notNull(),
    /** Non-secret settings only. An OIDC client secret goes in `encryptedSecret`. */
    config: json('config').$type<Settings>().notNull(),
    /** Output of `SecretBox.seal`, never plaintext. */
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

export const identity = sqliteTable(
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
export const disconnectedIdentity = sqliteTable(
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

/**
 * A migration that rebuilds this table has to drop the triggers `consent_not_deleted` and
 * `consent_taken_back_not_deleted` first, and make them again at the end (docs/architecture/decisions,
 * 0010).
 */
export const person = sqliteTable(
  'person',
  {
    /** A random uuid. It names the person's upstream folder (isolation rule 1). */
    id: text('id').primaryKey(),
    /** `restrict`: deleting an account must never silently delete a person (isolation rule 3). */
    ownerAccountId: text('owner_account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'restrict' }),
    displayName: text('display_name').notNull(),
    /**
     * What letters state about the person (`PersonProfile`), from here to `jurisdiction`, which is the
     * place. Without a value there is nothing to state. Every change of one of them gives a new
     * `profileVersion`, and so does a consent that is taken back; 0 means that nobody has filled them in.
     */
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
    /** How the text of replies gets into the app. Only `ReplyRepository` reads and changes it. */
    replyTexts: text('reply_texts').$type<ReplyTexts>().notNull().default('read-by-the-app'),
    /** For how many days they are kept (`KeptFor`). Empty: until somebody deletes them. As `replyTexts`. */
    replyTextsKeptFor: integer('reply_texts_kept_for').default(365),
    reviewMode: text('review_mode').notNull(),
    autopilot: flag('autopilot').notNull().default(false),
    status: text('status').notNull(),
    /** The owner sends every letter by hand. It counts only while there is no row in `mailConnection`. */
    sendsByHand: flag('sends_by_hand').notNull().default(false),
    /**
     * When the person's folder was made. Only `KnownPeople.recordFolder` fills it, and nothing ever
     * empties it: a person without it is given a new, empty folder, and brokers are written to again.
     */
    folderMadeAt: time('folder_made_at'),
    /**
     * The `profileVersion` that the letters in the folder have. Empty means that nobody knows. Only
     * `FolderDetails` reads and changes it.
     */
    folderProfileVersion: integer('folder_profile_version'),
  },
  (table) => [index('person_owner_idx').on(table.ownerAccountId)],
);

/**
 * Every consent that was given for a person. Rows are only added: triggers in the migration refuse a
 * change, and a consent goes only together with the person. The one that counts is the last, if it was
 * given for the details as they are now. Whether it was taken back is in `consentTakenBack`.
 */
export const consent = sqliteTable(
  'consent',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    /** 1, 2, 3 and so on for each person, in the order in which they were given. */
    number: integer('number').notNull(),
    /** `person.profile_version` of the details it was given for. */
    profileVersion: integer('profile_version').notNull(),
    /** No foreign key, as in `audit_event`: it stays known when the account is deleted. */
    givenBy: text('given_by').notNull(),
    givenAt: time('given_at').notNull(),
    givenFor: text('given_for').$type<ConsentFor>().notNull(),
    /** All of the text that was agreed to. It is the same for everybody, so it says nothing personal. */
    wording: text('wording').notNull(),
  },
  (table) => [
    primaryKey({ name: 'consent_pk', columns: [table.personId, table.number] }),
    check('consent_given_for_check', sql`${table.givenFor} in ('self', 'guardian')`),
  ],
);

/**
 * Which consents were taken back. Rows are only added, as in `consent`, by triggers of their own. The
 * same step gives the person a new `profileVersion`, so the consent does not count even if this row is
 * damaged.
 */
export const consentTakenBack = sqliteTable(
  'consent_taken_back',
  {
    personId: text('person_id').notNull(),
    /** `consent.number` of the one that it ended. */
    number: integer('number').notNull(),
    /** No foreign key, as for `consent.given_by`. */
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

export const personAccess = sqliteTable(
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

/**
 * What the owner of a person allowed a helper besides the right, one row for each permission. It
 * belongs to the share, and goes with it. The names are not checked here, so that a new one needs no
 * migration: `AccessService` knows them, and any other allows nothing.
 */
export const personPermission = sqliteTable(
  'person_permission',
  {
    personId: text('person_id').notNull(),
    accountId: text('account_id').notNull(),
    /** A `PersonPermission`. */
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

export const mailConnection = sqliteTable(
  'mail_connection',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    preset: text('preset'),
    /** Non-secret settings only. */
    settings: json('settings').$type<Settings>().notNull(),
    /** Output of `SecretBox.seal`, never plaintext. */
    encryptedSecret: text('encrypted_secret'),
    lastTestAt: time('last_test_at'),
    lastTestResult: text('last_test_result'),
  },
  (table) => [index('mail_connection_person_idx').on(table.personId)],
);

/**
 * The mail servers on a private network, or at an unusual port, that an admin allowed (#460). The names are
 * personal to whoever runs the app, so the audit trail and the log have only the number.
 */
export const allowedMailServer = sqliteTable(
  'allowed_mail_server',
  {
    /** No other server gets it, also after this one is gone, so an old entry in the audit trail stays true. */
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** As `checkAllowable` gives it. Everything here is checked again each time that it is read. */
    host: text('host').notNull(),
    port: integer('port').notNull(),
    use: text('use').$type<MailUse>().notNull(),
  },
  (table) => [uniqueIndex('allowed_mail_server_idx').on(table.host, table.port, table.use)],
);

export const notificationChannel = sqliteTable(
  'notification_channel',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    /** Non-secret settings only. */
    settings: json('settings').$type<Settings>().notNull(),
    /** Output of `SecretBox.seal`, never plaintext. */
    encryptedSecret: text('encrypted_secret'),
    enabled: flag('enabled').notNull(),
    /** The kinds of events that go there. The others are only in the app. */
    eventFilters: json('event_filters').$type<readonly EventKind[]>().notNull(),
    /** When the last message did not arrive, and why. Both are null when it did. */
    failedAt: time('failed_at'),
    failure: text('failure').$type<DeliveryProblem>(),
  },
  (table) => [index('notification_channel_account_idx').on(table.accountId)],
);

export const job = sqliteTable(
  'job',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<JobKind>().notNull(),
    state: text('state').$type<JobState>().notNull(),
    /** What the job is about: references and fingerprints, never text or personal data. */
    arguments: json('arguments').$type<JobArguments>().notNull().default({}),
    /** `person`, or `schedule` for a job of the daily round. Any other word counts as `schedule`. */
    origin: text('origin').$type<JobOrigin | 'person'>().notNull().default('person'),
    /** Null when the account has since been deleted. Such a job does not run. */
    requestedBy: text('requested_by').references(() => account.id, { onDelete: 'set null' }),
    createdAt: time('created_at').notNull(),
    startedAt: time('started_at'),
    finishedAt: time('finished_at'),
    exitCode: integer('exit_code'),
    logRef: text('log_ref'),
    attempt: integer('attempt').notNull().default(1),
    /**
     * The order of jobs, without a clock, which can be set back. A job gets the next number when it is
     * queued and again when it starts.
     */
    sequence: integer('sequence').notNull().default(0),
    /** Random, and new for each start. It tells two starts of one job apart. Empty before the first. */
    mark: text('mark').notNull().default(''),
    /** Signs of life of a running job. The number stands still when the app that ran it is gone. */
    beat: integer('beat').notNull().default(0),
    /** A word from `JOB_FAILURES`. Null for a job that has not failed, or did before there were reasons. */
    failure: text('failure').$type<JobFailure>(),
    /** When everybody concerned had a message about it. Null until then. */
    toldAt: time('told_at'),
  },
  (table) => [
    index('job_person_idx').on(table.personId, table.createdAt),
    index('job_state_idx').on(table.state, table.createdAt),
    /** Nearly always empty, because the app asks for it every few seconds. */
    index('job_untold_idx')
      .on(table.finishedAt)
      .where(sql`${table.failure} is not null and ${table.toldAt} is null`),
    /** The lock of isolation rule 4. It holds against every process that uses the database. */
    uniqueIndex('job_one_running_per_person')
      .on(table.personId)
      .where(sql`${table.state} = 'running'`),
    /** So nobody waits behind the rounds of others, whatever process asks. */
    uniqueIndex('job_one_open_of_schedule')
      .on(table.origin)
      .where(sql`${table.origin} = 'schedule' and ${table.state} in ('queued', 'running')`),
  ],
);

/** What happened. Only `EventRepository` uses it and `notification`. */
export const event = sqliteTable(
  'event',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<EventKind>().notNull(),
    severity: text('severity').$type<EventSeverity>().notNull(),
    /** References of requests, and nothing else (`EVENT_REQUESTS`). */
    payload: json('payload').$type<AppEvent['payload']>().notNull(),
    occurredAt: time('occurred_at').notNull(),
    /** Null for an event that comes from no job. No foreign key: messages stay when a job goes. */
    jobId: text('job_id'),
  },
  (table) => [
    index('event_person_idx').on(table.personId, table.occurredAt),
    /** One message for each person, kind and job. Rows without a job are never the same. */
    uniqueIndex('event_once_per_job').on(table.personId, table.kind, table.jobId),
  ],
);

/** The message centre: which account was told of which event, and when it read that. */
export const notification = sqliteTable(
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

/**
 * What the app shows of each request, copied from upstream's record. It holds facts and not a status:
 * see `statusOf`. Only `SqliteRequestRepository` and the one for Postgres use it, `letter` and
 * `read_model` (docs/architecture/decisions, 0011).
 */
export const requestView = sqliteTable(
  'request_view',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    brokerName: text('broker_name').notNull(),
    /** Upstream's own state name, not yet mapped to a dashboard bucket. */
    state: text('state').notNull(),
    sentAt: time('sent_at'),
    dueAt: time('due_at'),
    /** Never filled in. What comes next depends on the day, so `statusOf` says it. */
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
    /**
     * A list does not read these seven. They are the last ones, because SQLite reads a row only as far
     * as it has to.
     */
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
    /** Tells whether the reference, `sent_at` and `log` are still what was saved. */
    checksum: text('checksum').notNull().default(''),
  },
  (table) => [primaryKey({ name: 'request_view_pk', columns: [table.personId, table.requestRef] })],
);

/**
 * Complaints that somebody does not want among the things to do. There is no foreign key to `request_view`,
 * whose rows come and go.
 */
export const complaintPutAway = sqliteTable(
  'complaint_put_away',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    /** Upstream's state, the times that it goes by, and the ids of the replies that were there. */
    about: text('about').notNull(),
  },
  (table) => [
    primaryKey({ name: 'complaint_put_away_pk', columns: [table.personId, table.requestRef] }),
  ],
);

/**
 * Why the app keeps reminders to a company back, one row for each reason (#289). Any row
 * keeps them back, also one whose reason this version does not know. There is no foreign key to
 * `request_view`, whose rows come and go.
 */
export const reminderKeptBack = sqliteTable(
  'reminder_kept_back',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    /** `KeptBackReason`. */
    reason: text('reason').notNull(),
    since: time('since').notNull(),
    /** Shows when the reference is not the one that was saved: another reminder would go then. */
    checksum: text('checksum').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'reminder_kept_back_pk',
      columns: [table.personId, table.requestRef, table.reason],
    }),
  ],
);

/**
 * The letters of each person, with all of their text. The ones that wait are replaced whenever the list
 * is another one. The ones that went are only added, because upstream forgets some of them: these rows
 * are then all there is. There is no foreign key to `request_view`, whose rows come and go.
 */
export const letter = sqliteTable(
  'letter',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    status: text('status').$type<'waiting' | 'sent'>().notNull(),
    /** From 1, for each person and status: the order in which they go, or in which they were kept. */
    number: integer('number').notNull(),
    requestRef: text('request_ref').notNull(),
    followUp: text('follow_up'),
    kind: text('kind').$type<WaitingLetter['kind']>().notNull(),
    brokerName: text('broker_name').notNull(),
    /** Null for a letter that went without the app: upstream does not record the address. */
    recipient: text('recipient'),
    subject: text('subject'),
    /** Null like the address, and always while the letter waits. */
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

/** One row for each person for whom `request_view` or `letter` was ever written. */
export const readModel = sqliteTable('read_model', {
  personId: text('person_id')
    .primaryKey()
    .references(() => person.id, { onDelete: 'cascade' }),
  /** Another one after each change of the person's rows, so that a late one can be told. */
  version: integer('version').notNull(),
  /** When upstream's record was read. Null while only letters were written. */
  readAt: time('read_at'),
  /** The fingerprint of the record that was read then. Null when there was none, or before the app noted it. */
  readFrom: text('read_from'),
  /**
   * What the person's last job left: a fingerprint, or the job itself while it runs (`markText`). Null when
   * no job has left a record yet.
   */
  fingerprint: text('fingerprint'),
  /** Another one, and random, whenever an approval from before must not count. Empty before the first save. */
  lettersVersion: text('letters_version').notNull().default(''),
});

/**
 * What somebody approved by pressing "Send", and what came of it. The job itself has no place for this: it
 * is over after a crash, and the question what went is not.
 */
export const sending = sqliteTable(
  'sending',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    /** From 1, for each person: the order in which they were approved. */
    number: integer('number').notNull(),
    jobId: text('job_id').notNull(),
    /** Not a reference, so that it stays when the account is deleted. */
    approvedBy: text('approved_by').notNull(),
    approvedAt: time('approved_at').notNull(),
    /** What the approval stands for. See `Approval` in the core. The last four are fingerprints. */
    listVersion: text('list_version').notNull(),
    profileVersion: integer('profile_version').notNull(),
    sendAllTheSame: flag('send_all_the_same').notNull(),
    consent: text('consent').notNull(),
    mailbox: text('mailbox').notNull(),
    fingerprint: text('fingerprint').notNull(),
    /** Saved before the first letter goes. Null while the approval is not used up. */
    beganAt: time('began_at'),
    /** How many letters were kept as sent when it began. Those after it can be of this send. */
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
    /** An approval counts once, and it holds against every process that uses the database. */
    uniqueIndex('sending_one_unfinished_per_person')
      .on(table.personId)
      .where(sql`${table.endedAt} is null`),
  ],
);

export const sendingLetter = sqliteTable(
  'sending_letter',
  {
    sendId: text('send_id')
      .notNull()
      .references(() => sending.id, { onDelete: 'cascade' }),
    /** From 1: the order in which they waited. */
    number: integer('number').notNull(),
    part: text('part').$type<LetterPart>().notNull(),
    requestRef: text('request_ref').notNull(),
    followUp: text('follow_up'),
    kind: text('kind').$type<WaitingLetter['kind']>().notNull(),
    brokerName: text('broker_name').notNull(),
    fingerprint: text('fingerprint').notNull(),
    state: text('state').$type<LetterState>().notNull(),
    said: text('said').$type<Said>(),
    /** These three only while nobody knows whether it went. After that `letter` has it, or it waits. */
    recipient: text('recipient'),
    subject: text('subject'),
    text: text('text'),
  },
  (table) => [primaryKey({ name: 'sending_letter_pk', columns: [table.sendId, table.number] })],
);

/**
 * What people have to be told of a job, from the moment when their requests changed until it is in `event`.
 * `Events` has to ask who may be told, and the app can end in between.
 */
export const untoldNews = sqliteTable(
  'untold_news',
  {
    /** In the order in which they came. Never used again, as another process may still remove the old one. */
    id: integer('id').primaryKey({ autoIncrement: true }),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    /** No foreign key: news also stays when its job goes. */
    jobId: text('job_id').notNull(),
    startedAt: time('started_at'),
    /** References of requests, and nothing else (`EVENT_REQUESTS`). */
    happened: json('happened').$type<News['happened']>().notNull(),
  },
  (table) => [index('untold_news_person_idx').on(table.personId)],
);

/**
 * That companies answered, and what they wrote. A row stays when the content is deleted: then `sender`,
 * `subject` and `text` are empty, and `noContentBecause` says why.
 */
export const reply = sqliteTable(
  'reply',
  {
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    /** No foreign key to `request_view`: that table is rebuilt after each job, replies are kept. */
    requestRef: text('request_ref').notNull(),
    /** Counts up for each person. It orders the replies that came at the same moment. */
    number: integer('number').notNull().default(0),
    receivedAt: time('received_at').notNull(),
    /** The time for which the content is kept begins here. */
    storedAt: time('stored_at').notNull(),
    class: text('class').notNull(),
    readAt: time('read_at'),
    /** When a look found that this time is nearly over. See `retentionStep` in the core package. */
    oldNotedAt: time('old_noted_at'),
    /** Empty while the content is there: the sender, the subject and the text. */
    noContentBecause: text('no_content_because').$type<NoContentBecause>(),
    isCut: flag('is_cut').notNull().default(false),
    hasAttachments: flag('has_attachments').notNull().default(false),
    sender: text('sender'),
    subject: text('subject'),
    /** SQLite reads through a long text to get to what is after it, so a new long one goes last. */
    text: text('text'),
    /** Where the line about it is in upstream's history of the request. Empty for one without a line. */
    historyLine: integer('history_line'),
    /** A hash of that line. An older copy of the folder can have another line at the same place. */
    lineHash: text('line_hash'),
    origin: text('origin').$type<ReplyOrigin>().notNull().default('mailbox'),
    /** What it says can be about anything, so only the owner of the person gets it (#474). */
    forOwnerOnly: flag('for_owner_only').notNull().default(false),
    /** What somebody said that it means (`SaidMeaning`, #523). Empty until somebody does. */
    meaning: text('meaning'),
    /** The account may have been deleted since. */
    meaningBy: text('meaning_by'),
    meaningAt: time('meaning_at'),
    /** Shows when the reply or the request is not the one that they spoke about: a reminder could go then. */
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

/**
 * The mails that the app has looked at, so that it stores no reply twice. These stay when the content
 * of a reply is deleted.
 */
export const seenMail = sqliteTable(
  'seen_mail',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    /**
     * A hash of its id, which can be too long for an index and is a text of the sender. Or that upstream
     * doubted a mail about a request (`doubtOf` in `replies/reply-row.ts`), as long as a mail is not done.
     */
    mail: text('mail').notNull(),
    /** How often its text was asked for and could not be had. */
    tries: integer('tries').notNull().default(0),
    /** Nobody asks for its text any more. */
    isDone: flag('is_done').notNull().default(true),
  },
  (table) => [primaryKey({ name: 'seen_mail_pk', columns: [table.personId, table.mail] })],
);

/** How the last look into the mailbox of a person went. It never holds anything of a mail. */
export const mailboxLook = sqliteTable('mailbox_look', {
  personId: text('person_id')
    .primaryKey()
    .references(() => person.id, { onDelete: 'cascade' }),
  /** No foreign key: this also stays when its job goes. */
  jobId: text('job_id').notNull(),
  startedAt: time('started_at').notNull(),
  /** False from the start of a look until it is over, so one that was cut off counts as failed. */
  gotToEnd: flag('got_to_end').notNull().default(false),
  whyNot: text('why_not').$type<JobFailure>(),
  newReplies: integer('new_replies').notNull().default(0),
  /** How many mails changed nothing. Their subjects are never stored. */
  unclearMail: integer('unclear_mail').notNull().default(0),
  /** There were more texts than one look fetches. */
  hadMore: flag('had_more').notNull().default(false),
  /** When the owner said that they looked themselves. The next look empties it. */
  lookedMyselfAt: time('looked_myself_at'),
});

/** Where the daily round of a person stands (`Round` in core). Only `ScheduleRepository` uses it. */
export const personSchedule = sqliteTable('person_schedule', {
  personId: text('person_id')
    .primaryKey()
    .references(() => person.id, { onDelete: 'cascade' }),
  /** The minute of the day at which it begins. Drawn once. */
  minute: integer('minute').notNull(),
  /** Days such as `2026-12-29`, where the app runs. */
  begunOn: text('begun_on').notNull(),
  begunThatDay: integer('begun_that_day').notNull(),
  wroteNewOn: text('wrote_new_on').notNull(),
  /** The job that it is at. No foreign key: a round whose job is gone is over. */
  jobId: text('job_id'),
  /** Since when the clock is behind `begunOn`. */
  behindSince: text('behind_since'),
  /** One more with each change, so that two processes never both begin a round. */
  version: integer('version').notNull(),
});

/** What an admin chose for the whole app. It has one row at most, with the id `app`. */
export const appSetting = sqliteTable('app_setting', {
  id: text('id').primaryKey(),
  /** How often the daily round comes. Nobody can change it yet (#24). */
  howOften: text('how_often').$type<HowOften>().notNull(),
});

/**
 * Requests about which the removal tool named a mail that it did not act on. A later look does not name it again,
 * so this is kept from the first one on, and nothing takes it away yet (#24).
 */
export const requestDoubt = sqliteTable(
  'request_doubt',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    /** Upstream's reference. No foreign key, because the stored requests are replaced after each job. */
    requestRef: text('request_ref').notNull(),
    /** When the look began that named the first one. */
    since: time('since').notNull(),
  },
  (table) => [
    primaryKey({ name: 'request_doubt_pk', columns: [table.personId, table.requestRef] }),
  ],
);

/** An answer that somebody pasted, until its job has given it to upstream. The job only names the id. */
export const pastedReply = sqliteTable(
  'pasted_reply',
  {
    /** The id of the job that it is for. That one may not be there yet, so there is no foreign key. */
    id: text('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    /** Who pasted it. No foreign key, as in `job`. */
    pastedBy: text('pasted_by').notNull(),
    pastedAt: time('pasted_at').notNull(),
    text: text('text').notNull(),
  },
  (table) => [index('pasted_reply_person_idx').on(table.personId)],
);

/** The forms that wait for the person, from the last job that listed them. */
export const waitingForm = sqliteTable(
  'waiting_form',
  {
    personId: text('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    requestRef: text('request_ref').notNull(),
    /** Of what was listed, so that nobody says something about another form than the one they saw. */
    fingerprint: text('fingerprint').notNull(),
    form: json('form').$type<WaitingForm>().notNull(),
  },
  (table) => [primaryKey({ name: 'waiting_form_pk', columns: [table.personId, table.requestRef] })],
);

/**
 * Triggers refuse every change of a row (`0008_audit_event_not_changed.sql`), and Drizzle does not know
 * them: a migration that makes this table anew has to make them again. It has no foreign keys on purpose,
 * so an entry (including the tombstone for a deleted person) outlives the account and person it names.
 */
export const auditEvent = sqliteTable(
  'audit_event',
  {
    id: text('id').primaryKey(),
    /** Null for entries that are not about one person, such as a failed login. */
    personId: text('person_id'),
    /** Null when no account is known, such as a failed login with an unknown name. */
    accountId: text('account_id'),
    action: text('action').notNull(),
    /** Never letter text, reply text or secrets. See `AUDIT_ACTIONS` in the core package. */
    details: json('details').$type<AuditDetails>().notNull(),
    occurredAt: time('occurred_at').notNull(),
  },
  (table) => [
    index('audit_event_person_idx').on(table.personId, table.occurredAt),
    index('audit_event_occurred_idx').on(table.occurredAt),
  ],
);

/**
 * One row for each migration that has run; the highest number is the version of the database. The
 * migration history says the same thing in hashes, and a start refuses a database where they differ.
 */
export const databaseVersion = sqliteTable('database_version', {
  version: integer('version').primaryKey(),
  /** The version of the app that took this step. Null for a step from before the app recorded it. */
  appVersion: text('app_version'),
  appliedAt: time('applied_at'),
});
