import { afterEach, describe, expect, it } from 'vitest';
import type { SmtpTestServer, SmtpTestServerOptions } from './smtp-test-server.js';
import { SmtpTestClient } from './test-clients.js';

interface Letter {
  readonly from: string;
  readonly to: readonly string[];
  readonly raw: string;
}

/**
 * The mail-server behaviour behind the send rules in docs/research/upstream-findings.md, section 5.
 * Every SMTP server used to exercise the send path has to pass it.
 */
export function describeSmtpServerContract(
  name: string,
  start: (options: SmtpTestServerOptions) => Promise<SmtpTestServer>,
): void {
  describe(`[send-behaviour] ${name} meets the SMTP test server contract`, () => {
    let server: SmtpTestServer | undefined;

    afterEach(async () => {
      await server?.stop();
      server = undefined;
    });

    it('accepts letters and keeps them in order', async () => {
      server = await start({});

      const run = await runQueue(server, [letter('first'), letter('second')]);

      expect(run).toEqual({ sent: ['first', 'second'], refused: [], stoppedBy: undefined });
      expect(savedSubjects(server)).toEqual(['first', 'second']);
    });

    it('refuses one recipient with 550 and still takes the other letters', async () => {
      server = await start({ refuseRecipientsContaining: 'dead-address' });

      const run = await runQueue(server, [
        letter('first'),
        letter('refused', 'dead-address@broker.example.org'),
        letter('last'),
      ]);

      expect(run.refused).toEqual([expect.stringMatching(/^550 /)]);
      expect(run.stoppedBy).toBeUndefined();
      expect(savedSubjects(server)).toEqual(['first', 'last']);
    });

    it('answers a sending limit with a 4xx, which stops the run with the letter unsent', async () => {
      server = await start({ limitSubjectsContaining: 'over the limit' });

      const run = await runQueue(server, [
        letter('first'),
        letter('over the limit'),
        letter('never tried'),
      ]);

      expect(run.stoppedBy).toMatch(/^4\d\d /);
      expect(run.sent).toEqual(['first']);
      expect(savedSubjects(server)).toEqual(['first']);
    });
  });
}

function letter(subject: string, to = 'privacy@broker.example.org'): Letter {
  return {
    from: 'person@example.org',
    to: [to],
    raw: `From: person@example.org\nTo: ${to}\nSubject: ${subject}\n\nSynthetic letter.`,
  };
}

function subjectOf(raw: string): string {
  return /^Subject: (.*?)\r?$/m.exec(raw)?.[1] ?? '';
}

function savedSubjects(server: SmtpTestServer): string[] {
  return server.messages.map((message) => subjectOf(message.raw));
}

/** Sends a queue by the recorded rules: a 5xx skips that letter, a 4xx stops the run. */
async function runQueue(
  server: SmtpTestServer,
  queue: readonly Letter[],
): Promise<{ sent: string[]; refused: string[]; stoppedBy: string | undefined }> {
  const client = await SmtpTestClient.connectAndLogIn(server);
  const sent: string[] = [];
  const refused: string[] = [];
  let stoppedBy: string | undefined;
  for (const next of queue) {
    const reply = await client.send(next);
    if (reply.startsWith('4')) {
      stoppedBy = reply;
      break;
    }
    if (reply.startsWith('5')) refused.push(reply);
    else sent.push(subjectOf(next.raw));
  }
  client.close();
  return { sent, refused, stoppedBy };
}
