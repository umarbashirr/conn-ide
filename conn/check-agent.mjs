// Opens Conn's agent view inside the built app and takes a real Claude Code turn
// in it, on a hidden display with a throwaway HOME. The CLI talks to the stand-in
// API from the Conn repo, so no account is used.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-agent.mjs [folder for screenshots]
import { _electron } from 'playwright-core';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const conn = process.env.CONN_APP_ROOT ?? path.join(root, '../conn');
const verify = path.join(conn, '.claude/skills/verify');
const shots = path.resolve(process.argv[2] ?? path.join(root, '.build/conn-shots'));
fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-ide-agent-'));
const at = (...p) => path.join(tmp, ...p);
const project = at('shop');
fs.mkdirSync(at('home/.conn'), { recursive: true });
fs.cpSync(path.join(verify, 'fixtures/shop'), project, { recursive: true });
const git = (...a) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@localhost', ...a], { cwd: project });
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'start');
fs.writeFileSync(at('home/.zshrc'), '');
fs.writeFileSync(at('home/.conn/settings.json'), JSON.stringify({ onboarding: { done: true, step: 0, version: 1 }, tours: { off: true } }));

const env = { ...process.env, HOME: at('home') };
if (!env.VSCODE_SKIP_BUILTIN_EXTENSIONS) { console.error('Source conn/dev-env.sh first.'); process.exit(2); }
env.CONN_IDE_TOOLCHAIN ??= path.join(os.homedir(), '.cache/conn-ide-toolchain');
for (const k of Object.keys(env)) { if (/^(CLAUDE|ANTHROPIC|ELECTRON_RUN_AS_NODE$|WAYLAND_DISPLAY$|XDG_CONFIG_HOME$|XDG_RUNTIME_DIR$|DBUS_SESSION_BUS_ADDRESS$)/.test(k)) { delete env[k]; } }

const until = async (fn, what, ms = 20000) => {
	for (const end = Date.now() + ms; ;) {
		const got = await fn();
		if (got) { return got; }
		if (Date.now() > end) { throw new Error(`waited ${ms}ms for ${what}`); }
		await new Promise((r) => setTimeout(r, 100));
	}
};
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

