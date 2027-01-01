import type { Bucket, PersonLine } from '@unlisted/core';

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

/** A group of requests, and those in a state that this version does not know. */
export type Group = Bucket | 'unknown';

/** The last part of the address of each group of companies, in the order of the lists and the menu. */
export const GROUP_ADDRESSES: Readonly<Record<Group, string>> = {
  needs_you: 'needs-you',
  needs_escalation: 'can-complain',
  waiting_on_broker: 'waiting',
  they_say_resolved: 'they-say-resolved',
  closed: 'closed',
  unknown: 'not-known',
};
export const GROUPS = Object.keys(GROUP_ADDRESSES) as readonly Group[];

/** What several things to do share is open beside the overview at one of these. */
export const CHECK_LETTERS = 'check-letters';
export const COMPLAIN = 'complain';
/** What came of the last letters is open beside them at this one. */
export const WHAT_HAPPENED = 'what-happened';

/** The part "Your mailbox" of the set-up, which other pages lead to. */
export const MAILBOX_PART = 'your-mailbox';

/** The addresses of the pages of a person. Every link takes them from here. */
export const pageOf = {
  overview: (id: string) => `/people/${id}`,
  /** One request, or `CHECK_LETTERS` or `COMPLAIN`, beside the overview. */
  open: (id: string, what: string) => `/people/${id}/${what}`,
  companies: (id: string) => `/people/${id}/companies`,
  group: (id: string, group: Group) => `/people/${id}/companies/${GROUP_ADDRESSES[group]}`,
  history: (id: string) => `/people/${id}/history`,
  /** Only for the owner. */
  whoDidWhat: (id: string) => `/people/${id}/who-did-what`,
  letters: (id: string) => `/people/${id}/letters`,
  /** One of the letters to check, or `WHAT_HAPPENED`, beside them. */
  letter: (id: string, letter: string) => `/people/${id}/letters/${letter}`,
  lettersByHand: (id: string) => `/people/${id}/letters/by-hand`,
  letterByHand: (id: string, letter: string) => `/people/${id}/letters/by-hand/${letter}`,
  sent: (id: string) => `/people/${id}/sent`,
  sentLetter: (id: string, letter: string) => `/people/${id}/sent/${letter}`,
  /** The part of the set-up where a mailbox is connected and tested. */
  mailbox: (id: string) => `/people/${id}/set-up#${MAILBOX_PART}`,
  setUp: (id: string) => `/people/${id}/set-up`,
} as const;
export const ADD_PERSON = '/people/new';
