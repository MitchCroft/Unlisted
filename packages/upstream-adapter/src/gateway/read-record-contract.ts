import { describe, expect, it } from 'vitest';
import { twoLetters, type CreateGatewayHarness } from './gateway-contract.js';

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
  });
}
