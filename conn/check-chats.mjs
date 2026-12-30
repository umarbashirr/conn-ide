// The chats beside the code, each in a tab: they go on at the same time, and are there again when the window is.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-chats.mjs [folder for screenshots]
import { app, ask, check, command, conn, errors, expect, press, run, screen, until } from './lib.mjs';

await run(async (page) => {
	let agent = await conn();
	const tabs = () => page.locator('.conn-tab').evaluateAll((all) => all.map((t) => `${t.classList.contains('checked') ? '*' : ''}${t.querySelector('.conn-tab-title').textContent}${t.querySelector('.conn-tab-state') ? `=${['working', 'waiting', 'finished'].find((s) => t.querySelector(`.${s}`))}` : ''}`).join(' | '));
	const are = async (want) => { let last; await until(async () => want.test(last = await tabs()), `the tabs to be ${want}`, 12000).catch((e) => { throw new Error(`${e.message}, they are ${last}`); }); };
	const tab = (name) => page.locator('.conn-tab', { hasText: name });
	const plus = () => page.locator('.part.auxiliarybar .title-actions .action-label.codicon-add').click();
	const says = (text) => agent.getByText(text, { exact: true }).last();
	const box = agent.locator('#composer [contenteditable="true"]');
	const dialog = (name) => page.locator('.monaco-dialog-box .monaco-button', { hasText: name });

	await check('there is one tab, for a new chat', () => are(/^\*New Chat$/));
	await check('a second chat leaves the first one open, and at work', async () => {
		await ask('wait 9 ;; say: The first is done.');
		await are(/^\*wait 9.*=working$/);
		await plus();
		await are(/^wait 9.*=working \| \*New Chat$/);
		expect(await box.innerText().then((t) => !t.trim()), 'its box is not empty');
	});
	await screen('chats-1-two');
	await check('it has turns of its own meanwhile', async () => {
		await ask('say: The second is done.');
		await says('The second is done.').waitFor();
		await are(/^wait 9.*=working \| \*say: The second/);
	});
	await check('the first says when it is done, until it is looked at', async () => {
		await are(/^wait 9.*=finished \| \*say: The second[^=|]*$/);
		await screen('chats-2-done');
		await box.click(); await agent.keyboard.insertText('half a thought');
		await tab('wait 9').click();
		await says('The first is done.').waitFor();
		await are(/^\*wait 9[^=|]* \| say: The second[^=|]*$/);
		expect(!/half/.test(await box.innerText()), 'the text went along');
		await tab('The second').click();
		await until(async () => /half a thought/.test(await box.innerText()), 'the text to be there again');
	});
	await check('closing one at work asks first', async () => {
		await plus();
		await ask('wait 60 ;; say: Never.');
		await are(/\| \*wait 60.*=working$/);
		await tab('wait 60').locator('.conn-tab-close').click();
		await dialog('Cancel').waitFor(); await screen('chats-3-ask'); await dialog('Cancel').click();
		await are(/\| \*wait 60.*=working$/);
		await tab('wait 60').click({ button: 'middle' });
		await dialog('Stop and Close').click();
		await are(/^wait 9[^|]* \| \*say: The second[^|]*$/);
	});
	await check('Ctrl+PageUp, Ctrl+PageDown and Ctrl+W work in the chat', async () => {
		await press('chat', 'PageUp', ['control']);
		await are(/^\*wait 9[^|]* \| say: The second/);
		await press('chat', 'PageDown', ['control']);
		await are(/^wait 9[^|]* \| \*say: The second/);
		await press('chat', 'W', ['control']);
		await are(/^\*wait 9[^|]*$/);
	});
	await check('the list of past chats opens a closed one in a tab', async () => {
		await page.locator('.part.auxiliarybar .title-actions .action-label.codicon-history').click();
		await page.locator('.quick-input-list .monaco-list-row', { hasText: 'The second' }).click();
		await says('The second is done.').waitFor();
		await are(/^wait 9[^|]* \| \*say: The second[^|]*$/);
	});
	await check('and takes the place of a new chat nobody used', async () => {
		await press('chat', 'W', ['control']); await are(/^\*wait 9[^|]*$/);
		await plus(); await are(/\| \*New Chat$/);
		await page.locator('.part.auxiliarybar .title-actions .action-label.codicon-history').click();
		await page.locator('.quick-input-list .monaco-list-row', { hasText: 'The second' }).click();
		await are(/^wait 9[^|]* \| \*say: The second[^|]*$/);
	});
	await check('many of them scroll, with the one on show in sight', async () => {
		for (const n of [3, 4, 5, 6]) { await plus(); await ask(`say: Number ${n}.`); await says(`Number ${n}.`).waitFor(); }
		await screen('chats-4-many');
		const seen = await page.evaluate(() => { const strip = document.querySelector('.conn-tabs').getBoundingClientRect(), at = document.querySelector('.conn-tab.checked').getBoundingClientRect(), plus = document.querySelector('.part.auxiliarybar .title-actions .codicon-add').getBoundingClientRect(); return { strip: [strip.left, strip.right], at: [at.left, at.right], plus: plus.left }; });
		expect(seen.at[0] >= seen.strip[0] - 1 && seen.at[1] <= seen.strip[1] + 1 && seen.strip[1] <= seen.plus, JSON.stringify(seen));
	});
	await check('a menu closes the others', async () => {
		await tab('Number 6').click({ button: 'right' });
		await page.waitForTimeout(400); // a menu takes no click right after it opens
		await page.locator('.context-view .action-label', { hasText: 'Close Others' }).click();
		await are(/^\*say: Number 6[^|]*$/);
		for (const n of [3, 4]) { await page.locator('.part.auxiliarybar .title-actions .action-label.codicon-history').click(); await page.locator('.quick-input-list .monaco-list-row', { hasText: `Number ${n}` }).click(); await says(`Number ${n}.`).waitFor(); }
		await tab('Number 3').click(); await are(/^say: Number 6[^|]* \| \*say: Number 3[^|]* \| say: Number 4[^|]*$/);
	});
	await check('they are there again when the window is', async () => {
		await command('Developer: Reload Window');
		await until(() => page.locator('.conn-tab').count().then((n) => !n, () => true), 'it to go');
		await page.locator('.conn-tab').first().waitFor({ timeout: 30000 });
		await are(/^say: Number 6[^|]* \| \*say: Number 3[^|]* \| say: Number 4[^|]*$/);
		await says('Number 3.').waitFor();
		await tab('Number 6').click();
		await says('Number 6.').waitFor();
		await are(/^\*say: Number 6[^|]* \| say: Number 3[^|]* \| say: Number 4[^|]*$/);
	});
	await screen('chats-5-again');
	await check('and when its page had to load again', async () => {
		await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => /index\.html\?chat/.test(c.getURL())).forcefullyCrashRenderer());
		await until(() => page.evaluate(() => document.querySelectorAll('.conn-tab').length === 3), 'three tabs');
		agent = undefined; await new Promise((r) => setTimeout(r, 2500));
		await are(/^\*say: Number 6[^|]* \| say: Number 3[^|]* \| say: Number 4[^|]*$/);
		const from = Date.now();
		await until(async () => /Number 6\./.test(await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => /index\.html\?chat/.test(c.getURL())).executeJavaScript('document.querySelector("section#agent")?.innerText'))), 'the chat to be on show', 15000);
		return `${Date.now() - from}ms more`;
	});
	await check('the last one closed leaves a new chat', async () => {
		for (let n = 0; n < 3; n++) { await page.locator('.conn-tab.checked .conn-tab-close').click(); await until(async () => (await tabs()).split(' | ').length === Math.max(1, 2 - n), 'it to close'); }
		await are(/^\*New Chat$/);
	});
	await check('no errors thrown in Conn', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
});
