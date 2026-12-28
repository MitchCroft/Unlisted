"""Run an upstream CLI command with all non-loopback network use blocked and logged (nothing leaves this machine).
Usage: traced.py SRC argv..."""
import http.client, socket, sys
src = sys.argv[1]; sys.path.insert(0, src)
seen = []
def note(kind, host, port=None): seen.append('%s %s%s' % (kind, host, ':%s' % port if port else ''))
_init = http.client.HTTPConnection.__init__
def init(self, host, port=None, *a, **k):
    note('http', host, port); return _init(self, host, port, *a, **k)
http.client.HTTPConnection.__init__ = init
_tun = http.client.HTTPConnection.set_tunnel
def tun(self, host, port=None, headers=None):
    note('tunnel', host, port); return _tun(self, host, port, headers)
http.client.HTTPConnection.set_tunnel = tun
_cc = socket.create_connection
def cc(address, *a, **k):
    host = address[0]
    if host in ('localhost', '127.0.0.1', '::1'):
        return _cc(address, *a, **k)
    note('socket', host, address[1]); raise OSError('blocked by traced.py: ' + str(host))
socket.create_connection = cc
from fuck_data_brokers import main
try:
    code = main(sys.argv[2:])
except SystemExit as e:
    code = e.code
sys.stdout.flush()
print('\n[traced] exit', code, 'targets:', sorted(set(seen)), file=sys.stderr)
