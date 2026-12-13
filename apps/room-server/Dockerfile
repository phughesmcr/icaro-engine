# Game-room image: one apps/room-server/game_server.ts room per container (step 2 of
# "Plan: rooms on Cloudflare Containers" in docs/archive/always-on-hosting.md).
#
# Build from the repository root, so the root .dockerignore applies:
#   docker build -f apps/room-server/Dockerfile -t icaro-room .
# Arguments after the image name go to game_server.ts (see apps/room-server/README.md).
#
# Only the allowlist below is copied from the build context, which holds no
# pak at all: registered and rerelease data (hipnotic/, rogue/, rerelease/,
# id1/, mg1/, ...) must never reach an image or a registry. The game data is
# LibreQuake, fetched at build time by the first stage (tools/fetch_data.js:
# the release pinned in src/platform/librequake_release.ts, SHA-256 checked, so the build needs
# network access) and only its two id1 paks, loose maps and licence texts are
# copied into the final stage. Don't COPY more and then delete files in a later
# RUN: earlier layers keep them. tools/check_container_image.sh (CI) fails if
# the build context holds any .pak, or the image holds any but LibreQuake's two
# or lacks its licence texts.

# Deno as pinned in .tool-versions; bump both together
# (tests/deno_version_pin_test.ts checks it). The digest pins the
# multi-arch index (amd64 and arm64).
FROM denoland/deno:debian-2.9.9@sha256:e67caa938875cd44bfa65eb1eca61b5a3f8468da63180d0bdbec293523af3458 AS data

# Stage 1: fetch LibreQuake into the game data folder, ICARO_DATA
# (src/platform/deno/data_dir.ts). The task's network access is limited to GitHub; zip.js
# comes from the import map (pinned in deno.lock).
WORKDIR /fetch
ENV ICARO_DATA=/fetch/data
# npm packages are import-map specifiers in deno.json, recorded in deno.lock.
COPY deno.json deno.lock ./
COPY src/ src/
COPY apps/room-server/deno.json apps/room-server/
COPY tools/fetch_data.js tools/
RUN deno task --frozen-lockfile fetch-data

FROM denoland/deno:debian-2.9.9@sha256:e67caa938875cd44bfa65eb1eca61b5a3f8468da63180d0bdbec293523af3458

WORKDIR /app

# The game data folder: only LibreQuake's files below are in it.
ENV ICARO_DATA=/app/data

# The allowlist. apps/room-server/game_server.ts has no three imports. deno.lock is
# what --frozen-lockfile checks.
COPY deno.json deno.lock ./
COPY apps/room-server/ apps/room-server/
COPY src/ src/
# LibreQuake's id1: both paks (pak1.pak holds gfx/pop.lmp, without which the
# engine refuses a modified game), the loose maps (lqdm1 to lqdm13, with
# their .lit files) and the licence texts, which the BSD 3-clause licence
# asks a redistribution to carry (docs/copying, BSD 3-clause;
# misc-docs/copying, GPL-2; readme-important-licence-info, which file covers what). All come from
# the SHA-256-checked zip, stored lower-cased as the browser stores them. Not
# the release zip, music, other docs or configs.
COPY --from=data /fetch/data/librequake/id1/pak0.pak /fetch/data/librequake/id1/pak1.pak data/librequake/id1/
COPY --from=data /fetch/data/librequake/id1/maps/ data/librequake/id1/maps/
COPY --from=data /fetch/data/librequake/id1/docs/copying /fetch/data/librequake/id1/docs/readme-important-licence-info data/librequake/id1/docs/
COPY --from=data /fetch/data/librequake/id1/docs/misc-docs/copying data/librequake/id1/docs/misc-docs/

# The base image's unprivileged user (DENO_DIR=/deno-dir/ is theirs). The
# cache step compiles the server's TypeScript now rather than at room start,
# and --frozen-lockfile refuses a resolution that drifts from deno.lock.
# --node-modules-dir=none: nodeModulesDir is auto, this user cannot create
# /app/node_modules, and the server does not import Vite or Playwright.
USER deno
RUN deno cache --node-modules-dir=none --frozen-lockfile apps/room-server/game_server.ts

# WebTransport (UDP) defaults to 4433; CMD puts -wsport (TCP, off by
# default) on the same port.
EXPOSE 4433/udp 4433/tcp

# tini (from the base image) forwards signals and reaps. Permissions follow
# what room_process_manager.ts gives a room, widened to any port because the
# port is a run-time argument: listen on any port of the wildcard and
# loopback addresses (no outbound hosts), read the data folder and /certs
# (mount the TLS cert and key there; never bake them into the image), and read
# ICARO_DATA from the environment. --no-prompt makes
# a missing permission an error instead of a prompt under `docker run -it`.
# Run-time arguments are appended, so a later -pak overrides this one. They
# replace CMD, the default room: start, WebSocket on 0.0.0.0:4433 (the only
# way in from outside the container while -wshost defaults to loopback).
ENTRYPOINT ["/tini", "--", "deno", "run", "--node-modules-dir=none", "--no-prompt", "--frozen-lockfile", "--unstable-net", \
	"--allow-net=0.0.0.0,[::],127.0.0.1", \
	"--allow-read=/app/data,/certs", "--allow-env=ICARO_DATA", \
	"apps/room-server/game_server.ts", "-pak", "/app/data/librequake/id1/pak0.pak"]
CMD ["-map", "start", "-cert", "/certs/cert.pem", "-key", "/certs/key.pem", \
	"-wsport", "4433", "-wshost", "0.0.0.0"]
