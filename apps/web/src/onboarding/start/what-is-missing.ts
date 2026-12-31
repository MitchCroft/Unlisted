import type { About } from '../about/use-about.js';
import type { CompaniesPart } from '../companies/use-companies.js';
import type { MailboxPart } from '../mailbox/use-mailbox.js';
import type { Missing } from './start.js';
import { texts } from './texts.js';

/** What keeps the first letters from being written, in the order of the page. */
export function whatIsMissing(props: {
  readonly about: About;
  readonly mailbox: MailboxPart;
  readonly companies: CompaniesPart;
  /** The id of each part. */
  readonly parts: Readonly<Record<'about' | 'agreement' | 'mailbox' | 'companies', string>>;
}): readonly Missing[] {
  const { about, mailbox, companies, parts } = props;
  const missing: Missing[] = [];
  if (about.isDamaged || companies.person === undefined) {
    missing.push({ part: parts.about, label: texts.enterDetails });
  } else if (about.isUnsaved) {
    // A yes that was only ticked is in the second part, and one button saves both.
    missing.push({
      part: about.isChanged ? parts.about : parts.agreement,
      label: texts.saveChanges,
    });
  }
  // A yes that is ticked and not saved is said above already.
  if (companies.person?.hasConsent !== true && !about.isAgreed) {
    missing.push({
      part: parts.agreement,
      label: about.mayAgree ? texts.agree : texts.ownerAgrees,
    });
  }
  if (!mailbox.isReady) missing.push({ part: parts.mailbox, label: mailboxMissing(mailbox) });
  if (companies.asking !== undefined) {
    missing.push({ part: parts.companies, label: texts.companies });
  }
  return missing;
}

function mailboxMissing({ mailbox, mayChange }: MailboxPart): string {
  if (mailbox?.test.state === 'running') return texts.testRuns;
  if (!mayChange) return texts.ownerConnects;
  return mailbox === undefined || mailbox.state === 'none' ? texts.connect : texts.testFailed;
}
