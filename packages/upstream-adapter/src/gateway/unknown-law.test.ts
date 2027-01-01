import { asRequestRef } from '@unlisted/core';
import { EVERY_BROKER, HELD } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { JURISDICTION_EXPORT } from '../jurisdictions/jurisdictions.js';
import { EVERY_JOB, isMailMethod, MAILBOX } from './every-method.test-helper.js';
import { answers, failureOf, person, ScriptedUpstream } from './scripted-upstream.test-helper.js';
import { recordOf } from './send-scripted.test-helper.js';

// What the recorded folder has: a letter that went, and one that waits.
const SENT = asRequestRef('req-3c050abf');
const WAITING = asRequestRef('req-c6348835');
const UNKNOWN = 'marker_law';

const upstreamWith = (...changes: [ref: string, fields: object][]): ScriptedUpstream => {
  const upstream = new ScriptedUpstream(onTestFinished, {
    fdb_check_inbox: answers({ replies: [] }),
  });
  upstream.edit(({ requests }) => {
    for (const [ref, fields] of changes) Object.assign(requests[ref] ?? {}, fields);
  });
  return upstream;
};
const send = async (upstream: ScriptedUpstream): Promise<unknown> => {
  const { waiting: approved } = await recordOf(upstream);
  const options = { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
  return failureOf(upstream.gateway.sendQueued(person, MAILBOX, options, HELD));
};
const read = ({ gateway }: ScriptedUpstream): Promise<unknown> =>
  failureOf(gateway.readReplies(person, MAILBOX, HELD));

describe('[failure-contract] the laws in the folder of a person, before upstream is started', () => {
  it('stop a send when a first letter waits with one that is not on the list', async () => {
    const upstream = upstreamWith([WAITING, { law: UNKNOWN, sent_at: 1_798_506_900 }]);
    for (const error of [await send(upstream), await read(upstream)]) {
      expect(error).toMatchObject({ problem: 'unknown-law', problemCode: 'JOB-09' });
      expect(String(error)).not.toContain('marker');
    }
    expect(upstream.jobs).toBe(0);
    expect(upstream.mailCheck.asked).toEqual([]);
  });

  it('stop only what sends or reads mail', async () => {
    for (const [method, call] of EVERY_JOB.filter(([each]) => !isMailMethod(each))) {
      const upstream = upstreamWith([WAITING, { law: UNKNOWN }], [SENT, { law: UNKNOWN }]);
      expect(await failureOf(call(upstream.gateway, person)), method).not.toMatchObject({
        problem: 'unknown-law',
      });
      expect(upstream.jobs, method).toBe(1);
    }
  });

  it('stop no send for a letter that goes by hand, and none for a follow-up', async () => {
    const upstream = upstreamWith([SENT, { law: UNKNOWN }], [WAITING, { law: UNKNOWN }]);
    upstream.edit(({ brokers, mail, requests }) => {
      mail.push({ ref: SENT, label: 'reminder', subject: 'S', body: 'A reminder' });
      Object.assign(brokers[String(requests[WAITING]?.['broker'])] ?? {}, { unseen: true });
    });
    const { waiting } = await recordOf(upstream);
    expect(waiting.find(({ ref }) => ref === WAITING)).toMatchObject({ byHandOnly: true });
    expect(waiting).toContainEqual(expect.objectContaining({ ref: SENT, followUp: 'reminder' }));
    expect(await send(upstream)).toBeUndefined();
    expect(upstream.jobs).toBe(1);
  });

  it.each([
    // A later version can have states that this one does not know.
    ...['sent', 'acknowledged', 'answered', 'refused', 'form', 'form_followup', 'marker'].map(
      (state) => [true, { state }] as const,
    ),
    [true, { state: 'suppressed' }],
    ...['done', 'no_record', 'bounced'].map((state) => [false, { state }] as const),
    [false, { state: 'suppressed', via: 'form' }],
    [false, { state: 'suppressed', broker: 'tel-synthetic' }],
    [false, { state: 'form', via: 'form', sent_at: 0 }],
  ] satisfies (readonly [boolean, object])[])(
    'stop a look for replies: %j, for a request with %j',
    async (stops, fields) => {
      const upstream = upstreamWith([SENT, { ...fields, law: UNKNOWN }]);
      upstream.edit(({ brokers, requests }) => {
        brokers['tel-synthetic'] = { ...brokers[String(requests[WAITING]?.['broker'])] };
      });
      const error = await read(upstream);
      if (stops) expect(error).toMatchObject({ problem: 'unknown-law' });
      else expect(error).toBeUndefined();
      expect(upstream.jobs).toBe(stops ? 0 : 1);
    },
  );

  it('hold up nothing when they are on the list, or when there is none', async () => {
    const laws = [
      ...new Set(JURISDICTION_EXPORT.places.flatMap(({ law, lawInEffect }) => [law, lawInEffect])),
    ];
    expect(laws).toContain('policy');
    const upstream = upstreamWith();
    upstream.edit(({ requests }) => {
      for (const [index, law] of [...laws, undefined, 7].entries()) {
        for (const [kind, from] of [SENT, WAITING].entries()) {
          const ref = `req-${String(kind)}${String(index).padStart(7, '0')}`;
          requests[ref] = { ...requests[from], ref, law };
        }
      }
    });
    expect((await recordOf(upstream)).waiting.length).toBeGreaterThan(laws.length);
    expect([await send(upstream), await read(upstream)]).toEqual([undefined, undefined]);
    expect(upstream.jobs).toBe(2);
  });
});
