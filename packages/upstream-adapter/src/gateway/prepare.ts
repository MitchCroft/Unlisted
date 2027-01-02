import {
  isReminderDue,
  NOTHING_KEPT_BACK,
  problemCodeOf,
  UpstreamError,
  type LettersWritten,
  type PrepareOptions,
  type PrepareResult,
  type RemindersToWrite,
  type RequestRef,
  type WrittenReminders,
  whyKeptBack,
} from '@unlisted/core';
import type { McpSession, ToolArguments } from '../mcp/index.js';
import { decode, isRecord, isString, own, parseJsonRecord } from '../state/json.js';
import { readStateFile } from '../state/state-file.js';
import { isSellerAmong, isUnsent, takeOutNotChosen } from './chosen-companies.js';
import { ask, askFirst, NoNewListError, requireRecord } from './decisions-upstream.js';
import { setRemindersAside } from './decisions.js';
import { refused, unexpected } from './decisions-refusal.js';
import type { OpenedFolder, PersonJob } from './job.js';

/** Upstream asks for a newer list each time, so somebody who has one does not wait long for it. */
const WITH_A_LIST = { minutes: 5, goesOn: true } as const;
/**
 * What upstream says when no registry gave it a list. It says something else when one of several did, and
 * for the places for which it asks none.
 */
const ITS_OWN_LIST = 'the list shipped with this tool';
/** The most that upstream writes in one call. */
const AT_ONCE = 500;
/**
 * For somebody who waits for the number. Upstream says nothing until a call is over, and saves only then. It
 * writes 50 letters in well under a second, and each more call costs about as much again.
 */
const AT_ONCE_WHEN_COUNTED = 50;
/** So many are given up at. There are about a thousand brokers. */
const MOST_AT_ALL = 20 * AT_ONCE;

/**
 * Letters that are written stay when a later part fails: they wait like any other, and the next time
 * goes on from there. Upstream never writes a second first letter to a broker.
 *
 * When the public registry does not answer, this goes on with the list that is there, as upstream does
 * when the registry refuses. Nothing is written by then.
 */
export async function prepare(
  job: PersonJob,
  options: PrepareOptions,
  onWritten?: LettersWritten,
): Promise<PrepareResult> {
  const first = await prepareOnce(job, options, onWritten, async (upstream) => {
    const howLong = (await hasBrokerList(job.folder)) ? WITH_A_LIST : undefined;
    try {
      // A new person has no list of brokers until this is called, so nobody would get a letter.
      const { from } = await askFirst(upstream, 'fdb_import_brokers', {}, howLong);
      // Also when it was told not to ask, so this is no warning.
      if (from === ITS_OWN_LIST) {
        job.logger.info(
          'The public registry gave no list of companies, so the one that came with the app is used',
        );
      }
      return undefined;
    } catch (error) {
      if (error instanceof NoNewListError && error.goesOn) return error;
      throw error;
    }
  });
  if (!(first instanceof NoNewListError)) return first;
  job.logger.warn(
    'Letters are written from the list of companies that is there, without a newer one',
    { reason: first.message, problemCode: problemCodeOf(first) },
  );
  return prepareOnce<never>(job, options, onWritten, async (upstream) => {
    // This asks the registry only if the list is from before an update, and takes that one in then.
    await askFirst(upstream, 'fdb_status');
    return undefined;
  });
}

/** Only the reminders. See `UpstreamGateway.writeReminders`. */
export async function writeReminders(
  job: PersonJob,
  { keptBack, now }: RemindersToWrite,
): Promise<WrittenReminders> {
  return job.run(async (upstream) => {
    await requireRecord(job);
    // A list from before an update of upstream is replaced with the first call, whichever that is.
    await askFirst(upstream, 'fdb_status');
    // Upstream writes one that was set aside again each time, with two more lines in its history. Every day, that
    // would be many.
    const isAnyDue = job
      .leftRecord()
      .requests.some(
        (request) =>
          isReminderDue(request, now) && whyKeptBack(keptBack, request.ref) === undefined,
      );
    const reminders = isAnyDue ? await listed(upstream, 'fdb_chase', 'reminders') : [];
    const setAside = await setRemindersAside(job, upstream, keptBack);
    return { reminders: reminders.filter((ref) => !setAside.has(ref)).length };
  });
}

/** Upstream gives a broker that the person added a key that begins with `me-`. */
async function hasBrokerList({ home }: OpenedFolder): Promise<boolean> {
  const bytes = await readStateFile(home);
  const brokers = bytes && own(parseJsonRecord(decode(bytes)), 'brokers');
  return isRecord(brokers) && Object.keys(brokers).some((key) => !key.startsWith('me-'));
}

/**
 * Runs upstream once. `begin` sees to the list of brokers. When it gives back why there is none, that is
 * the result, and nothing is written.
 */
