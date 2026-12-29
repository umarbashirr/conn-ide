// The packaged app (conn/package.mjs) taking over from the Conn before it:
// today's Conn from ../conn puts things in its data folder, the new one starts
// on that folder, and then today's again, for someone who goes back. All made
// up, in a throwaway HOME with a keyring of its own.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-upgrade.mjs
import { _electron } from 'playwright-core';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const connRoot = process.env.CONN_APP_ROOT ?? path.join(root, '../conn');
const built = process.env.CONN_BUILT ?? path.join(root, '.build/conn-app/app/conn');
if (!fs.existsSync(built)) { console.error(`No packaged app at ${built}: run conn/package.mjs --dir first.`); process.exit(2); }

if (!process.env.CONN_CHECK_TMP) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-ide-upgrade-'));
	for (const dir of ['home/.conn', 'run', 'shop']) { fs.mkdirSync(path.join(tmp, dir), { recursive: true, mode: 0o700 }); }
	const env = { PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY ?? '', LANG: 'C.UTF-8', SHELL: '/bin/sh', HOME: path.join(tmp, 'home'), XDG_RUNTIME_DIR: path.join(tmp, 'run'), CONN_CHECK_TMP: tmp };
	const { status } = spawnSync('dbus-run-session', ['--', 'sh', '-c', 'printf x | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1; exec "$0" "$@"', process.execPath, ...process.argv.slice(1)], { env, stdio: ['ignore', 'inherit', process.env.CONN_CHECK_LOUD ? 'inherit' : 'ignore'], timeout: 100000, killSignal: 'SIGKILL' });
	for (const pid of fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid))) {
		try { if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`CONN_CHECK_TMP=${tmp}`)) { process.kill(Number(pid), 'SIGKILL'); } } catch { }
	}
	fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	process.exit(status ?? 1);
}

const tmp = process.env.CONN_CHECK_TMP;
const at = (...p) => path.join(tmp, ...p);
const shots = path.join(root, '.build/conn-shots'); fs.mkdirSync(shots, { recursive: true });
fs.writeFileSync(at('home/.conn/settings.json'), JSON.stringify({ onboarding: { done: true, step: 0, version: 1 }, tours: { off: true } }));
fs.writeFileSync(at('shop/a.txt'), 'hello');
const SECRET = 'made-up-value';
const data = at('home/.config/conn');
const cli = path.join(path.dirname(built), 'resources/app.asar.unpacked/cli/conn.js');

let failed = 0;
const check = async (name, fn) => {
	const from = Date.now();
	try { const note = await fn(); console.log(`ok    ${name}${note ? `  (${note})` : ''}  ${Date.now() - from}ms`); }
	catch (e) { failed++; console.log(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`); spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1600x1000', '-i', process.env.DISPLAY, '-frames:v', '1', path.join(shots, `upgrade-fail-${failed}.png`)]); }
};
const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) { throw new Error(`${what} is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); } };
const until = async (fn, what, ms = 25000) => {
	for (const end = Date.now() + ms; Date.now() < end;) { const got = await fn(); if (got) { return got; } await new Promise((r) => setTimeout(r, 100)); }
	throw new Error(`waited for ${what}`);
};
const flags = ['--no-sandbox', '--disable-gpu', '--password-store=gnome-libsecret'];
const start = async (executablePath, args, folder = {}) => {
	const app = await _electron.launch({ executablePath, args: [...args, ...flags], env: { ...process.env, ...folder }, cwd: at('home'), timeout: 30000 });
	const agent = await until(() => app.context().pages().find((p) => /build\/renderer\/index\.html/.test(p.url())), 'Conn');
	agent.setDefaultTimeout(15000);
	await agent.waitForFunction(() => !!window.connChat);
	return { app, agent };
};
const stop = async (app) => { await Promise.race([app.close().catch(() => { }), new Promise((r) => setTimeout(r, 6000))]); try { app.process().kill('SIGKILL'); } catch { } };
// What a person has: a browser sign-in, a vault entry, something the window stored.
const has = async ({ app, agent }) => ({
	cookie: await app.evaluate(async ({ session }) => (await session.fromPartition('persist:conn-0123456789abcdef').cookies.get({ name: 'sid' }))[0]?.value),
	vault: await agent.evaluate(async () => { const list = await window.conn.vault.list(); return (list.entries ?? list).map((e) => e.name); }),
	secret: await app.evaluate(({ safeStorage }, sealed) => { try { return safeStorage.decryptString(Buffer.from(sealed, 'base64')); } catch (e) { return e.message; } }, JSON.parse(fs.readFileSync(path.join(data, 'vault', fs.readdirSync(path.join(data, 'vault')).find((n) => /^[0-9a-f-]{20,}$/.test(n)), 'credential.json'), 'utf8')).sealed),
	stored: await agent.evaluate(() => localStorage.getItem('check')),
	folder: await app.evaluate(({ app }) => app.getPath('userData')),
});
const all = { cookie: 'signed-in', vault: ['Shop key'], secret: SECRET, stored: 'kept', folder: data };

