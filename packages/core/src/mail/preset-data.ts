import type { MailPreset, SupportedMailPreset } from './mail-presets.js';
import { GMAIL_APP_PASSWORD_STEPS, MICROSOFT_REASON } from './strings.js';

// To add a provider, add its data here and to MAIL_PRESETS. No other code is needed.

/** Not tried with a real account yet (#117). The mailboxes are left out: Gmail marks its spam folder. */
export const GMAIL: SupportedMailPreset = {
  id: 'gmail',
  name: 'Gmail',
  status: 'supported',
  domains: ['gmail.com', 'googlemail.com'],
  servers: {
    sending: { host: 'smtp.gmail.com', port: 587, security: 'starttls' },
    reading: { host: 'imap.gmail.com', port: 993, security: 'ssl' },
  },
  username: 'full-address',
  appPassword: {
    link: 'https://myaccount.google.com/apppasswords',
    steps: GMAIL_APP_PASSWORD_STEPS,
    stepWithLink: 1,
  },
};

const CUSTOM_SERVER: SupportedMailPreset = {
  id: 'custom',
  name: 'Custom server',
  status: 'supported',
  domains: [],
  servers: undefined,
  username: 'full-address',
  appPassword: undefined,
};

/**
 * The endings of Microsoft's addresses for people. The source is upstream's own list of mail
 * providers: `PROVIDERS` in its `person.py`. A test in the upstream adapter compares the two. Add no
 * other without a source, because an address listed here by mistake cannot be used at all.
 */
const MICROSOFT_ENDINGS = {
  outlook: 'com com.au com.br co.id at be de dk es fr ie it jp pt',
  hotmail: 'com com.au com.br co.jp co.uk be ca ch de dk es fr it nl no se',
  live: 'com com.au com.pt co.uk at be ca de dk fr ie it jp nl no se',
  msn: 'com',
  windowslive: 'com',
};

const MICROSOFT: MailPreset = {
  id: 'microsoft',
  name: 'Outlook.com, Hotmail and Live',
  status: 'unsupported',
  domains: Object.entries(MICROSOFT_ENDINGS).flatMap(([name, endings]) =>
    endings.split(' ').map((ending) => `${name}.${ending}`),
  ),
  reason: MICROSOFT_REASON,
};

/** In the order they are offered. */
export const MAIL_PRESETS: readonly MailPreset[] = [GMAIL, CUSTOM_SERVER, MICROSOFT];
