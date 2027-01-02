import {
  OidcSettingsError,
  checkSettings,
  type ClaimNames,
  type OidcSettings,
} from '@unlisted/auth-oidc';
import {
  ASK_AGAIN_MINUTES,
  ProblemError,
  SERVICE_RETURN_ADDRESS,
  SIGNED_OUT_ADDRESS,
  Secret,
  ServiceRulesError,
  checkServiceRules,
  type ServiceRules,
  type WaysToSignIn,
} from '@unlisted/core';

/** What the operator has set for the sign-in service. It is set only here, and nobody can change it in the app. */
export interface ServiceSettings {
  /** What the button says. Without it, the button says nothing about which service it is. */
  readonly name: string | undefined;
  readonly connection: OidcSettings;
  /** Only for the host in the address of the service. */
  readonly allowsPrivateAddress: boolean;
  readonly rules: ServiceRules;
  /** When somebody is signed in and the service has said nothing about them for so long, it is asked again. */
  readonly askAgainAfterMs: number;
}

export interface SignInSettings {
  readonly service: ServiceSettings | undefined;
  readonly waysToSignIn: WaysToSignIn;
}

/** How config.ts reads a setting. */
export interface SettingsReader {
  /** The names of all that are there, also without a value, and of those that the app does not have. */
  readonly names: readonly string[];
  /** Without the spaces around it. Undefined when it is empty. */
  readonly optional: (name: string) => string | undefined;
  readonly clientSecret: () => string | undefined;
  readonly baseUrl: string;
}

const NAMES: ReadonlySet<string> = new Set([
  'OIDC_ISSUER',
  'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET',
  'OIDC_CLIENT_SECRET_FILE',
  'OIDC_NAME',
  'OIDC_SCOPES',
  'OIDC_EMAIL_CLAIM',
  'OIDC_EMAIL_VERIFIED_CLAIM',
  'OIDC_NAME_CLAIM',
  'OIDC_GROUPS_CLAIM',
  'OIDC_SECRET_IN',
  'OIDC_ALLOW_HTTP',
  'OIDC_ALLOW_PRIVATE_ADDRESS',
  'OIDC_ADMIN_GROUP',
  'OIDC_USER_GROUP',
  'OIDC_AUTO_ACCOUNTS',
  'OIDC_ALLOWED_DOMAINS',
  'OIDC_ASK_AGAIN_MINUTES',
]);

const PASSWORDS = 'PASSWORD_SIGN_IN';

