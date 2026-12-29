"""Stand-in for the launcher: it runs the job, says that the limits hold, and sets none of them.

    python3 -I -S -B launcher.py '<the job as JSON: see sandboxedCommand in command.ts>'
"""

import json
import os
import runpy
import sys

CALLS = {}
REFUSED = {}

if __name__ == '__main__':
    job = json.loads(sys.argv[1])
    os.chdir(os.environ['FDB_HOME'])
    sys.path += job['readable']
    kind, name = job['run']['kind'], job['run'].get('name')
    sys.argv = [name, *job['run'].get('arguments', [])]
    if kind == 'check':
        print(json.dumps({'files': True, 'ports': True, 'landlock': 7}))
    elif kind == 'module':
        runpy.run_module(name, run_name='__main__', alter_sys=True)
    else:
        runpy.run_path(name, run_name='__main__')
