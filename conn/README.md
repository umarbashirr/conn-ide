# Conn IDE

A fork of VS Code 1.151.1 with Conn in it: the agent window, which is all of
Conn as it always was, and editor windows, each with a chat beside the code.
Branch `conn`; upstream is `microsoft/vscode`.

    conn/build.sh          build everything needed to run from this folder
    conn/run.sh ~/project  start it

To check a build, on a hidden display and with throwaway settings:

    . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check.mjs

That one is about the editor. The others run the same way, one at a time. With `CONN_BUILT` set to the app
`conn/package.sh` made (`.build/conn-app/app/conn`) they check that, which starts far sooner. Run `check.mjs` on it
before every release, because installing extensions follows stricter rules there than from source. An app that is not
installed has no sandbox helper of its own, so for that one delete `chrome-sandbox` from a copy, set `CONN_BUILT` to the
copy's `conn.real` and `CHROME_DEVEL_SANDBOX` to `/opt/conn/chrome-sandbox`.

| Script | About |
|---|---|
| `conn/check-agent.mjs` | The chat beside the code, and the agent window |
| `conn/check-browser.mjs` | The agent beside the code in the editor's browser. With `CONN_AGENT=codex`, Codex |
| `conn/check-chats.mjs` | The chats beside the code, each in a tab, and that they come back with the window |
| `conn/check-reopen.mjs` | The chats that were open are there after Conn quits and starts again |
| `conn/check-settings.mjs` | The tab with Conn's settings: agents, models, tools |
| `conn/check-windows.mjs` | Which windows there are: starting, closing, coming back |
| `conn/check-edits.mjs` | Keeping and undoing what an agent changed |
| `conn/check-inline.mjs` | Ctrl+K, and opening things from the chat |
| `conn/check-code.mjs` | Ctrl+L, which puts selected lines in the chat |

To time it, use the app as people get it, not `conn/run.sh`, which loads thousands of loose files. `conn/bench.mjs`
times the start, and with `--idle` what the app costs at rest. Two apps with a comma between take turns.
`conn/rebundle.sh mainImpl` puts a change to the main process into that app in seconds.

`conn/lib.mjs` is what the agent, edits and inline ones share.

`conn/dev-env.sh` expects Node (the version in `.nvmrc`), pnpm and the X11,
libsecret and Kerberos headers in `~/.cache/conn-ide-toolchain`. On a machine
with those installed system-wide, only Node and pnpm matter.

On Linux `conn/run.sh` borrows the sandbox helper of an installed Conn, Cursor,
VS Code or Chrome, because the one in a local build is not owned by root. With
none of them installed it prints the one command that sets up its own.

## Two kinds of window

The switch in either window, or Ctrl+E, goes to the other: Agent is Conn's own
window, Editor is the one for the folder Conn is on. Both can be open. Started
with nothing named, the app opens the windows there were; the first time, that
is the agent window.

It is one Conn behind both: the code of the Conn app, unchanged, from `../conn`
(or `CONN_APP_ROOT`), with its renderer built (`npx vite build` there).

- `connAgentView.ts` loads it into VS Code's main process and hands it an
  `electron` of its own, so its menu, data folder, link rules and quit do not
  reach the editor. Conn's window is a real one. It is hidden rather than closed
  while an editor is open, because the agents run only while it is there.
- `connPanel.ts` is the chat in an editor window: a second page of Conn's, with
  its own storage and its own chats, on that window's folder. Conn knows of one
  page only, so `connAgentView.ts` asks on the others' behalf, and sends what
  comes back to the page whose chat it is about. A chat runs in one window at a
  time, the one it was last written in.
- `connPage.ts` is what we add to those pages. In the agent window that is the
  switch. In a panel it is the styles that leave only the chat, with no
  teammates, and put the mode and the model inside its box; and a script that opens files, links, changes and commands in the
  editor.
- `connService.ts` says where the chat goes. A view of Electron's is over
  everything the page draws, so it makes room for notifications, and a picture
  stands in for it while a menu or a dialog is open on top.
