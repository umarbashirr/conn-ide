// What Conn's agents change, reviewed in the code: keeping it and undoing it.
// The agents here may edit without asking, which is when they are quickest.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-edits.mjs [folder for screenshots]
import fs from 'node:fs';
import path from 'node:path';
import { ask, check, command, conn, errors, expect, project, read, run, screen, until } from './lib.mjs';

const file = (name) => path.join(project, name);
await run(async (page) => {
	const agent = await conn();
	const status = page.locator('.statusbar-item', { hasText: 'to review' });
	const line = (text) => page.locator('.monaco-editor .view-line', { hasText: text }).first();
	const tab = (name) => page.locator('.tab.active', { hasText: name });
	// The nth button of that name on a change in the code.
	const onChange = (name) => page.locator('.chat-diff-change-content-widget .action-label', { hasText: name }).first();
	const turn = async (script, says) => { await ask(`${script} ;; say: ${says}`); await agent.getByText(says, { exact: true }).last().waitFor({ timeout: 30000 }); };
	const was = read(file('index.html'));

	await check('an agent\'s edits wait for review', async () => {
		await turn('edit index.html: <h1>Your cart</h1> => <h1>Your basket</h1> ;; edit index.html: >Apply< => >Use it<', 'Edited twice.');
		await status.filter({ hasText: '1 file' }).waitFor();
	});
	await check('a file in the chat opens in the editor, on the change', async () => {
		await agent.locator('[data-turn-file]').first().click();
		await tab('index.html').waitFor();
		await line('Your basket').waitFor();
		await page.locator('.monaco-editor .view-zones .view-lines, .monaco-editor .chat-editing-original-zone', { hasText: 'Your cart' }).first().waitFor();
		await page.locator('.chat-editing-editor-overlay', { hasText: /of 2/ }).waitFor();
	});
	await line('Your basket').hover();
	await screen('edits-1-review');
	await check('one change is undone, on the disk too', async () => {
		await line('Your basket').hover();
		await onChange('Undo').click();
		await until(() => read(file('index.html')).includes('Your cart'), 'the file on the disk');
		expect(read(file('index.html')).includes('>Use it<'), 'the other change went with it');
		await status.waitFor();
	});
	await check('the other is kept, which ends the review', async () => {
		await line('Use it').hover();
		await onChange('Keep').click();
		await status.waitFor({ state: 'detached' });
		expect(read(file('index.html')) === was.replace('>Apply<', '>Use it<'), 'the file is not as decided');
	});
	await check('several files are reviewed together', async () => {
		await turn('write notes.txt: one\\ntwo ;; edit server.mjs: const page => /* new */ const page', 'Two files.');
		await turn('edit index.html: <h1>Your cart</h1> => <h1>Your bag</h1>', 'And one more.');
		await status.filter({ hasText: '3 files' }).waitFor();
		await agent.locator('button[title="Open the Changes tab"]').last().click();
		await tab('Agent Changes').waitFor();
		await page.locator('.multiDiffEditor', { hasText: 'notes.txt' }).waitFor();
		await screen('edits-2-files');
		const one = page.locator('.multiDiffEntry', { hasText: 'server.mjs' });
		await one.locator('.header').hover();
		await one.locator('.header .action-label[aria-label="Undo"]').click();
		await status.filter({ hasText: '2 files' }).waitFor();
		await until(() => !read(file('server.mjs')).includes('/* new */'), 'the one file to go back');
	});
	await check('undoing them all puts files back and deletes new ones', async () => {
		await command('Conn: Undo All Agent Changes');
		await page.locator('.monaco-dialog-box button, .monaco-dialog-box .monaco-button', { hasText: 'Undo Changes' }).click();
		await status.waitFor({ state: 'detached' });
		await until(async () => !await page.locator('.tab', { hasText: 'Agent Changes' }).count(), 'their tab to close');
		await until(() => !fs.existsSync(file('notes.txt')), 'the new file to go');
		await until(() => read(file('index.html')).includes('Your cart'), 'the old text');
	});
	await check('unsaved work is not touched', async () => {
		await page.keyboard.press('Control+P');
		await page.locator('.quick-input-widget input').first().fill('index.html');
		await page.locator('.quick-input-list .monaco-list-row', { hasText: 'index.html' }).first().waitFor();
		await page.keyboard.press('Enter');
		await line('Your cart').click();
		await page.keyboard.press('Control+Home');
		await page.keyboard.type('<!-- mine -->');
		await turn('edit index.html: <h1>Your cart</h1> => <h1>Your sack</h1>', 'Beside yours.');
		await page.waitForTimeout(800);
		await line('mine').waitFor();
		expect(read(file('index.html')).includes('Your sack') && !await status.count(), 'it is up for review');
		await command('File: Revert File');
		await line('Your sack').waitFor();
	});
	await check('no errors thrown', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
});
