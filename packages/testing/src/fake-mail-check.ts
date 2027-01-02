import {
  UpstreamError,
  type MailboxLogin,
  type MailCheck,
  type MailCheckAnswer,
  type MailCheckQuestion,
  type StopSignal,
} from '@unlisted/core';

/** A mail server that a test writes the answer of. It keeps every question, and never the password. */
export class FakeMailCheck implements MailCheck {
  readonly asked: MailCheckQuestion[] = [];
  /** By default it takes everything. */
  answer: MailCheckAnswer = { outcome: 'taken', refused: [], leftOut: 0 };
  /** Called while it is asked. */
  whileAsked: (() => Promise<void> | void) | undefined;

  async ask(
    _mailbox: MailboxLogin,
    question: MailCheckQuestion,
    stop: StopSignal,
  ): Promise<MailCheckAnswer> {
    if (!stop.aborted) {
      this.asked.push(question);
      await this.whileAsked?.();
    }
    if (stop.aborted) throw new UpstreamError('not-finished', 'The check was told to stop');
    return this.answer;
  }
}
