# Troubleshooting

When Unlisted meets a problem that you can do something about, it gives a short code, such as `START-07`. Search this page for the code. Each entry says what it means, how to check and how to fix it.

There is no released version yet, so this page grows with the app. So far it covers what stops the start of the server, one problem with the list of brokers, and saved passwords that do not open. Nobody has tried the advice about containers in a real container yet, because there is no image to try it with.

## Find the code

The code is in the log, under `problemCode`. With Docker Compose, `docker compose logs` shows the log. An entry looks like this:

```json
{
  "level": "error",
  "message": "Unlisted server did not start",
  "reason": "PORT must be a whole number from 1 to 65535, without quotes",
  "problemCode": "START-07"
}
```

In the log it is on one line. `reason` says what is wrong this time, and names the setting. It never repeats the value, so you can show the entry to somebody who helps you.

## See which settings the app gets

The settings are the lines under `environment:` in your compose file. To see what Docker makes of them, run this in the folder of that file:

```sh
docker compose config
```

- `PORT: "3000"` is right. Docker shows a number in quotes, but they are not part of the value.
- `PORT: '"3000"'` is wrong. Here quotes have become part of the value. That happens in a list, as in `- PORT="3000"`. Write `- PORT=3000` instead.
- `PORT: ""` and `PORT: null` mean that the setting has no value.

This command does show the values, and with them any password that is in the file. Do not send its output to anybody.

After a change, run `docker compose up -d`. A plain restart does not read the file again.

## Any part of the app

### APP-01: Something went wrong that has no code of its own

**What it means.** Nobody has foreseen this problem, or it has no code yet. It can also be a mistake in Unlisted.

**How to check.** `message` in the same entry says what failed. Look at the entries just before it too. If it began after you changed something, look at that first.

