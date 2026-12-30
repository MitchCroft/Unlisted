import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { anyCommand } from '../sandbox/any-command.test-helper.js';
import type { SandboxCommand } from '../sandbox/index.js';
import type { McpSession } from './client.js';

/**
 * A made-up package with upstream's name, to see what upstream could do in the place where it runs. Its
 * MCP server carries out a line of Python for each call: the one that the test gave for the tool, or the
 * one in the call.
 */
const server = (tools: Readonly<Record<string, string>>): string => `
import errno, json, os, pathlib, signal, socket, sys

tools = json.loads(${JSON.stringify(JSON.stringify(tools))})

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
        call = message['params']
        line = tools.get(call['name']) or call['arguments']['line']
        answer = json.dumps(carry_out(line))
        result = {'content': [{'type': 'text', 'text': answer}], 'isError': False}
    print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}), flush=True)
`;

/**
 * Writes the package into a folder. `first` is Python that runs as soon as it is loaded, and `tools` has
 * a line for each tool of upstream that the app is going to call.
 */
export function writeStandIn(
  folder: string,
  { first = '', tools = {} }: { first?: string; tools?: Readonly<Record<string, string>> } = {},
): void {
  mkdirSync(join(folder, 'fuck_data_brokers'), { recursive: true });
  writeFileSync(join(folder, 'fuck_data_brokers', '__init__.py'), first);
  writeFileSync(join(folder, 'fuck_data_brokers', '__main__.py'), server(tools));
}

/** Starts the package on its own, as nothing of the app does, to see what the sandbox changes. */
export function withoutSandbox(python: string, folder: string): SandboxCommand {
  const start = `import runpy, sys; sys.path.append(${JSON.stringify(folder)}); runpy.run_module('fuck_data_brokers', run_name='__main__', alter_sys=True)`;
  return anyCommand(python, ['-I', '-S', '-B', '-c', start]);
}

/** What became of one line of Python in the job: its value, or the code of the system's refusal. */
export type Attempt = { readonly done: unknown } | { readonly refused: string };

export async function attempt(session: McpSession, line: string): Promise<Attempt> {
  const result = await session.callTool('carry_out', { line });
  if (!result.ok) throw new Error('The stand-in refused a line');
  return result.value as Attempt;
}
