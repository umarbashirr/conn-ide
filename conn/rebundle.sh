#!/usr/bin/env bash
# Puts the editor's code as it is now into the app conn/package.sh made before. For trying and timing a change in the
# app as people have it. An app to give away is made by conn/package.sh.
#   conn/rebundle.sh            everything, in four minutes
#   conn/rebundle.sh mainImpl vs/workbench/workbench.desktop.main    only these, in seconds, in English only
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
. conn/dev-env.sh
app=.build/conn-app/app/resources/app/out
[[ -d $app ]] || { echo "run conn/package.sh --dir first" >&2; exit 1; }
# esbuild keeps to this rather than to what is there.
export GOMAXPROCS="${GOMAXPROCS:-4}" GOMEMLIMIT="${GOMEMLIMIT:-3500MiB}" GOGC="${GOGC:-40}"
out=out-vscode-min args=(--nls) script=build/next/index.ts
if (( $# )); then
	out=.build/rebundle args=() script=build/next/index.some.ts
	trap 'rm -f build/next/index.some.ts' EXIT
	only=" $* " node -e '
		const fs = require("fs"), only = JSON.stringify(process.env.only.trim().split(/ +/));
		const text = fs.readFileSync("build/next/index.ts", "utf8").replace(/(= get(?:Bootstrap)?EntryPointsForTarget\(target\))/g, `$1.filter((name) => ${only}.includes(name))`).replace("if (doMinify && target === \x27desktop\x27) {", "if (fs.existsSync(path.join(outDirPath, `${desktopWorkbenchEntryPoint}.js`))) {");
		fs.writeFileSync("build/next/index.some.ts", text);'
fi
systemd-run --user --scope -q -p "MemoryMax=${CONN_BUILD_MEMORY:-8G}" -p MemorySwapMax=0 nice -n 10 node "$script" bundle --out "$out" --target desktop --minify --mangle-privates "${args[@]}" >.build/conn-logs/rebundle.log 2>&1 || { tail -20 .build/conn-logs/rebundle.log; exit 1; }
if (( $# )); then
	for name in "$@"; do cp --remove-destination "$out/$name.js" "$app/$name.js"; [[ ! -f $out/$name.css ]] || cp --remove-destination "$out/$name.css" "$app/$name.css"; done
else
	rsync -a --exclude='*.map' "$out/" "$app/"
fi
# The app compares some of its files with these, and says it is corrupt when one differs.
node -e '
	const fs = require("fs"), { createHash } = require("crypto"), [out, file] = process.argv.slice(1);
	const product = JSON.parse(fs.readFileSync(file, "utf8"));
	for (const name of Object.keys(product.checksums ?? {})) { product.checksums[name] = createHash("sha256").update(fs.readFileSync(`${out}/${name}`)).digest("base64").replace(/=+$/, ""); }
	fs.writeFileSync(`${file}.tmp`, JSON.stringify(product, null, "\t")); fs.renameSync(`${file}.tmp`, file);' "$app" "$app/../product.json"
