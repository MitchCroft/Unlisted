import type { MailServer, MailSettings } from './mail-settings.js';
import { GMAIL, MAIL_PRESETS } from './preset-data.js';

export { MAIL_PRESETS };

/** What the app knows about a mail provider. Plain data: see `preset-data.ts` to add one. */
export type MailPreset = SupportedMailPreset | UnsupportedMailPreset;

interface PresetBasics {
  readonly id: string;
  readonly name: string;
  /** The email domains it is for, in small letters. */
  readonly domains: readonly string[];
}

export interface SupportedMailPreset extends PresetBasics {
  readonly status: 'supported';
  /** Undefined when the person fills them in: the custom server. */
  readonly servers: { readonly sending: MailServer; readonly reading: MailServer } | undefined;
  /** What to log in with: the whole address, or the part before the @. */
  readonly username: 'full-address' | 'local-part';
  /** How to make an app password, if the provider wants one instead of the normal password. */
  readonly appPassword:
    | {
        readonly link: string;
        readonly steps: readonly string[];
        /** The step that opens the link, counted from 0. */
        readonly stepWithLink: number;
      }
    | undefined;
  /** Only for a server that does not mark its junk folder. Must include INBOX. */
  readonly mailboxes?: readonly string[];
}

export interface UnsupportedMailPreset extends PresetBasics {
  readonly status: 'unsupported';
  /** For the person: why it does not work, and what to do instead. */
  readonly reason: string;
}

/**
 * The preset for a person's address, and Gmail when none is known. The person may choose another,
 * except when this one is `unsupported`: such an address works with no server, so stop there.
 */
export function presetForAddress(address: string): MailPreset {
  const domain = split(address).domain.toLowerCase().replace(/\.$/, '');
  return MAIL_PRESETS.find((preset) => preset.domains.includes(domain)) ?? GMAIL;
}

/** Settings to start the form with, to be checked like any others. Undefined for a custom server. */
export function mailSettingsFor(
  preset: SupportedMailPreset,
  address: string,
): MailSettings | undefined {
  const { servers, username, mailboxes } = preset;
  if (servers === undefined) return undefined;
  return {
    username: username === 'local-part' ? split(address).localPart : address.trim(),
    ...servers,
    ...(mailboxes === undefined ? {} : { mailboxes }),
  };
}

function split(address: string): { readonly localPart: string; readonly domain: string } {
  const text = address.trim();
  const at = text.lastIndexOf('@');
  return at === -1
    ? { localPart: text, domain: '' }
    : { localPart: text.slice(0, at), domain: text.slice(at + 1) };
}
