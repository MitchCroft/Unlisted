#!/usr/bin/env bash
# Builds the container image and tries what docs/install.md promises, with the compose files that people
# use. The workflow .github/workflows/image.yml runs it.
#
# It needs Docker 25 with Compose 2.24, or newer ones, and curl, jq and openssl. Everything that it makes in Docker
# begins with "unlisted-smoke-test", and is gone at the end. It takes about 10 minutes.
#
# The removal tool writes letters here, always in a container without a way to the internet. Nothing is
# sent, and all people and passwords are made up.
set -euo pipefail

repository=$(cd "$(dirname "$0")/.." && pwd)
readonly repository
readonly image=unlisted-smoke-test:local
readonly network=unlisted-smoke-test-proxy
readonly proxy=unlisted-smoke-test-nginx
readonly alone=unlisted-smoke-test-alone
readonly volume=unlisted-smoke-test-alone
# The digest decides; the version is for readers. It is the web server of the test, and in no image of ours.
readonly nginx=nginx:1.30.9-trixie@sha256:3365b0811db5367912f2591c660ec6b4ec3795f3a9e02f675104d1bd25bbb652
# Its containers and volumes, whatever name the compose file gives, so that a real one is left alone.
export COMPOSE_PROJECT_NAME=unlisted-smoke-test
# Settings of whoever runs this would make it another test.
unset COMPOSE_FILE COMPOSE_PROFILES "${!UNLISTED_@}"

work=$(mktemp -d)
readonly work

in_container=/app/apps/server/src/smoke-test.test-helper.ts
readonly in_container
readonly job_check=apps/server/src/job-isolation/cli.ts

step() { printf '\n== %s\n' "$*"; }
ok() { printf '   ok: %s\n' "$*"; }
# The rest is tried all the same, so that one run shows everything that is wrong.
failures=0
wrong() {
  printf '   WRONG: %s\n' "$*" >&2
  failures=$((failures + 1))
}
# For what everything after it needs.
fail() {
  printf '\nFAILED: %s\n' "$*" >&2
  exit 1
}

show_what_happened() {
  if [ -d "$work/install" ]; then
    (cd "$work/install" && docker compose ps --all && docker compose logs --no-color --tail 60) || true
  fi
  for name in "$alone" "$proxy"; do
    if docker container inspect "$name" > /dev/null 2>&1; then docker logs --tail 40 "$name" || true; fi
  done
}

clean_up() {
  local code=$?
  trap - EXIT
  set +e
  if [ "$code" -ne 0 ]; then show_what_happened >&2 2>&1; fi
  docker container rm --force "$alone" "$proxy" > /dev/null 2>&1
  if [ -d "$work/install" ]; then
    (cd "$work/install" && docker compose down --volumes --remove-orphans --timeout 20 > /dev/null 2>&1)
  fi
  docker volume rm "$volume" > /dev/null 2>&1
  docker network rm "$network" > /dev/null 2>&1
  docker image rm "$image" > /dev/null 2>&1
  rm -rf -- "$work"
  exit "$code"
}
trap clean_up EXIT

# expect <what> <wanted> <found>
expect() {
  if [ "$2" = "$3" ]; then ok "$1"; else wrong "$1: expected '$2', found '$3'"; fi
}

# expect_in <what> <text to find> <where>
expect_in() {
  if grep --quiet --fixed-strings -- "$2" <<< "$3"; then ok "$1"; else wrong "$1: no '$2' in: $3"; fi
}

# expect_not_in <what> <text not to find> <where>
expect_not_in() {
  if grep --quiet --fixed-strings -- "$2" <<< "$3"; then wrong "$1: '$2' is in: $3"; else ok "$1"; fi
}

# must_fail <what> <command...>: prints what the command said.
must_fail() {
  local what=$1 said
  shift
  if said=$("$@" 2>&1); then fail "$what: it should have failed, and said: $said"; fi
  printf '%s\n' "$said"
}

# The command of the guide that begins with this. So what is tried is what people run.
from_guide() {
  local found
  found=$(grep --max-count=1 --fixed-strings -- "$1" "$repository/docs/install.md") ||
    fail "docs/install.md has no command with $1"
  printf '%s\n' "$found"
}

