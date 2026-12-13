#!/bin/sh
# Stand-in for `deno run ... game_server.ts` used by apps/lobby/tests/room_process_manager_test.js.
# Ignores the deno flags and writes a status line every 0.1s, as the game
# loop does: the first is the readiness room_process_manager.ts waits for,
# and the player count comes from FAKE_ROOM_PLAYERS_FILE (0 if unset). Exits shortly after SIGTERM, or when stdin closes.
# Records its arguments to FAKE_ROOM_ARGS_FILE (if set), one per line.
[ -n "$FAKE_ROOM_ARGS_FILE" ] && printf '%s\n' "$@" > "$FAKE_ROOM_ARGS_FILE"
nonce=""
while [ $# -gt 0 ]; do
	if [ "$1" = "-statusnonce" ]; then nonce="$2"; shift; fi
	shift
done
trap 'sleep 0.3; exit 0' TERM
echo "@@ICARO_STATUS $nonce {\"players\":0,\"active\":true}"
# Parent watch: exit when stdin reaches EOF. (A background job's stdin is
# /dev/null unless redirected explicitly, hence fd 3.)
exec 3<&0
( cat <&3 > /dev/null; kill $$ 2>/dev/null ) &
while true; do
	players=0
	if [ -n "$FAKE_ROOM_PLAYERS_FILE" ] && [ -f "$FAKE_ROOM_PLAYERS_FILE" ]; then
		players=$(cat "$FAKE_ROOM_PLAYERS_FILE")
	fi
	echo "@@ICARO_STATUS $nonce {\"players\":$players,\"active\":true}"
	sleep 0.1
done
