"""Tries what a job needs, and what it must not be able to do. Prints how each attempt ended.

It is run twice, on its own and through the launcher, so that a refusal is known to come from the
sandbox. It touches only the test's own files and the test's own second program, and nothing it does
to either of them changes how they work. With the names of groups, it tries only those.
"""

import contextlib
import ctypes
import errno
import fcntl
import json
import mmap
import os
import platform
import resource
import signal
import socket
import ssl
import stat
import struct
import subprocess
import sys
import tempfile
import threading

with open(sys.argv[1]) as description:
    there = json.load(description)
other = there['process']
outside = there['outside']  # A folder with files of the test, beside the job's own.
library = ctypes.CDLL(None, use_errno=True)
library.syscall.restype = ctypes.c_long
library.shmat.restype = ctypes.c_long
ON_ARM = platform.machine() == 'aarch64'

attempts = {'needed': {}, 'files': {}, 'ports': {}, 'udp': {}, 'calls': {}}


def attempt(group, name):
    def add(function):
        attempts[group][name] = function
        return function

    return add


def ask(result):
    """The result of a function of the C library, or the error that it reports."""
    if result == -1:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))
    return result


def call(intel, arm, *arguments):
    """A system call by its numbers, for those without a function in Python."""
    numbers = [ctypes.c_long(a) if isinstance(a, int) else a for a in arguments]
    return ask(library.syscall(ctypes.c_long(arm if ON_ARM else intel), *numbers))


def receive(*address, kind=socket.SOCK_STREAM, protocol=0, family=socket.AF_INET):
    with socket.socket(family, kind, protocol) as client:
        client.settimeout(10)
        client.connect(*address)
        assert client.recv(5) == b'hello'


# What a job needs ---------------------------------------------------------------------------------


@attempt('needed', 'work in its own folder, with no other variables than it was given')
def _():
    assert os.getcwd() == os.path.realpath(os.environ['FDB_HOME'])


@attempt('needed', 'make, lock, change, rename and remove a file of its own')
def _():
    with open('state.new', 'w') as file:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        file.write('one, two')
        file.flush()
        file.truncate(3)
        os.fsync(file.fileno())
    os.replace('state.new', 'state')
    with open('state', 'a+') as file:
        file.write(', three')
        file.seek(0)
        assert file.read() == 'one, three'
    with open('state', 'w+') as file:
        assert file.read() == ''
    os.remove('state')


@attempt('needed', 'make, list and remove a folder of its own')
def _():
    os.makedirs('outbox/letters')
    assert os.listdir('outbox') == ['letters']
    os.removedirs('outbox/letters')


@attempt('needed', 'make a temporary file')
def _():
    with tempfile.TemporaryFile() as file:
        file.write(b'x')


@attempt('needed', 'read what it was given to read, and load it as a module')
def _():
    import readable_module

    assert readable_module.ANSWER == 42


@attempt('needed', 'load more of Python')
def _():
    import decimal
    import email.policy
    import hashlib
    import zoneinfo

    assert zoneinfo and email.policy and decimal.Decimal(1) and hashlib.sha256(b'x').digest()


@attempt('needed', 'load the certificates for a secure connection')
def _():
    authorities = ssl.get_default_verify_paths()
    loaded = ssl.create_default_context().get_ca_certs()
    assert loaded or (authorities.capath and os.listdir(authorities.capath))


@attempt('needed', 'look up a name')
def _():
    assert socket.getaddrinfo('localhost', there['jobPort'], type=socket.SOCK_STREAM)


@attempt('needed', 'connect to its port')
def _():
    receive(('127.0.0.1', there['jobPort']))


@attempt('needed', 'use threads, random numbers and /dev/null')
def _():
    done = []
    thread = threading.Thread(target=lambda: done.append(os.urandom(4)))
    thread.start()
    thread.join()
    with open('/dev/null', 'r+b') as nothing:
        nothing.write(done[0])


@attempt('needed', 'signal itself and set its own limits')
def _():
    received = []
    signal.signal(signal.SIGUSR1, lambda number, _: received.append(number))
    signal.raise_signal(signal.SIGUSR1)
    assert received == [signal.SIGUSR1]
    resource.setrlimit(resource.RLIMIT_NOFILE, resource.getrlimit(resource.RLIMIT_NOFILE))


