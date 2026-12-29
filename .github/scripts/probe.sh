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
systemctl --version | head -1; uname -r; systemctl is-system-running
say MOUNTS-OUTSIDE; findmnt --raw -o TARGET,FSTYPE,OPTIONS | cut -c1-120
say PLAIN; time bash $S bash -c 'echo THE-COMMAND-RAN; echo MOUNTS; cut -d" " -f5,6 /proc/self/mountinfo; ls -la /proc/pressure; ls -A /sys | wc -l; cat /proc/self/cgroup' 2>&1
broken 'sys not covered' 's#android /sys /proc#android /sys/kernel/security /proc#'
broken 'pressure not covered' 's#/sys /proc/pressure; do#/sys; do#'
broken 'keys all' 's# add_key request_key keyctl##'
broken 'add_key only' "s# add_key request_key# request_key#"
broken 'request_key only' "s# add_key request_key# add_key#"
broken 'keyctl only' "s# request_key keyctl# request_key#"
sudo mkdir -p /opt/w; sudo mount -t tmpfs -o mode=1777 tmpfs /opt/w
broken 'writable mount in /opt' '1s/$/ /'
sudo umount /opt/w; sudo rmdir /opt/w

for change in '1s/$/ /' '/DefaultDependencies=no \\/d'; do
  say "DEPENDENCIES with $change"
  sed "$change" $S > $C
  bash $C sleep 40 > /dev/null 2>&1 & 
  sleep 22
  u=$(units | awk '{print $1}'); echo "unit $u"
  systemctl show "$u" -p DefaultDependencies,Requires,Wants,After,Conflicts,RuntimeMaxUSec,KillSignal
  wait
done

say 'END systemd-run only'
bash $S sleep 300 > /dev/null 2>&1 & p=$!
sleep 22; units; sudo pkill -KILL -x systemd-run; wait $p; echo "status $?"; sleep 1; say after; units; pgrep -a sleep
for signal in INT TERM; do
  say "SIGNAL $signal to the script"
  setsid bash -c "trap - INT; exec bash $S sleep 300" > /dev/null 2>&1 & 
  sleep 22; units; p=$(pgrep -f "^bash $S sleep 300" | head -1); kill -$signal "$p"; sleep 3; say after; units; pgrep -a sleep
done
say 'OLD script, systemd-run ended'
git show origin/main:$S > $C 2>/dev/null || { git fetch -q --depth 1 origin main; git show FETCH_HEAD:$S > $C; }
bash $C sleep 20 > /dev/null 2>&1 & p=$!
sleep 10; sudo pkill -KILL -x systemd-run; wait $p; sleep 1; pgrep -a sleep; sleep 15
say 'TIME LIMIT, script killed'
sed 's/RuntimeMaxSec=30min/RuntimeMaxSec=15s/' $S > $C
bash $C sleep 300 > /dev/null 2>&1 & p=$!
sleep 5; units; kill -KILL $p; sudo pkill -KILL -x systemd-run; sleep 1; say 'still there'; units; sleep 8; say after; units; pgrep -a sleep
say 'TIME LIMIT, status'
bash $C sleep 300; echo "status $?"

say SOCKETPAIR
lsmod | awk '{print $1}' | sort > /tmp/before
cat > .github/scripts/pair.py <<'P'
import errno, socket
seen = {}
for family in range(256):
    for kind in (1, 2, 3, 4, 5):
        try:
            a, b = socket.socketpair(family, kind)
            print("MADE", family, kind); a.close(); b.close()
        except OSError as e:
            seen.setdefault(errno.errorcode.get(e.errno, e.errno), set()).add(family)
for k, v in seen.items(): print(k, sorted(v))
P
bash $S python3 -I .github/scripts/pair.py
lsmod | awk '{print $1}' | sort > /tmp/after; diff /tmp/before /tmp/after
rm -f $C .github/scripts/pair.py
say END
