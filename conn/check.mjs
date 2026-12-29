// Drives the built app on a hidden display, with a throwaway HOME, profile and
// project, and prints ok or FAIL for each thing a person would do first.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/check.mjs [folder for screenshots]
import { _electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const shots = path.resolve(process.argv[2] ?? path.join(root, '.build/conn-shots'));
fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-ide-check-'));
const at = (...p) => path.join(tmp, ...p);
const project = at('project');
for (const dir of ['home', 'project/src']) { fs.mkdirSync(at(dir), { recursive: true }); }
fs.writeFileSync(at('project/src/hello.ts'), 'export function greet(name: string): string {\n\treturn `hello ${name}`;\n}\n\nconst wrong: number = greet("conn");\n');
fs.writeFileSync(at('project/README.md'), '# Check project\n\nneedle-in-a-haystack\n');
const git = (...a) => execFileSync('git', ['-c', 'user.name=check', '-c', 'user.email=check@localhost', ...a], { cwd: project });
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'start');

// Without Conn, which has its own checks: this one is about the editor.
const env = { ...process.env, HOME: at('home'), CONN_APP_ROOT: at('none') };
env.CONN_IDE_TOOLCHAIN ??= path.join(os.homedir(), '.cache/conn-ide-toolchain');
if (!env.VSCODE_SKIP_BUILTIN_EXTENSIONS) { console.error('Source conn/dev-env.sh first.'); process.exit(2); }
for (const k of ['ELECTRON_RUN_AS_NODE', 'WAYLAND_DISPLAY', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) { delete env[k]; }
const netlog = at('net.json');

let failed = 0;
const check = async (name, fn) => {
	const from = Date.now();
	try { const note = await fn(); console.log(`ok    ${name}${note ? `  (${note})` : ''}  ${Date.now() - from}ms`); }
	catch (e) { failed++; console.log(`FAIL  ${name}: ${String(e.message ?? e).split('\n')[0]}`); await page?.screenshot({ path: path.join(shots, `fail-${failed}.png`) }).catch(() => { }); }
};
const expect = (ok, why) => { if (!ok) { throw new Error(why); } };

let page;
const started = Date.now();
// Through the launcher people use, with Chromium's sandbox on: skipping either hid a crash at start.
const app = await _electron.launch({
	executablePath: process.env.CONN_BUILT ?? path.join(root, 'conn/run.sh'), cwd: root, env, timeout: 60000, chromiumSandbox: true,
	args: [project, '--disable-gpu', '--disable-workspace-trust', '--skip-release-notes', '--password-store=basic', `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`, `--log-net-log=${netlog}`],
});
const errors = [];
try {
	page = await app.firstWindow();
	page.on('pageerror', (e) => errors.push(e.message));
	page.setDefaultTimeout(15000);
	const shot = (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
	const command = async (text) => {
		await page.keyboard.press('Control+Shift+P');
		const box = page.locator('.quick-input-widget input').first();
		await box.waitFor(); await box.fill(`>${text}`);
		await page.locator('.quick-input-list .monaco-list-row').first().waitFor();
		await page.keyboard.press('Enter');
	};

	await check('opens on the project', async () => {
		await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'README.md' }).waitFor({ timeout: 45000 });
		return `${Date.now() - started}ms from launch, unbundled`;
	});
	if (process.platform === 'linux') {
		await check('runs its pages in the sandbox', async () => {
			const read = (pid, file) => { try { return fs.readFileSync(`/proc/${pid}/${file}`, 'utf8'); } catch { return ''; } };
			const pages = fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).filter((pid) => { const line = read(pid, 'cmdline'); return line.includes('--type=renderer') && line.includes(at('data')); });
			expect(pages.length, 'no page process found');
			for (const pid of pages) {
				const status = read(pid, 'status');
				// In the sandbox a process has a second id, inside its own namespace.
				expect(/^NSpid:\s+\d+\s+\d+/m.test(status) && /^Seccomp:\s+2/m.test(status), `page process ${pid} is not sandboxed`);
			}
		});
	}
	await check('is called Conn', async () => {
		// Not app.getName(): run from source, that is package.json's name.
		const title = await page.title();
		expect(/\bConn\b/.test(title) && !/Visual Studio|Code - OSS/.test(title), title);
		return title;
	});
	await check('wears the Conn theme', async () => {
		// The window draws before its theme extension is read.
		await page.locator('.monaco-workbench[class*=theme-conn-themes]').waitFor();
		const cls = await page.locator('.monaco-workbench').getAttribute('class');
		expect(/theme-conn-themes-conn-(dark|light)/.test(cls), cls);
		return /conn-dark/.test(cls) ? 'dark' : 'light';
	});
	await check('draws its icons', async () => {
		const loaded = await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((f) => /codicon/.test(f.family) && f.status === 'loaded'); });
		expect(loaded, 'the icon font did not load');
	});
	await check('shows no Copilot', async () => {
		await page.waitForTimeout(3000);
		const seen = await page.evaluate(() => [...document.querySelectorAll('[aria-label], .label-name, .pane-header')].filter((e) => e.getClientRects().length).map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.textContent}`.trim().slice(0, 90)).filter((t) => /copilot|\bchat\b|agents? window|sign in to use ai/i.test(t) && !/^(Active View Switcher )?(New Chat|Conn)\b|Conn Chat/.test(t)));
		expect(!seen.length, [...new Set(seen)].join(' | '));
	});
	await check('says so when Conn itself is missing', async () => { await page.locator('.part.auxiliarybar .conn-message', { hasText: 'Conn did not start' }).waitFor(); });
	await shot('1-open');
	await check('edits and saves a file', async () => {
		await page.keyboard.press('Control+P');
		const box = page.locator('.quick-input-widget input').first();
		await box.waitFor(); await box.fill('hello.ts');
		await page.locator('.quick-input-list .monaco-list-row', { hasText: 'hello.ts' }).first().waitFor();
		await page.keyboard.press('Enter');
		await page.locator('.tab.active', { hasText: 'hello.ts' }).waitFor();
		await page.locator('.monaco-editor .view-lines').first().click();
		await page.keyboard.press('Control+Home');
		await page.keyboard.type('export const typed = 42;\n');
		await page.keyboard.press('Control+S');
		for (let i = 0; i < 50 && !fs.readFileSync(at('project/src/hello.ts'), 'utf8').startsWith('export const typed = 42;'); i++) { await page.waitForTimeout(100); }
		expect(fs.readFileSync(at('project/src/hello.ts'), 'utf8').startsWith('export const typed = 42;'), 'not on disk');
	});
	await check('TypeScript finds the mistake', async () => { await page.locator('.monaco-editor .squiggly-error').first().waitFor({ timeout: 40000 }); });
	await shot('2-editor');
	await check('runs a command in the terminal', async () => {
		await command('Terminal: Create New Terminal');
		await page.locator('.terminal-wrapper.active .xterm-helper-textarea').waitFor({ state: 'attached' });
		await page.waitForTimeout(1500);
		await page.keyboard.type('pwd > from-terminal.txt; command -v copilot >> from-terminal.txt; echo done >> from-terminal.txt\n');
		for (let i = 0; i < 80 && !(fs.existsSync(at('project/from-terminal.txt')) && /^done$/m.test(fs.readFileSync(at('project/from-terminal.txt'), 'utf8'))); i++) { await page.waitForTimeout(100); }
		const [cwd, copilot] = fs.readFileSync(at('project/from-terminal.txt'), 'utf8').split('\n');
		expect(cwd === project, cwd); expect(copilot === 'done' || !copilot.startsWith(root) && !copilot.startsWith(tmp), `a copilot command was added: ${copilot}`);
	});
	await shot('3-terminal');
	await check('finds text across files', async () => {
		await page.keyboard.press('Control+Shift+F');
		await page.locator('.search-view .search-widget textarea').first().fill('needle-in-a-haystack');
		await page.keyboard.press('Enter');
		await page.locator('.search-view .monaco-list-row', { hasText: 'README.md' }).waitFor();
	});
	await check('git sees the edit', async () => {
		await page.keyboard.press('Control+Shift+G'); await page.keyboard.press('G');
		await page.locator('.scm-view .monaco-list-row', { hasText: 'hello.ts' }).waitFor();
	});
	await shot('4-git');
	await check('installs an extension from Open VSX', async () => {
		await page.keyboard.press('Control+Shift+X');
		await page.locator('.extensions-viewlet .monaco-editor').first().click();
		await page.keyboard.type('EditorConfig.EditorConfig');
		const row = page.locator('.extensions-viewlet .monaco-list-row', { hasText: 'EditorConfig' }).first();
		await row.waitFor({ timeout: 30000 });
		await row.locator('.action-label.install, .extension-action.install', { hasText: 'Install' }).first().click();
		const trust = page.locator('.monaco-dialog-box .monaco-button', { hasText: 'Trust' }).first();
		await trust.click({ timeout: 8000 }).catch(() => { });
		for (let i = 0; i < 300 && !fs.readdirSync(at('ext')).some((d) => /^editorconfig/i.test(d)); i++) { await page.waitForTimeout(100); }
		expect(fs.readdirSync(at('ext')).some((d) => /^editorconfig/i.test(d)), 'nothing in the extensions folder');
	});
	await shot('5-extensions');
	await check('no errors thrown in the window', async () => { expect(!errors.length, [...new Set(errors)].slice(0, 3).join(' | ')); });
} finally {
	await app.close().catch(() => { });
}
await new Promise((r) => setTimeout(r, 500));
const hosts = [...new Set([...fs.readFileSync(netlog, 'utf8').matchAll(/"url":"(?:https?|wss?):\/\/([^/":]+)/g)].map((m) => m[1]))].sort();
console.log('hosts contacted:', hosts.join(', ') || 'none');
await check('leaves other agents\' settings alone', async () => { const made = fs.readdirSync(at('home')).filter((f) => /claude|copilot|codex|gemini/i.test(f)); expect(!made.length, `made ${made.join(', ')}`); });
await check('talks to nobody at Microsoft', async () => { const ms = hosts.filter((h) => /microsoft|visualstudio|vscode|azure|msn|bing|live\.com|githubcopilot|applicationinsights/.test(h)); expect(!ms.length, ms.join(', ')); });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
