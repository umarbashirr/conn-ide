// One Conn, several editor windows: it follows the person, survives a window
// closing or reloading, makes room for notifications, and opens here even with
// another Conn running in the background.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-windows.mjs [folder for screenshots]
import { _electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const shots = path.resolve(process.argv[2] ?? path.join(root, '.build/conn-shots'));
fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-ide-windows-'));
const at = (...p) => path.join(tmp, ...p);
for (const dir of ['home/.conn', 'one', 'two']) { fs.mkdirSync(at(dir), { recursive: true }); }
fs.writeFileSync(at('one/a.txt'), 'one'); fs.writeFileSync(at('two/b.txt'), 'two');
fs.writeFileSync(at('home/.conn/settings.json'), JSON.stringify({ onboarding: { done: true, step: 0, version: 1 }, tours: { off: true } }));
let asked = 0;
const other = http.createServer((req, res) => { if (req.url === '/focus') { asked++; } res.end('{}'); });
await new Promise((r) => other.listen(0, '127.0.0.1', r));
fs.writeFileSync(at('home/.conn/routines.lock'), JSON.stringify({ background: true, url: `http://127.0.0.1:${other.address().port}`, token: 't', pid: process.pid }));

const env = { ...process.env, HOME: at('home'), CONN_APP_ROOT: process.env.CONN_APP_ROOT ?? path.join(root, '../conn') };
env.CONN_IDE_TOOLCHAIN ??= path.join(os.homedir(), '.cache/conn-ide-toolchain');
for (const k of ['ELECTRON_RUN_AS_NODE', 'WAYLAND_DISPLAY', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'CONN_CWD']) { delete env[k]; }
const sweep = () => {
	for (const pid of fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)) {
		try { if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`HOME=${tmp}`)) { process.kill(Number(pid), 'SIGKILL'); } } catch { }
	}
	fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
setTimeout(() => { console.log('FAIL  took over 85s'); sweep(); process.exit(1); }, 85000).unref();

