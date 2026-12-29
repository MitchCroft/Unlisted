import { asRequestRef, Secret, type PersonId, type UpstreamGateway } from '@unlisted/core';

const ref = asRequestRef('req-00000000');
const server = { host: 'mail.example.org', port: 465, security: 'ssl' } as const;

export const MARKER_PASSWORD = 'synthetic-marker-password';

export const MAILBOX = {
  settings: { username: 'zoe@example.org', sending: server, reading: server },
  password: new Secret(MARKER_PASSWORD),
};

type Call = (gateway: UpstreamGateway, personId: PersonId) => Promise<unknown>;

/** A call of each method. The type makes sure that a new method of the port is added here too. */
const CALLS: Readonly<Record<keyof UpstreamGateway, Call>> = {
  setProfile: (gateway, personId) =>
    gateway.setProfile(personId, { name: 'Zoë', email: 'zoe@example.org', place: 'australia' }),
  prepare: (gateway, personId) => gateway.prepare(personId, { brokers: 'all' }),
  setAside: (gateway, personId) => gateway.setAside(personId, { ref }),
  markSent: (gateway, personId) => gateway.markSent(personId, { ref }),
  listForms: (gateway, personId) => gateway.listForms(personId),
  reportForm: (gateway, personId) => gateway.reportForm(personId, ref, 'broken'),
  addReply: (gateway, personId) => gateway.addReply(personId, { ref, text: 'Dear Zoë' }),
  sendQueued: (gateway, personId) =>
    gateway.sendQueued(personId, MAILBOX, { approved: [], acceptFirstLetterWarning: true }),
  readReplies: (gateway, personId) => gateway.readReplies(personId, MAILBOX),
  readRecord: (gateway, personId) => gateway.readRecord(personId),
};

export const EVERY_METHOD = Object.entries(CALLS) as readonly [keyof UpstreamGateway, Call][];

/** Every method except those that only read a file. */
export const EVERY_JOB = EVERY_METHOD.filter(([method]) => method !== 'readRecord');
