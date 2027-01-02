import { CONSENT_WORDINGS } from '@unlisted/core';
import { ANN, HOUSEHOLDS, NOW, type Things } from './callers.test-helper.js';
import type { Entries } from './check-route.test-helper.js';
import {
  PASSWORD,
  afterTheSetUp,
  formOf,
  invitationTokenOf,
  seenOf,
  accountLinkTokenOf,
  withAComplaint,
  withAReminderLeftOut,
  withAFailedLook,
  withAForm,
  withAnOpenQuestion,
  withAnUnclearAnswer,
  withAnUnsureAnswer,
  withoutAMailbox,
  withoutTheText,
} from './stored.test-helper.js';

const DETAILS = {
  name: 'Zoe Example',
  email: 'zoe@example.org',
  city: 'Leeds',
  country: 'United Kingdom',
  place: 'uk',
};

const MAIL_SETTINGS = {
  username: 'zoe@example.org',
  sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
  reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
};

const letterOf = ({ letter: fingerprint, ref }: Things) => ({
  ...{ ref, fingerprint },
  followUp: 'reminder',
});

/**
 * Every route of the server, with who may use it and a request that works. The matrix sends that request as
 * everybody who can be different for an access check. A route that is missing here fails the tests.
 *
 * How to add one is in docs/architecture/testing.md, "A new route".
 */
