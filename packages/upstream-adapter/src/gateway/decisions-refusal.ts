import { UpstreamError } from '@unlisted/core';
import type { ToolResult } from '../mcp/index.js';
import { accepted } from './refusal.js';

/**
 * What upstream says when it does not do what a person decided, by how it begins, and the same in the
 * app's words. Upstream's own go on with names, addresses or a path, so they are not passed on.
 */
const REASONS: readonly (readonly [begins: string, means: string])[] = [
  ['Tell me who you are first', 'this person has no details yet'],
  ['Choose the correct location in setup', 'the place and the country of this person do not agree'],
  ['No verified route for this request', "the rules for this person's region do not allow it"],
  ['No request with reference', 'there is no such request'],
  ['This broker is off the list', 'upstream took this broker off its list'],
  ['You skipped this broker', 'the person left this broker out'],
  ['App platforms', 'letters to app platforms are switched off'],
  ['Only a request on hold', 'this request is not on hold'],
  ['Choose a pending form', 'no form waits, and nothing went that the broker could answer'],
  ['That request is not waiting on a form', 'this request has no form'],
  ['You already reported this problem', 'the broker was told about this problem before'],
  ['This request already has mail waiting', 'another letter waits for this request'],
  ['That reply is empty', 'the reply has no text'],
  ['The saved mail settings', 'the folder has mail settings of upstream that it cannot use'],
];

/** What a tool answered, as `accepted` gives it. A refusal says which of the known reasons it was. */
export function decided(result: ToolResult): unknown {
  if (!result.ok) {
    const reason = REASONS.find(([begins]) => result.reason.startsWith(begins));
    if (reason !== undefined) throw refused(reason[1]);
  }
  return accepted(result);
}

/** Nothing was changed. The reason is for the operator, and names nobody. */
export const refused = (because: string): UpstreamError =>
  new UpstreamError('refused', `Not done: ${because}`);

/** Upstream did something, and not what was asked. The record tells what. */
export const unexpected = (tool: string): UpstreamError =>
  new UpstreamError('not-finished', `Upstream's answer to ${tool} is not the expected one`);
