// What the checks with an agent in them share: the built app with a throwaway
// HOME and project, and the Claude Code CLI talking to the stand-in API from the
// Conn repo, so no account is used.
import { _electron } from 'playwright-core';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const connRoot = process.env.CONN_APP_ROOT ?? path.join(root, '../conn');
const verify = path.join(connRoot, '.claude/skills/verify');
const shots = path.resolve(process.argv[2] ?? path.join(root, '.build/conn-shots'));
const which = path.basename(process.argv[1], '.mjs').replace('check-', '');
fs.mkdirSync(shots, { recursive: true });
fs.mkdirSync(path.join(root, '.build/conn-logs'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `conn-ide-${which}-`));
export const at = (...p) => path.join(tmp, ...p);
export const project = at(path.basename(process.env.CONN_PROJECT ?? 'shop'));
fs.mkdirSync(at('home/.conn'), { recursive: true });
fs.cpSync(process.env.CONN_PROJECT ?? path.join(verify, 'fixtures/shop'), project, { recursive: true });
// One of them is about a folder with something in it that would run.
if (which === 'trust') { fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { ["shop'[tools](https://example.com)"]: { command: 'true', args: ['--one'] } } })); }
const git = (...a) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@localhost', ...a], { cwd: project });
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'start');
fs.writeFileSync(at('home/.zshrc'), '');
fs.writeFileSync(at('home/.conn/settings.json'), JSON.stringify({
	onboarding: { done: true, step: 0, version: 1 }, tours: { off: true },
	// One of them is about what agents may do unasked, and one about being asked.
	agent: { mode: which === 'edits' ? 'bypass' : 'ask', ...(process.env.CONN_AGENT && { provider: process.env.CONN_AGENT }) }
}));

export const env = { ...process.env, HOME: at('home') };
if (!env.VSCODE_SKIP_BUILTIN_EXTENSIONS) { console.error('Source conn/dev-env.sh first.'); process.exit(2); }
env.CONN_IDE_TOOLCHAIN ??= path.join(os.homedir(), '.cache/conn-ide-toolchain');
for (const k of Object.keys(env)) { if (/^(CLAUDE|ANTHROPIC|ELECTRON_RUN_AS_NODE$|WAYLAND_DISPLAY$|XDG_CONFIG_HOME$|XDG_RUNTIME_DIR$|DBUS_SESSION_BUS_ADDRESS$)/.test(k)) { delete env[k]; } }

export const until = async (fn, what, ms = 20000) => {
	for (const end = Date.now() + ms; ;) {
		const got = await fn();
		if (got) { return got; }
		if (Date.now() > end) { throw new Error(`waited ${ms}ms for ${what}`); }
		await new Promise((r) => setTimeout(r, 100));
	}
};
export const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

// Dialogs in the page rather than the desktop's, which nothing here can click.
fs.mkdirSync(at('data/User'), { recursive: true });
fs.writeFileSync(at('data/User/settings.json'), JSON.stringify({ 'window.dialogStyle': 'custom', ...(process.env.CONN_THEME && { 'workbench.colorTheme': process.env.CONN_THEME }) }));

