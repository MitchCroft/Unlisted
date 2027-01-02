/** How often the daily round comes, for everybody who uses this app. An admin chooses it. */
export const HOW_OFTEN = ['twice-a-day', 'every-day', 'every-three-days', 'every-week'] as const;
export type HowOften = (typeof HOW_OFTEN)[number];

export const USUALLY: HowOften = 'every-day';

/** Anything as a choice. What is none, such as a damaged value or nothing at all, is the usual one. */
export const asHowOften = (value: unknown): HowOften =>
  HOW_OFTEN.find((each) => each === value) ?? USUALLY;

/** A round comes after so many days. */
export const DAYS_BETWEEN: Readonly<Record<HowOften, number>> = {
  'twice-a-day': 1,
  'every-day': 1,
  'every-three-days': 3,
  'every-week': 7,
};
