import type { AllowedAddress } from './leak-scan.js';

const jurisdictions = 'packages/upstream-adapter/src/jurisdictions/jurisdictions.generated.json';
const published = 'The address a privacy regulator publishes for complaints, exported by upstream.';

/**
 * The only addresses outside the reserved domains that the repository may hold. An entry names the
 * domain, not the address, because the scan reads this file too.
 */
export const allowedAddresses: readonly AllowedAddress[] = [
  { file: jurisdictions, domain: 'cai.gouv.qc.ca', reason: published },
  { file: jurisdictions, domain: 'oaic.gov.au', reason: published },
  { file: jurisdictions, domain: 'sic.gov.co', reason: published },
  { file: jurisdictions, domain: 'justice.gov.il', reason: published },
  {
    file: 'packages/upstream-adapter/src/mailbox/live-upstream.test.ts',
    domain: 'alpha.zendesk.com',
    reason: 'Made up. Upstream treats mail from this platform differently, so the domain matters.',
  },
];
