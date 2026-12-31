import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { KNOWN_BROWSER_MS, Secret, type Clock, type KnownBrowsers } from '@unlisted/core';

const VERSION = 'v1';
const NUMBER_BYTES = 16;
/** `v1.<random number>.<time>.<signature>`. The number and the signature as base64url, the time in ms. */
const FORM = /^v1\.([\w-]{22})\.([1-9]\d{0,15})\.([\w-]{43})$/;

/**
 * Marks that the app does not have to store: each is signed with a key that only the app has. So they still
 * count after a restart, and nobody can make one or change one to another address or a later time. The
 * address is only in the signature, so a mark does not say whose browser it is.
 */
export class SignedKnownBrowsers implements KnownBrowsers {
  private readonly key: Buffer;

  constructor(
    /** SECRET_KEY. Only a key that is made from it is used here, so this has nothing to do with its other use. */
    masterKey: Buffer,
    private readonly clock: Clock,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', masterKey, '', 'unlisted known browser v1', 32));
  }

  mark(loginName: string): Secret {
    const number = randomBytes(NUMBER_BYTES).toString('base64url');
    const time = String(this.clock.now().getTime());
    const signature = this.sign(number, time, loginName).toString('base64url');
    return new Secret([VERSION, number, time, signature].join('.'));
  }

  numberOf(mark: Secret, loginName: string): string | undefined {
    const [, number, time, signature] = FORM.exec(mark.reveal()) ?? [];
    if (number === undefined || time === undefined || signature === undefined) return undefined;
    // Compared as text, because the last letter of base64url has two bits that say nothing.
    const right = this.sign(number, time, loginName).toString('base64url');
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(right))) return undefined;
    const age = this.clock.now().getTime() - Number(time);
    return age >= 0 && age < KNOWN_BROWSER_MS ? number : undefined;
  }

  private sign(number: string, time: string, loginName: string): Buffer {
    const signed = JSON.stringify([VERSION, number, time, loginName]);
    return createHmac('sha256', this.key).update(signed).digest();
  }
}