service() { docker compose exec -T unlisted "$@"; }
helper() { service node --import tsx "$in_container" "$@"; }
container_of() { docker compose ps --all --quiet "$1"; }
up() { docker compose up --detach --wait --wait-timeout 180 > "$work/up.txt" 2>&1 || {
  cat "$work/up.txt" >&2
  fail "The containers did not become healthy"
}; }

# Every warning and error of the app since its container was made. A healthy one has none.
problems() {
  local log
  log=$(docker compose logs --no-log-prefix unlisted)
  grep --quiet 'Unlisted server started' <<< "$log" || echo 'The log cannot be read'
  grep -E '"level":"(warn|error)"' <<< "$log" || true
}

# ---------------------------------------------------------------------------------------------------
step 'Build the image, from a folder with files that must not get into it'

readonly source=$work/source
marker=smoke-test-marker-$(openssl rand -hex 12)
readonly marker
mkdir "$source"
(cd "$repository" && git ls-files -z --cached --others --exclude-standard |
  while IFS= read -r -d '' file; do if [ -f "$file" ]; then printf '%s\0' "$file"; fi; done |
  tar --null --files-from=- --create --file=-) | tar --extract --file=- --directory="$source"
for left_behind in .env unlisted_key.txt unlisted_database.txt data/unlisted.db apps/server/.env \
  apps/server/src/.env apps/server/src/server.key apps/web/public/.env packages/db/src/left.db \
  packages/core/notes.txt; do
  mkdir -p "$source/$(dirname "$left_behind")"
  printf 'SECRET=%s\n' "$marker" > "$source/$left_behind"
done
docker build --progress=plain --tag "$image" "$source"

step 'What is in the image'

# Every layer, with what a later one hides, and the settings and the history.
mkdir "$work/image"
docker image save "$image" | tar --extract --file=- --directory="$work/image"
readable() {
  find "$work/image" -type f -print0 | while IFS= read -r -d '' file; do
    if gzip --test "$file" 2> /dev/null; then gzip --decompress --stdout "$file"; else cat "$file"; fi
  done
}
count() { readable | { grep --text --count --fixed-strings -- "$1" || true; }; }
# First something that is there, or the next line would prove nothing.
[ "$(count 'START-30')" -gt 0 ] || fail 'The layers of the image could not be read'
expect 'no file that was only lying around, in no layer and not in the history' 0 "$(count "$marker")"
settings=$(docker image inspect "$image")
expect 'the image has no key and no address of a database' 0 \
  "$(jq '[.[0].Config.Env[] | select(test("SECRET|KEY|PASSWORD|TOKEN|DATABASE"))] | length' <<< "$settings")"
expect 'no volume of its own, which would hide a forgotten one' 0 \
  "$(jq '.[0].Config.Volumes // {} | length' <<< "$settings")"
expect 'not root' 1000:1000 "$(jq --raw-output '.[0].Config.User' <<< "$settings")"

in_image() { docker run --rm --entrypoint sh "$image" -c "$1"; }
version=$(jq --raw-output .version "$repository/upstream.lock.json")
expect 'the removal tool is there in the pinned version, with the list of its files' yes \
  "$(in_image "test -s /opt/unlisted/upstream/fuck_data_brokers-$version.dist-info/RECORD && echo yes")"
expect 'its files have no compiled ones beside them' '' \
  "$(in_image 'find /opt/unlisted -name "__pycache__"')"
expect_in 'the Python of the system is 3.13' 'Python 3.13.' "$(in_image '/usr/bin/python3 --version')"
expect 'Node belongs to root, and others can only run it' '711 root:root' \
  "$(in_image 'stat -c "%a %U:%G" /usr/local/bin/node')"
# Without a read-only file system, which would hide a wrong right.
expect 'the user of the app can change its data, and nothing of the app, the tool or the system' /data \
  "$(in_image 'find /data /app /opt /usr /etc -writable -not -type l 2> /dev/null')"
