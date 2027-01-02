import type { UpstreamCommands } from './not-covered/upstream-commands.js';

/** For a gateway of which a test uses nothing that starts a command of upstream. */
export const NO_COMMANDS: UpstreamCommands = {
  output: () => Promise.reject(new Error('This test starts no command of upstream')),
};