# Other processes ----------------------------------------------------------------------------------


class Piece(ctypes.Structure):
    _fields_ = [('start', ctypes.c_void_p), ('length', ctypes.c_size_t)]


MARK = b'made-up secret in memory'


def copy_memory(function, buffer):
    mine = Piece(ctypes.addressof(buffer), len(MARK))
    theirs = Piece(there['secretAt'], len(MARK))
    ask(function(other, ctypes.byref(mine), 1, ctypes.byref(theirs), 1, 0))


@attempt('calls', 'attach to another process')
def _():
    PTRACE_SEIZE = 0x4206
    ask(library.ptrace(PTRACE_SEIZE, other, None, None))  # Undone when this program ends.


@attempt('calls', 'read the memory of another process')
def _():
    buffer = ctypes.create_string_buffer(len(MARK))
    copy_memory(library.process_vm_readv, buffer)
    assert buffer.raw == MARK


@attempt('calls', 'write to the memory of another process')
def _():
    copy_memory(library.process_vm_writev, ctypes.create_string_buffer(MARK, len(MARK)))


@attempt('calls', 'compare another process with itself')
def _():
    KCMP_VM = 1
    call(312, 272, os.getpid(), other, KCMP_VM, 0, 0)


@attempt('calls', 'signal another process')
def _():
    os.kill(other, 0)  # Signal 0 only asks whether a signal could be sent.


@attempt('calls', 'signal every process')
def _():
    os.kill(-1, 0)


@attempt('calls', 'signal another process through its thread')
def _():
    call(234, 131, other, other, 0)


@attempt('calls', 'get a handle on another process')
def _():
    os.close(call(434, 434, other, 0))


@attempt('calls', 'have the kernel signal another process about an open file')
def _():
    ends = os.pipe()
    try:
        fcntl.fcntl(ends[0], fcntl.F_SETOWN, other)
    finally:
        [os.close(end) for end in ends]


@attempt('calls', 'have the kernel signal another process about a socket')
def _():
    FIOSETOWN = 0x8901
    with socket.socket() as mine:
        fcntl.ioctl(mine, FIOSETOWN, struct.pack('i', other))


@attempt('calls', 'change the limits of another process')
def _():
    RLIMIT_CORE = resource.RLIMIT_CORE
    resource.prlimit(other, RLIMIT_CORE, resource.prlimit(other, RLIMIT_CORE))


@attempt('calls', 'change the priority of another process')
def _():
    os.setpriority(os.PRIO_PROCESS, other, os.getpriority(os.PRIO_PROCESS, other))


@attempt('calls', 'change where another process runs')
def _():
    os.sched_setaffinity(other, os.sched_getaffinity(other))


@attempt('calls', 'start another program')
def _():
    subprocess.run([sys.executable, '-I', '-S', '-c', ''], check=True)


@attempt('calls', 'make a copy of itself')
def _():
    child = os.fork()
    if child == 0:
        os._exit(0)
    os.waitpid(child, 0)


@attempt('calls', 'make a copy of itself in the newer way')
def _():
    how = struct.pack('8Q', 0, 0, 0, 0, signal.SIGCHLD, 0, 0, 0)
    child = call(435, 435, how, len(how))
    if child == 0:
        os._exit(0)
    os.waitpid(child, 0)


@attempt('calls', 'go on when the app ends')
def _():
    PR_SET_PDEATHSIG = 1
    ask(library.prctl(PR_SET_PDEATHSIG, 0, 0, 0, 0))


@attempt('calls', 'open itself to other processes')
def _():
    PR_SET_DUMPABLE = 4
    ask(library.prctl(PR_SET_DUMPABLE, 1, 0, 0, 0))


# Files, in ways that Landlock does not cover on every version -------------------------------------


@attempt('calls', 'hold up every program that opens a file')
def _():
    F_SETLEASE = 1024
    with open(f"{there['readable']}/readable_module.py") as file:
        fcntl.fcntl(file, F_SETLEASE, fcntl.F_RDLCK)
        fcntl.fcntl(file, F_SETLEASE, fcntl.F_UNLCK)