const oldElectron = path.join(connRoot, 'node_modules/electron/dist/electron');
await check('today\'s Conn puts things in its folder', async () => {
	const old = await start(oldElectron, [connRoot], { CONN_CWD: at('shop') });
	await old.app.evaluate(async ({ session }) => { const s = session.fromPartition('persist:conn-0123456789abcdef'); await s.cookies.set({ url: 'https://shop.example', name: 'sid', value: 'signed-in', secure: true, expirationDate: Date.now() / 1000 + 1e6 }); await s.cookies.flushStore(); });
	const saved = await old.agent.evaluate((secret) => { localStorage.setItem('check', 'kept'); return window.conn.vault.save({ name: 'Shop key', secret }); }, SECRET);
	if (saved.error) { throw new Error(saved.error); }
	await old.app.evaluate(({ session }) => session.defaultSession.flushStorageData()); await new Promise((r) => setTimeout(r, 500));
	same(await has(old), all, 'what it has');
	await stop(old.app);
});

let now;
await check('the new Conn starts on the same folder, with the agent window as today', async () => { now = await start(built, []); });
if (now) {
	await check('sign-ins, vault and what the window stored are all there', async () => same(await has(now), all, 'what it has'));
	let page;
	await check('its switch opens the editor, on the folder Conn was on', async () => {
		await now.agent.locator('#conn-ide-switch button', { hasText: 'Editor' }).click();
		page = await until(() => now.app.context().pages().find((p) => p.url().startsWith('vscode-file:')), 'the editor');
		page.setDefaultTimeout(15000);
		await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'a.txt' }).waitFor();
	});
	await check('it says it is Conn', async () => {
		const about = await now.app.evaluate(({ app }) => app.getName()); same(about, 'conn', 'its name');
		const title = await page.title(); if (!/\bConn\b/.test(title)) { throw new Error(title); }
	});
	await check('it knows its version, for updates', async () => {
		const want = JSON.parse(fs.readFileSync(path.join(connRoot, 'package.json'), 'utf8')).version;
		same((await now.agent.evaluate(() => window.conn.updates.info())).app?.current ?? null, want, 'the version');
	});
	await check('a terminal of the editor\'s runs', async () => {
		await page.bringToFront(); await page.keyboard.press('Control+Backquote');
		await page.locator('.monaco-dialog-box .monaco-button', { hasText: 'Trust Folder' }).click();
		await page.locator('.xterm-helper-textarea').first().waitFor({ state: 'attached' });
		// What is typed before the shell is there gets lost, and nothing in the page says when it is.
		await until(async () => {
			await page.locator('.xterm-helper-textarea').first().focus(); await page.keyboard.type(`echo ran > ${at('ran.txt')}\n`); await new Promise((r) => setTimeout(r, 700));
			return fs.existsSync(at('ran.txt')) && fs.readFileSync(at('ran.txt'), 'utf8') === 'ran\n';
		}, 'the command', 10000);
	});
	spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1600x1000', '-i', process.env.DISPLAY, '-frames:v', '1', path.join(shots, 'upgrade-new.png')]);
	await check('the `conn` command opens a file in it', async () => {
		execFileSync(built, [cli, at('shop/a.txt')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 15000 });
		await page.locator('.tab', { hasText: 'a.txt' }).waitFor();
	});
	// In the background, for routines: closing the windows leaves Conn running, and starting it again brings one back.
	const shown = () => now.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible() && /^vscode-file:|build\/renderer\/index\.html/.test(w.webContents.getURL())).length);
	await check('with background mode on, it runs on when its windows close', async () => {
		await now.agent.evaluate(() => window.conn.settings.set({ routines: { background: true } })); await new Promise((r) => setTimeout(r, 500));
		same(await shown(), 2, 'the number of windows');
		await now.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible() && /^vscode-file:|build\/renderer\/index\.html/.test(w.webContents.getURL())).forEach((w) => w.close()));
		await until(async () => await shown() === 0, 'the windows to close', 10000); await new Promise((r) => setTimeout(r, 2500));
		same(await shown(), 0, 'the number of windows');
	});
	await check('`conn <folder>` brings a window back', async () => {
		execFileSync(built, [cli, at('shop')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 15000 });
		await until(async () => await shown() === 1, 'a window', 15000);
	});
	await stop(now.app);
}
await check('today\'s Conn still works on it afterwards', async () => { const old = await start(oldElectron, [connRoot], { CONN_CWD: at('shop') }); same(await has(old), all, 'what it has'); await stop(old.app); });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
