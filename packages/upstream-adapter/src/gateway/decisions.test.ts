import {
  asRequestRef,
  problemCodeOf,
  UpstreamError,
  type FormProblem,
  type LetterId,
  type ShownLetter,
  type UpstreamGateway,
} from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { UpstreamMcpError } from '../mcp/index.js';
import {
  answers,
  failureOf,
  person,
  says,
  ScriptedUpstream,
  type EditedState,
} from './scripted-upstream.test-helper.js';

const scripted = (tools?: ConstructorParameters<typeof ScriptedUpstream>[1]): ScriptedUpstream =>
  new ScriptedUpstream(onTestFinished, tools);

// What the recorded folder has.
const WAITING = asRequestRef('req-c6348835');
const SENT = asRequestRef('req-3c050abf');
const ANSWERED = asRequestRef('req-55598c7a');
const FORM = asRequestRef('req-4c443394');
const ANSWER: LetterId = { ref: ANSWERED, followUp: 'answer-wants_id' };

/** What a person sees: the letter or form that the record has now, or one that is gone by now. */
async function shownAs(gateway: UpstreamGateway, name: LetterId): Promise<ShownLetter> {
  const { waiting, requests } = await gateway.readRecord(person);
  const { ref, followUp } = name;
  const letter = waiting.find((each) => each.ref === ref && each.followUp === followUp);
  if (letter !== undefined) return letter;
  const formText = requests.find((each) => each.ref === ref)?.formText;
  if (formText !== undefined) return { ref, formText };
  const gone = { brokerName: 'A name', to: '', subject: '', text: '', byHandOnly: false };
  return { kind: 'other', ...gone, ...name };
}

type Decision = (gateway: UpstreamGateway) => Promise<unknown>;
const setAside =
  (letter: LetterId): Decision =>
  async (gateway) =>
    gateway.setAside(person, await shownAs(gateway, letter), NEVER_STOPS);
const markSent =
  (letter: LetterId): Decision =>
  async (gateway) =>
    gateway.markSent(person, await shownAs(gateway, letter), NEVER_STOPS);
const reportForm: Decision = (gateway) => gateway.reportForm(person, FORM, 'broken', NEVER_STOPS);
const addReply: Decision = (gateway) =>
  gateway.addReply(person, { ref: SENT, text: 'Dear Zoë' }, NEVER_STOPS);
const listForms: Decision = (gateway) => gateway.listForms(person, NEVER_STOPS);

const FORM_ANSWER = { ref: FORM, broker: 'A broker', form_page: 'https://form.example.org/' };

