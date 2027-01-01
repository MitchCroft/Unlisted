import {
  UnreadableSendingError,
  withoutKeptBack,
  type KeptBackReminders,
  type Job,
  type JobId,
  type NamedLetter,
  type PersonId,
  type RequestRepository,
  type RunNeeds,
  type SendingRepository,
} from '@unlisted/core';

export interface RunsNeedParts {
  readonly requests: Pick<RequestRepository, 'list'>;
  readonly sendings: Pick<SendingRepository, 'findLast'>;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
}

/** Why some jobs did not do all that was asked, and what the person has to do first. */
export class RunsNeed {
  constructor(private readonly parts: RunsNeedParts) {}

  /** Only for those that need something. The jobs are of this person. */
  async of(personId: PersonId, jobs: readonly Job[]): Promise<ReadonlyMap<JobId, RunNeeds>> {
    const needs = new Map<JobId, RunNeeds>();
    const stayed = jobs.filter(
      ({ failure, kind }) => kind === 'act' && failure === 'letters-changed',
    );
    if (stayed.length > 0) {
      const waiting = await this.waiting(personId);
      for (const { arguments: about, id } of stayed) {
        const letters = (about.letters ?? []).flatMap((name) => waiting.get(name) ?? []);
        // Those that do not wait any more need nobody: somebody has done it already.
        if (letters.length > 0) needs.set(id, { reason: 'letters-stayed', letters });
      }
    }
    for (const { failure, id, kind } of jobs) {
      if (kind !== 'act') continue;
      // The page that added the text has been told the requests at once. This is for the rare case in which
      // only the job found them, and it keeps nothing of the text.
      if (failure === 'which-request') needs.set(id, { reason: failure, refs: [] });
      if (failure === 'still-waits') needs.set(id, { reason: failure });
    }
    const send = jobs.find(({ kind }) => kind === 'send_approved');
    if (send?.state === 'failed' && (await this.isWithoutOk(personId, send.id))) {
      needs.set(send.id, { reason: 'your-ok' });
    }
    return needs;
  }

  /**
   * What waits now, by the names that `JobArguments.letters` has. A reminder that is kept back needs nobody,
   * also when the removal tool did not set it aside.
   */
  private async waiting(personId: PersonId): Promise<ReadonlyMap<string, NamedLetter>> {
    const { keptBackReminders } = this.parts;
    const { requests, waiting } = await this.parts.requests.list(personId);
    const visible = withoutKeptBack(waiting, await keptBackReminders.of(personId));
    const companies = new Map(requests.map(({ brokerName, ref }) => [ref, brokerName]));
    return new Map(
      visible.flatMap(({ followUp, kind, ref }) => {
        const company = companies.get(ref);
        if (company === undefined) return [];
        const name = followUp === undefined ? ref : `${ref}:${followUp}`;
        return [[name, { ref, ...(followUp === undefined ? {} : { followUp }), company, kind }]];
      }),
    );
  }

  /** Whether that was the last send, and it stopped because nobody agrees any more, or somebody did again. */
  private async isWithoutOk(personId: PersonId, jobId: JobId): Promise<boolean> {
    try {
      const last = await this.parts.sendings.findLast(personId);
      const why = last?.jobId === jobId ? last.ended?.stopped : undefined;
      return why === 'no-consent' || why === 'consent-changed';
    } catch (error) {
      if (error instanceof UnreadableSendingError) return false;
      throw error;
    }
  }
}