expect 'the tests and the repository automation are not in it' '' \
  "$(in_image 'find /app/apps /app/packages "(" -name "*.test.ts" -o -name "*.test-helper.*" -o -name repo-automation ")"')"

step 'A release of the tool with another hash'

hash=$(jq --raw-output .wheel.sha256 "$repository/upstream.lock.json")
other=$(tr '0-9a-f' '1-9a-f0' <<< "$hash")
sed --in-place "s/$hash/$other/" "$source/upstream.lock.json"
said=$(must_fail 'another hash' docker build --progress=plain --target upstream "$source")
expect_in 'is refused, and no image is made' 'DO NOT MATCH THE HASHES' "$said"

# ---------------------------------------------------------------------------------------------------
step 'The check for the limits of jobs, inside the container'

said=$(docker run --rm "$image" "$job_check") || fail "It says no: $said"
expect_in 'yes, with the usual settings of Docker' 'Yes, jobs can run on this system.' "$said"
printf '%s\n' "$said" | sed 's/^/      /'
said=$(docker run --rm --user 12345:12345 "$image" "$job_check") || fail "It says no: $said"
expect_in 'yes, as another user' 'Yes, jobs can run on this system.' "$said"

# As on a kernel without Landlock.
cat > "$work/no-landlock.json" << 'JSON'
{
  "defaultAction": "SCMP_ACT_ALLOW",
  "syscalls": [
    {
      "names": ["landlock_create_ruleset", "landlock_add_rule", "landlock_restrict_self"],
      "action": "SCMP_ACT_ERRNO",
      "errnoRet": 38
    }
  ]
}
JSON
said=$(must_fail 'without Landlock' \
  docker run --rm --security-opt "seccomp=$work/no-landlock.json" "$image" "$job_check")
expect_in 'no, where the system cannot limit files' 'JOB-01' "$said"

step 'Starts that have to be refused'

key=$(openssl rand -base64 32)
readonly key
# With a limit, because one that is not refused would go on for ever.
start() {
  local code=0
  timeout 90 docker run --rm --name "$alone" --env BASE_URL=http://localhost:3000 "$@" || code=$?
  docker container rm --force --volumes "$alone" > /dev/null 2>&1 || true
  return "$code"
}
said=$(must_fail 'without a volume' start --env "SECRET_KEY=$key" "$image")
expect_in 'without a volume' '"problemCode":"START-30"' "$said"
said=$(must_fail 'with a data folder in memory' \
  start --env "SECRET_KEY=$key" --tmpfs /data:uid=1000,gid=1000,mode=700 "$image")
expect_in 'with a data folder in memory' '"problemCode":"START-30"' "$said"
said=$(must_fail 'with a volume that has no name' start --env "SECRET_KEY=$key" --volume /data "$image")
expect_in 'with a volume that has no name' 'is on a volume without a name' "$said"
said=$(must_fail 'without a key' start --volume "$volume:/data" "$image")
expect_in 'without a key' '"problemCode":"START-01"' "$said"

step 'Weaker protection, on a system that cannot limit files'

# start_weaker [option of docker run...]: sets $log to what the app says, and $programs to who shows the
# variables of the app to other programs. The app, what it starts, and what a health check would be are
# asked, and as a comparison a program that everybody may read.
start_weaker() {
  docker run --detach --name "$alone" --volume "$volume:/data" --env BASE_URL=http://localhost:3000 \
    --env "SECRET_KEY=$key" --env JOB_ISOLATION=weaker \
    --security-opt "seccomp=$work/no-landlock.json" "$@" "$image" > /dev/null
  for _try in $(seq 60); do
    [ "$(docker inspect --format '{{.State.Health.Status}}' "$alone")" = healthy ] && break
    sleep 1
  done
  expect 'the app starts, and the health check of the image says so' healthy \
    "$(docker inspect --format '{{.State.Health.Status}}' "$alone")"
  log=$(docker logs "$alone")
  docker exec --detach "$alone" node -e 'setTimeout(() => {}, 60000)'
  docker exec --detach "$alone" sleep 60
  sleep 1
  programs=$(docker exec --interactive "$alone" sh << 'SH'
for process in /proc/[0-9]*; do
  name=$(tr '\0' ' ' < "$process/cmdline") 2> /dev/null || continue
  case $name in "" | sh*) continue ;; esac
  if cat "$process/environ" > /dev/null 2>&1; then echo "OPEN $name"; else echo "closed $name"; fi
done
SH
  )
  printf '%s\n' "$programs" | sed 's/^/      /'
  docker exec "$alone" grep -E '^(Uid|Cap|NoNewPrivs)' /proc/1/status | sed 's/^/      /'
  docker container rm --force "$alone" > /dev/null
}
printf '      Linux %s, fs.suid_dumpable=%s, %s\n' "$(uname -r)" "$(cat /proc/sys/fs/suid_dumpable)" \
  "$(docker version --format '{{range .Server.Components}}{{.Name}} {{.Version}} {{end}}')"

