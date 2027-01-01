import {
  formFingerprint,
  isFormWaiting,
  type FormAnswer,
  type KnownRequest,
  type ListedForm,
  type TextHash,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';

/** In the order in which most forms ask. A field that is not here comes last, in the tool's own word. */
const LABELS: Readonly<Record<string, string>> = {
  name: 'Name',
  email: 'Email address',
  email2: 'Second email address',
  email3: 'Third email address',
  city: 'City',
  region: 'State or region',
  country: 'Country',
};
/** The text to paste has a place of its own in the answer. */
const TEXT = 'request_text';

/**
 * The form of a request, for the person to fill in. Undefined when none waits, and when the one that was listed
 * is not the one that waits now: then the next job lists it again.
 */
export function formAnswer(
  {
    hash,
    readHistoryLine,
  }: {
    readonly hash: TextHash;
    readonly readHistoryLine: (line: string) => Pick<HistoryLine, 'isIdDemandOfForm'>;
  },
  request: Pick<KnownRequest, 'ref' | 'formText' | 'state' | 'log'>,
  listed: ListedForm | undefined,
): FormAnswer | undefined {
  const { formText, log, ref } = request;
  if (listed === undefined || formText === undefined || !isFormWaiting(request)) return undefined;
  const fingerprint = formFingerprint({ ref, formText }, hash);
  if (listed.fingerprint !== fingerprint) return undefined;
  const { asksFor, enter, instructions, page } = listed.form;
  const known = Object.keys(LABELS);
  const placeOf = (name: string): number =>
    known.includes(name) ? known.indexOf(name) : known.length;
  return {
    page,
    ...(asksFor === undefined ? {} : { asksFor }),
    ...(instructions === undefined ? {} : { instructions }),
    fingerprint,
    enter: Object.entries(enter)
      .filter(([name]) => name !== TEXT)
      .sort(([one], [other]) => placeOf(one) - placeOf(other))
      .map(([name, value]) => ({ label: labelOf(name), value })),
    text: formText === '' ? undefined : formText,
    canDemandId: !log.some((line) => readHistoryLine(line).isIdDemandOfForm),
  };
}

const labelOf = (name: string): string =>
  Object.hasOwn(LABELS, name) ? (LABELS[name] ?? name) : name.replaceAll('_', ' ');
