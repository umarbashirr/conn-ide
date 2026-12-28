// Takes real Claude Code turns in Conn inside the built app, docked beside the
// code and in Agent mode.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-agent.mjs [folder for screenshots]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { apiPid, app, ask, at, check, command, conn, errors, expect, placed, project, read, run, screen, until } from './lib.mjs';

const visits = [], agents = new Set();
const site = http.createServer((req, res) => {
	visits.push(req.url); agents.add(req.headers['user-agent']);
	res.setHeader('content-type', 'text/html');
	res.end(req.url === '/two' ? '<h1>Page two</h1>' : '<h1>Page one</h1><a id="next" href="/two">Next</a>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));

let agent;
await run(async (page) => {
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
		agent = await conn();
		await until(docked, 'it to be on the right');
		expect(await rails() === 'false,false', 'its rail or window buttons show');
		await fills();
	});
	if (!agent) { throw new Error('no Conn'); }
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
		const held = () => fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid && Number(pid) !== apiPid && read(`/proc/${pid}/environ`).includes(`HOME=${at('home')}`)
			// OpenCode, Cursor and Codex start helpers that outlive Conn on its own too.
			&& !/opencode|cursor-agent|openai\/plugins/.test(read(`/proc/${pid}/cmdline`)));
		await until(() => !held().length, 'the last process', 12000).catch((e) => { throw new Error(`${e.message}: ${held().map((pid) => read(`/proc/${pid}/cmdline`).replaceAll('\0', ' ').slice(0, 90)).join(' | ')}`); });
	});
	site.close();
});