/** Those in which nothing else would notice that somebody has put quotes around the value. */
const WITHOUT_QUOTES = [
  'OIDC_CLIENT_ID',
  'OIDC_ADMIN_GROUP',
  'OIDC_USER_GROUP',
  'OIDC_EMAIL_CLAIM',
  'OIDC_EMAIL_VERIFIED_CLAIM',
  'OIDC_NAME_CLAIM',
  'OIDC_GROUPS_CLAIM',
] as const;
const QUOTED = /^(["']).*\1$/s;

/** In characters. It has to fit on a button, also on a phone. */
const LONGEST_NAME = 60;
/** What nobody can see, or what turns a text around. */
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{DI}]/u;

/** A fault stops the start. Each one names the setting, and none repeats what stands in it. */
export function readSignInSettings(read: SettingsReader): SignInSettings {
  for (const name of read.names) checkName(read, name);
  const hasPasswords = yesOrNo(read, PASSWORDS, 'START-34') ?? true;
  const service = readService(read);
  if (hasPasswords) {
    return { service, waysToSignIn: { password: true, service: service?.connection.issuer } };
  }
  if (service?.rules.adminGroup === undefined) {
    throw new ProblemError(
      'START-34',
      `PASSWORD_SIGN_IN is false, so ${service === undefined ? 'nobody could sign in' : 'nobody could become an admin'}. ` +
        'Set a sign-in service, beginning with OIDC_ISSUER, and the group for admins in ' +
        'OIDC_ADMIN_GROUP. Or take PASSWORD_SIGN_IN out',
    );
  }
  if (yesOrNo(read, 'OIDC_AUTO_ACCOUNTS') === false) {
    throw new ProblemError(
      'START-34',
      'PASSWORD_SIGN_IN and OIDC_AUTO_ACCOUNTS are both false, so nobody new could ever get in. ' +
        'Without passwords, accounts are made when somebody signs in, so take OIDC_AUTO_ACCOUNTS out. ' +
        'To choose who gets in, set OIDC_USER_GROUP',
    );
  }
  return {
    service: { ...service, rules: { ...service.rules, automaticAccounts: true } },
    waysToSignIn: { password: false, service: service.connection.issuer },
  };
}

/**
 * Without this, a setting that is misspelled or has no value would count as one that is not there. It could
 * be the one that keeps people out.
 */
function checkName({ optional }: SettingsReader, name: string): void {
  const isKnown = NAMES.has(name) || name === PASSWORDS;
  // A name can be anything too. Only one that somebody can have meant as a setting is repeated.
  const shown = (otherwise: string): string => (/^\w{1,60}$/.test(name) ? name : otherwise);
  if (!isKnown && /^oidc_/i.test(name)) {
    throw fault(
      `${shown('One that begins with OIDC_')} is no setting of Unlisted. ` +
        'Look whether it is spelled right, in capitals, or take it out',
    );
  }
  if (!isKnown && isLike(name, PASSWORDS)) {
    throw fault(
      `${shown('One with a similar name')} is no setting of Unlisted, so it switches nothing off. If you ` +
        `mean ${PASSWORDS}, write exactly that. Otherwise take it out`,
    );
  }
  if (isKnown && optional(name) === undefined) {
    throw fault(
      `${name} is there, but has no value. Give it one, or take the whole line out. A compose file ` +
        'passes a variable on without a value when nobody has set it',
    );
  }
}

/** Whether two letters at most are too many, missing or others. Only letters count, and not their size. */
function isLike(name: string, meant: string): boolean {
  const letters = (text: string): string => text.toUpperCase().replace(/[^A-Z]/g, '');
  return isWithin(2, letters(name), letters(meant));
}

function isWithin(changes: number, a: string, b: string): boolean {
  if (changes < 0) return false;
  if (a === '' || b === '') return a.length + b.length <= changes;
  const [restOfA, restOfB] = [a.slice(1), b.slice(1)];
  if (b.startsWith(a.charAt(0))) return isWithin(changes, restOfA, restOfB);
  return (
    isWithin(changes - 1, restOfA, b) ||
    isWithin(changes - 1, a, restOfB) ||
    isWithin(changes - 1, restOfA, restOfB)
  );
}

function readService(read: SettingsReader): ServiceSettings | undefined {
  const { optional, baseUrl } = read;
  const first = read.names.find((name) => NAMES.has(name));
  if (first === undefined) return undefined;
  const quoted = WITHOUT_QUOTES.find((name) => QUOTED.test(optional(name) ?? ''));
  if (quoted !== undefined) {
    throw fault(
      `${quoted} has quotes around its value, and they would count as a part of it. ${REMOVE}`,
    );
  }

  const issuer = optional('OIDC_ISSUER');
  if (issuer === undefined) {
    throw fault(
      `${first} is set, but not OIDC_ISSUER, the address of the sign-in service. It needs ` +
        'OIDC_CLIENT_ID and OIDC_CLIENT_SECRET too. Without a service, take all of them out',
    );
  }
  const clientId = optional('OIDC_CLIENT_ID');
  if (clientId === undefined) throw fault('OIDC_CLIENT_ID is required for the sign-in service');
  const clientSecret = read.clientSecret()?.trim();
  if (clientSecret === undefined || clientSecret === '') {
    throw fault(
      'OIDC_CLIENT_SECRET or OIDC_CLIENT_SECRET_FILE is required for the sign-in service',
    );
  }
  if (QUOTED.test(clientSecret)) {
    throw fault(
      'OIDC_CLIENT_SECRET, or the file in OIDC_CLIENT_SECRET_FILE, has quotes around the secret, and ' +
        `they would count as a part of it. ${REMOVE}`,
    );
  }
  const allowHttp = yesOrNo(read, 'OIDC_ALLOW_HTTP') ?? false;
  if (/^http:/i.test(issuer) && !allowHttp) {
    throw fault(
      'OIDC_ISSUER begins with http, so others in the network could read the sign-ins, and pretend ' +
        'to be anybody. Use the https address of the service. Only for a network where you trust ' +
        'everybody, set OIDC_ALLOW_HTTP to true',
    );
  }
  const scopes = optional('OIDC_SCOPES')?.split(/\s+/);
  const secretIn = readSecretIn(optional('OIDC_SECRET_IN'));
  const rules = readRules(read);
  return {
    name: readName(optional('OIDC_NAME')),
    connection: checked({
      issuer,
      clientId,
      clientSecret: new Secret(clientSecret),
      redirectUri: `${baseUrl}${SERVICE_RETURN_ADDRESS}`,
      signedOutUri: `${baseUrl}${SIGNED_OUT_ADDRESS}`,
      allowHttp,
      claims: readClaims(optional, rules),
      ...(scopes === undefined ? {} : { scopes }),
      ...(secretIn === undefined ? {} : { secretIn }),
    }),
    allowsPrivateAddress: yesOrNo(read, 'OIDC_ALLOW_PRIVATE_ADDRESS') ?? false,
    rules,
    askAgainAfterMs: readAskAgain(optional('OIDC_ASK_AGAIN_MINUTES')) * 60_000,
  };
}

function readAskAgain(value: string | undefined): number {
  const { usual, least, most } = ASK_AGAIN_MINUTES;
  if (value === undefined) return usual;
  const minutes = /^\d{1,3}$/.test(value) ? Number(value) : NaN;
  if (minutes >= least && minutes <= most) return minutes;
  throw fault(
    'OIDC_ASK_AGAIN_MINUTES says after how many minutes the service is asked again about somebody who is ' +
      `signed in, so it has to be a whole number from ${String(least)} to ${String(most)}. Without it, ` +
      `that is ${String(usual)}`,
  );
}

function readClaims(optional: SettingsReader['optional'], rules: ServiceRules): ClaimNames {
  const hasGroup = rules.adminGroup !== undefined || rules.userGroup !== undefined;
  const ofGroups = optional('OIDC_GROUPS_CLAIM');
  if (ofGroups !== undefined && !hasGroup) {
    throw fault(
      'OIDC_GROUPS_CLAIM says where the groups of a person are, but no group decides about anything. ' +
        'Set OIDC_USER_GROUP or OIDC_ADMIN_GROUP as well, or take it out: now everybody could come in',
    );
  }
  const email = optional('OIDC_EMAIL_CLAIM');
  const emailVerified = optional('OIDC_EMAIL_VERIFIED_CLAIM');
  const name = optional('OIDC_NAME_CLAIM');
  return {
    ...(email === undefined ? {} : { email }),
    ...(emailVerified === undefined ? {} : { emailVerified }),
    ...(name === undefined ? {} : { name }),
    ...(hasGroup ? { groups: ofGroups ?? 'groups' } : {}),
  };
}

function readRules(read: SettingsReader): ServiceRules {
  const { optional } = read;
  try {
    return checkServiceRules({
      adminGroup: optional('OIDC_ADMIN_GROUP'),
      userGroup: optional('OIDC_USER_GROUP'),
      automaticAccounts: yesOrNo(read, 'OIDC_AUTO_ACCOUNTS') ?? false,
      allowedDomains: optional('OIDC_ALLOWED_DOMAINS')
        ?.split(',')
        .map((domain) => domain.trim()),
    });
  } catch (error) {
    if (!(error instanceof ServiceRulesError)) throw error;
    // The groups cannot be empty here, so it can only be this one.
    throw fault(
      'OIDC_ALLOWED_DOMAINS has something that is no domain. Write domains such as example.org, with ' +
        'commas between them, and without *, @ or quotes. Each stands only for itself',
    );
  }
}

/** In the words of the operator, who knows nothing of the names inside the app. */
const WRONG: Readonly<Record<keyof OidcSettings, string>> = {
  issuer:
    'OIDC_ISSUER has to be the address of the service exactly as the service calls itself, such as ' +
    'https://id.example.org/application/o/unlisted/. It has no quotes, no password, nothing after a ? ' +
    'or a #, and not the part that begins with /.well-known/',
  clientId: 'OIDC_CLIENT_ID cannot be used',
  clientSecret: 'OIDC_CLIENT_SECRET cannot be used',
  redirectUri: 'The address in BASE_URL cannot be used for the sign-in service',
  signedOutUri: 'The address in BASE_URL cannot be used for the sign-in service',
  allowHttp: 'OIDC_ALLOW_HTTP cannot be used',
  scopes:
    'OIDC_SCOPES has to be names with a space between them, such as openid profile email, without quotes',
  claims: 'One of the settings OIDC_..._CLAIM cannot be used',
  secretIn: 'OIDC_SECRET_IN cannot be used',
};

function checked(settings: OidcSettings): OidcSettings {
  try {
    checkSettings(settings);
    return settings;
  } catch (error) {
    if (!(error instanceof OidcSettingsError)) throw error;
    throw fault(WRONG[error.setting]);
  }
}

function readName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  if (Array.from(name).length > LONGEST_NAME || HIDDEN.test(name)) {
    throw fault(
      `OIDC_NAME is what the button to sign in says, so it can have at most ${String(LONGEST_NAME)} ` +
        'characters, and none that nobody can see',
    );
  }
  return name;
}

function readSecretIn(value: string | undefined): OidcSettings['secretIn'] {
  if (value === undefined || value === 'header' || value === 'form') return value;
  throw fault(
    'OIDC_SECRET_IN must be header or form, in small letters and without quotes. Leave it out to go by ' +
      'what the service says',
  );
}

function yesOrNo(
  { optional }: Pick<SettingsReader, 'optional'>,
  name: string,
  problemCode: 'START-33' | 'START-34' = 'START-33',
): boolean | undefined {
  const value = optional(name);
  if (value === undefined) return undefined;
  if (value === 'true' || value === 'false') return value === 'true';
  throw new ProblemError(
    problemCode,
    `${name} must be true or false, in small letters and without quotes, or left out`,
  );
}

const REMOVE = 'Take them away';
const fault = (message: string): ProblemError => new ProblemError('START-33', message);
