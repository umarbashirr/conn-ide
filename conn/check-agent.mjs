// Takes real Claude Code turns in the built app, in the chat beside the code and
// in the agent window.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-agent.mjs [folder for screenshots]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { agentWindow, apiPid, app, ask, at, check, command, conn, errors, expect, placed, press, project, read, run, screen, until, whole } from './lib.mjs';

const visits = [], agents = new Set();
const site = http.createServer((req, res) => {
	visits.push(req.url); agents.add(req.headers['user-agent']);
	res.setHeader('content-type', 'text/html');
	res.end(req.url === '/two' ? '<h1>Page two</h1>' : '<h1>Page one</h1><a id="next" href="/two">Next</a>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));

fs.mkdirSync(at('home/.claude/skills/tidy-shop'), { recursive: true });
fs.writeFileSync(at('home/.claude/skills/tidy-shop/SKILL.md'), '---\nname: tidy-shop\ndescription: Tidies the shop.\n---\nTidy it.\n');

let agent;
await run(async (page) => {
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'index.html' }).dblclick({ timeout: 30000 });
	await page.locator('.monaco-editor .view-line', { hasText: 'Your cart' }).waitFor();

	const mode = (name) => page.locator('.conn-switch button', { hasText: name });
	const tab = (name) => page.locator('.part.auxiliarybar .conn-tab.checked', { hasText: name });
	const docked = async () => { const p = await placed(); return p.visible && p.at.x > p.width / 2 && p.at.x + p.at.width <= p.width && p.at.height > p.height / 2; };
	const shown = (at) => at.evaluate(() => ['[data-slot=spaces-rail]', '#window-controls', '[data-head-right]', '[data-starter-prompts]', '#boot'].filter((s) => document.querySelector(s)?.offsetWidth).join());

	await check('a new chat is beside the code, and only that', async () => {
		agent = await conn();
		await until(docked, 'it to be on the right');
		expect(!await shown(agent), `it shows ${await shown(agent)}`);
		const [chat, box, all] = await agent.evaluate(() => [document.querySelector('section#agent').getBoundingClientRect().width, document.querySelector('#composer').getBoundingClientRect().top, innerWidth]);
		expect(chat > all - 4 && box < 20, `the chat has ${chat} of ${all}, its box is at ${box}`);
		expect(!(await agent.evaluate(() => window.conn.teammates.list())).length, 'it has teammates');
		await tab('New Chat').waitFor();
		expect(!(await agentWindow()).visible, 'the agent window opened by itself');
	});
	if (!agent) { throw new Error('no Conn'); }
	await screen('agent-0-new');
	const within = () => agent.evaluate(() => {
		const box = document.querySelector('#composer [data-slot=input-group]').getBoundingClientRect();
		const parts = ['.conn-input', 'button[aria-label*=" mode"]', '.conn-chip', 'button[title^="Attach a file"]', '.conn-send'].map((s) => [s, document.querySelector(`#composer ${s}`).getBoundingClientRect()]);
		const out = parts.filter(([, r]) => !r.width || r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom).map(([s]) => s);
		const over = parts.slice(1).sort(([, a], [, b]) => a.left - b.left).filter(([, r], i, all) => i && r.left < all[i - 1][1].right).map(([s]) => s);
		return { out: out.join(), over: over.join(), height: box.height };
	});
	await check('its box is tall, with the mode, the model and the buttons in it', async () => {
		const box = await within();
		expect(!box.out && !box.over && box.height > 120, JSON.stringify(box));
	});
	await check('what / and @ bring up fits in the panel', async () => {
		const input = agent.locator('#composer [contenteditable="true"]');
		for (const [typed, offers] of [['/tidy', '/tidy-shop'], ['@ind', 'index.html']]) {
			await input.click(); await agent.keyboard.type(typed);
			const list = agent.locator('#composer .bottom-full', { hasText: offers });
			await list.waitFor();
			const at = await list.boundingBox();
			expect(at.y > 0 && at.y + at.height < await agent.evaluate(() => innerHeight), `${typed} brings it up at ${JSON.stringify(at)}`);
			await agent.keyboard.press('Escape'); await agent.keyboard.press('Control+A'); await agent.keyboard.press('Backspace');
		}
	});
	await check('Claude edits a file, once allowed', async () => {
		await ask('edit index.html: <h1>Your cart</h1> => <h1>Your basket</h1> ;; say: All done.');
		await agent.getByRole('button', { name: 'Allow', exact: true }).first().click({ timeout: 30000 });
		await agent.getByText('All done.').last().waitFor();
		expect(read(path.join(project, 'index.html')).includes('Your basket'), 'the file is unchanged');
	});
	await screen('agent-1-turn');
	await check('its box stays in one piece at the bottom', async () => {
		const box = await within();
		expect(!box.out && !box.over && box.height < 120, JSON.stringify(box));
	});
	await check('its tab has its name', () => tab('edit index.html').waitFor());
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
	let all;
	await check('the switch opens the agent window, with all of Conn', async () => {
		await mode('Agent').click();
		await until(async () => (await agentWindow()).focused, 'the window');
		all = await whole();
		await until(async () => /spaces-rail.*window-controls/.test(await shown(all)), 'its rail and buttons');
		await until(() => all.evaluate(() => document.hasFocus()), 'the keyboard to follow');
		expect(await docked(), 'the chat left the editor');
	});
	await check('the chat is in its list', () => all.waitForFunction(() => window.conn.agent.history().then((h) => h.projects.some((p) => p.sessions.some((s) => /edit index/.test(s.title))))));
	await check('the agent follows a link in Conn\'s browser', async () => {
		const url = `http://127.0.0.1:${site.address().port}/`;
		const actions = [{ tool: 'navigate', url }, { tool: 'click', target: '#next' }];
		await ask(`tool mcp__preview__browser_batch ${JSON.stringify({ actions })} ;; say: Followed it.`, all);
		const allow = all.getByRole('button', { name: 'Allow', exact: true }).first();
		await until(async () => { if (await allow.isVisible()) { await allow.click(); } return visits.includes('/two'); }, `page two (the site saw ${visits.join(' ') || 'nothing'})`);
		await all.getByText('Followed it.').last().waitFor();
		const named = [...agents].filter((a) => / Chrome\//.test(a) && /conn|code|electron/i.test(a));
		expect(agents.size && !named.length, `the page is told ${named[0]}`);
		expect(!await agent.getByText('Followed it.').count(), 'the editor\'s chat has it too');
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
		await all.bringToFront();
		await all.keyboard.press('Control+Shift+T');
		await all.locator('#terms .xterm-rows').first().waitFor();
		await all.waitForTimeout(1200);
		await all.keyboard.type(`env > ${at('env.txt')}; echo done > ${at('done.txt')}`); await all.keyboard.press('Enter');
		await until(() => read(at('done.txt')), 'the terminal');
		expect(!leaked(at('env.txt')).length, `it has ${leaked(at('env.txt')).join(', ')}`);
	});
	// Keys go to the page that has the keyboard, as a person's do.
	const editorFocused = () => app.evaluate(({ BrowserWindow }) => /workbench/.test(BrowserWindow.getFocusedWindow()?.webContents.getURL()));
	await check('Ctrl+E goes to the editor, and back', async () => {
		await press('toEditor', 'E', ['control']);
		await until(editorFocused, 'the editor');
		expect((await agentWindow()).visible, 'the agent window closed');
		await press('chat', 'E', ['control']);
		await until(async () => (await agentWindow()).focused, 'the agent window');
		await all.locator('#conn-ide-switch button', { hasText: 'Editor' }).click();
		await until(editorFocused, 'the editor again');
	});
	await check('the editor\'s shortcuts work in the chat', async () => {
		await press('chat', 'P', ['control']);
		await page.locator('.quick-input-widget input').first().waitFor();
		await page.keyboard.press('Escape');
	});
	await check('a new chat, and the last one again from the list', async () => {
		await page.locator('.part.auxiliarybar .title-actions .action-label.codicon-add').click();
		await tab('New Chat').waitFor();
		expect(!await agent.getByText('All done.').count(), 'the last chat is still on show');
		await page.locator('.conn-tab', { hasText: 'edit index.html' }).locator('.conn-tab-close').click({ force: true });
		await page.locator('.part.auxiliarybar .title-actions .action-label.codicon-history').click();
		const row = page.locator('.quick-input-list .monaco-list-row', { hasText: 'edit index.html' });
		await row.waitFor(); await screen('agent-4-chats'); await row.click();
		await agent.getByText('All done.').last().waitFor();
	});
	await check('it goes on in the agent window', async () => {
		await command('Conn: Continue in the Agent Window');
		await until(async () => (await agentWindow()).focused, 'the agent window');
		await all.getByText('All done.').last().waitFor();
		await tab('New Chat').waitFor();
		await ask('say: Carried on here.', all);
		await all.getByText('Carried on here.', { exact: true }).last().waitFor({ timeout: 30000 });
	});
	await screen('agent-5-moved');
	await check('closing the agent window leaves the editor and its chat', async () => {
		await all.locator('#window-controls button[title=Close]').click();
		await until(async () => { const w = await agentWindow(); return w.made && !w.visible; }, 'it to go');
		await ask('say: Still here.');
		await agent.getByText('Still here.', { exact: true }).last().waitFor({ timeout: 30000 });
	});
	await check('the editor keeps its own shortcuts', async () => {
		await page.bringToFront();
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
