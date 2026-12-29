// Lines of code picked in the editor, and put with a message in the chat.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-code.mjs [folder for screenshots]
import fs from 'node:fs';
import { ask, at, check, conn, errors, expect, placed, read, run, screen, until } from './lib.mjs';

await run(async (page) => {
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'server.mjs' }).dblclick({ timeout: 30000 });
	const agent = await conn();
	const line = (text) => page.locator('.monaco-editor .view-line', { hasText: text }).first();
	const chips = agent.locator('#composer [data-code-chip]');
	const names = async () => (await chips.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim()).join();
	const has = (wanted) => until(async () => await names() === wanted, `the box to have ${wanted || 'nothing'}`).catch(async (e) => { throw new Error(`${e.message}, it has ${await names() || 'nothing'}`); });
	// First elsewhere: Playwright's click on what is selected leaves it so when the keyboard was in the chat. A real one does not.
	const pick = async (from, lines) => { await line('import { createServer').click(); await line(from).click(); await page.keyboard.press('Home'); for (let i = 0; i < lines; i++) { await page.keyboard.press('Shift+ArrowDown'); } };
	const inChat = () => until(() => agent.evaluate(() => document.hasFocus() && !!document.activeElement.closest('#composer')), 'the keyboard to be in the chat');
	// What the agent was told, from its own transcript.
	const sent = () => fs.globSync(at('home/.claude/projects/*/*.jsonl')).flatMap((file) => read(file).split('\n').filter(Boolean)).map((row) => JSON.parse(row)).filter((row) => row.type === 'user').map((row) => [row.message.content].flat().map((part) => part.text ?? part).join('')).join('\n');

	await check('Ctrl+L puts the selected lines in the chat', async () => {
		await pick('const server', 4); // up to the start of line 10
		await page.keyboard.press('Control+L');
		await has('server.mjs 6-9');
		await inChat();
	});
	await screen('code-1-chip');
	await check('the same lines again are the same chip', async () => {
		await pick('const server', 4);
		await page.keyboard.press('Control+L');
		await inChat();
		await has('server.mjs 6-9');
	});
	await check('so does the menu, for part of a line', async () => {
		await line('const page').click();
		await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
		const [code, row] = [await page.locator('.monaco-editor .lines-content').first().boundingBox(), await line('const page').boundingBox()];
		await page.mouse.click(Math.max(code.x, row.x) + 60, row.y + row.height / 2, { button: 'right' });
		const item = page.locator('.context-view .action-label', { hasText: 'Add to Chat' });
		await item.waitFor();
		await screen('code-2-menu');
		await item.click();
		await has('server.mjs 6-9,server.mjs 4');
	});
	await check('a click on a chip shows the lines, and its cross takes it away', async () => {
		await chips.first().locator('button').first().click();
		await agent.locator('[role=dialog] pre', { hasText: 'res.writeHead(200' }).waitFor();
		await screen('code-3-lines');
		await agent.keyboard.press('Escape');
		await agent.locator('[role=dialog]').waitFor({ state: 'detached' });
		await chips.nth(1).locator('button[title=Remove]').click();
		await has('server.mjs 6-9');
	});
	await check('the agent gets them, as they are on the screen', async () => {
		await line('res.end(page)').click();
		await page.keyboard.press('End'); await page.keyboard.type(' // not saved');
		await pick('const server', 4);
		await page.keyboard.press('Control+L');
		await inChat();
		await ask('say: Looked at it.');
		await agent.getByText('Looked at it.').last().waitFor();
		await has('');
		await until(() => sent().includes('Looked at it.'), 'its transcript');
		for (const part of ['[attached code] server.mjs 6-9', 'shop/server.mjs', 'not saved. This is how', '      res.end(page); // not saved']) { expect(sent().includes(part), `it was not sent ${part}`); }
		expect(!sent().includes('server.listen'), 'it was sent more than was picked');
		await agent.locator('section#agent', { hasText: 'server.mjs 6-9' }).waitFor();
	});
	await screen('code-4-sent');
	await check('a click on them in the message goes back to them', async () => {
		await line('import { createServer').click();
		await agent.locator('.tok-code', { hasText: 'server.mjs 6-9' }).click();
		await page.locator('.statusbar-item', { hasText: 'Ln 6,' }).waitFor();
	});
	await check('with nothing selected it only goes to the chat', async () => {
		await line('const page').click();
		await page.keyboard.press('Control+L');
		await inChat();
		await has('');
	});
	await check('it opens the chat when that is closed', async () => {
		await page.keyboard.press('Control+Alt+B');
		await until(async () => !(await placed()).visible, 'the chat to close');
		await pick('const page', 1);
		await page.keyboard.press('Control+L');
		await until(async () => (await placed()).visible, 'the chat to open');
		await has('server.mjs 4');
	});
	await check('several places go together', async () => {
		await line('const page').click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
		await line('server.listen').click({ modifiers: ['Alt'] }); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
		await page.keyboard.press('Control+L');
		await has('server.mjs 4,server.mjs 11');
	});
	await check('no errors thrown', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
});
