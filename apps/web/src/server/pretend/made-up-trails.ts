import type { ShownEntry, TrailLine } from '@unlisted/core';
import { NOW, type PersonWorld, type World } from './world.js';

const HOUR_MS = 60 * 60 * 1000;
const YOU = { is: 'you' } as const;
const MAX = { is: 'somebody', name: 'Max Example' } as const;

const FOR_HER: readonly Omit<TrailLine, 'at'>[] = [
  { by: YOU, what: { action: 'batch-approved', details: { letters: 12 } } },
  {
    by: YOU,
    what: { action: 'letter-skipped', details: { request: { company: 'Made-up Data' } } },
  },
  { by: MAX, what: { action: 'mailbox-changed', details: {} } },
  { by: YOU, what: { action: 'letters-in-doubt-answered', details: { said: 'went', letters: 2 } } },
  {},
  { by: YOU, what: { action: 'sharing-granted', details: { account: MAX } } },
  { by: { is: 'somebody' }, what: { action: 'used-what-is-there', details: { problem: 'older' } } },
  {
    by: YOU,
    what: {
      action: 'more-companies-agreed',
      details: { startingSet: 'all', workContacts: false, companies: 43 },
    },
  },
  { by: YOU, what: { action: 'consent-given', details: {} } },
];
const refused = (why: 'wrong-password' | 'wrong-old-password', times: number): ShownEntry => ({
  action: 'login-refused-to-account',
  details: { account: YOU, why, times, minutes: 60 },
});
const HER_OWN: readonly Omit<TrailLine, 'at'>[] = [
  { by: YOU, what: { action: 'login-with-password', details: {} } },
  { what: refused('wrong-password', 7) },
  { by: YOU, what: { action: 'login-with-service', details: {} } },
  { by: YOU, what: { action: 'password-changed', details: { account: YOU } } },
  { what: refused('wrong-old-password', 2) },
  { what: refused('wrong-password', 1) },
  { by: { is: 'somebody' }, what: { action: 'admin-right-given', details: { account: YOU } } },
];

/** So many entries for her, and as many of her own, going back from now. */
export function giveTrails(world: World, of: PersonWorld, many: number): void {
  const from = (some: readonly Omit<TrailLine, 'at'>[]): readonly TrailLine[] =>
    Array.from({ length: many }, (_, number) => ({
      at: new Date(Date.parse(NOW) - number * 7 * HOUR_MS).toISOString(),
      ...some[number % some.length],
    })) as readonly TrailLine[];
  of.trail = from(FOR_HER);
  world.ownTrail = from(HER_OWN);
  world.refusedSignIns = { lastWeek: 304, all: 1325, damaged: 0 };
}
