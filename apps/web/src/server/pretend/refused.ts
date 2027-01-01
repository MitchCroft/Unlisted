import type { FieldProblem, ProblemCode, Refusal } from '@unlisted/core';

interface More {
  readonly refusal?: Refusal;
  readonly problemCode?: ProblemCode;
  readonly problems?: readonly FieldProblem[];
}

/** Thrown by an answer that is a no. */
export class Refused extends Error {
  constructor(
    readonly statusCode: number,
    readonly more: More = {},
  ) {
    super('Refused');
  }

  /** In the one form that all errors have. */
  toBody(): object {
    const { refusal, ...others } = this.more;
    const { statusCode } = this;
    return { statusCode, error: 'Error', message: 'This was refused', ...others, ...refusal };
  }
}

export const refuse = (reason: ReasonAlone, statusCode = 409): Refused =>
  // There are more reasons than TypeScript tells apart here, and `ReasonAlone` has those without details.
  new Refused(statusCode, { refusal: { reason, details: {} } as Refusal });

type ReasonAlone = {
  [R in Refusal['reason']]: Record<string, never> extends Extract<Refusal, { reason: R }>['details']
    ? R
    : never;
}[Refusal['reason']];
