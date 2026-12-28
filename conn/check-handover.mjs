// With a Conn already running in the background, opening the agent view without
// a folder brings that one forward, every time, and opens here once it is gone.
//   . conn/dev-env.sh; xvfb-run -a node conn/check-handover.mjs
import { _electron } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-ide-handover-'));
fs.mkdirSync(path.join(tmp, 'home/.conn'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'home/.conn/settings.json'), JSON.stringify({ onboarding: { done: true, step: 0, version: 1 }, tours: { off: true } }));
let asked = 0;
const other = http.createServer((req, res) => { if (req.url === '/focus') { asked++; } res.end('{}'); });
await new Promise((r) => other.listen(0, '127.0.0.1', r));
const lock = path.join(tmp, 'home/.conn', process.argv[2] ?? 'routines.lock');
fs.writeFileSync(lock, JSON.stringify({ background: true, url: `http://127.0.0.1:${other.address().port}`, token: 't', pid: process.pid }));

const env = { ...process.env, HOME: path.join(tmp, 'home'), CONN_APP_ROOT: process.env.CONN_APP_ROOT ?? path.join(root, '../conn') };
env.CONN_IDE_TOOLCHAIN ??= path.join(os.homedir(), '.cache/conn-ide-toolchain');
for (const k of ['ELECTRON_RUN_AS_NODE', 'WAYLAND_DISPLAY', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'CONN_CWD']) { delete env[k]; }
setTimeout(() => { console.log('FAIL  took over 50s'); process.exit(1); }, 50000).unref();
const app = await _electron.launch({ executablePath: path.join(root, 'conn/run.sh'), cwd: root, env, timeout: 40000, chromiumSandbox: true, args: ['--disable-gpu', '--password-store=basic', `--user-data-dir=${path.join(tmp, 'data')}`] });
let failed = 0;
const until = async (name, fn, ms = 12000) => {
	for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) { console.log(`ok    ${name}`); return; } await new Promise((r) => setTimeout(r, 100)); }
	failed++; console.log(`FAIL  ${name}`);
};
const page = await app.firstWindow();
await page.locator('.monaco-workbench .activitybar').waitFor({ timeout: 30000 });
const open = async () => {
	await page.keyboard.press('Control+Shift+P');
	await page.locator('.quick-input-widget input').first().fill('>Open Agent View');
	await page.locator('.quick-input-list .monaco-list-row', { hasText: 'Open Agent View' }).first().waitFor();
	await page.keyboard.press('Enter');
};
const here = () => app.windows().some((w) => /build\/renderer\/index\.html/.test(w.url()));
await open(); await until('the running Conn is brought forward', () => asked === 1);
await open(); await until('and again the second time', () => asked === 2);
console.log(here() ? (failed++, 'FAIL  a second Conn opened') : 'ok    none opens here');
fs.unlinkSync(lock);
await open(); await until('with it gone, the view opens here', here);
await Promise.race([app.close().catch(() => { }), new Promise((r) => setTimeout(r, 5000))]);
other.close();
for (const pid of fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid)) {
	try { if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`HOME=${tmp}`)) { process.kill(Number(pid)); } } catch { }
}
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
