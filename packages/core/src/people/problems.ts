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

  add(field: PersonField, what: keyof typeof PROBLEMS): void {
    this.list.push({ field, message: `${FIELD_NAMES[field]}: ${PROBLEMS[what]}` });
  }

  /** So that a text that was refused is not reported as missing too. */
  has(field: PersonField): boolean {
    return this.list.some((problem) => problem.field === field);
  }
}

const MAX_LENGTH = 200;

/**
 * One line of text, without the spaces around it and with single ones inside. The invisible marks for
 * the direction of writing come along when an address is copied, and upstream takes them out as well.
 * Undefined when it is empty, or refused.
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
  return tidySpaces(text) || undefined;
}

/** Without the spaces around it, and with single ones inside. */
export const tidySpaces = (text: string): string => text.replace(/\s+/g, ' ').trim();
