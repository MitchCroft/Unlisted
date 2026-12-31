import type { MailConnection } from '../credentials/credential-store.js';
import { checkMailSettings, type MailSettings } from '../mail/mail-settings.js';
import { MOST_REFUSED, readMailTest } from './mail-test-result.js';

/** What is stored of one mailbox, all of it from the same read. */
export type MailboxAsStored = Pick<MailConnection, 'settings' | 'secretState' | 'lastTest'>;

/**
 * The settings of a mailbox that counts as connected: it passed its test as it is saved now, and its
 * password opens and is not one that was refused too often. Undefined for every other one. Only a mailbox
 * with settings from here may be used, for sending, for reading and to finish the set-up of a person.
 */
export function connectedSettings(mailbox: MailboxAsStored): MailSettings | undefined {
  if (needsPassword(mailbox) || readMailTest(mailbox.lastTest).state !== 'passed') return undefined;
  return settingsOf(mailbox);
}

/** Undefined when they are damaged. */
export const settingsOf = ({
  settings,
}: Pick<MailboxAsStored, 'settings'>): MailSettings | undefined => {
  const checked = checkMailSettings(settings);
  return checked.ok ? checked.settings : undefined;
};

/** The stored one does not open, is gone, or was refused so often that it is not tried again. */
export const needsPassword = ({
  lastTest,
  secretState,
}: Pick<MailboxAsStored, 'secretState' | 'lastTest'>): boolean =>
  secretState !== 'stored' || readMailTest(lastTest).refused >= MOST_REFUSED;