let failed = 0;
const until = async (fn, what, ms = 15000) => {
	for (const end = Date.now() + ms; Date.now() < end;) { const got = await fn(); if (got) { return got; } await new Promise((r) => setTimeout(r, 100)); }
	throw new Error(`waited for ${what}`);
};
const screen = (name) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1600x1000', '-i', process.env.DISPLAY, '-frames:v', '1', path.join(shots, `${name}.png`)]);
const check = async (name, fn) => {
	try { await fn(); console.log(`ok    ${name}`); }
	catch (e) { failed++; console.log(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`); screen(`windows-fail-${failed}`); }
};

const app = await _electron.launch({
	executablePath: path.join(root, 'conn/run.sh'), cwd: root, env, timeout: 40000, chromiumSandbox: true,
	args: ['--new-window', at('one'), '--disable-gpu', '--disable-workspace-trust', '--password-store=basic', `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`],
});
// Which editor windows have Conn's view, shown or not, and where.
const holders = () => app.evaluate(({ BrowserWindow, View, WebContentsView }) => BrowserWindow.getAllWindows().filter((w) => /workbench/.test(w.webContents.getURL())).map((w) => {
	const view = w.contentView.children.find((v) => v instanceof View && !(v instanceof WebContentsView));
	return { title: w.getTitle(), has: !!view, visible: !!view?.getVisible(), at: view?.getBounds() };
}));
const holder = async () => (await holders()).filter((w) => w.has && w.visible).map((w) => /\b(one|two)\b/.exec(w.title)?.[0]).join();
const front = (name) => app.evaluate(({ BrowserWindow }, n) => { const w = BrowserWindow.getAllWindows().find((w) => new RegExp(`\\b${n}\\b`).test(w.getTitle()) && /workbench/.test(w.webContents.getURL())); w.show(); w.focus(); w.webContents.focus(); }, name);
const conns = () => app.context().pages().filter((p) => /build\/renderer\/index\.html/.test(p.url()));

const one = await app.firstWindow();
one.setDefaultTimeout(15000);
await one.locator('.explorer-folders-view .monaco-list-row', { hasText: 'a.txt' }).waitFor({ timeout: 40000 });
let conn;
await check('Conn opens here, with another Conn in the background', async () => {
	await until(async () => await holder() === 'one', 'Conn in the first window', 25000);
	conn = await until(() => conns()[0], 'its page');
	await conn.waitForFunction(() => !!window.connChat);
	await conn.evaluate(() => document.querySelector('#boot')?.remove());
	if (asked) { throw new Error('the other Conn was brought forward'); }
});
await check('it makes room for a notification', async () => {
	const before = (await holders())[0].at.height;
	// A notification of the workbench's own, put up as its parts draw one.
	await one.evaluate(() => {
		const box = document.createElement('div'); box.className = 'notification-toast-container'; box.id = 'check-toast';
		box.style.cssText = 'position:absolute;right:12px;bottom:40px;width:380px;height:90px;background:#444;z-index:3000';
		document.querySelector('.monaco-workbench').append(box);
	});
	await until(async () => { const [w] = await holders(); return w.visible && w.at.height < before - 60; }, 'it to get shorter');
	await one.evaluate(() => document.querySelector('#check-toast').remove());
	await until(async () => (await holders())[0].at.height === before, 'its height back');
});
let two;
await check('it follows to a second window, with its folder', async () => {
	const opened = app.waitForEvent('window', { predicate: (p) => /workbench/.test(p.url()), timeout: 30000 }).catch(() => undefined);
	execFileSync(path.join(root, 'conn/run.sh'), ['--new-window', at('two'), `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`], { env, timeout: 25000, stdio: 'ignore' });
	two = await opened ?? await until(() => app.context().pages().find((p) => /workbench/.test(p.url()) && p !== one), 'the window');
	await two.locator('.explorer-folders-view .monaco-list-row', { hasText: 'b.txt' }).waitFor({ timeout: 30000 });
	await front('two');
	await until(async () => await holder() === 'two', 'Conn in the second window');
	await until(() => conn.evaluate((dir) => window.conn.project.info().then((i) => i.cwd === dir || i.dir === dir || i.focused === dir), at('two')), 'its folder in Conn');
	if (conns().length !== 1) { throw new Error(`there are ${conns().length} of it`); }
});
await check('and back to the first', async () => {
	await front('one');
	await until(async () => await holder() === 'one', 'Conn in the first window');
	await front('two');
	await until(async () => await holder() === 'two', 'Conn in the second again');
});
screen('windows-two');
await check('it outlives the window it is in', async () => {
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /\btwo\b/.test(w.getTitle())).close());
	await until(async () => (await holders()).length === 1, 'the window to close');
	await front('one');
	await until(async () => await holder() === 'one', 'Conn in the window left');
	if (!await conn.evaluate(() => !!window.connChat)) { throw new Error('its page is gone'); }
});
await check('Agent mode is remembered over a reload', async () => {
	await one.locator('.conn-switch button', { hasText: 'Agent' }).click();
	await until(async () => (await holders())[0].at.x === 0, 'Agent mode');
	await one.waitForTimeout(1500); // for the choice to be stored
	await one.reload();
	await one.locator('.conn-switch button[aria-checked=true]', { hasText: 'Agent' }).waitFor({ timeout: 30000 });
	await until(async () => { const [w] = await holders(); return w.visible && w.at.x === 0; }, 'Conn over the reloaded window');
});
await check('closing the last window ends it', async () => {
	const child = app.process();
	await app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows().find((w) => /workbench/.test(w.webContents.getURL())).close(), 50); });
	await until(() => child.exitCode !== null || child.signalCode !== null, 'the app to end');
});
try { app.process().kill('SIGKILL'); } catch { }
other.close();
sweep();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
