# 0009. Each job of the upstream tool runs in a sandbox

**Status:** accepted with #246, and in use since #248. Plan: [#237](https://github.com/MitchCroft/Unlisted/issues/237#issuecomment-8184254496).

**Decision.** Every process that runs upstream starts through one launcher, `packages/upstream-adapter/src/sandbox/launcher.py`. The launcher limits its own process, tries whether the limits hold, and only then loads upstream in that same process. If a step fails, it ends with an exit code of its own and nothing of upstream has run.

**Why.** Upstream publishes a new release on most days, and a job reads mail that strangers wrote. The sandbox limits how far a bad release, or a mistake in handling a reply, can reach. It comes on top of reading and pinning each release, not in place of it.

Everything that runs upstream goes through it since #248: the jobs, the live tests, and the scripts that ask upstream something for our research. The operator's setting, and a check when the app starts, come with #249.

## What a job can use

This is the full protection. What an older or another system leaves out is under "When the system cannot do it".

| What            | How much                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Files, reading  | Python's own folders, the folders given to the job, shared libraries, and the system's files for certificates, name lookup and time zones |
| Files, writing  | Its own folder, which stays closed to other users. It can make ordinary files and folders there, and no links, pipes, devices or sockets  |
| Network         | TCP to the ports given to the job. UDP too, for name lookup. No other kinds of sockets, and nothing can connect to the job                |
| Other processes | None. It cannot see into, signal or slow down another process, or start one. Threads are allowed                                          |
| Rights          | None, even when the app runs as root, and none can be gained                                                                              |

An attempt at anything else gets an ordinary error, and the job goes on.

In tests there is also a strict form, where such an attempt ends the job. It shows when a new release needs more than it gets, even if the release copes with the error. The live tests run upstream in it. A refused system call always ends the job there. A refused file, port or kind of socket ends it when Python raises the error as an exception. So it does not notice:

- a call that is newer than the reviewed list, because "not implemented" is what an older kernel says too;
- a refusal that Python reports in another way than with an exception of its own for files and sockets. `connect_ex` gives a number, `os.access` gives "no", and `sqlite3` has errors of its own;
- what the C library or OpenSSL tries by itself and does without.

Temporary files go into the job's own folder, because the usual places are refused.

**Permissions.** A job cannot change any, also not in its own folder. Upstream wants to do that in one case: it closes its `outbox` folder if others can look into it, as after a backup was put back without permissions. So before the limits hold, the launcher closes each folder directly in the job's folder that is not closed exactly as upstream wants it (mode 0700). It changes nothing else: no file, no folder further down, and nothing behind a link.

If `outbox` belongs to another user or cannot be closed, the job does not start. Any other folder like that is left as it is, and the log says so once, because upstream uses no other one: backup programs and storage devices make such folders by themselves. This gives nobody more access, as the job's folder itself has to be closed to others.

The one way in which this reaches further: a folder that an administrator has mounted there from elsewhere is closed too, and so also at its own place.

