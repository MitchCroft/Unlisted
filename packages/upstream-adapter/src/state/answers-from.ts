import type { AnswersFrom } from '@unlisted/core';
import { isRecord, isString, own, type JsonRecord } from './json.js';

/*
 * The rule by which upstream takes a mail for one of a company, copied from its `inbound.own_domains` and
 * `writes_for`, with its lists. A test compares both with the pinned release.
 */

/** Anybody can have an address there (`inbound.SHARED_MAIL`). */
const SHARED_MAIL = [
  ...['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com'],
  ...['icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net'],
  ...['mail.com', 'zoho.com', 'yandex.com'],
];
/** Services that answer such requests for many companies, from a domain of their own (`inbound.PLATFORMS`). */
export const PLATFORMS: readonly string[] = [
  ...['trustsuperset.com', 'zendesk.com', 'atlassian.net', 'servicetitan.com', 'onetrust.com'],
  ...['fmnotify.com', 'datagrail.io', 'datasubject.com', 'transcend.io', 'ketch.com'],
  'trustcenter.to',
];
/** Services with pages or forms of many companies (`formcheck.FORM_HOSTS`, `inbound.HOSTED`). */
const SERVICES = [
  ...[
    'onetrust.com',
    'dporganizer.com',
    'datagrail.io',
    'ketch.com',
    'transcend.io',
    'securiti.ai',
  ],
  ...['truyo.com', 'osano.com', 'trustarc.com', 'saymine.io', 'termly.io', 'trustarc.eu'],
  ...['privacypillar.com', 'usepylon.com', 'slack.com', 'salesforce-sites.com', 'google.com'],
];
const NOT_ITS_OWN = [...SHARED_MAIL, ...PLATFORMS, ...SERVICES];

export const isUnder = (domain: string, base: string): boolean =>
  domain === base || domain.endsWith(`.${base}`);

/** From where the company with this key writes. What is odd in the list is left out: then nobody is asked. */
export function answersFromReader(
  state: JsonRecord,
): (brokerKey: string) => AnswersFrom | undefined {
  const brokers = own(state, 'brokers');
  return (brokerKey) => {
    const broker = isRecord(brokers) ? own(brokers, brokerKey) : undefined;
    if (!isRecord(broker)) return undefined;
    const email = own(broker, 'email');
    const address = isString(email) ? email.trim().toLowerCase() : '';
    const home = domainIn(ADDRESS.exec(address)?.[1] ?? '');
    if (home === undefined) return undefined;
    const sites = ['website', 'rights_url'].flatMap((key) => hostsIn(own(broker, key)));
    const ownDomains = [
      ...(SHARED_MAIL.includes(home) ? [] : [home]),
      ...sites.filter((site) => !NOT_ITS_OWN.some((base) => isUnder(site, base))),
    ];
    return {
      address,
      ownDomains: [...new Set(ownDomains)],
      domains: [...new Set([...ownDomains, ...PLATFORMS])],
    };
  };
}

const ADDRESS = /^[a-z0-9._%+-]+@([a-z0-9.-]+)$/;
const DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const domainIn = (text: string): string | undefined => (DOMAIN.test(text) ? text : undefined);

function hostsIn(value: unknown): readonly string[] {
  if (!isString(value)) return [];
  return value.split(/[;,\s]+/).flatMap((part) => {
    const text = part.trim();
    if (text === '') return [];
    const url = URL.parse(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = domainIn((url?.hostname ?? '').replace(/^www\./, ''));
    return host === undefined ? [] : [host];
  });
}
