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
    `Nobody gets an account by themselves. With ${service}, only people whose account is connected with it can sign in.`,
  connecting: (service: string) =>
    `Whoever has an account with a password can connect it with ${service}. They need the password for that, once.`,
  ofOthers: (accounts: number) =>
    accounts === 1
      ? 'One account belongs to another sign-in service'
      : `${String(accounts)} accounts belong to another sign-in service`,
  ofOthersText: (accounts: number, service: string, takesPasswords: boolean) =>
    [
      `${accounts === 1 ? 'It was' : 'They were'} used with a service at another address than the one that is set now.`,
      `The same email address is not enough to get in there with ${service}, because somebody else could have it there.`,
      `Everything in ${accounts === 1 ? 'it' : 'them'} is still there.`,
      takesPasswords
        ? `Whoever has a password can sign in with it, or connect the account with ${service}.`
        : `Whoever has a password can connect the account with ${service}.`,
      'If only the address of the service has changed, set the old one again.',
    ].join(' '),
  groupsWhen: (minutes: number) =>
    `Unlisted looks at the groups when somebody signs in, and again every ${minutes === 1 ? 'minute' : `${String(minutes)} minutes`} while they use it. Whoever is in none of them any more is signed out. If the service does not let Unlisted ask again, people have to sign in again, after 8 hours at most.`,
  groupsNotFor: (service: string) =>
    `It asks only about people who came in with ${service}. Whoever signed in with a password stays signed in, also when their account is connected.`,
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
    `The group ${group} of ${service} decides, also while somebody is signed in.`,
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
    'Register this one at the service too, as the way back after signing out. Without it, people stay at the service then, or see an error there. They stay there as well when the ID token of the service has personal details in it. The guide says what to set.',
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
