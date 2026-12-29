S=.github/scripts/without-network.sh
echo "PROBE socket files outside /run and /tmp:"; awk '$8 ~ /^\// {print $8}' /proc/net/unix | sort -u | grep -vE '^/(var/)?run/|^/tmp/' | sed 's/^/PROBE   /'
echo "PROBE socket files in /run: $(awk '$8 ~ /^\/(var\/)?run\//' /proc/net/unix | wc -l)"
python3 -c 'import socket,time;s=socket.socket(socket.AF_UNIX);s.bind("/tmp/outside.sock");s.listen();time.sleep(60)' & sleep 1
bash $S bash -c '
 t() { if eval "$2" >/dev/null 2>&1; then echo "PROBE WORKED (bad): $1"; else echo "PROBE refused: $1"; fi; }
 t "write to GitHub actions code" "touch /home/runner/work/_actions/x"
 t "write to the runner" "touch \$(ls -d /home/runner/actions-runner* /home/runner/runners | head -1)/x"
 t "write to the npm cache" "mkdir -p ~/.npm/x"
 t "write to the checkout" "touch x"
 t "write to .git" "touch .git/x"
 t "write to GITHUB_PATH" "echo /x >> $GITHUB_PATH"
 t "write to GITHUB_ENV" "echo A=b >> $GITHUB_ENV"
 t "write to the tool cache" "touch /opt/hostedtoolcache/x"
 t "connect to a socket file outside" "python3 -c \"import socket;socket.socket(socket.AF_UNIX).connect(\\\"/tmp/outside.sock\\\")\""
 t "docker" "docker ps"
 t "remount" "mount -o remount,rw /"
 t "new user namespace, remount" "unshare -rm mount -o remount,bind,rw /"
 echo "PROBE processes seen: $(ls -d /proc/[0-9]* | wc -l)"
 findmnt -rn -o TARGET,OPTIONS | while read -r m o; do [ -w "$m" ] && echo "PROBE writable mount: $m"; done
 exit 37'; echo "PROBE exit status $?"
v() { sed "$2" $S > /tmp/variant.sh; cmp -s $S /tmp/variant.sh && echo "PROBE variant unchanged"; echo "PROBE without $1:"; bash /tmp/variant.sh echo "PROBE COMMAND RAN (bad)" 2>&1 | sed 's/^/PROBE   /'; }
cp $S .github/scripts/variant.sh
v() { sed "$2" $S > .github/scripts/variant.sh; echo "PROBE without $1:"; bash .github/scripts/variant.sh echo "COMMAND RAN (bad)" 2>&1 | sed 's/^/PROBE   /'; }
v "--net" 's/unshare --net/unshare/'
v "--pid" 's/ --pid --fork --mount-proc//'
v "read-only disk" '/remount,bind,ro/d'
v "no-new-privs" 's/ --no-new-privs//'
v "loopback" '/ip link set lo up/d'
v "environment" 's/env --null/printf ""/'
exit 1
