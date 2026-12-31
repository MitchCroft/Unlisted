import {
  UpstreamError,
  type FoundMail,
  type MailboxLogin,
  type MailboxLook,
  type ReplyQuestion,
  type ReplyTextReader,
  type FoundTexts,
  type StopSignal,
} from '@unlisted/core';

/** A mailbox that a test fills. It keeps every question, and never the password. */
export class FakeReplyTextReader implements ReplyTextReader {
  readonly asked: ReplyQuestion[] = [];
  /** How often it only signed in. */
  signedIn = 0;
  /** What is found for each id. For any other one, nothing is. */
  readonly mails = new Map<string, readonly FoundMail[]>();
  /** With `stopped` in it, nothing is found any more. */
  look: MailboxLook = { foldersNotFound: [] };

  read(_mailbox: MailboxLogin, question: ReplyQuestion, stop: StopSignal): Promise<FoundTexts> {
    if (stop.aborted) return Promise.reject(toldToStop());
    this.asked.push(question);
    const because = this.look.stopped === undefined ? 'not-found' : 'not-reached';
    return Promise.resolve({
      ...this.look,
      mails: question.mailIds.flatMap((mailId): readonly FoundMail[] => {
        const nothing: FoundMail = { mailId, withThisId: 0, outcome: 'not-read', because };
        return (because === 'not-found' ? this.mails.get(mailId) : undefined) ?? [nothing];
      }),
    });
  }

  signIn(_mailbox: MailboxLogin, stop: StopSignal): Promise<MailboxLook> {
    if (stop.aborted) return Promise.reject(toldToStop());
    this.signedIn += 1;
    return Promise.resolve(this.look);
  }
}

const toldToStop = (): UpstreamError =>
  new UpstreamError('not-finished', 'The reading of replies was told to stop');
