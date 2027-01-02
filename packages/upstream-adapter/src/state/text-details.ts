import { createHash } from 'node:crypto';
import type {
  DetailPart,
  DetailPrints,
  SubjectDetails,
  TextDetails,
  UpstreamRequest,
} from '@unlisted/core';
import { firstLetterOf, JURISDICTION_EXPORT } from '../jurisdictions/jurisdictions.js';
import { isRecord, own, type JsonRecord } from './json.js';
import type { RequestView, UpstreamStateView } from './state-view.js';

type Details = Pick<UpstreamRequest, 'details'>;
type Prints = Omit<DetailPrints, 'law'>;

/**
 * Which details of the person each text of a request would have if upstream wrote it now, and a print of each
 * text. Upstream writes a text once and keeps it, so what it has is what the person's details were then
 * (`tracker.redraft`, `templates.py`; docs/research/upstream-findings.md, section 3).
 *
 * Nothing is looked for in a text: a name can be a part of another word. What a text has follows from its kind.
 */
export function textDetailsReader(
  state: JsonRecord,
  view: UpstreamStateView,
): (request: RequestView) => Details {
  const person = detailsIn(own(state, 'profile'));
  if (person === undefined) return () => ({});
  const brokers = own(state, 'brokers');
  const mail = new Map<string, TextDetails[]>();
  const has = (parts: readonly DetailPart[], request: RequestView): Has => {
    const broker = isRecord(brokers) ? own(brokers, request.brokerKey) : undefined;
    // Each of these has texts of its own, and some of them name nobody.
    const isRegional = [broker, request.extra].some(
      (it) => isRecord(it) && ['regional', 'regional_place'].some((key) => Boolean(own(it, key))),
    );
    return isRegional ? { has: ALL, isCertain: false } : { has: parts };
  };
  const requests = new Map(view.requests.map((request) => [request.ref as string, request]));
  for (const { ref, label, body, subject } of view.queuedMail) {
    const request = requests.get(ref);
    if (request === undefined || body === undefined) continue;
    const parts = partsOfFollowUp(label);
    const text: TextDetails = {
      ...{ what: 'follow-up', followUp: label, text: printOf(body) },
      ...(parts === undefined ? { has: ALL, isCertain: false } : has(parts, request)),
      ...(request.subject !== undefined && subject === `Re: ${request.subject}`
        ? { continues: printOf(request.subject) }
        : {}),
    };
    mail.set(ref, [...(mail.get(ref) ?? []), text]);
  }
  return (request) => {
    const { body, emailBody, ref, via } = request;
    const letter = via === 'form' ? emailBody : body;
    const form = via === 'form' ? body : undefined;
    const texts: TextDetails[] = [
      ...(letter === undefined
        ? []
        : [{ what: 'letter' as const, text: printOf(letter), ...has(ALL, request) }]),
      ...(form === undefined
        ? []
        : [
            {
              ...{ what: 'form' as const, text: printOf(form) },
              ...has(namesNobody(request.brokerKey, form) ? [] : ['name'], request),
            },
          ]),
      ...(mail.get(ref) ?? []),
    ];
    const now = { ...person, law: printOf(request.law ?? '') };
    const subject = subjectOf(request);
    return texts.length === 0 ? {} : { details: { now, texts, ...(subject && { subject }) } };
  };
}

type Has = Pick<TextDetails, 'has' | 'isCertain'>;

/** The law of a first letter follows from the place. */
const ALL: readonly DetailPart[] = ['name', 'addresses', 'where', 'place'];

/**
 * Upstream puts the name behind that of the law, unless the company asks for a subject of its own, the letter is
 * German or for a place with texts of its own, or it is the text for a form (`templates.first_letter`).
 */
function subjectOf({ ref, subject }: RequestView): SubjectDetails | undefined {
  if (subject === undefined) return undefined;
  const hasName =
    subject.endsWith(` [${ref}]`) && BEFORE_NAME.some((start) => subject.startsWith(start));
  return { text: printOf(subject), has: hasName ? ['name'] : [] };
}
const BEFORE_NAME = [
  ...new Set(JURISDICTION_EXPORT.places.map(({ lawName }) => `${lawName} from `)),
];

/** Undefined for one that this version does not know. */
function partsOfFollowUp(label: string): readonly DetailPart[] | undefined {
  // It asks about the addresses that the company left out, or says what the first one is for.
  if (label === 'answer-partial') return ['name', 'addresses'];
  if (label.startsWith('answer-') || label === 'reminder') return ['name'];
  // It names the authority for a complaint.
  return label === 'final-notice' ? ['name', 'law'] : undefined;
}

/** The forms of which upstream keeps the details away from the text (`templates.form_text`). */
const namesNobody = (brokerKey: string, text: string): boolean =>
  (['more-serasa', 'more-marknadsinformation-analys-mia-ab'].includes(brokerKey) &&
    !isReminder(text)) ||
  text.startsWith('Please remove my own matching record and stop sharing it. Reference ');

/** Without an address, a reminder takes the place of the text for the form (`tracker.chase`). It has the name. */
const isReminder = (text: string): boolean => text.startsWith('To the privacy contact at ');

function detailsIn(profile: unknown): Prints | undefined {
  if (!isRecord(profile)) return undefined;
  const print = (...keys: readonly string[]): string =>
    printOf(JSON.stringify(keys.map((key) => asSaved(own(profile, key)))));
  const letter = firstLetterOf(own(profile, 'place'));
  return {
    name: print('name'),
    addresses: print('email', 'email2', 'reply_only', 'own_domain', 'alias_domain'),
    where: print('city', 'region', 'country'),
    place: print('place'),
    ...(letter === undefined ? {} : { letter: printOf(letter) }),
  };
}

/** Upstream leaves some out when they are empty, and not all. */
const asSaved = (value: unknown): unknown => (value === '' || value === undefined ? null : value);

const PRINT_LENGTH = 16;

/** Only to be compared. It is short because there are some for each request of a person. */
const printOf = (text: string): string =>
  createHash('sha256').update(text).digest('base64url').slice(0, PRINT_LENGTH);

/** What upstream writes when it takes a follow-up out of its queue and sends nothing. */
const DAY = /^\S+ {2}/;
const SET_ASIDE = /^(Answer [\w ]+|Reminder|Final notice) set aside, not sent\.$/;

/** The newest line that says that a follow-up was set aside. */
export function setAsideLine(log: readonly string[]): UpstreamRequest['setAside'] {
  const line = log.findLastIndex((text) => SET_ASIDE.test(text.replace(DAY, '')));
  const what = SET_ASIDE.exec((log[line] ?? '').replace(DAY, ''))?.[1];
  if (what === undefined) return undefined;
  return {
    line,
    what: what === 'Reminder' ? 'reminder' : what === 'Final notice' ? 'final-notice' : 'answer',
  };
}
