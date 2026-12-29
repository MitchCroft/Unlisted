"""Another program on the same computer, for the tests of the sandbox. Everything in it is made up.

It keeps a secret in its environment and in its memory, listens in the usual ways, and says on its
output where all of this is. It ends when its input is closed, and leaves nothing behind.
"""

import ctypes
import json
import os
import socket
import sys
import threading

folder = sys.argv[1]
library = ctypes.CDLL(None, use_errno=True)

# Some systems let only the program that started a process look into it. This one allows it to all,
# so that what the tests see comes from the sandbox.
PR_SET_PTRACER, PR_SET_PTRACER_ANY = 0x59616D61, -1
library.prctl(PR_SET_PTRACER, ctypes.c_long(PR_SET_PTRACER_ANY), 0, 0, 0)

secret = ctypes.create_string_buffer(b'made-up secret in memory')

IPC_PRIVATE, IPC_RMID = 0, 0
library.shmat.restype = ctypes.c_void_p
shared = library.shmget(IPC_PRIVATE, 64, 0o600)
library.shmat(shared, None, 0)
library.shmctl(shared, IPC_RMID, None)  # It now goes away with the last process that uses it.


def listen(family, address):
    server = socket.socket(family)
    server.bind(address)
    server.listen()

    def answer():
        while True:
            client, _ = server.accept()
            with client:
                client.sendall(b'hello')

    threading.Thread(target=answer, daemon=True).start()
    return server.getsockname()


names = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
names.bind(('127.0.0.1', 0))

print(
    json.dumps(
        {
            'process': os.getpid(),
            'secretAt': ctypes.addressof(secret),
            'sharedMemory': shared,
            'jobPort': listen(socket.AF_INET, ('127.0.0.1', 0))[1],
            'otherPort': listen(socket.AF_INET, ('127.0.0.1', 0))[1],
            'udpPort': names.getsockname()[1],
            'socketFile': listen(socket.AF_UNIX, f'{folder}/socket'),
            # The kernel picks a name that nobody uses. It starts with a zero byte.
            'socketName': listen(socket.AF_UNIX, '')[1:].decode(),
        }
    ),
    flush=True,
)
sys.stdin.read()
