import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVERY_BROKER, HELD } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { EVERY_JOB, MAILBOX } from './every-method.test-helper.js';
import { failureOf, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';

const scripted = (tools?: ConstructorParameters<typeof ScriptedUpstream>[1]): ScriptedUpstream =>
  new ScriptedUpstream(onTestFinished, tools);

describe("[isolation-rule-5] upstream's own mail settings in the person's folder", () => {
  it.each(EVERY_JOB)('keep %s from starting upstream', async (_method, call) => {
    const upstream = scripted();
    writeFileSync(join(upstream.home, 'mail.json'), '{"marker":true}');
    const error = await failureOf(call(upstream.gateway, person));
    expect(error).toMatchObject({ name: 'UpstreamError', problem: 'other-mail-settings' });
    expect(String(error)).not.toMatch(/marker|unlisted-scripted/);
    expect(upstream.jobs).toBe(0);
    expect(upstream.calls).toEqual([]);

    // The record can still be read, and once the file is gone, jobs run again.
    expect((await upstream.gateway.readRecord(person)).waiting).toHaveLength(4);
    rmSync(join(upstream.home, 'mail.json'));
    await failureOf(call(upstream.gateway, person));
    expect(upstream.jobs).toBe(1);
  });

  it.each(['a folder', 'a link to nowhere'])('count also as %s', async (what) => {
    const { gateway, home, calls } = scripted();
    if (what === 'a folder') mkdirSync(join(home, 'mail.json'));
    else symlinkSync('/nowhere', join(home, 'mail.json'));
    await expect(gateway.listForms(person, HELD.stop)).rejects.toMatchObject({
      problem: 'other-mail-settings',
    });
    expect(calls).toEqual([]);
  });

  it.each(['readReplies', 'sendQueued'] as const)(
    'are looked for before each call of %s, and not only before the first',
    async (method) => {
      const upstream = scripted({
        fdb_status: (_args, { home }) => {
          writeFileSync(join(home, 'mail.json'), '{}');
          return { ok: true, value: { by_state: {} } };
        },
      });
      const { waiting: approved } = await upstream.gateway.readRecord(person);
      const work =
        method === 'readReplies'
          ? upstream.gateway.readReplies(person, MAILBOX, HELD)
          : upstream.gateway.sendQueued(
              person,
              MAILBOX,
              { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
              HELD,
            );
      // No mail server was asked for anything by then.
      await expect(work).rejects.toMatchObject({ problem: 'other-mail-settings' });
      expect(upstream.calls.map(([tool]) => tool)).toEqual(['fdb_status']);
    },
  );

  it('are looked for before each call about one letter too', async () => {
    const upstream = scripted({
      fdb_status: (_args, { home }) => {
        writeFileSync(join(home, 'mail.json'), '{}');
        return { ok: true, value: {} };
      },
    });
    const [letter] = (await upstream.gateway.readRecord(person)).waiting;
    if (letter === undefined) throw new Error('Expected a letter');
    await expect(upstream.gateway.setAside(person, letter, HELD.stop)).rejects.toMatchObject({
      problem: 'other-mail-settings',
    });
    expect(upstream.calls.map(([tool]) => tool)).toEqual(['fdb_status']);
  });
});
