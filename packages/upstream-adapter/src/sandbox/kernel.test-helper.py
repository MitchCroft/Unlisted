"""Starts a program on what looks like another kernel, for the tests of the sandbox.

    python3 -I kernel.test-helper.py '<which calls get which answer, as JSON>' program argument...

    {"answers": [{"call": "capset", "answer": 1}], "landlock": 3}

`answers` are for system calls that the kernel should not carry out. The answer is the number of an
error, or 0 for "done" although nothing was. With `argument`, a pair of position and value, only
calls that have it are answered. `landlock` is the version that the kernel should claim to have.
Only this process and the program are affected.
"""

import contextlib
import ctypes
import fcntl
import json
import os
import select
import signal
import socket
import struct
import sys

CALLS = {  # (Intel and AMD, ARM)
    'capget': (125, 90),
    'capset': (126, 91),
    'landlock_add_rule': (445, 445),
    'landlock_create_ruleset': (444, 444),
    'landlock_restrict_self': (446, 446),
    'not reviewed yet': (471, 471),
    'prctl': (157, 167),
    'setsid': (112, 157),
}
column = 1 if os.uname().machine == 'aarch64' else 0
wanted, program = json.loads(sys.argv[1]), sys.argv[2:]
library = ctypes.CDLL(None, use_errno=True)

LOAD, IF_EQUAL, ANSWER = 0x20, 0x15, 0x06
ALLOW, FAIL_WITH, ASK_SUPERVISOR = 0x7FFF0000, 0x00050000, 0x7FC00000
PR_SET_NO_NEW_PRIVS, SECCOMP = 38, (317, 277)[column]
SET_FILTER, WITH_SUPERVISOR = 1, 8


def set_filter(lines, flags):
    code = ctypes.create_string_buffer(b''.join(struct.pack('HBBI', *line) for line in lines))
    pointer = struct.pack('HxxxxxxQ', len(lines), ctypes.addressof(code))
    result = library.syscall(SECCOMP, SET_FILTER, flags, pointer)
    if result == -1:
        sys.exit(f'the other kernel could not be set up: {os.strerror(ctypes.get_errno())}')
    return result


library.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)

if 'landlock' in wanted:
    # The kernel asks a copy of this process what to answer when the program asks for the version of
    # Landlock. The program itself stays in the process that the test started.
    ours, theirs = socket.socketpair()
    if os.fork() == 0:
        theirs.close()
        _, [questions], _, _ = socket.recv_fds(ours, 1, 1)
        for stream in range(3):
            os.close(stream)  # The test waits until nobody can write to these any more.
        signal.alarm(120)  # In case something below waits for a program that is no longer there.
        RECEIVE, SEND, CARRY_ON = 0xC0502100, 0xC0182101, 1
        poll = select.poll()
        poll.register(questions, select.POLLIN)
        while not poll.poll()[0][1] & select.POLLHUP:  # Until the program has ended.
            question = bytearray(80)
            with contextlib.suppress(OSError):  # It can also end before it gets its answer.
                fcntl.ioctl(questions, RECEIVE, question)
                number, first, second, third = struct.unpack_from('Q24x3Q', question)
                # The question about the version has no description of limits, and flag 1.
                asks = (first, second, third) == (0, 0, 1)
                answer = (wanted['landlock'], 0, 0) if asks else (0, 0, CARRY_ON)
                fcntl.ioctl(questions, SEND, struct.pack('QqiI', number, *answer))
        os._exit(0)
    ours.close()
    number = CALLS['landlock_create_ruleset'][column]
    ask = [(LOAD, 0, 0, 0), (IF_EQUAL, 0, 1, number), (ANSWER, 0, 0, ASK_SUPERVISOR)]
    questions = set_filter([*ask, (ANSWER, 0, 0, ALLOW)], WITH_SUPERVISOR)
    socket.send_fds(theirs, [b'x'], [questions])
    theirs.close()

for answer in wanted.get('answers', []):
    lines = []
    if 'argument' in answer:
        position, value = answer['argument']
        lines += [(LOAD, 0, 0, 16 + 8 * position), (IF_EQUAL, 0, 1, value)]
    lines += [(ANSWER, 0, 0, FAIL_WITH | answer['answer'])]
    number = CALLS[answer['call']][column]
    lines = [(LOAD, 0, 0, 0), (IF_EQUAL, 0, len(lines), number), *lines, (ANSWER, 0, 0, ALLOW)]
    set_filter(lines, 0)

os.execv(program[0], program)
