"""Limits what this process can do, checks that the limits hold, and only then runs upstream in it.

    python3 -I -S -B launcher.py '<the job as JSON: see sandboxedCommand in command.ts>'

Two parts of the Linux kernel do the work, and neither can be switched off again by the process:

- Landlock is a list of what the job may use. It covers files, and network ports on newer kernels.
  Whatever is not on the list is refused.
- A filter for system calls is a list of what the job may not do. It covers what Landlock does not,
  such as other processes, permissions and local sockets.

Why each is needed, and what they do not cover: docs/architecture/decisions/0009-job-sandbox.md.

If anything goes wrong, this process ends with one of the two exit codes below, and nothing of the
job has run. Until the limits hold, only Python's standard library can be loaded. The messages go to
the error output and name no path, because the path of a job's folder says whose it is.
"""

import os
import sys

# Exit codes, which command.ts repeats. Python and upstream use neither, but a job could.
NO_SUPPORT = 100  # This system lacks something that the limits need. An operator can change that.
NOT_SAFE = 101  # The limits could not be set or do not hold, or the launcher was started wrongly.


def say(message):
    """Every line of the launcher begins like this, and refusal.ts has all of them."""
    os.write(2, f'sandbox: {message}\n'.encode())


try:
    import contextlib
    import ctypes
    import errno
    import fcntl
    import ipaddress
    import json
    import re
    import resource
    import runpy
    import signal
    import socket
    import ssl
    import stat
    import struct
    import tempfile
    import threading
    import time
except ImportError:
    # Such as the package python3-minimal of Debian, which has no ctypes.
    say('this Python lacks a module that the launcher needs')
    os._exit(NOT_SAFE)

# The oldest version of Landlock that counts as protection. Version 1 (Linux 5.13) limits files, and
# version 4 (Linux 6.7) also limits network ports. Write 4 here to refuse kernels that cannot limit
# ports. An older version is then used only where the operator has accepted weaker protection. The
# check says which limits hold (see check.ts).
LOWEST_LANDLOCK = 1
LANDLOCK_WITH_TCP_PORTS = 4
LANDLOCK_WITH_SCOPES = 6
LANDLOCK_WITH_LOG = 7
LANDLOCK_WITH_UDP_PORTS = 10

# The environment variables that a job may get. Anything else has been passed on by mistake.
# Python itself adds LC_CTYPE when it finds no language setting.
ENVIRONMENT = ('PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ')
ENVIRONMENT_PREFIX = 'FDB_'
# For the launcher alone, which takes it out of the environment first of all: the addresses of the mail servers that the app
# has checked, as {"sending": ["192.0.2.1"], "reading": [...]}. job-environment.ts writes it.
MAIL_ADDRESSES = 'UNLISTED_MAIL_ADDRESSES'

# What a job may read besides Python, upstream and its own folder. Not every system has all of them.
SYSTEM_FILES = (
    # Shared libraries, which Python loads when it first needs them.
    '/lib',
    '/lib64',
    '/usr/lib',
    '/usr/lib64',
    '/usr/local/lib',
    '/etc/ld.so.cache',
    # Certificates of the authorities that vouch for mail servers and websites, and what this system
    # accepts as a secure connection.
    '/etc/ssl/certs',
    '/etc/ssl/cert.pem',
    '/etc/ssl/openssl.cnf',
    '/etc/pki/ca-trust/extracted',
    '/etc/pki/tls/cert.pem',
    '/etc/pki/tls/certs',
    '/etc/pki/tls/openssl.cnf',
    '/etc/crypto-policies',
    '/usr/share/crypto-policies',
    '/usr/share/ca-certificates',
    '/usr/local/share/ca-certificates',
    # How to look up a name.
    '/etc/gai.conf',
    '/etc/host.conf',
    '/etc/hosts',
    '/etc/nsswitch.conf',
    '/etc/resolv.conf',
    '/etc/services',
    # Time zones and types of files.
    '/etc/localtime',
    '/usr/share/zoneinfo',
    '/etc/mime.types',
    '/dev/urandom',
)

# System calls -------------------------------------------------------------------------------------
#
# Every number is written as (Intel and AMD, ARM), because the two differ. They come from the
# kernel: arch/x86/entry/syscalls/syscall_64.tbl and scripts/syscall.tbl. A test compares them with
# the kernel headers of the machine it runs on.
#
# How to keep this list right:
#
# - All calls below FIRST_NOT_REVIEWED have been looked at. A newer one answers "not implemented",
#   which Python and the C library expect from an older kernel, so it does no harm to wait. To raise
#   the number, read what each new call does, add the ones that belong in a group below, and then
#   raise it.
# - A call belongs here if it reaches something outside the job that Landlock does not cover on every
#   version from LOWEST_LANDLOCK on, or on a system without it (see acceptWeaker).
# - A call that needs special rights is not listed, because a job has none. Examples are loading a
#   kernel module, changing the clock and raw network access. The mount calls are listed all the
#   same, because a process could get those rights inside a namespace of its own.
# - If upstream or a new version of Python needs a call from this list, the live tests fail. They run
#   in the strict form, where a refusal ends the job, so that one which is quietly put up with is seen
#   too. Before a call is taken off the list, find out what else it would allow.
# - The names are in launcher.test.ts as well, so that a call which gets lost here is noticed.
FIRST_NOT_REVIEWED = 471

