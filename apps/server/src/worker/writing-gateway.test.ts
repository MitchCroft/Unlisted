import { asPersonId } from '@unlisted/core';
import { EVERY_BROKER, FakeUpstreamGateway, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  onlyAnswering,
  onlyAskingCover,
  onlyForServer,
  onlyListing,
  onlyReading,
  onlyWriting,
  withoutReadingMail,
} from './writing-gateway.js';

/** All data is synthetic. */
const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');

describe('[job-cycle] what the server can use of upstream', () => {
  it('has a way to look into a mailbox only for the look for replies, which cannot send', () => {
    const upstream = new FakeUpstreamGateway();
    const all: object = onlyForServer(upstream);
    expect(Object.keys(all).sort()).toEqual([
      ...['addReply', 'listForms', 'listNotCovered', 'markSent', 'prepare', 'readRecord'],
      ...['readReplies', 'reportForm', 'sendQueued', 'setAside', 'setProfile'],
    ]);
    const reading: object = onlyReading(upstream);
    expect(Object.keys(reading).sort()).toEqual(['readRecord', 'readReplies']);
    for (const gateway of [all, reading]) {
      expect(Object.getPrototypeOf(gateway)).toBe(Object.prototype);
    }
  });

  it('has no way to look into a mailbox for the jobs that send, whatever its type says', () => {
    const gateway: object = withoutReadingMail(new FakeUpstreamGateway());
    expect(Object.keys(gateway).sort()).toEqual([
      'markSent',
      'prepare',
      'readRecord',
      'reportForm',
      'sendQueued',
      'setAside',
      'setProfile',
    ]);
    expect(Object.getPrototypeOf(gateway)).toBe(Object.prototype);
  });

  it('has no way to send a letter for the jobs that write, whatever its type says', () => {
    const gateway: object = onlyWriting(new FakeUpstreamGateway());
    expect(Object.keys(gateway).sort()).toEqual(['prepare', 'readRecord', 'setProfile']);
    expect(Object.getPrototypeOf(gateway)).toBe(Object.prototype);
  });

  it('lets only what is for pasted answers add one, and only what lists forms do that', () => {
    const upstream = new FakeUpstreamGateway();
    expect(Object.keys(onlyAnswering(upstream)).sort()).toEqual(['addReply', 'readRecord']);
    expect(Object.keys(onlyListing(upstream)).sort()).toEqual(['listForms', 'readRecord']);
    const asking: object = onlyAskingCover(upstream);
    expect(Object.keys(asking).sort()).toEqual(['listNotCovered', 'readRecord']);
  });

  it('passes on the rest as it is', async () => {
    const upstream = new FakeUpstreamGateway();
    const gateway = onlyWriting(upstream);
    const profile = { name: 'Ann', email: 'ann@example.org', place: 'uk' };
    await gateway.setProfile(ann, profile, NEVER_STOPS);
    const written = await gateway.prepare(ann, EVERY_BROKER, NEVER_STOPS);
    const record = await gateway.readRecord(ann);
    expect(record).toEqual(await upstream.readRecord(ann));
    expect(record.requests).toHaveLength(written.letters + written.forms);
  });
});
