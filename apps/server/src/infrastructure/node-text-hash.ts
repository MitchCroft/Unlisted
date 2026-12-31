import { createHash } from 'node:crypto';
import type { TextHash } from '@unlisted/core';

export class NodeTextHash implements TextHash {
  sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
  }
}