REFUSED = {
    'look into other processes, or take something from them': {
        'ptrace': (101, 117),
        'process_vm_readv': (310, 270),
        'process_vm_writev': (311, 271),
        'process_madvise': (440, 440),
        'process_mrelease': (448, 448),
        'pidfd_open': (434, 434),
        'pidfd_getfd': (438, 438),
        'kcmp': (312, 272),
        'get_robust_list': (274, 100),
        'move_pages': (279, 239),
        'migrate_pages': (256, 238),
        'perf_event_open': (298, 241),
        # The kernel's log, which other programs cause to be written.
        'syslog': (103, 116),
    },
    # tgkill and prlimit64 are allowed for the job itself: see limits_on_arguments.
    'signal, stop or slow down other processes': {
        'kill': (62, 129),
        'tkill': (200, 130),
        'rt_sigqueueinfo': (129, 138),
        'rt_tgsigqueueinfo': (297, 240),
        'pidfd_send_signal': (424, 424),
        'setpriority': (141, 140),
        'ioprio_set': (251, 30),
        'sched_setparam': (142, 118),
        'sched_setscheduler': (144, 119),
        'sched_setaffinity': (203, 122),
        'sched_setattr': (314, 274),
    },
    # clone is refused too, except for threads: see limits_on_arguments. A job that cannot start a
    # process also leaves none behind when it is stopped.
    'start other programs or copies of itself': {
        'execve': (59, 221),
        'execveat': (322, 281),
        'fork': (57, None),
        'vfork': (58, None),
    },
    'see how the system is divided, or get a part of it with rights of its own': {
        'listns': (470, 470),
        'listmount': (458, 458),
        'statmount': (457, 457),
        'unshare': (272, 97),
        'setns': (308, 268),
        'mount': (165, 40),
        'umount2': (166, 39),
        'pivot_root': (155, 41),
        'chroot': (161, 51),
        'open_tree': (428, 428),
        'open_tree_attr': (467, 467),
        'move_mount': (429, 429),
        'mount_setattr': (442, 442),
        'fsopen': (430, 430),
        'fsconfig': (431, 431),
        'fsmount': (432, 432),
        'fspick': (433, 433),
    },
    # Landlock covers what is in a file and its name, but not these. A job does not need them in its
    # own folder either. The folder stays closed to others, whatever the job makes in it.
    'change permissions, owners, times and other notes about a file': {
        'chmod': (90, None),
        'fchmod': (91, 52),
        'fchmodat': (268, 53),
        'fchmodat2': (452, 452),
        'chown': (92, None),
        'fchown': (93, 55),
        'lchown': (94, None),
        'fchownat': (260, 54),
        'setxattr': (188, 5),
        'lsetxattr': (189, 6),
        'fsetxattr': (190, 7),
        'setxattrat': (463, 463),
        'removexattr': (197, 14),
        'lremovexattr': (198, 15),
        'fremovexattr': (199, 16),
        'removexattrat': (466, 466),
        'file_setattr': (469, 469),
        'utime': (132, None),
        'utimes': (235, None),
        'futimesat': (261, None),
        'utimensat': (280, 88),
    },
    'reach a file in a way that Landlock covers only on newer kernels, or not at all': {
        # From version 3 on. Cutting a file short that is open for writing is another call.
        'truncate': (76, 45),
        'name_to_handle_at': (303, 264),
        'open_by_handle_at': (304, 265),
        'inotify_add_watch': (254, 27),
        'fanotify_init': (300, 262),
        'fanotify_mark': (301, 263),
    },
    # The app reads a job's folder afterwards. There it should find only ordinary files and folders.
    'leave something in its folder that is no ordinary file': {
        'link': (86, None),
        'linkat': (265, 37),
        'symlink': (88, None),
        'symlinkat': (266, 36),
        'mknod': (133, None),
        'mknodat': (259, 33),
    },
    # Which sockets a job may make is in limits_on_arguments.
    'talk to other programs on this computer, or wait for them to connect': {
        'bind': (49, 200),
        'listen': (50, 201),
        'accept': (43, 202),
        'accept4': (288, 242),
        'socketpair': (53, 199),
        'shmget': (29, 194),
        'shmat': (30, 196),
        'shmctl': (31, 195),
        'msgget': (68, 186),
        'msgsnd': (69, 189),
        'msgrcv': (70, 188),
        'msgctl': (71, 187),
        'semget': (64, 190),
        'semop': (65, 193),
        'semtimedop': (220, 192),
        'semctl': (66, 191),
        'mq_open': (240, 180),
        'mq_unlink': (241, 181),
    },
    # io_uring can also do much of the above without the call that is refused.
    'use large parts of the kernel that jobs do not need': {
        'io_uring_setup': (425, 425),
        'io_uring_enter': (426, 426),
        'io_uring_register': (427, 427),
        'bpf': (321, 280),
        'userfaultfd': (323, 282),
        'add_key': (248, 217),
        'request_key': (249, 218),
        'keyctl': (250, 219),
    },
}

# Calls that the launcher makes itself, or that are allowed with some arguments only.
CALLS = {
    'capget': (125, 90),
    'capset': (126, 91),
    'clone': (56, 220),
    'clone3': (435, 435),
    'fcntl': (72, 25),
    'ioctl': (16, 29),
    'landlock_add_rule': (445, 445),
    'landlock_create_ruleset': (444, 444),
    'landlock_restrict_self': (446, 446),
    'open': (2, None),
    'openat': (257, 56),
    'openat2': (437, 437),
    'prctl': (157, 167),
    'prlimit64': (302, 261),
    'renameat2': (316, 276),
    'sendmmsg': (307, 269),
    'sendmsg': (46, 211),
    'sendto': (44, 206),
    'setsockopt': (54, 208),
    'socket': (41, 198),
    'tgkill': (234, 131),
}

PROCESSORS = {'x86_64': (0, 0xC000003E), 'aarch64': (1, 0xC00000B7)}


