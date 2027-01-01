import {
  UnreadableSendingError,
  type EventRepository,
  type Job,
  type JobId,
  type PersonId,
  type SendingLetter,
  type SendingRepository,
} from '@unlisted/core';

export interface RunResultsParts {
  readonly events: Pick<EventRepository, 'broughtBy'>;
  readonly sendings: Pick<SendingRepository, 'findByJob'>;
}

/** What jobs brought, in a sentence, as far as that is stored. */
export class RunResults {
  constructor(private readonly parts: RunResultsParts) {}

  /** Only for jobs that are done and of which something is known. The jobs are of this person. */
  async of(personId: PersonId, jobs: readonly Job[]): Promise<ReadonlyMap<JobId, string>> {
    const results = new Map<JobId, string>();
    const doneOf = (wanted: Job['kind']): readonly JobId[] =>
      jobs.filter(({ kind, state }) => kind === wanted && state === 'done').map(({ id }) => id);
    const written = await this.parts.events.broughtBy(personId, 'letters_ready', doneOf('prepare'));
    for (const [id, { firstLetters = [], answers = [] }] of written) {
      const count = firstLetters.length + answers.length;
      results.set(
        id,
        `${count === 1 ? '1 new letter was' : `${String(count)} new letters were`} written.`,
      );
    }
    for (const id of doneOf('send_approved')) {
      const result = whatWent(await this.lettersOf(personId, id));
      if (result !== undefined) results.set(id, result);
    }
    return results;
  }

  /** None when nothing of it can be read. */
  private async lettersOf(personId: PersonId, jobId: JobId): Promise<readonly SendingLetter[]> {
    try {
      return (await this.parts.sendings.findByJob(personId, jobId))?.letters ?? [];
    } catch (error) {
      if (error instanceof UnreadableSendingError) return [];
      throw error;
    }
  }
}

const letters = (count: number): string => (count === 1 ? '1 letter' : `${String(count)} letters`);

/** Undefined when it was about no letter that was to go. */
function whatWent(all: readonly SendingLetter[]): string | undefined {
  const toSend = all.filter(({ part }) => part === 'send');
  if (toSend.length === 0) return undefined;
  const counts = { went: 0, notDelivered: 0, notGone: 0, noTurn: 0, notKnown: 0 };
  for (const letter of toSend) counts[outcomeOf(letter)] += 1;
  const { went, notDelivered, notGone, noTurn, notKnown } = counts;
  return [
    ...(went > 0 ? [`${letters(went)} went.`] : notKnown === 0 ? ['No letter went.'] : []),
    ...(notDelivered > 0 ? [`${letters(notDelivered)} could not be delivered.`] : []),
    ...(notGone > 0 ? [`${letters(notGone)} did not go.`] : []),
    // Nothing stopped it, so most of these only waited because of the limit of the day.
    ...(noTurn > 0 ? [`${letters(noTurn)} had no turn.`] : []),
    ...(notKnown > 0 ? [`Unlisted cannot tell whether ${letters(notKnown)} went.`] : []),
  ].join(' ');
}

function outcomeOf({
  said,
  state,
}: SendingLetter): 'went' | 'notDelivered' | 'notGone' | 'noTurn' | 'notKnown' {
  // Only a letter of which Unlisted did not know gets an answer of the person.
  if (said !== undefined) return 'notKnown';
  switch (state) {
    case 'went':
      return 'went';
    case 'not-delivered':
    case 'doubtful':
      return 'notDelivered';
    case 'open':
    case 'cannot-tell':
    case 'to-mark':
      return 'notKnown';
    case 'waits':
      return 'noTurn';
    case 'refused':
    case 'refused-when-asked':
    case 'set-aside':
      return 'notGone';
  }
}
