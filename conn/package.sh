#!/usr/bin/env bash
# Builds the app people install, from this folder and ../conn:
#   conn/package.sh          the installers, in .build/conn-app/installers
#   conn/package.sh --dir    only the app itself, in .build/conn-app/app
# The build is held to 8 GB of memory, so that a small computer loses the build
# and not the session it runs in. CONN_BUILD_MEMORY=12G allows it more.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
. conn/dev-env.sh
logs=.build/conn-logs; mkdir -p "$logs"
held=()
if systemd-run --user --scope -q true 2>/dev/null; then held=(systemd-run --user --scope -q -p "MemoryMax=${CONN_BUILD_MEMORY:-8G}" -p MemorySwapMax=0); fi
export GOMAXPROCS="${GOMAXPROCS:-4}" GOMEMLIMIT="${GOMEMLIMIT:-3500MiB}" GOGC="${GOGC:-40}"
echo "building the editor (about 4 minutes, log in $logs/package.log)"
"${held[@]}" nice -n 10 pnpm run gulp vscode-linux-x64-min >"$logs/package.log" 2>&1 || { tail -20 "$logs/package.log"; exit 1; }
echo "putting Conn in"
"${held[@]}" nice -n 10 node conn/package.mjs "$@"
