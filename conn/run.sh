#!/usr/bin/env bash
# Starts Conn IDE from this folder:  conn/run.sh [folder] [any VS Code option]
set -euo pipefail
here="$(dirname "$(readlink -f "$0")")/.."
. "$here/conn/dev-env.sh"
# The launcher moves to its own folder, so a relative path has to be settled here.
args=(); for a in "$@"; do if [[ $a != -* && -e $a ]]; then args+=("$(readlink -f "$a")"); else args+=("$a"); fi; done
export VSCODE_SKIP_PRELAUNCH=1
# Set when this is started from a terminal inside another Electron app.
unset ELECTRON_RUN_AS_NODE

# Chromium keeps web pages in a sandbox, and on Ubuntu that takes a small helper owned by root. The one
# in this build belongs to you, so Chromium would stop at once. An installed app's helper does the same
# job, but Chromium only looks for it when there is no copy next to the program.
usable() { [[ -u $1 && $(stat -c %u "$1") == 0 ]]; }
own="$here/.build/electron/chrome-sandbox"
if [[ $(uname) == Linux ]] && ! usable "$own"; then
	helper=
	for f in /opt/conn/chrome-sandbox /usr/share/cursor/chrome-sandbox /usr/share/code/chrome-sandbox /opt/google/chrome/chrome-sandbox; do
		if usable "$f"; then helper=$f; break; fi
	done
	if [[ -n $helper ]]; then
		if [[ -e $own ]]; then mv "$own" "$own.unused"; fi
		export CHROME_DEVEL_SANDBOX="$helper"
	else
		if [[ ! -e $own && -e $own.unused ]]; then mv "$own.unused" "$own"; fi
		echo "Conn IDE needs its sandbox helper set up once. Run this, then start it again:" >&2
		echo "  sudo chown root:root '$(readlink -f "$own")' && sudo chmod 4755 '$(readlink -f "$own")'" >&2
		exit 1
	fi
fi
exec "$here/scripts/code.sh" "${args[@]}"
