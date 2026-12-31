import type { UpstreamGateway } from '@unlisted/core';

/**
 * All of upstream that the server uses so far: it writes letters and reads the record of a person. It
 * leaves out everything that sends a letter or looks into a mailbox.
 */
export type WritingGateway = Pick<UpstreamGateway, 'setProfile' | 'prepare' | 'readRecord'>;

/** The type alone would leave the other methods there, for whoever gets around it. */
export const onlyWriting = (gateway: UpstreamGateway): WritingGateway => ({
  setProfile: (...given) => gateway.setProfile(...given),
  prepare: (...given) => gateway.prepare(...given),
  readRecord: (...given) => gateway.readRecord(...given),
});
