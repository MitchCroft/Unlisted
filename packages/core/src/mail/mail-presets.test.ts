import { describe, expect, it } from 'vitest';
import { checkMailSettings } from './mail-settings.js';
import {
  MAIL_PRESETS,
  mailSettingsFor,
  presetForAddress,
  type SupportedMailPreset,
} from './mail-presets.js';

describe('[mail-presets] the preset that is offered first', () => {
  it.each(['zoe@gmail.com', 'zoe@googlemail.com', ' Zoe@GMail.com '])(
    'is Gmail for the Gmail address %j',
    (address) => {
      expect(presetForAddress(address).id).toBe('gmail');
    },
  );

  it.each([
    'zoe@example.org',
    'zoe@gmail.com.example.org',
    'zoe@nothotmail.com',
    'hotmail.com@example.org',
    'zoe@live.example.org',
    'hotmail.com',
    '',
  ])('is Gmail when nothing matches, as for %j', (address) => {
    expect(presetForAddress(address).id).toBe('gmail');
  });
});

describe('[mail-presets] addresses that Microsoft gives to people', () => {
  it.each([
    'zoe@outlook.com',
    'zoe@hotmail.com',
    'zoe@live.com',
    'ZOE@HOTMAIL.COM',
    ' zoe@hotmail.com ',
    'zoe@hotmail.com.',
    'zoe@hotmail.co.uk',
    'zoe@live.com.au',
    'zoe@outlook.fr',
    'zoe@msn.com',
  ])('refuses %j, says why, and says what to do instead', (address) => {
    const preset = presetForAddress(address);
    expect(preset.status).toBe('unsupported');
    if (preset.status !== 'unsupported') return;
    expect(preset.reason).toMatch(/Microsoft/);
    expect(preset.reason).toMatch(/different address/);
    expect(preset.reason).toMatch(/Gmail/);
    expect(preset.reason).toMatch(/send page/);
    expect(preset.reason).not.toContain(address.trim());
  });
});

describe('[mail-presets] the settings of a preset', () => {
  const find = (id: string): SupportedMailPreset => {
    const preset = MAIL_PRESETS.find((candidate) => candidate.id === id);
    if (preset?.status !== 'supported') throw new Error(`no supported preset ${id}`);
    return preset;
  };

  it('fills in everything for Gmail, with the whole address as the user name', () => {
    expect(mailSettingsFor(find('gmail'), 'zoe@gmail.com')).toEqual({
      username: 'zoe@gmail.com',
      sending: { host: 'smtp.gmail.com', port: 587, security: 'starttls' },
      reading: { host: 'imap.gmail.com', port: 993, security: 'ssl' },
    });
  });

  it('leaves everything to the person for a custom server', () => {
    expect(mailSettingsFor(find('custom'), 'zoe@example.org')).toBeUndefined();
  });

  it('can use the part before the @ as the user name', () => {
    const preset: SupportedMailPreset = { ...find('gmail'), username: 'local-part' };
    expect(mailSettingsFor(preset, ' zoe@example.org ')?.username).toBe('zoe');
  });

  it('passes on the mailboxes that a preset names', () => {
    const preset: SupportedMailPreset = { ...find('gmail'), mailboxes: ['INBOX', 'Junk'] };
    expect(mailSettingsFor(preset, 'zoe@example.org')?.mailboxes).toEqual(['INBOX', 'Junk']);
  });

  it('says how to make an app password for Gmail', () => {
    const { appPassword } = find('gmail');
    expect(appPassword?.link).toMatch(/^https:\/\/myaccount\.google\.com\//);
    expect(appPassword?.steps.length).toBeGreaterThan(2);
  });
});

describe('[mail-presets] the list of presets', () => {
  it('names each preset and each domain once, in the form that is compared', () => {
    const ids = MAIL_PRESETS.map((preset) => preset.id);
    const domains = MAIL_PRESETS.flatMap((preset) => preset.domains);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(domains).size).toBe(domains.length);
    for (const domain of domains) expect(domain).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
  });

  it('has only settings that the app accepts', () => {
    for (const preset of MAIL_PRESETS) {
      if (preset.status !== 'supported' || preset.servers === undefined) continue;
      expect(checkMailSettings(mailSettingsFor(preset, 'zoe@example.org')).ok).toBe(true);
    }
  });

  it('does not offer a separate address for each broker, which is untested with Gmail (#117)', () => {
    expect(JSON.stringify(MAIL_PRESETS)).not.toMatch(/alias|per broker|each broker/i);
  });
});