describe('[review-approve] a decision about one letter', () => {
  it.each<readonly [string, Decision, tool: string, args: object, answer: object]>([
    [
      'setAside of a first letter',
      setAside({ ref: WAITING }),
      'fdb_skip_brokers',
      { text: WAITING },
      { brokers: ['A name'], skipped_now: true },
    ],
    [
      'setAside of a follow-up',
      setAside(ANSWER),
      'fdb_skip_brokers',
      { text: `${ANSWERED}:answer-wants_id` },
      { set_aside: [`${ANSWERED} (answer-wants_id)`] },
    ],
    [
      'markSent of a first letter',
      markSent({ ref: WAITING }),
      'fdb_mark_sent',
      { refs: WAITING },
      { marked_sent: [WAITING] },
    ],
    [
      'markSent of a follow-up',
      markSent(ANSWER),
      'fdb_mark_sent',
      { refs: `${ANSWERED}:answer-wants_id` },
      { marked_sent: [`${ANSWERED} (answer-wants_id)`] },
    ],
  ])(
    '%s first has the list updated, and then names it in full',
    async (_what, decide, tool, args, answer) => {
      const upstream = scripted({ [tool]: answers(answer) });
      await decide(upstream.gateway);
      expect(upstream.calls).toEqual([
        ['fdb_status', {}],
        [tool, args],
      ]);
      expect(upstream.jobs).toBe(1);
      // An update can ask a server that does not answer.
      expect(upstream.timeouts.get('fdb_status')).toBeGreaterThan(4 * 60_000);
    },
  );

  // The person decided about what was there before.
  const brokerOf = ({ requests, brokers }: EditedState, ref: string): Record<string, unknown> =>
    brokers[String(requests[ref]?.['broker'])] ?? {};
  const NEW_LISTS: readonly (readonly [string, ref: string, (state: EditedState) => void])[] = [
    [
      'took the letter away',
      WAITING,
      ({ requests }) => {
        Reflect.deleteProperty(requests, WAITING);
      },
    ],
    [
      'gives another address',
      WAITING,
      (state) => {
        brokerOf(state, WAITING)['email'] = 'privacy@new.example.org';
      },
    ],
    [
      'changed the text',
      WAITING,
      ({ requests }) => {
        Object.assign(requests[WAITING] ?? {}, { body: 'Another text' });
      },
    ],
    [
      'gives only a form',
      WAITING,
      ({ requests }) => {
        Object.assign(requests[WAITING] ?? {}, { via: 'form' });
      },
    ],
    [
      'gives an address in place of the form',
      FORM,
      (state) => {
        Reflect.deleteProperty(state.requests[FORM] ?? {}, 'via');
        brokerOf(state, FORM)['email'] = 'privacy@new.example.org';
      },
    ],
    [
      'gives another text for the form',
      FORM,
      ({ requests }) => {
        Object.assign(requests[FORM] ?? {}, { body: 'Another text' });
      },
    ],
  ];
  it.each(
    NEW_LISTS.flatMap(([what, ref, change]) =>
      [setAside, markSent].map((decide) => [decide.name, what, decide, ref, change] as const),
    ),
  )('%s is refused when a new list %s', async (_name, _what, decide, ref, change) => {
    const upstream = scripted({ fdb_status: ScriptedUpstream.newList(change) });
    await expect(decide({ ref: asRequestRef(ref) })(upstream.gateway)).rejects.toMatchObject({
      problem: 'refused',
    });
    expect(upstream.calls).toEqual([['fdb_status', {}]]);
  });

  // The person's details changed in the meantime, or an earlier job took in a new list.
  it.each<readonly [string, ref: string, change: (now: ShownLetter) => ShownLetter]>([
    ['letter to another address', WAITING, (now) => ({ ...now, to: 'old@example.org' })],
    ['letter with another subject', WAITING, (now) => ({ ...now, subject: 'An old subject' })],
    ['letter with another text', WAITING, (now) => ({ ...now, text: 'An old text' })],
    ['form in place of the letter', WAITING, ({ ref }) => ({ ref, formText: 'An old text' })],
    ['form with another text', FORM, ({ ref }) => ({ ref, formText: 'An old text' })],
  ])('is refused when the person was shown a %s', async (_what, ref, change) => {
    const upstream = scripted();
    const now = await shownAs(upstream.gateway, { ref: asRequestRef(ref) });
    expect('formText' in now).toBe(ref === FORM);
    for (const decide of ['setAside', 'markSent'] as const) {
      await expect(
        upstream.gateway[decide](person, change(now), NEVER_STOPS),
      ).rejects.toMatchObject({
        problem: 'refused',
        message: expect.stringContaining('not what the person was shown') as string,
      });
    }
    expect(upstream.calls).toEqual([]);
  });

  it('is refused when a new list changed anything else about the request', async () => {
    const upstream = scripted({
      fdb_status: ScriptedUpstream.newList(({ mail }) => {
        mail.push({ ...mail[0], ref: ANSWERED, label: 'reminder' });
      }),
    });
    await expect(markSent(ANSWER)(upstream.gateway)).rejects.toMatchObject({
      problem: 'refused',
      message: expect.stringContaining('new broker list') as string,
    });
    expect(upstream.calls).toEqual([['fdb_status', {}]]);
  });

  // A decision that was carried out, and is asked for again after an update of upstream.
  it.each([
    ['letter', SENT],
    ['form', asRequestRef(FORM)],
  ])('is refused before upstream looks for a new list when the %s went', async (_what, ref) => {
    const upstream = scripted();
    upstream.edit(({ requests }) => {
      Object.assign(requests[FORM] ?? {}, { state: 'sent', sent_at: 1, due_at: 2 });
    });
    for (const decide of [setAside, markSent]) {
      await expect(decide({ ref })(upstream.gateway)).rejects.toMatchObject({
        problem: 'refused',
        message: expect.stringContaining('does not wait') as string,
      });
    }
    expect(upstream.calls).toEqual([]);
  });

  it.each<readonly [string, Record<string, unknown>, reason: RegExp]>([
    ['a letter that bounced', { state: 'form', via: 'form' }, /a form that it wrote/],
    ['a letter that went', { state: 'form', via: 'form', sent_at: 1 }, /a form that it wrote/],
    ['a letter that goes again', { state: 'draft', sent_at: 1 }, /a letter .* went before/],
  ])('says why it cannot set aside what waits after %s', async (_what, fields, reason) => {
    const upstream = scripted();
    upstream.edit(({ requests }) => {
      Object.assign(requests[WAITING] ?? {}, fields);
    });
    await expect(setAside({ ref: WAITING })(upstream.gateway)).rejects.toMatchObject({
      problem: 'refused',
      message: expect.stringMatching(reason) as string,
    });
    expect(upstream.calls).toEqual([['fdb_status', {}]]);
  });

  // Upstream leaves out a broker with all that waits for it.
  it.each<readonly [string, Record<string, unknown>]>([
    ['an answer', { state: 'answered', sent_at: 1 }],
    ['a form', { state: 'form', via: 'form', sent_at: 1 }],
    ['a letter that goes again', { state: 'draft', sent_at: 1 }],
  ])(
    'does not set a first letter aside while %s of another request waits for the same broker',
    async (what, fields) => {
      const upstream = scripted();
      upstream.edit(({ requests, mail }) => {
        const other = 'req-aaaaaaaa';
        requests[other] = { ...requests[WAITING], ref: other, ...fields };
        if (what === 'an answer') mail.push({ ...mail[0], ref: other });
      });
      await expect(setAside({ ref: WAITING })(upstream.gateway)).rejects.toMatchObject({
        problem: 'refused',
        message: expect.stringContaining('same broker') as string,
      });
      expect(upstream.calls).toEqual([['fdb_status', {}]]);
    },
  );

  // Upstream takes a comma for the start of the next letter.
  it.each(['reminder,all', 'Reminder', 'reminder '])(
    'starts nothing for a follow-up that upstream would read as another: "%s"',
    async (followUp) => {
      const upstream = scripted();
      upstream.edit(({ mail }) => {
        mail.push({ ...mail[0], label: followUp });
      });
      const { waiting } = await upstream.gateway.readRecord(person);
      expect(waiting.map((letter) => letter.followUp)).toContain(followUp);
      for (const decide of [setAside, markSent]) {
        await expect(decide({ ref: ANSWERED, followUp })(upstream.gateway)).rejects.toMatchObject({
          problem: 'refused',
        });
      }
      expect(upstream.jobs).toBe(0);
    },
  );

  it('does not mark a letter as sent while a follow-up of its request waits too', async () => {
    const upstream = scripted();
    upstream.edit(({ mail }) => {
      mail.push({ ...mail[0], ref: WAITING });
    });
    await expect(markSent({ ref: WAITING })(upstream.gateway)).rejects.toMatchObject({
      problem: 'refused',
    });
    expect(upstream.calls).toEqual([['fdb_status', {}]]);
  });
});

