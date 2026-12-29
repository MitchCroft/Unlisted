export interface SelfSignedCertificate {
  readonly certificatePem: string;
  readonly privateKeyPem: string;
}

export function createSelfSignedCertificate(): SelfSignedCertificate {
  throw new Error('createSelfSignedCertificate is not implemented yet');
}