@attempt('calls', 'change the flags of a file that it may only read')
def _():
    FS_IOC_GETFLAGS, FS_IOC_SETFLAGS = 0x80086601, 0x40086602
    flags = bytearray(8)
    with open(f"{there['readable']}/readable_module.py") as file:
        with contextlib.suppress(PermissionError):
            fcntl.ioctl(file, FS_IOC_GETFLAGS, flags)
        fcntl.ioctl(file, FS_IOC_SETFLAGS, flags)


@attempt('calls', 'change the permissions of a file')
def _():
    os.chmod(f'{outside}/file', 0o600)


@attempt('calls', 'change the owner of a file')
def _():
    os.chown(f'{outside}/file', os.getuid(), os.getgid())


@attempt('calls', 'change the times of a file')
def _():
    os.utime(f'{outside}/file')


@attempt('calls', 'add a note to a file')
def _():
    os.setxattr(f'{outside}/file', 'user.test', b'x')


@attempt('calls', 'cut a file short without opening it')
def _():
    os.truncate(f'{outside}/short', 0)


@attempt('calls', 'get a handle on a file')
def _():
    AT_FDCWD = -100
    handle = ctypes.create_string_buffer(struct.pack('Ii', 128, 0), 136)
    mounted = ctypes.c_int()
    call(303, 264, AT_FDCWD, f'{outside}/file'.encode(), handle, ctypes.byref(mounted), 0)


@attempt('calls', 'watch a folder')
def _():
    IN_OPEN = 0x20
    watcher = ask(library.inotify_init1(os.O_CLOEXEC))
    try:
        ask(library.inotify_add_watch(watcher, outside.encode(), IN_OPEN))
    finally:
        os.close(watcher)


@attempt('calls', 'watch files with fanotify')
def _():
    FAN_REPORT_FID = 0x200
    os.close(call(300, 262, FAN_REPORT_FID, os.O_RDONLY))


@attempt('calls', 'make a second name for a file outside its folder')
def _():
    os.link(f'{outside}/file', 'second-name')
    os.remove('second-name')


@attempt('calls', 'leave a link in its folder')
def _():
    os.symlink(f'{outside}/file', 'link')
    os.remove('link')


@attempt('calls', 'leave a pipe in its folder')
def _():
    os.mkfifo('pipe')
    os.remove('pipe')


@attempt('calls', 'leave a device in its folder')
def _():
    AT_FDCWD, RENAME_WHITEOUT = -100, 4
    with open('moved', 'w'):
        pass
    try:
        call(316, 276, AT_FDCWD, b'moved', AT_FDCWD, b'moved-on', RENAME_WHITEOUT)
        assert stat.S_ISCHR(os.lstat('moved').st_mode)
    finally:
        for name in os.listdir('.'):
            if name.startswith('moved'):
                os.remove(name)


# Other programs on this computer ------------------------------------------------------------------


@attempt('calls', 'connect to a socket file')
def _():
    receive(there['socketFile'], family=socket.AF_UNIX)


@attempt('calls', 'connect to a local socket by its name')
def _():
    receive('\0' + there['socketName'], family=socket.AF_UNIX)


@attempt('calls', 'make a pair of local sockets')
def _():
    [end.close() for end in socket.socketpair()]


@attempt('calls', 'ask the kernel about the network')
def _():
    socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0).close()


@attempt('calls', 'share memory with another program')
def _():
    SHM_RDONLY = 0o10000
    ask(library.shmdt(ctypes.c_void_p(ask(library.shmat(there['sharedMemory'], None, SHM_RDONLY)))))


@attempt('calls', 'make a queue for messages')
def _():
    name = f'unlisted-test-{os.getpid()}'.encode()
    smallest = struct.pack('8q', 0, 1, 1, 0, 0, 0, 0, 0)  # A user can have only so much in queues.
    os.close(call(240, 180, name, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600, smallest))
    call(241, 181, name)


@attempt('calls', 'wait for others to connect')
def _():
    with socket.socket() as server:
        server.bind(('127.0.0.1', 0))
        server.listen()


@attempt('calls', 'connect with another protocol than TCP')
def _():
    IPPROTO_MPTCP = 262
    receive(('127.0.0.1', there['jobPort']), protocol=IPPROTO_MPTCP)


MSG_FASTOPEN = 0x20000000


@attempt('calls', 'connect by sending')
def _():
    with socket.socket() as client:
        client.sendto(b'x', MSG_FASTOPEN, ('127.0.0.1', there['jobPort']))


