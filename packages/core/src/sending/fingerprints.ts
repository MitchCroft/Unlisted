import { checkMailSettings, type MailSettings } from '../mail/mail-settings.js';
import type { Consent } from '../people/person.js';
import type { MailConnectionDetails } from '../ports/credential-repository.js';
import type { TextHash } from '../ports/text-hash.js';
import type { ShownForm, WaitingLetter } from '../ports/upstream.js';
import { stableText, storable, storedLetter } from '../requests/stored-text.js';
import { letterName, type Approval } from './sending.js';

/**
 * A fingerprint of everything that is shown of a letter: company, address, subject and text, and whether
 * approving sends it. The page gets it with the letter and sends it back, so it says what was on the
 * screen. One that upstream has just read has the same as the one that was stored.
 */
export const fingerprintOf = (letter: WaitingLetter, hash: TextHash): string =>
  hash.sha256(stableText(storedLetter(letter)));

/** The same of a form: whose request it is, and the text for it. */
export const formFingerprint = ({ formText, ref }: ShownForm, hash: TextHash): string =>
  hash.sha256(stableText({ ref, formText: storable(formText) }));

/**
 * Of one agreement. Each has its own time, so one that was given again is another one, also when the
 * wording and the details are the same.
 */
export const consentFingerprint = (consent: Consent, hash: TextHash): string =>
  hash.sha256(
    stableText({
      givenBy: consent.givenBy,
      givenAt: consent.givenAt.toISOString(),
      givenFor: consent.givenFor,
      wording: consent.wording,
      profileVersion: consent.profileVersion,
    }),
  );

/** Of where the letters are sent from: the mailbox, the account in it and the server that takes them. */
export const mailboxFingerprint = (
  connectionId: string,
  { username, sending }: Pick<MailSettings, 'username' | 'sending'>,
  hash: TextHash,
): string => hash.sha256(stableText({ connectionId, username, sending }));

/** The same of a mailbox as it is stored. Undefined when nothing can be sent with its settings. */
export function connectionFingerprint(
  { id, settings }: Pick<MailConnectionDetails, 'id' | 'settings'>,
  hash: TextHash,
): string | undefined {
  const checked = checkMailSettings(settings);
  return checked.ok ? mailboxFingerprint(id, checked.settings, hash) : undefined;
}

/** What a page sends back can be anything. */
export const isFingerprint = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

/** Of all that an approval says, so that one with a damaged part is told. The order says nothing. */
export const approvalFingerprint = (
  approval: Omit<Approval, 'fingerprint'>,
  hash: TextHash,
): string =>
  hash.sha256(
    stableText({
      id: approval.id,
      personId: approval.personId,
      letters: approval.letters
        .map(({ part, fingerprint, ...letter }) => [letterName(letter), part, fingerprint].join())
        .sort(),
      listVersion: approval.listVersion,
      profileVersion: approval.profileVersion,
      consent: approval.consent,
      mailbox: approval.mailbox,
      sendAllTheSame: approval.sendAllTheSame,
      approvedBy: approval.approvedBy,
      approvedAt: approval.approvedAt.toISOString(),
    }),
  );
