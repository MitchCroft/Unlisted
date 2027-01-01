import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { listJurisdictions } from '../jurisdictions/jurisdictions.js';
import { EVERY_JOB } from './every-method.test-helper.js';
import { failureOf, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';

const withPlace = (place: unknown): ScriptedUpstream => {
  const upstream = new ScriptedUpstream(onTestFinished);
  upstream.edit((state) => {
    Object.assign((state as unknown as { profile: object }).profile, { place });
  });
  return upstream;
};
const OTHERS = EVERY_JOB.filter(([method]) => method !== 'setProfile');

describe('[failure-contract] the place in the folder of a person, before upstream is started', () => {
  it.each(OTHERS)(
    'ends %s when it is not on the list, and asks no mail server',
    async (_, call) => {
      const upstream = withPlace('marker_place');
      const error = await failureOf(call(upstream.gateway, person));
      expect(error).toMatchObject({ problem: 'unknown-place', problemCode: 'JOB-09' });
      expect(String(error)).not.toContain('marker');
      expect(upstream.jobs).toBe(0);
      expect(upstream.mailCheck.asked).toEqual([]);
    },
  );

  it.each([['toString'], ['UK'], [''], [7], [null], [['uk']]])(
    'is not on the list when it is %j',
    async (place) => {
      const upstream = withPlace(place);
      expect(await failureOf(upstream.gateway.listForms(person, NEVER_STOPS))).toMatchObject({
        problem: 'unknown-place',
      });
      expect(upstream.jobs).toBe(0);
    },
  );

  it('is fine when it is any of the list', async () => {
    const upstream = new ScriptedUpstream(onTestFinished);
    for (const { key } of listJurisdictions()) {
      await upstream.gateway.setProfile(
        person,
        { name: 'Zoë', email: 'zoe@example.org', place: key },
        NEVER_STOPS,
      );
    }
    expect(upstream.jobs).toBe(listJurisdictions().length);
  });
});
