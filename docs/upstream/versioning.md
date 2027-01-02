# Upstream versioning and upgrades

Upstream is [gary23w/f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) (MIT), installed unmodified from PyPI as `fuck-data-brokers`. Rules and reasoning: [../design.md](../design.md), Upstream updates and testing; evidence: [../research/upstream-findings.md](../research/upstream-findings.md).

## Identity of a version

Upstream publishes every broker-list update as a PyPI post-release (for example `1.0.0.post202701012339`) while the code's own `VERSION` stays `1.0.0`. There are no git tags. The identity of a release is the **full post-release string**, and the lock file, [`upstream.lock.json`](../../upstream.lock.json), records that exact string and the hash of its wheel.

The verified version is listed in `packages/upstream-adapter/src/supported-versions.ts`. The app refuses to start jobs on any other version: `VersionCheckedGateway` reads the installed version from the files of the package before every job, without running any of it, and compares all these files with the list of the installation ([below](#a-damaged-or-mixed-installation)). A test keeps the lock file and that list in agreement, so change both together.

## Installing the pinned version

```
npx tsx packages/upstream-adapter/src/install/cli.ts requirement > upstream-requirements.txt
pip install --require-hashes --only-binary :all: --no-deps --no-compile --target <package folder> -r upstream-requirements.txt
```

pip refuses a file whose hash differs. `--no-compile` leaves out the compiled files, which no job uses ([below](#a-damaged-or-mixed-installation)). The app needs two paths, and both have to be absolute. Two settings name them:

- **The package folder** (`UPSTREAM_FOLDER`, `/opt/unlisted/upstream` if it is not set), which holds `fuck_data_brokers` and its `.dist-info`. That is the `--target` above, or the `site-packages` of a virtual environment. The version is read from this folder, and jobs load the package from it, so the version that was checked is the one that runs. A job can read everything in it, so nothing else should be there.
- **The system's own Python** (`JOB_PYTHON`, `/usr/bin/python3` if it is not set), and not the one of a virtual environment. The launcher starts it with nothing but its standard library, limits it, and only then lets it load the package folder.

**Start with an empty folder each time.** pip leaves an older version in a `--target` folder and says all the same that it has installed the new one. The app refuses such a folder.

### A damaged or mixed installation

pip and uv write a list of all files with their sizes and hashes, `RECORD`, into the `.dist-info` folder. Before every job the app compares the files with it. It refuses the job if one is missing, is a link or has other content, if the code folder has a file that the list does not have, or if the list itself is not what pip or uv writes. This takes 0.05 to 0.1 seconds, and more on a slow computer. The log then says:

> Upstream was not started, because something is wrong with its installation: fuck_data_brokers/replies.py is not the file that was installed. Install it again, into an empty folder

To fix it, stop the app, take the package folder away and install the pinned version again as above.

Two cases need something else:

- **A file "cannot be read (EACCES)".** The app may not read it, for example because root installed it with a closed `umask`. Installing it again gives the same error. Let the user that the app runs as read the folder and everything in it.
- **A file that "was not installed with it" comes back.** Some systems add files of their own to every folder: `.DS_Store` and `._…` (macOS), `desktop.ini` and `Thumbs.db` (Windows), `@eaDir` (Synology), `.nfs…` and `.fuse_hidden…` (network and other drives). Put the package folder in a place where that does not happen, such as a disk of this computer that is not shared.

What this does not cover:

- **Somebody who changes the list as well.** Only the hash that pip checks when it installs shows that the release is the real one. The folder should belong to another user than the one that the app runs as, or be read-only.
- **A change after the check.** It is made before a job, not during it, and upstream reads some of its files only while it works. So stop the app before you install again.
- **Compiled files** in `__pycache__`. pip lists them without a hash, and Python makes more of them. No job uses them: the launcher has Python read the code itself each time.
- **Other packages in the same folder.** Upstream loads nothing but itself and Python's own library.

## Tests that run the real release

CI installs the pinned release for every pull request and runs the whole test suite with it, through [`.github/scripts/without-network.sh`](../../.github/scripts/without-network.sh). That script takes away or replaces every way out that we know of, checks each one before the command starts, and stops if a check fails or cannot be made:

- **Network:** only a loopback is left. Only Unix, IPv4, IPv6 and netlink sockets can be made, because others, such as those that connect a virtual machine to its host, do not belong to the separated network. systemd sets this limit. `io_uring` and 32-bit system calls, which could get around it, are refused. The limit does not cover `socketpair()`, which Node needs to start programs. It only makes two sockets that are connected to each other, so it leads nowhere. On GitHub's machines, only Unix sockets came out of it when all 256 kinds were asked for, but asking made the kernel load its own code for some of the others.
- **Other processes and shared memory:** other processes are hidden, and shared memory is the command's own.
- **Key store of the kernel:** refused, because it belongs to the user and is shared with the machine.
- **Devices:** `/dev` holds only `null`, `zero`, `full`, `random`, `urandom`, `tty` and terminals of its own.
- **Disk:** read-only except `node_modules` and the job summary. `/run`, `/tmp`, `/var`, `/snap`, `/boot`, `/sys`, `/proc/pressure` and the Android tools are empty. The script asks the kernel for every file and folder whether the command can change it, and stops at one that is not expected.
- **Time:** the run may take 30 minutes. It is ended earlier when the script ends or gets a signal to stop. If the script is killed outright it cannot do that, and the 30 minutes apply.
- **Socket files and named pipes:** these can reach a service outside without a network, even on a read-only disk. The script searches the whole machine for them, and for other devices.

A folder that can be entered but not listed could hide a socket file. GitHub's machines differ in which ones they have, so the script finds them, covers each with an empty folder and prints its name; the search afterwards stops if one is left. If a test fails because it needs such a folder, its name is in the log. If a search stops at a socket file, a named pipe, a device or something that can be changed, and no test needs its folder, add the folder to the `hidden` list in the script.

A hostile release could still change `node_modules` or what the tests report, so no step may follow that one.

A test that runs upstream gets its directory from `liveUpstreamDirectory` in `packages/upstream-adapter/src/live-upstream.test-helper.ts`. Without `UNLISTED_UPSTREAM_DIR` it is skipped with a message on a developer's machine, and fails in CI. With it, it fails if the process has any network. Upstream runs in its sandbox there as well, so these tests need what [the tests of the sandbox](../architecture/testing.md#the-sandbox) need.

To run those tests locally on Linux, install the release as above, then remove the network but keep loopback, which some tests need (`ip` is in the `iproute2` package):

```
UNLISTED_UPSTREAM_DIR=<package folder> unshare -rn sh -c 'ip link set lo up && exec npx vitest run live-upstream'
```

## Rate of change (December 2026)

141 post-releases in 27 days, up to nine in one day. Of 177 non-merge commits from 16 to 28 Dec: 94 changed only code, 24 changed code and data, 23 only data, 36 neither. Most releases therefore include code, and the automatic path for data-only releases will rarely apply.

## Upgrade procedure

1. A scheduled job checks PyPI once a day for the newest release and opens one pull request for it (not one per release).
2. The job compares the new wheel with the pinned one. Only JSON files under `data/` changed: a **data-only** release. Anything else changed: a **code** release. The rules are below.
3. CI runs the adapter contract tests against the new version, using the fixtures in `fixtures/upstream-states` and the reply corpus.
4. A data-only release that passes merges on its own. A code release waits for a human to read the diff, with attention to network calls, credential handling and anything on the send path. If the release uses another folder in `FDB_HOME` than `outbox`, add its name to `USED_FOLDERS` in `packages/upstream-adapter/src/sandbox/launcher.py`: upstream closes its folders itself, which a job may not do. **Look also at how it connects to a mail server, signs in and sends** (`smtp_send` in `outbound.py` now), and at the words in which it sees a limit, a full mailbox or a refusal that is not about the address (`not_the_address`). **And at the pause between two letters:** the app ends a send there, and relies on it that upstream saves each result first and then waits two seconds (`packages/upstream-adapter/src/gateway/send-watch.ts`). The app asks the mail server before each send with a script of its own, `packages/upstream-adapter/src/mail-check/check_sender.py`, which has to do and read the same. The owner chose that script, and asked to watch whether upstream changes its way of sending ([decision 0014](../architecture/decisions/0014-ask-the-mail-server-first.md)). A test compares the two, but it cannot see what only happens with a real provider. **And look at how it reads the mailbox** (`match_header`, `read_message`, `unreadable` and `junk_folders` in `inbound.py` now): `packages/upstream-adapter/src/reply-text/read_replies.py` has to find the same mails by the same ids, and to see the same request in them ([decision 0022](../architecture/decisions/0022-text-of-replies.md)). A test compares these two as well. The app promises only to read there, so look for anything new that moves, marks or creates something, and switch it off in `job-environment.ts` (`FDB_SORT=off` now; `mailbox/untouched-live-upstream.test.ts` watches the mailbox).
5. **Make again what is made from the release,** in the same pull request as the pin. The live tests fail until that is done, and say so:
   - The data about places, `jurisdictions.generated.json`, and the table in the documentation: [the command](../research/jurisdiction-coverage.md#regenerating). A new place also needs its row in `jurisdictions.test.ts`, with the fraction of companies that the tests use. **Look whether upstream puts people there by itself** (`storage.moved_place`): the app has to follow with `placeInUse` in `jurisdictions.ts`, and `place-in-use-live-upstream.test.ts` compares the two ([why](../research/upstream-findings.md#a-place-that-changes-by-itself)).
   - The reply corpus: [its README](../../fixtures/reply-corpus/README.md). Look at each text that is read differently before you accept it.
   - A state fixture of the new release: [its README](../../fixtures/upstream-states/README.md).
   - The copy of the licence in [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md), if it changed.
6. The deployment rebuilds the image. Before any job runs on the new version, the app snapshots every person's folder, so a bad release can be rolled back.
7. The first run after an upgrade is a dry run (`prepare` without sending) with a health check on the read model.

### How the wheels are compared

Download both wheels without installing them (`pip download --no-deps --only-binary :all: fuck-data-brokers==<version>`), then run:

```
npx tsx packages/upstream-adapter/src/install/cli.ts classify <pinned wheel> <candidate wheel>
```

It checks the first wheel against the lock file and prints JSON: `kind` (`data-only` or `code`), `from`, `to`, and every changed file. It never runs or unpacks upstream. An error exits with 1 and must stop an automatic upgrade.

- **Refused with an error:** a wheel that is not newer than the pinned one, one whose version is not a full post-release string, one that contradicts itself (two versions, or a `RECORD` that is not a true list of its files), and any zip archive that is not in the plain form upstream uses. Python could read such an archive differently, so it could hide a change.
- **Set aside, because it differs in every release or never runs:** the version stamp in `__init__.py` and in the package metadata, `RECORD`, the read-me text, and the build tool's version.
- **Data:** JSON files under `fuck_data_brokers/data/`, whether changed, added or removed.
- **Code:** everything else, including new dependencies, commands or licence text, a missing version stamp, files outside the package, and other kinds of file under `data/`. An unexpected file is therefore read by a person.

Data and code move together (fields such as `only` and `business` need code that reads them), so never copy new data files into older code.

## When a new version changes behaviour

A contract test fails. Do not silence it. Either update the adapter and the characterization test (and note the change in [../research/upstream-findings.md](../research/upstream-findings.md)), or hold the old pin and record why. Add a state fixture for the new version.

## Contributing back

Small changes that make the app's life easier are proposed upstream, never forked: `send --only REF`, non-interactive setup including alias and own domain, `list --json`, a no-network flag for `brokers` and `auto`, a state schema version, an option to keep reply text, and a consent flag option. Upstream's maintainer has declined some larger changes (a browser GUI, relay mode), so keep proposals small and in upstream's style. The drafts are in [proposals](proposals/README.md). None is sent without the owner's approval.
