# 0024. One image, and compose files that hold the protection

**Status:** proposed, 31 Dec 2026 (#23). The owner decides with the pull request.

**Decision.** There is one image, on the official Node image with Debian 13. The compose file starts it with everything that protects it. What differs between homes is in `.env` and in files that are added, and never in lines that somebody has to change.

**Why.**

- **Debian 13 and its own Python 3.13.** The limits of the jobs need glibc, so Alpine Linux is out. The system's Python gets its security updates from Debian. A second Python would have to be kept up by us.
- **Pinned by digest.** The same commit gives the same base. Packages of Debian are the newest at the time of the build, so two builds can differ in those.
- **Files that are added, not lines to uncomment.** With a proxy, the app must have no port of its own, or everybody goes past the proxy. A file that takes the port away cannot be done by half. It needs Docker Compose 2.24.
- **No start without a mounted data folder** (`START-30`). After an update the app would otherwise look newly installed, and could write to every company again. A `VOLUME` line would hide exactly that.
- **Node is started directly, and only root can read it.** A shell, npm or an init in front of it would keep the settings of the app where a job can read them when protection is weaker. Because nobody else can read the program, Linux hides them too. `esbuild`, which `tsx` leaves running, is closed in the same way. With real Docker, this works only together with `cap_drop: ALL` and `no-new-privileges` from the compose file. With a plain `docker run`, the variables of Node stayed readable for the user of the app, and the app says so.
- **No `DATABASE_URL` in the image.** It would win over a `DATABASE_URL_FILE`, and the app would begin with an empty database. A link puts the usual SQLite file on the volume instead.

**What follows from it.**

- **The image has no npm.** To run a command of the app in it, name the file: `docker run --rm IMAGE apps/server/src/job-isolation/cli.ts`.
- **`UNLISTED_IMAGE` has to be set** until there is a release (#31).
- **Another version of Debian** brings another Python, so the owner decides about it.
- **The image is tried only when something about it changes.** A change of other code that breaks it is seen at the next such change, or at the release.
