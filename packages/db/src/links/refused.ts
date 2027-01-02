import type { LinkUsed } from '@unlisted/core';

/** Undoes the step in which it is thrown. */
export class Refused<Refusal> extends Error {
  constructor(readonly why: Refusal) {
    super('A link could not do what it is for');
  }
}

/** Only what the change itself gave as its reason. Every other failure stays one. */
export async function unlessRefused<Refusal extends string>(
  work: () => Promise<LinkUsed<Refusal>>,
): Promise<LinkUsed<Refusal>> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refused) return { refused: error.why as Refusal };
    throw error;
  }
}
