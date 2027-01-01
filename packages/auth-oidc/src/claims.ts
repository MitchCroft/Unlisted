import { ServiceSignInError, type ExternalIdentity } from '@unlisted/core';
import type { ClaimNames } from './oidc-settings.js';

/** What the service says about a person: the fields of the proof, or of its answer to a question for more. */
export type Claims = Readonly<Record<string, unknown>>;

type Said = Pick<ExternalIdentity, 'email' | 'emailVerified' | 'displayName' | 'groups'>;

/** The fields to look at. Undefined where there is none, so that it is always "not said". */
export interface Fields {
  readonly email: string;
  readonly emailVerified: string | undefined;
  readonly name: string;
  readonly groups: string | undefined;
}

export function fieldsFor({
  email = 'email',
  emailVerified,
  name = 'name',
  groups,
}: ClaimNames): Fields {
  const standard = email === 'email' ? 'email_verified' : undefined;
  return { email, emailVerified: emailVerified ?? standard, name, groups };
}

/** Whether the proof alone says everything that it can be asked for. */
export const isComplete = (proof: Claims, fields: Fields): boolean =>
  Object.values(fields).every(
    (field: string | undefined) => field === undefined || said(proof, field) !== undefined,
  );

/** The proof comes first, and then what the service said when it was asked for more. */
export function whatIsSaid(answers: readonly Claims[], fields: Fields): Said {
  const first = (field: string | undefined): unknown =>
    answers.map((answer) => said(answer, field)).find((value) => value !== undefined);

  // The address and whether it is verified come from one answer, because one can say that the address is
  // verified which it knows, while the other one has another address.
  const withEmail = answers.filter((answer) => said(answer, fields.email) !== undefined);
  const source =
    withEmail.find((answer) => said(answer, fields.emailVerified) !== undefined) ?? withEmail[0];
  if (source === undefined) throw new ServiceSignInError('no-email');
  const email = text(said(source, fields.email));
  const name = first(fields.name);
  const groups = first(fields.groups);
  return {
    email,
    emailVerified: said(source, fields.emailVerified) === true,
    displayName: name === undefined ? email : text(name),
    groups: list(groups),
  };
}

/** Empty and `null` are the same as not there, which is how the standard says it (section 5.3.2). */
function said(answer: Claims, field: string | undefined): unknown {
  const value = field !== undefined && Object.hasOwn(answer, field) ? answer[field] : undefined;
  return value === null || value === '' ? undefined : value;
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new ServiceSignInError('claim-unusable');
  return value;
}

/**
 * What is no list does not say which groups somebody is in. A text is not taken for the name of one group,
 * because it can be several names in one.
 */
const list = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) ? value.map(text) : undefined;
