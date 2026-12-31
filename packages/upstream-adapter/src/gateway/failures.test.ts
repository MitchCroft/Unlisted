import { describe, expect, it } from 'vitest';
import { readingFailure, sendingFailure } from './failures.js';

// The texts are those of the pinned release and of Python 3.11 to 3.13, with a marker in each place
// where they quote a mail server, an address or a path. What the release really says in the common
// cases is tested in mail-refused-live-upstream.test.ts and mail-reading-live-upstream.test.ts.

describe('[failure-contract] why sending stopped', () => {
  it.each([
    [
      'busy',
      'untouched',
      'Another run of this tool is still working (marker). Nothing was changed.',
    ],
    ['wrong-password', 'untouched', "It failed: (535, b'5.7.8 marker not accepted')"],
    ['wrong-password', 'untouched', `It failed: (534, b"5.7.9 marker isn't one\\n5.7.9 marker")`],
    [
      'wrong-password',
      'untouched',
      'That mail password has a character this tool cannot sign in with, such as a marker.',
    ],
    ['bad-certificate', 'untouched', 'Could not verify the mail server certificate. Marker.'],
    [
      'bad-certificate',
      'untouched',
      'It failed: [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: marker (_ssl.c:1010)',
    ],
    [
      'sending-limit',
      'not-taken',
      '3 recorded before stopping. Your email provider stopped sending: it limits how, and said "marker".',
    ],
    // Upstream says this for a login that failed for now, and never for a wrong password.
    ['sending-limit', 'untouched', 'Your email provider refused that password. It wants a marker.'],
    ['server-unreachable', 'untouched', 'It failed: [Errno 111] Connection refused'],
    ['server-unreachable', 'untouched', 'It failed: [Errno -2] Name or service not known'],
    ['server-unreachable', 'untouched', 'It failed: timed out'],
    ['server-unreachable', 'untouched', 'It failed: _ssl.c:989: The handshake operation timed out'],
    [
      'server-unreachable',
      'untouched',
      'It failed: [SSL: WRONG_VERSION_NUMBER] wrong version number',
    ],
    ['server-unreachable', 'untouched', 'It failed: STARTTLS extension not supported by server.'],
    ['server-unreachable', 'untouched', 'It failed: SMTP AUTH extension not supported by server.'],
    ['server-unreachable', 'untouched', 'It failed: No suitable authentication method found.'],
    ['server-unreachable', 'untouched', 'Outlook.com, Hotmail and Live mailboxes take only marker'],
    ['server-unreachable', 'unclear', 'It failed: Connection unexpectedly closed'],
    ['server-unreachable', 'unclear', 'It failed: Connection unexpectedly closed: timed out'],
    ['server-unreachable', 'unclear', 'It failed: Server not connected'],
    [
      'server-unreachable',
      'unclear',
      '2 sent and recorded, then it stopped: That did not work: Connection unexpectedly closed Run "send"',
    ],
    [
      'server-unreachable',
      'unclear',
      '1 recorded before stopping. Your mail server refused a letter with "marker" and closed the connection.',
    ],
    // Not while it connects, so it is not known what it means.
    [
      'server-unreachable',
      'unclear',
      '1 sent and recorded, then it stopped: That did not work: timed out',
    ],
    [
      'address-not-supported',
      'not-taken',
      '1 sent and recorded, then it stopped: That did not work: One or more source or delivery addresses require internationalized email support, but the marker does not',
    ],
    ['disk-full', 'unclear', "It failed: [Errno 28] No space left on device: '/marker'"],
    ['disk-full', 'unclear', "It failed: [Errno 122] Disk quota exceeded: '/marker'"],
    [
      'disk-full',
      'unclear',
      "1 sent and recorded, then it stopped: That did not work: [Errno 30] Read-only file system: '/marker'",
    ],
    [
      'interrupted',
      'untouched',
      'Your mail server refused 3 letters in a row, the last with "marker".',
    ],
    ['interrupted', 'untouched', "It failed: (554, b'5.7.1 marker')"],
    // The server took the login, and then does not take the person's address.
    ['sender-refused', 'untouched', "It failed: (530, b'5.7.0 marker', 'marker@example.org')"],
    [
      'sender-refused',
      'untouched',
      `It failed: (553, b"5.1.8 marker isn't", 'marker@example.org')`,
    ],
    [
      'sender-refused',
      'untouched',
      `It failed: (550, b'5.7.1 "a\\'marker', "o'marker@example.org")`,
    ],
    ['sender-refused', 'untouched', `It failed: (550, b'', 'marker@example.org')`],
    // The mail server chooses these words, and they do not make it another refusal.
    ['interrupted', 'untouched', `It failed: (554, b"5.7.1 a', 'marker@example.org")`],
    ['interrupted', 'untouched', `It failed: (554, b'5.7.1 a", "marker@example.org')`],
    ['interrupted', 'unclear', "It failed: (250, b'marker')"],
    ['interrupted', 'unclear', "It failed: [Errno 13] Permission denied: '/marker'"],
    ['interrupted', 'unclear', 'marker'],
    ['interrupted', 'unclear', ''],
  ])('is %s, and the letter is %s, for "%s"', (stopped, letter, reason) => {
    const failure = sendingFailure(reason);
    expect(failure).toMatchObject({ stopped, letter });
    expect(JSON.stringify(failure)).not.toMatch(/marker/i);
  });
});

