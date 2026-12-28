# Source this before building:  . conn/dev-env.sh
# Puts the pinned Node and the X11, libsecret and Kerberos headers on the path
# from a private folder, so a build needs no root and changes nothing system-wide.
_t="${CONN_IDE_TOOLCHAIN:-$HOME/.cache/conn-ide-toolchain}"
_s="$_t/sysroot"
_node="$(cat "$(dirname "${BASH_SOURCE[0]:-$0}")/../.nvmrc")"
export PATH="$_t/bin:$_t/node/node-v$_node-linux-x64/bin:$PATH"
if [ -d "$_s" ]; then
  export CPATH="$_s/usr/include:$_s/usr/include/x86_64-linux-gnu${CPATH:+:$CPATH}"
  export LIBRARY_PATH="$_s/usr/lib/x86_64-linux-gnu${LIBRARY_PATH:+:$LIBRARY_PATH}"
fi
# Built-in extensions Conn runs without: Copilot, and VS Code's own test
# extensions, one of which registers a pretend chat agent.
export VSCODE_SKIP_BUILTIN_EXTENSIONS=GitHub.copilot-chat,vscode.vscode-api-tests,vscode.vscode-colorize-tests,vscode.vscode-colorize-perf-tests,vscode.vscode-test-resolver
unset _t _s _node