**Files that an earlier job left.** Upstream writes each file under a name such as `tmpab12_xyz` first, and then moves it to its place. When it is killed in between, that file stays, with a copy of the person's record or of a letter in it, and nothing ever reads it. So once the limits hold, and before the job runs, the launcher removes such files directly in the job's folder and in `outbox`, and two that the app itself writes before a send to try the room on the disk, when they are a day old ([#312](https://github.com/MitchCroft/Unlisted/issues/312)). It does that in the launcher because it has to hold upstream's own lock meanwhile, which Node cannot do, and because a mistake could then reach nothing outside this folder.

It removes only an ordinary file of the app's own user that has no other name, and follows no link. It removes none when another run still holds the lock after a second, when the disk has no locks, or when there is no record. The app starts no job on a record that is damaged or is not the one that the last job left, so then everything stays for whoever looks at it. The copy of the record from before a mailbox check lies beside the folder and is never touched. Whatever goes wrong here stops no job. The log gets the number of files, or that an error ended the look for them, and no name.

**What each job is given** comes from its own environment, in `upstreamCommand`:

- **To read:** the folder that upstream is installed in, and the file with the certificates for mail servers if the job gets a mailbox. Python loads modules from the folder, after those of its standard library. A `.pth` file in it, which Python would run at each start in an ordinary folder for packages, is never looked at. Compiled files (`__pycache__`) are never used either, because nobody compares them with the list of the installation: a damaged one would run in the place of the right code. So Python compiles upstream, and what upstream loads of the standard library, for each job. That took about 0.3 seconds on the machine where we measured it.
- **Ports:** those for sending and reading in its mail settings, 443 for the lists that upstream asks a public registry for, and 53 for looking up names. The app's own check of a mail server ([0014](0014-ask-the-mail-server-first.md)) gets no 443, and neither does the program that gets the text of replies ([0022](0022-text-of-replies.md)). A mail server without a port is refused, because upstream would then choose one that is not allowed.
- **Never a port of the app or of its database.** The sandbox limits ports and not machines, so a mailbox "on port 5432" would let the job reach the database on this computer. Such a job does not start (`MAILBOX-01`).

## How

Two parts of the Linux kernel do the work. A process can use both on itself without special rights, and can never take them off again.

- **Landlock** is a list of what is allowed. It covers files, and network ports from Linux 6.7 on.
- **A filter for system calls** (seccomp) is a list of what is refused, with the reason for each group. It covers what Landlock does not: other processes, permissions, local sockets, namespaces and large parts of the kernel that jobs do not need.

The filter lists what is refused, not what is allowed. A list of allowed calls would have to follow every version of Python and the C library, on each processor, and a missing call would show up as a strange error in some job. To keep the list from falling behind, every call up to a certain number has been reviewed, and a newer one answers "not implemented", which programs expect from an older kernel. For the two calls that do many things to an open file (`fcntl` and `ioctl`), and for the ways to open one, it is the other way round: only the listed uses are allowed. How to change the lists is explained above them in the launcher.

**The order matters.** Python starts with nothing but its standard library to load from. Then the launcher:

1. refuses a system that it does not know, and a job description, environment variable or folder that it does not expect, and closes files that it was given by mistake;
2. leaves the group of the program that started it, gives up all rights, closes its memory to other processes, and ties itself to the app;
3. sets the limits on files and ports, and then the filter;
4. tries both from the inside: it reads a folder, opens a socket, connects to a port and starts a program that must all be refused. A kernel that says "done" and does nothing is noticed here;
5. removes the files that an earlier job left in the folder;
6. runs the job.

## When the app ends

The kernel ends a job as soon as the app ends, even if the app is killed. Without this, upstream would go on alone and could send more letters. If the app has ended before the job is tied to it, the job does not start. It cannot untie itself.

- For upstream this is the same as running into the time limit of a job: a letter that was on its way can go twice.
- An app that is asked to stop, and wants a job to finish, has to wait for it before it ends.
- The kernel looks at the thread that started the job. The app has to start jobs from its main thread, because a job that a worker thread started ends with that thread.

## When the system cannot do it

| System                                                                                          | What happens                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux 6.7 or newer with Landlock                                                                | Every limit on files, and ports with TCP. UDP is limited only from version 10 of Landlock on, which few systems have yet. The check says which it is                              |
| Linux 5.13 to 6.6 with Landlock                                                                 | Limits on files, but a job can connect to any port. This counts as protected, and the check says that the port limits are missing. `LOWEST_LANDLOCK` in the launcher changes that |
| Linux without Landlock                                                                          | No job starts. If the operator has accepted weaker protection (`JOB_ISOLATION=weaker`), jobs run with the filter alone, which does not limit files or ports                       |
| No filter, not Linux, not a 64-bit Intel, AMD or ARM processor, or another C library than glibc | No job starts, whatever was accepted                                                                                                                                              |

Alpine Linux is the usual example of another C library. The filter fits how glibc works; with Alpine's musl, a job could not look up a name.

Up to Linux 5.18, a job also cannot move a file from one folder to another inside its own folder. Landlock refuses that there and has no way to allow it. Upstream does not need it: it writes a new file next to the old one and renames it.

Weaker protection is used only where Landlock is missing. Where the system has it, a job gets every limit, and a limit that fails to work there stops the job.

`checkSandbox` starts a job that does nothing and says which limits hold, or what is missing. The app does this at every start, and a command does the same (`apps/server/src/job-isolation`). The result goes into the log in words for an operator. It never stops the start, because people have to be able to read what is there.

**With weaker protection, the app's own secrets are not protected from a job.** It has the same user as the app, so it can read every file that the app can. That is why `SECRET_KEY` must be a variable then. But Linux shows the variables and the memory of a program to every program of the same user, and lets it change that memory, so with an ordinary Node.js a job can take the key from there and take over the app. Tried on Linux 6.18: this is closed only if the user of the app may not read the file of Node.js itself (mode 0711, owned by root), every program above it that has the key is closed too, and whoever started it had no more rights than the app at that moment. Started by a program that still had them, Node.js stayed open in spite of the mode. So the app tries it at every start with weaker protection, and says when the key is open. The image has to see to the rest ([#23](https://github.com/MitchCroft/Unlisted/issues/23)). Even then a job can change the data that the app trusts.

**A job that cannot be limited is a failure of its own**, `no-sandbox`. It is never reported as a problem of upstream or of the mailbox. The log has the reason and a code: `JOB-01` if the system lacks something, `JOB-02` for anything else.

The launcher's exit codes and its message explain why a job did not start. They do not prove that nothing ran, because a job could end with the same code and print the same words. So the app:

- takes them as the explanation only while the job has answered nothing. After that it is a job that was cut off, like any other;
- never concludes from them that no letter went. That comes from the person's record alone;
- passes on only sentences that the launcher has (`refusal.ts`). Other words could hold what a job knows about a person.

## What it does not do

- A job still has its own person's records and the mailbox that it was started for. Pinning and reading each release stay necessary.
- It limits ports, not addresses. A job can reach any machine at its ports, this one included. The launcher also keeps an ordinary job to the checked addresses of its mail servers, but the kernel does not enforce that ([decision 0020](0020-checked-mail-servers.md)). If the app itself listens on port 443, a job can connect to it there, because upstream needs that port.
- UDP is limited to the job's ports only from version 10 of Landlock on, which few systems have yet.
- It does not limit how much memory, processor time or disk space a job uses.
- A job can find out whether a file exists whose path it knows, and its size and times. It cannot read or change what is in it.
- A name server with a link-local IPv6 address that names its interface (`fe80::1%eth0`) does not work in a job, because looking up the interface needs a local socket.
- A job finds a computer through the file `hosts` and through name servers. A name that only another program on this computer knows, such as `mail.local` with Avahi or a name from a directory service, is not found, because asking that program needs a local socket. Nobody has tried this with a real network.
- If the file with the name servers is replaced while a job runs, that job can look up no more names. The next one can.
- The system's log does not show what a job was refused. The launcher asks the kernel for that, because an entry would name the path of a person's folder. The app does not notice it either: upstream gets an ordinary error and may cope with it.

## Alternatives considered

- **bubblewrap, or another program that starts the job.** It has to be installed, and it needs user namespaces, which Docker's default settings and some systems refuse.
- **A container for each job.** The app would need control over the container runtime, which is far more than any job has.
- **Another system user for each person or for jobs.** The app would have to run with the right to change users.
- **A Landlock library for Node.js.** The limits would have to be set in the app's own process, or in a second program that then starts Python. A native dependency would also have to be built for each processor.
- **Setting the limits and then starting Python.** The job would keep the right to start programs, and starting one makes a process visible again to others of the same user.
