type Check = (value: unknown) => boolean;

/** Of the signs of an address on the web. So it has no space, no @ and no letter beyond a to z. */
const isWord: Check = (value) => typeof value === 'string' && /^[\w\-./:~+=|]+$/.test(value);
const isListOfWords: Check = (value) => Array.isArray(value) && value.every(isWord);
const isTime: Check = (value) => typeof value === 'number';
/** Long enough that the service has made it up. */
const isMadeUp: Check = (value) => typeof value === 'string' && /^[\w.~:-]{16,}$/.test(value);
/**
 * A UUID or a hash. Some services give the name, the address or a number of somebody here. Whether a short text
 * is one of these, nobody can tell.
 */
const isIdOfNoMeaning: Check = (value) =>
  typeof value === 'string' &&
  /^(?:[\da-f]{32,128}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(value);

/** What the standards put into an ID token for the sign-in itself (OpenID Connect Core 1.0, RFC 7519). */
const CLAIMS: ReadonlyMap<string, Check> = new Map([
  ['iss', isWord],
  ['sub', isIdOfNoMeaning],
  ['aud', (value) => isWord(value) || isListOfWords(value)],
  ['azp', isWord],
  ['exp', isTime],
  ['iat', isTime],
  ['nbf', isTime],
  ['auth_time', isTime],
  ['nonce', isWord],
  ['acr', isWord],
  ['amr', isListOfWords],
  ['at_hash', isWord],
  ['c_hash', isWord],
  ['s_hash', isWord],
  ['sid', isMadeUp],
  ['jti', isMadeUp],
]);
/** And in front of it (RFC 7515). */
const HEADER: ReadonlyMap<string, Check> = new Map([
  ['alg', isWord],
  ['typ', isWord],
  ['kid', isWord],
  ['x5t', isWord],
  ['x5t#S256', isWord],
]);

/**
 * Whether nothing in this ID token says something about a person, so that it may stand in an address. That stays
 * in the history of the browser, and in the logs of servers.
 *
 * It goes by a list of what may be there, and not of what may not. So a field that nobody has thought of counts as
 * personal, and so does a token that cannot be read.
 */
export function saysNothingPersonal(idToken: string): boolean {
  const [header, claims, signature, ...more] = idToken.split('.');
  if (header === undefined || claims === undefined) return false;
  if (signature === undefined || more.length > 0) return false;
  const said = fieldsIn(claims);
  return hasOnly(fieldsIn(header), HEADER) && hasOnly(said, CLAIMS) && said?.has('sub') === true;
}

const hasOnly = (
  fields: ReadonlyMap<string, unknown> | undefined,
  known: ReadonlyMap<string, Check>,
): boolean =>
  fields !== undefined && [...fields].every(([name, value]) => known.get(name)?.(value) === true);

/** Undefined when it is no object, or has a field twice: then only the last one would be looked at. */
function fieldsIn(part: string): ReadonlyMap<string, unknown> | undefined {
  const text = Buffer.from(part, 'base64url').toString();
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read)) return undefined;
  const fields = new Map(Object.entries(read));
  // None that may stay has a quote in its value, so each of these is the end of a name.
  const names = text.match(/"\s*:/g)?.length ?? 0;
  return names === fields.size ? fields : undefined;
}
