// Times what a person waits for, and what the app costs while it sits there.
//   . conn/dev-env.sh; xvfb-run -a -s "-screen 0 1600x1000x24" node conn/bench.mjs [run.sh | the built app] [runs] [--idle] [--first] [--slow]
// --first times first starts, each on a new profile folder, as on a new computer.
// --slow keeps the app to the two slowest cores and 3 GB, which is about what a cheap computer has for it.
// Two apps with a comma between take turns, which is the way to compare them: a laptop's speed changes by the minute.
// --idle also waits until the launch is over, 50 s in, and measures what it costs then.
// Each run is a warm start on a real profile folder: the first one, which makes that and in which
// every agent is asked what it offers, is left out. Times are from the
// start of the process. A run in which something did not come up counts as an error and not as a fast one.
import { _electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const connRoot = process.env.CONN_APP_ROOT ?? path.join(root, '../conn');
const args = process.argv.slice(2).filter((a) => !['--idle', '--first', '--slow'].includes(a)), idle = process.argv.includes('--idle'), fresh = process.argv.includes('--first'), slow = process.argv.includes('--slow');
const targets = (args[0] ?? path.join(root, 'conn/run.sh')).split(',').map((t) => path.resolve(t));
const runs = Number(args[1] ?? 5);
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
// The profile folder of each app stays for an hour, for the next time.
let target, tmp, env;
const at = (...p) => path.join(tmp, ...p);
const use = (n) => {
	target = targets[n];
	tmp = path.join(os.tmpdir(), `conn-ide-bench-${createHash('sha1').update(target).digest('hex').slice(0, 8)}`);
	const dev = target.endsWith('run.sh');
	env = { ...process.env, HOME: at('home'), ...(dev && { CONN_APP_ROOT: connRoot }) };
	env.CONN_IDE_TOOLCHAIN ??= path.join(os.homedir(), '.cache/conn-ide-toolchain');
	for (const k of Object.keys(env)) { if (/^(CLAUDE|ANTHROPIC|ELECTRON_RUN_AS_NODE$|WAYLAND_DISPLAY$|XDG_CONFIG_HOME$|XDG_RUNTIME_DIR$|DBUS_SESSION_BUS_ADDRESS$)/.test(k)) { delete env[k]; } }
	if (!fresh && Date.now() - (fs.statSync(at('made'), { throwIfNoEntry: false })?.mtimeMs ?? 0) < 3600_000) { return false; }
	fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	fs.mkdirSync(at('home/.conn'), { recursive: true });
	fs.cpSync(path.join(root, '../conn/.claude/skills/verify/fixtures/shop'), at('shop'), { recursive: true });
	for (const a of [['init', '-q'], ['add', '.'], ['commit', '-qm', 'start']]) { execFileSync('git', ['-c', 'user.name=b', '-c', 'user.email=b@localhost', ...a], { cwd: at('shop') }); }
	fs.writeFileSync(at('home/.zshrc'), '');
	fs.writeFileSync(at('home/.conn/settings.json'), JSON.stringify({ onboarding: { done: true, step: 0, version: 1 }, tours: { off: true } }));
	return true;
};

// By the home folder in their environment, and what those started: a page's process keeps its own to itself.
const ours = () => {
	const all = fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid);
	const mine = new Set(all.filter((pid) => read(`/proc/${pid}/environ`).includes(`HOME=${at('home')}`)));
	const parents = new Map(all.map((pid) => [pid, read(`/proc/${pid}/stat`).split(') ').pop().split(' ')[1]]));
	const under = (pid) => mine.has(pid) || (parents.has(pid) && under(parents.get(pid)));
	return all.filter(under);
};
const sweep = () => { for (const pid of ours()) { try { process.kill(Number(pid), 'SIGKILL'); } catch { } } };
const cpu = () => new Map(ours().map((pid) => { const f = read(`/proc/${pid}/stat`).split(') ').pop().split(' '); return [pid, 10 * (Number(f[11] || 0) + Number(f[12] || 0))]; }));
const spent = (before, after) => [...after].reduce((sum, [pid, ms]) => sum + ms - (before.get(pid) ?? 0), 0); // one that ended meanwhile is left out
const memory = () => ours().reduce((sum, pid) => sum + Number(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0), 0) / 1024;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// What else runs on the computer changes a time more than most fixes do. Waits for a quiet moment, and says how quiet.
const busy = async () => { const at = () => { const f = read('/proc/stat').split('\n')[0].split(/\s+/).slice(1).map(Number); return [f[3] + f[4], f.reduce((a, b) => a + b, 0)]; }; const [i, t] = at(); await wait(2000); const [j, u] = at(); return 100 * (1 - (j - i) / (u - t)); };
const quiet = async () => { let now; for (let n = 0; n < 12 && (now = await busy()) > 12; n++) { } return now; };

