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

/** Under these endings Microsoft gives, or gave, addresses to people. Not a complete list. */
const MICROSOFT_ENDINGS = {
  outlook:
    'com com.ar com.au com.br co.id co.nz co.th at be cl de dk es fr ie in it jp kr my ph pt sa sg',
  hotmail:
    'com com.ar com.au com.br com.tr co.jp co.nz co.th co.uk co.za be ca ch cl de dk es fi fr gr it nl no se sg',
  live: 'com com.ar com.au com.mx com.my com.pt com.sg co.uk co.za at be ca cl de dk fi fr ie in it jp nl no se',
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
