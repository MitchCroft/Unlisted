import { describeError } from '../errors/describe-error.js';
import type { JobHandlers, JobHold } from '../jobs/job-handler.js';
import type { Job, JobKind } from '../jobs/job.js';
import type { Logger } from '../ports/logger.js';
import type { TextHash } from '../ports/text-hash.js';
import type { UpstreamGateway, UpstreamRequest } from '../ports/upstream.js';
import type { WaitingFormRepository } from '../ports/waiting-form-repository.js';
import { formFingerprint } from './fingerprints.js';

export interface ListWaitingFormsParts {
  readonly gateway: Pick<UpstreamGateway, 'listForms' | 'readRecord'>;
  readonly forms: Pick<WaitingFormRepository, 'save'>;
  readonly hash: TextHash;
  readonly logger: Logger;
}

/** After these, another form can wait. */
const CHANGES_FORMS: readonly JobKind[] = ['prepare', 'read_replies', 'act'];

/** Whether the form of this request waits for the person. */
export const isFormWaiting = ({
  formText,
  state,
}: Pick<UpstreamRequest, 'formText' | 'state'>): boolean =>
  formText !== undefined && (state === 'draft' || state === 'form');

/** Whether the person said that they have a problem with the form, so that it waits no more. */
export const isFormOnHold = ({
  formText,
  state,
}: Pick<UpstreamRequest, 'formText' | 'state'>): boolean =>
  formText !== undefined && state === 'form_blocked';

/**
 * Only the removal tool knows the page of a form and what to enter there, and no page of the app may start it.
 * So each job that can change what waits asks for the forms at its end, and the app keeps them for the pages.
 *
 * Nothing here changes how a job ends. A form that could not be listed shows no page until the next such job.
 */
export class ListWaitingForms {
  constructor(private readonly parts: ListWaitingFormsParts) {}

  around(handlers: JobHandlers): JobHandlers {
    return Object.fromEntries(
      Object.entries(handlers).map(([kind, handler]) => [
        kind,
        CHANGES_FORMS.some((each) => each === kind)
          ? {
              run: async (job: Job, hold: JobHold) => {
                const result = await handler.run(job, hold);
                await this.list(job, hold);
                return result;
              },
            }
          : handler,
      ]),
    );
  }

  private async list({ id: jobId, personId }: Job, hold: JobHold): Promise<void> {
    const { forms, gateway, hash, logger } = this.parts;
    try {
      const isNoneLeft = async (): Promise<boolean> =>
        !(await gateway.readRecord(personId)).requests.some(isFormWaiting);
      if (await isNoneLeft()) {
        await forms.save(personId, []);
        return;
      }
      if (!(await hold.confirm())) return;
      const listed = await gateway.listForms(personId, hold.stop);
      // After the listing, because that can bring a new list of companies, and with it another text.
      const { requests } = await gateway.readRecord(personId);
      const texts = new Map(
        requests.filter(isFormWaiting).map(({ formText = '', ref }) => [ref, formText]),
      );
      await forms.save(
        personId,
        listed.flatMap((form) => {
          const formText = texts.get(form.ref);
          if (formText === undefined) return [];
          return [{ form, fingerprint: formFingerprint({ ref: form.ref, formText }, hash) }];
        }),
      );
    } catch (error) {
      logger.warn(
        'The forms that wait could not be listed. The next job of the person tries again',
        {
          jobId,
          personId,
          ...describeError(error),
        },
      );
    }
  }
}