# With the one option that START-31 names.
start_weaker --cap-drop ALL
expect_in 'it warns' '"problemCode":"JOB-03"' "$log"
expect_not_in 'it finds its key out of the reach of a job' 'It can also read SECRET_KEY' "$log"
expect_in 'the server is among those that were asked' 'closed node --import tsx' "$programs"
expect_in 'and so is what a health check starts' 'closed node -e' "$programs"
expect 'no other program than the one for comparison shows the variables of the app' 'OPEN sleep 60 ' \
  "$(grep OPEN <<< "$programs")"

# Without it, a job could read the key.
readonly weaker=(--env "SECRET_KEY=$key" --env JOB_ISOLATION=weaker --volume "$volume:/data"
  --security-opt "seccomp=$work/no-landlock.json")
said=$(must_fail 'with a plain docker run' start "${weaker[@]}" "$image")
expect_in 'with a plain docker run it does not start' '"problemCode":"START-31"' "$said"
said=$(must_fail 'with no-new-privileges alone' \
  start "${weaker[@]}" --security-opt no-new-privileges "$image")
expect_in 'nor with no-new-privileges alone' '"problemCode":"START-31"' "$said"
said=$(must_fail 'the check with a plain docker run' start "${weaker[@]}" "$image" "$job_check")
expect_in 'and the check says so before' 'No, the app does not start like this.' "$said"

# ---------------------------------------------------------------------------------------------------
step 'A new installation, from the compose file alone'

mkdir "$work/install"
cd "$work/install"
cp "$repository/docker-compose.yml" .
echo "UNLISTED_IMAGE=$image" > .env
make_key=$(from_guide 'openssl rand -base64 32 > unlisted_key.txt')
bash -c "$make_key"
key_before=$(sudo cat unlisted_key.txt | sha256sum)
must_fail 'the command for the key, a second time' bash -c "$make_key" > /dev/null
expect 'the command for the key does not replace the one that is there' "$key_before" \
  "$(sudo cat unlisted_key.txt | sha256sum)"
up
ok 'it becomes healthy'
site=http://127.0.0.1:3000
expect '/healthz answers' ok "$(curl --silent --fail "$site/healthz" | jq --raw-output .status)"
page=$(curl --silent --fail "$site/")
expect_in 'the web app is there' '<title>Unlisted' "$page"
script=$(grep --only-matching --max-count=1 '/assets/[^"]*\.js' <<< "$page" | head -n 1)
expect 'and its files are' 200 "$(curl --silent --output /dev/null --write-out '%{http_code}' "$site$script")"
expect_not_in 'no HSTS' 'strict-transport-security' \
  "$(curl --silent --head "$site/" | tr '[:upper:]' '[:lower:]')"

app=$(container_of unlisted)
settings=$(docker inspect "$app")
of_app() { jq --raw-output ".[0] | $1" <<< "$settings"; }
expect 'only this computer reaches it' '127.0.0.1:3000' \
  "$(of_app '[.NetworkSettings.Ports[][]? | .HostIp + ":" + .HostPort] | join(" ")')"
expect 'it starts again after a crash' unless-stopped "$(of_app .HostConfig.RestartPolicy.Name)"
expect 'it has 15 seconds to stop' 15 "$(of_app .Config.StopTimeout)"
expect 'its file system is read-only' true "$(of_app .HostConfig.ReadonlyRootfs)"
expect 'it gets the key and its volume, and nothing else of the computer' '/data /run/secrets/unlisted_key' \
  "$(of_app '[.Mounts[].Destination] | sort | join(" ")')"
