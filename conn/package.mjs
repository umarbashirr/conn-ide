// Puts Conn and the editor together as one app, and makes its installers, for
// the system it runs on (Linux and Windows on x64, macOS on Apple silicon):
//   conn/package.sh [--dir], which builds the editor first
// --dir stops at the app's folder: .build/conn-app/app, or conn.app on macOS.
//
// The result has the names and the places of the Conn it replaces: package conn
// in /opt/conn, started by /opt/conn/conn; conn.exe in Programs\conn; conn.app.
// So the updater in every Conn people already have installs this one, and so do
// install.sh and conn-setup.exe. The editor is in resources/app and Conn in
// resources/conn. Conn's own packager (electron-builder, in ../conn) makes both.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

const root = path.resolve(import.meta.dirname, '..');
const conn = path.resolve(process.env.CONN_APP_ROOT ?? path.join(root, '../conn'));
const work = path.join(root, '.build/conn-app');
const onnx = (...others) => others.map((files) => `!node_modules/onnxruntime-node/${files}`);
const system = {
	linux: {
		editor: 'VSCode-linux-x64', program: 'conn', app: 'app', resources: 'resources',
		// Conn's speech and search run on the processor, so the 380 MB for NVIDIA cards stay out, and so does what is for other systems.
		unused: onnx('bin/napi-v6/{darwin,win32}/**', 'bin/napi-v6/linux/arm64/**', '**/libonnxruntime_providers_{cuda,tensorrt}.so'),
		flag: '--linux', packed: 'linux-unpacked/resources', installers: ['AppImage', 'deb'],
	},
	win32: {
		editor: 'VSCode-win32-x64', program: 'Conn.exe', app: 'app', resources: 'resources',
		unused: onnx('bin/napi-v6/{darwin,linux}/**', 'bin/napi-v6/win32/arm64/**'),
		flag: '--win', packed: 'win-unpacked/resources', installers: ['nsis'],
	},
	darwin: {
		editor: 'VSCode-darwin-arm64/Conn.app', program: 'Contents/MacOS/Conn', app: 'conn.app', resources: 'Contents/Resources',
		unused: onnx('bin/napi-v6/{linux,win32}/**', 'bin/napi-v6/darwin/x64/**'),
		flag: '--mac', packed: 'mac-arm64/conn.app/Contents/Resources', installers: ['dmg'],
	},
}[process.platform];
const editor = path.join(root, '..', system.editor);
const app = path.join(work, system.app);
const at = (...p) => path.join(app, ...p);
const resources = (...p) => at(system.resources, ...p);
const { build, version } = JSON.parse(fs.readFileSync(path.join(conn, 'package.json'), 'utf8'));
if (!fs.existsSync(path.join(editor, system.program))) { throw new Error(`no editor in ${editor}: run the gulp task first`); }
if (!fs.existsSync(path.join(conn, 'build/renderer/index.html'))) { throw new Error(`Conn's window is not built: run npx vite build in ${conn}`); }

// With its links as they are, which macOS's frameworks are made of.
const copy = (from, to) => process.platform === 'win32' ? fs.cpSync(from, to, { recursive: true }) : execFileSync('cp', ['-a', from, to]);
fs.mkdirSync(work, { recursive: true });
const builder = (name, config, ...args) => {
	const file = path.join(work, `${name}.json`);
	fs.writeFileSync(file, JSON.stringify({ ...build, ...config, npmRebuild: false }, null, '\t'));
	execFileSync(process.execPath, [path.join(conn, 'node_modules/electron-builder/cli.js'), system.flag, ...args, '--projectDir', conn, '--config', file, '--publish', 'never'], { stdio: ['ignore', process.env.CI ? 'inherit' : 'ignore', 'inherit'] });
};

// Conn's files, packed as for a release of its own. Only its resources are used.
builder('conn', { files: [...build.files, ...system.unused], directories: { ...build.directories, output: path.join(work, 'conn') }, afterPack: path.join(conn, build.afterPack) }, '--dir');

fs.rmSync(app, { recursive: true, force: true });
copy(editor, app);
// 390 MB of maps, for debugging.
for (const name of fs.readdirSync(app, { recursive: true })) { if (name.endsWith('.map')) { fs.rmSync(at(name)); } }
const packed = path.join(work, 'conn', system.packed);
fs.mkdirSync(resources('conn'));
for (const name of fs.readdirSync(packed)) {
	// The rest is Electron's, of which the editor has its own.
	if (/^app\.asar/.test(name)) { copy(path.join(packed, name), resources('conn', name)); }
	else if (/\.(json|png)$/.test(name) && !fs.existsSync(resources(name))) { copy(path.join(packed, name), resources(name)); }
}

