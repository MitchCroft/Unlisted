#!/usr/bin/env bash
# Runs a command as the current user with no network except this machine's own loopback:
#
#   bash .github/scripts/without-network.sh npm test
#
# Needs Linux and sudo. The command and everything it starts share one empty network namespace. They
# cannot leave it: sudo no longer works for them, and they lose the user's extra groups, one of which
# (docker) would give a way out. Before the command starts, the script checks all of that.
set -euo pipefail

if [ "${1:-}" != --inside ]; then
  # The environment goes through standard input, because the sudo on GitHub's machines drops it even
  # when told to keep it. A test that no longer knows it runs in CI would skip instead of failing.
  env --null | sudo --non-interactive unshare --net -- bash -c '
    set -euo pipefail
    mapfile -d "" -t environment
    ip link set lo up
    exec setpriv --reuid "$1" --regid "$2" --clear-groups --no-new-privs \
      env --ignore-environment "${environment[@]}" bash "$3" --inside "${@:4}"
  ' bash "$(id -u)" "$(id -g)" "$0" "${GITHUB_ACTIONS:-}" "$@"
  exit
fi
expected_github_actions=$2
shift 2

fail() {
  echo "without-network.sh: $1" >&2
  exit 1
}

[ "${GITHUB_ACTIONS:-}" = "$expected_github_actions" ] || fail 'the environment was not passed on'
interfaces=$(ip -oneline address show up | awk '{ print $2 }' | sort -u)
[ "$interfaces" = lo ] || fail "expected only the loopback interface, found: $interfaces"
[ -z "$(ip route show)$(ip -6 route show | grep -v 'dev lo' || true)" ] || fail 'a route leads out'
if curl --silent --max-time 10 --output /dev/null https://pypi.org/; then
  fail 'pypi.org can be reached'
fi
if sudo --non-interactive true 2>/dev/null; then fail 'sudo still works'; fi
if [ -w /var/run/docker.sock ]; then fail 'Docker can still be used'; fi
echo "No network: only loopback is up, pypi.org cannot be reached, and sudo and Docker are unavailable."

exec "$@"
