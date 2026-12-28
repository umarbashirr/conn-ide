#!/usr/bin/env bash
# Builds Conn IDE to run from this folder. The four parts do not depend on each
# other, so they run together; each one's output is in .build/conn-logs.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
. conn/dev-env.sh
logs=.build/conn-logs; mkdir -p "$logs"

declare -A pids
part() { local name=$1; shift; nice -n 10 "$@" >"$logs/$name.log" 2>&1 & pids[$name]=$!; }
part client pnpm run transpile-client
# Not `compile`: that also builds the Copilot extension, which Conn leaves out.
part extensions pnpm run gulp copy-codicons transpile-extensions compile-extension-media
part electron pnpm run electron
part builtins pnpm run download-builtin-extensions

failed=0
for name in "${!pids[@]}"; do
  if wait "${pids[$name]}"; then echo "ok      $name"; else echo "FAILED  $name (see $logs/$name.log)"; failed=1; fi
done
exit $failed