// Where Conn's files used to be, for what still looks there: install.sh and the package's own script for the
// `conn` command, the updater for install.sh, and the .mcp.json files `conn setup` wrote for the server. The
// archive must have no package.json, or Electron would start it in place of the editor.
const old = resources('app.asar.unpacked');
fs.mkdirSync(path.join(old, 'cli'), { recursive: true });
fs.copyFileSync(path.join(root, 'conn/cli.js'), path.join(old, 'cli/conn.js'));
if (process.platform === 'linux') { fs.copyFileSync(path.join(conn, 'install.sh'), path.join(old, 'install.sh')); }
const stub = path.join(work, 'old-paths');
fs.rmSync(stub, { recursive: true, force: true }); fs.mkdirSync(path.join(stub, 'mcp'), { recursive: true });
fs.writeFileSync(path.join(stub, 'mcp/server.js'), `'use strict';\nrequire(require('path').join(__dirname, '../../conn/app.asar/mcp/server.js'));\n`);
await createRequire(path.join(conn, 'package.json'))('@electron/asar').createPackage(stub, resources('app.asar'));

if (process.platform === 'linux') {
	// The editor's program, started through Conn's script that sees to the sandbox.
	fs.renameSync(at('conn'), at('conn.real'));
	fs.copyFileSync(path.join(conn, 'scripts/linux-sandbox-wrapper.sh'), at('conn'));
	fs.chmodSync(at('conn'), 0o755);
	if (!fs.existsSync(at('chrome-sandbox'))) { fs.copyFileSync(path.join(root, '.build/electron', fs.existsSync(path.join(root, '.build/electron/chrome-sandbox')) ? 'chrome-sandbox' : 'chrome-sandbox.unused'), at('chrome-sandbox')); }
	fs.chmodSync(at('chrome-sandbox'), 0o755);
}
if (process.platform === 'win32') {
	// By way of another name: Windows sees no difference between the two.
	fs.renameSync(at('Conn.exe'), at('conn.exe.new')); fs.renameSync(at('conn.exe.new'), at('conn.exe'));
	const rcedit = promisify(createRequire(path.join(root, 'package.json'))('rcedit'));
	await rcedit(at('conn.exe'), { 'file-version': version, 'product-version': version });
	// The `conn` command is Conn's, in a Command Prompt and in Git Bash.
	fs.rmSync(at('bin'), { recursive: true, force: true }); fs.mkdirSync(at('bin'));
	fs.copyFileSync(path.join(conn, 'build/conn.cmd'), at('bin/conn.cmd'));
	fs.writeFileSync(at('bin/conn'), '#!/usr/bin/env sh\napp=$(cd "$(dirname "$0")/.." && pwd)\nELECTRON_RUN_AS_NODE=1 exec "$app/conn.exe" "$(cygpath -w "$app/resources/app.asar.unpacked/cli/conn.js")" "$@"\n');
}
if (process.platform === 'darwin') {
	// What the editor's "Install 'conn' command in PATH" links to.
	const command = resources('app/bin/code');
	fs.writeFileSync(command, fs.readFileSync(command, 'utf8').replace('$CONTENTS/Resources/app/out/cli.js', '$CONTENTS/Resources/app.asar.unpacked/cli/conn.js'));
	for (const name of fs.readdirSync(resources('conn/app.asar.unpacked'), { recursive: true })) { if (name.endsWith('/spawn-helper')) { fs.chmodSync(resources('conn/app.asar.unpacked', name), 0o755); } }
	const says = { CFBundleShortVersionString: version, CFBundleVersion: version, ...build.mac.extendInfo };
	for (const [key, value] of Object.entries(says)) { execFileSync('plutil', ['-replace', key, '-string', value, at('Contents/Info.plist')]); }
	// Signed by nobody, as Conn for macOS always was. Without even that, an Apple silicon Mac does not start it.
	execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
	execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
}
console.log(`Conn ${version} is in ${app}`);

if (!process.argv.includes('--dir')) {
	const out = path.join(work, 'installers');
	fs.rmSync(out, { recursive: true, force: true });
	builder('installers', {
		directories: { ...build.directories, output: out },
		afterPack: undefined,
		// What the editor's own native parts need on top of Conn's.
		deb: { ...build.deb, depends: [...build.deb.depends, 'libkrb5-3', 'libgssapi-krb5-2', 'libxkbfile1'] },
	}, ...system.installers, '--prepackaged', app);
	for (const name of fs.readdirSync(out).filter((name) => /\.(deb|AppImage|exe|dmg)$/.test(name))) { console.log(path.join(out, name), Math.round(fs.statSync(path.join(out, name)).size / 1e6), 'MB'); }
}
