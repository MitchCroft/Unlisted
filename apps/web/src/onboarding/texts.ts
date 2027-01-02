/** What the page of the set-up says around its parts, in one place so that it can be translated. */
const COUNTS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];

export const texts = {
  title: 'Set up your requests',
  titleOther: 'Add a person',
  tabTitle: 'Set-up',
  titleOf: (name: string) => `The set-up of ${name}`,
  lead: (parts: number) =>
    `${COUNTS[parts] ?? String(parts)} short parts and one that is optional, all on this page. Nothing is sent before you have checked it.`,
  titleDamaged: 'Enter the details again',
  leadOther:
    'For somebody you answer for, such as a child or a parent. An adult who can decide for themselves is better off with an account of their own, and can share it with you.',
  goBackWithout: 'Go back without adding anybody',
  toOverview: 'Go to the overview',

  parts: 'Parts of the set-up',
  count: (done: number, all: number) => `${String(done)} of ${String(all)} parts done`,
  toDo: 'To do',
  notSaved: 'Not saved yet',
  done: 'Done',
  beingTested: 'Being tested',
  foot: 'You can stop at any time. What you saved is kept.',

  letter: 'What every letter will say',
  seeLetter: 'See the letter',
  backToForm: 'Back to the form',

  theDetails: 'the details',
  onlyLook: 'You can look at these requests, but not change them.',
} as const;
