import { asPersonId, type UpstreamRequest } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { FakeUpstreamGateway } from './fake-upstream-gateway.js';
import { NEVER_STOPS } from './never-stops.js';

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const email = 'privacy@alpha.example.org';
const form = 'https://alpha.example.org';

/** One broker that was written to, and then asked for an identity document. */
async function answered(broker: { readonly email?: string; readonly form?: string }) {
  const gateway = new FakeUpstreamGateway();
  gateway.brokers = [{ key: 'tel-alpha', name: 'Alpha Telephone', ...broker }];
  const profile = { name: 'Zoë Example', email: 'zoe@example.org', place: 'australia' };
  await gateway.setProfile(person, profile, NEVER_STOPS);
  await gateway.prepare(
    person,
    { brokers: 'all', workContacts: false, mayHaveGone: [] },
    NEVER_STOPS,
  );
  const read = async (): Promise<UpstreamRequest> => {
    const [request] = (await gateway.readRecord(person)).requests;
    if (request === undefined) throw new Error('Expected a request');
    return request;
  };
  const { ref, formText = '' } = await read();
  const [letter] = (await gateway.readRecord(person)).waiting;
  await gateway.markSent(person, letter ?? { ref, formText }, NEVER_STOPS);
  gateway.classify = () => 'wants_id';
  await gateway.addReply(person, { ref, text: 'Your ID, please.' }, NEVER_STOPS);
  const [answer] = (await gateway.readRecord(person)).waiting;
  return { gateway, read, answer };
}

// The shared suite of the gateways has the reminders, and compares all of this with the pinned release.
describe('[contract-tests] what the fake gateway says of an answer and a reminder', () => {
  it('says that an answer waits, and that it went', async () => {
    const { gateway, read, answer } = await answered({ email });
    expect(await read()).toMatchObject({
      ownPhoneCompany: true,
      answer: 'queued',
      reminder: 'not_written',
      reminderAfterDays: 30,
    });
    if (answer === undefined) throw new Error('Expected an answer');
    await gateway.markSent(person, answer, NEVER_STOPS);
    expect(await read()).toMatchObject({ state: 'answered', answer: 'sent' });
  });

  it('says that an answer was set aside', async () => {
    const { gateway, read, answer } = await answered({ email });
    if (answer === undefined) throw new Error('Expected an answer');
    await gateway.setAside(person, answer, NEVER_STOPS);
    expect(await read()).toMatchObject({ state: 'answered', answer: 'set_aside' });
  });

  it('has no answer that waits for a broker without an address, and says that none went', async () => {
    const { gateway, read } = await answered({ form });
    expect(await read()).toMatchObject({ state: 'answered', answer: 'not_sent' });
    expect((await gateway.readRecord(person)).waiting).toEqual([]);
  });
});

describe('[contract-tests] the email addresses that the fake gateway takes', () => {
  const take = (address: string): Promise<void> =>
    new FakeUpstreamGateway().setProfile(
      person,
      { name: 'Zoë Example', email: address, place: 'australia' },
      NEVER_STOPS,
    );

  it.each(['zoe@example.org', 'zoë.example+new@mail.example.org', 'z@e.o'])(
    'takes %j',
    async (address) => {
      await expect(take(address)).resolves.toBeUndefined();
    },
  );

  it.each([
    'zoe.example.org',
    '@example.org',
    'zoe@example',
    'zoe@.org',
    'zoe@example.',
    'zoe@example.org@example.net',
    'zoe @example.org',
    'zoe@example.org\n',
    'zoe,example@example.org',
    'zoe@example.org,',
  ])('refuses %j', async (address) => {
    await expect(take(address)).rejects.toMatchObject({ problem: 'refused' });
  });

  it('refuses a very long text without a noticeable wait', async () => {
    const from = process.cpuUsage();
    const long = `!@!.${'!.'.repeat(50_000)}@`;
    await expect(take(long)).rejects.toMatchObject({ problem: 'refused' });
    // Time on the processor, so that a busy machine makes no difference.
    const { user, system } = process.cpuUsage(from);
    expect((user + system) / 1_000).toBeLessThan(500);
  });
});
