import { readlinkSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Secret } from '@unlisted/core';

/** Whoever runs a command. What is written here goes nowhere else. */
export interface Terminal {
  /** Whether somebody is there who reads a question and can answer it. */
  readonly canAsk: boolean;
  /** One paragraph. */
  write(text: string): void;
  /** What they typed. Undefined when they stop. */
  ask(question: string): Promise<string | undefined>;
  /** The only way to write out a link, which is a secret. */
  showLink(link: Secret): void;
}

interface Streams {
  readonly input: NodeJS.ReadableStream & { readonly isTTY?: boolean };
  readonly output: NodeJS.WritableStream & { readonly isTTY?: boolean };
}

export class ProcessTerminal implements Terminal {
  constructor(private readonly streams: Streams) {}

  get canAsk(): boolean {
    const { input, output } = this.streams;
    return input.isTTY === true && output.isTTY === true;
  }

  write(text: string): void {
    this.streams.output.write(`${text}\n\n`);
  }

  ask(question: string): Promise<string | undefined> {
    const lines = createInterface({ ...this.streams, historySize: 0 });
    return new Promise((resolve) => {
      // Also after Ctrl+C and Ctrl+D, and when the terminal goes away.
      const stopped = () => {
        // The cursor is still behind the question.
        this.streams.output.write('\n');
        resolve(undefined);
      };
      lines.once('close', stopped);
      lines.question(question, (answer) => {
        lines.off('close', stopped);
        lines.close();
        resolve(answer);
      });
    });
  }

  showLink(link: Secret): void {
    this.write(link.reveal());
  }
}

/**
 * Whether what this program writes goes into the log of its container. That is so for the first process, and for
 * everything that has its output from there, as with `docker compose run`. What `docker compose exec` starts has
 * one of its own. It may mostly not look at that of the first process then: in the image, no program may look
 * into the server. So a refusal means that the first process is another program, and the output another one.
 */
export function goesToContainerLog(readLink: (path: string) => string = readlinkSync): boolean {
  try {
    return readLink('/proc/self/fd/1') === readLink('/proc/1/fd/1');
  } catch {
    return false;
  }
}
