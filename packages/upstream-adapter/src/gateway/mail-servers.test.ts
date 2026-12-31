import { describe, expect, it, onTestFinished } from 'vitest';
import { HELD } from '@unlisted/testing';
import { MAILBOX } from './every-method.test-helper.js';
import { person, ScriptedUpstream } from './scripted-upstream.test-helper.js';

const NOT_USABLE =
  'Unlisted cannot use this server. Check the name. If it is in your own network, your admin has to allow it.';

describe('[outbound-urls] a mail server that may not be used', () => {
  it('starts nothing, neither to send nor to look for replies', async () => {
    const scripted = new ScriptedUpstream(onTestFinished);
    Object.assign(scripted.parts, {
      mailServers: {
        check: () => Promise.resolve({ usable: false, use: 'sending', message: NOT_USABLE }),
      },
    });
    const { waiting: approved } = await scripted.gateway.readRecord(person);
    const options = { approved, acceptFirstLetterWarning: true };
    const results = [
      await scripted.gateway.sendQueued(person, MAILBOX, options, HELD),
      await scripted.gateway.readReplies(person, MAILBOX, HELD),
    ];
    expect(scripted.jobs).toBe(0);
    expect(scripted.mailCheck.asked).toEqual([]);
    expect(results.map(({ stopped }) => stopped)).toEqual([
      'server-not-usable',
      'server-not-usable',
    ]);
  });
});
