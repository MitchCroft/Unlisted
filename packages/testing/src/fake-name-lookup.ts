import type { NameLookup } from '@unlisted/core';

type Answer = readonly string[] | Error | 'silent';

/** The names that a test makes up. Every other name has no address, as with a real name server. */
export class FakeNameLookup implements NameLookup {
  readonly asked: string[] = [];
  private readonly answers = new Map<string, Answer>();

  /** `silent` never answers. */
  set(name: string, answer: Answer): this {
    this.answers.set(name, answer);
    return this;
  }

  addressesOf(name: string): Promise<readonly string[]> {
    this.asked.push(name);
    const answer = this.answers.get(name) ?? [];
    if (answer === 'silent') return new Promise(() => undefined);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }
}
