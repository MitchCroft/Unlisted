import {
  MAIL_PRESETS,
  isSameMachine,
  mailSettingsFor,
  presetForAddress,
  type MailSecurity,
  type MailServer,
  type MailSettings,
} from '@unlisted/core';

export type Use = 'sending' | 'reading';

/** What stands in the form, as it is typed. */
export interface Typed {
  /** The id of a preset. */
  readonly provider: string;
  readonly username: string;
  readonly sendingHost: string;
  readonly sendingPort: string;
  readonly sendingSecurity: MailSecurity;
  readonly readingHost: string;
  readonly readingPort: string;
  readonly readingSecurity: MailSecurity;
  readonly password: string;
}

export const USUAL_PORTS: Readonly<Record<Use, Readonly<Record<MailSecurity, string>>>> = {
  sending: { ssl: '465', starttls: '587' },
  reading: { ssl: '993', starttls: '143' },
};

const SERVERS: Omit<Typed, 'provider' | 'username' | 'password'> = {
  sendingHost: '',
  sendingPort: USUAL_PORTS.sending.ssl,
  sendingSecurity: 'ssl',
  readingHost: '',
  readingPort: USUAL_PORTS.reading.ssl,
  readingSecurity: 'ssl',
};

/** With what is saved, or else with what fits the address. The password is never there. */
export function typedFrom(settings: MailSettings | undefined, address: string): Typed {
  if (settings === undefined) {
    const { id } = presetForAddress(address);
    return { ...SERVERS, provider: id, username: address, password: '' };
  }
  const { username, sending, reading } = settings;
  return {
    provider: providerOf(settings),
    username,
    sendingHost: sending.host,
    sendingPort: String(sending.port),
    sendingSecurity: sending.security,
    readingHost: reading.host,
    readingPort: String(reading.port),
    readingSecurity: reading.security,
    password: '',
  };
}

function providerOf({ sending, reading }: MailSettings): string {
  const known = MAIL_PRESETS.find(
    (preset) =>
      preset.status === 'supported' &&
      preset.servers !== undefined &&
      isSameServer(preset.servers.sending, sending) &&
      isSameServer(preset.servers.reading, reading),
  );
  return known?.id ?? 'custom';
}

/** Whether both have the same servers and the same user name. */
export const isSameMailbox = (one: MailSettings, other: MailSettings): boolean =>
  one.username === other.username &&
  isSameServer(one.sending, other.sending) &&
  isSameServer(one.reading, other.reading);

const isSameServer = (one: MailServer, other: MailServer): boolean =>
  one.host === other.host && one.port === other.port && one.security === other.security;

/**
 * For an address of this very provider there is no question what to sign in with, unless something else
 * is saved. `saved` is that user name, and never what somebody is typing.
 */
export function signsInWithAddress(provider: string, address: string, saved: string): boolean {
  const preset = MAIL_PRESETS.find(({ id }) => id === provider);
  return (
    hasServers(provider) &&
    presetForAddress(address) === preset &&
    preset.domains.some((domain) => address.toLowerCase().endsWith(`@${domain}`)) &&
    isSameAddress(saved, address)
  );
}

/** The page fills in the servers of this provider. */
export function hasServers(provider: string): boolean {
  const preset = MAIL_PRESETS.find(({ id }) => id === provider);
  return preset?.status === 'supported' && preset.servers !== undefined;
}

/** For `checkMailSettings`, which says what is wrong with it. `mailboxes` are those that are saved. */
export function settingsFrom(typed: Typed, mailboxes: MailSettings['mailboxes']): MailSettings {
  const kept = mailboxes === undefined ? {} : { mailboxes };
  const preset = MAIL_PRESETS.find(({ id }) => id === typed.provider);
  const filledIn =
    preset?.status === 'supported' ? mailSettingsFor(preset, typed.username) : undefined;
  if (filledIn !== undefined) return { ...filledIn, ...kept };
  return {
    username: typed.username,
    sending: serverFrom(typed.sendingHost, typed.sendingPort, typed.sendingSecurity),
    reading: serverFrom(typed.readingHost, typed.readingPort, typed.readingSecurity),
    ...kept,
  };
}

const serverFrom = (host: string, port: string, security: MailSecurity): MailServer => ({
  host,
  // Anything but digits is no port, and 0 is none either.
  port: /^\d{1,6}$/.test(port.trim()) ? Number(port) : 0,
  security,
});

/** STARTTLS for reading is only for a server on the same machine as the app (#162). */
export const mayChooseReadingSecurity = (typed: Typed): boolean =>
  isSameMachine(typed.readingHost.trim());

/** The port goes along, unless somebody has typed one of their own. */
export function withSecurity(typed: Typed, use: Use, security: MailSecurity): Typed {
  const usual = USUAL_PORTS[use];
  const isUsual = typed[`${use}Port`].trim() === usual[typed[`${use}Security`]];
  return {
    ...typed,
    [`${use}Security`]: security,
    ...(isUsual ? { [`${use}Port`]: usual[security] } : {}),
  };
}

/** A choice that is not on the page any more must not stay behind. */
export function withReadingHost(typed: Typed, readingHost: string): Typed {
  const next = { ...typed, readingHost };
  return mayChooseReadingSecurity(next) ? next : withSecurity(next, 'reading', 'ssl');
}

/** Whether both are one mailbox. Some providers want only the part before the @ to sign in. */
export function isSameAddress(username: string, address: string): boolean {
  const [name, email] = [username.trim().toLowerCase(), address.trim().toLowerCase()];
  return name === email || name === email.slice(0, email.lastIndexOf('@'));
}