const api = spawn(process.execPath, [path.join(verify, 'claude-api.mjs'), project], { cwd: tmp, env, stdio: ['ignore', fs.openSync(at('api.log'), 'w'), 'inherit'] });
export const apiPid = api.pid;
const port = await until(() => /listening (\d+)/.exec(read(at('api.log')))?.[1], 'the stand-in API');
Object.assign(env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-ant-conn-verify', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });

// CONN_AGENT=codex: the same with Codex, whose stand-in is another.
export const codex = process.env.CONN_AGENT === 'codex';
if (codex) {
	const theirs = spawn(process.execPath, [path.join(connRoot, 'scripts/fake-responses-api.mjs'), at('codex.jsonl')], { cwd: tmp, env, stdio: ['ignore', fs.openSync(at('codex.log'), 'w'), 'inherit'] });
	theirs.unref();
	const port = await until(() => /port (\d+)/.exec(read(at('codex.log')))?.[1], 'the stand-in for Codex');
	fs.mkdirSync(at('home/.codex'));
	fs.writeFileSync(at('home/.codex/config.toml'), `model_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n[features]\nplugins = false\n`);
}

const sweep = () => {
	for (const pid of fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)) {
		if (read(`/proc/${pid}/environ`).includes(`HOME=${at('home')}`)) { try { process.kill(Number(pid), 'SIGKILL'); } catch { } }
	}
	fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
const keepLog = () => fs.writeFileSync(path.join(root, `.build/conn-logs/${which}-app.log`), log);
const limit = Number(process.env.CONN_LIMIT ?? 75);
setTimeout(() => { console.log(`FAIL  the run took over ${limit}s`); keepLog(); sweep(); process.exit(1); }, limit * 1000).unref();
let failed = 0, page, agent, log = '';
export const check = async (name, fn) => {
	const from = Date.now();
	try { const note = await fn(); console.log(`ok    ${name}${note ? `  (${note})` : ''}  ${Date.now() - from}ms`); }
	catch (e) { failed++; console.log(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`); await screen(`${which}-fail-${failed}`); }
};
export const expect = (ok, why) => { if (!ok) { throw new Error(why); } };

export const app = await _electron.launch({
	executablePath: process.env.CONN_BUILT ?? path.join(root, 'conn/run.sh'), cwd: root, env: { ...env, ...(!process.env.CONN_BUILT && { CONN_APP_ROOT: connRoot }) }, timeout: 60000, chromiumSandbox: true,
	args: [project, '--disable-gpu', ...(which === 'trust' ? [] : ['--disable-workspace-trust']), '--skip-release-notes', '--password-store=basic', `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`, ...(process.env.CONN_ARGS?.split(' ') ?? [])],
});
app.process().stdout.on('data', (d) => { log += d; }); app.process().stderr.on('data', (d) => { log += d; });
export const errors = [];
// The screen itself: a page's own screenshot is cut short by Conn's zoom, and leaves out its browser.
export const screen = async (name) => { await new Promise((r) => setTimeout(r, 400)); execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1600x1000', '-i', process.env.DISPLAY, '-frames:v', '1', path.join(shots, `${name}.png`)]); };
// The chat's view in the editor window, or the one of the settings, and the window's own size.
export const placed = (what = 'chat') => app.evaluate(({ BrowserWindow }, what) => {
	const host = BrowserWindow.getAllWindows().find((w) => /workbench/.test(w.webContents.getURL()));
	const view = host.contentView.children.find((v) => v.webContents?.getURL().includes(`build/renderer/index.html?${what}`));
	const [width, height] = host.getContentSize();
	return { width, height, made: !!view, visible: !!view?.getVisible(), at: view?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 } };
}, what);
// Whether the agent window shows, and has the keyboard.
export const agentWindow = () => app.evaluate(({ BrowserWindow }) => {
	const w = BrowserWindow.getAllWindows().find((w) => /build\/renderer\/index\.html/.test(w.webContents.getURL()));
	return { made: !!w, visible: !!w?.isVisible(), focused: !!w?.isFocused() };
});

/** Runs the checks, then ends everything they started. */
export async function run(checks) {
	try {
		page = await app.firstWindow();
		page.setDefaultTimeout(15000);
		page.on('pageerror', (e) => errors.push(e.stack ?? e.message)); page.on('console', (m) => { if (m.type() === 'error') { log += `[page] ${m.text()}\n`; } });
		await checks(page);
	} catch (e) { failed++; console.log(`FAIL  ${e.message}`); console.log(errors.slice(0, 3).join('\n')); for (const f of fs.globSync(at('data/logs/*/window1/renderer.log'))) { console.log(read(f).split('\n').filter((l) => /error/i.test(l) || /^\s+at /.test(l)).slice(0, 14).join('\n')); } await screen(`${which}-fail`); }
	finally {
		await Promise.race([app.close().catch(() => { }), new Promise((r) => setTimeout(r, 5000))]);
		try { app.process().kill('SIGKILL'); } catch { }
		api.kill();
		keepLog();
	}
	sweep();
	console.log(failed ? `${failed} failed` : 'all passed');
	process.exit(failed ? 1 : 0);
}

/** Runs a command of the editor's from its palette. */
export const command = async (text) => {
	await page.bringToFront();
	await page.keyboard.press('Control+Shift+P');
	const box = page.locator('.quick-input-widget input').first();
	await box.waitFor(); await box.fill(`>${text}`);
	await page.locator('.quick-input-list .monaco-list-row', { hasText: text }).first().waitFor();
	await page.keyboard.press('Enter');
};
/** Says something in Conn's chat. Lines of the stand-in API's script are done. */
export const ask = async (text, at = agent) => {
	await at.locator('#composer [contenteditable="true"]').click();
	await at.keyboard.insertText(text);
	await at.keyboard.press('Enter');
};

/** Presses a key as a keyboard does, in the page of Conn's whose `connIde` has this. Playwright's own do not reach the editor. */
export const press = (has, keyCode, modifiers) => app.evaluate(async ({ webContents }, { has, keyCode, modifiers }) => {
	for (const contents of webContents.getAllWebContents().filter((c) => /build\/renderer\/index\.html/.test(c.getURL()))) {
		if (await contents.executeJavaScript(`!!window.connIde.${has}`)) { contents.focus(); contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); }
	}
}, { has, keyCode, modifiers });

const connPage = async (has, what) => {
	const found = await until(async () => {
		for (const p of app.context().pages().filter((p) => /build\/renderer\/index\.html/.test(p.url()))) {
			if (await p.evaluate((has) => !!window.connChat && !!window.connIde?.[has], has).catch(() => false)) { return p; }
		}
	}, what, 30000);
	found.on('pageerror', (e) => errors.push(e.message));
	found.setDefaultTimeout(15000);
	return found;
};
/** The page of the chat beside the code, once it is up. `ask` is for this one. */
export const conn = async () => {
	agent = await connPage('chat', 'the chat');
	await agent.locator('#composer [contenteditable="true"]').waitFor();
	return agent;
};
/** The page of the tab with Conn's settings. */
export const settingsPage = () => connPage('command', 'the settings');
/** The page of the agent window. */
export const whole = async () => {
	const page = await connPage('toEditor', 'the agent window');
	await page.evaluate(() => document.querySelector('#boot')?.remove());
	return page;
};