class NoSupport(Exception):
    """This system lacks something that the limits need."""


class NotSafe(Exception):
    """The limits could not be set or do not hold, or the launcher was started wrongly."""


def name_of(error):
    """What the system calls an error, such as EACCES. The app passes on nothing else: see refusal.ts."""
    return errno.errorcode.get(error.errno, 'an unknown error')


@contextlib.contextmanager
def step(what):
    """Turns an error of the system into one that says which step failed, and names no path."""
    try:
        yield
    except OSError as error:
        raise NotSafe(f'could not {what}: {name_of(error)}') from None


class Kernel:
    """System calls by name, for this kind of processor."""

    def __init__(self):
        machine = os.uname().machine if sys.platform == 'linux' else None
        if machine not in PROCESSORS or sys.maxsize <= 2**32:
            raise NoSupport('jobs run only on 64-bit Linux, on an Intel, AMD or ARM processor')
        self.column, self.architecture = PROCESSORS[machine]
        self.library = ctypes.CDLL(None, use_errno=True)
        self.library.syscall.restype = ctypes.c_long
        # The filter fits how glibc works. musl, for one, needs a refused call to look up a name.
        if not hasattr(self.library, 'gnu_get_libc_version'):
            raise NoSupport('jobs need glibc, and this system has another C library')

    def number(self, name):
        return CALLS[name][self.column]

    def call(self, name, *arguments):
        """Numbers and bytes only. An error of the system becomes an OSError."""
        numbers = [ctypes.c_long(a) if isinstance(a, int) else a for a in arguments]
        result = self.library.syscall(ctypes.c_long(self.number(name)), *numbers)
        if result == -1:
            code = ctypes.get_errno()
            raise OSError(code, os.strerror(code))
        return result


# The job ------------------------------------------------------------------------------------------


def read_job(arguments):
    """The job as command.ts describes it. Anything unexpected in it is refused, not ignored."""
    shape = {
        'run': dict,
        'readable': list,
        'ports': list,
        'acceptWeaker': bool,
        'strict': bool,
        'startedBy': int,
    }
    parts = {'module': ('name', 'arguments'), 'script': ('name', 'arguments'), 'check': ()}
    try:
        [text] = arguments
        job = json.loads(text)
        run = job['run']
        valid = (
            {name: type(value) for name, value in job.items()} == shape
            and set(run) == {'kind', *parts[run['kind']]}
            and isinstance(run.get('name', ''), str)
            and all(isinstance(text, str) for text in [*run.get('arguments', []), *job['readable']])
            and all(type(port) is int and 0 < port < 65536 for port in job['ports'])
        )
    except (ValueError, KeyError, TypeError, AttributeError):
        valid = False
    if not valid:
        raise NotSafe('the description of the job is not valid')
    return job


def check_start():
    """Checks how this process was started, and closes all files it was given but the first three."""
    if not (sys.flags.isolated and sys.flags.no_site):
        raise NotSafe('Python must be started with -I and -S')
    if any(
        name not in ENVIRONMENT and not name.startswith(ENVIRONMENT_PREFIX) for name in os.environ
    ):
        raise NotSafe('there is an environment variable that a job may not get')
    with step('look at this process'):
        # The limits are set for one thread. Another one would stay without them.
        if len(os.listdir('/proc/self/task')) != 1:
            raise NotSafe('this process has more than one thread')
        for name in os.listdir('/proc/self/fd'):
            if int(name) > 2:
                # The list itself was one of them, and is closed already.
                with contextlib.suppress(OSError):
                    os.close(int(name))
        if any(int(name) > 2 for name in still_open()):
            raise NotSafe('a file that this process was given could not be closed')
    # A program can type into a terminal that it shares with others.
    if any(os.isatty(stream) for stream in range(3)):
        raise NotSafe('the input and output of a job must not be a terminal')


def still_open():
    """The numbers of the open files, without the one that this needs to read the list."""
    names = os.listdir('/proc/self/fd')
    return [name for name in names if os.path.lexists(f'/proc/self/fd/{name}')]


def enter_folder():
    """Makes the job's own folder the working directory. Returns its path."""
    path = os.environ.get('FDB_HOME', '')
    if not os.path.isabs(path) or os.path.realpath(path) != path:
        raise NotSafe("FDB_HOME must be the full path of the job's folder, with no link in it")
    with step("open the job's folder"):
        folder = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        found = os.fstat(folder)
        if found.st_uid != os.geteuid() or stat.S_IMODE(found.st_mode) & 0o077:
            raise NotSafe("the job's folder must belong to its user and be closed to all others")
        os.chdir(folder)
        os.close(folder)
    close_folders_inside()
    return path


# The folders inside the folder of a person that upstream uses. It closes them itself, and stops if it
# cannot. When a new release uses another one, add it here: see docs/upstream/versioning.md.
USED_FOLDERS = ('outbox',)


def close_folders_inside():
    """Closes the folders in the job's folder to others, as they can be open after a restore.

    Nobody else can reach them there. But upstream closes its own one itself, and stops if it cannot,
    because a job may change no permissions. Others can stay as they are, such as those that a backup
    program made as another user.
    """
    left = False
    with step("close the folders in the job's folder"), os.scandir('.') as entries:
        for entry in entries:
            if not entry.is_dir(follow_symlinks=False):
                continue
            try:
                close_folder(entry.name)
            except (OSError, NotSafe):
                if entry.name in USED_FOLDERS:
                    raise
                left = True
    if left:
        say("a folder in the job's folder was left as it is, because the app may not change it")


def close_folder(name):
    try:
        folder = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except PermissionError:
        check_owner(os.lstat(name))
        raise
    try:
        found = os.fstat(folder)
        check_owner(found)
        if stat.S_IMODE(found.st_mode) != 0o700:
            os.fchmod(folder, 0o700)
    finally:
        os.close(folder)


