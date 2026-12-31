import type { PersonLine } from '@unlisted/core';

/** Whether this account has added the person, and may do everything for them. */
export const isOwner = ({ mayDo }: PersonLine): boolean => mayDo === 'everything';

/**
 * The person whom the account sends requests for as themselves. Before anybody has said whose requests
 * they are, that is the only one that the account has added.
 */
export function ownPerson(people: readonly PersonLine[]): PersonLine | undefined {
  const own = people.filter(isOwner);
  const said = own.find(({ givenFor }) => givenFor === 'self');
  if (said !== undefined) return said;
  const [first, ...others] = own.filter(({ givenFor }) => givenFor === undefined);
  return others.length === 0 ? first : undefined;
}

/** The addresses of the pages of a person. Every link takes them from here. */
export const pageOf = {
  overview: (id: string) => `/people/${id}`,
  setUp: (id: string) => `/people/${id}/set-up`,
} as const;
export const ADD_PERSON = '/people/new';
