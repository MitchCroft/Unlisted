#!/usr/bin/env bash
# Temporary: breaks each measure in a copy of the script, and shows that the script stops.
S=.github/scripts/without-network.sh
try() { # name, sed program
  sed "$2" "$S" > "$RUNNER_TEMP/broken.sh"
  if cmp -s "$S" "$RUNNER_TEMP/broken.sh" && [ -n "$2" ]; then echo "NOT CHANGED: $1"; fi
  local start=$SECONDS out status=0
  out=$(bash "$RUNNER_TEMP/broken.sh" echo THE-COMMAND-RAN 2>&1) || status=$?
  echo "=== $1: status $status, $((SECONDS - start)) s"; echo "$out" | head -12
}
systemd-run --version | head -1; uname -r
bash -x "$S" bash -c 'date +%s.%N; ls -la /dev /dev/pts /dev/shm; mount | grep -v overlay | head -60; echo WRITABLE:; find / -path /proc -prune -o ! -type l -writable -print 2>/dev/null | grep -v node_modules/ | head -40; ulimit -a; grep -i seccomp /proc/self/status' 2>&1
echo "status $?"
try intact ''
try 'families not limited' '/RestrictAddressFamilies/d'
try 'other architectures allowed' '/SystemCallArchitectures/d'
try 'io_uring allowed' '/SystemCallFilter/d'
try 'IPC shared' 's/ --ipc / /'
try 'machine /dev' 's|mount --move /run/dev /dev|umount /run/dev/pts /run/dev|'
try 'machine shared memory' 's|mount --move /run/dev /dev|mount --bind /dev/shm /run/dev/shm; &|'
try 'folders not covered' 's|mount -t tmpfs -o mode=755 tmpfs "$folder"|:|'
try 'snap and var not in the list, but covered' 's|in /var /snap /usr/local/lib/android /sys/kernel/security|in /usr/local/lib/android /sys/kernel/security|'
sudo mkfifo -m 666 /opt/probe.pipe; try 'named pipe in /opt' ''; sudo rm /opt/probe.pipe
sudo mknod -m 666 /opt/probe.null c 1 3; try 'device in /opt' ''; sudo rm /opt/probe.null
sudo mkdir -m 711 /opt/probe-closed; try 'unlistable folder in /opt' ''; sudo rmdir /opt/probe-closed
exit 0
