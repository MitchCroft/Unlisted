import { X509Certificate, createPrivateKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSelfSignedCertificate } from './self-signed-certificate.js';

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
});
