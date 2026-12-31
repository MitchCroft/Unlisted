import { createHash } from 'node:crypto';
import type { TextHash } from '@unlisted/core';

/** The same sums as in the app, so that a fingerprint in a test looks like a real one. */
export const testHash: TextHash = {
  sha256: (text) => createHash('sha256').update(text).digest('hex'),
};
