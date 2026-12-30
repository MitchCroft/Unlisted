import { createHash, generateKeyPairSync, sign } from 'node:crypto';

export interface SelfSignedCertificate {
  readonly certificatePem: string;
  readonly privateKeyPem: string;
}

// Node can read certificates but not create them, so this writes the few DER structures of an
// X.509 v3 certificate (RFC 5280) by hand rather than adding a dependency or running openssl.
const TAG = {
  boolean: 0x01,
  integer: 0x02,
  bitString: 0x03,
  octetString: 0x04,
  objectId: 0x06,
  utf8String: 0x0c,
  utcTime: 0x17,
  sequence: 0x30,
  set: 0x31,
  dnsName: 0x82,
  ipAddress: 0x87,
  version: 0xa0,
  extensions: 0xa3,
} as const;

const OID = {
  ecdsaWithSha256: '2a8648ce3d040302',
  commonName: '550403',
  subjectKeyIdentifier: '551d0e',
  keyUsage: '551d0f',
  subjectAlternativeName: '551d11',
  basicConstraints: '551d13',
} as const;

function der(tag: number, ...content: readonly Uint8Array[]): Buffer {
  const body = Buffer.concat(content);
  const lengthBytes = body.length < 0x100 ? [body.length] : [body.length >> 8, body.length & 0xff];
  const prefix = body.length < 0x80 ? [] : [0x80 | lengthBytes.length];
  return Buffer.concat([Buffer.from([tag, ...prefix, ...lengthBytes]), body]);
}

const objectId = (hex: string): Buffer => der(TAG.objectId, Buffer.from(hex, 'hex'));

function extension(oid: string, critical: boolean, value: Buffer): Buffer {
  const flag = critical ? [der(TAG.boolean, Buffer.from([0xff]))] : [];
  return der(TAG.sequence, objectId(oid), ...flag, der(TAG.octetString, value));
}

/**
 * For tests only: never use this for a server that anything but a test connects to.
 *
 * A new certificate for `localhost` and 127.0.0.1 that is its own certificate authority, so a client
 * trusts the server by being given this one certificate. The file it is given can hold those of other
 * servers too. The dates are fixed (2020 to 2049) so that it is valid whatever the clock says.
 */
export function createSelfSignedCertificate(): SelfSignedCertificate {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKeyInfo = publicKey.export({ type: 'spki', format: 'der' });
  const keyId = createHash('sha256').update(publicKeyInfo).digest().subarray(0, 20);
  // Derived from the key, so it is as unique as the key. The fixed first byte keeps it positive.
  const serialNumber = Buffer.concat([Buffer.from([0x01]), keyId.subarray(0, 15)]);

  const algorithm = der(TAG.sequence, objectId(OID.ecdsaWithSha256));
  // Another one for each certificate. OpenSSL finds the issuer of a certificate by its name, so of two
  // with the same name it can take the wrong one. Clients compare the server with the names below.
  const commonName = Buffer.from(`localhost ${keyId.toString('hex', 0, 8)}`);
  const name = der(
    TAG.sequence,
    der(TAG.set, der(TAG.sequence, objectId(OID.commonName), der(TAG.utf8String, commonName))),
  );
  const extensions = der(
    TAG.sequence,
    extension(OID.basicConstraints, true, der(TAG.sequence, der(TAG.boolean, Buffer.from([0xff])))),
    // Digital signature and certificate signing.
    extension(OID.keyUsage, true, der(TAG.bitString, Buffer.from([0x02, 0x84]))),
    extension(OID.subjectKeyIdentifier, false, der(TAG.octetString, keyId)),
    extension(
      OID.subjectAlternativeName,
      false,
      der(
        TAG.sequence,
        der(TAG.dnsName, Buffer.from('localhost')),
        der(TAG.ipAddress, Buffer.from([127, 0, 0, 1])),
      ),
    ),
  );
  const toBeSigned = der(
    TAG.sequence,
    der(TAG.version, der(TAG.integer, Buffer.from([0x02]))),
    der(TAG.integer, serialNumber),
    algorithm,
    name,
    der(
      TAG.sequence,
      der(TAG.utcTime, Buffer.from('200101000000Z')),
      der(TAG.utcTime, Buffer.from('491231235959Z')),
    ),
    name,
    publicKeyInfo,
    der(TAG.extensions, extensions),
  );
  const signature = sign('sha256', toBeSigned, privateKey);
  const certificate = der(
    TAG.sequence,
    toBeSigned,
    algorithm,
    der(TAG.bitString, Buffer.from([0x00]), signature),
  );

  const base64Lines = certificate.toString('base64').replace(/.{64}(?=.)/g, '$&\n');
  return {
    certificatePem: `-----BEGIN CERTIFICATE-----\n${base64Lines}\n-----END CERTIFICATE-----\n`,
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}
