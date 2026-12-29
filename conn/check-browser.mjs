// The agent beside the code works in the editor's own browser: it opens tabs there, uses the ones the person
// opened, and does not pull them in front of a file to look at them.
//   . conn/dev-env.sh; [CONN_AGENT=codex] xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-browser.mjs [folder for screenshots]
import fs from 'node:fs';
import http from 'node:http';
import { agentWindow, app, ask, at, check, codex, command, conn, errors, expect, read, run, screen, until } from './lib.mjs';

const visits = [];
const site = http.createServer((req, res) => {
	visits.push(req.url);
	res.setHeader('content-type', 'text/html');
	res.end(`<title>Page ${req.url.slice(1) || 'one'}</title><body style="font:20px sans-serif"><h1>Page ${req.url.slice(1) || 'one'}</h1><a id="next" href="/two">Next</a>
		<button id="count" onclick="this.textContent = 'Pressed ' + (window.n = (window.n || 0) + 1)">Press</button>`);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${site.address().port}/`;

// The pages of the editor's browser, as the window has them.
const pages = () => app.evaluate(async ({ BrowserWindow }, url) => {
	const host = BrowserWindow.getAllWindows().find((w) => /workbench/.test(w.webContents.getURL()));
	const views = host.contentView.children.filter((v) => v.webContents?.getURL().startsWith(url));
	return Promise.all(views.map(async (v) => ({
		path: v.webContents.getURL().slice(url.length - 1), visible: v.getVisible(), at: v.getBounds(),
		width: await v.webContents.executeJavaScript('innerWidth'), count: await v.webContents.executeJavaScript('document.querySelector("#count").textContent'),
	})));
}, url);

await run(async (page) => {
	const agent = await conn();
	const allow = agent.getByRole('button', { name: 'Allow', exact: true }).first();
	const tab = (name) => page.locator('.part.editor .tab', { hasText: name });
	// What Claude was told by its tools, from what it writes down.
	const results = () => fs.globSync(at('home/.claude/projects/*/*.jsonl')).flatMap((f) => read(f).split('\n')).filter((l) => l.includes('"tool_result"'))
		.flatMap((l) => JSON.parse(l).message.content).filter((c) => c.type === 'tool_result');
	let turn = 0;
	// One turn of the agent's, and what its steps said.
	const drive = async (...actions) => {
		const done = `Turn ${++turn} is over.`, answers = () => agent.getByText('codex read:').count(), before = await answers();
		await ask(codex ? `codex-call browser_batch ${JSON.stringify({ actions })}` : `tool mcp__preview__browser_batch ${JSON.stringify({ actions })} ;; say: ${done}`);
		const over = () => codex ? answers().then((n) => n > before) : agent.getByText(done, { exact: true }).count();
		await until(async () => { if (await allow.isVisible()) { await allow.click().catch(() => { }); } return over(); }, `the end of turn ${turn} (the site saw ${visits.join(' ') || 'nothing'})`, 30000);
		const said = results().at(-1);
		expect(codex || !said?.is_error, `turn ${turn} was told ${JSON.stringify(said?.content)}`);
	};

	await check('the agent opens a page in a tab of the editor\'s, and follows a link', async () => {
		await drive({ tool: 'navigate', url }, { tool: 'click', target: '#next' });
		expect(visits.includes('/two'), `the site saw ${visits.join(' ')}`);
		await tab('Page two').waitFor();
		const [one, ...more] = await until(async () => { const all = await pages(); return all[0]?.visible && all; }, 'it to show');
		expect(!more.length && one.path === '/two' && one.at.width > 300, JSON.stringify([one, ...more]));
	});
	await check('and the agent window stays away', async () => expect(!(await agentWindow()).visible, 'it opened'));
	await screen('browser-1-agent');

	await check('in another chat it uses the tab the person has in front', async () => {
		await page.locator('.part.auxiliarybar .title-actions .action-label.codicon-add').click();
		await page.locator('.conn-tab.checked', { hasText: 'New Chat' }).waitFor();
		await command('Browser: Open Integrated Browser');
		await until(() => page.evaluate(() => document.activeElement?.placeholder === 'Search or enter URL'), 'its address box');
		await page.keyboard.insertText(`${url}mine`); await page.keyboard.press('Enter');
		await tab('Page mine').waitFor();
		await until(async () => (await pages()).some((p) => p.path === '/mine' && p.visible), 'the page');
		await drive({ tool: 'click', target: '#count' });
		const all = await pages();
		expect(all.length === 2 && all.find((p) => p.path === '/mine')?.count === 'Pressed 1' && all.find((p) => p.path === '/two')?.count === 'Press', JSON.stringify(all));
	});
	await screen('browser-2-persons');

	await check('behind a file it still works, and the file stays in front', async () => {
		await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'index.html' }).dblclick();
		await page.locator('.monaco-editor .view-line', { hasText: 'Your cart' }).waitFor();
		await until(async () => (await pages()).every((p) => !p.visible), 'the pages to go');
		await drive({ tool: 'click', target: '#count' }, { tool: 'screenshot' });
		await until(async () => (await pages()).every((p) => !p.visible), 'them to stay away');
		const all = await pages();
		expect(all.find((p) => p.path === '/mine')?.count === 'Pressed 2', JSON.stringify(all));
		expect(await page.locator('.monaco-editor .view-line', { hasText: 'Your cart' }).isVisible(), 'the file is gone');
	});
	await screen('browser-3-behind');

	// What Conn has over a page an agent uses. Its buttons are pressed as a mouse does.
	const over = () => app.evaluate(async ({ BrowserWindow }, url) => {
		const views = BrowserWindow.getAllWindows().find((w) => /workbench/.test(w.webContents.getURL())).contentView.children;
		const page = views.find((v) => v.webContents?.getURL().startsWith(url) && v.getVisible()), overlay = views.find((v) => /overlay\.html/.test(v.webContents?.getURL()) && v.getVisible());
		return { page: page?.getBounds(), over: overlay && { ...overlay.getBounds(), above: views.indexOf(overlay) > views.indexOf(page), ...await overlay.webContents.executeJavaScript('({ mode: document.body.dataset.mode, who: document.querySelector("#who").textContent, step: document.querySelector("#step").textContent, brand: getComputedStyle(document.documentElement).getPropertyValue("--brand") })') } };
	}, url);
	const mouse = (what, selector) => app.evaluate(async ({ webContents }, { what, selector }) => {
		const contents = webContents.getAllWebContents().find((c) => c.getURL().includes(what));
		const { x, y } = await contents.executeJavaScript(`(({ x, y, width, height }) => ({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) }))(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`);
		contents.sendInputEvent({ type: 'mouseMove', x, y });
		await new Promise((r) => setTimeout(r, 250));
		for (const type of ['mouseDown', 'mouseUp']) { contents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 }); }
	}, { what, selector });
	await check('a page an agent uses says so, and is not the person\'s meanwhile', async () => {
		await tab('Page mine').click();
		const turned = drive({ tool: 'click', target: '#count' }, { tool: 'wait', ms: 7000 }, { tool: 'hover', target: '#next' });
		turned.catch(() => { });
		const seen = await until(async () => { const s = await over(); return /click/i.test(s.over?.step) && s; }, 'what it says');
		expect(seen.over.mode === 'agent' && seen.over.above && /agent is using this page/.test(seen.over.who) && ['x', 'y', 'width', 'height'].every((k) => seen.over[k] === seen.page[k]), JSON.stringify(seen));
		await screen('browser-6-driven');
		await page.locator('.monaco-workbench .menubar-menu-button').first().click();
		await until(async () => { const s = await over(); return !s.page && !s.over; }, 'both to make way for a menu');
		await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
		await until(async () => (await over()).over, 'it to come back');
		await mouse('overlay.html', '#take');
		const taken = await until(async () => { const s = await over(); return s.over?.mode === 'human' && s; }, 'the person to have the page');
		expect(taken.over.height < 100 && taken.over.y > taken.page.y + taken.page.height / 2, JSON.stringify(taken));
		await screen('browser-7-taken');
		await mouse('overlay.html', '#give');
		await until(async () => (await over()).over?.mode !== 'human', 'the agent to have it again');
		await turned;
		await until(async () => !(await over()).over, 'it to be gone after the turn');
	});
	await check('pointing at something in a page puts it in the chat', async () => {
		const pick = page.locator('.part.editor .action-label.codicon-inspect').first();
		await pick.click();
		await page.locator('.part.editor .action-item .action-label.codicon-inspect.checked, .part.editor .action-item.checked .codicon-inspect').first().waitFor();
		await mouse('/mine', '#count');
		await until(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().includes('/mine')).executeJavaScript('!!document.querySelector("[data-conn-overlay] input")')), 'the box for a note');
		await screen('browser-8-pointing');
		await app.evaluate(async ({ webContents }) => { const c = webContents.getAllWebContents().find((c) => c.getURL().includes('/mine')); c.focus(); await c.insertText('Make this green'); for (const type of ['keyDown', 'char', 'keyUp']) { c.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Enter' }); } });
		await until(async () => /Make this green/.test(await agent.evaluate(() => [document.querySelector('#composer').innerText, ...[...document.querySelectorAll('#composer input, #composer textarea')].map((e) => e.value)].join(' '))), 'it to be in the chat', 6000).catch(async (e) => { throw new Error(`${e.message}: ${await agent.evaluate(() => document.querySelector('#composer').outerHTML.replace(/class="[^"]*"|<svg.*?<\/svg>/g, '').slice(0, 900))}`); });
		await page.waitForFunction(() => !document.querySelector('.part.editor .codicon-inspect.checked'));
		await screen('browser-9-pointed');
	});
	await check('and pressing it again puts the pointer down', async () => {
		const pick = page.locator('.part.editor .action-label.codicon-inspect').first();
		await pick.click(); await page.locator('.part.editor .codicon-inspect.checked').waitFor();
		await pick.click(); await page.waitForFunction(() => !document.querySelector('.part.editor .codicon-inspect.checked'));
	});

	await check('it can have the size of a phone, and its own again', async () => {
		await tab('Page mine').click();
		const width = async () => (await pages()).find((p) => p.path === '/mine').width;
		const own = await until(async () => { const p = (await pages()).find((p) => p.path === '/mine'); return p.visible && p.width; }, 'it to show');
		const pressed = async () => (await pages()).find((p) => p.path === '/mine').count;
		const before = await pressed();
		const turned = drive({ tool: 'viewport', width: 390, height: 700 }, { tool: 'click', target: '#count' }, { tool: 'screenshot' }, { tool: 'wait', ms: 4000 });
		turned.catch(() => { });
		await until(async () => await width() === 390 && await pressed() !== before, 'the size of a phone, and a press in it');
		await screen('browser-4-phone');
		await turned;
		await until(async () => await width() === own, 'its own size when it is done');
	});

	await check('a tab that was closed is not missed', async () => {
		await drive({ tool: 'tab_close' });
		await tab('Page mine').waitFor({ state: 'detached' });
		await command('Browser: Close All Browser Tabs');
		await until(async () => !(await pages()).length, 'the last one to close');
		await drive({ tool: 'navigate', url: `${url}again` });
		await tab('Page again').waitFor();
		await until(async () => (await pages()).some((p) => p.path === '/again' && p.visible), 'a new one');
	});
	await screen('browser-5-again');
	await check('no errors thrown in Conn', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
	site.close();
});
