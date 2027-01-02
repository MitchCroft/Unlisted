import {
  NONE_COUNTED,
  countedAsSent,
  isSaidToCount,
  type CountedAsSent,
  type CountedFacts,
  type KeptLetter,
  type PersonId,
  type RequestRepository,
  type SendingRepository,
  type TextHash,
} from '@unlisted/core';

export interface CountedLettersParts {
  readonly requests: Pick<RequestRepository, 'isAnyWithoutTime' | 'load'>;
  readonly sendings: Pick<SendingRepository, 'listAnswered'>;
  readonly hash: TextHash;
}

/** Which letters of a person only count as sent. Ask it after who may see the person. */
export class CountedLetters {
  constructor(private readonly parts: CountedLettersParts) {}

  /** Of all requests. The texts of the letters are read only for somebody who can have such a letter. */
  async of(personId: PersonId, replies: CountedFacts['replies']): Promise<CountedAsSent> {
    const { requests, sendings } = this.parts;
    const mayHaveSome =
      (await requests.isAnyWithoutTime(personId)) ||
      (await sendings.listAnswered(personId)).some(isSaidToCount);
    const stored = mayHaveSome ? await requests.load(personId) : undefined;
    return stored === undefined ? NONE_COUNTED : this.among(personId, stored, replies);
  }

  /** Of these letters, which were read a moment ago. */
  async among(
    personId: PersonId,
    {
      requests,
      sent,
    }: Pick<CountedFacts, 'requests'> & {
      readonly sent: readonly (KeptLetter | 'unreadable')[];
    },
    replies: CountedFacts['replies'] = [],
  ): Promise<CountedAsSent> {
    const answered = await this.parts.sendings.listAnswered(personId);
    const readable = sent.filter((letter) => letter !== 'unreadable');
    return countedAsSent({ requests, sent: readable, answered, replies }, this.parts.hash);
  }
}