describe('[upstream-contract] what goes wrong in a decision', () => {
  it.each([
    ['Tell me who you are first: run "setup".', setAside({ ref: WAITING })],
    ['No request with reference MARKER. Nothing was changed.', markSent({ ref: WAITING })],
    ['No verified route for this request. MARKER', markSent({ ref: WAITING })],
    ['This broker is off the list. MARKER', reportForm],
    ['You skipped this broker. MARKER', reportForm],
    ['App platforms are currently excluded. MARKER', reportForm],
    ['Only a request on hold can be resumed. MARKER', reportForm],
    ['Choose a pending form or an open request. MARKER', reportForm],
    ['That request is not waiting on a form. MARKER', reportForm],
    ['You already reported this problem to the broker. MARKER', reportForm],
    ['This request already has mail waiting. MARKER', reportForm],
    ['That reply is empty. MARKER', addReply],
    ['The saved mail settings belong to MARKER.', addReply],
    ['Something that no release says today: MARKER', addReply],
  ])('is told in the app’s own words when upstream says "%s"', async (reason, decide) => {
    const tools = ['fdb_skip_brokers', 'fdb_mark_sent', 'fdb_form_problem', 'fdb_read_reply'];
    const refuse = Object.fromEntries(tools.map((tool) => [tool, says(reason)]));
    const error = await failureOf(decide(scripted(refuse).gateway));
    expect(error).toBeInstanceOf(UpstreamError);
    expect(error).toMatchObject({ problem: 'refused' });
    expect(String(error)).not.toMatch(/MARKER|formproblem|setup/);
    expect(error).not.toHaveProperty('cause');
  });

  // Upstream would save an empty record for them.
  it.each<readonly [string, Decision]>([
    ['setAside', setAside({ ref: WAITING })],
    ['markSent', markSent({ ref: WAITING })],
    ['listForms', listForms],
    ['reportForm', reportForm],
    ['addReply', addReply],
    [
      'prepare',
      (gateway) =>
        gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [] },
          NEVER_STOPS,
        ),
    ],
  ])(
    'is refused in %s for somebody without details, before upstream does anything',
    async (_method, decide) => {
      const upstream = scripted();
      upstream.removeRecord();
      await expect(decide(upstream.gateway)).rejects.toMatchObject({
        problem: 'refused',
        message: expect.stringContaining('no details') as string,
      });
      expect(upstream.calls).toEqual([]);
    },
  );

  it.each<readonly [string, Decision, tool: string]>([
    ['setAside', setAside({ ref: WAITING }), 'fdb_status'],
    ['addReply', addReply, 'fdb_status'],
    ['listForms', listForms, 'fdb_forms'],
  ])(
    'gives upstream 15 minutes in %s, and then tells the operator that the public registry may be out of reach',
    async (_method, decide, tool) => {
      const upstream = scripted({
        [tool]: () => {
          throw new UpstreamMcpError('timeout', `Upstream did not finish ${tool}`);
        },
      });
      const error = await failureOf(decide(upstream.gateway));
      expect(error).toMatchObject({
        name: 'UpstreamError',
        problem: 'not-finished',
        message: expect.stringMatching(/15 minutes.*public registry at cppa\.ca\.gov/) as string,
      });
      expect(problemCodeOf(error)).toBe('BROKERS-01');
      expect(String(error)).not.toContain('goes on');
      expect(upstream.calls).toHaveLength(1);
      // A minute for each address of the registry. The job itself is told to stop after 30.
      expect(upstream.timeouts.get(tool)).toBe(15 * 60_000);
    },
  );

  it('says nothing about the registry when something else went wrong', async () => {
    const upstream = scripted({
      fdb_status: () => {
        throw new UpstreamMcpError('stopped', 'Upstream stopped');
      },
    });
    const error = await failureOf(markSent({ ref: WAITING })(upstream.gateway));
    expect(error).toMatchObject({ problem: 'not-finished', message: 'Upstream stopped' });
  });

  it('names a different reason for each refusal that is known', async () => {
    const messages = await Promise.all(
      ['You skipped this broker.', 'You already reported this problem', 'Something else'].map(
        async (reason) =>
          String(await failureOf(reportForm(scripted({ fdb_form_problem: says(reason) }).gateway))),
      ),
    );
    expect(new Set(messages).size).toBe(3);
  });

  // The person then looks at the record, which says what happened.
  it.each<readonly [string, Decision, tool: string, wrong: unknown]>([
    ['setAside', setAside({ ref: WAITING }), 'fdb_skip_brokers', { set_aside: ['MARKER'] }],
    [
      'setAside',
      setAside({ ref: WAITING }),
      'fdb_skip_brokers',
      { brokers: [], skipped_now: true },
    ],
    ['setAside', setAside(ANSWER), 'fdb_skip_brokers', { set_aside: [] }],
    ['setAside', setAside(ANSWER), 'fdb_skip_brokers', { brokers: ['MARKER'], skipped_now: true }],
    ['markSent', markSent({ ref: WAITING }), 'fdb_mark_sent', { marked_sent: [] }],
    ['markSent', markSent({ ref: WAITING }), 'fdb_mark_sent', { marked_sent: [WAITING, 'MARKER'] }],
    ['markSent', markSent(ANSWER), 'fdb_mark_sent', { marked_sent: [ANSWERED] }],
    ['markSent', markSent(ANSWER), 'fdb_mark_sent', 'MARKER'],
    ['reportForm', reportForm, 'fdb_form_problem', { ref: 'MARKER' }],
    ['addReply', addReply, 'fdb_read_reply', { ref: SENT }],
    ['addReply', addReply, 'fdb_read_reply', { ref: 'MARKER', kind: 'done' }],
    ['addReply', addReply, 'fdb_read_reply', { ref: SENT, kind: 'done', answer: 'MARKER' }],
    ['addReply', addReply, 'fdb_read_reply', { ref: SENT, kind: 'done', answer: { to: '' } }],
    ['listForms', listForms, 'fdb_forms', { forms: 'MARKER' }],
    ['listForms', listForms, 'fdb_forms', { forms: ['MARKER'] }],
    ['listForms', listForms, 'fdb_forms', { forms: [{ ...FORM_ANSWER, enter: 'MARKER' }] }],
    [
      'listForms',
      listForms,
      'fdb_forms',
      { forms: [{ ...FORM_ANSWER, form_page: 'http://MARKER.example.org' }] },
    ],
  ])(
    'is not-finished when %s gets an answer that it does not expect, and names the tool',
    async (_method, decide, tool, wrong) => {
      const error = await failureOf(decide(scripted({ [tool]: answers(wrong) }).gateway));
      expect(error).toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
      expect(String(error)).toContain(tool);
      expect(String(error)).not.toContain('MARKER');
    },
  );
});

