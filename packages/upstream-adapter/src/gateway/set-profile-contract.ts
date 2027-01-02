import type { PersonProfile, RequestRef, UpstreamRecord } from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { requestIn, twoLetters, type CreateGatewayHarness } from './gateway-contract.js';

const PROFILE: PersonProfile = {
  name: 'Zoë Newname',
  email: 'requests@example.org',
  otherEmails: ['zoe@example.net', 'zoe.newname@example.com'],
  replyOnly: true,
  city: 'Hobart',
  region: 'Tasmania',
  country: 'Australia',
  place: 'australia',
};
const NOT_IN_YOUR_RECORDS = 'an address I use only for privacy requests';

/** What is known of the details in the texts of a request, and the rest of it. */
function detailsIn({ requests }: UpstreamRecord, wanted: RequestRef) {
  const found = requests.find(({ ref }) => ref === wanted);
  if (found === undefined) throw new Error('No such request');
  const { details, ...rest } = found;
  return { rest, now: details?.now, texts: details?.texts };
}
const followUpOf = ({ waiting }: UpstreamRecord): string | undefined =>
  waiting.find(({ followUp }) => followUp !== undefined)?.followUp;

export function describeSetProfileContract(create: CreateGatewayHarness): void {
  describe('[upstream-contract] setProfile', () => {
    it('is used for the next letters, with the other addresses and what the first one is for', async (test) => {
      const harness = await create(test.onTestFinished);
      await harness.gateway.setProfile(harness.person, PROFILE, NEVER_STOPS);
      for (const { subject, text } of await twoLetters(harness)) {
        expect(subject).toContain('Zoë Newname');
        expect(text).toContain('Full legal name: Zoë Newname\n');
        expect(text).toContain('Email address: zoe@example.net\n');
        expect(text).toContain('Other email address: zoe.newname@example.com\n');
        expect(text).toContain('Hobart, Tasmania, Australia\n');
        expect(text).toContain(`I am writing from requests@example.org, ${NOT_IN_YOUR_RECORDS}`);
      }
    });

    it('gives brokers the first address to search by when it is an ordinary one', async (test) => {
      const harness = await create(test.onTestFinished);
      await harness.gateway.setProfile(
        harness.person,
        {
          name: 'Zoë Newname',
          email: 'zoe@example.net',
          place: 'australia',
        },
        NEVER_STOPS,
      );
      for (const { text } of await twoLetters(harness)) {
        expect(text).toContain('Email address: zoe@example.net\n');
        expect(text).not.toContain('Other email address');
        expect(text).not.toContain('Location');
        expect(text).not.toContain(NOT_IN_YOUR_RECORDS);
      }
    });

    it('makes the record of a new person', async (test) => {
      const { gateway, newPerson } = await create(test.onTestFinished);
      await gateway.setProfile(newPerson, PROFILE, NEVER_STOPS);
      const record = await gateway.readRecord(newPerson);
      expect(record.fingerprint).toEqual(expect.any(String));
      expect(record.requests).toEqual([]);
    });

    it('rewrites a letter that has not gone, and leaves alone one that went and a follow-up that waits', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [went, waits] = await twoLetters(harness);
      await harness.letterWent(went.ref);
      await harness.brokerAsksFor('an ID', went.ref);
      const before = await gateway.readRecord(person);

      await gateway.setProfile(person, PROFILE, NEVER_STOPS);

      const after = await gateway.readRecord(person);
      const old = detailsIn(before, went.ref);
      const now = detailsIn(after, went.ref);
      expect(now.rest).toEqual(old.rest);
      expect(now.texts).toEqual(old.texts);
      expect(now.texts?.map(({ what, followUp }) => followUp ?? what)).toEqual([
        'letter',
        followUpOf(before),
      ]);
      expect(now.now?.name).not.toBe(old.now?.name);
      expect(detailsIn(after, waits.ref).texts).not.toEqual(detailsIn(before, waits.ref).texts);
      const [followUp, rewritten, ...more] = after.waiting;
      expect(more).toEqual([]);
      expect(followUp).toMatchObject({ ref: went.ref, kind: 'answer' });
      expect(followUp).toEqual(before.waiting[0]);
      expect(rewritten).toMatchObject({ ref: waits.ref, to: waits.to, kind: 'first-letter' });
      expect(waits.text).not.toContain('Zoë Newname');
      expect(rewritten?.text).toContain('Full legal name: Zoë Newname\n');
      expect(rewritten?.text).toContain('Email address: zoe@example.net\n');
    });

    it('leaves alone a form text and a letter that goes again, when a letter went before', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [viaForm, again] = await twoLetters(harness);
      for (const { ref } of [viaForm, again]) await harness.letterWent(ref);
      await harness.brokerAsksFor('their form', viaForm.ref);
      await harness.brokerAsksFor('another address', again.ref);
      const before = await gateway.readRecord(person);
      expect(before.waiting).toEqual([{ ...again, to: 'dpo@bravo.example.org' }]);

      await gateway.setProfile(person, PROFILE, NEVER_STOPS);

      const after = await gateway.readRecord(person);
      for (const { ref } of [viaForm, again]) {
        const old = detailsIn(before, ref);
        const now = detailsIn(after, ref);
        expect(now.rest).toEqual(old.rest);
        expect(now.texts).toEqual(old.texts);
        expect(now.now?.name).not.toBe(old.now?.name);
      }
      expect(detailsIn(after, viaForm.ref).texts?.map(({ what }) => what)).toEqual([
        'letter',
        'form',
      ]);
      expect(after.waiting).toEqual(before.waiting);
      expect((await requestIn(harness, viaForm.ref)).formText).not.toContain('Newname');
    });

    it.for(['before it began', 'while it runs'])(
      'changes nothing when it is told to stop %s',
      async (when, test) => {
        const { gateway, person, whileNextJobRuns } = await create(test.onTestFinished);
        const before = await gateway.readRecord(person);
        const controller = new AbortController();
        if (when === 'while it runs') {
          whileNextJobRuns(() => {
            controller.abort();
          });
        } else {
          controller.abort();
        }
        await expect(gateway.setProfile(person, PROFILE, controller.signal)).rejects.toMatchObject({
          name: 'UpstreamError',
          problem: 'not-finished',
        });
        expect(controller.signal.aborted).toBe(true);
        expect(await gateway.readRecord(person)).toEqual(before);
        // The folder is free again.
        await gateway.setProfile(person, PROFILE, new AbortController().signal);
      },
    );

    it.for<readonly [string, Partial<PersonProfile>]>([
      ['a name without letters', { name: '123' }],
      ['an address that is none', { email: 'marker.example.org' }],
      ['another address that is none', { otherEmails: ['zoe@example.net', 'marker'] }],
      ['two addresses in one', { otherEmails: ['zoe@example.net,marker@example.net'] }],
      ['an empty other address', { otherEmails: ['zoe@example.net', ' '] }],
      ['the first address among the others', { otherEmails: ['Requests@example.org'] }],
      ['nothing to search by', { otherEmails: [] }],
      ['a hidden character', { city: 'marker\u0007' }],
    ])('refuses %s, says nothing of it, and changes nothing', async ([, change], test) => {
      const { gateway, person } = await create(test.onTestFinished);
      const before = await gateway.readRecord(person);
      const error: unknown = await gateway
        .setProfile(person, { ...PROFILE, ...change }, NEVER_STOPS)
        .then(
          () => undefined,
          (reason: unknown) => reason,
        );
      expect(error).toMatchObject({ name: 'UpstreamError', problem: 'refused' });
      expect(String(error)).not.toMatch(/marker|requests@|Zoë/i);
      expect(error).not.toHaveProperty('cause');
      expect(await gateway.readRecord(person)).toEqual(before);
    });
  });
}
