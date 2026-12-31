import { FIELD_NAMES as ACCOUNT_FIELD_NAMES } from '../auth/strings.js';
import { FIELD_NAMES as MAIL_FIELD_NAMES } from '../mail/strings.js';
import type { PersonProfile } from '../ports/upstream.js';
import type { PersonSettings } from './person.js';
import { FIELD_NAMES, PROBLEMS } from './strings.js';

export type PersonField = keyof PersonProfile | keyof PersonSettings | 'profile' | 'consent';

export interface PersonProblem {
  readonly field: PersonField;
  /** For the person: names the field and says what to do, and never repeats what was typed. */
  readonly message: string;
}

/** What is wrong with something that was typed, field by field. */
export class Problems {
  readonly list: PersonProblem[] = [];

  constructor(private readonly names: typeof FIELD_NAMES = FIELD_NAMES) {}

  add(field: PersonField, what: keyof typeof PROBLEMS): void {
    this.list.push({ field, message: `${this.names[field]}: ${PROBLEMS[what]}` });
  }

  /** So that a text that was refused is not reported as missing too. */
  has(field: PersonField): boolean {
    return this.list.some((problem) => problem.field === field);
  }
}

/** What a problem says without the name of its field in front, for a screen that shows it at the field. */
export function withoutFieldName(message: string): string {
  const names = [FIELD_NAMES, ACCOUNT_FIELD_NAMES, MAIL_FIELD_NAMES].flatMap((names) =>
    Object.values<string>(names),
  );
  const name = names.find((known) => message.startsWith(`${known}: `));
  return name === undefined ? message : message.slice(name.length + 2);
}

const MAX_LENGTH = 200;

/**
 * One line of text, without the spaces around it and with single ones inside. The invisible marks for
 * the direction of writing come along when an address is copied, and upstream takes them out as well.
 * Undefined when there is nothing to read in it, or when it is refused.
 */
export function checkLine(
  value: unknown,
  field: PersonField,
  problems: Problems,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    problems.add(field, 'notText');
    return undefined;
  }
  if (value.length > MAX_LENGTH) {
    // Before anything reads the text, so that a very long one takes no time.
    problems.add(field, 'tooLong');
    return undefined;
  }
  const text = value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
  if (/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(text)) {
    problems.add(field, 'hiddenCharacter');
    return undefined;
  }
  return isBlank(text) ? undefined : tidySpaces(text);
}

/**
 * What somebody can see of a line of text. Left out are the characters that only format a text, and those
 * that Unicode says to show as nothing (`DI`), some of which are letters and marks. A name keeps them,
 * because some languages need them.
 */
export const seen = (text: string): string => tidySpaces(text.replace(/[\p{Cf}\p{DI}]/gu, ''));

/** The empty braille pattern shows as a gap too, but Unicode counts it as something to see. */
const isBlank = (text: string): boolean => seen(text.replace(/\u2800/g, '')) === '';

/** Without the spaces around it, and with single ones inside. */
const tidySpaces = (text: string): string => text.replace(/\s+/g, ' ').trim();
