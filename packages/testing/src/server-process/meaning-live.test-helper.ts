import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  asJobId,
  type LettersToCheck,
  type MeaningAnswer,
  type MeaningWord,
  type RepliesAnswer,
  type ReplyAnswer,
  type RequestAnswer,
} from '@unlisted/core';
import { expect, vi, type TestContext } from 'vitest';
import { liveApp, type LiveParts } from './live-app.test-helper.js';

/**
 * For the live tests of what somebody says that an unclear answer means (#523). All data is synthetic, and
 * nothing here has a network.
 */
export const UNCLEAR = 'Hello. What is this about? We sell shoes.';
/** The answer that declines to give more details, as the removal tool calls it. */
export const DECLINE = 'answer-form_details';

export const approval = ({
  consent,
  detailsVersion,
  letters,
  listVersion,
  mailbox,
}: LettersToCheck): object => ({
  ...{ listVersion, basedOn: detailsVersion, consent, mailbox, setAside: [] },
  letters: letters.map(({ fingerprint, followUp, ref }) => ({ ref, followUp, fingerprint })),
});

async function make(parts: LiveParts, test: TestContext) {
  const its = await liveApp(parts, test);
  const { ask, got, home, idle, letters, personId, post, readRecord, repositories, sending } = its;
  const url = `/api/people/${personId}`;
  const get = async <T>(path: string): Promise<T> => {
    const response = await ask('GET', `${url}${path}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  };
  /** Sends everything that the page shows, and gives to whom it went. */
  const sendAll = async (): Promise<readonly (string | undefined)[]> => {
    const before = got().length;
    const pressed = await post('send', approval(await letters()));
    expect(pressed.statusCode, pressed.body).toBe(200);
    const ends = async () => {
      const now = await sending();
      expect(now.state === 'ended' ? now.stopped : now.state).toBeUndefined();
    };
    await vi.waitFor(ends, { timeout: 60_000, interval: 100 });
    await idle();
    return got()
      .slice(before)
      .map(({ to }) => to)
      .sort();
  };
  const refs = new Map(
    (await letters()).letters.map(({ company, ref }) => [company.split(' ', 1)[0] ?? '', ref]),
  );
  const refOf = (company: string) => {
    const ref = refs.get(company);
    if (ref === undefined) throw new Error(`No request to ${company}`);
    return ref;
  };
  expect(await sendAll()).toHaveLength(4);
  // Without the letters that a job would write now to companies of the real list.
  await repositories.people.noteSetUpFinished(personId);

  /** The record that an admin has said is right has the details that it had before. */
  const sameDetails = async () =>
    repositories.folderDetails.noteVersion(personId, (await letters()).detailsVersion);
  /** Somebody pastes an answer, and the job for it is over. */
  const answers = async (company: string, text: string) => {
    const pasted = await ask('POST', `${url}/requests/${refOf(company)}/reply`, { text });
    expect([200, 202], pasted.body).toContain(pasted.statusCode);
    expect((await idle())[0]).toMatchObject({ state: 'done' });
  };
  /** The newest answer of a company that the app cannot place, as the page has it. */
  const answerOf = async (company: string, text = UNCLEAR): Promise<ReplyAnswer> => {
    const { replies } = await get<RepliesAnswer>('/replies');
    const its = replies.filter(({ kind, ref }) => ref === refOf(company) && kind === 'unclear');
    const all = await Promise.all(its.map(({ id }) => get<ReplyAnswer>(`/replies/${id}`)));
    const found = all.find(({ content }) => content?.text.trim() === text);
    if (found === undefined) throw new Error(`No such answer of ${company}`);
    return found;
  };
  const press = async (company: string, meaning: MeaningWord, text?: string) => {
    const { canSayMeaning, id } = await answerOf(company, text);
    return ask('POST', `${url}/replies/${id}/meaning`, { meaning, seen: canSayMeaning?.mark });
  };
  const stateFile = join(home, 'state.json');
  const inFile = () =>
    JSON.parse(readFileSync(stateFile, 'utf8')) as {
      readonly requests: Record<string, { due_at?: number }>;
      readonly learned?: readonly unknown[];
      readonly skip?: readonly unknown[];
    };
  return {
    ...its,
    ...{ answerOf, answers, inFile, press, sendAll },
    request: (company: string) => get<RequestAnswer>(`/requests/${refOf(company)}`),
    /** Until the removal tool has done what comes of it. */
    say: async (company: string, meaning: MeaningWord, text?: string): Promise<MeaningAnswer> => {
      const pressed = await press(company, meaning, text);
      expect(pressed.statusCode, pressed.body).toBe(200);
      const answer = pressed.json<MeaningAnswer>();
      const runs = await idle();
      if (answer.run !== undefined) {
        expect(runs.find(({ id }) => id === answer.run?.id)).toMatchObject({ state: 'done' });
      }
      return answer;
    },
    /** What waits by the page, and what waits in the tool itself. */
    waits: async () => {
      const named = (ref: string) => [...refs].find(([, its]) => its === ref)?.[0] ?? ref;
      const names = (all: readonly { readonly ref: string; readonly followUp?: string }[]) =>
        all.map(({ followUp, ref }) => `${named(ref)} ${followUp ?? 'first'}`).sort();
      return {
        shown: names((await letters()).letters),
        inTool: names((await readRecord()).waiting),
      };
    },
    /** The time of every request is over, and the daily job has looked what is due. */
    later: async () => {
      const late = inFile();
      for (const request of Object.values(late.requests)) request.due_at = 1;
      writeFileSync(stateFile, JSON.stringify(late));
      await its.useWhatIsThere();
      const [before] = await repositories.jobRepository.listNewest(personId, 1);
      if (before?.requestedBy === undefined) throw new Error('No job');
      await repositories.jobRepository.add({
        ...{ id: asJobId(randomUUID()), personId, kind: 'prepare', createdAt: new Date() },
        ...{ requestedBy: before.requestedBy, arguments: { atMostLetters: 0, atMostForms: 0 } },
      });
      expect((await idle())[0]).toMatchObject({ kind: 'prepare', state: 'done' });
      await sameDetails();
    },
    sameDetails,
  };
}
type MeaningWorld = Awaited<ReturnType<typeof make>>;

/** The letters to four companies have gone. */
export const meaningWorld = (...given: Parameters<typeof make>): Promise<MeaningWorld> =>
  make(...given);