const launcher = (first) => {
	if (!slow || first) { return target; }
	const speed = (n) => Number(read(`/sys/devices/system/cpu/cpu${n}/cpufreq/cpuinfo_max_freq`));
	const cores = [...os.cpus().keys()].sort((a, b) => speed(a) - speed(b) || b - a).slice(0, 2);
	const file = `${tmp}.sh`;
	fs.writeFileSync(file, `#!/bin/sh\nexport XDG_RUNTIME_DIR=/run/user/$(id -u)\nexec systemd-run --user --scope -q -p MemoryMax=3G env -u XDG_RUNTIME_DIR taskset -c ${cores} '${target}' "$@"\n`, { mode: 0o755 });
	return file;
};

const once = async (first) => {
	const others = await quiet();
	const from = performance.now();
	const app = await _electron.launch({
		executablePath: launcher(first), cwd: root, env, timeout: 60000, chromiumSandbox: true,
		args: [at('shop'), at('shop/index.html'), '--disable-gpu', '--disable-workspace-trust', '--skip-release-notes', '--password-store=basic', `--user-data-dir=${at('data')}`, `--extensions-dir=${at('ext')}`]
	});
	const got = { others };
	const reach = async (name, fn) => {
		for (; ;) {
			if (await fn().catch(() => false)) { got[name] = performance.now() - from; return; }
			if (performance.now() - from > 60000) { throw new Error(`no ${name}`); }
			await wait(15);
		}
	};
	const pages = (re) => app.context().pages().filter((p) => re.test(p.url()));
	try {
		const seen = (selector) => () => Promise.any(pages(/workbench/).map(async (p) => { if (!await p.evaluate((s) => !![...document.querySelectorAll(s)].find((e) => e.offsetHeight), selector)) { throw new Error('not yet'); } return true; }));
		await Promise.all([
			reach('window', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))),
			reach('files', seen('.explorer-folders-view .monaco-list-row')),
			reach('text', seen('.monaco-editor .view-line')),
			reach('chat', () => app.evaluate(async ({ BrowserWindow }) => {
				const view = BrowserWindow.getAllWindows().flatMap((w) => w.contentView.children).find((v) => /build\/renderer\/index\.html/.test(v.webContents?.getURL()));
				return !!view?.getVisible() && view.webContents.executeJavaScript('!!document.querySelector("#composer [contenteditable=true]")?.offsetHeight');
			}))
		]);
		if (idle || first) {
			// Once what the launch put off is over too.
			await wait(Math.max(0, 50000 - (performance.now() - from)));
			const before = cpu();
			await wait(5000);
			const after = cpu();
			got.idle = spent(before, after) / 50; // percent of one core
			got.memory = memory();
			got.processes = ours().length;
			if (idle && !first) {
				for (const [pid, ms] of after) { console.log(`    ${String((ms - (before.get(pid) ?? 0)) / 50).padStart(5)} %  ${String(Math.round(Number(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0) / 1024)).padStart(4)} MB  ${read(`/proc/${pid}/cmdline`).replaceAll('\0', ' ').replace(/--(?:enable-crash|user-data|field-trial|shared-files|metrics|variations|trace)\S*/g, '').slice(0, 150)}`); }
			}
		}
	} finally {
		await Promise.race([app.close().catch(() => { }), wait(5000)]);
		sweep();
	}
	return got;
};

let errors = 0;
const all = targets.map(() => []);
const load = os.loadavg()[0];
const attempt = async (n, first) => {
	try {
		const got = await once(first);
		if (first) { fs.writeFileSync(at('made'), ''); return; }
		all[n].push(got);
		console.log(`${targets.length > 1 ? `${n + 1}: ` : ''}${Object.entries(got).map(([k, v]) => `${k} ${Math.round(v)}`).join('  ')}`);
	} catch (e) { errors++; console.log(`${target} failed: ${e.message}`); }
};
if (!fresh) { for (const n of targets.keys()) { if (use(n)) { await attempt(n, true); } } }
for (let i = 0; i < runs; i++) { for (const n of targets.keys()) { use(n); await attempt(n); } }
const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1];
for (const [n, results] of all.entries()) {
	console.log(targets[n]);
	for (const name of Object.keys(results[0] ?? {})) {
		const list = results.map((r) => r[name]);
		console.log(`  ${name.padEnd(10)} median ${Math.round(middle(list))}  range ${Math.round(Math.min(...list))}-${Math.round(Math.max(...list))}  ${{ others: '% of the computer', idle: '% of a core', memory: 'MB', processes: '' }[name] ?? 'ms'}`);
	}
}
console.log(`${all.flat().length} runs, ${errors} errors, load ${load.toFixed(1)}`);
process.exit(errors ? 1 : 0);
