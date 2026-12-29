#!/usr/bin/env bash
# Runs a command as the current user, cut off from the network and from the rest of the machine:
#
#   bash .github/scripts/without-network.sh npm test
#
# Needs Linux and sudo. The command and everything it starts:
#
# - have no network except a loopback of their own;
# - cannot see other processes, or gain rights through sudo or a group such as docker;
# - find /run, /tmp, /var, /snap and the Android tools empty. Services leave socket files in the first
#   three, and a socket file works without a network, so it could be used to ask a service outside to
#   connect for them. The rest of the machine is searched for socket files;
# - can read the rest of the disk but change only node_modules folders, shared memory and the job
#   summary, so that nothing they leave behind runs in a later step. Everything in /run and /tmp is
#   gone when the command ends.
#
# Before the command starts, the script checks this, and stops if a check fails or cannot be made. It
# is not a virtual machine: it does not protect against a flaw in the kernel.
set -euo pipefail

if [ "${1:-}" != --inside ]; then
  # The environment goes through standard input, because the sudo on GitHub's machines drops it even
  # when told to keep it. A test that no longer knows it runs in CI would skip instead of failing.
  env --null | sudo --non-interactive unshare --net --mount --pid --fork --mount-proc -- bash -c '
    set -euo pipefail
    mapfile -d "" -t environment
    ip link set lo up
    for writable in node_modules */*/node_modules "$1"; do
      if [ -e "$writable" ]; then mount --bind "$writable" "$writable"; fi
    done
    mount -t tmpfs tmpfs /run
    mount -t tmpfs tmpfs /tmp
    # Not needed by any test. /var, and on some GitHub machines /snap, hold folders that cannot be
    # listed, which would stop the check below. The Android tools are slow to search.
    for hidden in /var /snap /usr/local/lib/android; do
      if [ -d "$hidden" ]; then mount -t tmpfs -o mode=755 tmpfs "$hidden"; fi
    done
    mount -o remount,bind,ro /
    exec setpriv --reuid "$2" --regid "$3" --clear-groups --no-new-privs \
      env --ignore-environment "${environment[@]}" bash "$4" --inside "${@:5}"
  ' bash "${GITHUB_STEP_SUMMARY:-}" "$(id -u)" "$(id -g)" "$0" "${GITHUB_ACTIONS:-}" "$@"
  exit
fi
expected_github_actions=$2
shift 2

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

# The real disk could be changed through the /proc of the processes outside. There, /proc/self is not
# the number this process has here. A subshell prints its own number and then becomes readlink.
numbers=$(echo "$BASHPID" && exec readlink /proc/self) || fail 'could not tell whose processes /proc shows'
[[ $numbers =~ ^([0-9]+)$'\n'([0-9]+)$ ]] || fail 'could not tell whose processes /proc shows'
[ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[2]}" ] || fail '/proc shows processes outside'

# Everywhere the command can go, on every file system; /proc holds no files of its own. A folder it can
# enter but not list could hide a socket file, and so could a closed one of its own, which it can open.
sockets=$(
  find / -ignore_readdir_race -path /proc -prune -o \
    -type s -printf '%p (a socket file)\n' -o \
    -type d ! \( -readable -executable \) -prune \( -executable -o -uid "$(id -u)" \) \
    -printf '%p (a folder that cannot be searched)\n'
) || fail 'could not look for socket files'
[ -z "$sockets" ] || fail "there are, or could be, socket files: $sockets
If no test needs what is there, add the folder to \"hidden\" in this script. Do not skip the check."

grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status || fail 'the command could gain rights'
grep -q '^CapEff:[[:space:]]*0*$' /proc/self/status || fail 'the command has rights of its own'
for place in . "$HOME" "${GITHUB_PATH:-.}"; do
  [ ! -w "$place" ] || fail "$place can be changed"
done
[ "$$" = 1 ] || fail 'processes outside can be seen'
echo 'No network: only loopback is up, nothing outside can be reached, no socket files, no way to gain rights, and the disk is read-only except node_modules, shared memory and the job summary.'

"$@"
