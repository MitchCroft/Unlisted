#!/usr/bin/env bash
# TEMPORARY: proves what without-network.sh does on GitHub's machine. Removed in the next commit.
S=.github/scripts/without-network.sh
C=.github/scripts/copy.sh
say() { echo "=== $*"; }
broken() { # name, sed expression
  say "BROKEN: $1"
  sed "$2" $S > $C
  cmp -s $S $C && echo "SED CHANGED NOTHING"
  timeout 120 bash $C echo THE-COMMAND-RAN 2>&1 | cut -c1-300 | head -12
  echo "status ${PIPESTATUS[0]}"
}
units() { systemctl list-units --all --no-legend 'without-network-*' | cut -c1-70; }

broken '/boot is covered' 's/^fail() {/ls -A \/boot | wc -l; cut -d" " -f5,6 \/proc\/self\/mountinfo | tail -9; fail() {/'
for signal in INT TERM HUP; do
  say "SIGNAL $signal to the script"
  python3 -c 'import os, signal
signal.signal(signal.SIGINT, signal.SIG_DFL)
os.execvp("bash", ["bash", "'$S'", "sleep", "300"])' > /dev/null 2>&1 & p=$!
  sleep 25; units; pgrep -a sleep; date +%T.%N; kill -$signal $p; wait $p; echo "status $?"; date +%T.%N; say after; units; pgrep -a sleep
done
say 'TIME LIMIT, script killed'
sed 's/RuntimeMaxSec=30min/RuntimeMaxSec=25s/' $S > $C
bash $C sleep 300 > /dev/null 2>&1 & p=$!
sleep 18; units; kill -KILL $p; sudo pkill -KILL -x systemd-run; sleep 2; say 'still there'; units; pgrep -a sleep; sleep 10; say after; units; pgrep -a sleep
rm -f $C
say END
