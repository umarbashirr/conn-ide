// The app people install, on Linux, Windows and macOS: that it takes over from
// the Conn before it, and that its two windows, its terminals, its agents and
// its browser work. GitHub's machines run it on every release:
//   node conn/check-app.mjs old <conn 0.34's program>   leaves things in its folder
//   node conn/check-app.mjs new <this one's program> [folder for pictures]
// It uses the real home folder, so it runs only where that is nobody's: on CI,
// or with HOME set to an empty one:
//   mkdir -p /tmp/conn-home; HOME=/tmp/conn-home CONN_CHECK_HOME=1 xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-app.mjs new .build/conn-app/app/conn
// `claude` has to be on the PATH. It talks to the stand-in API of the Conn repo, and no account is used.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// Playwright has every page believe it has the focus. On macOS Electron 43 dies of that when such a page goes to another
// site (blink::InspectorEmulationAgent::disable), which nobody has who is not testing.
if (process.platform === 'darwin') {
	const file = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')), 'lib/coreBundle.js');
	const was = fs.readFileSync(file, 'utf8'), now = was.replace(/("Emulation\.setFocusEmulationEnabled", \{ enabled: )true/, '$1false');
	if (now === was && !/setFocusEmulationEnabled", \{ enabled: false/.test(was)) { throw new Error('Playwright gives pages the focus in another way now.'); }
	fs.writeFileSync(file, now);
}
const { _electron } = await import('playwright-core');

const [which, program, pictures = 'conn-shots'] = process.argv.slice(2);
if (!process.env.CI && !process.env.CONN_CHECK_HOME) { console.error('This writes to the home folder. See the top of the file.'); process.exit(2); }
const { platform } = process;
const root = path.resolve(import.meta.dirname, '..');
const connRoot = process.env.CONN_APP_ROOT ?? path.join(root, '../conn');
const at = (...p) => path.join(os.homedir(), 'conn-check', ...p);
const shop = at('shop');
const shots = path.resolve(pictures);
fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(shop, { recursive: true }); fs.mkdirSync(path.join(os.homedir(), '.conn'), { recursive: true });
if (which === 'old' || !fs.existsSync(path.join(shop, 'a.txt'))) {
	fs.writeFileSync(path.join(os.homedir(), '.conn/settings.json'), JSON.stringify({ onboarding: { done: true, step: 0, version: 1 }, agent: { mode: 'ask' } }));
	fs.writeFileSync(path.join(shop, 'a.txt'), 'hello\n');
	const git = (...a) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@localhost', ...a], { cwd: shop });
	git('init', '-q'); git('add', '.'); git('commit', '-qm', 'start');
}

const env = { ...process.env, CONN_CWD: shop };
// The one before is started on nothing, so that it is the agent window that
// comes: the chat beside the code keeps its own storage.
if (which === 'old') { delete env.CONN_CWD; }
for (const k of Object.keys(env)) { if (/^(CLAUDE|ANTHROPIC|CONN_(BRIDGE|TOKEN|MCP|APP$)|ELECTRON_RUN_AS_NODE$|WAYLAND_DISPLAY$|XDG_CONFIG_HOME$|XDG_RUNTIME_DIR$|DBUS_SESSION_BUS_ADDRESS$)/.test(k)) { delete env[k]; } }
let failed = 0;
const picture = (name) => {
	const file = path.join(shots, `${platform}-${name}.png`);
	if (platform === 'darwin') { spawnSync('screencapture', ['-x', file]); }
	else if (platform === 'win32') { spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`]); }
	else { spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1600x1000', '-i', process.env.DISPLAY, '-frames:v', '1', file]); }
};
const check = async (name, fn) => {
	const from = Date.now();
	try { const note = await fn(); console.log(`ok    ${name}${note ? `  (${note})` : ''}  ${Date.now() - from}ms`); return true; }
	catch (e) { failed++; console.log(`FAIL  ${name}: ${String(e.message ?? e).split('\n').slice(0, 3).join(' | ')}`); picture(`fail-${failed}`); }
};
const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) { throw new Error(`${what} is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); } };
const until = async (fn, what, ms = 30000) => {
	for (const end = Date.now() + ms; Date.now() < end;) { const got = await fn(); if (got) { return got; } await new Promise((r) => setTimeout(r, 150)); }
	throw new Error(`waited ${ms}ms for ${what}`);
};
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

// The keychain of a build machine asks someone for a password, so not that one.
const flags = platform === 'darwin' ? ['--use-mock-keychain'] : platform === 'linux' ? ['--password-store=basic', ...(process.env.CI ? [] : ['--disable-gpu'])] : [];
let log = '';
const launch = async () => {
	const app = await _electron.launch({ executablePath: path.resolve(program), args: flags, env, cwd: shop, timeout: 60000, chromiumSandbox: true });
	for (const out of ['stdout', 'stderr']) { app.process()[out].on('data', (d) => { log += d; }); }
	return app;
};
const start = async () => {
	const app = await launch();
	const agent = await until(() => app.context().pages().find((p) => /build[\\/]renderer[\\/]index\.html$/.test(p.url())), 'the agent window', 60000);
	agent.setDefaultTimeout(20000);
	await agent.waitForFunction(() => !!window.connChat, null, { timeout: 60000 });
	return { app, agent };
};
const stop = async (app) => { await Promise.race([app.close().catch(() => { }), new Promise((r) => setTimeout(r, 8000))]); try { app.process().kill('SIGKILL'); } catch { } };
// A hidden Linux screen has no keyring to seal the vault with. check-upgrade.mjs brings one.
const sealed = platform !== 'linux';
const has = async (agent) => ({
	vault: sealed && await agent.evaluate(async () => { const list = await window.conn.vault.list(); return (list.entries ?? list).map((e) => e.name); }),
	stored: await agent.evaluate(() => localStorage.getItem('check')),
});
const kept = { vault: sealed && ['Shop key'], stored: 'kept' };

if (which === 'old') {
	await check('the Conn before this one leaves things in its folder', async () => {
		const { app, agent } = await start();
		const saved = await agent.evaluate((sealed) => { localStorage.setItem('check', 'kept'); return sealed ? window.conn.vault.save({ name: 'Shop key', secret: 'made-up-value' }) : {}; }, sealed);
		if (saved.error) { throw new Error(saved.error); }
		same(await has(agent), kept, 'what it has');
		await app.evaluate(({ session }) => session.defaultSession.flushStorageData()); await new Promise((r) => setTimeout(r, 1000));
		fs.writeFileSync(at('folder.txt'), await app.evaluate(({ app }) => app.getPath('userData')));
		await stop(app);
	});
	process.exit(failed ? 1 : 0);
}

const site = http.createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end('<title>Shop</title><h1>Shop front</h1>'); });
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const api = spawn(process.execPath, [path.join(connRoot, '.claude/skills/verify/claude-api.mjs'), shop], { cwd: at(), env, stdio: ['ignore', fs.openSync(at('api.log'), 'w'), 'inherit'] });
Object.assign(env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${await until(() => /listening (\d+)/.exec(read(at('api.log')))?.[1], 'the stand-in API')}`, ANTHROPIC_API_KEY: 'sk-ant-conn-verify', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
setTimeout(() => { console.log('FAIL  the run took over 6 minutes'); picture('fail-late'); fs.writeFileSync(path.join(shots, `${platform}-app.log`), log); process.exit(1); }, 360000).unref();

const ask = async (page, text) => { await page.locator('#composer [contenteditable="true"]').click(); await page.keyboard.insertText(text); await page.keyboard.press('Enter'); };
let app, agent, page;
const mod = platform === 'darwin' ? 'Meta' : 'Control';
const runs = async (at, where, file) => {
	// What is typed before the shell is there gets lost, and nothing in the page says when it is.
	await until(async () => { await at.locator(where).first().focus(); await at.keyboard.type(`echo ran > ${file}\r`); await new Promise((r) => setTimeout(r, 1500)); return !!read(path.join(shop, file)).trim(); }, 'the command', 40000);
	// PowerShell 5 writes UTF-16.
	if (!/^ran\s*$/.test(read(path.join(shop, file)).replace(/[^\x20-\x7e\n]/g, ''))) { throw new Error(`it wrote ${JSON.stringify(read(path.join(shop, file)))}`); }
};
const conns = (query) => (p) => /renderer[\\/]index\.html/.test(p.url()) && (new URL(p.url()).search.startsWith(query));
const editorOf = (name) => async () => { for (const p of app.context().pages().filter((p) => p.url().startsWith('vscode-file:'))) { if (await p.locator('.explorer-folders-view .monaco-list-row', { hasText: name }).count().catch(() => 0)) { return p; } } };
const command = (...args) => {
	const dir = path.dirname(path.resolve(program));
	const [file, ...first] = platform === 'win32' ? ['cmd.exe', '/c', path.join(dir, 'bin', 'conn.cmd')] : platform === 'darwin' ? [path.join(dir, '../Resources/app/bin/code')] : [path.resolve(program), path.join(dir, 'resources/app.asar.unpacked/cli/conn.js')];
	const cli = { ...env, ...(platform === 'linux' && { ELECTRON_RUN_AS_NODE: '1' }) }; delete cli.CONN_CWD;
	execFileSync(file, [...first, ...args], { env: cli, timeout: 30000 });
};
// Something in the folder that would run, so that it is asked about.
fs.writeFileSync(path.join(shop, '.mcp.json'), JSON.stringify({ mcpServers: { shop: { command: 'true' } } }));
await check('named a folder, it starts as an editor on that', async () => {
	const from = Date.now();
	app = await launch();
	page = await until(editorOf('a.txt'), 'the editor', 90000);
	page.setDefaultTimeout(20000);
	return `${Date.now() - from}ms`;
});
if (page) {
	const question = page.locator('.monaco-dialog-box');
	await check('it asks in the middle of the window whether the folder is trusted, and Conn knows', async () => {
		await question.getByText('Do you trust the files in shop?').waitFor({ timeout: 60000 });
		await page.waitForTimeout(500); picture('trust');
		await question.locator('.monaco-button', { hasText: 'Trust Folder' }).click();
		await until(() => read(path.join(os.homedir(), '.conn/trusted-folders.json')).includes('shop'), 'Conn to know', 15000);
	});
	await check('a terminal of the editor\'s runs, with no second question', async () => {
		await page.bringToFront(); await page.keyboard.press('Control+Backquote');
		await page.locator('.xterm-helper-textarea').first().waitFor({ state: 'attached' });
		await runs(page, '.xterm-helper-textarea', 'ran-editor.txt');
	});
	await check('an agent beside the code edits a file, once allowed', async () => {
		const chat = await until(() => app.context().pages().find(conns('?chat')), 'the chat beside the code', 60000);
		chat.setDefaultTimeout(30000);
		await ask(chat, 'edit a.txt: hello => goodbye ;; say: Said goodbye.');
		await chat.locator('button', { hasText: /^Allow/ }).first().click();
		await chat.getByText('Said goodbye.', { exact: true }).last().waitFor({ timeout: 60000 });
		same(read(path.join(shop, 'a.txt')).trim(), 'goodbye', 'the file');
		await page.locator('.statusbar-item', { hasText: 'to review' }).waitFor();
	});
	await page.waitForTimeout(500); picture('editor');
	await check('the `conn` command opens a file in it, and another folder beside it', async () => {
		fs.writeFileSync(path.join(shop, 'b.txt'), 'opened\n');
		command(path.join(shop, 'b.txt'));
		await page.locator('.tab', { hasText: 'b.txt' }).waitFor();
		fs.mkdirSync(at('other'), { recursive: true }); fs.writeFileSync(at('other/c.txt'), 'other\n');
		command(at('other'));
		await until(editorOf('c.txt'), 'the other folder');
	});
	await check('its switch goes to the agent window, on the same folder', async () => {
		await page.bringToFront(); await page.locator('.conn-switch button', { hasText: 'Agent' }).click();
		agent = await until(() => app.context().pages().find(conns('')) && app.context().pages().filter(conns('')).find((p) => !new URL(p.url()).search), 'the agent window', 60000);
		agent.setDefaultTimeout(20000);
		await agent.waitForFunction(() => !!window.connChat, null, { timeout: 60000 });
		await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible() && /renderer.index\.html$/.test(w.webContents.getURL()))), 'it to show');
		await agent.locator('#composer', { hasText: /./ }).waitFor();
		same(path.basename((await agent.evaluate(() => window.conn.project.info())).focused).toLowerCase(), 'shop', 'its folder');
	});
}
if (agent) {
	if (fs.existsSync(at('folder.txt'))) {
		await check('it has what the Conn before it left', async () => {
			same((await app.evaluate(({ app }) => app.getPath('userData'))).toLowerCase(), read(at('folder.txt')).toLowerCase(), 'its folder');
			same(await has(agent), kept, 'what it has');
		});
	}
	await check('it says it is Conn, and which one', async () => {
		same(await app.evaluate(({ app }) => app.getName()), 'conn', 'its name');
		same((await agent.evaluate(() => window.conn.updates.info())).app?.current, JSON.parse(read(path.join(connRoot, 'package.json'))).version, 'the version');
	});
	await check('a terminal of the agent window\'s runs', async () => {
		await agent.bringToFront(); await agent.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => { });
		await agent.keyboard.press('Control+Shift+T');
		await runs(agent, '#terms .xterm-helper-textarea', 'ran-agent.txt');
	});
	await check('an agent there runs a command, and opens a page in the browser', async () => {
		const url = `http://127.0.0.1:${site.address().port}/`;
		await ask(agent, `bash: echo ran > ran-bash.txt ;; tool mcp__preview__browser_navigate {"url":"${url}"} ;; say: Both done.`);
		const done = agent.getByText('Both done.', { exact: true }).last();
		await until(async () => {
			const allow = agent.locator('button', { hasText: /^Allow/ }).first();
			if (await allow.isVisible().catch(() => false)) { await allow.click({ timeout: 2000 }).catch(() => { }); }
			return done.isVisible().catch(() => false);
		}, 'its answer', 60000).catch(async (e) => {
			const pages = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => `${w.getURL().slice(-60)}${w.isLoading() ? ' (loading)' : ''}`));
			console.log(`      the chat says: ${JSON.stringify((await agent.locator('section#agent').innerText()).slice(-700))}\n      the pages are: ${pages.join(', ')}`);
			throw e;
		});
		same(read(path.join(shop, 'ran-bash.txt')).trim(), 'ran', 'what the command wrote');
		same(await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL() === url)?.getTitle(), url), 'Shop', 'the page\'s title');
	});
	await agent.waitForTimeout(500); picture('agent');
	await check('every page of its own was let in', async () => { const refused = log.split('\n').find((line) => /Refused to load resource|is only for the Conn window/.test(line)); if (refused) { throw new Error(refused.slice(0, 200)); } });
}
if (app) { await stop(app); }
api.kill(); site.close();
fs.writeFileSync(path.join(shots, `${platform}-app.log`), log);
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