async function prepareOnce<NoList extends NoNewListError>(
  job: PersonJob,
  options: PrepareOptions,
  onWritten: LettersWritten | undefined,
  begin: (upstream: McpSession) => Promise<NoList | undefined>,
): Promise<PrepareResult | NoList> {
  const { brokers, forms = Infinity, keptBack = NOTHING_KEPT_BACK, letters = Infinity } = options;
  if (![letters, forms].every(isCount)) throw refused('this is not a number of letters or forms');
  const type = brokers === 'all' ? '' : brokers;
  return job.run(async (upstream) => {
    const { requests } = await requireRecord(job);
    const known = new Set<string>(requests.map(({ ref }) => ref));
    const noList = await begin(upstream);
    if (noList !== undefined) return noList;
    const { takenOut, notTakenOut, writesToSellers } = await keepToChosen(job, upstream, options);
    const mostOf = (most: number): number => (writesToSellers ? 0 : most);

    /** Calls the tool until it wrote as many as asked, or finds no more brokers to write to. */
    const write = async (
      tool: string,
      key: string,
      most: number,
      onPart?: LettersWritten,
    ): Promise<number> => {
      let written = 0;
      const atOnce = onPart === undefined ? AT_ONCE : AT_ONCE_WHEN_COUNTED;
      const mostCalls = MOST_AT_ALL / atOnce;
      for (let call = 0; call < mostCalls; call += 1) {
        const limit = Math.min(most - written, atOnce);
        if (limit === 0) return written;
        const refs = await listed(upstream, tool, key, { limit: String(limit), type });
        // Upstream also lists the forms that it wrote before.
        const added = refs.filter((ref) => !known.has(ref));
        for (const ref of added) known.add(ref);
        written += added.length;
        if (added.length > 0) onPart?.(written);
        if (added.length < limit) return written;
      }
      throw new UpstreamError(
        'not-finished',
        `Upstream still wrote more after ${String(mostCalls)} calls to ${tool}, for more brokers than there are`,
      );
    };
    const writtenLetters = await write('fdb_write_letters', 'letters', mostOf(letters), onWritten);
    const writtenForms = await write('fdb_forms', 'forms', mostOf(forms));
    const reminders = options.withoutReminders
      ? []
      : await listed(upstream, 'fdb_chase', 'reminders');
    const setAside = await setRemindersAside(job, upstream, keptBack);
    return {
      letters: writtenLetters,
      forms: writtenForms,
      reminders: reminders.filter((ref) => !setAside.has(ref)).length,
      takenOut,
      notTakenOut,
    };
  });
}

interface KeptToChosen extends Pick<PrepareResult, 'takenOut' | 'notTakenOut'> {
  /** Upstream would write to sellers of work contact details now, although they are not chosen. */
  readonly writesToSellers: boolean;
}

/**
 * Tells upstream who is chosen, and takes out what waits for anybody else. Upstream keeps the switch in
 * the person's folder, also when the person moved, so it is told each time.
 *
 * Turned off, upstream throws away the unsent first letters to those sellers itself. So it stays on while
 * one of them may have gone. The others are then taken out like any other letter.
 */
async function keepToChosen(
  job: PersonJob,
  upstream: McpSession,
  { mayHaveGone, ...chosen }: PrepareOptions,
): Promise<KeptToChosen> {
  const before = job.leftRecord().requests.filter(isUnsent);
  const inDoubt = new Set<RequestRef>(mayHaveGone);
  const staysOn =
    !chosen.workContacts &&
    (await isSellerAmong(
      job.folder.home,
      before.filter(({ ref }) => inDoubt.has(ref)),
    ));
  if (!staysOn) {
    const answer = await ask(upstream, 'fdb_business', { on: chosen.workContacts ? 'yes' : 'no' });
    if (own(answer, 'written_to') !== chosen.workContacts) throw unexpected('fdb_business');
  }
  const notTakenOut = await takeOutNotChosen(job, upstream, chosen, inDoubt);
  const after = new Set(job.leftRecord().requests.map(({ ref }) => ref));
  return {
    takenOut: before.filter(({ ref }) => !after.has(ref)).length,
    notTakenOut,
    // With people-search sites only, upstream leaves them out whatever the switch says.
    writesToSellers: staysOn && chosen.brokers === 'all',
  };
}

const isCount = (most: number): boolean =>
  most === Infinity || (Number.isSafeInteger(most) && most >= 0);

/** The references of what a tool lists under this key. */
async function listed(
  upstream: McpSession,
  tool: string,
  key: string,
  args: ToolArguments = {},
): Promise<readonly string[]> {
  const items = own(await ask(upstream, tool, args), key);
  if (!Array.isArray(items)) throw unexpected(tool);
  return items.map((item: unknown) => {
    const ref = isRecord(item) ? own(item, 'ref') : undefined;
    if (!isString(ref)) throw unexpected(tool);
    return ref;
  });
}
