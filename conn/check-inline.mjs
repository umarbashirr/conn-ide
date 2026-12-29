// The inline edit on Ctrl+K, and what a click in the chat opens.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-inline.mjs [folder for screenshots]
import path from 'node:path';
import { ask, check, conn, errors, expect, project, read, run, screen, until } from './lib.mjs';

await run(async (page) => {
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'index.html' }).dblclick({ timeout: 30000 });
	const agent = await conn();
	const status = page.locator('.statusbar-item', { hasText: 'to review' });
	const line = (text) => page.locator('.monaco-editor .view-line', { hasText: text }).first();
	const tab = (name) => page.locator('.tab.active', { hasText: name });
	const onChange = (name) => page.locator('.chat-diff-change-content-widget .action-label', { hasText: name }).first();

	await check('Ctrl+K has an agent change the selected lines', async () => {
		await line('Your cart').click();
		await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
		await page.keyboard.press('Control+K');
		const box = page.locator('.conn-rewrite input');
		await box.fill('say: <replacement>\t<h1>Your crate</h1></replacement>');
		await screen('inline-1-ask');
		await box.press('Enter');
		await line('Your crate').waitFor({ timeout: 30000 });
		await status.filter({ hasText: '1 file' }).waitFor();
		expect(!await page.locator('.conn-rewrite').count(), 'its box is still there');
		await screen('inline-2-rewritten');
		await line('Your crate').hover();
		await onChange('Undo').click();
		await line('Your cart').waitFor();
		await status.waitFor({ state: 'detached' });
	});
	await check('it says so when the agent answers with no code', async () => {
		await line('Your cart').click();
		await page.keyboard.press('Control+I');
		await page.locator('.conn-rewrite input').fill('say: I would rather not.');
		await page.keyboard.press('Enter');
		await page.locator('.conn-rewrite-status.failed', { hasText: 'did not answer with code' }).waitFor({ timeout: 30000 });
		await page.keyboard.press('Escape');
		await until(async () => !await page.locator('.conn-rewrite').count(), 'its box to close');
	});
	await check('without a selection Ctrl+K starts the editor\'s own shortcuts', async () => {
		await line('Your cart').click();
		await page.keyboard.press('Control+K'); await page.keyboard.press('Control+C');
		await line('<!-- <h1>Your cart').waitFor();
		await page.keyboard.press('Control+Z');
	});
	await check('a place named in a reply opens there', async () => {
		await ask('say: Look at `server.mjs:3` and `console.log`.');
		const place = agent.locator('[data-streamdown=inline-code]', { hasText: 'server.mjs:3' }).last();
		await place.hover();
		await until(() => place.evaluate((code) => code.dataset.place === 'yes'), 'it to show it can be opened');
		await place.click();
		await tab('server.mjs').waitFor();
		await page.locator('.statusbar-item', { hasText: 'Ln 3,' }).waitFor();
	});
	await check('a link opens in the editor\'s browser', async () => {
		await ask('say: See [the page](http://127.0.0.1:9/).');
		await agent.locator('a[href^="http://127.0.0.1:9"]').last().click();
		await page.locator('.tab.active', { hasText: '127.0.0.1' }).waitFor();
	});
	await check('a command in a reply runs in the editor\'s terminal', async () => {
		// A block as Conn draws one: the stand-in's script has no way to say several lines.
		await agent.evaluate(() => { const block = document.createElement('div'); block.dataset.slot = 'shell-block'; block.innerHTML = '<pre>echo from-the-chat > ran.txt</pre><button aria-label="Run in terminal" id="check-run">Run</button>'; document.querySelector('#composer').before(block); });
		await agent.locator('#check-run').click();
		await until(() => read(path.join(project, 'ran.txt')).includes('from-the-chat'), 'the command');
	});
	await check('no errors thrown', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
});
