import type { PersonId } from '@unlisted/core';
import { A_CONSENT, peopleWhoAgreed, takeBack } from '@unlisted/testing';
import type { GatewayHarness } from './gateway-contract.js';
import type { GatewayParts } from './job.js';

/**
 * People who agreed, and what ends the consent of the first one: whoever looks after the mail server took
 * that many letters finds that it was taken back just now.
 */
export function endingConsent(
  ids: readonly [PersonId, ...PersonId[]],
  delivered: () => number,
): { readonly people: GatewayParts['people'] } & Pick<GatewayHarness, 'consentEndsAfter'> {
  const people = peopleWhoAgreed(...ids);
  const [person] = ids;
  let end: { readonly at: number; readonly isGivenAgain: boolean } | undefined;
  return {
    people: {
      find: async (id) => {
        if (end !== undefined && delivered() >= end.at) {
          const { isGivenAgain } = end;
          end = undefined;
          await takeBack(people, person);
          const { profileVersion = 0 } = (await people.find(person)) ?? {};
          if (isGivenAgain) await people.addConsent(person, profileVersion, A_CONSENT);
        }
        return people.find(id);
      },
    },
    consentEndsAfter: (letters, again) => {
      end = { at: delivered() + letters, isGivenAgain: again !== undefined };
    },
  };
}
