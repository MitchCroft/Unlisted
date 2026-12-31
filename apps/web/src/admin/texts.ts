import type { OnHoldAnswer } from '@unlisted/core';

export type Why = OnHoldAnswer['why'];

/** What somebody reads who has to decide. `then` is what follows from going on with what is there. */
interface Case {
  readonly title: string;
  readonly text: string;
  readonly check: string;
  readonly then: readonly string[];
}

const PUT_BACK = 'Put it back, and the work goes on by itself.';
const CHECK_AGAIN = 'Letters that wait have to be checked again.';
const SOME_TWICE = 'Some companies may get a second letter.';
const NOT_AS_LEFT: Case = {
  title: 'The folder is not as Unlisted left it',
  text: 'Something else has changed it since the last work, and nobody can tell whether it is newer or older.',
  check: `Is there a copy that you know to be the newest? ${PUT_BACK}`,
  then: [CHECK_AGAIN, SOME_TWICE],
};

/** What the page "On hold" says, in one place so that it can be translated. */
export const texts = {
  title: 'On hold',
  lead: 'Unlisted stopped the work for these people, because their folder is not as it left it. Nothing is sent for them until that is settled.',
  what: 'who is on hold',
  nobody: 'Nobody',
  nobodyText: 'The work for everybody goes on as planned.',
  everybody: 'Everybody on hold',
  noName: 'Somebody whose name cannot be read',
  since: (when: string) => `Since ${when}`,
  notNoticed: 'No work has come to it yet',

  cases: {
    older: {
      title: 'An older copy is in the folder',
      text: 'The last work of Unlisted left a newer folder than the one that is there now. That happens when a backup was put back.',
      check: `Is there a newer copy, for example in another backup? ${PUT_BACK}`,
      then: [
        CHECK_AGAIN,
        'Companies that got a letter after the older copy was made may get a second one.',
      ],
    },
    'cut-off': {
      title: 'The last work was cut off',
      text: 'Unlisted stopped in the middle of it, for example in a power cut. What is in the folder may not be complete.',
      check: `Is there a copy from before that? ${PUT_BACK}`,
      then: [CHECK_AGAIN, SOME_TWICE],
    },
    other: NOT_AS_LEFT,
    unknown: {
      ...NOT_AS_LEFT,
      text: 'Unlisted has no note of how its last work left the folder, so it cannot tell whether this is the newest one.',
    },
    damaged: {
      ...NOT_AS_LEFT,
      text: 'The note of how the last work left the folder cannot be read, so Unlisted cannot tell whether this is the newest one.',
    },
    lost: {
      title: 'The folder is empty',
      text: 'Nothing is left there of what Unlisted knew about these requests: no companies, no dates, no letters.',
      check: `Is the disk connected? Is there a backup? ${PUT_BACK}`,
      then: [
        'This person counts as new.',
        'Every company is written to again, also those that have a letter already.',
      ],
    },
    'cannot-read': {
      title: 'The folder cannot be read',
      text: 'It is not there, or nothing in it can be used. The log says why.',
      check: `Is the disk connected, and may Unlisted read it? Is there a backup? ${PUT_BACK}`,
      then: [],
    },
    'jobs-left': {
      title: 'The last work is not over yet',
      text: 'It ends in a few minutes at most, also after Unlisted was cut off. Only then can anybody say what is in the folder.',
      check: 'Wait a few minutes, and then look at the folder again.',
      then: [],
    },
  } satisfies Record<Why, Case>,

  folder: 'Folder',
  folderHint: 'On the machine that runs Unlisted. This is where a copy has to be put back.',
  newest: 'What is there now',
  newestOf: (when: string) => `The newest entry is from ${when}`,
  newestUnknown: 'It has no date',
  newestNothing: 'Nothing',

  checkFirst: 'Check this first',
  howTo: 'The troubleshooting page says step by step how to put a copy back',
  lookAgain: 'Look at the folder again',
  looked: 'Looked just now. The folder is as described here.',
  noOther: 'If there is no other copy',
  goOnThen: 'Unlisted can go on with what is there. Then:',
  use: 'Use what is there…',

  changed: 'The folder changed while you were looking',
  changedText: 'So nothing was done. This is how it is now.',
  notOver: 'The last work is not over yet',
  notOverText: 'So nothing was done. Try again in a few minutes.',
  unreadable: 'The folder cannot be read',
  unreadableText: 'So nothing was done. A copy has to be put back first.',

  goOn: (name: string) => `Go on with what is there for ${name}?`,
  goOnText:
    'Letters that wait have to be checked again, and some companies may get a second letter.',
  goOnNothing: 'Nothing is there, so this person counts as new.',
  noWayBack: 'This cannot be undone, even if you find another copy later.',
  yes: 'Use what is there',
  yesMore: 'Go on…',
  really: 'Really start from nothing?',
  reallyText: (name: string) =>
    `Every company is written to again in ${name}’s name, also those that have a letter already. The letters still wait to be checked first.`,
  startFromNothing: 'Start from nothing',

  goesOn: (name: string) => `The work for ${name} goes on`,
  goesOnText: 'It is not on hold any more.',
  notHeld: 'Nobody is on hold here',
  notHeldText: 'The work for this person goes on, or there is no such person.',
} as const;
