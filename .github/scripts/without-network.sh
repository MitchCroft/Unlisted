#!/usr/bin/env bash
# Runs a command as the current user, cut off from the network and from the rest of the machine:
#
#   bash .github/scripts/without-network.sh npm test
#
# Needs sudo and Linux with systemd, on an x86-64 processor. The command and everything it starts:
#
# - have no network except a loopback of their own;
# - can make only Unix, IPv4, IPv6 and netlink sockets. Others, such as those that connect a virtual
#   machine to its host, do not belong to the separated network;
# - cannot use the key store of the kernel, which belongs to the user and is shared with the machine;
# - cannot see other processes, or gain rights through sudo or a group such as docker;
# - find /run, /tmp, /var, /snap, /boot, /sys and the Android tools empty. Services leave socket files in
#   the first three, and a socket file works without a network, so it could be used to ask a service
#   outside to connect for them. The rest of the machine is searched for socket files, and for named
#   pipes, which can be written to even on a read-only disk;
# - have a /dev of their own with a few harmless devices, and shared memory of their own;
# - can read the rest of the disk but change only node_modules folders and the job summary, so that
#   nothing they leave behind runs in a later step. Everything in /run, /tmp and shared memory is gone
#   when the command ends;
# - are ended together with this script, or after 30 minutes if the script is killed and cannot do that.
#
# Before the command starts, the script checks this, and stops if a check fails or cannot be made. It
# is not a virtual machine: it does not protect against a flaw in the kernel.
set -euo pipefail

# Whose shared memory this is: the number of the IPC namespace and of the file systems. The script notes
# them outside, and inside none may be the same.
memory() {
  readlink /proc/self/ns/ipc && stat --dereference --format 'device %d' /dev /dev/shm
}

