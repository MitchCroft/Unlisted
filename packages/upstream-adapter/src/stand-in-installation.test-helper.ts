import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { wheelEntries } from './install/synthetic-wheel.test-helper.js';
import { rawFixture } from './state/fixtures.test-helper.js';
import { SUPPORTED_UPSTREAM_VERSIONS } from './supported-versions.js';

/**
 * A made-up package with upstream's name and a version that the app takes, for tests of the whole server.
 * It answers the calls with which the app hands over details and writes letters. It notes in the person's
 * folder what it was started with and which calls it got, and writes no letter and connects to nothing.
 */
const MAIN = `
import json, os, pathlib, sys, time

home = pathlib.Path(os.environ['FDB_HOME'])

def note(what):
    with open(home / 'stand-in.jsonl', 'a') as notes:
        print(json.dumps(what), file=notes)

note({'process': os.getpid(), 'environment': dict(os.environ)})
ANSWERS = {
    'fdb_import_brokers': {},
    'fdb_write_letters': {'letters': [{'ref': 'FDB-MADEUP-1'}, {'ref': 'FDB-MADEUP-2'}]},
    'fdb_forms': {'forms': []},
    'fdb_chase': {'reminders': []},
}

def answer(tool, given):
    note({'tool': tool})
    if tool == 'fdb_setup':
        (home / 'state.json').write_text((pathlib.Path(__file__).parent / 'record.json').read_text())
        return {}
    if tool == 'fdb_business':
        return {'written_to': given['on'] == 'yes'}
    while tool == 'fdb_write_letters' and (home / 'stand-in-hangs').exists():
        time.sleep(0.05)
    return ANSWERS.get(tool)

for text in sys.stdin:
    message = json.loads(text)
    if 'id' not in message:
        continue
    result = {}
    if message['method'] == 'tools/call':
        call = message['params']
        value = answer(call['name'], call['arguments'])
        result = {'content': [{'type': 'text', 'text': json.dumps(value)}], 'isError': value is None}
    print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}), flush=True)
`;

/** Installs it into a folder that is not there yet. */
export function installStandIn(folder: string, version = SUPPORTED_UPSTREAM_VERSIONS[0]): string {
  if (version === undefined) throw new Error('expected a version that the app takes');
  const files = {
    'fuck_data_brokers/__main__.py': MAIN,
    // Without letters, so that none is in the way of a choice of companies.
    'fuck_data_brokers/record.json': JSON.stringify({ ...rawFixture('v1228'), requests: {} }),
  };
  for (const { path, content } of wheelEntries(version, files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  return folder;
}

/** What it left in the folder of a person. */
export class StandInNotes {
  constructor(private readonly home: string) {}

  private read(): readonly Readonly<Record<string, unknown>>[] {
    const file = join(this.home, 'stand-in.jsonl');
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, 'utf8').split('\n');
    return lines
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Readonly<Record<string, unknown>>);
  }

  /** The id and the whole environment of each process that was started for the person. */
  get processes(): readonly {
    readonly process: number;
    readonly environment: Readonly<Record<string, string>>;
  }[] {
    return this.read().flatMap(({ process, environment }) =>
      typeof process === 'number'
        ? [{ process, environment: environment as Readonly<Record<string, string>> }]
        : [],
    );
  }

  /** The names of the calls, in order. */
  get calls(): readonly string[] {
    return this.read().flatMap(({ tool }) => (typeof tool === 'string' ? [tool] : []));
  }

  /** From now on it does not answer when it has to write letters. */
  hang(): void {
    writeFileSync(join(this.home, 'stand-in-hangs'), '');
  }

  /** It answers again. */
  goOn(): void {
    rmSync(join(this.home, 'stand-in-hangs'));
  }

  /** The record of the person, as upstream keeps it. */
  get record(): string {
    return readFileSync(join(this.home, 'state.json'), 'utf8');
  }

  /** As when somebody puts an older copy back, or changes it by hand. */
  changeRecord(): void {
    writeFileSync(join(this.home, 'state.json'), `${this.record}\n`);
  }
}
