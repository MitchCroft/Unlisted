import { builtinEnvironments, type Environment } from 'vitest/runtime';

const { jsdom } = builtinEnvironments;

/** The page brings its own of these, and what the server uses takes only those of Node. */
const OF_NODE = [
  'URL',
  'URLSearchParams',
  'AbortController',
  'AbortSignal',
  'ArrayBuffer',
] as const;

/**
 * For the tests that have a page and the real server in one process: the page of all other tests, and files
 * loaded as Node does it. Otherwise the server would be treated as a part of the page, and not find its own
 * files. `vite.config.ts` gives it the name that a test can ask for.
 */
const environment: Environment = {
  ...jsdom,
  name: 'page-and-server',
  viteEnvironment: 'ssr',
  setup: async (global: typeof globalThis, options) => {
    const ofNode = Object.fromEntries(OF_NODE.map((name) => [name, global[name]]));
    const made = await jsdom.setup(global, options);
    Object.assign(global, ofNode);
    return made;
  },
};
export default environment;
