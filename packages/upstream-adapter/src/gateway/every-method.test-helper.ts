import {
  asRequestRef,
  Secret,
  type PersonId,
  type StopSignal,
  type UpstreamGateway,
} from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';

const ref = asRequestRef('req-00000000');
const server = { host: 'mail.example.org', port: 465, security: 'ssl' } as const;

export const MARKER_PASSWORD = 'synthetic-marker-password';

export const MAILBOX = {
  settings: { username: 'zoe@example.org', sending: server, reading: server },
  password: new Secret(MARKER_PASSWORD),
};

type Call = (gateway: UpstreamGateway, personId: PersonId, stop: StopSignal) => Promise<unknown>;

/** A call of each method. The type makes sure that a new method of the port is added here too. */
const CALLS: Readonly<Record<keyof UpstreamGateway, Call>> = {
  setProfile: (gateway, personId, stop) =>
    gateway.setProfile(
      personId,
      { name: 'Zoë', email: 'zoe@example.org', place: 'australia' },
      stop,
    ),
  prepare: (gateway, personId, stop) => gateway.prepare(personId, { brokers: 'all' }, stop),
  setAside: (gateway, personId, stop) => gateway.setAside(personId, { ref, formText: '' }, stop),
  markSent: (gateway, personId, stop) => gateway.markSent(personId, { ref, formText: '' }, stop),
  listForms: (gateway, personId, stop) => gateway.listForms(personId, stop),
  reportForm: (gateway, personId, stop) => gateway.reportForm(personId, ref, 'broken', stop),
  addReply: (gateway, personId, stop) =>
    gateway.addReply(personId, { ref, text: 'Dear Zoë' }, stop),
  sendQueued: (gateway, personId, stop) =>
    gateway.sendQueued(personId, MAILBOX, { approved: [], acceptFirstLetterWarning: true }, stop),
  readReplies: (gateway, personId, stop) => gateway.readReplies(personId, MAILBOX, stop),
  readRecord: (gateway, personId) => gateway.readRecord(personId),
};

type EasyCall = (
  gateway: UpstreamGateway,
  personId: PersonId,
  stop?: StopSignal,
) => Promise<unknown>;

export const EVERY_METHOD = Object.entries(CALLS).map(
  ([method, call]) =>
    [
      method as keyof UpstreamGateway,
      (gateway, personId, stop = NEVER_STOPS) => call(gateway, personId, stop),
    ] satisfies readonly [keyof UpstreamGateway, EasyCall],
);

/** Every method except those that only read a file. */
export const EVERY_JOB = EVERY_METHOD.filter(([method]) => method !== 'readRecord');
