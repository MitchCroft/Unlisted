import { RequestReadModel, asPersonId } from '@unlisted/core';
import { RecordingLogger, nothingInDoubt, noJobsKnown } from '@unlisted/testing';
import { openSqlite } from '../sqlite.js';
import { APP, START } from '../test-support.js';
import { createRequestRepository } from './index.js';
import { recordOf } from './test-support.js';

/**
 * Test helper: a process of the app that rebuilds the rows of one person again and again, each time with
 * another number in all of them. It says when it has done so once, and goes on until it is killed.
 */
const [path = '', person = ''] = process.argv.slice(2);
const REFS = Array.from({ length: 500 }, (_, index) => `req-${String(index).padStart(8, '0')}`);

async function rebuildWithoutEnd(): Promise<void> {
  let round = Math.floor(process.pid * 1_000);
  const model = new RequestReadModel({
    jobs: noJobsKnown,
    sendings: nothingInDoubt,
    gateway: {
      readRecord: () => {
        round += 1;
        const text = String(round);
        const { requests, waiting } = recordOf(REFS, text, 'draft');
        return Promise.resolve({ fingerprint: text, requests, waiting, mailRead: [] });
      },
    },
    repository: createRequestRepository(await openSqlite({ path, ...APP })),
    // A rebuild asks for the time right before it reads the record.
    clock: { now: () => new Date(START.getTime() + round + 1) },
    logger: new RecordingLogger(),
  });
  for (;;) {
    const { ok } = await model.rebuild(asPersonId(person));
    if (!ok) throw new Error('A rebuild failed');
    process.send?.('rebuilt');
    // Lets the message go: SQLite never waits, so nothing else would have a turn.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

rebuildWithoutEnd().catch(() => {
  process.exitCode = 1;
});
