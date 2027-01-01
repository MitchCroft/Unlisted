import { describe, expect, it } from 'vitest';
import { isNotClear, waitsToBeRead } from './reply.js';

const readAt = new Date('2026-12-29T00:00:00Z');

describe('[reply-text] whether a reply waits to be read by a person', () => {
  it.each(['unclear', 'click_link', '', 'a kind of a later version', 'constructor'])(
    'is so for %j until somebody has read it',
    (kind) => {
      expect(waitsToBeRead({ kind, readAt: undefined })).toBe(true);
      expect(waitsToBeRead({ kind, readAt })).toBe(false);
      // Reading it does not make it clear.
      expect(isNotClear({ kind })).toBe(true);
    },
  );

  it.each([
    'bounced',
    'done',
    'moved',
    'no_record',
    'received',
    'refused',
    'suppressed',
    'use_form',
    'wants_details',
    'wants_id',
  ])('is not so for %s, which the app understands', (kind) => {
    expect(waitsToBeRead({ kind, readAt: undefined })).toBe(false);
    expect(isNotClear({ kind })).toBe(false);
  });
});