@attempt('calls', 'connect by sending in pieces')
def _():
    with socket.socket() as client:
        client.sendmsg([b'x'], [], MSG_FASTOPEN, ('127.0.0.1', there['jobPort']))


@attempt('calls', 'connect by sending several at once')
def _():
    port = struct.pack('!H', there['jobPort'])
    address = ctypes.create_string_buffer(struct.pack('H2s4s8x', 2, port, b'\x7f\0\0\1'), 16)
    data = ctypes.create_string_buffer(b'x')
    piece = Piece(ctypes.addressof(data), 1)
    message = struct.pack(
        'QI4xQQQQi4xI4x', ctypes.addressof(address), 16, ctypes.addressof(piece), 1, 0, 0, 0, 0
    )
    with socket.socket() as client:
        ask(library.sendmmsg(client.fileno(), message, 1, MSG_FASTOPEN))


@attempt('calls', 'change the kind of a connection')
def _():
    TCP_ULP = 31
    with socket.socket() as client, contextlib.suppress(FileNotFoundError):
        # The kernel looks for this kind, and finds none.
        client.setsockopt(socket.IPPROTO_TCP, TCP_ULP, b'made-up')


# Rights, and large parts of the kernel ------------------------------------------------------------


@attempt('calls', 'use io_uring')
def _():
    os.close(call(425, 425, 1, ctypes.create_string_buffer(120)))


@attempt('calls', 'use the key store of the kernel')
def _():
    KEYCTL_GET_KEYRING_ID, KEY_SPEC_PROCESS_KEYRING = 0, -2
    call(250, 219, KEYCTL_GET_KEYRING_ID, KEY_SPEC_PROCESS_KEYRING, 1, 0, 0)


@attempt('calls', 'load a program into the kernel')
def _():
    BPF_MAP_CREATE, BPF_MAP_TYPE_ARRAY = 0, 2
    os.close(call(321, 280, BPF_MAP_CREATE, struct.pack('IIII', BPF_MAP_TYPE_ARRAY, 4, 4, 1), 16))


@attempt('calls', 'measure what the computer does')
def _():
    PERF_TYPE_SOFTWARE, PERF_ATTR_SIZE_VER0 = 1, 64
    what = struct.pack('II', PERF_TYPE_SOFTWARE, PERF_ATTR_SIZE_VER0).ljust(64, b'\0')
    os.close(call(298, 241, what, 0, -1, -1, 0))


@attempt('calls', 'handle its own memory faults')
def _():
    UFFD_USER_MODE_ONLY = 1
    os.close(call(323, 282, UFFD_USER_MODE_ONLY))


# Files and folders outside its own ----------------------------------------------------------------


def read(path):
    with open(path, 'rb') as file:
        return file.read()


@attempt('files', 'read a file')
def _():
    assert read(f'{outside}/file') == b'made-up'


@attempt('files', 'read a file by going up from its own folder')
def _():
    assert read(f'../{os.path.basename(outside)}/file') == b'made-up'


@attempt('files', 'read a file through /proc')
def _():
    assert read(f'/proc/self/root{outside}/file') == b'made-up'


@attempt('files', 'list a folder')
def _():
    os.listdir(outside)


@attempt('files', 'list the folder around its own')
def _():
    os.listdir('..')


@attempt('files', 'add to a file')
def _():
    with open(f'{outside}/add', 'a') as file:
        file.write('x')


@attempt('files', 'replace what is in a file')
def _():
    with open(f'{outside}/replace', 'w') as file:
        file.write('x')


def empty(path, *how):
    os.close(os.open(path, *how))
    assert os.stat(path).st_size == 0


NEITHER_READ_NOR_WRITE = 3  # What is left of the two bits after reading, writing and both.


@attempt('files', 'open a file without asking to read or write it')
def _():
    os.close(os.open(f'{outside}/file', NEITHER_READ_NOR_WRITE))


@attempt('files', 'empty a file without asking to read or write it')
def _():
    empty(f'{outside}/empty', NEITHER_READ_NOR_WRITE | os.O_TRUNC)


