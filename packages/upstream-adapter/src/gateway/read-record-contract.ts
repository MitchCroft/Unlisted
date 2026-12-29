import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { requestIn, twoLetters, type CreateGatewayHarness } from './gateway-contract.js';

export function describeReadRecordContract(create: CreateGatewayHarness): void {
  describe('[state-contract] readRecord', () => {
    it('says that nothing was saved yet, which is not the same as no requests', async (test) => {
      const { gateway, person, newPerson } = await create(test.onTestFinished);
      expect(await gateway.readRecord(newPerson)).toEqual({
        fingerprint: undefined,
        requests: [],
        waiting: [],
        mailRead: [],
      });
      const { fingerprint, ...record } = await gateway.readRecord(person);
      expect(record).toEqual({ requests: [], waiting: [], mailRead: [] });
      expect(fingerprint).toEqual(expect.any(String));
    });

    it('gives another fingerprint after a change, and the same one without', async (test) => {
      const harness = await create(test.onTestFinished);
      const fingerprint = async () =>
        (await harness.gateway.readRecord(harness.person)).fingerprint;
      const before = await fingerprint();
      expect(await fingerprint()).toBe(before);
      const [letter] = await twoLetters(harness);
      const written = await fingerprint();
      expect(written).not.toBe(before);
      await harness.letterWent(letter.ref);
      expect(await fingerprint()).not.toBe(written);
    });

    it('gives a letter that waits, then as one that went', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [letter, other] = await twoLetters(harness);
      expect(letter).toEqual({
        ref: expect.stringMatching(/^req-/) as string,
        kind: 'first-letter',
        brokerName: 'Alpha Synthetic',
        to: 'privacy@alpha.example.org',
        subject: expect.stringContaining(letter.ref) as string,
        text: expect.stringContaining('To the privacy contact at Alpha Synthetic,') as string,
        byHandOnly: false,
      });
      const request = async () =>
        (await gateway.readRecord(person)).requests.find(({ ref }) => ref === letter.ref);
      expect(await request()).toMatchObject({ state: 'draft', via: 'email' });
      expect(await request()).not.toHaveProperty('sentLetter');
      expect(await request()).not.toHaveProperty('sentAt');

      await harness.letterWent(letter.ref);

      expect((await gateway.readRecord(person)).waiting).toEqual([other]);
      expect(await request()).toMatchObject({
        brokerName: 'Alpha Synthetic',
        state: 'sent',
        sentAt: expect.any(Date) as Date,
        dueAt: expect.any(Date) as Date,
        sentLetter: { subject: letter.subject, text: letter.text },
      });
    });

    it('still gives the letter that went after the broker asks for its form', async (test) => {
      const harness = await create(test.onTestFinished);
      const [letter] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      await harness.brokerAsksFor('their form', letter.ref);
      const { requests } = await harness.gateway.readRecord(harness.person);
      const request = requests.find(({ ref }) => ref === letter.ref);
      expect(request).toMatchObject({
        state: 'form',
        via: 'form',
        sentLetter: { subject: letter.subject, text: letter.text },
        formText: expect.stringContaining(letter.ref) as string,
      });
      expect(request?.formText).not.toBe(letter.text);
    });

    it('gives the letter that went, and the same one as waiting, when the broker names another address', async (test) => {
      const harness = await create(test.onTestFinished);
      const [letter] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      await harness.brokerAsksFor('another address', letter.ref);
      const { waiting } = await harness.gateway.readRecord(harness.person);
      expect(waiting).toContainEqual({ ...letter, to: 'dpo@alpha.example.org' });
      expect(await requestIn(harness, letter.ref)).toMatchObject({
        state: 'draft',
        sentAt: expect.any(Date) as Date,
        sentLetter: { subject: letter.subject, text: letter.text },
      });
    });

    it('no longer has an answer that waited when the broker names another address', async (test) => {
      const harness = await create(test.onTestFinished);
      const [letter, other] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      await harness.brokerAsksFor('an ID', letter.ref);
      await harness.brokerAsksFor('another address', letter.ref);
      const { waiting } = await harness.gateway.readRecord(harness.person);
      expect(waiting).toEqual([{ ...letter, to: 'dpo@alpha.example.org' }, other]);
    });

    it('gives the letter that went without a subject while a new letter waits in its place', async (test) => {
      const harness = await create(test.onTestFinished);
      const [letter] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      await harness.brokerAsksFor('their form', letter.ref);
      await harness.brokerAsksFor('another address', letter.ref);
      expect(await requestIn(harness, letter.ref)).toMatchObject({ state: 'draft', via: 'email' });
      expect((await requestIn(harness, letter.ref)).sentLetter).toEqual({ text: letter.text });
    });

    it('does not give a new letter as the one that went', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [letter] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      await harness.brokerAsksFor('their form', letter.ref);
      await harness.letterWent(letter.ref); // the form went, and upstream drops the letter
      expect((await requestIn(harness, letter.ref)).sentLetter).toBe('unknown');

      await gateway.setProfile(
        person,
        {
          name: 'Zoë Newname',
          email: 'zoe@example.net',
          place: 'australia',
        },
        NEVER_STOPS,
      );
      await harness.brokerAsksFor('another address', letter.ref);

      const written = (await gateway.readRecord(person)).waiting.find((l) => l.ref === letter.ref);
      expect(written?.text).toContain('Zoë Newname');
      expect(await requestIn(harness, letter.ref)).toMatchObject({
        state: 'draft',
        sentLetter: 'unknown',
      });

      await harness.letterWent(letter.ref);
      expect((await requestIn(harness, letter.ref)).sentLetter).toEqual({
        subject: written?.subject,
        text: written?.text,
      });
    });

    it('gives an answer that waits before the first letters, under a name of its own', async (test) => {
      const harness = await create(test.onTestFinished);
      const [letter, other] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      await harness.brokerAsksFor('an ID', letter.ref);
      const { waiting } = await harness.gateway.readRecord(harness.person);
      expect(waiting).toEqual([
        {
          ref: letter.ref,
          followUp: 'answer-wants_id',
          kind: 'answer',
          brokerName: letter.brokerName,
          to: letter.to,
          subject: `Re: ${letter.subject}`,
          text: expect.stringContaining('You have asked for an identity document.') as string,
          byHandOnly: false,
        },
        other,
      ]);
    });

    it('says what became of the answer and the reminder, and how long upstream waits', async (test) => {
      const harness = await create(test.onTestFinished);
      const [letter] = await twoLetters(harness);
      const nothing = { ownPhoneCompany: false, answer: 'not_sent', reminder: 'none' };
      expect(await requestIn(harness, letter.ref)).toMatchObject(nothing);
      expect(await requestIn(harness, letter.ref)).not.toHaveProperty('reminderAfterDays');

      await harness.letterWent(letter.ref);
      const waits = { ...nothing, reminder: 'not_written', reminderAfterDays: 30 };
      expect(await requestIn(harness, letter.ref)).toMatchObject(waits);
      await harness.brokerAsksFor('an ID', letter.ref);
      expect(await requestIn(harness, letter.ref)).toMatchObject({ ...waits, answer: 'queued' });
      // The answer is out of date now, so it never went.
      await harness.brokerAsksFor('their form', letter.ref);
      expect(await requestIn(harness, letter.ref)).toMatchObject({ ...waits, answer: 'set_aside' });
    });
  });
}