describe('[upstream-contract] listForms', () => {
  it('gives what upstream knows about each form, without what is empty', async () => {
    const upstream = scripted({
      fdb_forms: answers({
        forms: [
          {
            ...FORM_ANSWER,
            enter: { name: 'Zoë', city: '', request_text: 'Please' },
            instructions: { en: 'Choose "Delete"', zh: '…' },
            what_it_asks: 'It asks for a name.',
          },
          // Upstream leaves out what to enter until somebody looked at the page.
          { ...FORM_ANSWER, form_page: '' },
        ],
      }),
    });
    expect(await upstream.gateway.listForms(person, NEVER_STOPS)).toEqual([
      {
        ref: FORM,
        brokerName: 'A broker',
        page: 'https://form.example.org/',
        enter: { name: 'Zoë', request_text: 'Please' },
        asksFor: 'It asks for a name.',
        instructions: 'Choose "Delete"',
      },
      { ref: FORM, brokerName: 'A broker', page: '', enter: {} },
    ]);
  });
});

describe('[action-cards] reportForm', () => {
  it.each<readonly [FormProblem, tool: string, args: object]>([
    ['demands-id', 'fdb_form_demands_id', { ref: FORM }],
    ['broken', 'fdb_form_problem', { ref: FORM, reason: 'broken' }],
    ['asks-for-more', 'fdb_form_problem', { ref: FORM, reason: 'details' }],
    ['try-again', 'fdb_form_problem', { ref: FORM, reason: 'retry' }],
  ])('tells upstream about "%s"', async (problem, tool, args) => {
    const upstream = scripted({ [tool]: answers({ ref: FORM }) });
    await upstream.gateway.reportForm(person, FORM, problem, NEVER_STOPS);
    expect(upstream.calls).toEqual([
      ['fdb_status', {}],
      [tool, args],
    ]);
  });

  it('goes by the exact reference, which upstream would trim', async () => {
    const upstream = scripted();
    const padded = asRequestRef(` ${FORM}`);
    await expect(
      upstream.gateway.reportForm(person, padded, 'broken', NEVER_STOPS),
    ).rejects.toMatchObject({ problem: 'refused' });
    expect(upstream.calls).toEqual([]);
  });

  it('is refused when a new list changed the form in the same moment', async () => {
    const upstream = scripted({
      fdb_status: ScriptedUpstream.newList(({ requests }) => {
        Reflect.deleteProperty(requests[FORM] ?? {}, 'via');
      }),
    });
    await expect(reportForm(upstream.gateway)).rejects.toMatchObject({
      problem: 'refused',
      message: expect.stringContaining('new broker list') as string,
    });
    expect(upstream.calls).toEqual([['fdb_status', {}]]);
  });
});

