import type { PersonId, RecordSeen, UpstreamRecord, UpstreamRuns } from '@unlisted/core';

/** Notes what a gateway tells of the calls of upstream, and lets each of them start. */
export class RecordingRuns implements UpstreamRuns {
  readonly events: (
    | { readonly starts: PersonId; readonly on: string | undefined }
    | ({ readonly ended: PersonId } & RecordSeen)
  )[] = [];

  starts(personId: PersonId, fingerprint: string | undefined): void {
    this.events.push({ starts: personId, on: fingerprint });
  }

  ended(personId: PersonId, left: RecordSeen): void {
    this.events.push({ ended: personId, ...left });
  }
}

/** Does `work` in place of a call of upstream, and tells of it as the real gateway does. */
export async function asUpstream<T>(
  runs: UpstreamRuns,
  personId: PersonId,
  readRecord: () => Promise<UpstreamRecord>,
  work: () => Promise<T> | T,
): Promise<T> {
  runs.starts(personId, (await readRecord()).fingerprint);
  try {
    return await work();
  } finally {
    const left = await readRecord().then(
      ({ fingerprint }): RecordSeen => ({ fingerprint }),
      (error: unknown): RecordSeen => ({ error }),
    );
    runs.ended(personId, left);
  }
}
