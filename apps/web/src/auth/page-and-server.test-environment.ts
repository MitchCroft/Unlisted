import { builtinEnvironments, type Environment } from 'vitest/runtime';

/**
 * For the test that has a page and the real server in one process: the page of all other tests, and files
 * loaded as Node does it. Otherwise the server would be treated as a part of the page, and not find its own
 * files. `vite.config.ts` gives it the name that a test can ask for.
 */
const environment: Environment = {
  ...builtinEnvironments.jsdom,
  name: 'page-and-server',
  viteEnvironment: 'ssr',
};
export default environment;
