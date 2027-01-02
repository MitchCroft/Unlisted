import {
  asRequestRef,
  NOTHING_KEPT_BACK,
  Secret,
  type JobHold,
  type PersonId,
  type UpstreamGateway,
} from '@unlisted/core';
import { EVERY_BROKER, HELD } from '@unlisted/testing';

const ref = asRequestRef('req-00000000');
const server = { host: 'mail.example.org', port: 465, security: 'ssl' } as const;

export const MARKER_PASSWORD = 'synthetic-marker-password';

export const MAILBOX = {
  settings: { username: 'zoe@example.org', sending: server, reading: { ...server, port: 993 } },
  password: new Secret(MARKER_PASSWORD),
};

type Call = (gateway: UpstreamGateway, personId: PersonId, hold: JobHold) => Promise<unknown>;

/** A call of each method. The type makes sure that a new method of the port is added here too. */
const CALLS: Readonly<Record<keyof UpstreamGateway, Call>> = {
  setProfile: (gateway, personId, { stop }) =>
    gateway.setProfile(
      personId,
      { name: 'Zoë', email: 'zoe@example.org', place: 'australia' },
      stop,
    ),
  prepare: (gateway, personId, { stop }) =>
    gateway.prepare(personId, { brokers: 'all', workContacts: false, mayHaveGone: [] }, stop),
  writeReminders: (gateway, personId, { stop }) =>
    gateway.writeReminders(personId, { keptBack: NOTHING_KEPT_BACK, now: new Date(0) }, stop),
  setAside: (gateway, personId, { stop }) =>
    gateway.setAside(personId, { ref, formText: '' }, stop),
  markSent: (gateway, personId, { stop }) =>
    gateway.markSent(personId, { ref, formText: '' }, stop),
  listForms: (gateway, personId, { stop }) => gateway.listForms(personId, stop),
  reportForm: (gateway, personId, { stop }) => gateway.reportForm(personId, ref, 'broken', stop),
  addReply: (gateway, personId, { stop }) =>
    gateway.addReply(personId, { ref, text: 'Dear Zoë' }, stop),
  sendQueued: (gateway, personId, hold) =>
    gateway.sendQueued(
      personId,
      MAILBOX,
      { approved: [], acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
      hold,
    ),
  readReplies: (gateway, personId, hold) => gateway.readReplies(personId, MAILBOX, hold),
  readRecord: (gateway, personId) => gateway.readRecord(personId),
};

type EasyCall = (gateway: UpstreamGateway, personId: PersonId, hold?: JobHold) => Promise<unknown>;

export const EVERY_METHOD = Object.entries(CALLS).map(
  ([method, call]) =>
    [
      method as keyof UpstreamGateway,
      (gateway, personId, hold = HELD) => call(gateway, personId, hold),
    ] satisfies readonly [keyof UpstreamGateway, EasyCall],
);

/** Those that get the whole hold of their job. The others get the signal that is in it. */
export const isMailMethod = (method: keyof UpstreamGateway): boolean =>
  method === 'sendQueued' || method === 'readReplies';

/** Every method except those that only read a file. */
export const EVERY_JOB = EVERY_METHOD.filter(([method]) => method !== 'readRecord');