- `connColors.ts` turns the editor's theme into the colors Conn's pages are drawn
  with: surfaces, text, buttons, links, code and the terminal. The chat and the
  agent window both take them, and keep them while no editor is open. With Conn
  Dark and Conn Light the pages have their own. Anything new we draw has to come
  from the theme too; `conn/check-theme.mjs` picks six and compares.
- `connEdits.ts` follows the agents' edits. It reads a file as an edit to it
  starts, from the disk and never from the chat, where Conn masks vault values.
- `connReview.ts` shows those edits with VS Code's own Keep and Undo. The agent
  has already written the file: Keep accepts that, Undo puts the old text back.
- `connRewriter.ts` and `connRewrite.ts` are Ctrl+K: one question to the CLI the
  person is signed in to, through Conn's own code for one-off questions. The
  answer is reviewed the same way, and is not saved until it is kept.

Not reviewed: changes made by a shell command, deletes and moves, files with
unsaved work, files outside the window's folder, and files that are binary, not
UTF-8 or over 4 MB. Reloading a window ends its review and leaves the files as
the agent wrote them.

Closing an editor window stops the chats of its panel; they are saved, and in the
list. A page an agent opens from a panel's chat is not shown there: go on with
the chat in the agent window to see it.

## What differs from VS Code

Kept small, so upstream merges stay easy:

| Where | What |
|---|---|
| `conn/` | Our scripts |
| `extensions/theme-conn` | Conn Dark and Conn Light, written by `conn/theme.mjs` |
| `src/vs/workbench/contrib/conn` | The switch, the chat beside the code, review and Ctrl+K, and Conn's defaults: Copilot, telemetry and experiments off |
| `layout.ts` | A wider secondary side bar to start with |
| `product.json`, icons, watermark | Written by `conn/brand.mjs` |
| `workbench.common.main.ts`, `workbench.desktop.main.ts` | One import each |
| `src/vs/code/electron-main/conn*.ts`, `src/vs/platform/conn` | Run Conn in this process |
| `src/vs/code/electron-main/app.ts` | Starts that, opens the windows there were, and leaves Conn's pages to Conn's own rules |
| `lifecycleMainService.ts`, `launchMainService.ts` | The agent window keeps the app running, and comes forward when it is started again |
| `views.ts`, `viewContainerModel.ts` | A view container's title can change, for the chat's name on its tab |
| `paneCompositeBar.ts`, `auxiliaryBarActions.ts` | The chat's tab has an icon and its name, and the button that hides the side bar looks like a side bar |
| `i18n.resources.json` | One entry, for our strings |
| `localAgentHostService.ts` | VS Code's agent host stays off while AI features are off |
| `workbenchThemeService.ts` | The two default theme names |
| `eslint.config.js` | Our files are excused from Microsoft's copyright header, and our scripts may be JavaScript |

After an upstream merge, run `conn/brand.mjs` and `conn/theme.mjs` again.

## Releases

The installers are built by `.github/workflows/release.yml` of the
[Conn repo](https://github.com/umarbashirr/Conn), from the commit of this one
that its `.github/editor-commit` names, on GitHub's Linux, Windows and macOS
machines. `conn/package.mjs` makes them there as it does here. Then
`conn/check-app.mjs` runs on a clean machine of each: the release before is
installed and used, the new one is installed over it, and its windows, terminals,
agents and browser have to work. Actions are off in this repo, so that VS Code's
own workflows stay out of it.

`conn/pictures.mjs` takes the pictures and the film frames of useconn.dev, with
the made-up project in `conn/nordlys`. The checks in `lib.mjs` take
`CONN_PROJECT` for another project, `CONN_ARGS` for more arguments and
`CONN_LIMIT` for more seconds.

## Not done yet

- The macOS app is not signed by Apple, so a person has to allow it once.
- There is no build for Windows or Linux on ARM, or for Macs with Intel.
