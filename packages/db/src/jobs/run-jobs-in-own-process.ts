import { openSqlite } from '../sqlite.js';
import { APP } from '../test-support.js';
import { runnerOn } from './test-support.js';

/**
 * Test helper: a process of the app that runs one job, which never ends. It reports which one, and goes
 * on until it is killed.
 */
const [path = '', beatEveryMs = ''] = process.argv.slice(2);

openSqlite({ path, ...APP }).then(
  (database) => {
    const endless = runnerOn(
      database,
      {
        run: ({ id }) => {
          process.send?.(id);
          return new Promise(() => undefined);
        },
      },
      { jobsAtOnce: 1, pollEveryMs: 20, beatEveryMs: Number(beatEveryMs) },
    );
    endless.start();
  },
  () => {
    process.exitCode = 1;
  },
);
