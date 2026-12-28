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
export const project = at('shop');
fs.mkdirSync(at('home/.conn'), { recursive: true });
fs.cpSync(path.join(verify, 'fixtures/shop'), project, { recursive: true });
const git = (...a) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@localhost', ...a], { cwd: project });
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'start');
fs.writeFileSync(at('home/.zshrc'), '');
fs.writeFileSync(at('home/.conn/settings.json'), JSON.stringify({
	onboarding: { done: true, step: 0, version: 1 }, tours: { off: true },
	// One of them is about what agents may do unasked, and one about being asked.
	agent: { mode: which === 'edits' ? 'bypass' : 'ask' }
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
fs.writeFileSync(at('data/User/settings.json'), JSON.stringify({ 'window.dialogStyle': 'custom' }));

const api = spawn(process.execPath, [path.join(verify, 'claude-api.mjs'), project], { cwd: tmp, env, stdio: ['ignore', fs.openSync(at('api.log'), 'w'), 'inherit'] });
export const apiPid = api.pid;
const port = await until(() => /listening (\d+)/.exec(read(at('api.log')))?.[1], 'the stand-in API');
Object.assign(env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-ant-conn-verify', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });

const sweep = () => {
	for (const pid of fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)) {
		if (read(`/proc/${pid}/environ`).includes(`HOME=${at('home')}`)) { try { process.kill(Number(pid), 'SIGKILL'); } catch { } }
	}
	fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
const keepLog = () => fs.writeFileSync(path.join(root, `.build/conn-logs/${which}-app.log`), log);
setTimeout(() => { console.log('FAIL  the run took over 75s'); keepLog(); sweep(); process.exit(1); }, 75000).unref();
let failed = 0, page, agent, log = '';
export const check = async (name, fn) => {
	const from = Date.now();
	try { const note = await fn(); console.log(`ok    ${name}${note ? `  (${note})` : ''}  ${Date.now() - from}ms`); }
	catch (e) { failed++; console.log(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`); await screen(`${which}-fail-${failed}`); }
};
export const expect = (ok, why) => { if (!ok) { throw new Error(why); } };

export const app = await _electron.launch({
	executablePath: path.join(root, 'conn/run.sh'), cwd: root, env: { ...env, CONN_APP_ROOT: connRoot }, timeout: 60000, chromiumSandbox: true,
	args: [project, '--disable-gpu', '--disable-workspace-trust', '--skip-release-notes', '--password-store=basic', `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`],
});
app.process().stdout.on('data', (d) => { log += d; }); app.process().stderr.on('data', (d) => { log += d; });
export const errors = [];
// The screen itself: a page's own screenshot is cut short by Conn's zoom, and leaves out its browser.
export const screen = async (name) => { await new Promise((r) => setTimeout(r, 400)); execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1600x1000', '-i', process.env.DISPLAY, '-frames:v', '1', path.join(shots, `${name}.png`)]); };
// Conn's view in the editor window, and the window's own size.
export const placed = () => app.evaluate(({ BrowserWindow, View, WebContentsView }) => {
	const host = BrowserWindow.getAllWindows().find((w) => /workbench/.test(w.webContents.getURL()));
	const view = host.contentView.children.find((v) => v instanceof View && !(v instanceof WebContentsView));
	const [width, height] = host.getContentSize();
	return { width, height, visible: !!view?.getVisible(), at: view?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 } };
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
export const ask = async (text) => {
	await agent.locator('#composer [contenteditable="true"]').click();
	await agent.keyboard.insertText(text);
	await agent.keyboard.press('Enter');
};

/** Conn's page, once it is up. */
export const conn = async () => {
	agent = await until(() => app.context().pages().find((w) => /build\/renderer\/index\.html/.test(w.url())), 'Conn', 30000);
	agent.on('pageerror', (e) => errors.push(e.message));
	agent.setDefaultTimeout(15000);
	await agent.waitForFunction(() => !!window.connChat);
	await agent.evaluate(() => document.querySelector('#boot')?.remove());
	await agent.locator('#composer [contenteditable="true"]').waitFor();
	return agent;
};