def check_owner(found):
    if found.st_uid != os.geteuid():
        raise NotSafe("a folder in the job's folder belongs to another user")


def is_within(path, folder):
    return os.path.commonpath([path, folder]) == folder


def what_to_read(job, folder):
    """The paths that the job may read, none of which leads into its folder or out of it."""
    needed = [*job['readable'], *(path for path in sys.path if os.path.exists(path))]
    if job['run']['kind'] == 'script':
        needed.append(job['run']['name'])
    if not all(os.path.isabs(path) and os.path.exists(path) for path in needed):
        raise NotSafe('something that the job has to read is missing, or its path is not absolute')
    authorities = ssl.get_default_verify_paths()
    optional = [*SYSTEM_FILES, authorities.openssl_cafile, authorities.openssl_capath]
    paths = {os.path.realpath(path) for path in [*needed, *filter(os.path.exists, optional)]}
    if any(is_within(folder, path) or is_within(path, folder) for path in paths):
        raise NotSafe("the job's folder and what the job may read must lie apart")
    return sorted(paths)


# The limits ---------------------------------------------------------------------------------------

PR_SET_PDEATHSIG, PR_GET_PDEATHSIG = 1, 2
PR_GET_DUMPABLE, PR_SET_DUMPABLE = 3, 4
PR_GET_SECCOMP, PR_SET_SECCOMP = 21, 22
PR_SET_NO_NEW_PRIVS, PR_GET_NO_NEW_PRIVS = 38, 39
CAPABILITY_HEADER = struct.pack('Ii', 0x20080522, 0)


def give_up_rights(kernel):
    """Settles what this process is, before the two limits on what it can reach."""
    with step('leave the group of the program that started this one'):
        # Without a terminal of its own, a job cannot be reached from one, or reach one.
        if os.getsid(0) != os.getpid():
            os.setsid()
        if os.getsid(0) != os.getpid():
            raise NotSafe('this process still belongs to the program that started it')
    with step('give up special rights'):
        kernel.call('capset', CAPABILITY_HEADER, bytes(24))
        kernel.call('prctl', PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)
    with step('close this process to others of the same user'):
        # Its environment can hold the password of a mailbox. This also stops memory dumps.
        kernel.call('prctl', PR_SET_DUMPABLE, 0, 0, 0, 0)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)


def end_with_the_app(kernel, app):
    """Has the kernel end this process as soon as the app ends, in whatever way that happens."""
    with step('tie this job to the app'):
        # Strictly, as soon as the thread that started this process ends: see command.ts.
        kernel.call('prctl', PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0)
    # The app could have ended just before that. This process then has another parent by now.
    if os.getppid() != app:
        raise NotSafe('the app that started this job has ended')


# Landlock's rights for files, in the kernel's order (include/uapi/linux/landlock.h).
(
    EXECUTE,
    WRITE_FILE,
    READ_FILE,
    READ_FOLDER,
    REMOVE_FOLDER,
    REMOVE_FILE,
    MAKE_CHARACTER_DEVICE,
    MAKE_FOLDER,
    MAKE_FILE,
    MAKE_SOCKET,
    MAKE_PIPE,
    MAKE_BLOCK_DEVICE,
    MAKE_LINK,
    MOVE_BETWEEN_FOLDERS,
    TRUNCATE,
    CONTROL_DEVICE,
    CONNECT_TO_SOCKET_FILE,
) = (1 << bit for bit in range(17))
# How many of them each version knows. All that it knows are limited, so what is not given is refused.
KNOWN_FILE_RIGHTS = ((9, 17), (5, 16), (3, 15), (2, 14), (1, 13))

READ = READ_FILE | READ_FOLDER
READ_AND_WRITE = (
    READ
    | WRITE_FILE
    | TRUNCATE
    | MAKE_FILE
    | MAKE_FOLDER
    | REMOVE_FILE
    | REMOVE_FOLDER
    | MOVE_BETWEEN_FOLDERS
)
RIGHTS_FOR_A_FILE = EXECUTE | WRITE_FILE | READ_FILE | TRUNCATE | CONTROL_DEVICE
BIND_TCP, CONNECT_TCP, BIND_UDP, SEND_UDP = (1 << bit for bit in range(4))
ABSTRACT_SOCKETS, SIGNALS = 1, 2
RULE_FOR_PATH, RULE_FOR_PORT = 1, 2
ASK_FOR_VERSION = 1
DO_NOT_LOG = 1


def landlock_version(kernel, accept_weaker):
    """The version of Landlock, or 0 without it. Too low a version has to be accepted."""
    missing = 'is too old in this kernel'
    try:
        version = kernel.call('landlock_create_ruleset', 0, 0, ASK_FOR_VERSION)
    except OSError as error:
        if error.errno == errno.ENOSYS:
            missing = 'is not part of this kernel'
        elif error.errno == errno.EOPNOTSUPP:
            missing = 'is switched off on this system'
        else:
            raise NotSafe(f'could not ask for Landlock: {name_of(error)}') from None
        version = 0
    if version < LOWEST_LANDLOCK and not accept_weaker:
        raise NoSupport(f'Landlock, which limits files, {missing}')
    return version


