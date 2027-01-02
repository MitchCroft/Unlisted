# Install Unlisted

For somebody who runs the app at home, with Docker. A longer guide for beginners comes later ([#333](https://github.com/MitchCroft/Unlisted/issues/333)). When something goes wrong, the log has a code, and [the troubleshooting page](wiki/troubleshooting.md) says what to do.

> **There is no release yet, and the app is not ready for real people.** You build the image yourself. You can make the first admin and sign in, but the pages for the requests do not work with the server yet.

**What you need:** Linux on a 64-bit Intel or AMD computer, and Docker 25 or newer with Docker Compose 2.24 or newer. `docker version` and `docker compose version` show them. An older Docker stops at the first step, with `unknown flag: --start-interval`. ARM computers, such as a Raspberry Pi, should work, but nobody has tried it.

## Install

1. Get the files, and build the image. This takes a few minutes.

   ```sh
   git clone https://github.com/MitchCroft/Unlisted.git
   cd Unlisted
   docker build --tag unlisted:local .
   cp .env.example .env
   ```

2. Ask whether your system can keep the background jobs in their limits. [More about the answer](#which-systems-can-limit-the-jobs) is below.

   ```sh
   docker run --rm unlisted:local apps/server/src/job-isolation/cli.ts
   ```

3. Make the key for the saved passwords, once. The command never replaces a key that is there.

   ```sh
   (umask 077; set -C; openssl rand -base64 32 > unlisted_key.txt) && sudo chown 1000 unlisted_key.txt
   ```

   `1000` is the number of the user that the app runs as. **Keep a copy of this file in another place than the backups of the data.** Without it, everybody has to connect their mailbox again. Whoever has both can read the passwords.

4. Start the app.

   ```sh
   docker compose up -d
   ```

   Open `http://localhost:3000` on the same computer. To open it from other devices, put it [behind a reverse proxy](#behind-a-reverse-proxy).

5. Make the first admin, **right after the first start**. The app asks for a code, which is in its log, once for each start: only what stands between the quotation marks after `setupCode`. Whoever can read the log could use it until then.

   ```sh
   docker compose logs | grep setupCode
   ```

   Then Unlisted looks at its settings and says what is not right, with a code for the [troubleshooting page](wiki/troubleshooting.md). An admin finds that page again at `/admin/start-check`.

The usual settings are in `.env`, and `.env.example` explains them. After a change, run `docker compose up -d` again.

## What Unlisted does by itself each day

Once a day, and for each person at another time between 8:00 and 20:00, Unlisted looks for replies and writes the reminders that are due. Once a week it also writes to companies that got no letter yet. **It sends none of them by itself:** they wait until somebody has checked them.

- It goes by the time zone in `UNLISTED_TIME_ZONE` in `.env`, for example `Europe/London`. Without that, it is UTC.
- After you switch on a version with this for the first time, the first round comes the next day.
- If the app was off for days, one round comes at once. Keep the app on during the day, otherwise some days have none.
- The log says with each step which person it was, by their id, and why a round waits or ended. If something is wrong, it has the code [JOB-12](wiki/troubleshooting.md#job-12-the-daily-round-does-not-come-or-cannot-go-on).

## Let others in

Everybody gets an account of their own. Unlisted shows nobody the letters and replies of others, also not an admin. An admin could still get into an account with [a link for a new password](#when-somebody-does-not-know-their-password), and its owner would notice. So make only those an admin whom all of you trust.

1. Open **Accounts**, then **Invite somebody**, and enter their email address. You get a link, and see it only that once.
2. Pass it on yourself, for example in a message. Unlisted sends nothing. **Whoever has the link can make the account,** so give it only to the one it is for.
3. They open it, choose a name and a password, and are in. The link works once, and for 7 days.

- It begins with the address in `UNLISTED_URL`. If only your computer can open that one, nobody else can use the link: see [behind a reverse proxy](#behind-a-reverse-proxy).
- The list on the same page shows how long each link still works, and withdraws one. Once it is used, switch the account off in the list of accounts if it was the wrong person.
- Nobody becomes an admin like this. You can make somebody one on the page of their account.
- While signing in with a password is off, there are no invitations. Accounts then come from [your sign-in service](wiki/sign-in-service.md).

If a link does nothing, [SIGNIN-18](wiki/troubleshooting.md#signin-18-a-link-from-unlisted-does-not-work-or-not-any-more) says why.

## When somebody does not know their password

An admin can give them a link with which they choose a new one.

1. Open **Accounts**, then their account, and press **Make a link for a new password**. You see the link only that once.
2. Pass it on yourself, and only to them. **Whoever has the link gets into that account, with everything in it.**
3. They open it, choose a new password, and sign in with it. The link works once, and for 24 hours.

- After that, the old password does not work any more, and every browser that was signed in to this account is signed out. Everything in the account stays as it is.
- Until the link is used, you can withdraw it on the same page.
- The audit trail records who made it, and the owner of the account reads under "Your sign-ins" that an admin did.
- It is also how one admin helps another one. Your own password you change under **Your account**, with the old one.
- Somebody who signs in only with your sign-in service has no password here. They get a new one from that service.

### When you are the only admin and do not know your password

While Unlisted runs, type this on the computer that runs it, in the folder with `docker-compose.yml`:

```sh
docker compose exec unlisted node --import tsx apps/server/src/way-back/cli.ts
```

It shows a link. Open it in a browser, and choose a new password. The link works once, and for 1 hour.

- With several admins, it shows their addresses and asks for one. You can also write the address behind the command.
- Whoever has the link gets into that account, so show it to nobody. It stands only in this terminal, and not in the log. The audit trail says that the command made one.
- It is only for an admin who has a password. An admin helps everybody else with a link, as above. When it makes no link, it says why and what helps: [SIGNIN-19](wiki/troubleshooting.md#signin-19-the-command-for-a-new-password-made-no-link).
- Without Docker, run the part from `node` on in the folder of Unlisted, as the same user and with the same settings as the app. A path in `DATABASE_URL` that does not begin with `/` counts from the folder that you are in.

## Settings of your own

To let people sign in with a service that you have already, such as Authentik, see [the guide for it](wiki/sign-in-service.md).

**Do not change the compose files of Unlisted,** or `git pull` can refuse to bring you the next version. What `.env.example` does not have goes into a file of your own beside them, `docker-compose.override.yml`. Docker adds what is in it to the others, and `git pull` leaves it alone. [The design](design.md#packaging) has all settings of the app. For example, to sign people out after a day without use:

```yaml
services:
  unlisted:
    environment:
      SESSION_IDLE_HOURS: 24
```

**If `.env` has a line `COMPOSE_FILE`, write `:docker-compose.override.yml` at its end.** Docker then reads only the files that are named there. `docker compose config` shows what it makes of all of them. That can include passwords, so show it to nobody.

## Where the data is

In a volume of Docker, `unlisted_data`. **The app does not start without a volume or a folder of your computer** at `/data`, because everything would be gone after the next update. The volume needs a name too, which is the part before the `:`, or the next container does not find it. So this holds for a quick try as well:

```sh
docker run --rm --volume unlisted_try:/data --publish 127.0.0.1:3000:3000 --env BASE_URL=http://localhost:3000 --env SECRET_KEY="$(openssl rand -base64 32)" unlisted:local
```

If you prefer a folder, make it before the first start, and write its path into `.env`, as `UNLISTED_DATA=/srv/unlisted`:

```sh
sudo install -d -o 1000 -g 1000 -m 700 /srv/unlisted
```

- **Nobody else may be able to write to it.** The app refuses a folder that others can change. `sudo chmod go-w /srv/unlisted` fixes that. The folders above it are for you to protect: whoever can change those can put another folder in its place.
- **Use a disk of this computer.** Network shares, and Windows folders in Docker Desktop, often ignore these rights, and some have no locks.
- **If it is on a disk of its own,** close the empty folder that is there without the disk: `sudo chown root:root` and `sudo chmod 755`, while the disk is not mounted. Otherwise the app starts with new, empty data when the disk is missing one day, and could write to every company again.
- **Do not mount anything into the folder of a person,** below `people`. The app closes the folders in there to other users, also at their own place.
- **After you have put a backup back,** everything in it has to belong to user 1000 again.

## Behind a reverse proxy

A reverse proxy gives the app an `https` address. The app itself has no certificates. Give it a host name of its own, not a path below another one.

If the proxy runs in Docker, set this in `.env`. The app then has no port on your computer, and only the proxy reaches it, at `unlisted:3000`.

```sh
COMPOSE_FILE=docker-compose.yml:docker-compose.proxy.yml
UNLISTED_URL=https://unlisted.example.org
# The Docker network that the proxy is in, and the address of the proxy there.
UNLISTED_PROXY_NETWORK=proxy
UNLISTED_TRUSTED_PROXIES=172.20.0.2
```

- `UNLISTED_URL` is exactly what people type. At any other address nobody can sign in, and the log says `ADDRESS-01`.
- **Give the proxy a fixed address** (`ipv4_address` in its compose file), because Docker can give it another one after a restart. Choose one that Docker does not hand out by itself: the network needs an `ip_range` for that. The whole range of the network works too, such as `172.20.0.0/16`, but then everything in that network can pretend to be any visitor.
- **If the proxy runs on the computer itself and not in Docker,** leave out `COMPOSE_FILE` and `UNLISTED_PROXY_NETWORK`, and let the proxy send its requests to `127.0.0.1:3000`. For the app they come from the gateway of its own Docker network. This shows that address, for `UNLISTED_TRUSTED_PROXIES`, once the app has started. Leave `UNLISTED_ADDRESS` as it is then, because visitors who come past the proxy can have the same address:

  ```sh
  docker network inspect --format '{{(index .IPAM.Config 0).Gateway}}' unlisted_default
  ```

**The proxy has to add the address of the visitor to `X-Forwarded-For`.** Without that, all visitors count as one, and one who types wrong passwords keeps the others out.

nginx, inside of the `server` that has your certificate:

```nginx
    location / {
      proxy_pass http://unlisted:3000;
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
```

Caddy:

```
unlisted.example.org {
  reverse_proxy unlisted:3000
}
```

HAProxy, always without `if-none`, or visitors can make up an address:

```
backend unlisted
  option forwardfor
  server unlisted unlisted:3000
```

Traefik needs only its usual labels, with the port `3000`. nginx-proxy needs `VIRTUAL_HOST` and `VIRTUAL_PORT=3000`. For these, add `labels:` or the variables to the service `unlisted` in [a file of your own](#settings-of-your-own).

- **Leave `Origin` as it comes.** The app compares it with `UNLISTED_URL`. All of these do that unless they are told otherwise.
- **If strangers can open the app,** let the proxy limit `POST /api/session`, the sign-in, to about 10 a minute for each address. Checking a password takes much memory on purpose.
- **HSTS** is for you to switch on in the proxy, and the app never sends it. It counts for the whole host name, on every port, and cannot simply be taken back. [The design](design.md#network-and-reverse-proxy) says what to know before.
- **Not port 443 or 53 for the app itself** (`PORT`). The jobs may connect to those two everywhere, so they could reach the app there.

## In a home network without https

Others in the network can then read the passwords that people type, use a link for an invitation before the one it is for, and take over their sessions. Use it only where you trust everybody. Put the address of your computer in the network into `.env`:

```sh
UNLISTED_ADDRESS=192.168.1.20
UNLISTED_URL=http://192.168.1.20:3000
UNLISTED_ALLOW_HTTP_SIGN_IN=true
```

Each start then warns in the log (`START-26`).

## Which systems can limit the jobs

The letters are written and sent by a tool that others make, in background jobs. The app starts a job only if the system can limit what it reads and changes. Linux does that with a part called Landlock. **Without it, the app works, but no job runs.**

| System                                          | Limits                                                        |
| ----------------------------------------------- | ------------------------------------------------------------- |
| Ubuntu 22.04 and newer, also on a Raspberry Pi  | Yes, with all updates                                         |
| Debian 13, Fedora, Arch, openSUSE, AlmaLinux 10 | Yes                                                           |
| Debian 12                                       | Probably, but not for ports                                   |
| Docker Desktop on Windows                       | Probably                                                      |
| Raspberry Pi OS                                 | No. Its kernel leaves Landlock out, and no setting changes it |
| Docker Desktop on a Mac, Synology               | Probably not                                                  |
| Unraid                                          | Nobody knows yet                                              |

This is from what these systems say about their kernels, and only Ubuntu was tried. The command in step 2 of [Install](#install) gives the answer for yours.

If the answer is no, use another system. If that is not possible, you can accept weaker protection. A job can then read and change everything that the app keeps, about everybody. **Read [JOB-03](wiki/troubleshooting.md#job-03-jobs-run-with-weaker-protection) before you decide.**

### Weaker protection

The app then needs the key as a variable and not as a file, because a job could read the file. Whoever manages Docker on this computer can see it there.

1. Copy the key into `.env`, once, and let nobody else read that file. Keep `unlisted_key.txt`.

   ```sh
   chmod 600 .env && printf '\nUNLISTED_SECRET_KEY=%s\n' "$(sudo cat unlisted_key.txt | tr -d '\r\n')" >> .env
   ```

2. Write this into [a file of your own](#settings-of-your-own), `docker-compose.override.yml`:

   ```yaml
   services:
     unlisted:
       environment:
         JOB_ISOLATION: weaker
         SECRET_KEY: ${UNLISTED_SECRET_KEY:?Copy the key into .env first}
         SECRET_KEY_FILE: ''
       secrets: !reset []
   ```

   With Postgres, the address of the database has to be a variable too: [START-23](wiki/troubleshooting.md#start-23-with-weaker-protection-a-job-could-read-a-file-that-holds-a-secret) says how to copy it into `.env`. Then add these two lines under `environment:`:

   ```yaml
   DATABASE_URL: ${UNLISTED_DATABASE_URL:?Copy the address into .env first}
   DATABASE_URL_FILE: ''
   ```

3. Run `docker compose up -d`. The log then has `JOB-03` at each start.

With `docker run` in place of the compose file, add `--cap-drop ALL`. Otherwise a job could read the key from the running app, and the app does not start (`START-31`).

## With Postgres

Not needed for a family: the SQLite file that the app uses by itself is enough. Unlisted works with Postgres 16 to 19. For a new installation, make two files with a password, once:

```sh
(umask 077 && set -C && password=$(openssl rand -hex 24) && printf %s "$password" > unlisted_postgres_password.txt && printf 'postgres://unlisted:%s@postgres:5432/unlisted' "$password" > unlisted_database.txt) && sudo chown 1000 unlisted_database.txt
```

And in `.env`, before the first start (behind a proxy, with `:docker-compose.proxy.yml` at the end):

```sh
COMPOSE_FILE=docker-compose.yml:docker-compose.postgres.yml
```

- What is in a SQLite file is not taken over.
- **With a Postgres of your own,** stop the app before you stop Postgres. Otherwise the app cannot write down how its jobs ended, and they wait for an admin. Leave `synchronous_commit`, `fsync` and `full_page_writes` on. If it runs on another computer, end its address with `?sslmode=verify-full`, or others in the network can read everything. [The design](design.md#packaging) has the details.
- When the whole computer restarts, Docker may stop both at the same moment. Nobody has tried that.

## Update and remove

```sh
git pull
docker build --no-cache --tag unlisted:local .
docker compose up -d
```

`--no-cache` is what brings in the updates of the system in the image, such as those of Python. Without it, Docker takes what it still has from the last time.

The app changes its database by itself when it starts, and makes a copy before. `docker compose down` takes the containers away and keeps the data. With `--volumes`, it deletes the data too.

## On Kubernetes

Nobody has tried it. The app needs a volume at `/data`, a `/tmp` that it can write to, and the key as a file. **Use a `persistentVolumeClaim` and not an `emptyDir`:** that one is gone with the pod, and the app does not notice it. Leave `fsGroup` out: with it, others in the group can write to the volume after each start, and the app refuses that. If you need it, set `fsGroupChangePolicy: OnRootMismatch`, make a folder in the volume, and name it in `DATA_ROOT` and in `DATABASE_URL`, such as `sqlite:/data/unlisted/unlisted.db`.
