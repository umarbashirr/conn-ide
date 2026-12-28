# Conn IDE

A fork of VS Code 1.151.1 that will hold both of Conn's modes: the agent view
and a full editor. Branch `conn`; upstream is `microsoft/vscode`.

    conn/build.sh          build everything needed to run from this folder
    conn/run.sh ~/project  start it

To check a build, on a hidden display and with throwaway settings:

    . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check.mjs

That one is about the editor. The others run the same way, one at a time:

| Script | About |
|---|---|
| `conn/check-agent.mjs` | Conn in the editor |
| `conn/check-windows.mjs` | Several windows |
| `conn/check-edits.mjs` | Keeping and undoing what an agent changed |
| `conn/check-inline.mjs` | Ctrl+K, and opening things from the chat |

`conn/lib.mjs` is what the agent, edits and inline ones share.

`conn/dev-env.sh` expects Node (the version in `.nvmrc`), pnpm and the X11,
libsecret and Kerberos headers in `~/.cache/conn-ide-toolchain`. On a machine
with those installed system-wide, only Node and pnpm matter.

On Linux `conn/run.sh` borrows the sandbox helper of an installed Conn, Cursor,
VS Code or Chrome, because the one in a local build is not owned by root. With
none of them installed it prints the one command that sets up its own.

## Conn in the editor

The switch in the title bar, or Ctrl+E, goes between Agent, where Conn has the
window, and Editor, where its chat is docked beside the code. It is one Conn
either way: the code of the Conn app, unchanged, from `../conn` (or
`CONN_APP_ROOT`), with its renderer built (`npx vite build` there).

- `connAgentView.ts` loads it into VS Code's main process and hands it an
  `electron` of its own, so its menu, data folder, link rules and quit do not
  reach the editor.
- `connWindow.ts` is what Conn gets for its main window: a view in an editor
  window, with a few styles that leave out what the editor already has.
- `connService.ts` says where the view goes. A view of Electron's is over
  everything the page draws, so it makes room for notifications, and a picture
  stands in for it while a menu or a dialog is open on top.

- `connEdits.ts` follows the agents' edits. It reads a file as an edit to it
  starts, from the disk and never from the chat, where Conn masks vault values.
- `connReview.ts` shows those edits with VS Code's own Keep and Undo. The agent
  has already written the file: Keep accepts that, Undo puts the old text back.
- `connRewriter.ts` and `connRewrite.ts` are Ctrl+K: one question to the CLI the
  person is signed in to, through Conn's own code for one-off questions. The
  answer is reviewed the same way, and is not saved until it is kept.
- `connPage.ts` is what we add to Conn's page: the styles, and a script that
  opens files named in the docked chat here instead of in Conn's side panel.

Not reviewed: changes made by a shell command, deletes and moves, files with
unsaved work, files outside the window's folder, and files that are binary, not
UTF-8 or over 4 MB. Reloading a window ends its review and leaves the files as
the agent wrote them.

There is one Conn for all windows, and it follows the person between them. Its
chats are in `~/.conn`, shared with the Conn app. Its vault and sign-ins are not
shared yet.

## What differs from VS Code

Kept small, so upstream merges stay easy:

| Where | What |
|---|---|
| `conn/` | Our scripts |
| `extensions/theme-conn` | Conn Dark and Conn Light, written by `conn/theme.mjs` |
| `src/vs/workbench/contrib/conn` | The switch, docked chat, review and Ctrl+K, and Conn's defaults: Copilot, telemetry and experiments off |
| `layout.ts` | A wider secondary side bar to start with |
| `product.json`, icons, watermark | Written by `conn/brand.mjs` |
| `workbench.common.main.ts`, `workbench.desktop.main.ts` | One import each |
| `src/vs/code/electron-main/conn*.ts`, `src/vs/platform/conn` | Run Conn in this process and window |
| `src/vs/code/electron-main/app.ts` | Starts that, and leaves Conn's pages to Conn's own rules |
| `i18n.resources.json` | One entry, for our strings |
| `localAgentHostService.ts` | VS Code's agent host stays off while AI features are off |
| `workbenchThemeService.ts` | The two default theme names |
| `eslint.config.js` | Our files are excused from Microsoft's copyright header, and our scripts may be JavaScript |

After an upstream merge, run `conn/brand.mjs` and `conn/theme.mjs` again.

## Not done yet

- Windows and macOS icons are still VS Code's.
- The name is "Conn IDE" and its data is in `~/.conn-ide`, apart from the Conn
  people already use. Both change with the release that moves their chats over.
