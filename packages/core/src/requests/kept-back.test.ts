import { FakeRequestRepository, RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asPersonId } from '../ids.js';
import { KeptBackReminders } from './kept-back-reminders.js';
import {
  isKeptBack,
  NOTHING_KEPT_BACK,
  remindersLeftOut,
  remindersLeftOutBy,
  whyKeptBack,
  withoutKeptBack,
  type KeptBack,
} from './kept-back.js';
import { ref } from './test-support.js';

const [alpha, bravo] = [ref('alpha'), ref('bravo')];
const since = new Date('2026-12-30T10:00:00Z');
const kept: KeptBack = {
  requests: new Map([[alpha, { reason: 'left-out', since }]]),
  damaged: [],
};
const damaged: KeptBack = { ...kept, damaged: ['reminder_kept_back.request_ref'] };

describe('[review-approve] which letters are kept back', () => {
  const reminder = { ref: alpha, followUp: 'reminder' };
  const letters = [
    { ref: alpha },
    { ref: alpha, followUp: 'answer-wants_id' },
    { ref: alpha, followUp: 'final-notice' },
    reminder,
    { ref: bravo, followUp: 'reminder' },
  ];

  it('is the reminder of a request that somebody left out, and no other letter', () => {
    expect(letters.filter((each) => isKeptBack(kept, each))).toEqual([reminder]);
    expect(withoutKeptBack(letters, kept)).toEqual(letters.filter((each) => each !== reminder));
    expect(withoutKeptBack(letters, NOTHING_KEPT_BACK)).toEqual(letters);
  });

  it('is every reminder while something stored is damaged, and no other letter', () => {
    expect(withoutKeptBack(letters, damaged)).toEqual(letters.slice(0, 3));
    expect(whyKeptBack(damaged, alpha)).toEqual({ reason: 'left-out', since });
    expect(whyKeptBack(damaged, bravo)).toEqual({ reason: 'unclear', since: undefined });
    expect(whyKeptBack(kept, bravo)).toBeUndefined();
  });

  it('comes from the reminders that an approval or a job sets aside', () => {
    const approved = [
      { ref: alpha, followUp: 'reminder', part: 'set-aside' },
      { ref: bravo, followUp: 'reminder', part: 'send' },
      { ref: bravo, part: 'set-aside' },
      { ref: bravo, followUp: 'final-notice', part: 'set-aside' },
    ];
    expect(remindersLeftOut(approved)).toEqual([alpha]);
    const names = [`${alpha}:reminder`, bravo, `${bravo}:answer-wants_id`];
    expect(remindersLeftOutBy({ action: 'set-aside', letters: names })).toEqual([alpha]);
    expect(remindersLeftOutBy({ action: 'mark-sent', letters: names })).toEqual([]);
    expect(remindersLeftOutBy({ action: 'set-aside' })).toEqual([]);
  });
});

describe('[failure-contract] what is stored about reminders that are kept back', () => {
  const zoe = asPersonId('b0c1a2d3-0000-4000-8000-000000000001');

  it('is in the log once when it is damaged, and again when it is damaged once more', async () => {
    const [repository, logger] = [new FakeRequestRepository(), new RecordingLogger()];
    const reminders = new KeptBackReminders({ repository, logger });
    const damage = () => {
      repository.keepBack(zoe, [alpha], since).damageKeptBack(zoe, alpha);
    };
    expect(await reminders.of(zoe)).toEqual(NOTHING_KEPT_BACK);
    damage();
    for (let look = 0; look < 3; look += 1) {
      expect((await reminders.of(zoe)).damaged).toEqual(['reminder_kept_back.request_ref']);
    }
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: expect.stringContaining('None of their reminders goes') as string,
        fields: {
          personId: zoe,
          problemCode: 'JOB-10',
          places: ['reminder_kept_back.request_ref'],
        },
      },
    ]);
    repository.deletePerson(zoe);
    expect(await reminders.of(zoe)).toEqual(NOTHING_KEPT_BACK);
    damage();
    await reminders.of(zoe);
    expect(logger.entries).toHaveLength(2);
  });
});