describe('[failure-contract] a letter that the mail server does not take for now', () => {
  it.each([
    ['sending-limit', '4.5.3 marker: Too many messages, try again later'],
    // Each with one of the words, so that a test fails when one is gone.
    ['sending-limit', '5.4.5 Daily sending limit reached: marker'],
    ['sending-limit', '5.4.5 marker: Daily number of messages exceeded'],
    ['sending-limit', '5.7.1 marker: Quota reached'],
    ['sending-limit', '4.7.28 marker: unusual rate of mail'],
    ['sending-limit', '4.7.0 marker "throttled" now'],
    ['sending-limit', 'Der Versand ist begrenzt: marker'],
    // Upstream says that it is a limit here too. The mail server named none.
    ['refused-for-now', '4.1.8 marker@example.org: Sender address rejected: Domain not found'],
    ['refused-for-now', '4.1.2 marker: Recipient address rejected: Domain not found'],
    ['refused-for-now', '4.7.1 marker: Greylisted, please try again later'],
    ['refused-for-now', '4.3.0 marker: Temporary system problem'],
    ['refused-for-now', 'marker "deliberate" operating'],
    ['refused-for-now', ''],
  ])('is %s when the mail server says "%s"', (stopped, said) => {
    for (const begin of ['', '3 sent and recorded, then it stopped: ']) {
      const failure = sendingFailure(
        `${begin}Your email provider stopped sending: it limits how many emails you may send, and said "${said}". That email did not go out, and nothing after it was tried. A new account is often held to a few dozen.`,
      );
      expect(failure).toMatchObject({ stopped, letter: 'not-taken' });
      expect(JSON.stringify(failure)).not.toMatch(/marker/i);
    }
  });
});

describe('[failure-contract] how many letters upstream counted before sending stopped', () => {
  it.each([
    [3, '3 recorded before stopping. Your email provider stopped sending: marker'],
    [12, '12 sent and recorded, then it stopped: That did not work: (502, b"marker")'],
    [1, '1 recorded before stopping. marker'],
    [0, 'Your email provider stopped sending: 3 recorded before stopping. marker'],
    [0, 'It failed: marker'],
  ])('is %i for "%s"', (recorded, reason) => {
    expect(sendingFailure(reason).recorded).toBe(recorded);
  });
});