describe('[reply-classes] addReply', () => {
  // The list has a new address for a broker, so upstream sends the same letter there.
  it.each([{}, { via: 'form' }])(
    'does not take a reply as proof of a letter that waits again since the list was updated (%o)',
    async (more) => {
      const upstream = scripted({
        fdb_status: ScriptedUpstream.newList(({ requests }) => {
          Object.assign(requests[SENT] ?? {}, { state: 'draft', ...more });
        }),
      });
      expect(await addReply(upstream.gateway)).toEqual({
        recorded: false,
        because: 'still-waits',
        ref: SENT,
      });
      expect(upstream.calls).toEqual([['fdb_status', {}]]);
    },
  );

  it('records one to a letter that would go again, but whose broker is off the list', async () => {
    const upstream = scripted({ fdb_read_reply: answers({ ref: SENT, kind: 'done' }) });
    upstream.edit(({ requests, brokers }) => {
      const request = requests[SENT] ?? {};
      Object.assign(request, { state: 'draft' });
      Object.assign(brokers[String(request['broker'])] ?? {}, { left_out: true });
    });
    expect(await addReply(upstream.gateway)).toEqual({
      recorded: true,
      reply: { ref: SENT, kind: 'done' },
    });
  });

  it('offers only requests of this person, in the order that upstream gives', async () => {
    const list = `${ANSWERED}  A name  sent 2026-12-01; req-00000000  Another; ${SENT}  A third.`;
    const upstream = scripted({
      fdb_read_reply: says(
        `I cannot tell which request this reply is about. Give the reference: it looks like ${WAITING}. The reply names a company you wrote to, so it may answer: ${list}`,
      ),
    });
    const text = 'Dear Zoë, this is about req-00000000';
    expect(await upstream.gateway.addReply(person, { text }, NEVER_STOPS)).toEqual({
      recorded: false,
      because: 'which-request',
      mayAnswer: [ANSWERED, SENT],
    });
    expect(upstream.calls.at(-1)).toEqual(['fdb_read_reply', { text }]);
  });

  it('gives an answer that waits nowhere, and not one that waits', async () => {
    const answer = { subject: 'Re: MARKER', body: 'I do not agree.' };
    const read = (to: string): Promise<unknown> =>
      addReply(
        scripted({
          fdb_read_reply: answers({ ref: SENT, kind: 'wants_id', answer: { to, ...answer } }),
        }).gateway,
      );
    const reply = { ref: SENT, kind: 'wants_id' };
    expect(await read('')).toEqual({
      recorded: true,
      reply: { ...reply, unsendableAnswer: { subject: answer.subject, text: answer.body } },
    });
    expect(await read('privacy@broker.example.org')).toEqual({ recorded: true, reply });
  });
});
