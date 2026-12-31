import { describe, expect, it } from 'vitest';
import { asRequestRef } from '../ids.js';
import { lettersThatWent } from './reply-text-reader.js';
import type { UpstreamRequest } from './upstream.js';

describe('[reply-text] the requests that a mail can be an answer to', () => {
  const sentAt = new Date('2026-12-01T10:00:00Z');
  const request = (ref: string, more: Partial<UpstreamRequest>): UpstreamRequest => ({
    ...({ ref: asRequestRef(ref), state: 'sent' } as UpstreamRequest),
    ...more,
  });

  it('are those that a letter went for, with the ids of their letters', () => {
    const requests = [
      request('req-00000001', { sentAt, letterIds: ['<1@example.org>'] }),
      // Somebody sent this one by hand.
      request('req-00000002', { sentAt }),
      request('req-00000003', { state: 'draft' }),
      // As upstream has it, which looks for no answer to a letter that waits.
      request('req-00000004', { state: 'draft', sentAt }),
    ];
    expect(lettersThatWent({ requests })).toEqual([
      { ref: 'req-00000001', sentAt, mailIds: ['<1@example.org>'] },
      { ref: 'req-00000002', sentAt, mailIds: [] },
    ]);
  });
});