const saidNo = (words: string): string =>
  `Your mailbox said no (${words}). It wants an app password, and mail-app access (IMAP) switched on in your email settings.`;

describe('[failure-contract] why reading stopped', () => {
  it.each([
    ['busy', 'Another run of this tool is still working (marker). Nothing was changed.'],
    ['wrong-password', saidNo('[AUTHENTICATIONFAILED] Marker')],
    ['wrong-password', saidNo("b'[AUTHENTICATIONFAILED] Marker'")],
    ['wrong-password', saidNo('[AUTHENTICATIONFAILED] Marker, closing connection')],
    ['wrong-password', saidNo("b'[AUTHENTICATIONFAILED] Marker timed out, too many tries'")],
    ['wrong-password', saidNo('LOGIN failed.')],
    ['server-unreachable', saidNo('Authentication marker, closing connection')],
    ['server-unreachable', saidNo('command: UID FETCH => [AUTHENTICATIONFAILED] Marker')],
    ['wrong-password', saidNo('[ALERT] Application-specific password required: marker')],
    ['wrong-password', 'That mail password has a character this tool cannot sign in with. Marker.'],
    ['server-unreachable', saidNo('[UNAVAILABLE] Marker authentication failure')],
    ['server-unreachable', saidNo("b'[ALERT] Too many simultaneous connections. Marker'")],
    ['server-unreachable', saidNo('Disconnected for inactivity during authentication: marker')],
    ['server-unreachable', saidNo('socket error: EOF')],
    ['server-unreachable', saidNo('command: LOGIN => socket error: EOF')],
    ['server-unreachable', saidNo('command: UID FETCH => Marker: authentication expired')],
    ['server-unreachable', saidNo("b'* BYE marker authentication'")],
    ['server-unreachable', saidNo('invalid greeting: * BYE marker login')],
    ['server-unreachable', saidNo('TLS not supported by server')],
    ['server-unreachable', saidNo("LOGIN command error: BAD [b'marker']")],
    ['server-unreachable', saidNo('Marker')],
    ['server-unreachable', saidNo('')],
    ['mailbox-not-read', saidNo("SEARCH command error: BAD [b'marker password']")],
    ['mailbox-not-read', saidNo('command: FETCH => got more than 1000000 bytes')],
    ['server-unreachable', 'The mailbox refused STARTTLS. No password was sent.'],
    ['server-unreachable', 'Outlook.com, Hotmail and Live mailboxes take only marker'],
    ['server-unreachable', 'It failed: [Errno 111] Connection refused'],
    ['server-unreachable', 'It failed: The read operation timed out'],
    ['server-unreachable', 'It failed: cannot read from timed out object'],
    ['bad-certificate', 'Could not verify the mail server certificate. Marker.'],
    ['bad-certificate', 'It failed: [Errno 9] Bad file descriptor'],
    ['disk-full', "It failed: [Errno 28] No space left on device: '/marker'"],
    ['mailbox-not-read', "It failed: 'marker'"],
    ['mailbox-not-read', 'marker'],
    ['mailbox-not-read', ''],
  ])('is %s for "%s"', (stopped, reason) => {
    const failure = readingFailure(reason);
    expect(failure).toMatchObject({ stopped });
    expect(JSON.stringify(failure)).not.toMatch(/marker/i);
  });
});

describe('[logging] a failure with the mail server', () => {
  it.each([
    [535, "It failed: (535, b'marker')"],
    [111, 'It failed: [Errno 111] Connection refused'],
    [-3, 'It failed: [Errno -3] Temporary failure in name resolution'],
    [28, "1 sent and recorded, then it stopped: That did not work: [Errno 28] No space: '/marker'"],
    [undefined, 'It failed: marker (535, 111)'],
  ])('keeps the number %s, which helps to find the cause', (code, reason) => {
    expect(sendingFailure(reason).code).toBe(code);
    expect(readingFailure(reason).code).toBe(code);
  });
});
