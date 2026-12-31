import type { Consent, ConsentFor } from './person.js';

/** What somebody reads before they agree. All of it is on the screen, and all of it is stored. */
export interface ConsentWording {
  /** Send it back to say which text was on the screen. */
  readonly id: string;
  /** Stands out above the points. */
  readonly notice?: string;
  /** One after the other. `first` begins the sentence and stands out, `rest` goes on from there. */
  readonly points: readonly { readonly first: string; readonly rest: string }[];
  /** Beside the box that somebody ticks. */
  readonly yes: string;
}

/** The whole text, one line for each part, as it is stored with a consent and shown in the history. */
export const wordingAsText = ({ notice, points, yes }: Omit<ConsentWording, 'id'>): string =>
  [
    ...(notice === undefined ? [] : [notice]),
    ...points.map(({ first, rest }) => `${first} ${rest}`),
    yes,
  ].join('\n');

const WHAT_COMPANIES_GET: ConsentWording['points'] = [
  {
    first: 'Each company gets',
    rest: 'the name, the email addresses, the town, the state and the country.',
  },
  {
    first: 'No company ever gets',
    rest: 'a street address, a birthday, a phone number or an identity document from Unlisted.',
  },
];
const WHAT_COMES_OF_IT: ConsentWording['points'] = [
  {
    first: 'A company may send back a copy of what it holds.',
    rest: 'That can be more than the letter said.',
  },
  {
    first: 'You can take this back at any time.',
    rest: 'Then nothing more goes. Letters that went cannot be called back.',
  },
];
const RESPONSIBLE = 'You are responsible for them. Unlisted gives no legal advice.';

/**
 * The newest text for each kind of request. The server gives it to the screen, and stores what it has here
 * when somebody agrees. **A changed text needs a new id,** because a screen may still show the old one.
 */
export const CONSENT_WORDINGS: Readonly<Record<ConsentFor, ConsentWording>> = {
  self: {
    id: 'self-1',
    points: [
      { first: 'Letters go in your name and from your own mailbox.', rest: RESPONSIBLE },
      ...WHAT_COMPANIES_GET,
      {
        first: 'Some companies may have nothing about you until the letter comes.',
        rest: 'To ask them, the letter has to say who you are.',
      },
      ...WHAT_COMES_OF_IT,
    ],
    yes: 'I agree to this',
  },
  guardian: {
    id: 'guardian-1',
    notice:
      'The letters say “This is my own request about my own personal information”, in the name of the person above. You agree to that sentence for them.',
    points: [
      { first: 'Letters go in this person’s name and from the mailbox.', rest: RESPONSIBLE },
      ...WHAT_COMPANIES_GET,
      {
        first: 'Some companies may have nothing about this person until the letter comes.',
        rest: 'To ask them, the letter has to say who the person is.',
      },
      ...WHAT_COMES_OF_IT,
    ],
    yes: 'I agree to this for the person I look after',
  },
};

/**
 * The id of the wording that somebody agreed to, found from the text that was stored: a consent holds no
 * id, and none can be added to one. Undefined when it was an older text than the newest one. Then ask again.
 */
export function wordingIdOf({
  givenFor,
  wording,
}: Pick<Consent, 'givenFor' | 'wording'>): string | undefined {
  const newest = CONSENT_WORDINGS[givenFor];
  return wording === wordingAsText(newest) ? newest.id : undefined;
}
