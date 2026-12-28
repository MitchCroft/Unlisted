"""Drive the upstream MCP server over stdio for a list of (tool, args) calls. Usage: mcp_call.py SRC HOME calls.json"""
import json, os, subprocess, sys
src, home, calls = sys.argv[1], sys.argv[2], json.load(open(sys.argv[3]))
env = {k: v for k, v in os.environ.items() if not k.startswith('FDB_')}
env.update(FDB_HOME=home, PYTHONPATH=src)
env.update(json.loads(os.environ.get('EXTRA_ENV', '{}')))
p = subprocess.Popen([sys.executable, '-I', os.environ.get('LAUNCHER') or (src + '/../fuck_data_brokers.py'), 'mcp'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, text=True)
def rpc(i, method, params=None):
    p.stdin.write(json.dumps({'jsonrpc': '2.0', 'id': i, 'method': method, 'params': params or {}}) + '\n'); p.stdin.flush()
    return json.loads(p.stdout.readline())
print(json.dumps(rpc(1, 'initialize', {'protocolVersion': '2024-11-05', 'capabilities': {}, 'clientInfo': {'name': 't', 'version': '0'}}))[:400])
for n, (tool, args) in enumerate(calls, 2):
    r = rpc(n, 'tools/call', {'name': tool, 'arguments': args})
    text = r.get('result', {}).get('content', [{}])[0].get('text', json.dumps(r))
    print('###', tool, 'isError=', r.get('result', {}).get('isError'))
    print(text[:int(os.environ.get('MAXCHARS', '1500'))])
p.stdin.close(); p.wait(timeout=20)
print('exit', p.returncode, 'stderr:', p.stderr.read()[:500])
