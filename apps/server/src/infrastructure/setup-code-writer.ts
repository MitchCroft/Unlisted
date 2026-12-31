import type { Clock, Secret } from '@unlisted/core';

/**
 * Shows the code for the first admin to whoever runs the app: one line, in the form of the log. It does not
 * go through the logger, for two reasons. The operator needs it whatever LOG_LEVEL says, and the logger
 * never gets a secret. This is the only place that writes one out.
 */
export function setupCodeWriter(
  clock: Clock,
  writeLine: (line: string) => void,
): (code: Secret) => void {
  return (code) => {
    writeLine(
      JSON.stringify({
        time: clock.now().toISOString(),
        level: 'info',
        message:
          'No admin has a password yet. Open the app and enter this code to make the first one. It ' +
          'works once. After the next start it is another one',
        setupCode: code.reveal(),
      }),
    );
  };
}
