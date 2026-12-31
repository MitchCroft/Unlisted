import type { LetterId, WaitingLetter } from '../ports/upstream.js';
import type { KeptLetter } from '../requests/request.js';
import { storedLetter } from '../requests/stored-text.js';
import { idOf } from './end-of-send.js';
import { letterName } from './sending.js';

/**
 * Of the letters that wait, those that went before, word for word. The page says so next to each of them:
 * whoever approves one lets it go twice. That can be right, when a company is asked again after a long
 * time. After `close-anyway`, or an "I sent this myself" that could not be done, it is not, and then
 * `SendingRepository.approve` refuses it by itself (`wentBefore`, `undoneDecisions`).
 */
export const goneBefore = (
  waiting: readonly WaitingLetter[],
  sent: readonly Pick<KeptLetter, 'ref' | 'followUp' | 'text'>[],
): readonly LetterId[] =>
  waiting
    .map(storedLetter)
    .filter((letter) =>
      sent.some((went) => letterName(went) === letterName(letter) && went.text === letter.text),
    )
    .map(idOf);
