// First-run setup in the agent window: nothing of it is under the switch to the
// editor or the window's buttons, and it ends in the app.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check-setup.mjs [folder for screenshots]
import { agentWindow, app, check, conn, expect, run, screen, until, whole } from './lib.mjs';

// What of setup's own is under the switch or the buttons beside it.
const covered = (all) => all.evaluate(() => {
	const box = (el) => el.getBoundingClientRect();
	const tops = [...document.querySelectorAll('#conn-ide-switch, #window-controls')].map(box);
	const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
	const own = [...document.querySelectorAll('[data-slot=onboarding] :is(button, h1, p, span, a)')];
	return { tops: tops.length, own: own.length, hits: own.filter((el) => box(el).width && tops.some((t) => hit(box(el), t))).map((el) => el.textContent) };
});

await run(async (page) => {
	let all;
	await check('the agent window opens on setup', async () => {
		await conn();
		await page.locator('.conn-switch button', { hasText: 'Agent' }).click();
		await until(async () => (await agentWindow()).visible, 'the agent window');
		all = await whole();
		await all.locator('[data-slot=onboarding][data-step=agent] [data-agent]').first().waitFor();
	});
	for (const [step, next] of [['agent', 'Continue'], ['use', 'Start using Conn']]) {
		await check(`nothing of the ${step} step is under the switch`, async () => {
			await all.locator(`[data-slot=onboarding][data-step=${step}]`).waitFor();
			await all.locator('#conn-ide-switch').waitFor();
			const { tops, own, hits } = await covered(all);
			expect(tops && own, `${tops} at the top, ${own} in setup`);
			expect(!hits.length, `covered: ${hits.join(', ')}`);
			await screen(`setup-${step}`);
			await all.getByRole('button', { name: next }).click();
		});
	}
	await check('it ends in the app, with nothing else open', async () => {
		await all.locator('[data-slot=onboarding]').waitFor({ state: 'detached' });
		await all.locator('#composer').waitFor();
		const count = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length);
		expect(count === 2, `${count} windows are open`);
		await screen('setup-done');
	});
	await check('the tour has a step for the switch', async () => {
		expect(!(await all.locator('[data-slot=tour]').count()), 'the tour started by itself');
		await all.evaluate(() => window.connTour());
		for (let i = 0; i < 3; i++) { await all.locator('[data-slot=tour-next]').click(); }
		await all.getByText('The code editor').waitFor();
		await screen('setup-tour');
		await all.locator('[data-slot=tour-next]').click();
		await all.locator('[data-slot=tour]').waitFor({ state: 'detached' });
	});
});
