import type { UpstreamGateway } from '@unlisted/core';

/** All of upstream that the server uses so far. No job gets it whole. */
export type ServerGateway = Pick<
  UpstreamGateway,
  | 'setProfile'
  | 'prepare'
  | 'readRecord'
  | 'setAside'
  | 'markSent'
  | 'sendQueued'
  | 'readReplies'
  | 'listForms'
  | 'listNotCovered'
  | 'reportForm'
  | 'addReply'
>;

/** What the jobs `send_approved` and `act` get. It has no way to look into a mailbox. */
export type SendingGateway = Omit<
  ServerGateway,
  'readReplies' | 'addReply' | 'listForms' | 'listNotCovered'
>;

/** What gives a pasted answer to the removal tool, and nobody else. */
export type AnsweringGateway = Pick<ServerGateway, 'addReply' | 'readRecord'>;

/** What the look for replies gets, and nobody else. It has no way to send or to write a letter. */
export type ReadingGateway = Pick<ServerGateway, 'readReplies' | 'readRecord'>;

/** What lists the forms for the pages, after a job. It changes nothing. */
export type ListingGateway = Pick<ServerGateway, 'listForms' | 'readRecord'>;

/** What asks after a job which requests have no checked way. It changes nothing. */
export type CoverGateway = Pick<ServerGateway, 'listNotCovered' | 'readRecord'>;

/** What writes letters and reads the record of a person. It has no way to send one. */
export type WritingGateway = Pick<ServerGateway, 'setProfile' | 'prepare' | 'readRecord'>;

/** The type alone would leave the other methods there, for whoever gets around it. */
export const onlyWriting = (gateway: WritingGateway): WritingGateway => ({
  setProfile: (...given) => gateway.setProfile(...given),
  prepare: (...given) => gateway.prepare(...given),
  readRecord: (...given) => gateway.readRecord(...given),
});

/** As `onlyWriting`. */
export const onlyReading = (gateway: ReadingGateway): ReadingGateway => ({
  readReplies: (...given) => gateway.readReplies(...given),
  readRecord: (...given) => gateway.readRecord(...given),
});

/** As `onlyWriting`. */
export const onlyListing = (gateway: ListingGateway): ListingGateway => ({
  listForms: (...given) => gateway.listForms(...given),
  readRecord: (...given) => gateway.readRecord(...given),
});

/** As `onlyWriting`. */
export const onlyAskingCover = (gateway: CoverGateway): CoverGateway => ({
  listNotCovered: (...given) => gateway.listNotCovered(...given),
  readRecord: (...given) => gateway.readRecord(...given),
});

/** As `onlyWriting`. */
export const onlyAnswering = (gateway: AnsweringGateway): AnsweringGateway => ({
  addReply: (...given) => gateway.addReply(...given),
  readRecord: (...given) => gateway.readRecord(...given),
});

/** As `onlyWriting`. */
export const onlyForServer = (gateway: ServerGateway): ServerGateway => ({
  ...withoutReadingMail(gateway),
  ...onlyReading(gateway),
  ...onlyListing(gateway),
  ...onlyAskingCover(gateway),
  ...onlyAnswering(gateway),
});

/** As `onlyWriting`. */
export const withoutReadingMail = (gateway: SendingGateway): SendingGateway => ({
  ...onlyWriting(gateway),
  setAside: (...given) => gateway.setAside(...given),
  markSent: (...given) => gateway.markSent(...given),
  sendQueued: (...given) => gateway.sendQueued(...given),
  reportForm: (...given) => gateway.reportForm(...given),
});
