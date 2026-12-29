import type { SentLetter, WaitingLetter } from '@unlisted/core';
import { DamagedStateError } from './errors.js';
import { flag, isRecord, isString, own, type JsonRecord } from './json.js';
import type { RequestView, UpstreamStateView } from './state-view.js';
import { asUpstreamUses, isShownWhole, isWhole } from './upstream-text.js';

/**
 * The letters that wait, in the order upstream sends them: as `records.unsent` and
 * `tracker.send_queue` pick and sort them. A letter that upstream would send must never be missing
 * here, or be shown as something else, because people agree to what this gives. So whatever upstream
 * does not write itself is refused.
 *
 * It can give a letter that upstream does not send: its rules by region (`regions.allowed`) need data
 * that is not in the record.
 */
export function waitingLetters(state: JsonRecord, view: UpstreamStateView): WaitingLetter[] {
  const brokers = own(state, 'brokers') ?? {};
  if (!isRecord(brokers)) throw new DamagedStateError('its brokers are not a map');
  const saved = own(state, 'requests');
  const requests = new Map<string, RequestView>(view.requests.map((r) => [r.ref, r]));
  const noApps = flag(state, 'avoid_apps', 'the record');

  const found: { readonly letter: WaitingLetter; readonly last: boolean }[] = [];
  const add = (
    request: RequestView,
    written: { readonly subject?: string; readonly body?: string },
    name: Pick<WaitingLetter, 'ref' | 'followUp' | 'kind'>,
  ): void => {
    const broker = own(brokers, request.brokerKey);
    // Upstream itself stops at a letter to a broker that it does not have.
    if (!isRecord(broker)) throw new DamagedStateError('a letter waits for an unknown broker');
    const to = own(broker, 'email') ?? '';
    if (to === '' || flag(broker, 'left_out', 'a broker')) return;
    const { subject, body } = written;
    if (!isString(to) || !isShownWhole(to) || subject === undefined || body === undefined) {
      throw new DamagedStateError('a letter that waits has no usable recipient, subject or text');
    }
    const { brokerName } = request;
    if (![subject, body, brokerName].every(isWhole)) {
      throw new DamagedStateError('a letter that waits has half a character in it');
    }
    const byHandOnly = flag(broker, 'unseen', 'a broker');
    const text = asUpstreamUses(body);
    found.push({
      letter: { ...name, brokerName, to, subject: asUpstreamUses(subject), text, byHandOnly },
      last: request.sendRefused,
    });
  };

  const seen = new Set<string>();
  for (const mail of view.queuedMail) {
    const request = requests.get(mail.ref);
    if (request === undefined) continue;
    const name = `${mail.ref}:${mail.label}`;
    if (seen.has(name)) throw new DamagedStateError('two follow-ups have the same name');
    seen.add(name);
    add(request, mail, { ref: request.ref, followUp: mail.label, kind: kindOf(mail.label) });
  }
  for (const request of view.requests) {
    if (request.state !== 'draft' || request.via === 'form') continue;
    const fields = isRecord(saved) ? own(saved, request.ref) : undefined;
    // Upstream names the letter by this one, and not by the key of the request.
    if (!isRecord(fields) || own(fields, 'ref') !== request.ref) {
      throw new DamagedStateError('a letter that waits does not have the reference of its request');
    }
    if (noApps && request.brokerKey.startsWith('app-') && !own(fields, 'sent_at')) continue;
    add(request, request, { ref: request.ref, kind: 'first-letter' });
  }

  // With this service, letters go to an address that is made when they are sent, and not to `to`.
  if (found.length > 0 && own(state, 'simplelogin')) {
    throw new DamagedStateError('its letters go through an alias service, which is not supported');
  }
  return [false, true].flatMap((last) =>
    found.filter((each) => each.last === last).map(({ letter }) => letter),
  );
}

function kindOf(label: string): WaitingLetter['kind'] {
  // Upstream's name for a first letter. It never puts one in this queue.
  if (label === 'request') throw new DamagedStateError('a follow-up says it is a first letter');
  if (label.startsWith('answer-')) return 'answer';
  return label === 'reminder' || label === 'final-notice' ? label : 'other';
}

/**
 * The letter that went, while the record has it. `email_body` holds it once `body` was replaced by a
 * text for the broker's form.
 */
export function sentLetter(request: RequestView): SentLetter | undefined {
  const { emailBody, body, subject, via } = request;
  if (emailBody !== undefined) {
    // Otherwise the request went back to email since, and the subject is that of its new letter.
    return via === 'form' && subject !== undefined
      ? { subject, text: emailBody }
      : { text: emailBody };
  }
  if (via === 'form' || request.sentAt === undefined || body === undefined) return undefined;
  return { ...(subject === undefined ? {} : { subject }), text: body };
}
