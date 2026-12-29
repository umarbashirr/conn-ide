// Quitting and starting again: the chats that were open are there, with the one on show.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-reopen.mjs [folder for screenshots]
import { _electron } from 'playwright-core';
import { app, ask, at, check, conn, env, errors, expect, project, run, screen, until } from './lib.mjs';

const tabsOf = (page) => page.locator('.conn-tab').evaluateAll((all) => all.map((t) => `${t.classList.contains('checked') ? '*' : ''}${t.querySelector('.conn-tab-title').textContent}`).join(' | '));
await run(async (page) => {
	const agent = await conn();
	const says = (text) => agent.getByText(text, { exact: true }).last();
	const plus = () => page.locator('.part.auxiliarybar .title-actions .action-label.codicon-add').click();
	let was;
	await check('three chats are open, with the second on show', async () => {
		for (const n of [1, 2, 3]) { if (n > 1) { await plus(); } await ask(`say: Number ${n}.`); await says(`Number ${n}.`).waitFor(); }
		await page.locator('.conn-tab', { hasText: 'Number 2' }).click();
		await until(async () => /^say: Number 1.*\| \*say: Number 2.*\| say: Number 3/.test(was = await tabsOf(page)), 'the tabs');
	});
	await check('Conn quits', async () => {
		const gone = new Promise((r) => app.process().once('exit', r));
		app.evaluate(({ app }) => app.quit()).catch(() => { });
		await until(() => Promise.race([gone.then(() => true), new Promise((r) => setTimeout(r, 100))]), 'it to end', 15000);
	});
	const again = await _electron.launch({
		executablePath: process.env.CONN_BUILT, env, timeout: 60000, chromiumSandbox: true,
		args: [project, '--disable-gpu', '--disable-workspace-trust', '--skip-release-notes', '--password-store=basic', `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`],
	});
	try {
		const window = await again.firstWindow();
		await check('started again, it has the same tabs', async () => {
			let now;
			await until(async () => (now = await tabsOf(window)) === was, 'the tabs', 25000).catch(() => { throw new Error(`they were ${was}, they are ${now}`); });
		});
		await check('and the same chat on show', () => until(() => again.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => /index\.html\?chat/.test(c.getURL()))?.executeJavaScript('document.querySelector("section#agent")?.innerText ?? ""')).then((t) => /Number 2\./.test(t ?? '')), 'its text'));
		await screen('reopen');
	} finally { await Promise.race([again.close().catch(() => { }), new Promise((r) => setTimeout(r, 5000))]); }
	expect(!errors.length, errors.slice(0, 2).join(' | '));
});
