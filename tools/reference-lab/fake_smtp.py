"""Fake SMTP (STARTTLS, any login) saving each message under OUT as a numbered .eml; refuses RCPT matching REFUSE_RCPT (550) and
returns 452 for mail whose Subject contains LIMIT_SUBJECT. Usage: CERT_FILE=cert.pem KEY_FILE=key.pem fake_smtp.py PORT OUT (make a self-signed certificate with openssl)"""
import asyncio, os, ssl, sys, time
from aiosmtpd.controller import Controller
from aiosmtpd.smtp import AuthResult, LoginPassword
port, out = int(sys.argv[1]), sys.argv[2]; os.makedirs(out, exist_ok=True)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(os.environ['CERT_FILE'], os.environ['KEY_FILE'])
REFUSE = os.environ.get('REFUSE_RCPT', '\0'); LIMIT = os.environ.get('LIMIT_SUBJECT', '\0')
n = [0]
class H:
    async def handle_RCPT(self, server, session, envelope, address, rcpt_options):
        if REFUSE in address: return '550 5.1.1 No such user here'
        envelope.rcpt_tos.append(address); return '250 OK'
    async def handle_DATA(self, server, session, envelope):
        text = envelope.content.decode('utf-8', 'replace')
        if LIMIT in text: return '452 4.5.3 Too many messages, try again later'
        n[0] += 1
        open(os.path.join(out, '%03d.eml' % n[0]), 'w').write('X-Envelope-To: %s\nX-Envelope-From: %s\n%s' % (','.join(envelope.rcpt_tos), envelope.mail_from, text))
        return '250 OK'
def auth(server, session, envelope, mechanism, data): return AuthResult(success=True)
c = Controller(H(), hostname='127.0.0.1', port=port, tls_context=ctx, require_starttls=True, auth_require_tls=True, authenticator=auth, auth_required=True, ready_timeout=20)
c.start(); print('smtp ready', port, flush=True)
while True: time.sleep(3600)
