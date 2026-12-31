import { once } from 'node:events';
import { createAuditRepository } from '../audit/index.js';
import { createJobRepository } from '../jobs/index.js';
import { openSqlite } from '../sqlite.js';
import { APP } from '../test-support.js';
import { createSendingRepository } from './index.js';
import {
  ann,
  approvalOf,
  approvedEntry,
  beginOf,
  jobOf,
  send,
} from './sending-repository-contract.js';

/**
 * Test helper: a process of the app in which somebody presses "Send" when it is told to. If that counts,
 * it runs the job up to the point where the first letter would go, says so and stays there until it is
 * killed.
 */
const [path = '', numberText = '', listVersion = ''] = process.argv.slice(2);

async function sendOnce(): Promise<void> {
  const number = Number(numberText);
  const database = await openSqlite({ path, ...APP });
  const [sendings, jobs] = [
    createSendingRepository(database, APP.clock),
    createJobRepository(database),
  ];
  // Each process has its own ids for the entries, as random ones are.
  const entry = { ...approvedEntry(), id: createEntryId(number) };
  process.send?.('ready');
  await once(process, 'message');
  const { result } = await sendings.approve(approvalOf(number, listVersion), jobOf(number), entry);
  if (result === 'approved') {
    await jobs.claimNext({ mark: 'mark', startedAt: APP.clock.now(), except: [] });
    if (!(await sendings.begin(ann, send(number), await beginOf(sendings, number))))
      throw new Error('No begin');
    // Nothing keeps a process without work alive.
    setInterval(() => undefined, 60_000);
  }
  const { entries } = await createAuditRepository(database, APP.clock).list(ann);
  process.send?.({ result, entries: entries.length });
}

const createEntryId = (number: number): ReturnType<typeof approvedEntry>['id'] =>
  `00000006-0000-4000-8000-${String(number).padStart(12, '0')}` as ReturnType<
    typeof approvedEntry
  >['id'];

sendOnce().catch(() => {
  process.exitCode = 1;
});
