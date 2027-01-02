# Troubleshooting

When Unlisted meets a problem that you can do something about, it gives a short code, such as `START-07`. Search this page for the code. Each entry says what it means, how to check and how to fix it.

There is no released version yet. This page grows with the app, and not every problem has an entry so far. The commands for containers are for the compose file of Unlisted, where the service is called `unlisted` ([how to install it](../install.md)). Most of them were tried without a container only, or in no real one yet ([#388](https://github.com/MitchCroft/Unlisted/issues/388)).

## Find the code

The code is in the log, under `problemCode`. With Docker Compose, `docker compose logs` shows the log. An entry looks like this:

```json
{
  "time": "2026-12-30T08:15:42.120Z",
  "level": "error",
  "message": "Unlisted server did not start",
  "reason": "PORT must be a whole number from 1 to 65535, without quotes",
  "problemCode": "START-07"
}
```

In the log it is on one line. `time` is when it was written. The `Z` at its end means UTC, which can be some hours away from your clock. `reason` says what is wrong this time, and names the setting. It never repeats the value, so you can show the entry to somebody who helps you.

When the system or another program such as Postgres has refused something, the entry can also have `error`, the kind of error, and `code`, the name that the other program has for it. The words of the other program are not in the log, because they can repeat a password, an address or a path.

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

## Before you go back to a backup

Some of the fixes below end with a backup. Before you restore one:

- Stop the app, and make a copy of what is there now. For SQLite, copy the whole folder: the last changes can be in the files beside `unlisted.db`. For Postgres, use `pg_dump`.
- Take the database and the folders of the people from the same backup.
- The app then does not know what it has done since the backup, so it can write to a broker a second time.
- Texts of replies that were deleted since the backup are there again. So is the time for which each person wanted to keep them then, and whether they wanted to keep any.
- A consent that somebody took back since the backup counts again too, and the choice of brokers is the one from then, which can be more companies than now. So look at each person before letters go out.

**Before you go back to an older version of Unlisted,** with or without a backup: a version from before the removal tool of 31 December 2026 does not know the places Germany, Belgium and Portugal. Let everybody who chose one of them choose "European Union" while the newer version still runs, because otherwise the older one writes no letters and reads no replies for them, and one letter can go twice.

A version from before the removal tool of 1 January 2027 does not know Oklahoma. It does nothing for people who live there, and shows [JOB-09](#job-09-this-version-of-unlisted-does-not-know-the-place-that-somebody-chose). Nothing goes twice. They cannot choose "Another US state" while the newer version runs, because it puts them back. So let them choose it once the older one runs, and agree again. Their choice of companies then starts again with the smallest, so they choose that again too.

Never delete the database to make a message go away.

## Any part of the app

### APP-01: Something went wrong that has no code of its own

**What it means.** Nobody has foreseen this problem, or it has no code yet. It can also be a mistake in Unlisted.

A page that anybody can open, such as the one to sign in, shows `APP-01` for every problem with the server, so that strangers do not learn what is wrong.

If `message` is `Unlisted server crashed, because nothing caught an error`, the whole app has ended, and not only what it was doing at that moment. What somebody was saving then can be missing. Docker starts the app again if the compose file says `restart: unless-stopped`. Otherwise, start it yourself.

**How to check.** If you saw the code on a page, look in the log for the entry from the same moment. `time` in each entry says when it was written, in UTC, which can be some hours away from your clock. If `problemCode` is another one there, look that one up. Otherwise `message` in that entry says what failed, and `error` what kind of error it was. `places`, if it is there, names the files and lines of Unlisted's own code where it happened. Look at the entries just before it too. If it began after you changed something, look at that first.

**How to fix it.** If nothing explains it, [look for the message among the known problems](https://github.com/MitchCroft/Unlisted/issues), and report it there if it is new. Give the entry from the log and what happened before it. Leave out names, addresses and passwords.

### APP-02: Unlisted did not stop cleanly

**What it means.** When Unlisted is told to stop, it finishes the requests that it is working on, and then closes the database. It takes at most 8 seconds for that, because Docker ends a container by force after 10. This time something took longer, or failed. The database is not damaged: it undoes a change that was not finished. But what somebody was saving at that moment can be missing.

**How to check.** `message` says what it was:

- `Cut the connections that were still open when the server had to stop`: a request was not finished after 5 seconds. The database can be slow, or somebody's connection. It can also be a browser that had opened a connection and not used it yet; then nothing was cut off. If `Unlisted server stopped` comes after it, the rest went as it should.
- `The server did not close in time, although its connections were cut`: this should not happen, and nobody has seen it yet.
- `Unlisted server did not stop cleanly` or `Could not close the database when the server stopped`: `reason` says which part did not close. `error` and `code`, if they are there, say what kind of error it was.
- `Could not close the database after a failed start`: the entry `Unlisted server did not start` says why. Look up its code, because that is the real problem.

**How to fix it.** Start the app again. If it starts, there is nothing more to do, and whoever was saving something looks whether it is there. With SQLite, leave the files beside `unlisted.db` where they are: the last changes can still be in them. If it happens each time that you stop the app, [look for the message among the known problems](https://github.com/MitchCroft/Unlisted/issues), and report it there if it is new.

## The address of the app

### ADDRESS-01: Unlisted is opened at another address than the one in BASE_URL

**What it means.** Somebody has tried to sign in, or to change something, from a page at another address than `BASE_URL`. Unlisted refuses that, because another website could be behind it. Looking at pages works at any address, so it can seem that only signing in is broken. If `BASE_URL` begins with `https://` and the page was opened with `http://`, the page says so by itself and asks for no password.

`https://` and `http://` are different here, and so are two ports, and a name and the IP address behind it. The log says it once an hour at most.

**How to check.** Compare what is in the address bar of your browser with `BASE_URL` in the output of `docker compose config`. Everything up to the first single `/` has to be the same.

If they are the same, and signing in works, a stranger has tried it. It did not work, and there is nothing to do.

If they are the same, and it does not work, something in between changes the header `Origin`. Look for that word in the settings of your reverse proxy.

**How to fix it.** Open the app at the address in `BASE_URL`. If that is not the address that people use, correct it, and start the app again. The app works at one address only. To use another one as well, such as one with `www`, let your reverse proxy send people on to the right one.

## The copies of the database

These are for SQLite only. Before an upgrade changes the database, the app makes a copy of it in the folder `backups` beside the database. The name of a copy says which version of the database it holds, and when it was made: `unlisted.db.v6.2026-12-27T09-55-53-000Z.before-migration` holds version 6 and is from 27 December 2026. After a start that has worked, the app removes the copies that are no longer needed.

### BACKUP-01: Old copies of the database are not removed

**What it means.** There are copies that are no longer needed, and something keeps the app from removing them. The app works as usual, and nothing is lost. But the copies take up room, and they can still hold the details of people who were deleted since. `message` says what is in the way:

- `"backups" beside it is not a real folder`: mostly it is a link to another place. The app makes its copies there, but it removes nothing, because the files in that place could belong to something else. It can also be a file. Then the next upgrade cannot make its copy, and stops.
- `the clock is earlier than an upgrade`: the clock of the computer is wrong now, or it was ahead during an upgrade. The app cannot tell how old the copies are, so it removes none before the time in `until`.
- `the recorded time of an upgrade is damaged`: here too, the app cannot tell which copies are old.
- `Could not remove an old or unfinished copy`: mostly another program is using the file, such as a backup program or a virus scanner.

**How to check.** The first command shows a line that begins with `d` for a real folder, with `l` for a link, and with `-` for a file. After the arrow it says where a link leads. The second one shows the time in the same way as `until`, so that you can compare them:

```sh
sudo ls -ld /path/to/the/folder/backups
date -u +%Y-%m-%dT%H:%M:%SZ
```

**How to fix it.** It depends on what is in the way:

- **A link.** Stop the app, remove the link, and move the folder to its place. Without a slash at the end, `rm` removes only the link. If there are other things in that folder, make a new one instead, and move only the files whose names end with `.before-migration`.

  ```sh
  sudo rm /path/to/the/folder/backups
  sudo mv /other/disk/copies /path/to/the/folder/backups
  ```

  If the copies have to be on another disk, mount a folder of that disk in place of the link. In a compose file, that is one more line under `volumes:`, such as `- /other/disk/copies:/data/backups`.

- **A file.** Give it another name, as here. The next upgrade makes the folder.

  ```sh
  sudo mv /path/to/the/folder/backups /path/to/the/folder/backups.old
  ```

- **A clock that is wrong.** Correct it, and start the app again. A container has the clock of its computer. If the clock is right now, wait until the time in `until`, or delete the copies by hand.
- **A damaged time.** Delete the copies by hand. Do not change anything in the database for this.
- **Another program.** Close it, and start the app again. It tries at each start.

If you delete copies by hand, list them first:

```sh
sudo ls -l /path/to/the/folder/backups/
```

Look at each of them with the command in BACKUP-02. Of the good ones, keep the newest, and also the newest of the highest version among the good ones. You need them if an upgrade goes wrong. Keep a copy too if the command cannot say whether it is good. Then delete the others one by one, each with its full name:

```sh
sudo rm /path/to/the/folder/backups/unlisted.db.v4.2026-08-03T10-20-11-000Z.before-migration
```

### BACKUP-02: A copy of the database is damaged or cannot be read

**What it means.** If you ever have to go back to the copy that the entry names, it may be of no use. The database that the app works with is another file, and this says nothing about it. `version` and `takenAt` say which copy it is, in the same way as its name. `code` says what the app saw:

| `code`                            | What it usually means                                          |
| --------------------------------- | -------------------------------------------------------------- |
| `SQLITE_BUSY`                     | Another program was using the copy. It can still be good.      |
| `WRONG_SIZE`                      | A part of the copy is missing, or something was added to it.   |
| `NO_TABLES`                       | The copy is empty.                                             |
| `SQLITE_NOTADB`, `SQLITE_CORRUPT` | The copy is damaged, or the file is something else altogether. |

With any other code, the app could not read the copy, and it can still be good. The app reads only the beginning of each copy, so it does not notice every damage.

**How to check.** The program `sqlite3` looks through all of a copy, and changes nothing in it. On Debian and Ubuntu, `sudo apt install sqlite3` installs it. Put in the folder and the name of your copy:

```sh
sudo sqlite3 -readonly /path/to/the/folder/backups/unlisted.db.v6.2026-12-27T09-55-53-000Z.before-migration "PRAGMA integrity_check"
```

- `ok` means that the copy is good. Only with `NO_TABLES` it is not: an empty copy is `ok` too, but there is nothing in it.
- `file is not a database`, `database disk image is malformed` or a list of faults means that the copy is damaged.
- `unable to open database file` says nothing about the copy. There is a mistake in the name or the folder, or `sudo` is missing.
- `database is locked` means that another program is still using it.
- `disk I/O error` is about the disk, and not about the copy. DISK-01 says what to do.
- With any other answer, such as `malformed database schema`, keep the copy, but do not count on it.

**How to fix it.** Delete a copy only if it is certain that it is damaged. It depends on what you found:

- If the copy is good, there is nothing to do. If another program was using it, close that program, and the next start does not name the copy any more. With `WRONG_SIZE`, something was added at the end of a good copy. Each start then names it until the app removes it as an old one.
- A damaged copy cannot be repaired. If you have a backup of the whole folder from an earlier day, the copy may still be good there. If not, stop the app and make a copy of the whole folder as it is now, because you cannot go back to this one. Then delete the damaged one, with the last command of BACKUP-01, and the warning is gone.
- If it happens again, or to several copies, the disk itself may have a fault. DISK-01 says how to check it.

## The list of companies

### BROKERS-01: The newest list of companies cannot be fetched

**What it means.** Before Unlisted writes letters, it asks a public registry in California, `cppa.ca.gov`, for its newest list of companies that trade in personal details (data brokers). The registry gave no answer in time. Nothing is lost, and nothing was sent. `reason` in the same entry says how it went on:

- `The job goes on with the list that is there`: letters and reminders are written all the same. Only the part that waited was stopped. A company that was added to the registry only lately can be missing.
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

## The database

### DATABASE-01: Postgres does not let Unlisted set the isolation level

**What it means.** The isolation level says how Postgres treats changes that come at the same moment. Unlisted asks for `read committed` on each connection, and something refused that. Postgres itself allows it to everybody, so it is most likely a pooler or a proxy between the two. The app goes on with the level that Postgres gives it. Nearly always that is `read committed` too, and then nothing is wrong. With another level, a change can fail with `40001` in the log. Nothing of it is saved, and it works when you try again.

**How to check.** Ask for the level, with the same address as the app but without the password:

```sh
psql "postgres://user@127.0.0.1:5432/unlisted" -c "show default_transaction_isolation"
```

**How to fix it.** If the answer is not `read committed`, set it for the database. The owner of the database can do that:

```sql
ALTER DATABASE unlisted SET default_transaction_isolation = 'read committed';
```

If the answer is still another one, it is set for the user, which counts more. Then do the same with `ALTER ROLE` and the name of the user. Start the app again afterwards. The entry in the log keeps coming, once for each start, for as long as something refuses.

### DATABASE-02: A connection to the database fails, or the database does not answer

**What it means.** So far, one entry in the log has this code. When Unlisted starts, it opens four connections to Postgres for a moment, and this time it got fewer. `opened` says how many. The app goes on. But it uses up to 10 connections when several people work with it at the same time, and if there is no place for one then, what it was needed for fails. `reason` says why there was none:

| In `reason`                        | What it usually means                                                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `has no free place`                | All places are in use at the moment. With `08P01`, a pooler such as PgBouncer said so. Otherwise Postgres. |
| `no connection to Postgres within` | A pooler took the connection, but all of its own to Postgres are in use, or Postgres gives it no more.     |

A start that gets no connection at all has START-09.

**How to check.** Postgres keeps a few places for administrators, so ask as one. The first command shows how many connections there can be, and who has them now. The second one shows whether a user or a database has a limit of its own:

```sh
psql "postgres://postgres@127.0.0.1:5432/postgres" -c "show max_connections" -c "select datname, usename, count(*) from pg_stat_activity where usename is not null group by 1, 2 order by 3 desc"
psql "postgres://postgres@127.0.0.1:5432/postgres" -c "select rolname, rolconnlimit from pg_roles where rolconnlimit <> -1" -c "select datname, datconnlimit from pg_database where datconnlimit <> -1"
```

For PgBouncer, ask its own console, with a user from its setting `admin_users`. `max_client_conn` is how many connections it takes, and `default_pool_size` how many it makes to Postgres for one user and one database. In the last table, `cl_waiting` counts the ones that wait:

```sh
psql "postgres://admin@127.0.0.1:6432/pgbouncer" -c "show config" -c "show pools"
```

**How to fix it.** Make room for 10 connections of Unlisted beside those of everybody else, and start the app again:

- If the user or the database has a limit of its own, an administrator of Postgres can take it away:

  ```sql
  ALTER ROLE unlisted CONNECTION LIMIT -1;
  ALTER DATABASE unlisted CONNECTION LIMIT -1;
  ```

- If all places of Postgres are in use, end programs that keep more than they need. Or allow more, and restart Postgres:

  ```sql
  ALTER SYSTEM SET max_connections = 200;
  ```

- For PgBouncer, raise the number in `pgbouncer.ini`, and let it read the file again, as START-21 shows. From version 1.24 on, a user or a database can also have a limit there: `max_user_client_connections` and `max_db_client_connections`. None of this helps while the log of PgBouncer says `server login failed` with `too many` or `connection slots`: then Postgres gives it no more connections, and the points above make room.

### DATABASE-03: Postgres may lose changes that it has confirmed

**What it means.** When Postgres says that a change is saved, it should still be there after a crash or a power cut. That is only certain while three of its settings are on: `synchronous_commit`, `fsync` and `full_page_writes`. `message` says which one is off, and for whom. If the start of a job is lost in a crash, the job can run a second time, and data brokers can be written to twice. Without `fsync` or `full_page_writes`, a crash can also damage the whole database.

If `message` says that the settings could not be read, Unlisted does not know whether one is off. In both cases the app goes on, and says it again at the next start.

**How to check.** Ask with the same address as the app, also with what stands after a `?` in it, but without the password:

```sh
psql "postgres://unlisted@127.0.0.1:5432/unlisted" -c "select name, setting, source from pg_settings where name in ('synchronous_commit', 'fsync', 'full_page_writes')"
```

If `setting` is `off` nowhere, see whether `message` names `PGOPTIONS`. This command cannot show what that variable does, so look for it in the environment of the app, for example in the compose file. If `message` does not name it, there is nothing to fix.

**How to fix it.** Turn on what is off, in the place that `source` names, and start the app again. `fsync` and `full_page_writes` can only be set for the whole server.

| `source`             | What turns it on                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `client`             | Take the setting out of the options in `DATABASE_URL`, or out of the variable `PGOPTIONS` of the app.                    |
| `user`               | `ALTER ROLE unlisted SET synchronous_commit = on;`                                                                       |
| `database user`      | `ALTER ROLE unlisted IN DATABASE unlisted SET synchronous_commit = on;`                                                  |
| `database`           | `ALTER DATABASE unlisted SET synchronous_commit = on;`                                                                   |
| `global`             | As an administrator of Postgres: `ALTER ROLE ALL SET synchronous_commit = on;`                                           |
| `configuration file` | As an administrator of Postgres: `ALTER SYSTEM SET fsync = on;`, with the name of yours, then `SELECT pg_reload_conf();` |
| `command line`       | Take it out of the command that starts Postgres, for example in the compose file, and restart Postgres.                  |

If `fsync` was off, also run `sync` on the computer of Postgres afterwards, or restart that computer. Then what was saved until now gets to the disk too.

Some providers turn `fsync` or `full_page_writes` off because their storage does not need them. Then leave them as they are. The entry keeps coming. The file system ZFS needs `fsync`, but not `full_page_writes`.

## The disk with your data

### DISK-01: The disk with the data is full or read-only, or refuses the app

**What it means.** The app wanted to read, save or remove something in the folder with its data, and the computer did not let it, or could not do it. `message` says what it was. `code` says why:

| `code`                               | What it usually means                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EACCES`, `EPERM`                    | The user that the app runs as may not use a file or a folder. Often another user has made it, such as `root` with `sudo`.                                           |
| `EROFS`, `30`                        | The disk can only be read. Linux also sets a disk to that by itself when it finds a fault.                                                                          |
| `ENOSPC`, `SQLITE_FULL`, `28`        | The disk is full.                                                                                                                                                   |
| `EIO`, `SQLITE_IOERR_READ` and so on | The disk cannot read or save something. It may be wearing out, or the connection to it is broken. With a code that begins with `SQLITE_IOERR`, it can also be full. |
| `122`, or no code                    | The app's user has used up the room that it may have (its quota), although the disk is not full.                                                                    |

If the entry is about copies of the database, the app works as usual. If it could not read a copy, that copy can still be good.

If the entry says that something could not be taken out of the files of the database at once, it is deleted, and the app does not show it any more. Somebody who gets hold of the files could still find it there. When the disk is in order again, stop Unlisted and start it again: that takes it out.

**How to check.** On Linux, the first command shows the number of the user who owns each file, and what that user may do. The second one shows how much room is left. The third one shows `rw` if the disk can be changed, and `ro` if it can only be read. If the entry is about copies of the database, look at the folder `backups` in it in the same way:

```sh
sudo ls -ln /path/to/the/folder
df -h /path/to/the/folder
findmnt -T /path/to/the/folder
```

**How to fix it.** Stop the app first, whatever it is. Correct what is wrong, and start the app again:

- `EACCES` or `EPERM`: make the app's user the owner of the folder and of all that is in it, and let that user read and change it. Replace `1000` with the number of that user. START-02 says how to find it.

  ```sh
  sudo chown -R 1000 /path/to/the/folder
  sudo chmod -R u+rwX /path/to/the/folder
  ```

- `EROFS` or `30`: in a compose file, take `:ro` off the end of the line under `volumes:`. If it is not there, the disk may have a fault.
- `ENOSPC`, `SQLITE_FULL`, `28`, `122`, or no code: make room on the disk, or let the user have more of it. In the folder with the data, delete nothing but old copies of the database. The end of BACKUP-01 says which ones to keep, and how to delete the others.
- `EIO`, or a code that begins with `SQLITE_IOERR`: look first whether the disk is full. If it is not, copy the whole folder to another disk, while it can still be read. The app must not run while you do that: a copy that is made while it saves something can be of no use. Then look at the cable or the network, and replace the disk if it happens again.

### DISK-02: The folders of the people are not there, or cannot be trusted

**What it means.** Unlisted keeps a folder for each person, with the letters that were written and sent. They are all in a folder named `people`, in the folder that `DATA_ROOT` names. When the app started, that was not as it has to be. So no letters are written, and everything else works, except that nobody can be added. The same code also comes when somebody is added and there is no folder for them. If a job ran all the same, it would take everybody for new and write to every company again. `reason` says what is wrong:

- `is not there`: most often the disk with the data is not connected, or `DATA_ROOT` names another folder than before. It is also so when a backup of the database was put back without the folders.
- Anything else is about who may use the folder: it is a link, it belongs to another user than the one that the app runs as, or others may change it. This can happen after files were copied.

**How to check.** Look at both folders on the computer that runs Unlisted:

```sh
sudo ls -ldn /path/to/the/data /path/to/the/data/people
```

- `No such file or directory` means that the disk or the folder is missing.
- Each line has to begin with `drwx`, and may have no `w` after that. The third thing in it has to be the number of the user that the app runs as. For the first folder, `0` is fine too.

**How to fix it.** Do not make the folder `people` yourself. An empty one would hide that the letters are missing.

- If it is not there: connect the disk, or correct `DATA_ROOT` or the line under `volumes:` in the compose file. If the folder is really gone, put it back from the backup that the database is from.
- The wrong owner or rights: give the folders back to the user that the app runs as, and close them to others. Replace `1000` with the number of that user. START-02 says how to find it.

  ```sh
  sudo chown -R 1000 /path/to/the/data/people
  sudo chmod -R u+rwX,go= /path/to/the/data/people
  ```

Then start Unlisted again. It looks at this only when it starts. Somebody who could not be added is not there, so add them again.

## Jobs

Unlisted writes letters, sends them and reads replies with another program, and starts it anew for each piece of work. That is a job. Each job gets limits: it can use the folder of one person and the ports of their mail servers, and nothing else on this computer. So a mistake or bad code in that program does not reach the other people, the app or its database. A job that cannot be limited does not start.

### JOB-01: This system cannot limit what a job can do

**What it means.** The system lacks something that the limits need. No job can start, so no letters are written or sent and no replies are read. Nothing is lost, and everybody can still sign in and read what is there. The app looks at the system at every start. `reason` in the same entry says what is missing:

- `Landlock, which limits files, is not part of this kernel`: Landlock is the part of Linux that limits files. It came with Linux 5.13, and some newer kernels are built without it, such as those of Raspberry Pi OS.
- `Landlock, which limits files, is too old in this kernel`: it is there, but cannot do what the limits need.
- `Landlock, which limits files, is switched off on this system`: the kernel has it, but it was not switched on when the computer started.
- `jobs run only on 64-bit Linux, on an Intel, AMD or ARM processor`: this is another system.
- `jobs need glibc, and this system has another C library`: this happens on Alpine Linux, or in an image that is made from it.
- `this kernel cannot filter system calls`: the kernel was built without another part that the limits need.

**How to check.** `reason` is what the kernel itself answered, so it counts more than anything below. To see it for yourself, run this on the computer that runs Unlisted, not in the container, because a container uses the kernel of that computer:

```sh
uname -srm
grep LANDLOCK= /boot/config-"$(uname -r)"
cat /sys/kernel/security/lsm
```

- The first line shows the version of Linux and the processor.
- The second one tells whether the kernel was built with Landlock. `CONFIG_SECURITY_LANDLOCK=y` means yes, and nothing at all means no. If the file does not exist, try `zcat /proc/config.gz | grep LANDLOCK=`. Some systems have neither.
- The third one lists what is switched on, and `landlock` has to be in it. If the file does not exist, that says nothing about Landlock: some systems do not show it. Then go by `reason`.

To ask again without starting Unlisted, run this in its folder:

```sh
docker compose run --rm --no-deps unlisted apps/server/src/job-isolation/cli.ts
```

It answers with yes or no, in the same words as the log. If Unlisted runs without a container, the command is `npx tsx apps/server/src/job-isolation/cli.ts`.

**How to fix it.** It depends on `reason`:

- Not part of this kernel, or too old: if Linux is older than 5.13, update the system. If it is newer, the kernel was built without Landlock, and no setting adds it. You need another kernel that has it, or another system. On a Raspberry Pi, for example, Ubuntu has it with all its updates. From Linux 6.7 on, the limits also cover the ports that a job connects to with TCP. [JOB-04](#job-04-this-system-cannot-limit-which-ports-a-job-connects-to) says what that means.
- Not part of this kernel, although the second command shows `=y`: something between the app and the kernel can refuse it, such as an old version of Docker. Update that.
- Switched off: add it to the setting `lsm=` that the kernel starts with. Take the list that the third command has shown, put `landlock,` in front of it, and start the computer again. How to change that setting depends on your system. This helps only here.
- Another C library, or a system that is not Linux: run Unlisted on a system that has what is needed, or in a virtual machine with one. On Windows, that can be WSL 2.

If `reason` is about Landlock and you cannot change the system, you can accept weaker protection. With it, a job can read and change everything that Unlisted keeps about everybody, and it can get at the passwords of all mailboxes. Read [JOB-03](#job-03-jobs-run-with-weaker-protection) before you choose it. It does not help with the other reasons.

### JOB-02: A job cannot be started with its limits

**What it means.** The system has what the limits need, but this job could not be started with them. Most often a file is missing, or a folder has the wrong owner. If the message is `The check of the limits for jobs failed`, this happened when the app started and tried it with a job that does nothing. `reason` in the same entry says what is wrong:

- `Python could not be started`: there is no Python at the path in `JOB_PYTHON`, or it cannot be run. Without that setting, the path is `/usr/bin/python3`. On Windows it is always so, because jobs need Linux: see JOB-01.
- `a temporary folder could not be made`: the app may not write to the folder for temporary files, which is usually `/tmp`. Only the check needs it.
- `the check of the sandbox ended without saying why`: something stopped it, for example because the computer is short of memory. It is also so when something else than a working Python is at that path, or when a part of Unlisted is damaged.
- `the check of the sandbox did not end`: it took longer than 30 seconds, and the app has stopped waiting for it. The computer is too busy, or what is at that path is not Python itself but starts another program, and that one hangs.
- `Could not start`, with a path: Python is not there, or cannot be run. The name after the path is the system's own, such as `ENOENT` for a missing file.
- `this Python lacks a module that the launcher needs`: only a part of Python is installed, as with the package `python3-minimal` of Debian and Ubuntu.
- `Python could not open the launcher, which is a part of Unlisted`: a file of the app is missing, or the user that the app runs as may not read it.
- `something that the job has to read is missing`: the folder with the other program (`UPSTREAM_FOLDER`), or the file with the certificates for mail servers (`MAIL_CERTIFICATES`), is not where the settings say. Without the second one, the file is `/etc/ssl/certs/ca-certificates.crt`. On Debian and Ubuntu it comes with the package `ca-certificates`.
- `the job's folder must belong to its user and be closed to all others`: the folder of a person belongs to another user than the one that the app runs as, or others may open it. This can happen after a backup was restored or files were copied.
- `a folder in the job's folder belongs to another user`: the same, for the folder `outbox` inside the folder of a person.
- `could not close the folders in the job's folder`: the app may not open or change that `outbox`. One reason is a disk that can only be read. `EUCLEAN` means that the disk has to be repaired.
- `the job's folder and what the job may read must lie apart`: one of the paths above lies inside the folder of a person, or the other way round.
- `could not`, with another step and a name such as `EPERM`, or `the limits do not hold`: the system refused to set a limit, or said that it did and does not keep to it.
- Anything else is probably a mistake in Unlisted.

**How to check.** For a folder with the wrong owner, look at the folders of the people. They are in `people`, in the folder that `DATA_ROOT` names:

```sh
sudo ls -ln /path/to/the/data/people
```

Each line has to begin with `drwx------`, and the third thing in it has to be the number of the user that the app runs as. The names of these folders are not the names of people, but do not show them to anybody all the same.

For a missing file, look whether it is at the path that the setting has. In a container, that is a path inside the container.

Other folders in there stop nothing. If one belongs to another user, the log has a warning without a code, "The app may not change a folder inside a person's folder", and the jobs go on. Some backup programs and storage devices make such folders by themselves, and you can leave them.

**How to fix it.** It depends on `reason`:

- A missing file: correct the path, or put the file there. If it is a part of Unlisted, install the app again.
- No Python, or only a part of it: install all of it. On Debian and Ubuntu, that is the package `python3`.
- No temporary folder: with `read_only: true` in the compose file, add `tmpfs: /tmp` beside it. Otherwise, let the user that the app runs as write to `/tmp`.
- The check ended without saying why: start the app again when the computer has less to do. If that does not help, run `/usr/bin/python3 --version` where the app runs, with your own path if you have set `JOB_PYTHON`. If it does not answer with a version, install Python again. If it does, install Unlisted again.
- The check did not end: start the app again when the computer has less to do. If it is the same then, let `JOB_PYTHON` name the Python of the system itself, which is usually `/usr/bin/python3`.
- The wrong owner or rights: give the folders back to the user that the app runs as, and close them to others. Replace `1000` with the number of that user:

  ```sh
  sudo chown -R 1000 /path/to/the/data/people
  sudo chmod -R u+rwX,go= /path/to/the/data/people
  ```

- A limit that the system refuses or does not keep to: some hosts run containers on a kernel of their own that does not know these limits, or forbid them in their settings. Try Unlisted on an ordinary Linux. If that is what you have, [report it](https://github.com/MitchCroft/Unlisted/issues) with the entry from the log.

### JOB-03: Jobs run with weaker protection

**What it means.** A job writes, sends and reads mail for one person. For that it runs another program, [f\*ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers), with the password of that person's mailbox. Unlisted normally locks each job in, so that it reaches only the folder of its own person. This system cannot do that, and somebody has accepted it with `JOB_ISOLATION=weaker`. The app says so in the log at every start, unless `LOG_LEVEL` is `error`: then the log has no warnings, and this is one.

A job still cannot start another program, and it is given the password of only one mailbox. But if there is something bad in the other program, or somebody finds a mistake in it, nothing keeps a job from this:

- It can read and change the letters, replies and details of everybody who uses this Unlisted.
- It can read and change the database, if that is SQLite. The passwords of the mailboxes are encrypted in it.
- It can get at the app's own secrets: `SECRET_KEY`, which opens those passwords, and `DATABASE_URL` with the password of Postgres. **They are not protected from a job.** The app looks at every start whether a job could simply read them. In the container it then does not start (START-31). Without a container, the message says `It can also read SECRET_KEY`. If it does not say that, it is only harder, not impossible. With the same means, a job could take over the running app.
- It can send what it has read to any computer.

So **a bad release of the other program could take the passwords of all mailboxes and send them away.** We know of none that does. Before Unlisted uses a release in which the program has changed, a person reads the change. A release that changes only the lists of companies goes in without that, after automatic tests. The limits are there for the day when something is missed.

So weaker protection is reasonable for a household in which everybody trusts each other. It is not if you run Unlisted for others who trust you with their mailbox.

**How to check.** `reason` says what this system lacks. JOB-01 says how to see it for yourself. This shows whether weaker protection would help on a system, and changes nothing:

```sh
docker compose run --rm --no-deps --env JOB_ISOLATION=weaker unlisted apps/server/src/job-isolation/cli.ts
```

Without a container, it is `JOB_ISOLATION=weaker npx tsx apps/server/src/job-isolation/cli.ts`.

**How to fix it.** The better way is a system that has the limits. JOB-01 says how to get there. The app then uses them by itself, even if the setting is still there, and you can take it out.

If the message says `It can also read SECRET_KEY`, run Unlisted in its container, with [the compose file](../install.md). That closes this one way to the key, and nothing else in the list above.

If you do not want weaker protection any more, take `JOB_ISOLATION` out of the compose file. Then no job starts on this system.

To choose it, if you have read all of the above: with the compose files of Unlisted, [the guide](../install.md#weaker-protection) has the steps. With others:

1. Give `SECRET_KEY` itself and not `SECRET_KEY_FILE`, and with Postgres also `DATABASE_URL` and not `DATABASE_URL_FILE`. Otherwise the app does not start. START-23 says how. Whoever manages Docker on the computer can then see the key.
2. Add `JOB_ISOLATION: weaker` to the compose file, in small letters.

There is no value that switches the protection off completely.

### JOB-04: This system cannot limit which ports a job connects to

**What it means.** Unlisted limits which files a job can use, but not which ports it can connect to. That needs Linux 6.7 or newer. Jobs run, and this counts as protected: a job still reaches only the folder of its own person, and cannot start or see another program. But if something bad gets into the program that it runs, that could connect to anything this computer can reach, such as a router or a printer at home.

**How to check.** This shows the version of Linux. Run it on the computer that runs Unlisted. In a container it shows the same, because a container uses the kernel of its computer:

```sh
uname -r
```

**How to fix it.** You do not have to do anything. If you want the limit too, update the system of the computer to one with Linux 6.7 or newer, such as Debian 13 or Ubuntu 24.04. A newer image of Unlisted does not change this.

The limit does not close everything. It is on TCP, which mail and websites use. With UDP, another way to send, a job can still reach every port on nearly all systems of today. And it limits ports, not computers: a job can still reach a router or a printer at a port that it needs, such as 443.

### JOB-05: The program that writes the letters is missing, damaged or of another version

**What it means.** Unlisted looks at the files of the other program before each job, and runs only a version that it was tested with. This time it did not start the program. Nothing was written or sent, and everything that was there before is as it was. `reason` in the same entry says what is wrong: nothing is installed, the version is another one, or a file is not the one that was installed.

**How to check.** Show what is in the folder of the program. `UPSTREAM_FOLDER` names it, and without that setting it is `/opt/unlisted/upstream`. In a container, that is a path inside the container:

```sh
ls /opt/unlisted/upstream
```

There should be two folders in it: `fuck_data_brokers`, and one whose name ends with the version and `.dist-info`. Nothing else should be there.

**How to fix it.** It depends on how you run Unlisted:

- If you use the image of Unlisted, the program is a part of it. Take `UPSTREAM_FOLDER` out of the compose file if it is there, and do not mount anything over that folder. Then fetch the image again and start it.
- If you have installed Unlisted yourself, stop it, take the folder away, and install the program again as [this page](https://github.com/MitchCroft/Unlisted/blob/main/docs/upstream/versioning.md#installing-the-pinned-version) says. Do not install a newer version than the one that it names: only an update of Unlisted brings that.
- If `reason` says that a file cannot be read, let the user that the app runs as read the folder and everything in it.

Then start the job again. You do not have to start the app again.

### JOB-06: A setting for the jobs is not a full path

**What it means.** `JOB_PYTHON`, `UPSTREAM_FOLDER` or `MAIL_CERTIFICATES` has a value that does not begin with `/`, so the app does not start. `reason` says which one. They say where the things are that the jobs need, and a job does not run in the folder of the app, so it would look for any other path in the wrong place.

**How to check.** Look at the value in the compose file. The section "See which settings the app gets" at the top of this page shows what really reaches the app. Typical mistakes are `python3` in place of `/usr/bin/python3`, a path that begins with `./` or `~`, and quotes that became a part of the value.

**How to fix it.** Most people do not need these settings: take the line out, and the app uses the usual path. Otherwise write the whole path, from the first `/` on and without quotes. In a container it is the path inside the container.

### JOB-07: What people see of their requests is out of date, or a message to them is late

**What it means.** After each job, Unlisted reads the record in the folder of the person again, saves what it shows of their requests, and tells the person what changed. One of these steps did not work. The record itself is not changed by this, and no letter is lost or sent twice because of it. The list goes on showing what it had before, with the time of the last update. Unlisted tries again every 15 seconds, also after a restart, so one such entry by itself is nothing to worry about. The same cause is in the log only once.

**How to check.** Look at the rest of the entry:

- `error` and `code` are about the database: it did not answer, or refused something. Other entries of the same moment say the same. See whether the database runs, and whether its disk is full.
- The message says that the requests could not be read from the folder, or that the record is gone, older or another one than expected. Then the trouble is in the folder of that person. `personId` is the name of the folder.
- The message says that what a job did could not be saved. Then no other job of that person starts until it is saved, and each one that is tried fails with a message to them. Nobody else is held up.
- The message says that what a person has to be told is damaged in the database. Nobody is told of that one change. The list of requests has it all the same.

**How to fix it.** When the database was away, start it again. Nothing else is needed. When the folder is the trouble, restore the newest copy of it from your backups, together with the database of the same time. Jobs do not start for that person before that, and another entry says why. When what a job did could not be saved and the database works again, wait a minute, and restart Unlisted if the next job of that person still does not start. Their jobs then start again. The letters that went stay in the history, but the address and the time of the last ones can be missing. When the list is still out of date a few minutes after everything works again, restart Unlisted once and look at the log.

### JOB-08: Unlisted cannot tell whether it may keep the text of replies

**What it means.** Each person chooses what happens with the text of what companies write: Unlisted reads it in the mailbox, the person pastes it, or nothing is kept. For one person, what is stored about this choice is damaged. Until somebody chooses again, Unlisted acts as if they had chosen that nothing is kept: it fetches no text, and it keeps none. The texts that are there already stay, and nobody else is affected.

**How to check.** `personId` in the entry is the person, and `column` is `person.reply_texts`. Something other than Unlisted has changed the database, or its file is damaged. Look for other entries about values that cannot be read.

**How to fix it.** The owner of the person opens their settings and chooses again. That repairs it. If there are more such entries, restore the newest copy from your backups, with the database and the folders of the same time.

### JOB-09: This version of Unlisted does not know the place that somebody chose

**What it means.** A newer version of Unlisted can have more places to live in. Somebody chose one of them, and then an older version was started, which does not know it. To be safe, this version does nothing for that person: it writes and sends no letters, and reads no replies. What waits stays as it is, and everybody else goes on as before.

The message can also be about the law in a request. Then the details have another place by now, but requests from the newer version still have the law of the old one. While the letter of such a request waits to go again, for example to another address of the company, nothing goes for this person, because that letter could arrive twice. While such a request that went has no outcome yet, no replies are read, because this version could not note them. Another place in the details changes neither.

**How to check.** See whether an older version of Unlisted runs than some days ago, for example because you went back after an upgrade. The details of the person say where they live.

**How to fix it.** Run the newer version again. Nothing that stopped starts again by itself. So look for replies again, and look at the letters that wait and approve them again.

If you have to stay with the older version, whoever looks after the person can choose another place that fits in the details, and agree again. New letters then use the law of that place. For the requests from the newer version, wait until that one runs again:

- **Look into the mailbox yourself for replies to them.** This version cannot note such an answer if you add it by hand either. Add it once the newer version runs.
- **If a company writes again after such a request had its outcome,** a look for replies shows that mail as one to look at yourself. It counts as read then, so the newer version does not note it either. Add it by hand there if it matters.
- **Writing letters can end with "The removal tool did not finish this",** although new letters are there. Look at them before you start it again.

If somebody looked for replies with a version that does not have this message yet, after another place was chosen: the answers to the earlier requests count as read, and the newer version does not note them afterwards. Look into the mailbox, and add those answers by hand once the newer version runs.

### JOB-10: Unlisted cannot tell which reminders somebody set aside

**What it means.** When somebody sets a reminder aside, Unlisted remembers that, and no reminder goes to that company until they undo it. What is stored about that for this person is damaged. To be safe, no reminder goes to any company for them. All other letters go as before, and nobody else is affected.

**How to check.** The log names the person by their id, and says it once until it is repaired. The page of each company that would get a reminder says that Unlisted cannot tell whether it was set aside.

**How to fix it.** Look for the reason first: a full or failing disk, or somebody who changed the database by hand. If you have a backup of the database and of the folders from before, you can put both back. Otherwise, whoever added the person opens the page of a company that should get its reminder, and presses "Let the reminder go". Do that for each such company. Unlisted writes the reminder the next time it looks for what is due, and it waits for a check before it goes.

### JOB-11: Unlisted cannot tell for how long it keeps the texts of replies

**What it means.** Each person chooses for how long the texts of replies are kept. For one person, that choice is damaged in the database, so nobody can tell what it was. To be safe, Unlisted deletes none of their texts because of their age. New replies are still kept, and everybody else goes on as before.

**How to check.** The log has the id of the person, and `person.reply_texts_kept_for` as the place. It does not say what stands there. The part "How long the texts are kept" on the page of that person's mailbox says that the choice cannot be read any more.

**How to fix it.** The owner of that person chooses again there. Unlisted asks first if texts would go because of it, and says how many.

If it comes back, or more than one person has it, something else changed the database, or the disk fails. Put back a backup from before that.

## Mailboxes

### MAILBOX-01: The port of a mail server is one that Unlisted or its database uses

**What it means.** Somebody has saved a mailbox whose server for sending or for reading has the same port as Unlisted itself, or as its database. A job may connect only to the ports of its mailbox, and it can do that on any computer, also on this one. With such a port it could reach the app or the database, so it does not start. Today the page refuses such a port when somebody saves it, and shows this code beside the field. A job finds one when `PORT` or `DATABASE_URL` was changed later. `reason` says whether it is the port for sending or for reading mail.

**How to check.** Compare the port in the settings of that mailbox with `PORT`, and with the port in `DATABASE_URL`. Without a number there, Unlisted uses 3000 and Postgres 5432.

**How to fix it.** Most often the port is a typing mistake. The page of your mail provider says which one is right. Usual ones are 465 or 587 for sending, and 993 for reading. If the mail server really listens on that port, give Unlisted or the database another one.

### MAILBOX-02: The mail server does not accept the username and password

**What it means.** The mail server said no to the sign-in, so nothing went and nothing was read at that moment. If it gave a number, such as 535, it is in `code`. Many providers do not take the password of their website here. They want an app password, which is a long one that they make for one program. App passwords can end when the normal password changes. Another number, such as 550, often means that the provider has closed the account, or has not opened it for programs like Unlisted.

**How to check.** Sign in to the website of the mail provider as usual. If that works, most often only the password for programs is wrong or missing. With a number such as 550, look also for a message from the provider about the account. Search the help pages of the provider for "app password". For Gmail, app passwords are at https://myaccount.google.com/apppasswords, and two-step verification has to be on.

**How to fix it.** Make a new app password there, and save it in the settings of the mailbox. If the username is wrong, correct that too: most providers want the whole address. Do not try the same password again and again. Some providers lock an account after a few wrong ones. With a number such as 550, a new password does not help: ask the provider to open the account again, or to allow programs to sign in to it.

### MAILBOX-03: The mail server cannot be reached, or does not offer what Unlisted needs

**What it means.** The computer with Unlisted did not get through to the mail server, lost the connection, or found no encrypted way to sign in with a password. `reason` says which it was. Outlook.com, Hotmail and Live are always like this, because Microsoft takes only its own sign-in there.

If `reason` says that the mail server hung up during the sign-in, the most likely reason is a wrong password. Gmail does that on port 587. Port 465 was not tried. Unlisted cannot be sure, because a connection that breaks at that moment looks the same. Go to MAILBOX-02 first. In all other cases, this problem says nothing about the password.

If a connection was lost while a letter was on its way, nobody knows whether that letter went. Unlisted then names the letter under "Check and send", with its address and subject. Look into the folder "Sent" of the mailbox before you answer. Some mail providers keep no copy there of letters that a program sends. If you know of one that went for certain and it is not there either, the folder cannot tell you: say that you cannot tell.

**How to check.** Run this on the computer with Unlisted, with the server and port from the settings of the mailbox. For port 465 or 993, leave out `-starttls smtp`. Press Ctrl and C to end it.

```sh
openssl s_client -starttls smtp -verify_hostname smtp.example.org -connect smtp.example.org:587
```

`CONNECTED` and a certificate mean that the server is there and that the connection can be encrypted. `Connection refused`, or no answer at all, means that the name or the port is wrong, that the server is down, or that something in between blocks it. Some home internet providers and many rented servers block the ports for sending mail.

**How to fix it.** Correct the server, the port and the kind of encryption. The help pages of the provider have them. If the port is blocked, ask whoever runs the network or the server to open it. For a mailbox at Outlook.com, Hotmail or Live, use an address of another provider.

### MAILBOX-04: The certificate of the mail server cannot be verified

**What it means.** With its certificate, a mail server shows that it is the one that it says it is. This one could not show it, so Unlisted did not give it the password. The name in the settings can be another one than in the certificate, the certificate can be too old, or the server can have made it itself. Somebody could also be between you and the server.

**How to check.** Run the command of MAILBOX-03. Near the end, `Verify return code: 0 (ok)` means that the certificate is good. `62 (hostname mismatch)` means that it belongs to another name, and `18 (self-signed certificate)` that the server made it itself. Check the date and time of the computer as well: with a wrong date, good certificates look too old or too new.

**How to fix it.** Use the name of the server that the provider gives. If the server is your own, get a certificate for it that computers trust already, for example from Let's Encrypt. If the server of a big provider has a bad certificate, do not go on from this network.

### MAILBOX-05: The mail server takes no more letters for now

**What it means.** Most providers limit how many mails somebody can send in an hour or a day, and new accounts often get much less. The mail server can also say "not now" for another reason, for example because of one address. The letters that it did not take still wait, and `code` has the number that it gave, if that is known.

**How to check.** Search the help pages of the provider for "sending limit". If Unlisted names a letter at which it stopped, and stops at the same one a day later, the problem is the address of that company, and not a limit.

**How to fix it.** Wait, usually for a day, and then send the rest. It helps to send fewer letters at a time. If it is always the same letter, leave it out. The others can go then.

### MAILBOX-06: The mail server does not let this person send

**What it means.** The sign-in worked, but the mail server takes no letters from this person, or not from this address. Often the address in the person's details is not the one of the mailbox. It can also be a new account that the provider has not opened for sending yet, or one that it has closed. All letters that wait are still there, unless Unlisted says that it sent some before.

**How to check.** Compare the address in the person's details with the one of the mailbox. Then write a mail to a friend with the website of the provider. If that does not go either, it is the account. `code` has the number that the server gave.

**How to fix it.** Use the address of the mailbox in the person's details. If it has to be another address, add it at the provider first. Many call that an alias, or "send mail as". If the account itself cannot send, ask the provider.

### MAILBOX-07: The mail server does not take the addresses of the companies

**What it means.** The mail server took none of the last addresses that it was asked about. Most often it refused them. It can also have given an answer that is neither a clear yes nor a clear no, and `reason` says so then. Unlisted does not send after such an answer, because the letter would be lost. It can be that these companies have given up their addresses. When it is about several of them, the mail server more often refuses everybody, for example because it does not accept the person's own address.

`reason` tells how far it got. If it is about addresses that the server "was asked about", that was before the first letter. Then nothing went and nothing is lost. Otherwise, letters were already going out. Each one that was refused then is off the list and does not go again, and Unlisted names those whose address may well be right.

**How to check.** Write a mail with the website of the provider to somebody you know. If that does not go, it is not about the companies: see MAILBOX-06. If it does go, search the website of one of the companies for its address.

**How to fix it.** If the account is the problem, fix that first and then send again. If only these few addresses are gone, leave out those letters and send the rest. That can take several tries, because Unlisted stops at the first address that is refused until the mail server has taken a letter, and after that at the second one in a row. Each try takes one of them off the list, and the other letters keep waiting. Before the first letter, Unlisted asks about up to five addresses, until the mail server takes one. It names those that were refused and still wait, and the person can set them all aside in one step. You can also send all the same, without asking the mail server first. Do that only when you know that the account can send. If it cannot, each such try can cost two letters, and rarely one more. Nothing brings those back.

### MAILBOX-08: The mail server cannot use an address with special characters

**What it means.** An address has a letter such as "ü" or "é" in it. Only some mail servers can use such an address. It is the address of a company or the person's own. Nothing after that letter was tried.

**How to check.** If Unlisted names a letter at which it stopped, look at the address of that company. Otherwise, look at the address in the person's details.

**How to fix it.** Leave out the letter to that company, and then the others can go. You can write to it from another mailbox, or through a form on its website. If it is the person's own address, use one with only plain letters.

### MAILBOX-09: Unlisted cannot tell whether the mail server takes letters from this person

**What it means.** Before the first letter, Unlisted asks the mail server whether it takes letters from this person. This time it did not get an answer that it understands, or something went wrong while it asked. That does not mean no. Nothing went, and every letter still waits.

**How to check.** Try again after some minutes. If it stays like that, write a mail with the website of the provider to somebody you know. `reason` says what was odd, and `code` can have a number from the server.

**How to fix it.** Often it goes away by itself. If it does not, and the account can send, you can send all the same, without asking first. The risk is the one in MAILBOX-07, so try it with few letters waiting. Please also open an issue with the log entry, because then Unlisted does not understand this mail server yet. The entry has no address and no password in it.

### MAILBOX-10: The mail server was not found, or an admin has to allow it first

**What it means.** Unlisted looks at where the name of a mail server leads before it connects. It did not connect to this one, so nothing went and no letter is lost. The person only reads that Unlisted cannot use the server, and to check its name and port, so that nobody can find out in this way which machines there are in your network. An admin also gets a link to the page **Servers**. `reason` in the log says more, and `use` whether it is the server for sending or for reading:

- `nobody knows its name`, `its name cannot be looked up` or `looking up its name takes too long`: there is a typing mistake, or the computer with Unlisted has no working name server at that moment.
- `an address of it is not on the internet`: it is in a private network or on the same computer. One such address is enough, also beside others.
- `the port is not a usual one for mail`: without an admin's permission, only 465 and 587 can be used for sending, and 993 for reading.

**How to check.** Run this on the computer with Unlisted, with the server from the settings of the mailbox. In a container, run it inside of it, because a container can know other names.

```sh
getent ahosts smtp.example.org
```

It prints every address of the name, and nothing when nobody knows it. Addresses that begin with `10.`, `127.`, `192.168.`, `fd` or `fe80`, or with `172.16.` to `172.31.`, are not on the internet. There are more of these.

**How to fix it.** Correct the name or the port, if one of them is wrong. A mail server in your own network, or at another port, has to be allowed by an admin:

1. Sign in as an admin and open **Servers** in the menu.
2. Enter the name or the IP address exactly as it is in the settings of the mailbox, and the port. A name and its address count as two servers. In a container, `localhost` is the container itself and not the computer that it runs on.
3. Choose what it is used for, and press **Allow this server**. Do that once for sending and once for reading, if the mailbox uses the server for both.
4. Test the mailbox again, or save it again if it could not be saved.

Ports 80 and 443 cannot be allowed, because they are for websites. Everybody with an account can use an allowed server for a mailbox.

If it worked before, try again later first, when `reason` is about looking up the name: that fails for a moment when the internet or the name server is down, and nothing has to be changed. The person reads that too. Otherwise look at **Servers**. Somebody may have taken the server back: the next job of each mailbox that uses it then ends with this message, and works again once the server is allowed again. An entry there that "cannot be read" allows nothing. Take it back, and allow the server again.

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
- `http://192.168.1.20:3000` is an address in a home network. The app starts with it only if you accept that signing in is not encrypted. START-25 says how.
- `unlisted.example.org` does not work, because `https://` is missing.
- `https://example.org/unlisted` does not work, because something comes after the name.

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

**What it means.** The app cannot reach the database that `DATABASE_URL` names, or may not use it. `reason` has a code in brackets, or says in words what is wrong:

| In `reason`                        | What it usually means                                                             |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| `EACCES`                           | SQLite: the user that the app runs as may not use the file or its folder.         |
| `EISDIR`                           | SQLite: the address names a folder. It has to name a file.                        |
| `SQLITE_NOTADB`                    | SQLite: the file is not a database.                                               |
| `SQLITE_CORRUPT`                   | SQLite: the file is damaged.                                                      |
| `SQLITE_FULL`                      | SQLite: the disk is full.                                                         |
| `ECONNREFUSED`                     | Postgres: nothing answers there. It is not running, or the host or port is wrong. |
| `no connection to Postgres within` | Postgres: wrong host, a firewall in between, or no free place at a pooler.        |
| `was lost while it was being made` | Postgres, or a pooler in front of it, ended the connection. Its log says why.     |
| `not as Postgres does`             | Postgres: another program answers on that port, or Postgres is just starting.     |
| `ENOTFOUND`                        | Postgres: there is no computer with that name.                                    |
| `57P03`                            | Postgres: it is still starting.                                                   |
| `has no free place`, `53300`       | Postgres, or a pooler such as PgBouncer: all places are in use. See DATABASE-02.  |
| `08P01` without these words        | A pooler refuses the user, password, database or an option. Its log says which.   |
| `28P01`                            | Postgres: the user name or the password is wrong.                                 |
| `Postgres asks for a password`     | Postgres: the address has no password, or an empty one.                           |
| `28000`                            | Postgres: the user may not sign in from the app's address.                        |
| `3D000`                            | Postgres: there is no database with that name.                                    |
| `42501`                            | Postgres: the user lacks a right, mostly the one to connect to this database.     |
| `DATABASE_URL asks for TLS`        | Postgres: the address asks for an encrypted connection, and the server has none.  |

DISK-01 says what `SQLITE_FULL`, `ENOSPC`, `EPERM`, `EROFS`, `EIO` and the codes that begin with `SQLITE_IOERR` mean, and how to fix them. For any other code, search the web for it together with "SQLite" or "Postgres". If `reason` has no code and none of these words, do what APP-01 says.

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

If the message is from [the command for a new password](../install.md#when-you-are-the-only-admin-and-do-not-know-your-password), the app itself may run well. The command needs the same settings and the same user as the app, and never makes a database. As another user it could leave files that the app cannot use, so it stops. In Docker, take the command as it stands in the guide, without `--user`.

**How to fix it.** Correct `DATABASE_URL`, the owner of the folder, or the user and the password in Postgres. These need something else:

- In a container, `127.0.0.1` and `localhost` are the container itself. If Postgres is in the same compose file, use the name of its service as the host.
- The password can be missing because the address takes it from a variable that has no value. `docker compose config` shows that.
- A special character in the password, such as `/` or `%`, can lead to `ENOTFOUND` or `28P01`. START-15 says how to write it.
- `57P03`: wait a moment, and start the app again.
- `has no free place`: the app has already asked again for about 10 seconds. If the first answer alone took longer, as from PgBouncer in front of a full Postgres, it asked only once. DATABASE-02 says how to make room.
- `08P01`, and the log of the pooler says `unsupported startup parameter`: take that option out of `DATABASE_URL`, or out of the variable `PGOPTIONS` of the app.
- `28000`: the file `pg_hba.conf` of Postgres says who may sign in from where.
- `not as Postgres does`: look at the port in the address. If it is the one of Postgres, wait a moment, and start the app again.
- `42501`: START-18 says how to give the user what it needs.
- `DATABASE_URL asks for TLS`: take the options that begin with `ssl` out of the address, if Postgres is on the same computer. Otherwise turn on TLS in Postgres.
- `SQLITE_CORRUPT`: do not delete the file. [Go back to your latest backup](#before-you-go-back-to-a-backup).

### START-10: Unlisted cannot use the database as it is

**What it means.** The app has reached the database, but does not find there what it expects. Another program may use the same database, or the tables in which Unlisted records its upgrades have been changed. To protect your data, the app leaves the database as it was and stops.

**How to check.** `reason` says what is in the way. Think of what else uses this database. For Postgres, this shows the tables in it:

```sh
psql "postgres://unlisted@127.0.0.1:5432/unlisted" -c "\dt"
```

The tables of Unlisted have names such as `account`, `person` and `database_version`.

**How to fix it.** `reason` ends with advice for your case. Mostly it is one of these:

- If [the command for a new password](../install.md#when-you-are-the-only-admin-and-do-not-know-your-password) says that the database has another version, or no tables of Unlisted, start Unlisted first. Only the app makes the tables and brings them up to date.
- If another program uses the database, give Unlisted one of its own. For SQLite, name another file in `DATABASE_URL`. For Postgres, an administrator makes one, and you put its name at the end of `DATABASE_URL`:

  ```sql
  CREATE DATABASE unlisted OWNER unlisted;
  ```

- If only Unlisted uses it, [go back to your latest backup](#before-you-go-back-to-a-backup). A consent that somebody took back since that copy counts again too, and the choice of brokers is the one from then. So look at each person before letters go out.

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

**What it means.** `DATABASE_URL` says where the database is. It has to be `sqlite:` and the path of a file, or an address that begins with `postgres://`. If it does begin like that, `reason` says what is wrong after it:

- It has an `@` after the first `/`, `?` or `#` behind `postgres://`: mostly there is such a character in the password, written as it is. The app would then take a part of the password for the name of the server, and ask the network where that is. So it stops before it asks anybody.
- It has an `@`, a `:` or a `%` in the name of the server: mostly the `:` and the `@` between the parts are written as `%3A` and `%40` too. They have to stay as they are. Here too, the app stops before it asks anybody.
- The port is out of range: it is not a number from 1 to 65535.
- The rest cannot be used. The code in brackets says more:
  - `ERR_INVALID_URL`: the app cannot tell the parts of the address apart. Mostly the port is not a number up to 65535, or there is a special character in the password.
  - `ENOENT` or `EACCES`: the address names a file with a certificate, and the app does not find it or may not read it.
  - No code: the password has a `%` that is not written as `%25`, or an option after the `?` is wrong or lacks another one that belongs to it.

**How to check.** Compare your value with these. If it is in a file, look in the file that `DATABASE_URL_FILE` names:

- `sqlite:/data/unlisted.db` works.
- `postgres://unlisted:password@postgres:5432/unlisted` works: the user, the password, the host, the port and the name of the database.
- `/data/unlisted.db` does not work, because `sqlite:` is missing.
- `mysql://…` does not work. Unlisted uses SQLite or Postgres.
- An empty value does not work. The app does not take the default then, so that it never begins with a new, empty database by mistake.

**How to fix it.** Correct the address. In the user and the password, some characters have to be written in another way. This command does that. It asks for the password without showing it, and prints how to write it:

```sh
python3 -c 'import getpass, urllib.parse; print(urllib.parse.quote(getpass.getpass("Password: "), safe=""))'
```

You can also do it by hand, in this order. `%` comes first, because the others bring new ones:

| Character | Write |
| --------- | ----- |
| `%`       | `%25` |
| a space   | `%20` |
| `@`       | `%40` |
| `/`       | `%2F` |
| `?`       | `%3F` |
| `#`       | `%23` |
| `:`       | `%3A` |
| `$`       | `%24` |

The last one is for a compose file, where Docker takes a `$` for the beginning of a name. Leave the `:` and the `@` between the parts of the address as they are.

For Postgres with TLS, put `?sslmode=verify-full` after the name of the database. If you made its certificate yourself, add `&sslrootcert=` and the path of the file with the certificate that signed it. The certificate must be for the host name in the address. Otherwise the start ends with START-09 and the code `ERR_TLS_CERT_ALTNAME_INVALID`.

If the name of your database has an `@`, `%40` does not work there: the app would look for a database with `%40` in its name, and stop with START-09 and `3D000`. Leave the `@` as it is, and write the server and the login after the `?`, as in `postgres:///my@database?host=postgres&port=5432&user=unlisted&password=…`. There, the user and the password also need `%26` for `&` and `%2B` for `+`. The command above does that too.

If you have used the app before, do not take the setting out: without it, the app makes a new SQLite file in the folder `data`.

### START-16: Another version of Unlisted has upgraded the database

**What it means.** The database was last used by a newer version of Unlisted, or by a different one. This version does not know what is new in it, so it leaves the database as it was and stops. That happens when you go back to an older version.

**How to check.** `reason` gives the version of the database, and the highest one that this version of the app knows. Look at which version of Unlisted you ran before: in a compose file, it is at the end of the line `image:`.

**How to fix it.** Run the newer version again. If that is not possible, [go back to a backup](#before-you-go-back-to-a-backup) from before the upgrade. For SQLite, the app itself made a copy then. It is in the folder `backups` beside the database, and its name says which version it holds, as in `unlisted.db.v4.….before-migration`.

### START-17: Another start of Unlisted is not finished yet

**What it means.** For SQLite only. Two copies of the app were starting on the same file. The second waited five minutes for the first, and then gave up. Nothing is wrong with the database.

**How to check.** See whether Unlisted runs twice. With Docker, this shows everything that runs:

```sh
docker ps
```

**How to fix it.** Stop the copy that should not be there. If there is only one, a large upgrade can still be going on: wait until the log says `Unlisted server started`, and do not start another one. The app cannot be locked out for good. When the first start ends, however it ends, the next one can go on.

### START-18: The Postgres user of Unlisted lacks a right, or does not see the tables

**What it means.** The app has reached the database, but the user in `DATABASE_URL` may not do there what it has to, or Postgres looks for the tables in the wrong place. A database can have several places for tables, called schemas. The list in which Postgres looks is the search path. The tables of Unlisted belong in the schema `public`.

**How to check.** If START-09 with `42501` has sent you here, the user may not even connect: go on to the first point below. Otherwise `reason` names the missing rights after `It lacks:`, or says that a table is not found or would be made elsewhere. This shows the search path. The second command shows which schemas there are, and who owns them:

```sh
psql "postgres://unlisted@127.0.0.1:5432/unlisted" -c "show search_path"
psql "postgres://unlisted@127.0.0.1:5432/unlisted" -c "\dn"
```

`"$user", public` is what Postgres has by itself. It is right, unless there is also a schema with the name of the user. Then Postgres takes that one first.

**How to fix it.** An administrator of Postgres runs these. Here the user and the database are both called `unlisted`:

- If a right is missing, make the user the owner of the database. The second line is needed only if `CREATE on the schema public` is still missing after that. Run it in the database of Unlisted:

  ```sql
  ALTER DATABASE unlisted OWNER TO unlisted;
  GRANT CREATE ON SCHEMA public TO unlisted;
  ```

- If a table is not found or would be made elsewhere, put `public` first:

  ```sql
  ALTER ROLE unlisted IN DATABASE unlisted SET search_path TO public;
  ```

If `reason` names an `ownership` that is missing, or says that the user may not read the tables, another user has made them. Put that user in `DATABASE_URL`, if it was Unlisted that used it before. If another program has made them, give Unlisted a database of its own, as in START-10.

### START-19: The Postgres database needs a backup before it can be upgraded

**What it means.** Unlisted has to change the tables in this database, and something is in it already. The app cannot make a copy of a Postgres database itself, so it stops before it changes anything. This version cannot upgrade a Postgres database with data in it yet.

<!-- Rewrite this entry when the app has a way to do it (#60). -->

**How to check.** Have you used Unlisted with this database before? If not, another program has its tables there.

**How to fix it.** It depends on that:

- If you have, run the version of Unlisted that you used before. The database still fits it.
- If you have not, give Unlisted an empty database of its own, as in START-10.

### START-20: Data in the database belongs to something that is gone

**What it means.** For SQLite only. Some entries refer to others that are not there, such as the rights to a person who has been deleted. The app itself never leaves that behind, so another program may have changed the file, or an upgrade has gone wrong.

**How to check.** `reason` names the tables, and says what has happened:

- `The upgrade would leave broken references`: the upgrade would have caused it. The app has undone it, and your data is as it was.
- `The database already had broken references`: it was so before this upgrade, which the app has undone.
- `The database has broken references`: there was no upgrade to do.

**How to fix it.** In the first case, run the version of Unlisted that you used before, and [report the problem](https://github.com/MitchCroft/Unlisted/issues), without names or addresses. In the other two, [go back to a backup](#before-you-go-back-to-a-backup) from before the entries were lost. The copy that the app made for this upgrade has the same fault.

### START-21: A pooler shares the connections to Postgres in a way that Unlisted cannot work with

**What it means.** For Postgres only. A pooler, such as PgBouncer, is a program between apps and Postgres that shares a few connections between many. Unlisted needs one for itself as long as it is connected (`pool_mode = session`). Your pooler gives it to somebody else after each transaction (`pool_mode = transaction` or `statement`). Two starts of the app could then not keep out of each other's way, and one of them would wait for ever. The app has stopped before it changed anything in the database.

**How to check.** For PgBouncer, ask its own console, with a user from its setting `admin_users`. Look at `pool_mode`, at the end of the line with the database and the user of Unlisted:

```sh
psql "postgres://admin@127.0.0.1:6432/pgbouncer" -c "show pools"
```

If several poolers share one address, look at each of them. When there are four or more, or only some are in the wrong mode, Unlisted often does not notice. Then this code does not come, and a later start can wait for ever, with START-24 in the log.

**How to fix it.** Do one of these:

- **Set the mode for the database of Unlisted.** Other databases can keep theirs. If several poolers share one address, do this for every one of them. In `pgbouncer.ini`, under `[databases]`, add `pool_mode=session` to its line:

  ```ini
  [databases]
  unlisted = host=127.0.0.1 port=5432 dbname=unlisted pool_mode=session
  ```

  Then let PgBouncer read the file again, and start Unlisted:

  ```sh
  psql "postgres://admin@127.0.0.1:6432/pgbouncer" -c "reload"
  ```

  Unlisted has up to 10 connections open at the same time, so `default_pool_size` should be well above that. By itself, it is 20.

- **Connect without the pooler.** Write the host and the port of Postgres itself in `DATABASE_URL`. If you rent the database, your provider may have two addresses: take the one for direct connections, or for the mode session.

### START-22: JOB_ISOLATION is neither required nor weaker

**What it means.** `JOB_ISOLATION` says whether jobs may run with weaker protection on a system that cannot limit them. Only the exact words `required` and `weaker` count, so that nobody gets weaker protection by a typing error. An empty value stops the start too, because whoever left the setting there may think that it says something.

**How to check.** Look for `JOB_ISOLATION` in the output of `docker compose config`:

- `JOB_ISOLATION: ""` is empty.
- `JOB_ISOLATION: '"weaker"'` has quotes that have become part of the value.

**How to fix it.** Take the setting out. That is the same as `required`, and right for nearly everybody. Read [JOB-03](#job-03-jobs-run-with-weaker-protection) before you write `weaker`. There is no word that switches the limits off.

### START-23: With weaker protection, a job could read a file that holds a secret

**What it means.** `JOB_ISOLATION` is `weaker`. A job can then read every file that the app can read, and that includes the file with the key, the one with the address of the database and its password, the one with the code for the first admin, or the one with the secret for the sign-in service. `reason` names the setting. A variable is not a full protection either, only a better one: JOB-03 says what a job can still do.

The app looks only at these four settings. Any other file with a secret that the app can read is open to a job as well, and the app does not notice it. An example is a password file for Postgres, such as `.pgpass`.

This does not depend on the system. The app also stops where it could limit jobs, and there you can simply take `JOB_ISOLATION` out.

**How to check.** Look for `SECRET_KEY_FILE`, `DATABASE_URL_FILE`, `SETUP_TOKEN_FILE` and `OIDC_CLIENT_SECRET_FILE` in the output of `docker compose config`. With SQLite the second one does not count.

**How to fix it.** If `reason` names `SETUP_TOKEN`, take out `SETUP_TOKEN_FILE`. Once there is an admin, nothing needs it. Until then, the app makes a code by itself and shows it in its log.

If `reason` names `OIDC_CLIENT_SECRET`, give the app the secret as the variable `OIDC_CLIENT_SECRET`, and take out `OIDC_CLIENT_SECRET_FILE`.

For the other two: if the system can limit jobs, take `JOB_ISOLATION` out and leave the files as they are. JOB-01 says how to find out. Otherwise, the app has to get the key from the variable itself. Do these steps in this order, and take out only what they name. **Do not delete the file with the key, and do not make a new key.** Without the old one, nobody can open the saved passwords again.

1. Look at the part for Unlisted in the output of `docker compose config`. It shows secrets, so show it to nobody. If `SECRET_KEY` has a value there, the app uses that one and not the file, and the two can be different keys. Then leave it as it is, skip steps 2 and 3, and take out only the lines about the file in step 4. `""`, `null` or no line at all means that it has no value.
2. If it has no value, copy the key to the end of a file called `.env` beside the compose file. This does not show the key, and what is in `.env` already stays. If your file with the key has another name than `unlisted_key.txt`, write that:

   ```sh
   (umask 077; printf '\nUNLISTED_SECRET_KEY=%s\n' "$(cat unlisted_key.txt | tr -cd 'A-Za-z0-9+/=_-')" >> .env)
   ```

   The name begins with `UNLISTED_`, because `.env` can hold the `SECRET_KEY` of another program. Docker reads `.env`, and the container does not see it. Do not keep it in the folder with the data. Whoever can read `.env` can now read the key. `ls -l .env` shows who that is: only the owner, if the line begins with `-rw-------`.

3. Look whether the whole key is in the last line. This has to answer `1`, and does not show the key:

   ```sh
   tail -n 1 .env | grep -c '^UNLISTED_SECRET_KEY=.\{43,44\}$'
   ```

   If it answers `0`, or step 2 said something, go no further. If the last line begins with `UNLISTED_SECRET_KEY=`, take out that line and no other. Then:

   - `Permission denied` for the file with the key: do step 2 again, with `sudo cat` in the place of `cat`.
   - `Permission denied` for `.env`: begin again after `sudo -s`. `exit` ends that when you are done.
   - Nothing like that: do step 2 again. If the answer stays `0`, START-03 says how to check the file.

4. If you use the compose files of Unlisted, do not change them. Write the second step of [Weaker protection](../install.md#weaker-protection) into a file of your own, and go on with step 5. Otherwise, change the part for Unlisted in the compose file, and no other part. This is an example before the change:

   ```yaml
   services:
     unlisted:
       environment:
         SECRET_KEY_FILE: /run/secrets/unlisted_key
       secrets:
         - unlisted_key
   ```

   And after it:

   ```yaml
   services:
     unlisted:
       environment:
         SECRET_KEY: ${UNLISTED_SECRET_KEY}
   ```

   - If your lines under `environment:` begin with `-`, write `- SECRET_KEY=${UNLISTED_SECRET_KEY}`.
   - If there is a line for `SECRET_KEY` without a value already, write the new one in its place. Docker refuses two of them.
   - If the file comes in through a line under `volumes:`, take out that line.
   - If something else is under `secrets:` or `volumes:`, leave it there. If nothing is left, take that word out as well, or Docker refuses the file.

5. If the app gets the address of Postgres from `DATABASE_URL_FILE`, do steps 1 to 4 for `DATABASE_URL` too. The line for step 4 is `DATABASE_URL: ${UNLISTED_DATABASE_URL}` (with the files of Unlisted, the guide has it), and these are the commands for steps 2 and 3. They keep spaces, because one can belong to the password:

   ```sh
   (umask 077; printf "\nUNLISTED_DATABASE_URL='%s'\n" "$(cat unlisted_database.txt | tr -d '\r\n')" >> .env)
   tail -n 1 .env | grep -c "^UNLISTED_DATABASE_URL='[^'\\]\{9,\}'$"
   ```

   If the address has a `'` or a `\`, this answers `0`. Then write `%27` for the one and `%5C` for the other in that last line, and a space or a single `%` as START-15 says. Then look again.

6. Run `docker compose up -d`. If the app does not start, the log says why.
7. Keep a copy of the key that the app uses now, apart from the backups of the data. That is the file, or the value from step 1. If Unlisted runs without a container, move the file to where the user that the app runs as cannot read it.

From now on, whoever manages Docker on this computer can see the key, for example with `docker inspect`. Do not show the output of that to anybody.

### START-24: The start is still waiting for Postgres

**What it means.** Unlisted has a connection to Postgres, but its start is not finished after 30 seconds. It goes on waiting, as a rule without a limit, because an upgrade can take long. Until it is over, nobody can open the app. When Postgres answers, the start goes on by itself. `message` says what it was waiting for after the 30 seconds:

| In `message`            | What it usually means                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `an answer of Postgres` | Postgres is busy or stopped, or something between the two has lost the answer.                 |
| `its turn`              | Another copy of Unlisted is starting on the same database, and may be upgrading it.            |
| `the upgrade`           | The upgrade or the backup before it is at work, or another program uses a table that it needs. |

This entry comes only once per start. SQLite never leads to it: there, START-17 comes after five minutes.

**How to check.** If the log says `Unlisted server started` later on, it is over. Otherwise, see whether Unlisted runs twice. With Docker, `docker ps` shows everything that runs. Then ask Postgres, as an administrator and with the name of your database, what it is doing for Unlisted:

```sh
psql "postgres://postgres@127.0.0.1:5432/postgres" -c "select pid, client_addr, state, wait_event_type, now() - query_start as since, pg_blocking_pids(pid) as waits_for from pg_stat_activity where datname = 'unlisted'"
```

- No answer to this either: Postgres itself is stuck. Its own log can say why.
- A number in `waits_for`: that connection waits for the one with this number under `pid`.
- `active` and nothing in `waits_for`: Postgres is at work.
- Every connection is `idle`, or there is none: Postgres has nothing left to do for Unlisted. So a question or an answer was lost on the way, for example in a pooler or a proxy.

**How to fix it.** It is safe to stop Unlisted while it waits: Postgres undoes an upgrade that was not finished.

- Postgres is at work: wait. If another copy of Unlisted is upgrading the database, let it finish.
- Unlisted runs twice on one database: stop the copy that should not be there.
- It waits for a connection of another program: end that program, or what it is doing.
- It waits for a connection of Unlisted, but no other copy runs: that connection was left behind. End it, with its number in the place of `12345`. If a pooler is in between, START-21 says how it has to be set, so that this does not happen again.

  ```sh
  psql "postgres://postgres@127.0.0.1:5432/postgres" -c "select pg_terminate_backend(12345)"
  ```

- An answer was lost, or Postgres is stuck: restart what is in between, or Postgres, and then Unlisted.

### START-25: BASE_URL has no https, and signing in without it is not allowed

**What it means.** `BASE_URL` begins with `http://`. Passwords and sessions would then go through the network in a form that everybody in it can read. So the app does not start. The only exception is an address of the same computer, such as `http://localhost:3000`, because nothing leaves the computer then.

**How to check.** Look at `BASE_URL` in the output of `docker compose config`. `http://localhost` and `http://127.0.0.1` work, with any port. A name that only you use for this computer, such as `http://myserver`, does not count.

**How to fix it.** Choose one of these:

- **Best:** put a reverse proxy in front of the app that has a certificate, such as Caddy, Traefik or nginx, and give `BASE_URL` its `https://` address. Do that in any case if the app can be reached from the internet.
- To try the app on the computer that it runs on, use `http://localhost:3000`.
- Only for a home network in which you trust everybody and every device: set `ALLOW_HTTP_SIGN_IN` to `true`. With the compose files of Unlisted, that is `UNLISTED_ALLOW_HTTP_SIGN_IN=true` in `.env`. START-26 says what is missing then.

### START-26: People sign in without encryption

**What it means.** `BASE_URL` begins with `http://`, and you have set `ALLOW_HTTP_SIGN_IN` to `true`. Everything works. But whoever can listen in your network can read the passwords, and everything else that people see and type. They can also take over a session without the password. That can be a guest in your Wi-Fi, or a device that somebody else has taken over. This warning comes with each start, whatever `LOG_LEVEL` says, so that nobody forgets it.

There is one more risk. Browsers give the cookies of the app also to other programs on the same computer, with another port.

**How to check.** There is nothing to check. The app does what the setting says.

**How to fix it.** Put a reverse proxy with a certificate in front of the app, give `BASE_URL` its `https://` address, and take `ALLOW_HTTP_SIGN_IN` out. With an `https://` address the setting changes nothing, so it does no harm if you forget it.

Then every password that somebody has typed over `http` needs a new one, and not only one that is used elsewhere as well. That counts for the passwords for Unlisted, and for those of mailboxes and other services that were typed into it. The browsers ask everybody to sign in again, but **the sessions from before go on:** whoever has copied one can still use it. Signing out at the new address does not end it. It ends when that account gets a new password or is disabled, or when its time is over, which is after 30 days at most unless `SESSION_MAX_HOURS` says something else.

If you accept the risk, there is nothing to do. Never open the port to the internet like this.

### START-27: ALLOW_HTTP_SIGN_IN is neither true nor false

**What it means.** `ALLOW_HTTP_SIGN_IN` says whether people may sign in without encryption. Only the words `true` and `false` count, so that nobody switches it on by a slip. Empty is the same as `false`.

**How to check.** Look at `ALLOW_HTTP_SIGN_IN` in the output of `docker compose config`. `'"true"'` has quotes that have become part of the value.

**How to fix it.** Take the setting out if `BASE_URL` begins with `https://` or is on `localhost`: it changes nothing there. Read START-26 before you write `true`.

### START-28: SETUP_TOKEN is too short or too long

**What it means.** Whoever has the code in `SETUP_TOKEN` can make themselves the admin, as long as there is none. A short one can be guessed, so it needs at least 16 characters. It can have at most 200, because the page to make the first admin takes no more. `reason` says which of the two it is. Spaces and line breaks around it do not count.

**How to check.** If you use `SETUP_TOKEN_FILE`, look whether the file has more in it than a line break.

**How to fix it.** Take the setting out. The app then makes a code by itself and shows it in its log, in a line with `setupCode`. If you want to choose it, let the computer make one:

```sh
openssl rand -base64 24
```

Once there is an admin, take the setting out again. Nothing needs it any more.

### START-29: The time after which people are signed out is not a number of hours

**What it means.** `SESSION_IDLE_HOURS` says after how many hours without use somebody is signed out. `SESSION_MAX_HOURS` says after how many hours in any case. `reason` names the one that is wrong. Both take a whole number from 1 to 8760, which is a year.

**How to check.** Look at both in the output of `docker compose config`. `7 days` and `1.5` do not work.

**How to fix it.** Write the number of hours, such as `24` for a day, or take the setting out. Then it is 168, which is a week, and 720, which is 30 days.

### START-30: The data would be lost together with the container

**What it means.** This is only about the container. Everything that Unlisted knows has to be on a volume of Docker or in a folder of your computer. What is anywhere else in the container is gone after the next update. The app would then look newly installed, and could write to every company a second time. So it does not start. `reason` says which of these it is:

- `The folder in DATA_ROOT is part of the container`: nothing is mounted there. The usual place is `/data`.
- `The SQLite file in DATABASE_URL is part of the container`: the folders of the people are safe, but the database is not.
- `is only in the memory of the computer`: a `tmpfs` is mounted there. It is empty after each stop.
- `is on a volume without a name`: Docker made a volume and named it by itself, with 64 letters and digits. The next container would get another one, and the old one is easily deleted when somebody tidies up.
- `The system does not say which folders are mounted`: some hosts run containers on a kernel of their own that leaves this out.

**How to check.** Look at the part for Unlisted in the output of `docker compose config`. Under `volumes:` there has to be one with `target: /data`, and with a `source:`. If `DATA_ROOT` is under `environment:`, it has to be the same folder, or one inside of it. The same goes for the file in `DATABASE_URL`, if it begins with `sqlite:`.

**How to fix it.** It depends on what is missing:

- The volume: add it to the compose file, as in the `docker-compose.yml` of Unlisted. With `docker run`, add `--volume unlisted_data:/data`.
- The name of the volume: it is the part before the `:`. `--volume /data` has none, and neither has `- /data` in a compose file.
- `DATA_ROOT` or `DATABASE_URL` names another place: take both out. The app then uses `/data`.
- **If Unlisted has run before,** your data is still in the old place. Use the same volume or folder as then, and not a new one. `docker volume ls` shows the volumes. Another name of the project gives another volume: it is the word before `_data`.
- The system does not say it: run Unlisted on an ordinary Linux with Docker.

The app cannot see everything: an `emptyDir` of Kubernetes looks like a real disk, and is gone with its pod. So is a volume without a name, if the program that runs the container is neither Docker nor Podman.

### START-31: In the container, a job could read the key

**What it means.** This is only about the container, and only about weaker protection. `JOB_ISOLATION` is `weaker`, and this system cannot limit which files a job reads. The container was also started in a way that lets a job read `SECRET_KEY` from the running app, without any trick. That key opens the saved passwords of all mailboxes. So the app does not start. Its data is as it was, apart from an upgrade of the database.

Without a container the app starts all the same, and warns: JOB-03.

**How to check.** This shows what the container was started with. `[ALL]` is right, `[]` is not. `unlisted` is the name of the service:

```sh
docker inspect --format '{{.HostConfig.CapDrop}}' "$(docker compose ps --all --quiet unlisted)"
```

**How to fix it.** One of these is enough:

- Use [the compose files of Unlisted](../install.md), which have all of the protection.
- With `docker run`, add `--cap-drop ALL`. In a compose file of your own, that is `cap_drop: [ALL]` for the service. `no-new-privileges` is good to have as well, but does not help here by itself.
- If you do not need weaker protection, take `JOB_ISOLATION` out. Then the app starts, and no job runs on this system.

If it already is `[ALL]`, look whether something starts the container as root, such as `user: root` or `--user 0`. Take that out: the image has a user of its own. If it is not that either, the app could not find out who can read the key, and counts that as a yes. Then use an ordinary Linux with Docker.

### START-32: LETTERS_A_DAY is not a number of letters

**What it means.** `LETTERS_A_DAY` says how many letters go for one person in a day. It takes a whole number from 1 to 500. A mailbox that suddenly sends a lot can be blocked by its provider, so the usual number is 50.

**How to check.** Look at it in the output of `docker compose config`. `0`, `unlimited` and `2.5` do not work.

**How to fix it.** Write a number such as `30`, or take the setting out. Then it is 50. To send nothing at all, you need no setting: nothing goes that nobody has approved.

### START-33: A setting of the sign-in service is missing or cannot be used

[The guide for a sign-in service](sign-in-service.md) has all its settings, with an example for each.

**What it means.** Something is wrong with one of the settings that begin with `OIDC_`, or `PASSWORD_SIGN_IN` is there without a value or misspelled. `reason` names it and says what it takes. The app does not start with a wrong one, because it could let in people who are not meant to come in. So it also refuses a name that it does not know: `OIDC_USERS_GROUP` in place of `OIDC_USER_GROUP` would let everybody in. For the same reason it refuses a setting that is there but empty.

**How to check.** `docker compose config` shows which settings reach the app. It shows the secret too, so do not give that text to anybody. Common reasons:

- `OIDC_ISSUER`, `OIDC_CLIENT_ID` or `OIDC_CLIENT_SECRET` is not there. A service needs all three. Any other `OIDC_` setting without them is refused as well.
- `OIDC_ISSUER` is the address of a page, or of the description that ends with `/.well-known/openid-configuration`. It has to be the address by which the service calls itself. Services often call it the issuer.
- `OIDC_ISSUER` begins with `http://`.
- There are quotes around a value, or `yes` in place of `true`.
- A setting has no value. A compose file passes `OIDC_USER_GROUP: ${MY_GROUP}` on as empty when nobody has set `MY_GROUP`.
- `OIDC_ASK_AGAIN_MINUTES` is no whole number from 1 to 30.
- The app runs in Kubernetes, and a service there is called `oidc`. Kubernetes then adds names of its own, such as `OIDC_SERVICE_HOST`. Set `enableServiceLinks: false` for the pod of Unlisted, or give that service another name.

**How to fix it.** Correct the setting that `reason` names, and start the app again. Give one without a value a value, or take the whole line out. To sign in without a service, take all settings out that begin with `OIDC_`. Use `OIDC_ALLOW_HTTP` only in a network where you trust everybody and every device, and read START-35 first.

### START-34: With these settings, nobody could sign in or become an admin

**What it means.** `PASSWORD_SIGN_IN` is `false`, so everybody has to come through the sign-in service. That needs more settings, and one of them is missing or says the opposite. `reason` says which. Or `PASSWORD_SIGN_IN` is neither `true` nor `false`.

**How to check.** With `PASSWORD_SIGN_IN=false`, all of these have to be right:

- There is a sign-in service: `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`.
- `OIDC_ADMIN_GROUP` names a group of the service. Whoever is in it is an admin. Without it, nobody could become one.
- `OIDC_AUTO_ACCOUNTS` is not `false`. There are no invitations without passwords, so nobody new could get in.

**How to fix it.** Correct what is missing, or take `PASSWORD_SIGN_IN` out. Then people sign in with a password as well. To choose who gets in through the service, set `OIDC_USER_GROUP`.

### START-35: The sign-in service is asked without encryption

**What it means.** `OIDC_ISSUER` begins with `http://`, and you have set `OIDC_ALLOW_HTTP` to `true`. Everything works. But whoever can read what goes through the network between Unlisted and the service learns the secret of Unlisted there. And whoever can change it can sign in to Unlisted as anybody, also as an admin. This warning comes with each start, whatever `LOG_LEVEL` says.

**How to check.** There is nothing to check. The app does what the setting says. Between two containers on one computer, nobody else can listen. But browsers use the same address, and they come over your network.

**How to fix it.** Give the service an `https://` address, write that one into `OIDC_ISSUER`, and take `OIDC_ALLOW_HTTP` out. Then make a new client secret in the service.

Do that before people begin to use the service. Its address is stored with everybody who has signed in through it. **With another address, all of them are somebody new to Unlisted,** and only whoever has a password can connect their account again (START-37).

### START-36: Passwords are switched off, and some accounts have no other way to sign in

**What it means.** `PASSWORD_SIGN_IN` is `false`, and the sign-in service knows nobody for some accounts. `accounts` says how many. Nobody can sign in to them, and everybody who was signed in with a password is signed out. The sign-in service alone does not help these people either: whoever has the address of an account that is there already is asked for its password (SIGNIN-03). **That counts for admins too.** Nothing is lost: the accounts and all that belongs to them stay as they are. This warning comes with each start, whatever `LOG_LEVEL` says.

**How to check.** If you have used Unlisted with passwords before, these are most likely the people who did. They can also have come through a service that had another address in `OIDC_ISSUER`.

**How to fix it.** It depends on the address that somebody has in the service:

- **The same as in Unlisted:** whoever knows their password does not need you. They sign in with the service, and are asked for the password once. Then the account is connected.
- **Another one:** they must not press the button of the service now, because it gives them a second, empty account at once. Take `PASSWORD_SIGN_IN` out of the settings and start Unlisted again. Then they sign in with their password first, and connect the account under "Your account". Whoever has pressed the button already cannot connect the first account for now (SIGNIN-16). They sign in to it with the password as before, so leave passwords on for them.

If you want more time for it, also take `PASSWORD_SIGN_IN` out and start again: everybody signs in with their password as before. Accounts that are disabled do not count.

### START-37: Some accounts belong to another sign-in service than the one that is set

**What it means.** People signed in to some accounts through a service with another address than the one that is in `OIDC_ISSUER` now. `accounts` says how many. Unlisted knows people of a service by its address, so the service that is set now knows nobody for these accounts. Nothing is lost: the accounts and everything in them stay as they are. But nobody gets in there by the same email address, because somebody else could have it at the other service. This warning comes with each start, whatever `LOG_LEVEL` says. An admin also sees it on the page **Signing in**.

**How to check.** Compare `OIDC_ISSUER` with what it was before, letter by letter. Also a slash at the end, or `http` in place of `https`, makes it another address.

**How to fix it.** It depends on why the address is another one:

- **It is the same service as before:** put the old address back into `OIDC_ISSUER`, and start Unlisted again. Everybody is known again.
- **It is another service on purpose:** whoever has a password for their account signs in with the new service, is asked for the password once, and then the account is connected. That needs the same address there. With another one, they sign in with the password and connect under "Your account" first, and do not press the button before that (SIGNIN-16). An account that was made by the old service has no password, and there is no way yet to connect it. Keep the old service for these people for now.

### START-38: AUDIT_KEPT_FOR_DAYS is not a number of days that Unlisted can use

**What it means.** The audit trail says who did what in Unlisted, and when. Its entries stay for good, unless you set `AUDIT_KEPT_FOR_DAYS`. It says after how many days old entries are removed, and takes a whole number from 7 to 36500. Unlisted does not start with anything else, because what was removed does not come back. Nothing has been removed.

**How to check.** Look at it in the output of `docker compose config`. `0`, `never`, `12 months` and `36,500` do not work.

**How to fix it.** Write a number such as `730`, which is two years. In the `.env` of the compose files it is `UNLISTED_AUDIT_KEPT_FOR_DAYS`. To keep everything, take the setting out, or leave it empty.

With a limit, Unlisted looks for old entries at each start and once a day, and the log says how many it removed. An entry goes about a week after its time, and later if Unlisted is hardly used. The texts of replies have a time of their own, and this setting does not change it.

## Practice mode

In practice mode Unlisted works on a copy of everything, and no letter goes to a real company. This version cannot do that yet, and has no way to switch it on. It only looks in the database whether another version did.

### PRACTICE-01: Practice mode is on, and this version of Unlisted cannot practise

**What it means.** The database says that practice mode is on. This version would do for real what somebody only means as practice, so it does not start. This start sent nothing. `reason` gives the day since when it is on, in UTC.

**How to check.** Ask whoever else looks after this Unlisted whether they switched it on. Look at which version ran before: in a compose file, it is at the end of the line `image:`. It can also come from a backup that was made while practice mode was on.

**How to fix it.** Start the version that ran before, and switch practice mode off there. What was done for practice is then gone, and everything else is as it was. If that version is not there any more, [go back to a backup](#before-you-go-back-to-a-backup) from before the day in `reason`.

### PRACTICE-02: Unlisted cannot tell whether practice mode is on

**What it means.** Each start asks the database whether practice mode is on. The answer was damaged, or the database gave none. Unlisted does not guess, because a letter could go that somebody only meant as practice. So it does not start, and this start sent nothing.

**How to check.** Look at the log entry:

- It has `error` or `code`: the database did not answer as it should. Look for that code in the table of [START-09](#start-09-the-database-cannot-be-opened). For Postgres, its own log says more. `SQLITE_ERROR` and `42P01` are not in the table: here they mostly mean that the place for this answer is gone, which is damage too.
- `reason` names a place such as `practice_mode.round`: the database answered, but what is there did not come from Unlisted. The disk may be damaged, or another program has changed the database.

**How to fix it.** If the database did not answer, put that right, and start Unlisted again. Nothing else is needed.

If the entry is damaged, [go back to a backup](#before-you-go-back-to-a-backup) from before. Look at the disk first, because other things in the database can be damaged too. Do not take the entry out by hand. If practice mode was on, Unlisted would send real letters again, while others still believe that they practise.

### PRACTICE-03: DATABASE_URL names the copy that practice mode works on

**What it means.** `DATABASE_URL` has to name the real database. It names the copy that Unlisted made for practice mode. What is in there is not real, and it is thrown away when practice mode ends. So Unlisted does not start, and has changed nothing that is real.

**How to check.** Look at `DATABASE_URL` in the output of `docker compose config`, and compare it with what it was before. With `DATABASE_URL_FILE`, look into that file. The output can have a password in it, so send it to nobody.

**How to fix it.** Put the address of the real database there, and run `docker compose up -d`. If you took the copy from a backup, take the real database from it instead.

## The record of a person's requests

### RECORD-01: Mail in the mailbox made the record of the requests unusable

**What it means.** Unlisted looked for replies in the mailbox of a person. What it found there made the record of that person's requests unusable, most often because it became too large. So Unlisted went back to the record from before that look. Nothing is lost, and no letter went. But no reply was noticed either, and the next look will most likely end the same way. `personId` says whose record it is, and `reason` says what was wrong with it.

One cause is a mail with an extremely long id, which only a broken or hostile program makes. An id is a line that mail programs do not show. Another one is a mailbox with hundreds of thousands of mails.

**How to check.** Look at the size of the records, in the folder that `DATA_ROOT` names. The fifth thing in each line is the size in bytes:

```sh
sudo sh -c 'ls -ln /path/to/the/data/people/*/state.json'
```

Unlisted reads up to 33554432 bytes (32 MiB). The record of somebody who has written to every company on the list has about 2000000. If this one is much larger, mail has filled it already, and a few more mails are enough. If it is small, look for one odd mail.

**How to fix it.** The person does this in their own mailbox, with their usual mail program:

1. Make a new folder that Unlisted does not look into, and move all mails there that came since the last look that worked.
2. Look for replies again in Unlisted. If that works now, one of those mails is the cause.
3. Move them back in small groups, and look for replies after each. When it fails again, the cause is in the last group. Move back the others of that group.
4. Delete the mail that is left, or keep it in the other folder. If it is a real answer of a company, read it there, and deal with it by hand.

If it fails also without any new mail, the record itself is nearly full. Unlisted has no way to make it smaller yet. Please open an issue, and write the size and the `reason` in it, but never the record itself: it has the person's name and address.

If `reason` says that the record is gone, another program has probably deleted or moved it. Look whether a virus scanner or a backup program works in that folder.

### RECORD-02: The work for a person is on hold, because their folder is not as Unlisted left it

**What it means.** Unlisted keeps a folder for each person, and remembers how its last work left it. What is there now is something else, or cannot be read, or the last work was cut off, so that nobody knows what it still sent. So no letter goes for this person and no reply is read, and everybody else's work goes on. If Unlisted went on by itself, companies could get a letter a second time. Nothing in the folder was changed.

The most usual reasons are a backup that was put back, a power cut in the middle of the work, and a disk that is not connected. `personId` in the entry says who it is. `message` says what is different, and also when the admins of the app could not be told.

If a send of this person was cut off and the folder cannot be read, the page **Check and send** says so, and takes no answer about those letters until it can. Some of them may have gone, and only the folder says which.

**How to check.** Sign in as an admin and open **On hold** in the menu. The page has everybody whose work has stopped, with the reason, the folder, and the day of the newest entry in what is there now. Then look whether you have a newer copy of that folder, for example in another backup. If nothing is there at all, look first whether the disk is connected.

**How to fix it.** It depends on the reason that the page gives:

- **The last work was cut off.** What is there is normally the newest, and no copy lets the work go on by itself. Do not put back a copy from before that work: it does not know what the work sent, so more companies may get a second letter. Only if somebody has put a copy back since then, and you still have the folder from before that, put that folder back with the steps below. Then press **Use what is there**.
- **The last work is not over yet.** Wait a few minutes, and look again.
- **Any other reason.** If you have a newer copy than the one that is there, put it back with the steps below.

To put a copy back:

1. Stop Unlisted. A folder that is replaced while it works can be mixed up with what it is just saving.
2. Keep what is there now. Take the folder from the page:

   ```sh
   sudo mv /path/to/the/data/people/THE-ID /path/to/somewhere/else/
   ```

3. Copy the whole folder of this person from your backup to the same place, with the same name:

   ```sh
   sudo cp -a /path/to/the/backup/people/THE-ID /path/to/the/data/people/
   ```

4. Give it to the user that the app runs as, and close it to others. Replace `1000` with the number of that user. START-02 says how to find it:

   ```sh
   sudo chown -R 1000 /path/to/the/data/people/THE-ID
   sudo chmod -R u+rwX,go= /path/to/the/data/people/THE-ID
   ```

5. Start Unlisted, open **On hold**, and press **Look at the folder again**. What comes then depends on the reason that the page gave before:

   - **An older copy is in the folder**, **The folder is not as Unlisted left it**, **The folder is empty** or **The folder cannot be read**: if it was the newest copy, the person is normally not in the list any more, and the work goes on by itself. If they still are, it was not the newest one, or the last work was cut off as well. If you have no newer copy, **Use what is there** is the last step.
   - **The last work was cut off** or **The folder may not be the newest one**: the person is still in the list, also with the newest copy, because Unlisted has nothing to compare it with. **Use what is there** is the last step.

In a container, the page shows the folder as it is inside the container. On the computer it is in the place that stands before the colon under `volumes:` in the compose file.

If there is no newer copy, or the person is still in the list with the newest one, open the person on that page and press **Use what is there**. The page says before what follows: letters that wait have to be checked again, and companies that got a letter after the copy was made may get a second one. If nothing is there, the person begins from nothing, and every company is written to again. This cannot be undone. It does not work while the last job is not over, which takes a few minutes at most, and not when the folder cannot be read: then a copy has to be put back.

### RECORD-03: The record of the requests of somebody is very large, or grew a lot at once

**What it means.** Unlisted keeps one file with the requests of each person, and reads it up to 33554432 bytes (32 MiB). It only ever grows. This message comes from the half of that on, long before anything stops. Above the limit, Unlisted cannot read the file any more, and then it does nothing more for that person: no list, no letters and no replies.

The message says one of two things:

- **The record is getting very large.** Somebody who wrote to every company on the list needs about eight years to fill it. If it went faster, mail has filled it: an id of each mail that Unlisted reads is kept there.
- **One look for replies added a lot,** which is more than 1 MiB. An ordinary mail adds about 80 bytes. So there were more than 13,000 new ones, for example at the first look into a large mailbox, or a few with an extremely long id, which only a broken or hostile program makes.

The log has the message once for each person, and again after a week, after another MiB, and after each start. The person sees on their own page that the history is getting very large. An admin sees it in the check of the settings too.

**How to check.** `personId` in the entry says whose record it is, and is the name of the folder. `bytes` is its size. `addedBytes` is what one look added. To see the sizes of all of them, the fifth thing in each line:

```sh
sudo sh -c 'ls -ln /path/to/the/data/people/*/state.json'
```

**How to fix it.** Nothing has to be done at once, and letters and replies go on as before.

1. If one look added a lot, ask the person to look into their mailbox for many or odd mails from about that time, and to delete them, or to move them to a folder that Unlisted does not look into. What is in the record already stays there, but the next ones can be stopped: block whoever sends them.
2. Look again after some days whether it still grows.
3. Unlisted has no way to make a record smaller yet. Please open an issue, and write the size in it and how fast it grows, but never the record itself: it has the person's name and address. Never change or delete the file yourself. Unlisted would stop the work for this person ([RECORD-02](#record-02-the-work-for-a-person-is-on-hold-because-their-folder-is-not-as-unlisted-left-it)), or companies could get a letter a second time.

## Saved passwords

### KEY-01: A saved password or token does not open with this SECRET_KEY

**What it means.** Unlisted keeps the passwords of mailboxes and the tokens of notification channels encrypted with your `SECRET_KEY`. One of them does not open. Either the key is another one than when it was saved, or what was saved is damaged. The app cannot tell which. It deletes nothing, but it cannot use that mailbox or channel, and asks the person to connect it again.

The same is done with what Unlisted asks a sign-in service with about somebody who is signed in. If that does not open, the person is signed out and signs in again, and nothing else is lost. That entry has no `belongsTo`.

In the others, `belongsTo` says whether it is a mailbox or a notification channel, and `id` which one. Each has one entry, when the app needs it for the first time. A new entry comes only if it has opened in between, or after a new start of the app.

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

## The reverse proxy

A reverse proxy, such as nginx, Traefik or Caddy, stands in front of Unlisted and passes the requests on. Unlisted has to know which address each visitor has, for example to slow down somebody who guesses passwords. Behind a proxy it only sees the address of the proxy, so the proxy has to add that of the visitor, in the header `X-Forwarded-For`. The app goes on with each of these problems. Each entry comes once per start, for the first request with that problem, and never holds an address.

### PROXY-01: A reverse proxy is not named in TRUSTED_PROXIES

**What it means.** A request had the headers of a reverse proxy, but came from an address that `TRUSTED_PROXIES` does not name. Anybody can write such headers, so Unlisted ignored them. If it was your proxy, all of its visitors count as one until you name it.

**How to check.** If you use no reverse proxy, somebody else sent such a header, and there is nothing to do. If you use one, compare its address with the setting. With Docker, this shows the addresses of a container called `proxy`:

```sh
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' proxy
```

If the right address is in the setting, the request did not come through your proxy. Then somebody can reach the app past it.

**How to fix it.** Name the address of the proxy in `TRUSTED_PROXIES`, and start the app again. START-08 says how to write it, and how to give the proxy an address that stays the same. With several proxies in a row, name each of them. Do not name a network that people are in, because everybody in it could then pretend to have another address.

If somebody can reach the app past the proxy, take the lines under `ports:` for Unlisted out of the compose file. The proxy does not need them when both are in the same network.

### PROXY-02: A reverse proxy does not say who the visitor is

**What it means.** A request came from an address in `TRUSTED_PROXIES`, but without `X-Forwarded-For`. If a visitor sent it, your proxy does not pass addresses on. All of its visitors then count as one, and they may be able to make up an address. If the proxy itself or a program on its computer sent it, such as a check whether the app is there, nothing is wrong.

**How to check.** Look in the settings of the proxy for `X-Forwarded-For`. Traefik and Caddy add it by themselves. nginx and HAProxy do it only when they are told to. If yours adds it, look for a check that asks for another address than `/healthz`: Unlisted expects checks there, and does not log them.

**How to fix it.** Let the proxy add the address of the visitor to every request, and let it read its settings again:

- nginx, beside `proxy_pass`: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`
- HAProxy: `option forwardfor`, without `if-none`. With `if-none`, visitors can make up an address.

If it was a check, let it ask for `/healthz`, or leave it as it is.

### PROXY-03: A reverse proxy gives something that is not an IP address

**What it means.** A proxy in `TRUSTED_PROXIES` sent `X-Forwarded-For`, but where Unlisted looks for the visitor there was no plain IP address. It can be an address with a port, such as `192.0.2.10:51234`, a word such as `unknown`, or nothing. Unlisted then takes the address of the proxy, so visitors may count as one.

**How to check.** Look in the settings of the proxy for what it writes into `X-Forwarded-For`. With several proxies in a row, look at each of them, because each adds an entry at the end.

**How to fix it.** Let each proxy add the plain address, without a port, a name or quotes. PROXY-02 has the lines for nginx and HAProxy. If a service that you cannot change stands in front of your own proxy and adds a port, look in its guide for a setting that leaves the port out.

## Signing in through your own service

These are about people who sign in through a service such as Authentik. Nobody gets in who should not, and nothing is lost. Each entry comes at most once an hour for the same reason, and does not say who it was. The audit trail has the number of refused sign-ins.

### SIGNIN-01: The sign-in service does not say which groups somebody is in

**What it means.** A group is set for admins or for users, but the answer of the service has no list of groups. One text such as `admins,users` is no list. So Unlisted cannot tell whether the person may come in, and refused them. They read "You do not have access". Nobody has lost anything by it: admins stay admins, and open sessions go on for an hour at most after the last answer that had the groups.

**How to check.** If it happens to everybody, the service does not send the groups, or sends them under another name than the one in `OIDC_GROUPS_CLAIM`, which is `groups` unless you have set it. If it happens to one person, look how many groups they are in: some services leave the list out when it is too long.

**How to fix it.** Let the service add the groups to its answer, as a list of names. Often that is a scope or a mapping that has to be switched on for Unlisted, and the scope has to be among those in `OIDC_SCOPES`, which are `openid profile email` unless you have set it. For one person in very many groups, let the service send only the groups that matter to Unlisted.

### SIGNIN-02: Somebody is in none of the groups that may use Unlisted

**What it means.** The service named the groups of the person, and neither the one for admins nor the one for users was among them. They read "You do not have access", or were signed out while they used Unlisted. If they had an account, their open sessions have ended, and its data is still there. This is right for somebody who is not meant to use Unlisted.

**How to check.** Look in the service whether the person should be in one of the two groups. If they are in it, compare its name with the one in `OIDC_USER_GROUP` or `OIDC_ADMIN_GROUP`, letter by letter: capitals and spaces count. Some services send an id and not the name.

**How to fix it.** Add the person to the group in the service, or correct its name in the setting and start Unlisted again. Then they sign in again.

### SIGNIN-03: An email address from the sign-in service belongs to an account that is there already

**What it means.** There are two cases, and `why` says which one it is.

- `address-has-account`: somebody came through the service for the first time, and an account has their address. Unlisted does not know whether both are the same person, so it asked for the password of that account, and connected nothing by itself.
- `new-address-has-account`: the address of somebody has changed in the service, and another account has the new one. They came in, and their account keeps the old address.

**How to check.** Look who in the service has the same address as an account in Unlisted. Two people in the service can also share one.

**How to fix it.** If the account is theirs, they enter its password on that page. Then it is connected, and the service leads to it from then on. If they do not know the password, an admin gives them [a link for a new one](../install.md#when-somebody-does-not-know-their-password). If the account never had one, Unlisted cannot give it one from here yet. If two people share an address, give each of them one of their own in the service.

While `PASSWORD_SIGN_IN` is `false`, no password works, also not that of an admin. The way back in:

1. Take `PASSWORD_SIGN_IN` out of the settings, and start Unlisted again.
2. Sign in with the password. If you do not know it, [a command on the computer that runs Unlisted](../install.md#when-you-are-the-only-admin-and-do-not-know-your-password) makes a link for a new one.
3. If no admin has a password, the log of that start shows a code. Open Unlisted, choose **I have the code from the log** if it does not ask for the code at once, and make an admin with it.

### SIGNIN-04: The only admin is not in the group for admins any more

**What it means.** The service says that the person is no admin, but nobody else is one who can sign in. Without an admin nobody could manage Unlisted, so they keep the right for now.

**How to check.** Look in the service who is in the group for admins, and whether its name is the same as in `OIDC_ADMIN_GROUP`, letter by letter.

**How to fix it.** Add somebody else to the group, and let them sign in once. They become an admin then. The first person loses the right the next time they sign in. If the first person should stay the admin, add them to the group again.

### SIGNIN-05: The sign-in service gives an address or an id that Unlisted cannot use

**What it means.** There are three cases, and `why` says which one it is.

- `address-unusable`: what the service gives as the email address of somebody is none. They were refused.
- `subject-unusable`: what the service gives as the id of somebody is empty, longer than 255 characters, or has characters that cannot be stored. They were refused.
- `new-address-not-confirmed`: the address of somebody has changed in the service, and the service does not say that it is verified. They came in, and their account keeps the old address.

**How to check.** Look at the person in the service. If it happens to everybody, look which field Unlisted is told to take the address from. That is the one in `OIDC_EMAIL_CLAIM`, or `email`.

**How to fix it.** Enter a plain address in the service, such as `name@example.org`, without a name or a second address. For the id, choose another field of the service as the subject, such as its own id for each person. Do that only before people have signed in: with another id, everybody is somebody new to Unlisted. For an address that is not confirmed, confirm it in the service, and let the service send `email_verified`.

### SIGNIN-06: Somebody from the sign-in service gets no account by themselves

**What it means.** The person may use Unlisted, but has no account, and the settings do not allow one to be made for them. `why` says what is in the way.

- `no-account`: accounts are not made automatically, because `OIDC_AUTO_ACCOUNTS` is not `true`. Only while there is no admin, somebody in the group in `OIDC_ADMIN_GROUP` gets one all the same. So a second person of that group is refused like everybody else.
- `domain-not-allowed`: the domain of their address is not on the list in `OIDC_ALLOWED_DOMAINS`.
- `address-not-confirmed`: there is such a list, and the service does not say that their address is verified.

**How to check.** Ask whether the person should use Unlisted. Look at the list of domains: `example.org` does not stand for `mail.example.org`.

**How to fix it.** Set `OIDC_AUTO_ACCOUNTS` to `true`, add the domain to the list, or confirm the address in the service and let the service send `email_verified`. Then the person signs in again. With `OIDC_AUTO_ACCOUNTS`, everybody whom the service signs in gets an account, unless you also set `OIDC_USER_GROUP` or `OIDC_ALLOWED_DOMAINS`.

### SIGNIN-07: The sign-in service cannot be reached, or does not answer

**What it means.** Unlisted could not ask the service at the address in `OIDC_ISSUER`, so nobody can sign in through it at the moment. Whoever is signed in already stays so for an hour at most after the last answer, and can go on as soon as the service answers again. `problem` is `no-answer` when the service took longer than 10 seconds, and `not-reached` otherwise.

If the message begins with "Somebody could not be sent to the sign-in service to sign out", it is about signing out. Unlisted waits only 3 seconds for the service then. The person is signed out of Unlisted, and may still be signed in at the service. That can happen once when the service is slow, while signing in works.

`code` says more:

- `ENOTFOUND`: nothing is known by that name.
- `ECONNREFUSED` or `EHOSTUNREACH`: nothing answers there.
- A code with `CERT` or `SIGNATURE` in it: the certificate of the service cannot be verified.

**How to check.** Ask from inside the container, because names can lead elsewhere there than on your computer:

```sh
docker compose exec unlisted node -e "fetch(process.env.OIDC_ISSUER.replace(/\/$/, '') + '/.well-known/openid-configuration').then((r) => console.log(r.status), (e) => console.log(e.cause?.code))"
```

`200` is right.

**How to fix it.** Start the service, or correct the name or the address. If the service has a certificate that you have made yourself, give the container the file of the one who signed it, and name that file in `NODE_EXTRA_CA_CERTS`. Unlisted has no setting that switches the check of certificates off.

If the service stays away for longer and `PASSWORD_SIGN_IN` is `false`, take that setting out and start Unlisted again. Whoever has a password signs in with it. If no admin has one, the log of that start shows a code. Open Unlisted, choose **I have the code from the log** if it does not ask for the code at once, and make an admin with it. Leave the settings of the service as they are: without them, everybody who came through it is signed out.

### SIGNIN-08: Unlisted may not connect to an address of the sign-in service

**What it means.** Unlisted connects to addresses on the internet only, unless you allow more. Nobody can sign in through the service until that is solved. Only if the message is about signing out, it can also be just the address for that (`end_session_endpoint`): then signing in works, and people stay signed in at the service. `problem` says which of two cases it is:

- `address-not-allowed`: the service, or a part of it such as the one with its keys, is at an address in a private network, or on the same computer.
- `not-encrypted`: `OIDC_ISSUER` begins with `https://`, and the service names a part of itself with `http://`.

**How to check.** Open the address in `OIDC_ISSUER` in a browser, with `/.well-known/openid-configuration` after it. Look at the addresses there: the names in them should all be the one in `OIDC_ISSUER`, and all should begin with `https://`.

**How to fix it.** If the service is in your own network, set `OIDC_ALLOW_PRIVATE_ADDRESS` to `true`. That counts only for the name in `OIDC_ISSUER`. If the service uses other names for its parts, or `http://`, correct its own address in its settings. Behind a reverse proxy, a service often needs to be told that people reach it with `https`.

### SIGNIN-09: The sign-in service calls itself by another address

**What it means.** The service at the address in `OIDC_ISSUER` says that its own address is another one, which is in `namedIssuer`. Every letter counts, also a slash at the end. Nobody can sign in through it until the two are the same. Otherwise one service could pretend to be another one.

**How to check.** Compare `namedIssuer` with `OIDC_ISSUER`. The page that an admin sees after the first start has both as well.

**How to fix it.** If it is the right service, copy `namedIssuer` into `OIDC_ISSUER`, letter by letter, and start Unlisted again. If you do not know the address in `namedIssuer`, do not copy it: then `OIDC_ISSUER` leads to the wrong service. With Microsoft, use the address for your own organisation, and not the one for all customers.

If people have signed in through the service before, look what has changed in the service, and change it back there. Its address is stored with each of them, and **with another address, all of them are somebody new to Unlisted.**

### SIGNIN-10: The sign-in service does not accept Unlisted

**What it means.** Somebody signed in at the service, but then the service did not give Unlisted an answer about them, so they were not let in. `problem` says why:

- `client-refused`: the service does not know the client id, or the secret is not right.
- `nothing-in-common`: the service wants Unlisted to show the secret in a way that Unlisted does not know.

**How to check.** Compare `OIDC_CLIENT_ID` and the secret with those in the service. A secret can be over after a while, or somebody has made a new one. Look whether a space or a line break has come along.

**How to fix it.** Make a new secret in the service, and put it into `OIDC_CLIENT_SECRET` or its file. If that does not help, set `OIDC_SECRET_IN` to `form`, or to `header` if it is `form` already: some services take the secret only in one of the two places and do not say so. For `nothing-in-common`, allow `client_secret_basic` or `client_secret_post` for Unlisted in the service.

### SIGNIN-11: An answer of the sign-in service cannot be used

**What it means.** The service answered, but Unlisted could not be sure who it is, or something is missing that it needs. So it let nobody in. If the message is about signing out, the address for that (`end_session_endpoint`) cannot be used: the person is signed out of Unlisted, and may still be signed in at the service. `problem` says what it was:

- `no-email`: there is no email address in the answer.
- `claim-unusable`: a part of the answer is not of the right kind, such as a name that is a number, or a list of groups with something else in it. When somebody connects their account, it can also be the time of their sign-in (`auth_time`): it has not come yet.
- `proof-not-signed` or `proof-algorithm`: the service signs its answers in a way that Unlisted does not accept.
- `proof-time`: the clocks of the two computers are more than 30 seconds apart.
- `code-refused`: the service did not know the code that it had given out a moment before.
- `redirected`, `answer-unusable` or `answer-too-large`: something else than a sign-in service answers at that address, such as a page to sign in of a reverse proxy.
- `another-service`, `another-person`, `proof-audience`, `proof-issuer` or `proof-login`: the answer is about another app, another person or another sign-in. If that comes more than once, somebody may be trying to get in.

**How to check.** Let somebody sign in once more, and look whether the entry comes again. It comes at most once an hour. For the time, compare the output of `date` on both computers.

**How to fix it.** What to do depends on `problem`:

- `no-email`: give the person an address in the service, and have `email` among the scopes. If the address is in another field, name that one in `OIDC_EMAIL_CLAIM`.
- `claim-unusable`: look at the fields that are set for the email address, the name and the groups. If these are right, look whether the clocks of the service are right, and whether it gives `auth_time` in seconds.
- `proof-not-signed` or `proof-algorithm`: choose a signing key for Unlisted in the service, of the kind RS256 or ES256. Without one, some services sign with the client secret, which Unlisted does not accept.
- `proof-time`: let both computers set their clocks over the network.
- For the others, look into the log of the service at the same time.

### SIGNIN-12: The sign-in service refused somebody, or what Unlisted asked for

**What it means.** The service sent somebody back without letting them in. `problem` says which of two cases it is:

- `denied`: the person has said no, or a rule in the service keeps them out. That is right for somebody who is not meant to use Unlisted.
- `service-refused`: the service found something wrong with what Unlisted asked for. `code` can say more, such as `invalid_scope`.

**How to check.** Look into the log of the service at the time of the entry. Unlisted does not write down the words of the service, because they can name the person.

**How to fix it.** For `denied`, allow the person to use Unlisted in the service. For `service-refused`, compare `OIDC_SCOPES` with what the service allows, and look whether the return address is registered there: that is the address in `BASE_URL`, with `/api/oidc/callback` after it.

### SIGNIN-13: A sign-in through the service could not be finished

**What it means.** Somebody came back from the service, and Unlisted did not know of a sign-in that had begun in this browser. They read that they should begin again. Nobody was let in. Most often this is harmless:

- It took longer than 15 minutes, or Unlisted was started again in between.
- Somebody pressed the button twice, or went back to an old page.
- The browser keeps no cookies, or Unlisted was opened at another address than the one in `BASE_URL`.

It is also what happens when somebody sends another person a link with which they would have worked in the wrong account.

**How to check.** Sign in once yourself, at the address in `BASE_URL`. If that works, there is nothing to do.

**How to fix it.** Let everybody open Unlisted at the address in `BASE_URL`, and register exactly that address in the service, with `/api/oidc/callback` after it. Somebody whom it happens to again and again can look whether their browser keeps cookies for Unlisted.

### SIGNIN-14: The sign-in service gives Unlisted no refresh token

**What it means.** Unlisted asks for a refresh token when somebody signs in. With it, it asks the service again every 15 minutes whether the person is still in the same groups. The service gave none. People can sign in, but a change of their groups counts only when they sign in again. So that this does not take too long, they have to sign in again after 8 hours.

With `problem` as `refresh-not-given`, the service refused a sign-in that asked for a refresh token. The browser then went there once more without that, so nobody was kept out by it. `code` has what the service said, if it is one of the usual words, such as `INVALID_SCOPE` or `NOT_ALLOWED`.

**How to check.** Open `/admin/start-check` as an admin. It says so too if the service does not name `offline_access` among the scopes that it knows. After a change in the service, sign in once. The entry comes once an hour at most, and at a start if the last one who signed in came without a refresh token.

**How to fix it.** Let Unlisted have refresh tokens in the service:

- **In Authentik,** open the provider of Unlisted. Under **Advanced protocol settings**, move the scope `offline_access` to **Selected Scopes**. If there is a list of **Grant Types**, **Refresh token** has to be on in it.
- **In other services,** allow the scope `offline_access`, and the grant type "refresh token" if there is a list of them.

If `problem` is `refresh-not-given` and `code` says something else than that, look into the log of the service at that time. In Keycloak, `NOT_ALLOWED` means that the person, or Unlisted, does not have the role `offline_access`.

Then everybody signs in again once. If the service gives a refresh token only for another scope, name that in `OIDC_SCOPES`. If your service cannot do it at all, everything else works, and people sign in again after 8 hours.

### SIGNIN-15: The sign-in service does not vouch for somebody any more

**What it means.** Somebody was signed in, and Unlisted asked the service about them again. The service said no, so they have to sign in again. `problem` says more:

- `refresh-refused`: the service does not take the refresh token any more. Most often somebody was disabled there, or had not used Unlisted for so long that the token was over. It also happens once to somebody when an answer of the service got lost, or when Unlisted was stopped in the middle of a question.
- `denied`: the service wants the person to come by themselves, or does not let them in any more.
- `refresh-not-allowed`: the service gives Unlisted refresh tokens, and does not let it use them. This is about Unlisted and not about the person, so they go on for an hour after they have signed in.
- `another-person`: the answer was about somebody else. If that comes more than once, look into the service.

**How to check.** If it is one person now and then, there is nothing to do: they sign in again. If it happens to everybody about 15 minutes after they have signed in, or after an hour with `refresh-not-allowed`, the service gives refresh tokens and does not take them.

**How to fix it.** If it happens to everybody, allow the grant type "refresh token" for Unlisted in the service. In Authentik, that is **Refresh token** in the list of **Grant Types** of the provider.

### SIGNIN-16: An account could not be connected with somebody from the sign-in service

**What it means.** Somebody wanted to connect an account here with the service, and it was refused. Nothing was changed. Each account goes with one person of the service, and each person with one account. Under "Your account", it also takes a new sign-in at the service. `why` says what stood in the way:

- `person-has-account`: whoever signed in at the service has another account here already.
- `account-has-service`: the account is connected with somebody else of the service already.
- `not-anew-to-connect`: the service let them through with a sign-in from before, and did not ask them again. So it could have been whoever used the service last in this browser.

**How to check.** `not-anew-to-connect` can happen once to anybody. Let them try again after a minute. For the other two, ask them whether they have two accounts here, or two at the service. That is the usual reason.

**How to fix it.** If `not-anew-to-connect` goes on, they sign out of the service first, and then try again. Look also whether the service has a rule that lets people through without a question. The rest is for the other two.

If the account that is connected now has a password, they sign in to it, open "Your account", and disconnect it there. Then they can connect the other one. Unlisted moves nothing from one account to another.

If it has no password, they [choose one](sign-in-service.md#choose-a-password-for-an-account-from-the-service) first, which needs passwords to be on. It has none when the service made it: the address in the service is another one than in Unlisted, and somebody pressed the button of the service before they had connected their account. Everything in the first account is still there, and its password works.

To spare others that: **if the address in the service is another one, sign in with the password and connect under "Your account" first, and do not press the button before that.**

### SIGNIN-17: Somebody could not choose a first password

**What it means.** Somebody whose account came from the sign-in service wanted a password for it. Unlisted takes one only right after a new sign-in at the service, so that nobody can do it who only finds an open browser. That was not so, and nothing was changed. `why` says more:

- `time-unknown`: the service does not say when somebody signed in. In the standard that is the field `auth_time` in the ID token.
- `not-anew`: the service let them through with a sign-in from before, and did not ask them again.
- `another-person`: somebody else signed in at the service than the one whose account this is.
- `address-taken`: another account here signs in with the address of this one, and each address can be there only once.

**How to check.** `another-person` and `not-anew` can happen once to anybody. Let them try again after a minute. With `time-unknown` it is the same for everybody, so look into the help of your service for `auth_time` or `max_age`.

**How to fix it.** It depends on `why`:

- `time-unknown`: if the service can put `auth_time` into the ID token, switch that on. Authentik always does it. In Keycloak it belongs to the client scope `basic`. If your service cannot do it, nobody gets a first password in this way.
- `not-anew`: if it goes on, they sign out of the service first, and then try again. Look also whether the service has a rule that lets people through without a question.
- `another-person`: they sign in at the service with the account that is shown under "Your account".
- `address-taken`: find out whose the other account is. If both are the same person's, they go on with the one that has the password.

### SIGNIN-18: A link from Unlisted does not work, or not any more

**What it means.** Somebody opened a link from Unlisted, for example an invitation or one for a new password, and it does nothing. Each link works once, and only for some time: an invitation for 7 days, and one for a new password for 24 hours, or for 1 hour if the command on the computer that runs Unlisted made it. It also ends when an admin withdraws it or makes a newer one for the same address or account, and when the admin who made it is no admin any more or is switched off. One for a new password also ends when the password is changed in another way, when its account is switched off, and when its account gets the admin right. The page does not say which of these it was, because whoever opened it may be a stranger. Nothing was changed.

The entry in the log comes once an hour at most, and never has the link in it.

**How to check.** As an admin, open "Accounts" and then "Invite somebody". The list there has every invitation with how long it still works. If it is not in the list, it was used or withdrawn. If it was used, there is an account with that address in the list of accounts. Whether a link for a new password is open, and until when, is on the page of that account.

Look also at the link itself. Some programs cut a long link off where a line ends, so copy all of it, with everything behind the `#`. Opening a link uses nothing up: only the button on the page does.

**How to fix it.** Make a new link for the same address or account, and pass that on. If the link was used and nobody knows by whom, switch that account off in the list of accounts. If that was one for a new password, somebody else may have seen everything in the account. Switching it off signs them out at once. Then switch it on again and give the owner a new link right away: with it, the password that the other one chose stops working.

If you are the only admin and the link was for your own account, [run the command again](../install.md#when-you-are-the-only-admin-and-do-not-know-your-password).

If there are many of these entries, somebody may be trying out links. They cannot be guessed, and after ten that do not work, everybody from the same address has to wait.

### SIGNIN-19: The command for a new password made no link

**What it means.** With [a command on the computer that runs Unlisted](../install.md#when-you-are-the-only-admin-and-do-not-know-your-password), an admin who does not know the password gets a link for a new one. This time it made none, and it says why. Nothing was changed. This code is only in the terminal, never in the log.

**How to check.** The words before the code say which of the cases below it is. Somebody who is still signed in as an admin sees on "Accounts" who is an admin, and how each of them signs in.

**How to fix it.** What to do depends on what it says:

- `Signing in with a password is switched off`: sign in with the sign-in service. If no admin gets in there, take `PASSWORD_SIGN_IN` out of the settings, start Unlisted again, and run the command once more.
- `No active admin has a password`: start Unlisted again. The log of that start has a one-time code. Open Unlisted, choose **I have the code from the log** if it does not ask for the code at once, and make an admin with it. If you have set `SETUP_TOKEN`, that is the code, and the log has none.
- `Several admins have a password`: the command has no terminal in which it could ask. Write the address of one of them behind it.
- `There is no active admin with a password who has this address`: it lists the addresses that it can make a link for. For anybody else, an admin makes the link on the page of the account.
- `It would be in the log of this container`: with `docker compose run`, others could read the link in the log. Start Unlisted, and use `docker compose exec`, as in the guide.
- `This account has changed in the meantime`: somebody switched it off or took its admin right away at that moment. Run the command again.

If the container does not stay up, the command has nothing to run in, and the link would lead to nothing. Then look in the log of the app first for what keeps it from starting.

## Messages outside Unlisted

### MESSAGES-01: Messages do not get through to a channel outside the app

**What it means.** Unlisted tried three times to send a message to the ntfy server of somebody, or once to send a test message, and it did not arrive. No message is lost: all of them are in the message centre of Unlisted. The entry comes once, and again only after the channel has worked in between or when something else is wrong. `channelId` says which channel it is. `problem` and `code` say more:

| `problem`         | What it means                                                                                                                                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not-reached`     | Nobody answers at the address, or Unlisted may not connect to it. With `ADDRESS_NOT_ALLOWED`, it is in your own network and you have not allowed it. With `ENOTFOUND`, nobody knows the name. With a code that speaks of a certificate, such as `DEPTH_ZERO_SELF_SIGNED_CERT`, the certificate of the server is not valid |
| `no-answer`       | The server did not answer within 10 seconds                                                                                                                                                                                                                                                                               |
| `sign-in-refused` | The server wants a token or a password, or the one that was entered may not write to this topic                                                                                                                                                                                                                           |
| `refused`         | The server did not take the message. `HTTP_429` means that it had too many, and a code from `HTTP_500` on that the server has a fault                                                                                                                                                                                     |
| `settings`        | The address is not the right one. With `REDIRECTED`, the server sends Unlisted on to another address, which it does not follow. With `HTTP_NOT_ALLOWED`, the address begins with `http` and you have not allowed that                                                                                                     |
| `secret`          | The saved topic and token do not open with this `SECRET_KEY`. See KEY-01                                                                                                                                                                                                                                                  |
| `other`           | Something else. With `ANSWER_UNUSABLE`, what answered is no ntfy server                                                                                                                                                                                                                                                   |

**How to check.** The person finds the same on the page "Messages outside Unlisted", and can send a test message there. One that fails takes ten seconds, so that its time tells nobody what there is in your network. Open the address of the server in a browser on the computer that Unlisted runs on. The page of ntfy should come, without a warning about the certificate and without another address in the address bar.

**How to fix it.** That depends on the `problem`:

- The server is in your own network: write its address into `OUTBOUND_ALLOW`, with `http` or `https`, the name and the port, and start Unlisted again. For example: `OUTBOUND_ALLOW=https://ntfy.home.example`. Separate several with commas.
- The certificate is one of your own: name the file with your certificate authority in `NODE_EXTRA_CA_CERTS`, which Node reads at the start.
- The topic, the token or the address is wrong: the person opens "Your account", then "Get messages outside Unlisted", presses "Change" and enters all three again.

### MESSAGES-02: NTFY_SERVER or OUTBOUND_ALLOW cannot be used as it is

**What it means.** Unlisted did not start, because one of these two settings has something that it cannot use. The entry says which one, and for `OUTBOUND_ALLOW` also which entry of the list. `NTFY_SERVER` is the ntfy server for everybody who enters no other one. `OUTBOUND_ALLOW` names servers in your own network that Unlisted may send messages to. It does not count for mail servers, which an admin allows in the app.

**How to check.** Each address is `http://` or `https://`, a name, and a port if it needs one. Nothing comes after that: no topic, no password and no quotes. A `*` or a whole range of addresses does not work. If `NTFY_SERVER` begins with `http://`, exactly the same address has to be in `OUTBOUND_ALLOW` too.

**How to fix it.** Correct the setting and start Unlisted again. You can also take both out: then people enter their own server, and it has to be on the internet and have `https`.

### MESSAGES-03: Messages may go out without encryption

**What it means.** `OUTBOUND_ALLOW` has an address that begins with `http://`. Everything works. But whoever can read what goes through the network between Unlisted and that server can read the messages, and the topic and the token that go with them. With these they can read the later messages too, and send some themselves. The messages hold no names and no text of a letter. This warning comes with each start, whatever `LOG_LEVEL` says.

**How to check.** There is nothing to check. The app does what the setting says. Between two containers on one computer, nobody else can listen.

**How to fix it.** Give the ntfy server an `https://` address, and write that one into `OUTBOUND_ALLOW`. Then everybody who used the old address enters their channel again, with a new topic and a new token.

## The pages in the browser

### WEB-01: The pages of Unlisted are missing or cannot be read

**What it means.** The server runs, but it did not find the pages that it shows in a browser. Everybody who opens the app sees only `Not found`. No data is lost. The app looks for the pages only once, when it starts.

**How to check.** With a container, the pages are a part of the image. Look whether a line under `volumes:` in the compose file puts something else in their place, at `apps/web/dist` or above it. Without a container, look whether the file `apps/web/dist/index.html` is there. If `code` in the entry is `EACCES`, the files are there, but the user that the app runs as may not read them.

**How to fix it.** Start the app again after each of these:

- With a container: take out the line under `volumes:`. If there is none, get the image again with `docker compose pull`.
- Without a container: run `npm ci` and then `npm run build -w @unlisted/web` in the folder of Unlisted. Do this after each update too.
- `EACCES`: let the user that the app runs as read the folder `apps/web/dist` and everything in it.

If you develop Unlisted and use `npm run dev:web`, the pages come from there, and there is nothing to do.