export const ENTRIES: Entries = {
  'GET /healthz': { who: 'anyone' },

  'GET /api/admin/on-hold': {
    who: 'admin',
    adminSeesNames: 'An admin has to know in whose folder a copy is missing',
  },
  'POST /api/admin/on-hold/:held/use': {
    who: 'admin',
    body: { fromNothing: true },
    // Everybody has a job that waits. The tests of the route have the rest.
    answer: { statusCode: 409, reason: 'work-not-over' },
  },

  'GET /api/admin/accounts': { who: 'admin' },
  'POST /api/admin/accounts/:account/disable': {
    who: 'admin',
    endsWaitingJobs: 'What the account asked for must not start once it is on again',
  },
  'POST /api/admin/accounts/:account/enable': {
    who: 'admin',
    changesNothing: 'All accounts here are active. The tests of the route have a disabled one',
  },
  'POST /api/admin/accounts/:account/role': { who: 'admin', body: { role: 'admin' } },

  'GET /api/admin/invitations': { who: 'admin' },
  'POST /api/admin/invitations': { who: 'admin', body: { email: 'zoe@example.org' } },
  'POST /api/admin/invitations/:invitation/withdraw': { who: 'admin' },
  'POST /api/admin/accounts/:account/password-link': { who: 'admin' },
  'POST /api/admin/password-links/:link/withdraw': { who: 'admin' },
  'POST /api/links/look': {
    who: 'anyone',
    body: { token: invitationTokenOf(ANN.things) },
    changesNothing: 'Mail programs open links by themselves, so looking at one must not use it up',
  },
  'POST /api/links/invitation': {
    who: 'anyone',
    body: {
      token: invitationTokenOf(ANN.things),
      displayName: 'Zoe Example',
      password: 'a long enough password',
    },
  },
  'POST /api/links/password': {
    who: 'anyone',
    body: { token: accountLinkTokenOf(ANN.things), password: 'a long enough password' },
    newPasswordOfAnn: 'Whoever has the link chooses it, and nobody knows who that is',
  },

  'GET /api/admin/mail-servers': { who: 'admin' },
  'POST /api/admin/mail-servers': {
    who: 'admin',
    body: { host: 'mail.example.org', port: 587, use: 'sending' },
  },
  'POST /api/admin/mail-servers/:server/take-back': {
    who: 'admin',
    // The server of the mailbox that everybody has.
    body: { mailboxes: HOUSEHOLDS.length },
  },

  'GET /api/admin/start-check': {
    who: 'admin',
    query: { openedAt: 'https://unlisted.example.org' },
  },

  'GET /api/admin/sign-in': { who: 'admin' },
  'GET /api/admin/refused-sign-ins': { who: 'admin' },

  'GET /api/door': { who: 'anyone' },
  // There is no sign-in service here. The tests of its routes have one.
  'POST /api/oidc/login': { who: 'anyone', answer: { statusCode: 409, reason: 'no-service' } },
  'GET /api/oidc/callback': { who: 'anyone', answer: { statusCode: 409, reason: 'no-service' } },
  'GET /api/oidc/waiting': { who: 'anyone', answer: { statusCode: 409, reason: 'no-service' } },
  'POST /api/oidc/connect': {
    who: 'anyone',
    body: { password: 'made-up' },
    answer: { statusCode: 409, reason: 'no-service' },
  },
  'GET /api/messages': {
    who: 'each-their-own',
    adminSeesNames:
      'An admin is told whose work is on hold, and has to know in whose folder to look',
  },
  'GET /api/messages/unread': {
    who: 'each-their-own',
    showsNothing:
      'It is only a number. The tests of the route compare it with what the account has',
  },
  'POST /api/messages/:messageId/open': { who: 'view' },
  'PUT /api/messages/:messageId': { who: 'view', body: { as: 'read' } },
  'PUT /api/messages': {
    who: 'view',
    body: ({ messageId }) => ({ as: 'read', newest: { id: messageId, at: NOW.toISOString() } }),
  },
  'GET /api/channels': { who: 'each-their-own' },
  'POST /api/channels': {
    who: 'each-their-own',
    body: { kind: 'ntfy', server: 'https://new.example.org', topic: 'made-up' },
  },
  'PUT /api/channels/:channelId': { who: 'whose-it-is', body: { isEnabled: false } },
  'PUT /api/channels/:channelId/target': {
    who: 'whose-it-is',
    body: { server: 'https://new.example.org', topic: 'made-up' },
  },
  'DELETE /api/channels/:channelId': { who: 'whose-it-is' },
  'POST /api/channels/:channelId/test': {
    who: 'whose-it-is',
    changesNothing: 'It arrives, and the channel had no failure before',
  },

  'GET /api/account/trail': {
    who: 'each-their-own',
    showsNothing:
      'It says "you" and no name. The tests of the route have the entries of others, and go on from theirs',
  },
  'GET /api/account/service': { who: 'signed-in' },
  'POST /api/account/service/login': {
    who: 'signed-in',
    answer: { statusCode: 409, reason: 'no-service' },
  },
  'POST /api/account/service': {
    who: 'signed-in',
    body: { password: 'made-up' },
    answer: { statusCode: 409, reason: 'no-service' },
  },
  'POST /api/account/service/disconnect': {
    who: 'signed-in',
    body: { password: 'made-up' },
    answer: { statusCode: 409, reason: 'no-service' },
  },
  'POST /api/account/first-password/login': {
    who: 'signed-in',
    answer: { statusCode: 409, reason: 'no-service' },
  },
  'POST /api/account/first-password': {
    who: 'signed-in',
    body: { password: 'made-up' },
    answer: { statusCode: 409, reason: 'no-service' },
  },
  // Whoever asks changes their own, and nobody else's. The tests of the route have what it says no to.
  'POST /api/account/password': {
    who: 'signed-in',
    body: { oldPassword: PASSWORD, newPassword: 'another long enough one' },
  },
  'POST /api/first-admin': {
    who: 'anyone',
    body: {
      code: 'made-up',
      displayName: 'Zoe Example',
      email: 'zoe@example.org',
      password: 'a long enough password',
    },
    // There is an admin already.
    answer: { statusCode: 409, reason: 'nothing-to-set-up' },
  },
  'POST /api/session': {
    who: 'anyone',
    // It signs nobody in, so that it stays the same for everybody. The tests of the sign-in have the rest.
    body: { email: 'nobody@example.org', password: 'made-up' },
    answer: { statusCode: 401, reason: 'wrong-login' },
  },
  'GET /api/session': { who: 'each-their-own' },
  'DELETE /api/session': { who: 'signed-in' },

  'GET /api/places': { who: 'signed-in' },
  'GET /api/consent-wording': { who: 'signed-in', query: { givenFor: 'self' } },
  'GET /api/people': { who: 'each-their-own' },
  'POST /api/people': { who: 'each-their-own', body: { displayName: 'Zoe', details: DETAILS } },
  'GET /api/people/:personId': { who: 'view' },
  'PUT /api/people/:personId/details': { who: 'manage', body: { basedOn: 1, details: DETAILS } },
  'PUT /api/people/:personId/choices': { who: 'manage', body: { displayName: 'Zoe' } },
  'GET /api/people/:personId/consents': { who: 'view' },
  'GET /api/people/:personId/trail': {
    who: 'owner',
    query: ({ auditId }) => ({ after: auditId }),
  },
  'POST /api/people/:personId/consent': {
    who: 'owner',
    body: { wordingId: CONSENT_WORDINGS.self.id, givenFor: 'self', basedOn: 1 },
  },
  'DELETE /api/people/:personId/consent': { who: 'take-back-consent' },
  // Without a mailbox, because a test of one needs a job.
  'POST /api/people/:personId/set-up': { who: 'manage', body: { byHand: true } },

  'GET /api/people/:personId/mailbox': { who: 'manage' },
  'PUT /api/people/:personId/mailbox': {
    who: 'owner',
    body: { settings: MAIL_SETTINGS, password: 'made-up' },
  },
  'PUT /api/people/:personId/mailbox/mailboxes': {
    who: 'owner',
    body: { mailboxes: ['INBOX', 'Junk'] },
  },
  'PUT /api/people/:personId/mailbox/by-hand': {
    who: 'owner',
    before: withoutAMailbox,
    body: { byHand: true },
  },
  'POST /api/people/:personId/mailbox/test': { who: 'owner' },
  'DELETE /api/people/:personId/mailbox': { who: 'owner' },

  'GET /api/people/:personId/overview': { who: 'view' },
  'GET /api/people/:personId/requests': { who: 'view' },
  'GET /api/people/:personId/requests/:ref': { who: 'view' },
  'GET /api/people/:personId/runs': { who: 'view' },
  'PUT /api/people/:personId/requests/:ref/complaint': {
    who: 'manage',
    before: withAComplaint,
    body: { isPutAway: true },
  },
  'DELETE /api/people/:personId/requests/:ref/reminder-left-out': {
    who: 'owner',
    before: withAReminderLeftOut,
  },

  'PUT /api/people/:personId/reply-texts': { who: 'owner', body: { replyTexts: 'pasted' } },
  'PUT /api/people/:personId/reply-texts/kept-for': {
    who: 'owner',
    body: { keep: 'until-deleted' },
  },
  'GET /api/people/:personId/replies': { who: 'view' },
  'GET /api/people/:personId/replies/:replyId': { who: 'view' },
  'POST /api/people/:personId/replies/:replyId/read': { who: 'manage' },
  // While a letter waits, only the owner can say something. So none does here.
  'POST /api/people/:personId/replies/:replyId/meaning': {
    who: 'manage',
    before: withAnUnclearAnswer,
    body: (its) => ({ meaning: 'deleted', seen: seenOf(its) }),
    showsNothing: 'it says only what they have just said themselves',
  },
  // Only the job is put into the queue: no job runs here.
  'POST /api/people/:personId/replies/look': { who: 'manage', before: afterTheSetUp },
  'POST /api/people/:personId/replies/looked-myself': {
    who: 'owner',
    before: withAFailedLook,
    body: ({ jobId }) => ({ look: jobId }),
  },

  'PUT /api/people/:personId/replies/:replyId/text': {
    who: 'manage',
    before: withoutTheText,
    body: { text: 'We need a copy of your ID' },
  },
  // Only their jobs are put into the queue, as above.
  'POST /api/people/:personId/requests/:ref/reply': {
    who: 'manage',
    body: { text: 'We need a copy of your ID' },
  },
  'POST /api/people/:personId/requests/:ref/form-submitted': {
    who: 'manage',
    before: withAForm,
    body: ({ ref }) => ({ fingerprint: formOf(ref) }),
  },
  'POST /api/people/:personId/requests/:ref/form-problem': {
    who: 'manage',
    before: withAForm,
    body: ({ ref }) => ({ fingerprint: formOf(ref), problem: 'broken' }),
  },

  'GET /api/people/:personId/letters': { who: 'view' },
  'GET /api/people/:personId/letters/sending': { who: 'view' },
  'GET /api/people/:personId/letters/sent': { who: 'view' },
  'POST /api/people/:personId/letters/send': {
    who: 'owner',
    body: (its) => {
      const { consent, listVersion, mailbox } = its;
      return { listVersion, basedOn: 1, consent, mailbox, letters: [letterOf(its)], setAside: [] };
    },
  },
  'POST /api/people/:personId/letters/open': {
    who: 'owner',
    before: withAnOpenQuestion,
    body: ({ ref, sendId }) => ({ sendId, letters: [{ ref, followUp: 'reminder' }], said: 'went' }),
  },
  'POST /api/people/:personId/letters/open/list': {
    who: 'owner',
    before: withAnOpenQuestion,
    body: ({ ref, sendId }) => ({
      ...{ sendId, went: [{ ref, followUp: 'reminder' }], didNotGo: [], cannotTell: [] },
    }),
  },
  'POST /api/people/:personId/letters/open/unsure': {
    who: 'owner',
    before: withAnUnsureAnswer,
    body: ({ ref, sendId }) => ({
      ...{ sendId, sendAgain: [], countAsSent: [{ ref, followUp: 'reminder' }] },
    }),
  },
  'POST /api/people/:personId/letters/set-aside': {
    who: 'owner',
    body: (its) => ({ letters: [letterOf(its)] }),
  },
  'POST /api/people/:personId/letters/sent': { who: 'manage', body: (its) => letterOf(its) },
  'POST /api/people/:personId/letters/not-chosen': { who: 'manage' },
};