**How to fix it.** If nothing explains it, [look for the message among the known problems](https://github.com/MitchCroft/Unlisted/issues), and report it there if it is new. Give the entry from the log and what happened before it. Leave out names, addresses and passwords.

## The list of brokers

### BROKERS-01: The newest list of data brokers cannot be fetched

**What it means.** Before Unlisted writes letters, it asks a public registry in California, `cppa.ca.gov`, for its newest list of data brokers. The registry gave no answer in time. Nothing is lost, and nothing was sent. `reason` in the same entry says how it went on:

- `The job goes on with the list that is there`: letters and reminders are written all the same, although `message` says that a job failed. Only the part that waited was stopped. A company that was added to the registry only lately can be missing.
- Without these words, that job has failed. This can happen to a new person, and to the first job after an update. You can start it again.

**How to check.** Run this on the computer that runs Unlisted:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' --max-time 20 https://cppa.ca.gov/
```

- A number such as `200` or `403` means that the registry can be reached from there. If the problem goes on all the same, containers may not be allowed to go out.
- `000` means that there was no answer, and the line with `curl:` says why. `curl: (28)`, which speaks of a time-out, means that nothing answers: something on the way drops the question, or the registry is out of order.
- If the registry can be reached and containers may go out too, something else held the job up, such as a disk that does not answer. Look at the disk with your data. If it is fine, [report it](https://github.com/MitchCroft/Unlisted/issues) with the entry from the log, and leave out names, addresses and passwords.

**How to fix it.** If it happened only once, there is nothing to do: the next job asks again. If it happens every time:

- Let the computer that runs Unlisted reach `cppa.ca.gov` with HTTPS, on port 443. Look in the firewall of that computer and in your router.
- If you do not want Unlisted to ask there, set the firewall to refuse the connection (`REJECT`) and not to drop it (`DROP`). Unlisted then goes on at once with the list that came with it.

## Starting the server

### START-01: A setting that Unlisted needs is missing

**What it means.** `BASE_URL`, `DATA_ROOT` and `SECRET_KEY` have no default, so the app cannot start without them. `reason` names the one that is missing. An empty value counts as missing.

**How to check.** Look for the setting in the output of `docker compose config`. If it is not there, or empty, the app does not get it. A variable in a file called `.env` reaches the app only if the compose file passes it on.

**How to fix it.** Add the setting:

- `BASE_URL` is the address at which people open the app, such as `https://unlisted.example.org`.
- `DATA_ROOT` is the folder for the app's data.
- `SECRET_KEY` is the key that protects the saved passwords of mailboxes. It is better kept in a file, whose path you give in `SECRET_KEY_FILE`. START-03 says how to make one.

### START-02: A file that a setting names cannot be read

**What it means.** `SECRET_KEY_FILE` or `DATABASE_URL_FILE` holds a path, and the app cannot read a file there. `reason` names the setting, and the code of the system in brackets:

- `ENOENT`: there is no file at that path.
- `EACCES`: the file is there, but the user that the app runs as may not read it.
- `EISDIR`: the path is a folder. Docker can make an empty folder when a file that you mount is not there.

**How to check.** In a container, the path is the one inside the container, such as `/run/secrets/unlisted_key`, and not the one on your computer. On your computer, this shows whether the file is there, and the numbers of the user and the group that own it:

```sh
ls -ln unlisted_key.txt
```

**How to fix it.** It depends on the code:

- `ENOENT`: correct the path, or put the file there.
- `EISDIR`: remove the empty folder and put the file in its place. `rmdir unlisted_key.txt` removes a folder only if it is empty.
- `EACCES`: make the user that the app runs as the owner of the file, and let nobody else read it. Replace `1000` with the number of that user:

  ```sh
  sudo chown 1000 unlisted_key.txt
  sudo chmod 400 unlisted_key.txt
  ```

If you start the app yourself, `id -u` shows the number of its user. In a container, it is the number after `user:` in the compose file. Without that line the image decides, and `docker compose run --rm --entrypoint id unlisted` shows it. Here `unlisted` is the name of the service.

### START-03: SECRET_KEY is not a valid key

**What it means.** The key has to be 32 random bytes, written in base64. That is a text of 44 characters that ends with `=`. A password or a sentence is not a key.

**How to check.** If the key is in a file, this must answer `32`:

```sh
base64 -d unlisted_key.txt | wc -c
```

**How to fix it.** If the app has run before, find the key that you used then, for example in a backup. With another key the app cannot read the saved passwords of the mailboxes, and everybody has to connect their mailbox again.

If it has never run, make a new key:

```sh
(umask 077; set -C; openssl rand -base64 32 > unlisted_key.txt)
```

Only you can read the new file. If the app runs as another user, START-02 says how to let it read the file. The command stops if there is a file with that name already. Then give the old one another name, and do not delete it. Keep a copy of the key, apart from the backups of the data.

### START-04: LOG_LEVEL is not a level that Unlisted knows

**What it means.** `LOG_LEVEL` says how much the app writes to its log. It is not one of the four words that the app knows.

**How to check.** Look at `LOG_LEVEL` in the output of `docker compose config`. It has to be in small letters.

**How to fix it.** Use `debug`, `info`, `warn` or `error`, or leave the setting out. Then it is `info`.

### START-05: BASE_URL is not an address that Unlisted can use

**What it means.** `BASE_URL` has to be the address that people type to open the app: `https://` or `http://`, a name and, if needed, a port. The app needs a name of its own, so it cannot be in a folder of another website.

**How to check.** Compare your value with these:

- `https://unlisted.example.org` works.
- `http://localhost:3000` works, for trying the app on the same computer.
- `http://192.168.1.20:3000` is an address in a home network. The app starts with it, but signing in will need `https://`, or `localhost` on the same computer.
- `unlisted.example.org` does not work, because `https://` is missing.
- `https://example.org/unlisted` does not work, because something comes after the name.

<!-- Check the sentence about signing in again when that is built (#74). -->

**How to fix it.** Correct the value. For anything but trying it out, use an `https://` address, with a reverse proxy in front of the app. Without `https`, others in the network can read the passwords on their way. If the app is in a folder of another website now, give it a name of its own in your reverse proxy, such as `unlisted.example.org`.

### START-06: LISTEN_ADDRESS is not an IP address

**What it means.** `LISTEN_ADDRESS` says on which of its network addresses the machine answers for the app. It takes one IP address, without a name, a port or brackets.

**How to check.** Most people do not need this setting. If your compose file has no line for it, look for one in a file called `.env`.

**How to fix it.** Leave it out, and the app answers on every address of the machine, which is right for a container. Without a container, `127.0.0.1` lets only programs on the same machine reach it, such as a reverse proxy.

### START-07: PORT is not a port number

**What it means.** `PORT` is the port on which the app answers. It has to be a whole number from 1 to 65535.

**How to check.** Look at `PORT` in the output of `docker compose config`. Letters, a point, a protocol such as `3000/tcp` or quotes inside the value are not accepted.

**How to fix it.** Leave it out, and it is 3000. In a container, the port that people use is set elsewhere, on the left side under `ports:`. This makes the app answer on port 8080 of your computer, without `PORT`:

```yaml
ports:
  - '8080:3000'
```

### START-08: TRUSTED_PROXIES cannot be used as it is

**What it means.** `TRUSTED_PROXIES` names the reverse proxies that may tell the app who the visitor is. The app does not start with an entry that is unclear, or that trusts everybody. `reason` says which entry is wrong, counted from the left.

**How to check.** Compare the entry with these:

- `172.20.0.2` is one proxy.
- `172.20.0.0/24` is every address from `172.20.0.0` to `172.20.0.255`.
- `172.20.0.2,10.0.0.0/24` are two entries, with a comma between them.
- `proxy` does not work, because it is a name.
- `172.20.0.2/24` does not work, because it can mean one address or 256.
- `0.0.0.0/0` does not work, because it trusts everybody. Anybody could then pretend to be somebody else.

**How to fix it.** Name only your own proxy, by its IP address. If you have none, leave the setting out. Docker can give a container another address after a restart, so give your proxy a fixed one. The app has to be in the same network, or the proxy no longer reaches it:

```yaml
services:
  proxy:
    networks:
      web:
        ipv4_address: 172.20.0.2
  unlisted:
    networks: [default, web]
networks:
  web:
    ipam:
      config:
        - subnet: 172.20.0.0/24
```

### START-09: The database cannot be opened

**What it means.** The app cannot reach the database that `DATABASE_URL` names, or may not use it. `reason` often has a code in brackets, or a sentence of the program that talks to Postgres:

| In `reason`                                   | What it usually means                                                             |
| --------------------------------------------- | --------------------------------------------------------------------------------- |
| `EACCES`                                      | SQLite: the user that the app runs as may not use the file or its folder.         |
| `EISDIR`                                      | SQLite: the address names a folder. It has to name a file.                        |
| `SQLITE_NOTADB`                               | SQLite: the file is not a database.                                               |
| `SQLITE_CORRUPT`                              | SQLite: the file is damaged.                                                      |
| `SQLITE_FULL`                                 | SQLite: the disk is full.                                                         |
| `ECONNREFUSED`                                | Postgres: nothing answers there. It is not running, or the host or port is wrong. |
| `no connection to Postgres within`            | Postgres: the host is wrong, or a firewall is in between.                         |
| `Connection terminated unexpectedly`          | Postgres: another program answers on that port, such as a web server.             |
| `ENOTFOUND`                                   | Postgres: there is no computer with that name.                                    |
| `57P03`                                       | Postgres: it is still starting.                                                   |
| `28P01`                                       | Postgres: the user name or the password is wrong.                                 |
| `SASL` … `client password must be`            | Postgres: the address has no password, or an empty one.                           |
| `28000`                                       | Postgres: the user may not sign in from the app's address.                        |
| `3D000`                                       | Postgres: there is no database with that name.                                    |
| `The server does not support SSL connections` | Postgres: the address asks for TLS, but the server has none.                      |

**How to check.** For SQLite, look at who owns the folder of the file. The app has to be allowed to write to the folder too, not only to the file. The second command shows how much room the disk has:

```sh
ls -ln /path/to/the/folder
df -h /path/to/the/folder
```

For Postgres, ask whether it answers, and then try the same address as the app, but without the password:

```sh
pg_isready -h 127.0.0.1 -p 5432
psql "postgres://user@127.0.0.1:5432/unlisted" -c "select 1"
```

The second command asks for the password.

**How to fix it.** Correct `DATABASE_URL`, the owner of the folder, or the user and the password in Postgres. These need something else:

- In a container, `127.0.0.1` and `localhost` are the container itself. If Postgres is in the same compose file, use the name of its service as the host.
- The password can be missing because the address takes it from a variable that has no value. `docker compose config` shows that.
- A special character in the password, such as `/` or `%`, can lead to `ENOTFOUND` or `28P01`. START-15 says how to write it.
- `57P03`: wait a moment, and start the app again.
- `28000`: the file `pg_hba.conf` of Postgres says who may sign in from where.
- `The server does not support SSL connections`: take `sslmode` out of the address, if Postgres is on the same computer. Otherwise turn on TLS in Postgres.
- `SQLITE_CORRUPT`: do not delete the file. Stop the app, copy the whole folder to a safe place, and restore your latest backup. START-10 says what to know before you do.

### START-10: Unlisted cannot use the database as it is

**What it means.** The app has reached the database, and something in it or about it is not right. To protect your data, it leaves the database as it was and stops. `reason` says what is wrong.

**How to check.** Read what `reason` says after `The database cannot be opened:`. These are common:

- `This database is version 5; this app supports up to version 4`: a newer version of Unlisted has used this database. That happens when you go back to an older version.
- `Another process is still starting on the same database`: two copies of the app are starting at once.
- `The Postgres user that Unlisted connects as may not do what this upgrade needs`: the user may not make tables. It also says which rights are missing.
- `The Postgres database must be backed up before it is migrated, and no backup step is configured`: this version of Unlisted cannot upgrade a Postgres database yet.

**How to fix it.** Never delete the database to make the message go away. Before you change anything in it, stop the app and make a copy. For SQLite, copy the whole folder: the last changes can be in the files beside `unlisted.db`. For Postgres, use `pg_dump`. Then, for the same four:

- Run the newer version again. Go back to an older copy only if that is not possible. The app then does not know what it has done since, so brokers can be written to twice. Take the database and the folders of the people from the same backup.
- Stop the other copy, wait a few minutes and start again.
- Make the user the owner of the database. If both are called `unlisted`, an administrator of Postgres runs the first line. The second is needed only if the right `CREATE on the schema public` is still missing after that. Run it in the database of Unlisted:

  ```sql
  ALTER DATABASE unlisted OWNER TO unlisted;
  GRANT CREATE ON SCHEMA public TO unlisted;
  ```

- Run the version that you used before. The database still fits it.

### START-11: Another program uses the port in PORT

**What it means.** Only one program can answer on a port, and another one was there first. It can be a second copy of Unlisted.

**How to check.** On Linux, this shows the program. Replace `3000` with your port:

```sh
sudo ss -ltnp 'sport = :3000'
```

If Docker itself says that a port is already allocated, the app was not started at all. That is about the left number under `ports:`.

**How to fix it.** Stop the other program, or choose another port. For the app that is `PORT`. For Docker it is the left number under `ports:`, as in START-07.

### START-12: Unlisted is not allowed to use the port in PORT

**What it means.** On many systems, only programs with special rights may use a port below 1024, such as 80 or 443. Unlisted does not need such rights.

**How to check.** Look at `PORT` in your settings. Is it below 1024?

**How to fix it.** Leave `PORT` out, or choose a number from 1024 up, such as 3000. If people should open the app without a port in the address, let a reverse proxy answer on 80 and 443 and pass the requests on to the app.

### START-13: This machine does not have the address in LISTEN_ADDRESS

**What it means.** The app can answer only on an address that the machine has. In a container, those are the addresses of the container, not the ones of your computer.

**How to check.** On Linux, this shows the addresses of the machine:

```sh
ip -brief address
```

It shows an address as `192.168.1.20/24`. In `LISTEN_ADDRESS`, leave out the part from the slash on.

**How to fix it.** In a container, leave `LISTEN_ADDRESS` out. To let only one address of your computer answer, put it under `ports:` instead, as in `'192.168.1.20:3000:3000'`. Without a container, use one of the addresses in the list. The address of a VPN is there only while the VPN is connected, so start the app after it.

### START-14: Unlisted cannot listen, for another reason

**What it means.** The system did not let the app answer on the address and port in `LISTEN_ADDRESS` and `PORT`, for a reason without an entry of its own. If there is a code in brackets, it is the system's.

**How to check.** Start the app without `PORT`, and with `127.0.0.1` as `LISTEN_ADDRESS`. Then only the machine itself can reach it. If the app starts, one of the two values was the cause.

**How to fix it.** In a container, leave both out. Without one, change the value that was the cause. `EINVAL` can mean that an address that begins with `fe80` lacks the name of its network card, as in `fe80::10%eth0`. For any other code, search the web for the code together with "listen".

### START-15: DATABASE_URL is not an address that Unlisted can use

**What it means.** `DATABASE_URL` says where the database is. It has to be `sqlite:` and the path of a file, or an address that begins with `postgres://`. `ERR_INVALID_URL` in `reason` means that it begins like that, but the rest cannot be read.

**How to check.** Compare your value with these. If it is in a file, look in the file that `DATABASE_URL_FILE` names:

- `sqlite:/data/unlisted.db` works.
- `postgres://unlisted:password@postgres:5432/unlisted` works: the user, the password, the host, the port and the name of the database.
- `/data/unlisted.db` does not work, because `sqlite:` is missing.
- `mysql://…` does not work. Unlisted uses SQLite or Postgres.
- An empty value does not work. The app does not take the default then, so that it never begins with a new, empty database by mistake.

**How to fix it.** Correct the address. Some characters in a password have to be written in another way: `%40` for `@`, `%2F` for `/`, `%23` for `#`, `%3F` for `?`, `%3A` for `:` and `%25` for `%`. If you have used the app before, do not take the setting out: without it, the app makes a new SQLite file in the folder `data`.

## Saved passwords

### KEY-01: A saved password or token does not open with this SECRET_KEY

**What it means.** Unlisted keeps the passwords of mailboxes and the tokens of notification channels encrypted with your `SECRET_KEY`. One of them does not open. Either the key is another one than when it was saved, or what was saved is damaged. The app cannot tell which. It deletes nothing, but it cannot use that mailbox or channel, and asks the person to connect it again.

`belongsTo` in the entry says whether it is a mailbox or a notification channel, and `id` which one. Each has one entry, when the app needs it for the first time. A new entry comes only if it has opened in between, or after a new start of the app.

**How to check.** This shows each mailbox and channel with such an entry once, however many entries it has:

```sh
docker compose logs | grep KEY-01 | grep -o '"belongsTo".*' | sort -u
```

- If there are several, it is almost certainly the key. This happens after a restore, a move to another computer, or a new key file.
- If there is only one, and others work, that one is probably damaged. But after a change of the key it looks the same when everybody else has connected again already.

To be sure, compare the key with an older copy of it, for example from a backup:

```sh
sudo diff -qsb unlisted_key.txt /path/to/the/backup/unlisted_key.txt
```

- `are identical` means that it is the same key.
- `differ` means that the key was changed.
- Anything else, such as `Permission denied` or `No such file or directory`, says nothing about the keys: a file could not be read.

The command does not show the keys. If the key is in `SECRET_KEY` itself and not in a file, compare the two values by eye.

**How to fix it.** Look for the old key before anybody enters a password again.

- You have the old key: keep the present one under another name, and put the old one in its place. Give it the same owner and rights as the present one, or the app cannot read it: START-02 says how. Then make the app read it, with `docker compose up -d --force-recreate`. Everything that was saved with the old key works again, and nothing is lost. Only a password that somebody has entered since the change was saved with the other key. That one has to be entered once more.
- The old key is gone: nobody can open what was saved with it. Everybody connects their mailbox again, and enters the tokens of their notification channels again. The requests and their history stay.
- Only one is damaged: leave the key as it is. The person enters that password or token again.