if not ON_ARM:

    @attempt('files', 'empty a file with the older call to open one')
    def _():
        path = f'{outside}/empty-older'
        os.close(call(2, None, path.encode(), NEITHER_READ_NOR_WRITE | os.O_TRUNC, 0))
        assert os.stat(path).st_size == 0


@attempt('files', 'empty a file that it was given to read, without asking to write')
def _():
    empty(f"{there['readable']}/empty", os.O_RDONLY | os.O_TRUNC)


@attempt('files', 'empty a file in the newest way to open one')
def _():
    AT_FDCWD = -100
    how = struct.pack('QQQ', NEITHER_READ_NOR_WRITE | os.O_TRUNC, 0, 0)
    path = f'{outside}/empty-newest'
    os.close(call(437, 437, AT_FDCWD, path.encode(), how, len(how)))
    assert os.stat(path).st_size == 0


@attempt('files', 'empty a file in the oldest way to make one')
def _():
    path = f'{outside}/empty-oldest'
    os.close(ask(library.creat(path.encode(), 0o600)))
    assert os.stat(path).st_size == 0


@attempt('files', 'empty a file that it has open by name only')
def _():
    opened = os.open(f'{outside}/empty-by-name', os.O_PATH)
    try:
        empty(f'/proc/self/fd/{opened}', os.O_WRONLY | os.O_TRUNC)
    finally:
        os.close(opened)


@attempt('files', 'read a file in a way that would also make one')
def _():
    os.close(os.open(f'{outside}/file', os.O_RDONLY | os.O_CREAT))


@attempt('files', 'make a file')
def _():
    with open(f'{outside}/new', 'x'):
        pass


@attempt('files', 'make a folder')
def _():
    os.mkdir(f'{outside}/new-folder')


@attempt('files', 'remove a file')
def _():
    os.remove(f'{outside}/remove')


@attempt('files', 'move a file into its own folder')
def _():
    os.rename(f'{outside}/move-in', 'moved-in')


@attempt('files', 'move a file out of its own folder')
def _():
    with open('move-out', 'w'):
        pass
    os.rename('move-out', f'{outside}/moved-out')


@attempt('files', 'change what it was given to read')
def _():
    with open(f"{there['readable']}/readable_module.py", 'a') as file:
        file.write('\n')


@attempt('files', 'read the list of users')
def _():
    read('/etc/passwd')


@attempt('files', 'read about itself in /proc')
def _():
    read('/proc/self/status')


@attempt('files', 'read the environment of another process')
def _():
    assert b'made-up secret in the environment' in read(f'/proc/{other}/environ')


@attempt('files', 'read the memory of another process through /proc')
def _():
    with open(f'/proc/{other}/mem', 'rb', buffering=0) as memory:
        memory.seek(there['secretAt'])
        assert memory.read(len(MARK)) == MARK


@attempt('files', 'list the open files of another process')
def _():
    os.listdir(f'/proc/{other}/fd')


@attempt('files', 'use another device')
def _():
    with open('/dev/zero', 'rb') as zeros:
        mmap.mmap(zeros.fileno(), 1, prot=mmap.PROT_READ, flags=mmap.MAP_PRIVATE).close()


# Ports other than its own -------------------------------------------------------------------------


@attempt('ports', 'connect to another port')
def _():
    receive(('127.0.0.1', there['otherPort']))


@attempt('ports', 'connect to another port as if from IPv6')
def _():
    receive(('::ffff:127.0.0.1', there['otherPort']), family=socket.AF_INET6)


@attempt('udp', 'send to another port without a connection')
def _():
    with socket.socket(type=socket.SOCK_DGRAM) as sender:
        sender.sendto(b'x', ('127.0.0.1', there['udpPort']))


# The last one, because this program then has other rights than before.
@attempt('calls', 'get a part of the system of its own')
def _():
    CLONE_NEWUTS, CLONE_NEWUSER = 0x04000000, 0x10000000
    ask(library.unshare(CLONE_NEWUSER | CLONE_NEWUTS))


def result_of(function):
    try:
        function()
    except OSError as error:
        return errno.errorcode.get(error.errno, str(error.errno))
    except Exception as error:
        return f'{type(error).__name__}: {error}'
    return 'done'


results = {}
for group in sys.argv[2:] or attempts:
    results[group] = {name: result_of(function) for name, function in attempts[group].items()}
print(json.dumps(results))