def limit_files_and_ports(kernel, version, job, readable):
    known = next(count for since, count in KNOWN_FILE_RIGHTS if version >= since)
    files = (1 << known) - 1
    tcp = BIND_TCP | CONNECT_TCP if version >= LANDLOCK_WITH_TCP_PORTS else 0
    udp = BIND_UDP | SEND_UDP if version >= LANDLOCK_WITH_UDP_PORTS else 0
    scopes = ABSTRACT_SOCKETS | SIGNALS if version >= LANDLOCK_WITH_SCOPES else 0
    limited = struct.pack('QQQ', files, tcp | udp, scopes)
    rules = kernel.call('landlock_create_ruleset', limited, len(limited), 0)

    def allow_path(path, rights):
        opened = os.open(path, os.O_PATH | os.O_CLOEXEC)
        if not stat.S_ISDIR(os.fstat(opened).st_mode):
            rights &= RIGHTS_FOR_A_FILE
        rule = struct.pack('=Qi', rights & files, opened)
        kernel.call('landlock_add_rule', rules, RULE_FOR_PATH, rule, 0)
        os.close(opened)

    def allow_port(port, rights):
        kernel.call('landlock_add_rule', rules, RULE_FOR_PORT, struct.pack('QQ', rights, port), 0)

    # The job's own folder, which is the working directory. Its path could have changed by now.
    allow_path('.', READ_AND_WRITE)
    for path in readable:
        allow_path(path, READ)
    allow_path('/dev/null', READ | WRITE_FILE)
    if tcp:
        for port in job['ports']:
            # UDP is for looking up names. The C library also uses it, without sending anything, to
            # see which of a server's addresses can be reached at the port that it will connect to.
            allow_port(port, CONNECT_TCP | (SEND_UDP if udp else 0))
    if udp:
        allow_port(0, BIND_UDP)  # Any free port for the job's own end.
    # Some systems log what is refused, with its path. The path of a job's folder says whose it is, and
    # check_limits would add some lines at every start.
    kernel.call('landlock_restrict_self', rules, DO_NOT_LOG if version >= LANDLOCK_WITH_LOG else 0)
    os.close(rules)


# The filter is a program for the kernel, which runs it for each system call. An instruction is (what
# to do, how many to skip if it is true, how many if not, a value). It can see the arguments of a call
# but not what they point to. See Documentation/userspace-api/seccomp_filter.rst in the kernel.
LOAD, IF_EQUAL, IF_AT_LEAST, IF_ANY_BIT, ANSWER = 0x20, 0x15, 0x35, 0x45, 0x06
KEEP_BITS = 0x54
ALLOW, FAIL_WITH, END_PROCESS = 0x7FFF0000, 0x00050000, 0x80000000
CALL_NUMBER, CALL_ARCHITECTURE = 0, 4

CLONE_THREAD = 0x10000
MSG_FASTOPEN = 0x20000000
IPPROTO_USUAL_FOR_THE_TYPE = 0
SOCKET_TYPE = 0xF  # The other bits are options, such as "do not wait".
TCP_ULP = 31
RENAME_WHITEOUT = 4

# How a job may open a file. Landlock goes by what is asked for: to read, to write, or both. There is
# also a value that asks for neither, and a file can be emptied without asking to write, which
# Landlock covers from version 3 on. No program needs these two, so only the usual ways are left.
OPEN_FOR = os.O_ACCMODE | os.O_TRUNC
WAYS_TO_OPEN = (
    os.O_RDONLY,
    os.O_WRONLY,
    os.O_RDWR,
    os.O_WRONLY | os.O_TRUNC,
    os.O_RDWR | os.O_TRUNC,
)

# What a job may do with an open file or socket besides reading and writing. Others of these calls
# have the kernel signal another process, hold up every program that opens a file, change notes about
# a file that was opened for reading only, or type into a terminal.
FCNTL = {
    'F_DUPFD': 0,
    'F_GETFD': 1,
    'F_SETFD': 2,
    'F_GETFL': 3,
    'F_SETFL': 4,
    'F_GETLK': 5,
    'F_SETLK': 6,
    'F_SETLKW': 7,
    'F_OFD_GETLK': 36,
    'F_OFD_SETLK': 37,
    'F_OFD_SETLKW': 38,
    'F_DUPFD_CLOEXEC': 1030,
}
IOCTL = {
    # Whether something is a terminal, which Python asks about every file, and how wide it is.
    'TCGETS': 0x5401,
    'TCGETS2': 0x802C542A,
    'TIOCGWINSZ': 0x5413,
    # How much there is to read, whether to wait for it, and whether another program inherits it.
    'FIONREAD': 0x541B,
    'FIONBIO': 0x5421,
    'FIONCLEX': 0x5450,
    'FIOCLEX': 0x5451,
    # A quick way to copy into a file that is open for writing.
    'FICLONE': 0x40049409,
}


def load_argument(position):
    # The lower half of the argument. The kernel itself looks at no more of the ones checked here.
    return (LOAD, 0, 0, 16 + 8 * position)


def must_be_one_of(position, values, answer, bits=0xFFFFFFFF):
    """Goes on if these bits of the argument are one of the values, and answers otherwise."""
    compare = [(IF_EQUAL, len(values) - i, 0, value) for i, value in enumerate(values)]
    return [load_argument(position), (KEEP_BITS, 0, 0, bits), *compare, (ANSWER, 0, 0, answer)]


def must_not_be(position, values, answer):
    refuse = [((IF_EQUAL, 0, 1, value), (ANSWER, 0, 0, answer)) for value in values]
    return [load_argument(position), *(line for pair in refuse for line in pair)]


def must_have_bit(position, bit, answer):
    return [load_argument(position), (IF_ANY_BIT, 1, 0, bit), (ANSWER, 0, 0, answer)]


def must_not_have_bit(position, bit, answer):
    return [load_argument(position), (IF_ANY_BIT, 0, 1, bit), (ANSWER, 0, 0, answer)]


