import { UpstreamError } from '@unlisted/core';
import type { ToolResult } from '../mcp/index.js';

/** What a tool answered. It can hold personal details. Throws the `refusal` when it did not work. */
export function accepted(result: ToolResult): unknown {
  if (!result.ok) throw refusal(result.reason);
  return result.value;
}

/**
 * What upstream's answer means when a tool did not do its work. Its words are not passed on: they
 * repeat what the person typed, or the path of their folder. What it says by itself, it says before
 * it saves anything. "It failed: " is an error that it did not expect, at any point.
 */
export function refusal(reason: string): UpstreamError {
  if (reason.startsWith('Another run of this tool is still working')) {
    return new UpstreamError('busy', "Another run of upstream holds the person's folder");
  }
  if (/^Your record of what was sent cannot be read|^Expected a regular file/.test(reason)) {
    return new UpstreamError('unreadable-record', "Upstream cannot read the person's record");
  }
  if (!reason.startsWith('It failed: ')) {
    return new UpstreamError('refused', 'Upstream does not accept what it was given');
  }
  if (/^It failed: \[Errno \d+\] (?:No space left|Disk quota|Read-only file)/.test(reason)) {
    return new UpstreamError('disk', 'Upstream cannot save: the disk is full or read-only');
  }
  return new UpstreamError('not-finished', 'Upstream failed with an error of its own');
}
