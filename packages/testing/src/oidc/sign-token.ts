import { createHmac, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

export type TokenAlgorithm = 'ES256' | 'RS256' | 'HS256' | 'none';

/** A key of the service, with what it tells everybody about it. */
export interface SigningKey {
  readonly algorithm: 'ES256' | 'RS256';
  readonly id: string;
  readonly privateKey: KeyObject;
  /** As it stands in the key set (RFC 7517). */
  readonly published: Readonly<Record<string, unknown>>;
}

export function createSigningKey(algorithm: SigningKey['algorithm'], id: string): SigningKey {
  const { publicKey, privateKey } =
    algorithm === 'ES256'
      ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
      : generateKeyPairSync('rsa', { modulusLength: 2048 });
  const published = { ...publicKey.export({ format: 'jwk' }), use: 'sig', alg: algorithm, kid: id };
  return { algorithm, id, privateKey, published };
}

const encoded = (part: unknown): string => Buffer.from(JSON.stringify(part)).toString('base64url');

/** A signed token (RFC 7515). With `HS256` the key is a text, and with `none` there is no signature. */
export function signToken(
  header: Readonly<Record<string, unknown>> & { readonly alg: TokenAlgorithm },
  claims: Readonly<Record<string, unknown>>,
  key: KeyObject | string,
): string {
  const text = `${encoded(header)}.${encoded(claims)}`;
  return `${text}.${signatureOf(text, header.alg, key).toString('base64url')}`;
}

function signatureOf(text: string, algorithm: TokenAlgorithm, key: KeyObject | string): Buffer {
  if (algorithm === 'none') return Buffer.alloc(0);
  if (algorithm === 'HS256') return createHmac('sha256', key).update(text).digest();
  if (typeof key === 'string') throw new Error(`${algorithm} needs a key pair`);
  return sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' });
}