expect_not_in 'the key is not in the settings of the container' "$(sudo cat unlisted_key.txt)" "$settings"
expect_not_in 'nor in the log' "$(sudo cat unlisted_key.txt)" "$(docker compose logs)"

said=$(service sh -c 'grep -E "^(Uid|CapPrm|CapEff|CapBnd|NoNewPrivs|Seccomp):" /proc/1/status | tr -s "\t " " "
  tr "\0" " " < /proc/1/cmdline')
expect 'the server runs directly, not as root, without any special right' \
  "Uid: 1000 1000 1000 1000
CapPrm: 0000000000000000
CapEff: 0000000000000000
CapBnd: 0000000000000000
NoNewPrivs: 1
Seccomp: 2
node --import tsx apps/server/src/main.ts " "$said"
said=$(service sh -c 'for folder in / /app /app/apps/server/src /opt/unlisted/upstream /etc /usr/bin /home/node; do
  (: > "$folder/smoke-test") 2> /dev/null && echo "$folder"; done; : > /tmp/smoke-test && : > /data/smoke-test &&
  rm /tmp/smoke-test /data/smoke-test && echo done')
expect 'it can write to /tmp and /data, and nowhere else' 'done' "$said"
said=$(docker compose run --rm --no-deps unlisted "$job_check" 2> /dev/null) || fail "It says no: $said"
expect_in 'jobs can run with these settings' 'Yes, jobs can run on this system.' "$said"
expect 'nothing in the log is a warning or an error' '' "$(problems)"

step 'The way back in for the only admin'

# ask_app <path> <what is sent, as JSON>: prints the status of the answer.
ask_app() {
  curl --silent --output /dev/null --write-out '%{http_code}' --max-time 20 \
    --header 'Origin: http://localhost:3000' --json "$2" "http://localhost:3000$1"
}
readonly cli=apps/server/src/way-back/cli.ts
way_back=$(from_guide "$cli")
readonly way_back
said=$(must_fail 'without an admin' bash -c "$way_back")
expect_in 'without an admin, it says what helps' 'No active admin has a password' "$said"
code=$(docker compose logs --no-log-prefix unlisted | grep '"setupCode"' | tail -n 1 | jq --raw-output .setupCode)
expect 'the first admin is there' 204 "$(ask_app /api/first-admin "$(jq --null-input --arg code "$code" \
  '{code: $code, displayName: "Ann Example", email: "ann@example.org", password: "the old made-up password"}')")"
said=$(bash -c "$way_back" 2>&1) || fail "The command for a new password says no: $said"
expect_in 'the command of the guide shows a link' 'http://localhost:3000/link#' "$said"
first=$(sed -n 's/^http.*#//p' <<< "$said" | tr -d '\r')
# As somebody sees it, with a terminal.
said=$(timeout 60 script --quiet --return --command "$way_back" /dev/null 2>&1) ||
  fail "With a terminal it says no: $said"
token=$(sed -n 's/^http.*#//p' <<< "$said" | tr -d '\r')
expect 'also in a terminal, and this ends the one before' 409 "$(ask_app /api/links/look "{\"token\":\"$first\"}")"
expect 'the link opens' 200 "$(ask_app /api/links/look "{\"token\":\"$token\"}")"
expect 'and gives a new password' 204 \
  "$(ask_app /api/links/password "{\"token\":\"$token\",\"password\":\"the new made-up password\"}")"
expect 'with which the admin signs in' 200 \
  "$(ask_app /api/session '{"email":"ann@example.org","password":"the new made-up password"}')"
expect_not_in 'no link is in the log' "$first" "$(docker compose logs)"
expect_not_in 'nor the other one' "$token" "$(docker compose logs)"
said=$(must_fail 'the command in a container of its own' docker compose run --rm --no-deps unlisted "$cli")
expect_in 'where the log would have the link, there is none' 'It would be in the log of this container' "$said"
must_fail 'the command as root' docker compose exec --user 0 -T unlisted node --import tsx "$cli" > /dev/null
expect 'all files of the database still belong to the app, and to nobody else' '600 1000:1000' \
  "$(service sh -c 'stat -c "%a %u:%g" /data/unlisted.db*' | sort --unique)"
expect 'nothing in the log is a warning or an error' '' "$(problems)"

# ---------------------------------------------------------------------------------------------------
step 'A job that writes letters, without a network'

# The same installation, without a way out, and with the helper of this test.
cat > no-network.yml << YAML
services:
  unlisted:
    ports: !reset []
    network_mode: none
    volumes:
      - $repository/apps/server/src/smoke-test.test-helper.ts:$in_container:ro
YAML
export COMPOSE_FILE=docker-compose.yml:no-network.yml
up
person=$(helper add-person)
job=$(helper prepare "$person")
expect 'the job is done' 'done' "$(helper wait "$person" "$job")"
letters=$(helper letters "$person")
if [[ $letters =~ ^[1-9][0-9]*\ wait,\ 0\ sent$ ]]; then ok "letters: $letters"; else wrong "letters: $letters"; fi
expect 'nothing in the log is a warning or an error' '' "$(problems)"

step 'Stop, and start again'

from=$SECONDS
docker compose stop 2> /dev/null
[ $((SECONDS - from)) -lt 12 ] || wrong 'the stop took too long'
expect 'it stops by itself, and cleanly' 0 "$(docker inspect --format '{{.State.ExitCode}}' "$(container_of unlisted)")"
docker compose down 2> /dev/null
expect 'the container is gone' '' "$(container_of unlisted)"
up
expect 'the person and the letters are still there' "$letters" "$(helper letters "$person")"
expect 'and the job too' 'done' "$(helper state "$person" "$job")"
job=$(helper prepare "$person")
expect 'the next job runs' 'done' "$(helper wait "$person" "$job")"
expect 'nothing in the log is a warning or an error' '' "$(problems)"
docker compose down --volumes 2> /dev/null

step 'Weaker protection with the compose file, as in the guide'

cp .env before.env
bash -c "$(from_guide 'UNLISTED_SECRET_KEY=%s')"
sed -n '/^ *```yaml$/,/^ *```$/p' "$repository/docs/install.md" |
  awk '/```yaml/ { block = ""; next } /```/ { if (block ~ /JOB_ISOLATION: weaker/) printf "%s", block; next }
    { block = block $0 "\n" }' > docker-compose.override.yml
grep --quiet 'JOB_ISOLATION: weaker' docker-compose.override.yml || fail 'The guide has no file for weaker protection'
cat > no-landlock.yml << YAML
services:
  unlisted:
    security_opt:
      - seccomp:$work/no-landlock.json
YAML
export COMPOSE_FILE=docker-compose.yml:no-network.yml:no-landlock.yml:docker-compose.override.yml
up
ok 'it becomes healthy'
expect_in 'it warns' '"problemCode":"JOB-03"' "$(problems)"
expect_not_in 'and finds its key out of the reach of a job' 'It can also read SECRET_KEY' "$(problems)"
expect 'the file with the key is not in the container' '' "$(service sh -c 'ls -A /run/secrets 2> /dev/null || true')"
docker compose down --volumes 2> /dev/null
rm docker-compose.override.yml
mv before.env .env

# ---------------------------------------------------------------------------------------------------
step 'With Postgres'

cp "$repository/docker-compose.postgres.yml" .
bash -c "$(from_guide 'openssl rand -hex 24')"
# Only the network between the two is left, and that one leads nowhere.
cat > no-way-out.yml << YAML
services:
  unlisted:
    ports: !reset []
    networks: !override [database]
    volumes:
      - $repository/apps/server/src/smoke-test.test-helper.ts:$in_container:ro
YAML
export COMPOSE_FILE=docker-compose.yml:docker-compose.postgres.yml:no-way-out.yml
up
ok 'both become healthy'
ask() { docker compose exec -T postgres psql --username unlisted --no-align --tuples-only --command "$1"; }
said=$(must_fail 'the command for a new password' bash -c "$way_back")
expect_in 'the command for a new password reads Postgres too' 'No active admin has a password' "$said"
person=$(helper add-person)
expect 'the data is in Postgres' 1 "$(ask 'select count(*) from person')"
expect 'and there is no SQLite file' '' "$(service find /data -name '*.db')"
expect_not_in 'its password is not in the settings of a container' "$(sudo cat unlisted_postgres_password.txt)" \
  "$(docker inspect "$(container_of unlisted)" "$(container_of postgres)")"
expect 'nothing in the log is a warning or an error' '' "$(problems)"

step 'Stop everything while a job is at work'

# A job takes only seconds, so it can be over before the stop comes. Then the next one is tried.
state=''
for _try in $(seq 5); do
  job=$(helper prepare "$person")
  for _look in $(seq 100); do
    [ "$(ask "select state from job where id = '$job'")" = queued ] || break
    sleep 0.1
  done
  docker compose stop 2> /dev/null
  expect 'the app stops cleanly' 0 "$(docker inspect --format '{{.State.ExitCode}}' "$(container_of unlisted)")"
  up
  state=$(helper state "$person" "$job")
  [ "$state" = 'done' ] || break
done
expect 'the job was cut off, and that was written down before Postgres stopped' failed "$state"
job=$(helper prepare "$person")
expect 'so the next job of this person runs' 'done' "$(helper wait "$person" "$job")"
docker compose down --volumes 2> /dev/null

# ---------------------------------------------------------------------------------------------------
step 'Behind a reverse proxy'

cp "$repository/docker-compose.proxy.yml" .
# The addresses that Docker hands out by itself are in the upper half, so that none of them is the proxy's.
docker network create --subnet 172.30.230.0/24 --ip-range 172.30.230.128/25 "$network" > /dev/null
cat > .env << ENV
UNLISTED_IMAGE=$image
UNLISTED_URL=https://unlisted.example.org
UNLISTED_PROXY_NETWORK=$network
UNLISTED_TRUSTED_PROXIES=172.30.230.2
ENV
export COMPOSE_FILE=docker-compose.yml:docker-compose.proxy.yml
up
expect 'the app has no port on this computer' '' \
  "$(docker inspect --format '{{range $port, $where := .NetworkSettings.Ports}}{{range $where}}{{.HostPort}}{{end}}{{end}}' "$(container_of unlisted)")"

# With the lines for nginx in the guide, or without the one that names the visitor.
start_proxy() {
  docker container rm --force "$proxy" > /dev/null 2>&1 || true
  {
    echo 'server {'
    echo '  listen 80;'
    echo '  location / {'
    sed -n '/^    location \/ {$/,/^    }$/p' "$repository/docs/install.md" | sed '1d;$d' | grep -v "$1"
    echo '  }'
    echo '}'
  } > "$work/nginx.conf"
  docker run --detach --name "$proxy" --network "$network" --ip 172.30.230.2 \
    --volume "$work/nginx.conf:/etc/nginx/conf.d/default.conf:ro" "$nginx" > /dev/null
  sleep 2
}
# visit <last number of the visitor's address> <path> [option of curl...]
visit() {
  local from=$1 path=$2
  shift 2
  docker run --rm --network "$network" --ip "172.30.230.$from" --entrypoint curl "$nginx" \
    --silent --show-error --max-time 10 "$@" "http://172.30.230.2$path"
}
start_proxy 'no line is left out'
expect '/healthz answers through the proxy' ok "$(visit 10 /healthz | jq --raw-output .status)"
expect_in 'so does the web app' '<title>Unlisted' "$(visit 11 /)"
visit 11 / --header 'X-Forwarded-For: 203.0.113.9' > /dev/null
expect 'nothing in the log is a warning or an error' '' "$(problems)"

# This shows that the line before would have found a mistake.
start_proxy X-Forwarded-For
visit 10 / > /dev/null
expect_in 'without the line for the address, the app says what is missing' '"problemCode":"PROXY-02"' "$(problems)"

[ "$failures" -eq 0 ] || fail "$failures of the checks above, marked with WRONG"
printf '\nEverything works.\n'
