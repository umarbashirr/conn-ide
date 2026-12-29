// The agent window and several editor windows: each editor has a chat of its own,
// on its own folder, and they start, close and come back in every order. Also
// with another Conn running in the background.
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

const program = process.env.CONN_BUILT ?? path.join(root, 'conn/run.sh');
const env = { ...process.env, HOME: at('home'), ...(!process.env.CONN_BUILT && { CONN_APP_ROOT: process.env.CONN_APP_ROOT ?? path.join(root, '../conn') }) };
env.CONN_IDE_TOOLCHAIN ??= path.join(os.homedir(), '.cache/conn-ide-toolchain');
for (const k of ['ELECTRON_RUN_AS_NODE', 'WAYLAND_DISPLAY', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'CONN_CWD']) { delete env[k]; }
const sweep = () => {
	for (const pid of fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)) {
		try { if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`HOME=${tmp}`)) { process.kill(Number(pid), 'SIGKILL'); } } catch { }
	}
	fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
setTimeout(() => { console.log('FAIL  took over 170s'); sweep(); process.exit(1); }, 170000).unref();

let failed = 0;
const until = async (fn, what, ms = 15000) => {
	let why = ''; // an app that is starting cannot be asked yet
	for (const end = Date.now() + ms; Date.now() < end;) { const got = await Promise.resolve().then(fn).catch((e) => { why = `, last: ${e.message}`; }); if (got) { return got; } await new Promise((r) => setTimeout(r, 100)); }
	throw new Error(`waited for ${what}${why}`);
};
const screen = (name) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1600x1000', '-i', process.env.DISPLAY, '-frames:v', '1', path.join(shots, `${name}.png`)]);
const check = async (name, fn) => {
	try { await fn(); console.log(`ok    ${name}`); }
	catch (e) { failed++; console.log(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`); screen(`windows-fail-${failed}`); }
};

const launch = (...args) => _electron.launch({
	executablePath: program, cwd: root, env, timeout: 40000, chromiumSandbox: true,
	args: [...args, '--disable-gpu', '--disable-workspace-trust', '--password-store=basic', `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`],
});
let app;
// The windows on show: `agent`, and each editor by its folder with where its chat is.
const windows = () => app.evaluate(({ BrowserWindow }) => {
	const conns = /build\/renderer\/index\.html/, all = BrowserWindow.getAllWindows();
	const editors = all.filter((w) => /workbench/.test(w.webContents.getURL())).map((w) => {
		const view = w.contentView.children.find((v) => conns.test(v.webContents?.getURL()));
		return { name: /\b(one|two)\b/.exec(w.getTitle())?.[0] ?? '', focused: w.isFocused(), chat: view?.getVisible() ? view.getBounds() : null };
	});
	const agent = all.find((w) => conns.test(w.webContents.getURL()));
	return { agent: !!agent?.isVisible(), focused: !!agent?.isFocused(), editors };
});
const editor = async (name) => (await windows()).editors.find((e) => e.name === name);
const open = async () => { const w = await windows(); return [...(w.agent ? ['agent'] : []), ...w.editors.map((e) => e.name || 'empty').sort()].join(' '); };
const inMain = (fn, arg) => app.evaluate(fn, arg);
const closeEditor = (name) => inMain(({ BrowserWindow }, n) => { setTimeout(() => BrowserWindow.getAllWindows().find((w) => /workbench/.test(w.webContents.getURL()) && new RegExp(`\\b${n}\\b`).test(w.getTitle())).close(), 50); }, name);
const conns = () => app.context().pages().filter((p) => /build\/renderer\/index\.html/.test(p.url()));
const chatOn = (name) => until(async () => {
	for (const p of conns()) {
		if (await p.evaluate(async (dir) => !!window.connIde?.chat && !!window.connChat && (await window.conn.project.info()).focused === dir, at(name)).catch(() => false)) { return p; }
	}
}, `the chat on ${name}`, 25000);
const agentPage = () => until(async () => { for (const p of conns()) { if (await p.evaluate(() => !!window.connIde?.toEditor).catch(() => false)) { return p; } } }, 'the agent window\'s page', 25000);
const ended = async (does) => { const child = app.process(); await does(); await until(() => child.exitCode !== null || child.signalCode !== null, 'the app to end'); };
const drafted = (page) => page.locator('#composer [contenteditable="true"]').innerText();

await check('started with nothing named, it is the agent window', async () => {
	app = await launch();
	const page = await agentPage();
	await until(async () => await open() === 'agent', 'that one window');
	if (asked) { throw new Error('the other Conn was brought forward'); }
	await page.evaluate(() => document.querySelector('#boot')?.remove());
	await page.getByRole('button', { name: 'Keep restricted' }).click(); // run from here, it is on this repo, and asks about it
});
await check('its switch opens an editor', async () => {
	await (await agentPage()).locator('#conn-ide-switch button', { hasText: 'Editor' }).click();
	await until(async () => /^agent \w+$/.test(await open()), 'an editor beside it', 25000);
});
await check('quitting ends it, and both are there the next time', async () => {
	await (await until(() => app.context().pages().find((p) => /workbench/.test(p.url())), 'the editor')).locator('.monaco-workbench').waitFor();
	await new Promise((r) => setTimeout(r, 1500)); // for the windows to be written down
	await ended(() => inMain(({ app }) => { setTimeout(() => app.quit(), 50); }));
	app = await launch();
	await until(async () => /^agent \w+$/.test(await open()), 'both windows', 25000);
	await ended(() => inMain(({ app }) => { setTimeout(() => app.quit(), 50); }));
});

let one, two;
await check('started on a folder, it is an editor with a chat on that', async () => {
	app = await launch('--new-window', at('one'));
	one = await until(() => app.context().pages().find((p) => /workbench/.test(p.url())), 'the editor');
	one.setDefaultTimeout(15000);
	await one.locator('.explorer-folders-view .monaco-list-row', { hasText: 'a.txt' }).waitFor({ timeout: 40000 });
	const chat = await chatOn('one');
	await until(async () => (await editor('one'))?.chat, 'the chat to show');
	await chat.locator('#composer [contenteditable="true"]').click(); await chat.keyboard.type('draft one');
	if (await open() !== 'one') { throw new Error(`there is ${await open()}`); }
});
await check('the chat makes room for a notification', async () => {
	const before = (await editor('one')).chat.height;
	// A notification of the workbench's own, put up as its parts draw one.
	await one.evaluate(() => {
		const box = document.createElement('div'); box.className = 'notification-toast-container'; box.id = 'check-toast';
		box.style.cssText = 'position:absolute;right:12px;bottom:40px;width:380px;height:90px;background:#444;z-index:3000';
		document.querySelector('.monaco-workbench').append(box);
	});
	await until(async () => { const { chat } = await editor('one'); return chat && chat.height < before - 60; }, 'it to get shorter');
	await one.evaluate(() => document.querySelector('#check-toast').remove());
	await until(async () => (await editor('one')).chat?.height === before, 'its height back');
});
const again = (...args) => execFileSync(program, [...args, `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`], { env, timeout: 25000, stdio: 'ignore' });
await check('a second editor has a chat of its own, on its folder', async () => {
	again('--new-window', at('two'));
	two = await until(async () => { for (const p of app.context().pages().filter((p) => /workbench/.test(p.url()) && p !== one)) { return p; } }, 'the window');
	await two.locator('.explorer-folders-view .monaco-list-row', { hasText: 'b.txt' }).waitFor({ timeout: 30000 });
	const chat = await chatOn('two');
	await until(async () => (await editor('two')).chat && (await editor('one')).chat, 'both chats to show');
	if (/draft/.test(await drafted(chat))) { throw new Error('it has the other one\'s text'); }
	if (!/draft one/.test(await drafted(await chatOn('one')))) { throw new Error('the first lost its text'); }
});
screen('windows-two');
await check('started again with nothing named, a window comes forward', async () => {
	again();
	await new Promise((r) => setTimeout(r, 800));
	if (await open() !== 'one two') { throw new Error(`there is ${await open()}`); }
});
await check('the agent window goes to the editor of its folder', async () => {
	await one.locator('.conn-switch button', { hasText: 'Agent' }).click();
	const page = await agentPage();
	await until(async () => await open() === 'agent one two', 'the agent window');
	await page.evaluate(() => document.querySelector('#boot')?.remove());
	await page.evaluate((dir) => window.conn.project.focus(dir), at('two'));
	await page.locator('#conn-ide-switch button', { hasText: 'Editor' }).click();
	await until(async () => (await editor('two')).focused, 'the second editor');
	await page.evaluate((dir) => window.conn.project.focus(dir), at('one'));
	await page.locator('#conn-ide-switch button', { hasText: 'Editor' }).click();
	await until(async () => (await editor('one')).focused, 'the first editor');
	await chatOn('one'); await chatOn('two'); // and the chats are where they were
});
await check('an editor closes, and the rest stay', async () => {
	await closeEditor('two');
	await until(async () => await open() === 'agent one', 'it to close');
	await chatOn('one');
	if (conns().length !== 2) { throw new Error(`there are ${conns().length} pages of Conn's`); }
});
await check('the chat stays over a reload of the editor', async () => {
	await one.reload();
	await one.locator('.explorer-folders-view .monaco-list-row', { hasText: 'a.txt' }).waitFor({ timeout: 30000 });
	await until(async () => (await editor('one')).chat, 'the chat');
	if (!/draft one/.test(await drafted(await chatOn('one')))) { throw new Error('its text is gone'); }
});
await check('the agent window outlives the last editor, and closing it ends the app', async () => {
	await closeEditor('one');
	await until(async () => await open() === 'agent', 'the editor to close');
	await new Promise((r) => setTimeout(r, 1000));
	const page = await agentPage();
	await ended(() => page.locator('#window-controls button[title=Close]').click().catch(() => { }));
});
await check('a message for the agent window\'s page is not lost while that waits for the chat', async () => {
	app = await launch('--new-window', at('one'));
	await until(async () => (await editor('one'))?.chat, 'the chat', 40000);
	const taken = await inMain(({ BrowserWindow, ipcMain }) => new Promise((done) => {
		const agent = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL());
		if (!agent) { done('its page was there already'); return; }
		ipcMain.once('agent:phoneTurnTaken', (_event, { id }) => done(id));
		agent.webContents.send('agent:phoneTurn', { id: 'check', chat: 'none' });
		setTimeout(() => done('nothing in 8 s, as long as Conn waits'), 8000);
	}));
	if (taken !== 'check') { throw new Error(taken); }
});
await check('an editor whose agent window was never opened ends it too', async () => {
	await chatOn('one');
	await ended(() => closeEditor('one'));
});
try { app.process().kill('SIGKILL'); } catch { }
other.close();
sweep();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
