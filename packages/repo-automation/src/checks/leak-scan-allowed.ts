import type { AllowedValue } from './leak-scan.js';

const regulator = (name: string, domain: string): AllowedValue => ({
  file: 'packages/upstream-adapter/src/jurisdictions/jurisdictions.generated.json',
  rule: 'email-address',
  value: [name, domain].join('@'),
  reason: 'The address a privacy regulator publishes for complaints, exported by upstream.',
});

const reminderTime = (folder: string, ...parts: string[]): AllowedValue => ({
  file: `fixtures/upstream-states/${folder}/state.json`,
  rule: 'phone-number',
  value: parts.join(''),
  reason: 'Not a number of a phone: the time in seconds at which upstream wrote a reminder.',
});

/**
 * The only values the repository may hold although the leak scan refuses them. Each one was looked at.
 * They are joined from parts, because the scan reads this file too.
 */
export const allowedValues: readonly AllowedValue[] = [
  regulator('cai.communications', 'cai.gouv.qc.ca'),
  regulator('oaicintake', 'oaic.gov.au'),
  regulator('contactenos', 'sic.gov.co'),
  regulator('ppa', 'justice.gov.il'),
  reminderTime('v1231-oklahoma', '17988', '59241'),
  reminderTime('v0101', '17988', '59246'),
  {
    file: 'packages/upstream-adapter/src/mailbox/live-upstream.test.ts',
    rule: 'email-address',
    value: ['support', 'alpha.zendesk.com'].join('@'),
    reason: 'Made up. Upstream treats mail from this platform differently, so the domain matters.',
  },
];