const api = spawn(process.execPath, [path.join(verify, 'claude-api.mjs'), project], { cwd: tmp, env, stdio: ['ignore', fs.openSync(at('api.log'), 'w'), 'inherit'] });
const port = await until(() => /listening (\d+)/.exec(read(at('api.log')))?.[1], 'the stand-in API');
Object.assign(env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-ant-conn-verify', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });

const visits = [], agents = new Set();
const site = http.createServer((req, res) => {
	visits.push(req.url); agents.add(req.headers['user-agent']);
	res.setHeader('content-type', 'text/html');
	res.end(req.url === '/two' ? '<h1>Page two</h1>' : '<h1>Page one</h1><a id="next" href="/two">Next</a>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));

setTimeout(() => { console.log('FAIL  the run took over 75s'); process.exit(1); }, 75000).unref();
let failed = 0, page, agent;
const check = async (name, fn) => {
	const from = Date.now();
	try { const note = await fn(); console.log(`ok    ${name}${note ? `  (${note})` : ''}  ${Date.now() - from}ms`); }
	catch (e) { failed++; console.log(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`); await (agent ?? page)?.screenshot({ path: path.join(shots, `agent-fail-${failed}.png`) }).catch(() => { }); }
};
const expect = (ok, why) => { if (!ok) { throw new Error(why); } };

const app = await _electron.launch({
	executablePath: path.join(root, 'conn/run.sh'), cwd: root, env: { ...env, CONN_APP_ROOT: conn }, timeout: 60000, chromiumSandbox: true,
	args: [project, '--disable-gpu', '--disable-workspace-trust', '--skip-release-notes', '--password-store=basic', `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`],
});
let log = '';
app.process().stdout.on('data', (d) => { log += d; }); app.process().stderr.on('data', (d) => { log += d; });
const errors = [];
// The screen itself: a page's own screenshot is cut short by Conn's zoom, and leaves out its browser.
const screen = async (name) => { await new Promise((r) => setTimeout(r, 400)); execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1600x1000', '-i', process.env.DISPLAY, '-frames:v', '1', path.join(shots, `${name}.png`)]); };
const connWindow = (code) => app.evaluate(({ BrowserWindow }, act) => {
	const w = BrowserWindow.getAllWindows().find((w) => /build\/renderer\/index\.html/.test(w.webContents.getURL()));
	if (w && act === 'close') { w.close(); }
	return w ? { visible: w.isVisible(), title: w.getTitle() } : null;
}, code);
try {
	page = await app.firstWindow();
	page.setDefaultTimeout(15000);
	const command = async (text) => {
		await page.bringToFront();
		await page.keyboard.press('Control+Shift+P');
		const box = page.locator('.quick-input-widget input').first();
		await box.waitFor(); await box.fill(`>${text}`);
		await page.locator('.quick-input-list .monaco-list-row', { hasText: text }).first().waitFor();
		await page.keyboard.press('Enter');
	};
	const ask = async (text) => {
		await agent.locator('#composer [contenteditable="true"]').click();
		await agent.keyboard.insertText(text);
		await agent.keyboard.press('Enter');
	};

	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'index.html' }).dblclick({ timeout: 45000 });
	await page.locator('.monaco-editor .view-line', { hasText: 'Your cart' }).waitFor();

	await check('the command opens the agent view', async () => {
		await command('Open Agent View');
		agent = await until(() => app.windows().find((w) => /build\/renderer\/index\.html/.test(w.url())), 'the Conn window', 30000);
		agent.on('pageerror', (e) => errors.push(e.message));
		agent.setDefaultTimeout(15000);
		await agent.waitForFunction(() => !!window.connChat);
		await agent.evaluate(() => document.querySelector('#boot')?.remove());
		await agent.locator('#composer [contenteditable="true"]').waitFor();
		return (await connWindow()).title;
	});
	if (!agent) { throw new Error(`no agent view:\n${log.split('\n').filter((l) => /conn|error/i.test(l)).slice(-12).join('\n')}`); }
	await check('Claude edits a file, once allowed', async () => {
		await ask('edit index.html: <h1>Your cart</h1> => <h1>Your basket</h1> ;; say: All done.');
		await agent.getByRole('button', { name: 'Allow', exact: true }).first().click({ timeout: 30000 });
		await agent.getByText('All done.').last().waitFor();
		expect(read(path.join(project, 'index.html')).includes('Your basket'), 'the file is unchanged');
	});
	await screen('agent-1-turn');
	await check('the open editor shows the agent\'s edit', () => page.locator('.monaco-editor .view-line', { hasText: 'Your basket' }).waitFor());
	await page.screenshot({ path: path.join(shots, 'agent-2-editor.png') });
	await check('the agent follows a link in Conn\'s browser', async () => {
		const url = `http://127.0.0.1:${site.address().port}/`;
		const actions = [{ tool: 'navigate', url }, { tool: 'click', target: '#next' }];
		await ask(`tool mcp__preview__browser_batch ${JSON.stringify({ actions })} ;; say: Followed it.`);
		const allow = agent.getByRole('button', { name: 'Allow', exact: true }).first();
		await until(async () => { if (await allow.isVisible()) { await allow.click(); } return visits.includes('/two'); }, `page two (the site saw ${visits.join(' ') || 'nothing'})`);
		await agent.getByText('Followed it.').last().waitFor();
		const named = [...agents].filter((a) => / Chrome\//.test(a) && /conn|code|electron/i.test(a));
		expect(agents.size && !named.length, `the page is told ${named[0]}`);
	});
	await screen('agent-3-browser');
	const leaked = (file) => read(file).split('\n').map((l) => l.split('=')[0]).filter((k) => /^(VSCODE_|ELECTRON_|NODE_ENV$)/.test(k));
	await check('Claude runs without VS Code\'s variables', async () => {
		await ask(`bash: env > ${at('claude.txt')} ;; say: Ran it.`);
		const allow = agent.getByRole('button', { name: 'Allow', exact: true }).first();
		await until(async () => { if (await allow.isVisible()) { await allow.click(); } return /^HOME=/m.test(read(at('claude.txt'))); }, 'its command');
		expect(!leaked(at('claude.txt')).length, `it has ${leaked(at('claude.txt')).join(', ')}`);
	});
	await check('Conn\'s terminal runs without them too', async () => {
		await agent.keyboard.press('Control+Shift+T');
		await agent.locator('#terms .xterm-rows').first().waitFor();
		await agent.waitForTimeout(1200);
		await agent.keyboard.type(`env > ${at('env.txt')}; echo done > ${at('done.txt')}`); await agent.keyboard.press('Enter');
		await until(() => read(at('done.txt')), 'the terminal');
		expect(!leaked(at('env.txt')).length, `it has ${leaked(at('env.txt')).join(', ')}`);
	});
	await check('closing the view keeps it, and the command brings it back', async () => {
		await connWindow('close');
		await until(async () => (await connWindow())?.visible === false, 'it to hide');
		await command('Open Agent View');
		await until(async () => (await connWindow())?.visible, 'it to come back');
		expect(await agent.getByText('All done.').count(), 'the chat is gone');
	});
	await check('the editor keeps its own shortcuts', async () => {
		await page.bringToFront();
		await page.keyboard.press('Control+Shift+G'); await page.keyboard.press('G');
		await page.locator('.scm-view .monaco-list-row', { hasText: 'index.html' }).waitFor();
	});
	await check('no errors thrown in the agent view', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
	await check('quitting ends everything', async () => {
		await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 50); });
		const held = () => fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid && Number(pid) !== api.pid && read(`/proc/${pid}/environ`).includes(`HOME=${at('home')}`)
			// OpenCode, Cursor and Codex start helpers that outlive Conn on its own too.
			&& !/opencode|cursor-agent|openai\/plugins/.test(read(`/proc/${pid}/cmdline`)));
		await until(() => !held().length, 'the last process', 12000).catch((e) => { throw new Error(`${e.message}: ${held().map((pid) => read(`/proc/${pid}/cmdline`).replaceAll('\0', ' ').slice(0, 90)).join(' | ')}`); });
	});
} catch (e) { failed++; console.log(`FAIL  ${e.message}`); }
finally {
	await Promise.race([app.close().catch(() => { }), new Promise((r) => setTimeout(r, 5000))]);
	try { app.process().kill('SIGKILL'); } catch { }
	api.kill(); site.close();
	for (const pid of fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)) {
		if (read(`/proc/${pid}/environ`).includes(`HOME=${at('home')}`)) { try { process.kill(Number(pid)); } catch { } }
	}
	fs.writeFileSync(path.join(root, '.build/conn-logs/agent-app.log'), log);
}
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
