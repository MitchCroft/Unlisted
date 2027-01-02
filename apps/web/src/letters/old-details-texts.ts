import type { OldDetails } from '@unlisted/core';

type OldPart = OldDetails['changed'][number];

/** "your name, your email addresses and where you live" */
const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
const changed = (names: Record<OldPart, string>) => (parts: readonly OldPart[]) =>
  `This has changed since it was written: ${listed(parts.map((part) => names[part]))}.`;

/** As long as this is so, nothing goes from here, but somebody can send a letter or a form by hand. */
const behind = (whom: string): string =>
  'The tool that Unlisted uses may not have the newest details yet. So this can ' +
  `still say what was there before. Read it, and check what it says about ${whom}.`;

/** What the pages say about texts that were written before the details of the person changed. */
export const oldDetailsTexts = {
  /** About the person who reads it. */
  you: {
    title: 'Written with your old details',
    unsureTitle: 'Perhaps written with your old details',
    unsure: 'Unlisted cannot tell. Read it, and check what it says about you.',
    behind: behind('you'),
    subject: 'The subject still has your old name, because it continues the earlier letters.',
    changed: changed({
      name: 'your name',
      addresses: 'your email addresses',
      place: 'where you live',
      law: 'the privacy law that counts for you',
      authority: 'the authority for a complaint',
    }),
  },
  them: {
    title: 'Written with the old details',
    unsureTitle: 'Perhaps written with the old details',
    unsure: 'Unlisted cannot tell. Read it, and check what it says about the person.',
    behind: behind('the person'),
    subject: 'The subject still has the old name, because it continues the earlier letters.',
    changed: changed({
      name: 'the name',
      addresses: 'the email addresses',
      place: 'where the person lives',
      law: 'the privacy law that counts for the person',
      authority: 'the authority for a complaint',
    }),
  },
  advice: {
    'set-aside': 'It stays as it is. Set it aside if it should not go like this.',
    'set-aside-there':
      'It stays as it is. You can set it aside where the letters are checked, if it should not go like this.',
    'by-hand': 'You can correct it in your mail program before you send it.',
    form: 'You can correct the text by hand before you submit the form.',
  },

  // In a list
  row: 'Old details',
  rowUnsure: 'Perhaps old details',

  // In the last question
  asked: 'Old details',
  has: (what: string) => `${what[0]?.toUpperCase() ?? ''}${what.slice(1)} has the old details.`,
  moreHave: (count: number) =>
    count === 1 ? 'So has 1 letter more.' : `So have ${String(count)} letters more.`,
  cannotTell: (count: number, isAll: boolean) => {
    const letters = count === 1 ? 'letter' : 'letters';
    return `Unlisted cannot tell for ${String(count)} ${isAll ? letters : `other ${letters}`}.`;
  },
} as const;
