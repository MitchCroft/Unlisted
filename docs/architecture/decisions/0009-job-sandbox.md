# 0009. Each job of the upstream tool runs in a sandbox

**Status:** proposed with #246. Merging it accepts it. Plan: [#237](https://github.com/MitchCroft/Unlisted/issues/237#issuecomment-8184254496).

**Decision.** Every process that runs upstream starts through one launcher, `packages/upstream-adapter/src/sandbox/launcher.py`. The launcher limits its own process, tries whether the limits hold, and only then loads upstream in that same process. If a step fails, it ends with an exit code of its own and nothing of upstream has run.

**Why.** Upstream publishes a new release on most days, and a job reads mail that strangers wrote. The sandbox limits how far a bad release, or a mistake in handling a reply, can reach. It comes on top of reading and pinning each release, not in place of it.

This record is about the launcher. Jobs do not use it until #248, and the operator's setting comes with #249.

## What a job can use

| What            | How much                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Files, reading  | Python's own folders, the folders given to the job, shared libraries, and the system's files for certificates, name lookup and time zones |
| Files, writing  | Its own folder, which stays closed to other users. It can make ordinary files and folders there, and no links, pipes, devices or sockets  |
| Network         | TCP to the ports given to the job. UDP too, for name lookup. No other kinds of sockets, and nothing can connect to the job                |
| Other processes | None. It cannot see into, signal or slow down another process, or start one. Threads are allowed                                          |
| Rights          | None, even when the app runs as root, and none can be gained                                                                              |

An attempt at anything else gets an ordinary error, and the job goes on.

In tests there is also a strict form, where such an attempt ends the job. It shows when a new release needs more than it gets, even if the release copes with the error. A refused system call always ends the job there. A refused file, port or kind of socket ends it when Python reports the error. What the C library or OpenSSL tries by itself, and does without, is not noticed.

Temporary files go into the job's own folder, because the usual places are refused.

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
5. runs the job.

## When the app ends

The kernel ends a job as soon as the app ends, even if the app is killed. Without this, upstream would go on alone and could send more letters. If the app has ended before the job is tied to it, the job does not start. It cannot untie itself.

- For upstream this is the same as running into the time limit of a job: a letter that was on its way can go twice.
- An app that is asked to stop, and wants a job to finish, has to wait for it before it ends.
- The kernel looks at the thread that started the job. The app has to start jobs from its main thread, because a job that a worker thread started ends with that thread.

## When the system cannot do it

| System                                                                                          | What happens                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux 6.7 or newer with Landlock                                                                | Every limit                                                                                                                                                                       |
| Linux 5.13 to 6.6 with Landlock                                                                 | Limits on files, but a job can connect to any port. This counts as protected, and the check says that the port limits are missing. `LOWEST_LANDLOCK` in the launcher changes that |
| Linux without Landlock                                                                          | No job starts. If the operator has accepted weaker protection, jobs run with the filter alone, which does not limit files or ports                                                |
| No filter, not Linux, not a 64-bit Intel, AMD or ARM processor, or another C library than glibc | No job starts, whatever was accepted                                                                                                                                              |

Alpine Linux is the usual example of another C library. The filter fits how glibc works; with Alpine's musl, a job could not look up a name.

Weaker protection is used only where Landlock is missing. Where the system has it, a job gets every limit, and a limit that fails to work there stops the job.

`checkSandbox` starts a job that does nothing and says which limits hold, or what is missing.

The launcher's exit codes explain why a job did not start. They do not prove that nothing ran, because a job could end with the same ones.

## What it does not do

- A job still has its own person's records and the mailbox that it was started for. Pinning and reading each release stay necessary.
- It limits ports, not addresses. A job can reach any machine at its ports.
- UDP is limited to the job's ports only from version 10 of Landlock on, which few systems have yet.
- It does not limit how much memory, processor time or disk space a job uses.
- A job can find out whether a file exists whose path it knows, and its size and times. It cannot read or change what is in it.
- A name server with a link-local IPv6 address that names its interface (`fe80::1%eth0`) does not work in a job, because looking up the interface needs a local socket.
- If the file with the name servers is replaced while a job runs, that job can look up no more names. The next one can.
- The system's log does not show what a job was refused. The launcher asks the kernel for that, because an entry would name the path of a person's folder.

## Alternatives considered

- **bubblewrap, or another program that starts the job.** It has to be installed, and it needs user namespaces, which Docker's default settings and some systems refuse.
- **A container for each job.** The app would need control over the container runtime, which is far more than any job has.
- **Another system user for each person or for jobs.** The app would have to run with the right to change users.
- **A Landlock library for Node.js.** The limits would have to be set in the app's own process, or in a second program that then starts Python. A native dependency would also have to be built for each processor.
- **Setting the limits and then starting Python.** The job would keep the right to start programs, and starting one makes a process visible again to others of the same user.
