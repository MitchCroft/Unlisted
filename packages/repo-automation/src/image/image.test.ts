import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * What can be told about the container image and the compose files by reading them, for every pull request.
 * Whether they work is for docker/smoke-test.sh, which runs only when something about them changes.
 */
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string): string => readFileSync(`${ROOT}${path}`, 'utf8');
/** The lines without comments, which begin with # in all of these files. */
const linesOf = (path: string): readonly string[] =>
  read(path)
    .split('\n')
    .filter((line) => !/^\s*(#|$)/.test(line));

const dockerfile = linesOf('Dockerfile');
const compose = linesOf('docker-compose.yml').join('\n');
/** Somebody who also runs the app from here can have a file of their own, which is not in the repository. */
const OWN_FILE = 'docker-compose.override.yml';
const composeFiles = readdirSync(ROOT).filter(
  (name) => /^docker-compose.*\.yml$/.test(name) && name !== OWN_FILE,
);
const DIGEST = /@sha256:[0-9a-f]{64}\b/;

describe('[supply-chain] the container image', () => {
  it('begins with one exact image, of the version of Node that the app is made for', () => {
    const stages = new Set(
      dockerfile.flatMap((line) => /^FROM .* AS (\S+)$/.exec(line)?.[1] ?? []),
    );
    const from = dockerfile.flatMap((line) => /^FROM (\S+)/.exec(line)?.[1] ?? []);
    const others = from.filter((name) => !stages.has(name));
    expect(others).toHaveLength(1);
    // The owner decides about another Debian, because its Python would be another one too.
    expect(others[0]).toMatch(/^node:\d+\.\d+\.\d+-trixie-slim@/);
    expect(others[0]).toMatch(DIGEST);
    expect(others[0]).toMatch(new RegExp(`^node:${read('.nvmrc').trim()}\\.`));
  });

  it('lets no package run a program of its own while it is installed', () => {
    const installs = dockerfile.filter((line) => /\bnpm (ci|i|install|add|rebuild)\b/.test(line));
    expect(installs).toHaveLength(2);
    for (const line of installs) expect(line).toMatch(/^RUN npm ci --ignore-scripts /);
  });

  it('takes in only what is named, so no file that happens to lie around', () => {
    const [first, ...rest] = linesOf('.dockerignore');
    expect(first).toBe('*');
    // Whole folders of the repository would bring back what the first line keeps out.
    for (const line of rest.filter((name) => name.startsWith('!'))) {
      expect(line).toMatch(/^![\w.-]+$|^!(apps\/(server|web)|packages\/(\*|db))\/[\w.-]+$/);
    }
  });

  it('starts Node directly, with files that are there, and hides no forgotten volume', () => {
    const text = dockerfile.join('\n');
    expect(text).toContain(
      '\nENTRYPOINT ["node", "--import", "tsx"]\nCMD ["apps/server/src/main.ts"]',
    );
    const files = [...text.matchAll(/"(apps\/[^"]+)"/g)].map(([, path = '']) => path);
    expect(files).toEqual(['apps/server/src/health-check.ts', 'apps/server/src/main.ts']);
    for (const path of files) expect(existsSync(`${ROOT}${path}`), path).toBe(true);
    expect(text).not.toMatch(/^VOLUME/m);
    expect(text).toMatch(/^USER 1000:1000$/m);
  });
});

describe('[supply-chain] the updates that Dependabot proposes', () => {
  /** Each entry of the file by the kind of packages that it is for. */
  const entries = new Map(
    linesOf('.github/dependabot.yml')
      .join('\n')
      .split(/^ {2}- package-ecosystem: /m)
      .slice(1)
      .map((entry) => [entry.split('\n', 1)[0], `${entry.trimEnd()}\n`]),
  );

  it('bring a newer Node for the image once a week, and never a new main version', () => {
    const entry = entries.get('docker');
    expect(entry).toContain('\n    directory: /\n    schedule:\n      interval: weekly\n');
    expect(entry).toMatch(
      /\n {4}ignore:\n {6}- dependency-name: node\n {8}update-types: \['version-update:semver-major'\]\n(?! {6})/,
    );
  });

  it('leave Postgres alone, whose version stands in two places that have to be equal', () => {
    expect([...entries.keys()].sort()).toEqual(['docker', 'github-actions', 'npm']);
    // The entry for the image reads only files with such a name, and those that are for Kubernetes.
    const readByIt = readdirSync(ROOT).filter((name) => /dockerfile|containerfile/i.test(name));
    expect(readByIt).toEqual(['Dockerfile']);
    for (const name of composeFiles) expect(linesOf(name).join('\n')).not.toMatch(/^apiVersion:/m);
  });
});

describe('[process-isolation] the compose file', () => {
  it.each([
    '    read_only: true',
    '    cap_drop:\n      - ALL',
    '    security_opt:\n      - no-new-privileges:true',
    '    tmpfs:\n      - /tmp',
    '    restart: unless-stopped',
    '    stop_grace_period: 15s',
    '      SECRET_KEY_FILE: /run/secrets/unlisted_key',
    '    ports:\n      - ${UNLISTED_ADDRESS:-127.0.0.1}:${UNLISTED_PORT:-3000}:3000',
    '    volumes:\n      - ${UNLISTED_DATA:-data}:/data',
  ])('has %j', (lines) => {
    expect(`${compose}\n`).toContain(`\n${lines}\n`);
  });

  it('asks the operator to decide before the protection is weaker', () => {
    for (const name of composeFiles) {
      const text = linesOf(name).join('\n');
      expect(text).not.toContain('JOB_ISOLATION');
      const lines = text.split('\n').filter((line) => line.includes('ALLOW_HTTP_SIGN_IN'));
      expect(lines).toEqual(
        name === 'docker-compose.yml'
          ? ['      ALLOW_HTTP_SIGN_IN: ${UNLISTED_ALLOW_HTTP_SIGN_IN:-false}']
          : [],
      );
    }
    expect(linesOf('.env.example').join('\n')).not.toMatch(/ALLOW_HTTP_SIGN_IN|JOB_ISOLATION/);
  });

  it('is never to be changed, and the file for that stays out of the repository', () => {
    expect(linesOf('.gitignore')).toContain(OWN_FILE);
    expect(read('docs/install.md')).toContain(OWN_FILE);
  });

  it('keeps Postgres in a network that leads nowhere, and in no other', () => {
    const text = `${linesOf('docker-compose.postgres.yml').join('\n')}\n`;
    expect(text).toContain('\nnetworks:\n  database:\n    internal: true\n');
    const postgres = /\n {2}postgres:\n((?: {4}.*\n)+)/.exec(text)?.[1];
    expect(postgres).toContain('    networks:\n      - database\n    security_opt:');
    expect(postgres).not.toContain('ports:');
  });

  it.each(composeFiles)('%s gives nothing away and takes no more rights', (name) => {
    const text = linesOf(name).join('\n');
    expect(text).not.toMatch(/docker\.sock|privileged|cap_add|network_mode|seccomp|0\.0\.0\.0/);
    // Secrets are files, so that the settings of the containers do not show them.
    expect(text).not.toMatch(/^ +(\w*(PASSWORD|SECRET_KEY|TOKEN)|DATABASE_URL):/m);
  });

  it('has the settings that .env.example explains, and no others', () => {
    const used = composeFiles.flatMap((name) =>
      [
        ...linesOf(name)
          .join('\n')
          .matchAll(/\$\{(\w+)/g),
      ].map(([, setting]) => setting),
    );
    const explained = [...read('.env.example').matchAll(/^(?:# )?(\w+)=/gm)].map(
      ([, setting]) => setting,
    );
    expect(new Set(explained)).toEqual(new Set([...used, 'COMPOSE_FILE']));
  });

  it('starts the newest Postgres that the tests run on', () => {
    const image = /image: (postgres:\S+)/;
    const tested = [...read('.github/workflows/ci.yml').matchAll(new RegExp(image, 'g'))].at(-1);
    const started = image.exec(read('docker-compose.postgres.yml'));
    expect(started?.[1]).toMatch(DIGEST);
    expect(started?.[1]).toBe(tested?.[1]);
  });
});

describe('[supply-chain] the workflow that tries the image', () => {
  const workflow = linesOf('.github/workflows/image.yml').join('\n');

  it('may only read the code, knows no secret and publishes nothing', () => {
    expect(workflow).toContain('\npermissions:\n  contents: read\njobs:\n');
    expect(workflow.match(/permissions:/g)).toHaveLength(1);
    for (const text of [workflow, linesOf('docker/smoke-test.sh').join('\n')]) {
      expect(text).not.toMatch(/\bsecrets\.|\$\{\{|github\.token|docker (login|push)|--push\b/);
    }
  });

  it('runs actions by their commit, and nothing besides the smoke test', () => {
    const steps = [...workflow.matchAll(/^ +(?:- )?(uses|run): (.*)$/gm)].map(([, , what]) => what);
    expect(steps).toEqual([
      expect.stringMatching(/^actions\/checkout@[0-9a-f]{40} # v\d+\.\d+\.\d+$/),
      'docker/smoke-test.sh',
    ]);
    expect(workflow).toContain('persist-credentials: false');
  });
});
