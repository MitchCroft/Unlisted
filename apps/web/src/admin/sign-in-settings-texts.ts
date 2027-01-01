const either = (names: readonly string[]): string => names.join(' or ');

/** What an admin sees of the settings for signing in, in one place so that it can be translated. */
export const texts = {
  title: 'Signing in',
  what: 'the settings for signing in',
  lead: 'This is set in the environment of the container, not here, so nobody can change it by accident. After a change there, start Unlisted again.',
  theService: (name: string | undefined) => name ?? 'the sign-in service',

  whoGetsIn: 'Who gets in',
  onlyPasswords: 'Everybody signs in with a password. Nobody gets an account by themselves.',
  alone: (service: string) => `${upper(service)} alone decides. `,
  groups: (groups: readonly string[], service: string, domains: readonly string[] | undefined) =>
    `Whoever is in ${either(groups)}${at(domains)} gets an account at the first sign-in with ${service}.`,
  domains: (service: string, domains: readonly string[]) =>
    `Everybody whom ${service} signs in${at(domains)} gets an account at the first sign-in.`,
  everybody: (service: string) =>
    `No group for users and no domains are set, so everybody whom ${service} signs in gets an account.`,
  nobody: (service: string) =>
    `Nobody gets an account by themselves. With ${service}, only people who have an account from it already can sign in.`,
  groupsWhen:
    'Unlisted looks at the groups each time that somebody signs in. Whoever is taken out of them stays signed in until then, or until their session ends.',
  passwords: 'Passwords',
  on: 'On',
  off: 'Off',
  adminGroup: 'Group for admins',
  userGroup: 'Group for users',
  noGroup: 'None',
  everybodyMay: (service: string) => `None, so everybody whom ${service} signs in may use Unlisted`,
  newAccounts: 'New accounts',
  automatic: 'Made at the first sign-in',
  notMade: 'Not made',
  emailDomains: 'Domains for new accounts',
  anyDomain: 'Any',

  whoIsAdmin: 'Who is an admin',
  groupDecides: (group: string, service: string) =>
    `The group ${group} of ${service} decides, each time that somebody signs in.`,
  passwordsKeep: 'Whoever signs in with a password keeps the right that they have in Unlisted.',
  nobodyIsAdmin: (service: string) => `${upper(service)} makes nobody an admin.`,

  service: 'The sign-in service',
  name: 'Name on the button',
  noName: 'None',
  address: 'Address',
  clientId: 'Client ID',
  secret: 'Client secret',
  secretIsSet: 'It is set, and never shown',
  returnAddress: 'Return address',
  returnAddressHint: 'Register exactly this address at the service.',
  signedOutAddress: 'Address after signing out',
  signedOutAddressHint:
    'Register this one at the service too, as the way back after signing out. Without it, people stay at the service then, or see an error there.',
  scopes: 'Asks for',
  fields: 'Fields of its answer',
  fieldsAre: (fields: {
    readonly email: string;
    readonly emailVerified?: string | undefined;
    readonly name: string;
    readonly groups?: string | undefined;
  }) =>
    [fields.email, fields.emailVerified, fields.name, fields.groups]
      .filter((field) => field !== undefined)
      .join(', '),
  http: 'Without encryption',
  httpText: 'It is allowed. Whoever can change what goes over that network can sign in as anybody',
  privateAddress: 'In a private network',
  privateAddressText: 'It is allowed for this address',
  seeWhether: 'See whether the service answers',

  ifNot: (service: string) => `If ${service} does not work`,
  ifNotText: (takesPasswords: boolean) =>
    `${takesPasswords ? '' : 'Take PASSWORD_SIGN_IN out of the settings of the container. '}Start Unlisted again. If no admin has a password, its log then has a code that works once. Make an admin with it.`,
} as const;

function at(domains: readonly string[] | undefined): string {
  return domains === undefined ? '' : ` with a verified address at ${either(domains)}`;
}
/** At the beginning of a sentence. */
function upper(words: string): string {
  return words.replace(/^the /, 'The ');
}
