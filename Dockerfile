# Unlisted in one image: the server, the web app, and the pinned release of the removal tool with the
# Python that runs it. How to use it is in docs/install.md. docker/smoke-test.sh tries it.
#
# It needs Docker 25 or newer: an older one does not know the --start-interval of the health check.

# The digest decides which image this is; the version is for readers. It has to stay on Debian 13
# (trixie), whose Python is 3.13: the owner decides about another one. Alpine Linux does not work,
# because the sandbox of the jobs needs glibc (docs/architecture/decisions/0009-job-sandbox.md).
FROM node:22.24.0-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS base
WORKDIR /app

# Only the lists of packages. So after a change of the code alone, nothing is installed again.
FROM base AS lists
COPY . /source
RUN mkdir /lists \
  && cd /source \
  && find . -name package.json -exec cp --parents --target-directory=/lists {} + \
  && cp package-lock.json /lists

# No package may run a program of its own while it is installed. None that the app needs has to: they
# come with ready-made files for the usual systems.
FROM base AS web
COPY --from=lists /lists ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build -w @unlisted/web

FROM base AS packages
COPY --from=lists /lists ./
RUN npm ci --ignore-scripts --no-audit --no-fund --omit=dev --workspace @unlisted/server

# The release that upstream.lock.json names, unchanged. pip refuses a file with another hash, and runs
# nothing of it. The app compares the files with pip's own list before each job, so that list stays.
FROM packages AS upstream
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates python3-pip
COPY upstream.lock.json ./
COPY packages packages
RUN node --import tsx packages/upstream-adapter/src/install/cli.ts requirement > /requirement.txt \
  && python3 -I -m pip install --require-hashes --only-binary :all: --no-deps --no-compile \
    --no-cache-dir --root-user-action ignore --target /opt/unlisted/upstream -r /requirement.txt

# In the same folders as in the repository, because the app finds some files by their place.
FROM packages AS app
COPY package.json upstream.lock.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY apps/server apps/server
COPY packages packages
COPY --from=web /app/apps/web/dist apps/web/dist
COPY --from=upstream /opt/unlisted /opt/unlisted
# The database is at ./data/unlisted.db if nothing else is set. This puts it on the volume. It is no
# DATABASE_URL, because that would win over a DATABASE_URL_FILE, and the app would begin with a new, empty
# database without a word.
#
# tsx starts esbuild and leaves it running, with all the variables of the app. So a job must not be able to
# read that program either: see the last stage, about Node.
RUN rm -rf packages/testing packages/repo-automation node_modules/@unlisted/testing \
  && ln -s /data data \
  && chmod -R u=rwX,go=rX /app /opt/unlisted \
  && chmod 0711 node_modules/@esbuild/*/bin/esbuild

FROM base
# - A job must not be able to read the program of Node. Linux then also hides the variables and the memory
#   of the app from it, which matters where the system cannot limit files (JOB_ISOLATION=weaker). It needs
#   the "cap_drop: ALL" of docker-compose.yml too: with the rights that a plain "docker run" gives, Linux
#   does not hide them, and the app then refuses to start (START-31).
# - Nothing here needs npm and yarn any more.
# - A new volume takes over the owner and the rights of /data. There is no VOLUME line on purpose: with
#   one, Docker makes a volume without a name when somebody forgets theirs. The app would start, and look
#   newly installed after the next update. Without it, the app refuses to start (START-30).
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates python3 \
  && rm -rf /var/lib/apt/lists/* \
  && /usr/bin/python3 -I -c 'import sys; sys.exit(sys.version_info[:2] != (3, 13))' \
  && rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/docker-entrypoint.sh \
  && chown root:root /usr/local/bin/node \
  && chmod 0711 /usr/local/bin/node \
  && install -d -o 1000 -g 1000 -m 0700 /data
COPY --from=app /opt/unlisted /opt/unlisted
COPY --from=app /app /app

# UNLISTED_CONTAINER is no setting: it tells the app that it runs in here. Without a cache, tsx leaves no
# code in /tmp, where the app's user could change it.
ENV NODE_ENV=production \
  UNLISTED_CONTAINER=1 \
  DATA_ROOT=/data \
  TSX_DISABLE_CACHE=1
USER 1000:1000
EXPOSE 3000

# The check itself waits 3 seconds for an answer. The rest is for Node to start on a slow computer.
HEALTHCHECK --interval=30s --timeout=10s --start-period=5m --start-interval=2s --retries=3 \
  CMD ["node", "--disable-warning=ExperimentalWarning", "apps/server/src/health-check.ts"]

# Node itself, without a shell or an init in front of it, which would keep the settings of the app where a
# job may be able to read them.
ENTRYPOINT ["node", "--import", "tsx"]
CMD ["apps/server/src/main.ts"]
