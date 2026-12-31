import type { PersonSettings } from './person.js';

/** The settings that decide how many companies get the name and address. */
export type Reach = Pick<PersonSettings, 'startingSet' | 'workContacts'>;

/** A setting that was changed so that more companies get them. */
export type AddsCompanies = keyof Reach;

/** What everybody starts with. */
export const FEWEST_COMPANIES: Reach = { startingSet: 'people-search', workContacts: false };

const MOST_COMPANIES: Reach = { startingSet: 'all', workContacts: true };
const isMost = (settings: Partial<Reach>, setting: AddsCompanies): boolean =>
  settings[setting] === MOST_COMPANIES[setting];

/** The owner was told how many more companies get the name and address, and said yes. */
export interface MoreCompanies {
  /** The settings that the number was for. A yes to one of them says nothing about another. */
  readonly settings: readonly AddsCompanies[];
  /**
   * What the screen said. Pass the server's own count, and only when the browser names the same number,
   * because that is what the owner said yes to. It is 0 when a choice adds nobody for now.
   */
  readonly companies: number;
}

/** Whether there is a yes to a number, for all of these settings. Anything else is no answer. */
export function isConfirmed<Yes extends MoreCompanies>(
  adds: readonly AddsCompanies[],
  given: Yes | undefined,
): given is Yes {
  if (given === undefined) return false;
  const { companies, settings } = given;
  return (
    Number.isSafeInteger(companies) &&
    companies >= 0 &&
    adds.every((setting) => settings.includes(setting))
  );
}

/** Which of the new settings let more companies get the name and address than the ones now. */
export const addsCompanies = (now: Reach, wanted: Partial<Reach>): readonly AddsCompanies[] =>
  (['startingSet', 'workContacts'] as const).filter(
    (setting) => isMost(wanted, setting) && !isMost(now, setting),
  );

/**
 * The new settings without a choice for the most companies that is there already. Somebody may be going
 * back to fewer at this moment, and saving the old choice again would undo that without a yes.
 */
export function withoutRepeats(
  now: Reach,
  wanted: Partial<PersonSettings>,
): Partial<PersonSettings> {
  const isRepeated = (setting: AddsCompanies): boolean =>
    isMost(wanted, setting) && isMost(now, setting);
  const { startingSet, workContacts, ...others } = wanted;
  return {
    ...others,
    ...(startingSet === undefined || isRepeated('startingSet') ? {} : { startingSet }),
    ...(workContacts === undefined || isRepeated('workContacts') ? {} : { workContacts }),
  };
}
