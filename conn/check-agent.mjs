// Takes real Claude Code turns in Conn inside the built app, docked beside the
// code and in Agent mode, on a hidden display with a throwaway HOME. The CLI talks to the stand-in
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

const sweep = () => {
	for (const pid of fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)) {
		if (read(`/proc/${pid}/environ`).includes(`HOME=${at('home')}`)) { try { process.kill(Number(pid), 'SIGKILL'); } catch { } }
	}
	fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
setTimeout(() => { console.log('FAIL  the run took over 75s'); sweep(); process.exit(1); }, 75000).unref();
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
// Conn's view in the editor window, and the window's own size.
const placed = () => app.evaluate(({ BrowserWindow, View, WebContentsView }) => {
	const host = BrowserWindow.getAllWindows().find((w) => /workbench/.test(w.webContents.getURL()));
	const view = host.contentView.children.find((v) => v instanceof View && !(v instanceof WebContentsView));
	const [width, height] = host.getContentSize();
	return { width, height, visible: !!view?.getVisible(), at: view?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 } };
});
try {
	page = await app.firstWindow();
	page.setDefaultTimeout(15000);
	page.on('pageerror', (e) => errors.push(e.stack ?? e.message)); page.on('console', (m) => { if (m.type() === 'error') { log += `[page] ${m.text()}\n`; } });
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

	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'index.html' }).dblclick({ timeout: 30000 });
	await page.locator('.monaco-editor .view-line', { hasText: 'Your cart' }).waitFor();

	const mode = (name) => page.locator('.conn-switch button', { hasText: name });
	const docked = async () => { const p = await placed(); return p.visible && p.at.x > p.width / 2 && p.at.x + p.at.width <= p.width && p.at.height > p.height / 2; };
	const full = async () => { const p = await placed(); return p.visible && p.at.x === 0 && p.at.width === p.width && p.at.y > 20 && p.at.y < 60 && p.at.y + p.at.height === p.height; };
	// The chat has the whole column, whatever was open beside it in Agent mode, and nothing else is drawn there.
	const fills = async () => {
		const widths = () => agent.evaluate(() => [document.querySelector('section#agent').getBoundingClientRect().width, innerWidth].map(Math.round));
		await until(async () => { const [chat, all] = await widths(); return chat > all - 4; }, 'the chat to fill the column').catch(async (e) => { throw new Error(`${e.message}: ${(await widths()).join(' of ')}`); });
		await until(() => app.evaluate(({ BrowserWindow, View, WebContentsView }) => {
			const host = BrowserWindow.getAllWindows().find((w) => /workbench/.test(w.webContents.getURL()));
			const view = host.contentView.children.find((v) => v instanceof View && !(v instanceof WebContentsView)), { width, height } = view.getBounds();
			return view.children.filter((v) => { const b = v.getBounds(); return v.getVisible() && b.width > 0 && b.height > 0 && b.x < width && b.y < height && b.x + b.width > 0 && b.y + b.height > 0; }).length === 1;
		}), 'only the chat to be drawn');
	};
	const rails = () => agent.evaluate(() => ['[data-slot=spaces-rail]', '#window-controls'].map((s) => !!document.querySelector(s)?.offsetWidth).join());

	await check('Conn is docked beside the code', async () => {
		agent = await until(() => app.context().pages().find((w) => /build\/renderer\/index\.html/.test(w.url())), 'Conn', 30000);
		agent.on('pageerror', (e) => errors.push(e.message));
		agent.setDefaultTimeout(15000);
		await agent.waitForFunction(() => !!window.connChat);
		await agent.evaluate(() => document.querySelector('#boot')?.remove());
		await agent.locator('#composer [contenteditable="true"]').waitFor();
		await until(docked, 'it to be on the right');
		expect(await rails() === 'false,false', 'its rail or window buttons show');
		await fills();
	});
	if (!agent) { throw new Error(`no Conn:\n${log.split('\n').filter((l) => /conn|error/i.test(l)).slice(-12).join('\n')}`); }
	await check('Claude edits a file, once allowed', async () => {
		await ask('edit index.html: <h1>Your cart</h1> => <h1>Your basket</h1> ;; say: All done.');
		await agent.getByRole('button', { name: 'Allow', exact: true }).first().click({ timeout: 30000 });
		await agent.getByText('All done.').last().waitFor();
		expect(read(path.join(project, 'index.html')).includes('Your basket'), 'the file is unchanged');
	});
	await screen('agent-1-turn');
	await check('the open editor shows the agent\'s edit', () => page.locator('.monaco-editor .view-line', { hasText: 'Your basket' }).waitFor());
	await check('a menu of the editor\'s shows over it', async () => {
		await page.keyboard.press('Control+Shift+X'); // away from the file, whose own menu is not what this is about
		await page.locator('.part.auxiliarybar .composite.title').click({ button: 'right' });
		await page.locator('.context-view .monaco-menu').waitFor();
		await until(async () => !(await placed()).visible, 'Conn to make way');
		expect(await page.locator('.conn-surface img.conn-picture').count(), 'there is no picture in its place');
		await screen('agent-2-menu');
		await page.keyboard.press('Escape');
		await until(docked, 'it to come back');
	});
	await check('the switch gives Conn the window', async () => {
		await mode('Agent').click();
		await until(full, 'it to fill the window');
		await until(async () => await rails() === 'true,false', 'its rail');
		await until(() => agent.evaluate(() => document.hasFocus()), 'the keyboard to follow');
	});
	await check('the command palette shows over it', async () => {
		await page.keyboard.press('Control+Shift+P');
		await page.locator('.quick-input-widget input').first().waitFor();
		await until(async () => !(await placed()).visible, 'Conn to make way');
		await screen('agent-4-palette');
		await page.keyboard.press('Escape');
		await until(full, 'it to come back');
	});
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
	await check('docked, its browser makes way for the chat', async () => {
		await mode('Editor').click();
		await until(docked, 'the editor');
		await fills();
		await screen('agent-6-docked-browser');
		await mode('Agent').click();
		await until(full, 'the agent');
	});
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
	await check('Ctrl+E switches from inside Conn, and back', async () => {
		await agent.bringToFront();
		await app.evaluate(({ webContents }) => {
			const contents = webContents.getAllWebContents().find((c) => /build\/renderer\/index\.html/.test(c.getURL()));
			contents.focus(); contents.sendInputEvent({ type: 'keyDown', keyCode: 'E', modifiers: ['control'] });
		});
		await until(docked, 'the editor');
		expect(await agent.getByText('All done.').count(), 'the chat is gone');
		await page.keyboard.press('Control+E');
		await until(full, 'the agent');
		await mode('Editor').click();
		await until(docked, 'the editor again');
		await fills();
	});
	await screen('agent-5-docked');
	await check('the editor keeps its own shortcuts', async () => {
		await page.locator('.monaco-editor .view-line').first().click();
		await page.keyboard.press('Control+Shift+G'); await page.keyboard.press('G');
		await page.locator('.scm-view .monaco-list-row', { hasText: 'index.html' }).waitFor();
	});
	await check('closing the side bar puts it away', async () => {
		await page.keyboard.press('Control+Alt+B');
		await until(async () => !(await placed()).visible, 'it to go');
		await command('Conn: Focus Chat');
		await until(docked, 'it to come back');
	});
	await check('no errors thrown in Conn', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
	await check('quitting ends everything', async () => {
		await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 50); });
		const held = () => fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid && Number(pid) !== api.pid && read(`/proc/${pid}/environ`).includes(`HOME=${at('home')}`)
			// OpenCode, Cursor and Codex start helpers that outlive Conn on its own too.
			&& !/opencode|cursor-agent|openai\/plugins/.test(read(`/proc/${pid}/cmdline`)));
		await until(() => !held().length, 'the last process', 12000).catch((e) => { throw new Error(`${e.message}: ${held().map((pid) => read(`/proc/${pid}/cmdline`).replaceAll('\0', ' ').slice(0, 90)).join(' | ')}`); });
	});
} catch (e) { failed++; console.log(`FAIL  ${e.message}`); console.log(errors.slice(0, 3).join('\n')); for (const f of fs.globSync(at('data/logs/*/window1/renderer.log'))) { console.log(read(f).split('\n').filter((l) => /error/i.test(l) || /^\s+at /.test(l)).slice(0, 14).join('\n')); } await screen('agent-fail'); }
finally {
	await Promise.race([app.close().catch(() => { }), new Promise((r) => setTimeout(r, 5000))]);
	try { app.process().kill('SIGKILL'); } catch { }
	api.kill(); site.close();
	fs.writeFileSync(path.join(root, '.build/conn-logs/agent-app.log'), log);
}
sweep();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
