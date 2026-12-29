import type { SmtpTestServer, SmtpTestServerOptions } from './smtp-test-server.js';

export const FakeSmtpServer = {
  start(_options: SmtpTestServerOptions = {}): Promise<SmtpTestServer> {
    return Promise.reject(new Error('FakeSmtpServer is not implemented yet'));
  },
};
