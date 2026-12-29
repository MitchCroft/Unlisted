import { describe, expect, it } from 'vitest';
import { sandboxedCommand, type SandboxedJob } from './command.js';

const JOB: SandboxedJob = {
  python: '/usr/bin/python3',
  run: { kind: 'module', name: 'example', arguments: ['mcp'] },
  readable: ['/opt/example'],
  ports: [443, 53],
  acceptWeaker: false,
};

describe('[isolation-rule-5] the command that starts a job in the sandbox', () => {
  it('starts Python with nothing but the standard library, the launcher and the job', () => {
    const { program, args } = sandboxedCommand(JOB);
    expect(program).toBe('/usr/bin/python3');
    expect(args.slice(0, 3)).toEqual(['-I', '-S', '-B']);
    expect(args[3]).toMatch(/^\/.*\/sandbox\/launcher\.py$/);
    expect(JSON.parse(args[4] ?? '')).toEqual({
      run: { kind: 'module', name: 'example', arguments: ['mcp'] },
      readable: ['/opt/example'],
      ports: [443, 53],
      acceptWeaker: false,
      strict: false,
      startedBy: process.pid,
    });
    expect(args).toHaveLength(5);
  });

  it('passes on what the operator accepted, and the strict form for tests', () => {
    const { args } = sandboxedCommand({ ...JOB, acceptWeaker: true, strict: true });
    expect(JSON.parse(args[4] ?? '')).toMatchObject({ acceptWeaker: true, strict: true });
  });

  it.each(['python3', './python3', ''])(
    'refuses "%s" as Python, because it would be looked for in the folder of the job',
    (python) => {
      expect(() => sandboxedCommand({ ...JOB, python })).toThrow('must be an absolute path');
    },
  );
});
