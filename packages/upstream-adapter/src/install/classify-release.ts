import type { WheelFiles } from './read-wheel.js';

export interface FileChange {
  readonly path: string;
  readonly change: 'added' | 'removed' | 'modified';
  readonly category: 'data' | 'code';
}

export interface ReleaseClassification {
  readonly kind: 'data-only' | 'code';
  readonly from: string;
  readonly to: string;
  readonly changes: readonly FileChange[];
}

export function classifyRelease(
  _pinned: WheelFiles,
  _candidate: WheelFiles,
): ReleaseClassification {
  return { kind: 'data-only', from: '', to: '', changes: [] };
}
