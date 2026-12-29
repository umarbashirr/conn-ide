// The site's pictures of the app: the packaged one, really doing the work, on
// conn/nordlys. Sharp for screens with twice the pixels, so the display is 3200x2000.
//   . conn/dev-env.sh; CONN_BUILT=$PWD/.build/conn-app/app/conn CONN_PROJECT=$PWD/conn/nordlys CONN_ARGS=--force-device-scale-factor=2 \
//     xvfb-run -a -s "-screen 0 3200x2000x24" node conn/pictures.mjs <folder> <editor | film | agents | asks> [theme]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { app, ask, at, command, conn, env, project, run, until, whole } from './lib.mjs';

const out = path.resolve(process.argv[2]);
const scene = process.argv[3];
const theme = process.argv[4];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let which = /workbench/;
// The window alone, without the desktop round it.
const grab = async () => {
	const { x, y, width, height } = await app.evaluate(({ BrowserWindow }, source) => BrowserWindow.getAllWindows().find((w) => new RegExp(source).test(w.webContents.getURL())).getContentBounds(), which.source);
	return ['-f', 'x11grab', '-draw_mouse', '0', '-video_size', `${width * 2}x${height * 2}`, '-i', `${process.env.DISPLAY}+${x * 2},${y * 2}`];
};
const shot = async (name) => { await wait(700); execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...await grab(), '-frames:v', '1', path.join(out, `${name}.png`)]); console.log(name); };
const script = (...lines) => fs.writeFileSync(at('script.txt'), lines.join('\n'));
// One each, so two of these can run at once.
const port = { film: 3000, agents: 5173 }[scene] ?? (theme ? (theme === 'Abyss' ? 8081 : 8080) : 4321);
const site = `http://localhost:${port}/`;
const inScene = (name) => path.join(project, 'src', name);
const serve = () => spawn(process.execPath, ['server.js'], { cwd: project, env: { ...env, PORT: String(port) }, stdio: 'ignore' });
const LIGHTS = "  aurora({\n    colors: ['#3df5b0', '#8b6cff'],\n    height: 0.42,\n  }),\n";
const MOON = '  moon({ x: 0.8, y: 0.17, size: 0.034 }),\n';
const IMPORT = "import { cabin } from './cabin.js';\n";
const lights = fs.readFileSync(path.join(import.meta.dirname, 'nordlys-after/aurora.js'), 'utf8');

fs.writeFileSync(at('data/User/settings.json'), JSON.stringify({
	'window.dialogStyle': 'custom', 'editor.minimap.enabled': false, 'editor.scrollBeyondLastLine': false, 'editor.fontSize': 13, 'editor.folding': false, 'editor.glyphMargin': false, 'editor.lineNumbersMinChars': 3,
	'editor.lightbulb.enabled': 'off', 'git.blame.statusBarItem.enabled': false, 'breadcrumbs.enabled': false, ...(theme && { 'workbench.colorTheme': theme }),
}));

