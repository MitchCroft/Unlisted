import type { UpstreamGateway } from '@unlisted/core';

/**
 * All of upstream that the server uses so far. It leaves out everything that looks into a mailbox. Only
 * the jobs `send_approved` and `act` get it whole.
 */
export type ServerGateway = Pick<
  UpstreamGateway,
  'setProfile' | 'prepare' | 'readRecord' | 'setAside' | 'markSent' | 'sendQueued'
>;

/** What writes letters and reads the record of a person. It has no way to send one. */
export type WritingGateway = Pick<ServerGateway, 'setProfile' | 'prepare' | 'readRecord'>;

/** The type alone would leave the other methods there, for whoever gets around it. */
export const onlyWriting = (gateway: WritingGateway): WritingGateway => ({
  setProfile: (...given) => gateway.setProfile(...given),
  prepare: (...given) => gateway.prepare(...given),
  readRecord: (...given) => gateway.readRecord(...given),
});

/** As `onlyWriting`. */
export const withoutReadingMail = (gateway: UpstreamGateway): ServerGateway => ({
  ...onlyWriting(gateway),
  setAside: (...given) => gateway.setAside(...given),
  markSent: (...given) => gateway.markSent(...given),
  sendQueued: (...given) => gateway.sendQueued(...given),
});
