import { describe, expect, it } from 'vitest';
import { PersonFolderError, type PersonFolderProblem } from '../ports/person-folders.js';
import { UpstreamError, type UpstreamProblem } from '../ports/upstream.js';
import { OutsideGuardedJobError, RecordReplacedError } from '../record-check/run-records.js';
import {
  JOB_FAILURES,
  asJobFailure,
  jobFailureOf,
  whyAnswerFailed,
  whyJobFailed,
  whyRoundFailed,
} from './job-failure.js';

const ONE_LETTER = 'If it was sending letters, one may arrive twice.';
const IF_AGAIN = 'If it fails again, ask whoever runs Unlisted.';

describe('[job-cycle] why a job failed', () => {
  it('is told in a sentence of its own for each reason, with what to do next', () => {
    expect(Object.fromEntries(JOB_FAILURES.map((each) => [each, whyJobFailed(each)]))).toEqual({
      'not-started': 'This did not start, so nothing was sent. Start it again.',
      'not-allowed':
        'This did not start: whoever asked for it was not allowed to do that for this person at that ' +
        'moment. If it is still needed, start it yourself.',
      'no-details': 'The details are not complete yet. Fill them in first.',
      'letters-in-doubt':
        'This did not start: nobody has said yet whether some letters were sent. Answer that first, ' +
        'and then start it again.',
      'unknown-place':
        'This version of Unlisted does not know the place in the details, so it did nothing. Ask whoever ' +
        'runs Unlisted to run the newer version again, or choose another place in the details.',
      'unknown-law':
        'Some requests were made with a newer version of Unlisted, and this version does not know the law ' +
        'in them. So it sent nothing and read nothing. Ask whoever runs Unlisted to run the newer version ' +
        'again, and then start this again. Choosing another place in the details does not help.',
      folder:
        'Unlisted cannot use the folder of this person as it is. Starting this again does not help. ' +
        `Ask whoever runs Unlisted. ${ONE_LETTER}`,
      system:
        'The computer that Unlisted runs on did not let it do this. Ask whoever runs Unlisted, and ' +
        `then start it again. ${ONE_LETTER}`,
      'cut-off': `This was cut off. Start it again. ${ONE_LETTER} ${IF_AGAIN}`,
      'took-too-long': `This took too long, so Unlisted stopped it. Start it again. ${ONE_LETTER}`,
      'app-stopped': `Unlisted was stopped while it did this. Start it again. ${ONE_LETTER}`,
      'wrong-password':
        'The mailbox did not accept the password. Connect the mailbox again, and then start this ' +
        `again. ${ONE_LETTER}`,
      'no-mailbox':
        'Unlisted did not look for replies, because no mailbox is connected that has passed its test. ' +
        'Connect the mailbox, or test it again.',
      'server-not-usable':
        'Unlisted cannot use the mail server of this mailbox, so there may be replies that it does not know ' +
        'of. If it worked before, look again later. If this stays so, the name of the server is not known, ' +
        'or an admin has to allow it: look at the settings of the mailbox, or ask your admin.',
      'mailbox-not-read':
        'Unlisted could not read the mailbox to the end, so there may be replies that it does not know ' +
        'of. Look again later. If this stays so, let Unlisted read fewer folders of the mailbox.',
      'mailbox-stops-reading':
        'Some mail in the mailbox stops the look for replies, so Unlisted does not know of new replies. ' +
        'Ask whoever runs Unlisted. Until then, look into the mailbox yourself.',
      'nothing-sent':
        'No letter was sent. The page with the letters says why. Look at them there, and approve them ' +
        'again.',
      'letters-changed':
        'Something had changed since you looked, so some of it stayed as it was. Look at it again.',
      'no-answer-written':
        'The removal tool wrote no answer to this company, so none waits here. What you said about their answer is ' +
        'noted. If you want to answer them, do it from your own mailbox.',
      'which-request':
        'The text names another request than the one it was added to, so nothing was noted. Add it to ' +
        'the request that it answers.',
      'still-waits':
        'The letter to this company still waits here, so the answer was not noted. If you sent the ' +
        'letter yourself, say so, and then add the answer again.',
      'same-answer':
        'Unlisted has this answer already, so it was not noted a second time. A second one could make ' +
        'a company look as if it had asked twice.',
      'sending-stopped':
        'Sending stopped before it was done. The page with the letters says what came of each one. ' +
        'Unlisted does not go on by itself.',
      upstream: `The removal tool did not finish this. Start it again. ${ONE_LETTER} ${IF_AGAIN}`,
      other:
        `Something went wrong, and Unlisted cannot say what. Start it again. ${ONE_LETTER} ` +
        IF_AGAIN,
    });
  });

  it('is not known for a job from before there were reasons, and that is all it says', () => {
    expect(whyJobFailed(undefined)).toBe(whyJobFailed('other'));
  });

  it('[schedule] is told in other words for a round that nobody started, which is never to be started again', () => {
    const all = JOB_FAILURES.map((each) => [each, whyRoundFailed(each)] as const);
    // For these, a round is no different. Only the first four can come from one.
    const same = all.filter(([each, words]) => words === whyJobFailed(each)).map(([each]) => each);
    expect(same).toEqual([
      ...['no-details', 'unknown-place', 'no-mailbox', 'mailbox-stops-reading', 'nothing-sent'],
      ...['letters-changed', 'which-request', 'still-waits', 'same-answer', 'no-answer-written'],
      'sending-stopped',
    ]);
    for (const [each, words] of all.filter(([each]) => !same.includes(each))) {
      expect(words, each).not.toMatch(/start it again|start this again|start it yourself|twice/);
      expect(words, each).toMatch(/daily round|read no replies|looks for no replies/);
    }
    expect(whyRoundFailed(undefined)).toBe(whyRoundFailed('other'));
    expect(whyRoundFailed('mailbox-not-read')).toBe(
      'Unlisted could not read the mailbox to the end in its daily round. Until then it writes no ' +
        'reminders, because there may be replies that it does not know of. Unlisted tries again with its ' +
        'next daily round. If this stays so, let Unlisted read fewer folders of the mailbox.',
    );
  });

  it('says that nothing was sent only when that is certain', () => {
    const saying = (words: string) =>
      JOB_FAILURES.filter((each) => whyJobFailed(each).includes(words));
    expect(saying('nothing was sent')).toEqual(['not-started']);
    expect(saying('No letter was sent')).toEqual(['nothing-sent']);
    expect(saying('arrive twice')).toEqual(
      JOB_FAILURES.filter(
        (each) =>
          ![
            'not-started',
            'not-allowed',
            'no-details',
            'letters-in-doubt',
            'unknown-place',
            'unknown-law',
            'letters-changed',
            // A look for replies sends nothing.
            'no-mailbox',
            'server-not-usable',
            'mailbox-not-read',
            'mailbox-stops-reading',
            // An answer that somebody pasted is no letter.
            'which-request',
            'still-waits',
            'same-answer',
            // An answer that the removal tool was to write, and did not.
            'no-answer-written',
            // The page with the letters says it of each one.
            'nothing-sent',
            'sending-stopped',
          ].includes(each),
      ),
    );
  });

  it('says of a pasted answer whether to add it again, and never to start it again', () => {
    const notNoted = [
      ...['not-started', 'not-allowed', 'letters-in-doubt', 'letters-changed'],
      ...['which-request', 'still-waits', 'same-answer', 'unknown-place'],
    ];
    for (const each of JOB_FAILURES) {
      const words = whyAnswerFailed(each);
      // Only a look at the history tells what became of it.
      expect([each, words.includes('Look at the history')]).toEqual([
        each,
        !notNoted.includes(each),
      ]);
      expect(words).not.toContain('arrive twice');
    }
    expect(whyAnswerFailed(undefined)).toBe(whyAnswerFailed('cut-off'));
    expect(whyAnswerFailed('not-started')).toContain('the answer was not noted');
    // The text that was pasted is gone.
    expect(whyAnswerFailed('unknown-place')).toBe(
      'This version of Unlisted does not know the place in the details, so the answer was not noted. Ask ' +
        'whoever runs Unlisted to run the newer version again, or choose another place in the details. Then ' +
        'add the answer again.',
    );
  });

  const folders: Record<PersonFolderProblem, string> = {
    'unknown-person': 'folder',
    'never-made': 'folder',
    'already-made': 'folder',
    'no-data': 'folder',
    missing: 'folder',
    unsafe: 'folder',
    disk: 'system',
  };
  const upstream: Record<UpstreamProblem, string> = {
    refused: 'upstream',
    busy: 'upstream',
    'unreadable-record': 'folder',
    'other-mail-settings': 'folder',
    'unknown-place': 'unknown-place',
    'unknown-law': 'unknown-law',
    disk: 'system',
    'no-sandbox': 'system',
    'not-finished': 'upstream',
  };
  it.each<readonly [string, unknown, string]>([
    ...Object.entries(folders).map(
      ([problem, reason]) =>
        [
          `a folder: ${problem}`,
          new PersonFolderError(problem as PersonFolderProblem, 'marker', 'this-person'),
          reason,
        ] as const,
    ),
    ...Object.entries(upstream).map(
      ([problem, reason]) =>
        [
          `upstream: ${problem}`,
          new UpstreamError(problem as UpstreamProblem, 'marker'),
          reason,
        ] as const,
    ),
    ['another record', new RecordReplacedError(), 'folder'],
    ['a mistake in the app', new OutsideGuardedJobError(), 'other'],
    ['any other error', new Error('marker'), 'other'],
    ['a text', 'marker', 'other'],
    ['nothing', undefined, 'other'],
  ])('comes from what was thrown: %s', (_what, thrown, reason) => {
    expect(jobFailureOf(thrown)).toBe(reason);
  });

  it('is never anything that is not in the list', () => {
    for (const each of JOB_FAILURES) expect(asJobFailure(each)).toBe(each);
    for (const each of ['Dear Ann', '', 'toString', 5, null, undefined, ['cut-off']]) {
      expect(asJobFailure(each)).toBe('other');
    }
  });
});
