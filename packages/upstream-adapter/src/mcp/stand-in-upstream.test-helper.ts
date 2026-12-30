import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SandboxCommand } from '../sandbox/index.js';
import type { McpSession } from './client.js';

/**
 * A made-up package with upstream's name, to see what upstream could do in the place where it runs. Its
 * MCP server has one tool, which carries out any line of Python.
 */
const SERVER = `
import errno, json, os, pathlib, signal, socket, sys

def carry_out(line):
    try:
        return {'done': eval(line)}
    except OSError as error:
        return {'refused': errno.errorcode.get(error.errno)}

for text in sys.stdin:
    message = json.loads(text)
    if 'id' not in message:
        continue
    result = {}
    if message['method'] == 'tools/call':
        answer = json.dumps(carry_out(message['params']['arguments']['line']))
        result = {'content': [{'type': 'text', 'text': answer}], 'isError': False}
    print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}), flush=True)
`;

/** Writes the package into a folder. `first` is Python that runs as soon as it is loaded. */
export function writeStandIn(folder: string, first = ''): void {
  mkdirSync(join(folder, 'fuck_data_brokers'), { recursive: true });
  writeFileSync(join(folder, 'fuck_data_brokers', '__init__.py'), first);
  writeFileSync(join(folder, 'fuck_data_brokers', '__main__.py'), SERVER);
}

/** Starts the package on its own, as nothing of the app does, to see what the sandbox changes. */
export function withoutSandbox(python: string, folder: string): SandboxCommand {
  const start = `import runpy, sys; sys.path.append(${JSON.stringify(folder)}); runpy.run_module('fuck_data_brokers', run_name='__main__', alter_sys=True)`;
  return { program: python, args: ['-I', '-S', '-B', '-c', start] };
}

/** What became of one line of Python in the job: its value, or the code of the system's refusal. */
export type Attempt = { readonly done: unknown } | { readonly refused: string };

export async function attempt(session: McpSession, line: string): Promise<Attempt> {
  const result = await session.callTool('carry_out', { line });
  if (!result.ok) throw new Error('The stand-in refused a line');
  return result.value as Attempt;
}
