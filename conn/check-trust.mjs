// Whether a folder is trusted is asked once, in the middle of the editor and never in the chat's column, and the
// answer goes for the agents and for the editor. So does one given to the editor, and one taken back.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-trust.mjs [folder for screenshots]
import { at, check, conn, errors, expect, project, read, run, screen, settingsPage, until } from './lib.mjs';

const trusted = () => (JSON.parse(read(at('home/.conn/trusted-folders.json')) || '{}').folders ?? []).includes(project);

await run(async (page) => {
	const dialog = page.locator('.monaco-dialog-box');
	const button = (text) => dialog.locator('.monaco-button', { hasText: text });
	const restricted = page.locator('.statusbar-item', { hasText: 'Restricted Mode' });
	const chat = await conn();
	const strip = chat.locator('[data-slot=trust-strip]');
	const gone = (what) => what.waitFor({ state: 'detached' });

	await check('a folder with something in it that runs is asked about in the middle of the editor', async () => {
		await dialog.waitFor();
		const text = await dialog.innerText();
		expect(text.includes('Do you trust the files in shop?') && text.includes("An MCP server (shop'[tools](https://example.com))"), text);
		expect(!await dialog.locator('a[href*="example.com"], a[data-href*="example.com"]').count(), 'a name in the folder became a link');
		const [box, window] = [await dialog.boundingBox(), await page.evaluate(() => innerWidth)];
		expect(Math.abs(box.x + box.width / 2 - window / 2) < 4, `it is at ${box.x}, ${box.width} wide, in ${window}`);
		await screen('trust-1-asked');
	});
	await check('and not in the chat', async () => expect(!await chat.locator('[data-trust-dialog]').count(), 'it is there too'));
	await check('what is in it can be read first', async () => {
		await button('See What Is in It').click();
		await dialog.locator('text=--one').waitFor();
		await screen('trust-2-details');
	});
	await check('kept restricted, nothing is trusted, and it is not asked again', async () => {
		await button('Keep Restricted').click();
		await gone(dialog); await gone(strip);
		await chat.reload(); await conn(); await new Promise((r) => setTimeout(r, 1500));
		expect(!trusted() && !await dialog.count(), 'it was');
		await restricted.waitFor();
	});
	await check('trusted for a terminal, it is for the agents too', async () => {
		await page.bringToFront(); await page.locator('.explorer-folders-view').click();
		await page.keyboard.press('Control+Backquote');
		await button('Trust Folder').click();
		await gone(restricted); await until(trusted, 'Conn to know');
	});
	await check('taken back in Conn\'s settings, it is for the editor too', async () => {
		await chat.evaluate(() => window.connChat.settings('permissions'));
		const settings = await settingsPage();
		await settings.evaluate((dir) => window.conn.trust.revoke(dir), project);
		await restricted.waitFor();
		expect(!trusted(), 'Conn still trusts it');
	});
	const askAgain = async () => { await chat.evaluate(() => localStorage.clear()); await chat.reload(); };
	await check('asked by a terminal and the chat at once, one answer does', async () => {
		const settings = await settingsPage();
		await page.bringToFront(); await page.locator('.explorer-folders-view').click();
		await page.keyboard.press('Control+Shift+Backquote');
		await button('Trust Folder & Continue').waitFor(); await askAgain();
		await new Promise((r) => setTimeout(r, 3000)); // the chat's waits behind it now
		await button('Trust Folder & Continue').click();
		await gone(restricted); await until(trusted, 'Conn to know');
		await new Promise((r) => setTimeout(r, 1500));
		expect(!await dialog.count(), 'the chat asked after it');
		await settings.evaluate((dir) => window.conn.trust.revoke(dir), project); await restricted.waitFor();
	});
	await check('trusted in the question, it is for both, and a terminal asks nothing', async () => {
		await askAgain();
		await button('Trust Folder').click();
		await gone(restricted); await until(trusted, 'Conn to know'); await gone(strip);
		await new Promise((r) => setTimeout(r, 1500));
		expect(!await dialog.count(), 'it asked again');
		await screen('trust-3-trusted');
	});
	await check('no errors thrown', async () => expect(!errors.length, errors[0]));
});