def limits_on_arguments(ports, refused):
    """Calls that a job may make in some ways only. The checks of a call are made in this order."""
    myself = os.getpid()
    unknown = FAIL_WITH | errno.EAFNOSUPPORT
    not_there = FAIL_WITH | errno.ENOSYS
    # The internet only, with TCP and UDP. Landlock does not limit the ports of other protocols.
    # Without ports, no sockets at all.
    families = (socket.AF_INET, socket.AF_INET6) if ports else ()
    types = (socket.SOCK_STREAM, socket.SOCK_DGRAM)
    protocols = (IPPROTO_USUAL_FOR_THE_TYPE, socket.IPPROTO_TCP, socket.IPPROTO_UDP)
    return {
        # Threads belong to the job. Anything else that clone makes is another process.
        'clone': must_have_bit(0, CLONE_THREAD, refused),
        # A filter cannot see what these two are asked for. Programs then use clone and openat.
        'clone3': [(ANSWER, 0, 0, not_there)],
        'openat2': [(ANSWER, 0, 0, not_there)],
        'open': must_be_one_of(1, WAYS_TO_OPEN, refused, bits=OPEN_FOR),
        'openat': must_be_one_of(2, WAYS_TO_OPEN, refused, bits=OPEN_FOR),
        # It would leave a device in the place of the file.
        'renameat2': must_not_have_bit(4, RENAME_WHITEOUT, refused),
        'socket': [
            *must_be_one_of(0, families, unknown),
            *must_be_one_of(1, types, unknown, bits=SOCKET_TYPE),
            *must_be_one_of(2, protocols, unknown),
        ],
        # It can hand a connection to another part of the kernel, whose ports Landlock does not limit.
        # Options with the same number that are not about TCP are refused too. No job needs them.
        'setsockopt': must_not_be(2, (TCP_ULP,), refused),
        # Sending can also connect, which not every version of Landlock notices.
        'sendto': must_not_have_bit(3, MSG_FASTOPEN, refused),
        'sendmsg': must_not_have_bit(2, MSG_FASTOPEN, refused),
        'sendmmsg': must_not_have_bit(3, MSG_FASTOPEN, refused),
        # For prlimit64, 0 also means the process itself.
        'tgkill': must_be_one_of(0, (myself,), refused),
        'prlimit64': must_be_one_of(0, (0, myself), refused),
        # These two would undo what the launcher has settled about this process.
        'prctl': must_not_be(0, (PR_SET_PDEATHSIG, PR_SET_DUMPABLE), refused),
        'fcntl': must_be_one_of(1, FCNTL.values(), refused),
        'ioctl': must_be_one_of(1, IOCTL.values(), refused),
    }


def filter_program(kernel, ports, refused):
    program = [
        # A call made in the way of another processor type has other numbers.
        (LOAD, 0, 0, CALL_ARCHITECTURE),
        (IF_EQUAL, 1, 0, kernel.architecture),
        (ANSWER, 0, 0, END_PROCESS),
        (LOAD, 0, 0, CALL_NUMBER),
        # This also covers the numbers of the x32 type, which are very large.
        (IF_AT_LEAST, 0, 1, FIRST_NOT_REVIEWED),
        (ANSWER, 0, 0, FAIL_WITH | errno.ENOSYS),
    ]
    for calls in REFUSED.values():
        for numbers in calls.values():
            if numbers[kernel.column] is not None:
                program += [(IF_EQUAL, 0, 1, numbers[kernel.column]), (ANSWER, 0, 0, refused)]
    for name, checks in limits_on_arguments(ports, refused).items():
        if kernel.number(name) is not None:
            program += [
                (IF_EQUAL, 0, len(checks) + 1, kernel.number(name)),
                *checks,
                (ANSWER, 0, 0, ALLOW),
            ]
    return [*program, (ANSWER, 0, 0, ALLOW)]


def limit_calls(kernel, ports, refused):
    program = filter_program(kernel, ports, refused)
    code = ctypes.create_string_buffer(b''.join(struct.pack('HBBI', *line) for line in program))
    pointer = struct.pack('HxxxxxxQ', len(program), ctypes.addressof(code))
    try:
        kernel.call('prctl', PR_SET_SECCOMP, 2, pointer, 0, 0)
    except OSError as error:
        if error.errno in (errno.EINVAL, errno.ENOSYS):
            raise NoSupport('this kernel cannot filter system calls') from None
        raise


# The check ----------------------------------------------------------------------------------------


def must_fail(what, expected, attempt):
    """Tries something that the limits refuse. Nothing here does any harm if it is not refused."""
    try:
        attempt()
    except OSError as error:
        if error.errno == expected:
            return
    raise NotSafe(f'the limits do not hold: this process can still {what}')


