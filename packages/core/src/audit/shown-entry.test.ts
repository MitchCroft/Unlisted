import { describe, expect, it } from 'vitest';
import { asAccountId, asRequestRef } from '../ids.js';
import { AUDIT_ACTIONS, type AuditDetails } from './audit-entry.js';
import { namedIn, showEntry } from './shown-entry.js';

const ACCOUNT = '0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11';
const REF = 'req-549c0580';
const SAMPLES = {
  ...{ count: 3, 'yes-or-no': true, 'app-id': ACCOUNT, 'link-id': ACCOUNT },
  'request-ref': REF,
};

/** Every action of the list, with details that fit. */
const all = Object.entries(AUDIT_ACTIONS).map(([action, forms]) => ({
  action,
  details: Object.fromEntries(
    Object.entries<keyof typeof SAMPLES | readonly string[]>(forms).map(([name, form]) => [
      name,
      typeof form === 'string' ? SAMPLES[form] : form[0],
    ]),
  ) as AuditDetails,
}));

const names = {
  account: () => ({ is: 'somebody', name: 'Ben Example' }) as const,
  request: () => ({ company: 'Example Lists' }),
};

describe('[audit-trail] an entry as a page shows it', () => {
  it.each(all)('$action has all its details, and no id', ({ action, details }) => {
    const shown = showEntry({ action, details }, names);
    expect(shown?.action).toBe(action);
    expect(Object.keys(shown?.details ?? {})).toEqual(Object.keys(details));
    const text = JSON.stringify(shown);
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toContain(REF);
  });

  it('has names in place of ids, and everything else as it is', () => {
    const letters = { action: 'batch-approved', details: { letters: 12 } };
    expect(showEntry(letters, names)).toEqual(letters);
    expect(showEntry({ action: 'letter-skipped', details: { request: REF } }, names)).toEqual({
      action: 'letter-skipped',
      details: { request: { company: 'Example Lists' } },
    });
    expect(showEntry({ action: 'sharing-granted', details: { account: ACCOUNT } }, names)).toEqual({
      action: 'sharing-granted',
      details: { account: { is: 'somebody', name: 'Ben Example' } },
    });
  });

  it('has nothing to show of the id of a link, and never looks it up as an account', () => {
    const withdrawn = {
      action: 'link-withdrawn',
      details: { link: ACCOUNT, purpose: 'invitation' },
    };
    expect(showEntry(withdrawn, names)?.details).toEqual({ link: {}, purpose: 'invitation' });
    expect(namedIn(withdrawn)).toEqual({ accounts: [], requests: [] });
  });

  it.each([
    ['an action that this version does not know', 'later', {}],
    ['what every object has', 'constructor', {}],
    ['a detail more', 'login', { later: 'word' }],
    ['a detail less', 'batch-approved', {}],
    ['another word', 'reply-storing-switched', { texts: 'later', deleted: 0 }],
    ['another form', 'batch-approved', { letters: 'twelve' }],
    ['an id of another form', 'account-added', { account: 'someone@example.org', role: 'user' }],
  ])('is nothing for %s', (_what, action, details) => {
    expect(showEntry({ action, details }, names)).toBeUndefined();
    expect(namedIn({ action, details })).toEqual({ accounts: [], requests: [] });
  });

  it('says which accounts and requests have to be looked up', () => {
    expect(all.map(namedIn).filter(({ requests }) => requests.length > 0)).toHaveLength(3);
    expect(namedIn({ action: 'letter-skipped', details: { request: REF } })).toEqual({
      accounts: [],
      requests: [asRequestRef(REF)],
    });
    expect(namedIn({ action: 'sharing-granted', details: { account: ACCOUNT } })).toEqual({
      accounts: [asAccountId(ACCOUNT)],
      requests: [],
    });
  });
});
