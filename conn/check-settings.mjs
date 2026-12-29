// Opens Conn's settings in the built app, as a tab beside the code, and changes what agents and models there are.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-settings.mjs [folder for screenshots]
import fs from 'node:fs';
import { at, check, command, conn, errors, expect, placed, press, read, run, screen, settingsPage, until } from './lib.mjs';

fs.mkdirSync(at('home/.claude/skills/tidy-shop'), { recursive: true });
fs.writeFileSync(at('home/.claude/skills/tidy-shop/SKILL.md'), '---\nname: tidy-shop\ndescription: Tidies the shop.\n---\nTidy it.\n');

await run(async (page) => {
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'index.html' }).dblclick({ timeout: 30000 });
	const chat = await conn();
	const tab = page.locator('.tabs-container .tab', { hasText: 'Conn Settings' });
	const head = (at, title) => at.locator('[data-slot=settings-page] h1', { hasText: title }).waitFor();
	const over = async (selector) => {
		const box = await page.locator(selector).boundingBox();
		return until(async () => { const { visible, at } = await placed('settings'); return visible && ['x', 'y', 'width', 'height'].every((k) => Math.abs(at[k] - box[k]) <= 1); }, 'it to be where the editor is');
	};
	let settings;

	await check('its settings cost nothing until they are opened', async () => expect(!(await placed('settings')).made, 'the page is there already'));
	await check('the gear offers them, and they open in a tab', async () => {
		await page.locator('.activitybar .global-activity .action-item, .activitybar .action-item:has([aria-label^="Manage"])').last().click();
		await page.locator('.monaco-menu .action-item', { hasText: 'Conn Settings' }).click();
		await tab.waitFor();
		settings = await settingsPage();
		await over('.conn-settings');
	});
	if (!settings) { throw new Error('no settings'); }
	await check('they start at the agents and their models', async () => {
		await head(settings, 'Claude');
		await settings.locator('[data-slot=settings-cli-tabs] [data-cli]').first().waitFor();
		const [nav, agents] = await settings.evaluate(() => [[...document.querySelectorAll('[data-slot=settings-page] nav button')].map((b) => b.textContent.trim()), document.querySelectorAll('[data-slot=settings-cli-tabs] [data-cli]').length]);
		expect(nav[0] === 'Agents and models' && ['New chats', 'Permissions', 'Apps', 'Skills', 'MCP servers', 'Usage', 'Appearance', 'Vault'].every((n) => nav.includes(n)) && !nav.includes('Teammates'), nav.join());
		return `${agents} agents`;
	});
	await screen('settings-1-agents');
	await check('the tools are there: skills, MCP servers, usage', async () => {
		const nav = (name) => settings.locator('[data-slot=settings-page] nav button', { hasText: name }).click();
		await nav('Skills'); await settings.locator('text=tidy-shop').first().waitFor();
		await nav('MCP servers'); await settings.locator('text=/MCP|server/i').nth(1).waitFor();
		await screen('settings-2-mcp');
		await nav('Usage'); await settings.locator('[data-slot=usage-page]').waitFor();
		await nav('Appearance'); await head(settings, 'Appearance');
	});
	await check('the theme is the editor\'s to choose, and its list is over the tab', async () => {
		await settings.locator('button', { hasText: 'Change theme' }).click();
		await page.locator('.quick-input-widget input[placeholder*="Theme"]').waitFor();
		await until(async () => !(await placed('settings')).visible, 'the page to make way');
		await screen('settings-3-theme');
		await page.keyboard.press('Escape');
		await over('.conn-settings');
	});
	await check('what is to run goes to the editor\'s terminal', async () => {
		await settings.evaluate(() => { window.connIde.command('runInTerminal', 'echo signed > signed.txt'); });
		await until(() => read(at('shop/signed.txt')) === 'signed\n', 'the command to run');
		await over('.conn-settings');
	});
	await check('the chat opens them at what it is about', async () => {
		await chat.evaluate(() => { window.connChat.settings('agent-codex'); });
		await head(settings, 'Codex');
		await chat.evaluate(() => { window.connChat.customize('mcp'); });
		await until(() => settings.evaluate(() => document.querySelector('[data-slot=settings-page] nav [aria-current=page]')?.textContent === 'MCP servers'), 'the MCP servers');
		expect(!await chat.locator('[role=dialog]').count(), 'the chat has a dialog');
	});
	await check('the agent new chats start on is the one of the empty chat beside it', async () => {
		await chat.evaluate(() => { window.connChat.settings('agent'); });
		const agent = settings.locator('[data-slot=field]', { hasText: 'Which CLI the panel drives' }).locator('[data-slot=select-trigger]');
		await agent.click();
		await settings.locator('[role=option]', { hasText: 'Codex' }).click();
		await until(async () => (await agent.textContent()).includes('Codex'), 'the choice to be taken');
		const chip = () => chat.locator('#composer .conn-chip').first().evaluate((e) => [e.textContent, e.querySelector('svg').outerHTML].join());
		const codex = await settings.locator('[data-slot=field] [data-slot=select-trigger] svg').first().evaluate((e) => e.querySelector('path').getAttribute('d'));
		await until(async () => (await chip()).includes(codex), 'the chat to have its sign');
		for (const model of ['gpt-one', 'gpt-two']) {
			await settings.evaluate((model) => window.conn.agent.setModel('check', model, 'codex'), model);
			await until(async () => (await chip()).startsWith(model), `the chat to have ${model}`, 5000).catch(async (e) => { throw new Error(`${e.message}: ${(await chip()).slice(0, 30)}`); });
		}
	});
	await check('it moves along to another group, and makes way for another tab', async () => {
		await command('View: Move Editor into Right Group');
		await until(async () => (await page.locator('.conn-settings').boundingBox())?.x > 500, 'the tab to move');
		await over('.conn-settings');
		await screen('settings-4-narrow');
		await command('View: Move Editor into Left Group');
		await over('.conn-settings');
		await page.locator('.tabs-container .tab', { hasText: 'index.html' }).click();
		await until(async () => !(await placed('settings')).visible, 'the page to make way');
		await tab.click();
		await over('.conn-settings');
	});
	await check('a model hidden there is hidden in the chat', async () => {
		// OpenCode lists models without an account, once it has started. That takes it a while, so this comes late.
		await chat.evaluate(() => { window.connChat.settings('agent-opencode'); });
		await settings.locator('[data-cli=opencode]').click();
		const shown = settings.locator('[data-model-group] [role=switch][aria-checked=true]');
		await shown.first().waitFor({ timeout: 40000 });
		const [there, before] = [() => chat.evaluate(() => JSON.stringify(window.conn.settings.snapshot().opencode)), await shown.count()];
		const was = await there();
		await shown.last().click();
		await until(async () => await there() !== was, 'the chat to hear of it');
		await until(async () => await shown.count() === before - 1, 'it to be off');
		await screen('settings-1-models');
		return `${before} were shown`;
	});
	await check('Ctrl+W in it closes the tab, and ends the page', async () => {
		await settings.locator('[data-slot=settings-search]').click();
		await press('command', 'W', ['control']);
		await tab.waitFor({ state: 'detached' });
		await until(async () => !(await placed('settings')).made, 'the page to end');
		expect((await placed()).visible, 'the chat went as well');
	});
	await check('no errors thrown in Conn', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
});
