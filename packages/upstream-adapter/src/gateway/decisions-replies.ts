import {
  asRequestRef,
  type AddReplyResult,
  type BrokerReply,
  type PastedReply,
  type RequestRef,
  type UpstreamRecord,
  type UpstreamRequest,
} from '@unlisted/core';
import type { McpSession } from '../mcp/index.js';
import { isRecord, isString, own, type JsonRecord } from '../state/json.js';
import { decided, unexpected } from './decisions-refusal.js';
import { ask, decide, requestOf } from './decisions-upstream.js';
import type { PersonJob } from './job.js';

const TOOL = 'fdb_read_reply';

export async function addReply(
  job: PersonJob,
  { text, ref: given }: PastedReply,
): Promise<AddReplyResult> {
  return decide(job, nothingThatWaits, async (upstream, record): Promise<AddReplyResult> => {
    const named = refsIn(text, record);
    const ref = given ?? named[0];
    if (ref === undefined) return whichRequest(upstream, text, record);

    const request = requestOf(record, ref);
    const isOfThisBroker = (other: RequestRef): boolean =>
      requestOf(record, other).brokerKey === request.brokerKey;
    if (named.length > 0 && !named.some(isOfThisBroker)) {
      return { recorded: false, because: 'which-request', mayAnswer: named };
    }
    // Upstream would take the reply as proof that this went, and would never send it.
    if (stillWaits(record, request)) return { recorded: false, because: 'still-waits', ref };
    const reply = toReply(await ask(upstream, TOOL, { ref, text }));
    if (reply?.ref !== ref) throw unexpected(TOOL);
    return { recorded: true, reply };
  });
}

/** A reply is about a letter that went. If the new list makes it wait again, that is the answer. */
const nothingThatWaits = (): undefined => undefined;

/** A letter that went, and would go again to a broker that is off the list by now, does not wait. */
const stillWaits = ({ waiting }: UpstreamRecord, request: UpstreamRequest): boolean =>
  request.state === 'draft' &&
  (request.sentAt === undefined ||
    request.via === 'form' ||
    waiting.some(({ ref }) => ref === request.ref));

/** Upstream goes by the name and the mail address of each broker, and says it in a sentence. */
async function whichRequest(
  upstream: McpSession,
  text: string,
  record: UpstreamRecord,
): Promise<AddReplyResult> {
  const result = await upstream.callTool(TOOL, { text });
  if (result.ok || !result.reason.startsWith('I cannot tell which request this reply is about.')) {
    decided(result);
    throw unexpected(TOOL);
  }
  const [, list = ''] = result.reason.split('it may answer: ');
  return { recorded: false, because: 'which-request', mayAnswer: refsIn(list, record) };
}

/** One reply as upstream says that it read it. Undefined when that is not as expected. */
export function toReply(value: JsonRecord): BrokerReply | undefined {
  const [name, kind] = [own(value, 'ref'), own(value, 'kind')];
  const answer = own(value, 'answer') ?? undefined;
  if (!isString(name) || !isString(kind)) return undefined;
  const ref = asRequestRef(name);
  if (answer === undefined) return { ref, kind };
  if (!isRecord(answer)) return undefined;
  // One with an address waits, and the record has it.
  if (own(answer, 'to') !== '') return { ref, kind };
  const [subject, text] = [own(answer, 'subject'), own(answer, 'body')];
  if (!isString(subject) || !isString(text)) return undefined;
  return { ref, kind, unsendableAnswer: { subject, text } };
}

/** The references of this person's requests in a text, as upstream looks for them. */
function refsIn(text: string, { requests }: UpstreamRecord): readonly RequestRef[] {
  const known = new Map<string, RequestRef>(requests.map(({ ref }) => [ref, ref]));
  const found = new Set(text.toLowerCase().match(/req-[0-9a-f]{8}/g));
  return [...found].flatMap((name) => known.get(name) ?? []);
}
