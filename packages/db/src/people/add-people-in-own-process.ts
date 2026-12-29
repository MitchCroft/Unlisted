import { APP } from '../test-support.js';
import { openSqlite } from '../sqlite.js';
import { named, owner, startApp } from './test-support.js';

/**
 * Test helper: a process of the app that adds one person after the other, and reports the name of each
 * when they are added. It goes on until it is killed.
 */
const [path = '', dataRoot = '', prefix = ''] = process.argv.slice(2);

async function addWithoutEnd(): Promise<void> {
  const { people } = await startApp(await openSqlite({ path, ...APP }), dataRoot);
  for (let count = 1; ; count += 1) {
    const name = `${prefix} ${String(count)}`;
    const result = await people.add(owner, named(name));
    if (!result.ok) throw new Error('A person was refused');
    process.send?.(name);
  }
}

addWithoutEnd().catch(() => {
  process.exitCode = 1;
});
