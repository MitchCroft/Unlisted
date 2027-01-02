import { anyCommand } from '../sandbox/any-command.test-helper.js';
import type { SandboxCommand } from '../sandbox/index.js';

/**
 * A stand-in for upstream's MCP server: a Node script that answers like it, one JSON line per
 * message, and has a "tool" for each way a server can misbehave. The shape of the answers was
 * copied from upstream 1.0.0.post202701012339; live-upstream.test.ts runs the real one.
 */
const SCRIPT = String.raw`
const write = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const answer = (id, result) => write({ jsonrpc: '2.0', id, result });
const say = (id, value, isError = false) =>
  answer(id, { content: [{ type: 'text', text: isError ? value : JSON.stringify(value) }], isError });
// Busy, as a Python tool is: the end of its input does not stop it.
const stayBusy = () => setInterval(() => {}, 1000);
const tools = {
  look: (id, args, line) => say(id, { args, env: process.env, pid: process.pid, cwd: process.cwd(), line }),
  refuse: (id, args) => say(id, 'Refused for ' + args.name, true),
  slow: (id) => setTimeout(() => say(id, 'late'), 300),
  hang: () => stayBusy(),
  stubborn: () => {
    stayBusy();
    process.on('SIGINT', () => {});
  },
  tidy: (id, args) => {
    stayBusy();
    process.on('SIGINT', () => {
      require('node:fs').writeFileSync(args.file, 'tidied');
      process.exit(130);
    });
    require('node:fs').writeFileSync(args.file + '.begun', '');
  },
  crash: () => {
    process.stderr.write('Traceback ' + process.env.FDB_SMTP_PASS);
    process.exitCode = 3;
    process.stdin.destroy();
  },
  linger: (id) => {
    process.stderr.write('Traceback ' + process.env.FDB_SMTP_PASS);
    stayBusy();
    say(id, process.pid);
  },
  // The ways to end badly once everything was answered.
  lingerstubborn: (id) => {
    process.on('SIGINT', () => {});
    tools.linger(id);
  },
  endlate: (id, args) => {
    stayBusy();
    process.stdin.once('end', () => setTimeout(() => process.exit(0), Number(args.after)));
    say(id, 'done');
  },
  endbadly: (id, args) => {
    process.stderr.write('Traceback ' + process.env.FDB_SMTP_PASS);
    process.stdin.once('end', () => {
      if (args.signal) process.kill(process.pid, args.signal);
      else process.exitCode = Number(args.code);
    });
    say(id, 'done');
  },
  talkon: (id, args) => {
    process.stdin.once('end', () => process.stdout.write(process.env.FDB_SMTP_PASS + (args.end ?? '')));
    if (args.busy) tools[args.busy === 'stubborn' ? 'lingerstubborn' : 'linger'](id);
    else say(id, 'done');
  },
  deaf: (id) => {
    stayBusy();
    // Node leaves the standard streams open when it destroys them.
    process.stdin.once('close', () => {
      require('node:fs').closeSync(0);
      say(id, 'closed');
    });
    process.stdin.destroy();
  },
  chatty: (id) => {
    // Waits while the pipe is full, as Python does.
    for (let left = 1_000_000; left > 0; ) {
      try {
        left -= require('node:fs').writeSync(2, 'x'.repeat(Math.min(left, 10_000)));
      } catch (error) {
        if (error.code !== 'EAGAIN') throw error;
      }
    }
    say(id, 'done');
  },
  parent: (id) => {
    const { pid } = require('node:child_process').spawn(
      process.execPath, ['-e', 'setTimeout(() => {}, 20_000)'], { stdio: 'inherit' });
    stayBusy();
    process.on('SIGINT', () => {});
    say(id, pid);
  },
  flood: (id, args) => say(id, 'x'.repeat(Number(args.length))),
  noise: () => process.stdout.write('not json ' + process.env.FDB_SMTP_PASS + '\n'),
  otherid: (id) => say(id + 1, 'x'),
  rpcerror: (id) => write({ jsonrpc: '2.0', id, error: { code: -32603, message: 'It failed: ' + process.env.FDB_SMTP_PASS } }),
  nottext: (id) => answer(id, { content: [], isError: false }),
  textnotjson: (id) => answer(id, { content: [{ type: 'text', text: 'plain' }], isError: false }),
  pieces: (id) => {
    const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '"Zoë"' }], isError: false } }) + '\n');
    const middle = bytes.indexOf(0xc3) + 1;
    process.stdout.write(bytes.subarray(0, middle));
    setTimeout(() => process.stdout.write(bytes.subarray(middle)), 50);
  },
};
let initialized = false;
let rest = '';
process.stdin.setEncoding('latin1').on('data', (chunk) => {
  const lines = (rest + chunk).split('\n');
  rest = lines.pop();
  for (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') {
      if (process.argv[1] === 'mute') return;
      answer(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'scripted', version: '1' } });
    } else if (method === 'notifications/initialized') initialized = true;
    else if (!initialized) process.exit(9);
    else if (method === 'tools/list')
      answer(id, { tools: Object.keys(tools).map((name) => ({ name, description: 'd', inputSchema: { type: 'object', properties: {}, required: name === 'refuse' ? ['name'] : [] } })) });
    else tools[params.name](id, params.arguments, line);
  }
});
`;

export const scriptedServer = (mode: 'normal' | 'mute' = 'normal'): SandboxCommand =>
  anyCommand(process.execPath, ['-e', SCRIPT, mode]);
