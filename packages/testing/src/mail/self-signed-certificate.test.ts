import { X509Certificate, createPrivateKey } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { connect, createServer } from 'node:tls';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  createSelfSignedCertificate,
  type SelfSignedCertificate,
} from './self-signed-certificate.js';

/** Connects to a server with this certificate, as a client that trusts what is in the file. */
async function connectTo(
  { certificatePem, privateKeyPem }: SelfSignedCertificate,
  trusted: string,
): Promise<void> {
  const server = createServer({ cert: certificatePem, key: privateKeyPem });
  // The client hangs up when it refuses the certificate.
  server.on('tlsClientError', () => undefined);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  const client = connect({ host: '127.0.0.1', port, servername: 'localhost', ca: trusted });
  onTestFinished(() => {
    client.destroy();
  });
  await once(client, 'secureConnect');
}

describe('[mail-contract] self-signed certificate', () => {
  it('is signed by its own key and valid for the loopback names', () => {
    const { certificatePem, privateKeyPem } = createSelfSignedCertificate();
    const certificate = new X509Certificate(certificatePem);

    expect(certificate.verify(certificate.publicKey)).toBe(true);
    expect(certificate.checkPrivateKey(createPrivateKey(privateKeyPem))).toBe(true);
    expect(certificate.checkHost('localhost')).toBe('localhost');
    expect(certificate.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(certificate.checkHost('mail.example.org')).toBeUndefined();
  });

  it('is generated afresh each time, so no key is ever stored in the repository', () => {
    const first = createSelfSignedCertificate();
    const second = createSelfSignedCertificate();

    expect(first.privateKeyPem).not.toBe(second.privateKeyPem);
    expect(new X509Certificate(first.certificatePem).serialNumber).not.toBe(
      new X509Certificate(second.certificatePem).serialNumber,
    );
  });

  // OpenSSL looks for the issuer of a certificate by its name. With one name for all of them, it can
  // check a server against the certificate of another one, and refuse it.
  it('has a name of its own, so a client can trust two servers by one file', async () => {
    const [first, second] = [createSelfSignedCertificate(), createSelfSignedCertificate()];
    const names = [first, second].map(({ certificatePem }) => {
      const { subject, issuer } = new X509Certificate(certificatePem);
      expect(issuer).toBe(subject);
      return subject;
    });
    expect(names[0]).not.toBe(names[1]);

    for (const [one, other] of [
      [first, second],
      [second, first],
    ] as const) {
      const file = one.certificatePem + other.certificatePem;
      await connectTo(one, file);
      await connectTo(other, file);
      await expect(connectTo(one, other.certificatePem)).rejects.toThrow(/certificate/);
    }
  });
});
