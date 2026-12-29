import { openSqlite } from './sqlite.js';

/** Test helper: opens a database in its own process when told to, reports the result, and ends. */
const [path = '', migrationsFolder = ''] = process.argv.slice(2);

process.once('message', () => {
  openSqlite({
    path,
    migrationsFolder,
    clock: { now: () => new Date() },
    appVersion: '0.0.0-test',
  })
    .then(async (database) => {
      await database.close();
      return 'opened';
    })
    .catch((error: unknown) => String(error))
    .then((result) => {
      process.send?.(result, () => {
        process.disconnect();
      });
    })
    .catch(() => {
      process.exitCode = 1;
    });
});
process.send?.('ready');