const editor = async (page) => {
	const film = scene === 'film';
	const server = serve();
	const line = (text) => page.locator('.monaco-editor .view-line', { hasText: text }).first();
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'src' }).first().click({ timeout: 30000 });
	await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'scene.js' }).first().dblclick();
	const agent = await conn();
	await line('Painted from').waitFor();
	// The page beside the code, from a link in the chat. That turn also gets the models known.
	await ask(`say: [Nordlys](${site}) is up.`);
	await agent.locator(`a[href^="${site.slice(0, -1)}"]`).last().click({ timeout: 30000 });
	await page.locator('.tab.active', { hasText: 'Nordlys' }).waitFor({ timeout: 40000 });
	await command('View: Move Editor into Next Group');
	await command('View: Toggle Primary Side Bar Visibility');
	await command('Conn: New Chat');
	await agent.getByText('is up.').last().waitFor({ state: 'detached' });
	await agent.evaluate(() => document.querySelector('#composer [contenteditable="true"]').blur());
	await agent.locator('body').press('Shift+Tab'); // from Ask to Auto
	await line('import { cabin').click();
	await wait(1800);
	if (!film && !theme) { await shot('before'); }

	let camera;
	if (film) { camera = spawn('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', '30', ...await grab(), '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '10', '-pix_fmt', 'yuv420p', path.join(out, 'film.mkv')], { stdio: ['pipe', 'inherit', 'inherit'] }); await wait(1300); }
	const change = (from, to) => `tool Edit ${JSON.stringify({ file_path: inScene('scene.js'), old_string: from, new_string: to })}`;
	script('read src/scene.js', 'wait 0.7',
		`tool Write ${JSON.stringify({ file_path: inScene('aurora.js'), content: lights })}`, 'wait 0.7',
		change(IMPORT, `import { aurora } from './aurora.js';\n${IMPORT}`), 'wait 0.4',
		change(MOON, MOON + LIGHTS), 'wait 1.2',
		'say: The lights are up, green at the foot and violet above, drifting slowly behind the mountains. The lake reflects them too. `src/aurora.js` is new, and `src/scene.js` has one more layer.');
	await line('stars(260)').click(); // the line above has colours in it, which are not text
	await page.keyboard.press('ArrowUp'); await page.keyboard.press('Home'); await page.keyboard.press('Home');
	for (let i = 0; i < 3; i++) { await page.keyboard.press('Shift+ArrowDown'); await wait(130); }
	await wait(500);
	await page.keyboard.press('Control+L');
	await agent.locator('#composer [data-code-chip]').first().waitFor();
	await wait(600);
	for (const c of 'Add northern lights behind the mountains') { await agent.keyboard.insertText(c); await wait(38); }
	if (!film && !theme) { await shot('chip'); }
	await wait(500);
	await agent.keyboard.press('Enter');
	await wait(200);
	await line('/** Draws every layer').click({ position: { x: 4, y: 6 } });
	await agent.getByText('The lights are up').last().waitFor({ timeout: 40000 });
	fs.rmSync(at('script.txt'));
	await line('aurora({').waitFor();
	await wait(900);
	await line('height: 0.42').hover({ position: { x: 20, y: 8 } });
	if (film) {
		await wait(3200);
		await page.locator('.chat-editing-editor-overlay .action-label', { hasText: 'Keep' }).first().click();
		await wait(3800);
		camera.stdin.write('q'); await new Promise((r) => { camera.on('exit', r); });
		server.kill();
		return;
	}
	await shot(`review${theme ? `-${theme.replace(/ /g, '-').toLowerCase()}` : ''}`);
	if (!theme) {
		await command('Conn: Undo All Agent Changes');
		await page.locator('.monaco-dialog-box .monaco-button', { hasText: 'Undo Changes' }).click();
		await line('aurora({').waitFor({ state: 'detached' });
		await line('stars(260)').click();
		await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
		await page.keyboard.press('Control+K');
		await page.locator('.conn-rewrite input').fill('Twice as many, and twinkle slower');
		await shot('inline');
	}
	server.kill();
};

const agents = async (page) => {
	fs.writeFileSync(inScene('aurora.js'), lights);
	fs.writeFileSync(inScene('scene.js'), fs.readFileSync(inScene('scene.js'), 'utf8').replace(IMPORT, `import { aurora } from './aurora.js';\n${IMPORT}`).replace(MOON, MOON + LIGHTS));
	const server = serve();
	await conn();
	const { templateById, fill } = createRequire(path.join(process.env.CONN_APP_ROOT, 'package.json'))('./src/shared/teammate-templates.js');
	await page.locator('.titlebar-container *', { hasText: /^Agent$/ }).last().click();
	const all = await whole();
	which = /build\/renderer\/index\.html$/;
	const made = ['researcher', 'writer', 'chief', 'builder', 'tester'].map((id) => { const t = templateById(id); return { name: t.names[0], role: t.role, color: t.color, mark: t.mark, lead: t.lead, instructions: fill(t.instructions, project), dir: project, provider: 'claude', mode: 'auto' }; });
	for (const t of made) { await all.evaluate((t) => window.conn.teammates.create(t), t); }
	await all.locator('[data-teammate]', { hasText: 'Tess' }).first().click({ timeout: 15000 });
	const actions = [{ tool: 'navigate', url: site }, { tool: 'text' }, { tool: 'console' }, { tool: 'screenshot' }];
	script(`tool mcp__preview__browser_batch ${JSON.stringify({ actions })}`, 'wait 1', 'say: It looks right. The lights sit behind the mountains, the headline stays readable over them, and the console is clean.');
	await wait(600);
	await ask('Open the page and check the northern lights', all);
	await all.getByText('It looks right.').last().waitFor({ timeout: 60000 });
	await all.locator('[data-slot=session-toggle]').click(); // the details make way for the page
	await all.keyboard.press('Control+Shift+B');
	await until(() => all.evaluate(() => !/no models listed/.test(document.body.innerText)), 'the models', 9000).catch(() => { });
	await wait(1000);
	// The page wider than it starts: its divider, dragged.
	const divider = await all.evaluate(() => { const at = [...document.querySelectorAll('[role=separator]')].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 300).sort((a, b) => b.x - a.x)[0]; return { x: at.x + at.width / 2, y: at.y + 300 }; });
	await all.mouse.move(divider.x, divider.y); await all.mouse.down(); await all.mouse.move(divider.x - 190, divider.y, { steps: 12 }); await all.mouse.up();
	await all.locator('#composer [contenteditable="true"]').click(); // out of the address bar
	await wait(2500);
	// A small picture of the hidden page that ends late leaves it at its hidden size.
	await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL() === url).debugger.sendCommand('Emulation.clearDeviceMetricsOverride'), site);
	await wait(1200);
	await shot('agents');
	server.kill();
};

// What a request looks like, in Ask.
const asks = async () => {
	const agent = await conn();
	script('bash: git push --force origin main', 'say: Done.');
	await ask('Push my branch', agent);
	await until(() => agent.getByRole('button', { name: /^Allow/ }).first().isVisible(), 'the card');
	await shot('asks');
};

await run({ agents, asks }[scene] ?? editor);