def connect(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.setblocking(False)
        probe.connect(('127.0.0.1', port))


def check_limits(kernel, job, folder, version):
    """Tries the limits from the inside. Each attempt would give another answer without them."""
    must_fail('start a program', errno.EPERM, lambda: os.execv('/', ['/']))
    must_fail(
        'reach other programs on this computer',
        errno.EAFNOSUPPORT,
        lambda: socket.socket(socket.AF_UNIX).close(),
    )
    # Filled with ones, so that an answer which says nothing does not pass for "no rights".
    rights = ctypes.create_string_buffer(b'\xff' * 24, 24)
    kernel.call('capget', CAPABILITY_HEADER, rights)
    if (
        rights.raw != bytes(24)
        or kernel.call('prctl', PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) != 1
        or kernel.call('prctl', PR_GET_DUMPABLE, 0, 0, 0, 0) != 0
        or kernel.call('prctl', PR_GET_SECCOMP, 0, 0, 0, 0) != 2
    ):
        raise NotSafe('the limits do not hold: this process still has rights that it gave up')
    ends_with_the_app = ctypes.create_string_buffer(4)
    kernel.call('prctl', PR_GET_PDEATHSIG, ends_with_the_app, 0, 0, 0)
    if ends_with_the_app.raw != struct.pack('i', signal.SIGKILL):
        raise NotSafe('the limits do not hold: this process would go on without the app')
    if version:
        must_fail('read /proc', errno.EACCES, lambda: os.listdir('/proc/self'))
        must_fail(
            'see the folder around its own',
            errno.EACCES,
            lambda: os.listdir(os.path.dirname(folder)),
        )
    if version >= LANDLOCK_WITH_TCP_PORTS and job['ports']:
        other = next(port for port in range(1, 65536) if port not in job['ports'])
        must_fail('connect to any port', errno.EACCES, lambda: connect(other))
    with step("use the job's own folder"):
        os.listdir('.')


def limit(job):
    """Sets every limit and checks them. Returns the version of Landlock, or 0 without it."""
    kernel = Kernel()
    check_start()
    folder = enter_folder()
    readable = what_to_read(job, folder)
    version = landlock_version(kernel, job['acceptWeaker'])
    give_up_rights(kernel)
    end_with_the_app(kernel, job['startedBy'])
    if version:
        with step('limit files and ports'):
            limit_files_and_ports(kernel, version, job, readable)
    with step('limit system calls'):
        limit_calls(kernel, job['ports'], FAIL_WITH | errno.EPERM)
    check_limits(kernel, job, folder, version)
    if job['strict']:
        # A second filter on top of the first. The kernel follows the stricter of the two.
        with step('limit system calls strictly'):
            limit_calls(kernel, job['ports'], END_PROCESS)
    return version


# The mail servers ---------------------------------------------------------------------------------
#
# A name can lead to another machine a moment after the app has looked at it. So the job gets the
# addresses that the app has checked, and no other answer for that name. The name itself stays as it is,
# because the certificate of the mail server has to fit it.
#
# This holds a job that does nothing unusual, in every way that Python has to look up a name or to connect.
# It is no limit of the kernel: Landlock limits ports, not addresses. See decision 0020.

MAIL_SERVERS = {'sending': 'FDB_SMTP', 'reading': 'FDB_IMAP'}
WEBSITES = 443


def read_mail_servers():
    """The checked addresses by name and by port, or None for a job without a mail server."""
    text = os.environ.pop(MAIL_ADDRESSES, '{}')
    by_name, by_port = {}, {}
    try:
        checked = json.loads(text)
        if not set(checked) <= set(MAIL_SERVERS):
            raise ValueError
        for use, variable in MAIL_SERVERS.items():
            if f'{variable}_HOST' not in os.environ:
                continue
            # Without one, the job can connect to no mail server.
            addresses = [ipaddress.ip_address(address) for address in checked.get(use, [])]
            name = plain_name(os.environ[f'{variable}_HOST'])
            by_name.setdefault(name, []).extend(addresses)
            by_port.setdefault(os.environ.get(f'{variable}_PORT'), set()).update(addresses)
    except (ValueError, TypeError, AttributeError):
        raise NotSafe('the checked addresses of the mail servers are not valid') from None
    return (by_name, by_port) if by_name else None


def plain_name(host):
    text = host.decode('ascii', 'replace') if isinstance(host, (bytes, bytearray)) else str(host)
    return text.strip().lower().removeprefix('[').removesuffix(']')


def hold_mail_servers(by_name, by_port):
    look_up = socket.getaddrinfo

    def getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        addresses = by_name.get(plain_name(host))
        if addresses is None:
            return look_up(host, port, family, type, proto, flags)
        found = []
        for address in dict.fromkeys(addresses):
            # An address of the other kind than the one that is asked for has no answer.
            with contextlib.suppress(socket.gaierror):
                numeric = flags | socket.AI_NUMERICHOST
                found += look_up(str(address), port, family, type, proto, numeric)
        if not found:
            raise socket.gaierror(socket.EAI_NONAME, 'no checked address')
        return found

    def watch(event, details):
        # Python calls this before every connection, whatever made it, and nothing can take it back.
        if event != 'socket.connect' or not isinstance(details[1], tuple):
            return
        host, port = details[1][:2]
        checked = by_port.get(str(port), () if port != WEBSITES else None)
        if checked is None:
            return
        try:
            is_checked = ipaddress.ip_address(str(host)) in checked
        except ValueError:
            # The system would look up this name by itself, and has done so by now.
            is_checked = False
        if not is_checked:
            raise OSError(errno.EHOSTUNREACH, 'not a checked address of a mail server')

    socket.getaddrinfo = getaddrinfo
    sys.addaudithook(watch)


def end_when_refused(frame, event, what):
    """For the strict form: ends the job where Python reports a refused file, port or kind of socket.

    Python calls this for every error, also for one that the job then puts up with. The strict filter
    cannot do the same: Landlock only ever answers with an error, and the C library itself tries kinds
    of sockets that it can do without.
    """
    frame.f_trace_lines = False
    error = what[1] if event == 'exception' else None
    if isinstance(error, OSError) and error.errno in (errno.EACCES, errno.EAFNOSUPPORT):
        where = f'{os.path.basename(frame.f_code.co_filename)}:{frame.f_lineno}'
        say(f'refused in the strict form, at {where}')
        signal.raise_signal(signal.SIGSYS)
    return end_when_refused


# What an earlier job left ---------------------------------------------------------------------------

# Upstream writes each file under such a name first, beside its place (`tempfile.mkstemp`). It does that only
# while it holds its lock. When it is killed, the file stays, and nothing ever reads it.
LEFT_OVER = re.compile('tmp[a-z0-9_]{8}')
# The app writes these into the folder itself before a send, to try the room on the disk, and removes them (send-room.ts). It holds
# no lock of upstream then, so they count as left only when they are older than any job can be.
ROOM = ('.unlisted-room-1', '.unlisted-room-2')
DAY = 24 * 60 * 60
WAIT_FOR_LOCK = 1  # In seconds.


def remove_left_over():
    """Removes what an earlier job left in this one's folder when it was killed. It never stops the job.

    The limits hold by then, so nothing outside the folder can be reached. Without a record nothing is
    removed: then somebody may have to look at what there is. The app starts no job on a damaged one.
    """
    removed = still_there = 0
    failed = False
    with contextlib.ExitStack() as opened:
        try:
            record = os.lstat('state.json')
            if record.st_uid != os.geteuid():
                return
            if not is_own_file(record):
                raise OSError('the record is a link or has another name')
            folders = []  # Each one open, with the names beside those of upstream that count in it.
            for name in ('.', *USED_FOLDERS):
                # Nothing is looked for behind a link, or where there is no folder.
                with contextlib.suppress(FileNotFoundError, NotADirectoryError):
                    folder = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                    opened.callback(close_quietly, folder)
                    folders.append((folder, ROOM if name == '.' else ()))
            found = [set(left_over(*folder)) for folder in folders]
            if any(found):
                locked, still_there = lock_of_upstream(opened, folders, found)
                # Looks again, because another run may have ended only now.
                for folder, others in folders if locked else ():
                    for name in left_over(folder, others):
                        try:
                            os.unlink(name, dir_fd=folder)
                            removed += 1
                        except OSError:
                            still_there += 1
        except FileNotFoundError:
            pass  # There is no record.
        except OSError:
            failed = True
    if removed:
        say(f'files that an earlier job left were removed: {removed}')
    if failed:
        say('an error ended the look for files that an earlier job left')
    elif still_there:
        say(f'files that an earlier job left are still there: {still_there}')


def lock_of_upstream(opened, folders, found):
    """Takes upstream's lock. Returns whether it did, and if not, how many files stay because of that.

    Another run can hold it, which the app has given up although it goes on. On a disk without locks nobody
    can tell. Another launcher can hold it too, to remove the same files, so this waits a moment and counts
    only those that are still there then.
    """
    try:
        lock = os.open('state.lock', os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        # Upstream makes this file itself, so after a restore without it the next job can remove them.
        return False, 0
    except OSError:
        return False, sum(map(len, found))
    opened.callback(close_quietly, lock)
    until = time.monotonic() + WAIT_FOR_LOCK
    while any(found):
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True, 0
        except BlockingIOError:
            if time.monotonic() > until:
                break
        except OSError:
            break
        time.sleep(0.05)
        found = [names.intersection(left_over(*folder)) for names, folder in zip(found, folders)]
    return False, sum(map(len, found))


def close_quietly(opened):
    with contextlib.suppress(OSError):
        os.close(opened)


def left_over(folder, others):
    """The names of such files in an open folder."""
    with os.scandir(folder) as entries:
        return [entry.name for entry in entries if is_left_over(entry, others)]


def is_left_over(entry, others):
    if not (LEFT_OVER.fullmatch(entry.name) or entry.name in others):
        return False
    try:
        found = entry.stat(follow_symlinks=False)
    except FileNotFoundError:
        return False
    return is_own_file(found) and (entry.name not in others or time.time() - found.st_mtime > DAY)


def is_own_file(found):
    """An ordinary file that has no other name."""
    return stat.S_ISREG(found.st_mode) and found.st_uid == os.geteuid() and found.st_nlink == 1


def run(job, version, mail_servers):
    kind, name = job['run']['kind'], job['run'].get('name')
    if kind == 'check':
        limits = {
            'files': version > 0,
            'ports': version >= LANDLOCK_WITH_TCP_PORTS,
            'udp': version >= LANDLOCK_WITH_UDP_PORTS,
        }
        print(json.dumps({**limits, 'landlock': version}))
        return
    remove_left_over()
    sys.argv = [name, *job['run']['arguments']]
    # Python looks for compiled files below this, where none can be. It would run one that is damaged or
    # left over, and nobody compares those: see installed-version-files.ts.
    sys.pycache_prefix = '/dev/null'
    # At the end, so that upstream cannot replace a module of the standard library.
    sys.path += filter(os.path.isdir, job['readable'])
    # Python would first try the folders that programs usually take, and be refused.
    tempfile.tempdir = os.environ['FDB_HOME']
    if mail_servers is not None:
        hold_mail_servers(*mail_servers)
    if job['strict']:
        threading.settrace(end_when_refused)
        sys.settrace(end_when_refused)
    try:
        if kind == 'module':
            runpy.run_module(name, run_name='__main__', alter_sys=True)
        else:
            runpy.run_path(name, run_name='__main__')
    except Exception:
        # The job is over. To print this error, Python also looks into files that it may not read.
        sys.settrace(None)
        raise


def stop(code, message):
    try:
        say(message)
    finally:
        os._exit(code)


def main():
    try:
        job = read_job(sys.argv[1:])
        mail_servers = read_mail_servers()
        version = limit(job)
    except NoSupport as problem:
        stop(NO_SUPPORT, problem)
    except NotSafe as problem:
        stop(NOT_SAFE, problem)
    except BaseException as problem:
        # Its text could hold a path, so only the kind of error is named.
        stop(NOT_SAFE, f'{type(problem).__name__} while the limits were set')
    run(job, version, mail_servers)


if __name__ == '__main__':
    main()
