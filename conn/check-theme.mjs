// Picks themes in the built app and compares what the chat and the agent window are drawn in with the editor.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-theme.mjs [folder for screenshots]
import { ask, check, command, conn, errors, expect, run, screen, settingsPage, until, whole } from './lib.mjs';

const near = (a, b) => a.length > 2 && a.slice(0, 3).every((n, i) => Math.abs(n - b[i]) <= 2);
/** What an element is drawn in, as numbers, wherever the color comes from. */
const drawn = (at, selector, property = 'backgroundColor') => at.evaluate(([selector, property]) => {
	const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
	canvas.fillStyle = getComputedStyle([...document.querySelectorAll(selector)].at(-1))[property];
	canvas.fillRect(0, 0, 1, 1);
	return [...canvas.getImageData(0, 0, 1, 1).data];
}, [selector, property]);
const light = ([r, g, b]) => { const [x, y, z] = [r, g, b].map((n) => { n /= 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }); return .2126 * x + .7152 * y + .0722 * z; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((x, y) => y - x); return (x + .05) / (y + .05); };

await run(async (page) => {
	const chat = await conn();
	const pick = async (name) => {
		await page.bringToFront(); await page.locator('.monaco-editor .view-line').first().click();
		await page.keyboard.press('Control+K'); await page.keyboard.press('Control+T');
		await page.locator('.quick-input-widget input[placeholder*="Theme"]').waitFor();
		await page.keyboard.type(name);
		await page.locator('.quick-input-list .monaco-list-row.focused', { hasText: name }).waitFor();
		await page.keyboard.press('Enter');
		await page.locator('.quick-input-widget').waitFor({ state: 'hidden' });
	};
	const same = async (at, selector, theirs, what) => {
		const editor = await drawn(page, theirs);
		await until(async () => near(await drawn(at, selector), editor), `${what} to have the editor's color`, 5000)
			.catch(async (e) => { throw new Error(`${e.message}: ${(await drawn(at, selector)).join()}, not ${editor.join()}`); });
	};
	await ask('say: See `index.html` and [the docs](https://example.com).');
	await chat.locator('[data-streamdown=inline-code]').first().waitFor();
	// As Conn draws a line of code. The stand-in API says one line only, so it cannot send a block.
	await chat.evaluate(() => { document.querySelector('[data-streamdown=inline-code]').parentElement.insertAdjacentHTML('beforeend', '<pre data-streamdown="code-block"><code>' + [['#D73A49', '#F97583', 'const '], ['#005CC5', '#79B8FF', 'total'], ['#24292E', '#E1E4E8', ' = '], ['#032F62', '#9ECBFF', '"4"'], ['#6A737D', '#6A737D', ' // the sum']].map(([light, dark, text]) => `<span style="--sdm-c:${light};--shiki-dark:${dark}">${text}</span>`).join('') + '</code></pre>'); });
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'server.mjs' }).dblclick();
	const word = page.locator('.monaco-editor .view-line span[class^=mtk]', { hasText: /^import/ }).first();
	await word.waitFor();
	const all = await whole();
	// Beside the code, for the two to be seen together.
	await command('Conn Settings');
	const settings = await settingsPage();
	await command('View: Move Editor into Right Group');

	for (const [name, dark] of [['Abyss', true], ['Solarized Light', false], ['Red', true], ['Dark High Contrast', true], ['Conn Light', false], ['Conn Dark', true]]) {
		await check(name, async () => {
			await pick(name);
			await same(chat, '#sheet', '.part.auxiliarybar > .content', 'the chat');
			await until(() => chat.evaluate((dark) => document.documentElement.dataset.theme === (dark ? 'dark' : 'light'), dark), 'the chat to be light or dark');
			expect(contrast(await drawn(chat, '#composer .conn-input', 'color'), await drawn(chat, '#sheet')) >= 4.5, 'its text cannot be read');
			expect(contrast(await drawn(chat, 'a.text-primary', 'color'), await drawn(chat, '#sheet')) >= 3, 'a link cannot be read');
			const keyword = await word.evaluate((e) => getComputedStyle(e).color);
			await until(async () => await chat.evaluate(() => getComputedStyle(document.querySelector('[data-streamdown] span[style*=F97583]')).color) === keyword, 'code to have the editor\'s colors');
			await until(() => all.evaluate((dark) => document.documentElement.dataset.theme === (dark ? 'dark' : 'light'), dark), 'the agent window to be light or dark');
			if (!name.startsWith('Conn')) { await same(all, '#sheet', '.monaco-editor-background', 'the agent window'); }
			await same(settings, '#sheet', '.monaco-editor-background', 'the settings');
			for (const text of ['h1', '[data-slot=settings-page] nav button']) { expect(contrast(await drawn(settings, text, 'color'), await drawn(settings, '#sheet')) >= 3, `${text} in the settings cannot be read`); }
			expect(contrast(await drawn(all, '#composer .conn-input', 'color'), await drawn(all, '#sheet')) >= 4.5, 'the agent window\'s text cannot be read');
		});
		await screen(`theme-${name.toLowerCase().replaceAll(' ', '-')}`);
	}
	await check('no errors thrown', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
});