if [ "${1:-}" != --inside ]; then
  # The environment goes through standard input, because the sudo on GitHub's machines drops it even
  # when told to keep it. A test that no longer knows it runs in CI would skip instead of failing.
  #
  # systemd sets the limits on system calls. io_uring is refused because it can make a socket without
  # the system call that is limited, and 32-bit calls because the limit does not cover them. The limit
  # does not cover socketpair() either. That call stays, because Node needs it to start programs: it only
  # makes two sockets that are connected to each other. On GitHub's machines it gives none of an unusual
  # kind, but the kernel may load its own code for that kind.
  #
  # Without DefaultDependencies=no, systemd would first start whatever belongs to a normal start of the
  # machine and is not running, such as the clean-up that empties /tmp.
  #
  # systemd does not end the run when systemd-run is ended, so this script does. The time limit is for
  # when the script cannot. The run is waited for in the background, because bash handles a signal only
  # after a program in the foreground has ended.
  memory_outside=$(memory)
  unit=without-network-$$

  # Seconds since the machine started. Unlike the clock, nobody can set these.
  seconds() { cut -d . -f 1 /proc/uptime; }

  could_not_stop() {
    echo "without-network.sh: could not stop the run: $1. It may still be running, and then ends after 30 minutes at the latest. To stop it: sudo systemctl stop $unit" >&2
  }

  # A signal can come before systemd knows the unit, and then there is nothing to stop yet. So this asks
  # again until the unit was stopped, or until systemd-run, which waits for the unit, had already ended
  # before the last try. The kernel is asked for that, because after a signal bash can go on taking a
  # program that has ended for a running one. A program that got the same number later has another parent.
  ended_by_itself=
  stop() {
    local running limit
    limit=$(($(seconds) + 30)) || true
    while
      running=$(grep -sE "^[0-9]+ \(.*\) [^XZ] $$ " "/proc/${!:-none}/stat")
      ! sudo --non-interactive systemctl stop "$unit" 2> /dev/null
    do
      if [ -n "$ended_by_itself" ]; then return; fi
      if ! sudo --non-interactive true 2> /dev/null; then
        could_not_stop 'sudo refused'
        return
      fi
      if [ -z "$running" ]; then return; fi
      # Also ends here when the time cannot be read.
      if ! [ "$(seconds)" -lt "$limit" ]; then
        could_not_stop 'systemd did not stop it within 30 seconds'
        return
      fi
      sleep 0.2
    done
  }
  trap stop EXIT
  # A second signal must not end the script while it is still trying.
  trap 'trap "" HUP INT TERM; exit 1' HUP INT TERM
  env --null | sudo --non-interactive systemd-run --quiet --pipe --wait --collect --expand-environment=no \
    --unit="$unit" \
    --working-directory="$PWD" \
    --property=DefaultDependencies=no \
    --property=RuntimeMaxSec=30min \
    --property=KillSignal=SIGKILL \
    --property='RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK' \
    --property=SystemCallArchitectures=native \
    --property='SystemCallFilter=~io_uring_setup io_uring_enter io_uring_register add_key request_key keyctl' \
    --property=SystemCallErrorNumber=EPERM \
    -- unshare --net --mount --pid --ipc --fork --mount-proc -- bash -c '
    set -euo pipefail
    mapfile -d "" -t environment
    as_user=(setpriv --reuid "$2" --regid "$3" --clear-groups --no-new-privs)
    ip link set lo up
    for writable in node_modules */*/node_modules "$1"; do
      if [ -e "$writable" ]; then mount --bind "$writable" "$writable"; fi
    done
    mount -t tmpfs tmpfs /run
    mount -t tmpfs tmpfs /tmp
    # The command gets a /dev of its own. "cp --archive" makes the same devices again.
    mkdir /run/dev
    mount -t tmpfs -o mode=755,nosuid tmpfs /run/dev
    cp --archive /dev/null /dev/zero /dev/full /dev/random /dev/urandom /dev/tty /run/dev
    mkdir /run/dev/pts
    mkdir --mode=1777 /run/dev/shm
    mount -t devpts -o newinstance,nosuid,noexec,ptmxmode=666,mode=620 devpts /run/dev/pts
    ln -s pts/ptmx /run/dev/ptmx
    ln -s /proc/self/fd /run/dev/fd
    for stream in 0:stdin 1:stdout 2:stderr; do
      ln -s "/proc/self/fd/${stream%:*}" "/run/dev/${stream#*:}"
    done
    mount --move /run/dev /dev
    rmdir /run/dev

    # Not needed by any test. The first two hold much of what services leave, the Android tools are slow
    # to search, /boot can be a disk of its own, which would not become read-only below, in /sys the user
    # may change the resource limits of its other programs, and through /proc/pressure anyone may ask the
    # kernel to watch the load of the whole machine.
    for hidden in /var /snap /usr/local/lib/android /boot /sys /proc/pressure; do
      if [ -d "$hidden" ]; then mount -t tmpfs -o mode=755 tmpfs "$hidden"; fi
    done
    # Folders that the command can enter or open but not list differ from machine to machine. Each is
    # covered with an empty one. The check below stops if one is left.
    "${as_user[@]}" find / -ignore_readdir_race -path /proc -prune -o \
      -type d ! \( -readable -executable \) -prune \( -executable -o -uid "$2" \) -print0 > /run/unlistable
    mapfile -d "" -t unlistable < /run/unlistable
    rm /run/unlistable
    for folder in "${unlistable[@]}"; do
      printf "Covered with an empty folder, because it cannot be listed: %q\n" "$folder"
      mount -t tmpfs -o mode=755 tmpfs "$folder"
    done
    # Without "none", mount would look for the disk of /etc/fstab, whose device is no longer there.
    mount -o remount,bind,ro none /
    exec "${as_user[@]}" env --ignore-environment "${environment[@]}" bash "$4" --inside "${@:5}"
  ' bash "${GITHUB_STEP_SUMMARY:-}" "$(id -u)" "$(id -g)" "$0" "${GITHUB_ACTIONS:-}" "$memory_outside" "$@" &
  status=0
  wait "$!" || status=$?
  # Above 128, a signal ended systemd-run, and the run may go on without it.
  if [ "$status" -le 128 ]; then ended_by_itself=yes; fi
  exit "$status"
fi
expected_github_actions=$2
memory_outside=$3
shift 3

fail() {
  echo "without-network.sh: $1" >&2
  exit 1
}

[ "${GITHUB_ACTIONS:-}" = "$expected_github_actions" ] || fail 'the environment was not passed on'

addresses=$(ip -oneline address show up) || fail 'could not list the network interfaces'
[ -n "$addresses" ] || fail 'loopback is not up'
while read -r _ interface _; do
  [ "$interface" = lo ] || fail "there is a network interface besides loopback: $interface"
done <<<"$addresses"

routes=$(ip route show && ip -6 route show) || fail 'could not list the routes'
while read -r route; do
  [[ -z $route || " $route " == *' dev lo '* ]] || fail "a route leads out: $route"
done <<<"$routes"

# 192.0.2.1 is reserved for documentation, so it is never a real machine.
for host in pypi.org 192.0.2.1; do
  status=0
  curl --silent --noproxy '*' --max-time 10 --output /dev/null "https://$host/" || status=$?
  case $status in
    6 | 7) ;; # The name could not be looked up, or there was no way to connect.
    0) fail "$host can be reached" ;;
    *) fail "could not tell whether $host can be reached: curl ended with $status" ;;
  esac
done

# Asks for each kind of socket, and for the ways around that limit. A refused kind gives one certain
# error, whatever its type. The other calls are harmless: those by number have no valid arguments, and two
# only ask for the number of the process. The kernel or the limits may end a process that makes those two.
calls=$(
  python3 -I - <<'END'
import ctypes, errno, mmap, os, platform, socket, sys

if platform.machine() != "x86_64":
    sys.exit("the check of system calls is written for x86-64 only")

possible = []
for family in range(256):
    if family in (socket.AF_UNIX, socket.AF_INET, socket.AF_INET6, socket.AF_NETLINK):
        continue
    try:
        socket.socket(family, socket.SOCK_DGRAM).close()
    except OSError as error:
        if error.errno == errno.EAFNOSUPPORT:
            continue
    possible.append(f"make a socket of family {family}")

library = ctypes.CDLL(None, use_errno=True)
for number, name in ((425, "io_uring"), (248, "add_key"), (249, "request_key"), (250, "keyctl")):
    if library.syscall(number, -1, None, None, 0, 0) != -1 or ctypes.get_errno() not in (errno.EPERM, errno.ENOSYS):
        possible.append(f"use {name}")


def works(call):
    child = os.fork()
    if child == 0:
        os._exit(0 if call() > 0 else 1)
    return os.waitpid(child, 0)[1] == 0


code = mmap.mmap(-1, mmap.PAGESIZE, prot=mmap.PROT_READ | mmap.PROT_WRITE | mmap.PROT_EXEC)
code.write(b"\xb8\x14\x00\x00\x00\xcd\x80\xc3")  # mov eax, 20 (getpid); int 0x80; ret
if works(ctypes.CFUNCTYPE(ctypes.c_int)(ctypes.addressof(ctypes.c_char.from_buffer(code)))):
    possible.append("make 32-bit system calls")
X32_GETPID = 0x40000000 + 39
if works(lambda: library.syscall(X32_GETPID)):
    possible.append("make x32 system calls")

print(", ".join(possible) or "refused")
END
) || fail 'could not tell which sockets can be made'
[ -n "$calls" ] || fail 'could not tell which sockets can be made'
[ "$calls" = refused ] || fail "the command can still $calls"

# The real disk could be changed through the /proc of the processes outside. There, /proc/self is not
# the number this process has here. A subshell prints its own number and then becomes readlink.
numbers=$(echo "$BASHPID" && exec readlink /proc/self) || fail 'could not tell whose processes /proc shows'
[[ $numbers =~ ^([0-9]+)$'\n'([0-9]+)$ ]] || fail 'could not tell whose processes /proc shows'
[ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[2]}" ] || fail '/proc shows processes outside'

memory_inside=$(memory) || fail 'could not tell whose shared memory this is'
[[ $memory_inside =~ ^ipc:[^$'\n']+$'\n'device\ [0-9]+$'\n'device\ [0-9]+$ ]] || fail 'could not tell whose shared memory this is'
while read -r number; do
  [[ $'\n'$memory_outside$'\n' != *$'\n'"$number"$'\n'* ]] || fail "shared memory or /dev is the machine's own: $number"
done <<<"$memory_inside"

# Everywhere the command can go, on every file system; /proc holds no files of its own. A folder it can
# enter but not list could hide a socket file, and so could a closed one of its own, which it can open.
ways_out=$(
  find / -ignore_readdir_race -path /proc -prune -o \
    -type s -printf '%p (a socket file)\n' -o \
    -type p -printf '%p (a named pipe)\n' -o \
    \( -type b -o -type c \) \
    ! -path /dev/null ! -path /dev/zero ! -path /dev/full ! -path /dev/random ! -path /dev/urandom \
    ! -path /dev/tty ! -path /dev/pts/ptmx -printf '%p (a device)\n' -o \
    -type d ! \( -readable -executable \) -prune \( -executable -o -uid "$(id -u)" \) \
    -printf '%p (a folder that cannot be searched)\n'
) || fail 'could not look for socket files, named pipes and devices'
[ -z "$ways_out" ] || fail "there are, or could be, socket files, named pipes or devices: $ways_out
If no test needs what is there, add its folder to \"hidden\" in this script. Do not skip the check."

# What the command can change, asked of the kernel for each file and folder. Devices were looked at above,
# and a link only leads to something that is looked at itself. In /proc, what belongs to the command's
# own processes is left out, and the file with the last process number, which counts only those. This
# would miss a file of its own that it must first give itself the right to change. That is possible only
# on a disk that is neither covered nor read-only, and GitHub's machines have none.
own=(! -path /proc/sys/kernel/ns_last_pid)
for place in "$(pwd -P)"/{,*/*/}node_modules /run /tmp /dev/shm; do
  if [ -e "$place" ]; then own+=(! -path "$place" ! -path "$place/*"); fi
done
changeable=$(
  find / -ignore_readdir_race -path '/proc/[0-9]*' -prune -o \
    \( -type f -o -type d \) -writable "${own[@]}" ! -path "${GITHUB_STEP_SUMMARY:-}" -prune -print -o \
    -type d ! \( -readable -executable \) -prune
) || fail 'could not look for what the command can change'
[ -z "$changeable" ] || fail "the command can change more than it should: $changeable
If no test needs what is there, add its folder to \"hidden\" in this script. Do not skip the check."

grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status || fail 'the command could gain rights'
grep -q '^CapEff:[[:space:]]*0*$' /proc/self/status || fail 'the command has rights of its own'
for place in . "$HOME" "${GITHUB_PATH:-.}"; do
  [ ! -w "$place" ] || fail "$place can be changed"
done
[ "$$" = 1 ] || fail 'processes outside can be seen'
echo 'No network: only loopback is up, nothing outside can be reached, no unusual sockets, no key store, no socket files, named pipes or devices that lead out, shared memory and /dev are its own, no way to gain rights, and nothing can be changed except node_modules, the job summary and folders of its own.'

"$@"
