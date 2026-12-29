// Puts Conn and the editor together as one app, and makes its installers:
//   conn/package.sh [--dir], which builds the editor first
// --dir stops at the app's folder, .build/conn-app/app.
//
// The result has the names and the places of the Conn it replaces: package conn
// in /opt/conn, started by /opt/conn/conn. So the updater in every Conn people
// already have installs this one, and so does install.sh. The editor is in
// resources/app and Conn in resources/conn. Conn's own packager (electron-builder,
// in ../conn) makes both.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const conn = path.resolve(process.env.CONN_APP_ROOT ?? path.join(root, '../conn'));
const editor = path.join(root, '../VSCode-linux-x64');
const work = path.join(root, '.build/conn-app');
const app = path.join(work, 'app');
const at = (...p) => path.join(app, ...p);
const { build, version } = JSON.parse(fs.readFileSync(path.join(conn, 'package.json'), 'utf8'));
if (!fs.existsSync(path.join(editor, 'conn'))) { throw new Error(`no editor in ${editor}: run the gulp task first`); }
if (!fs.existsSync(path.join(conn, 'build/renderer/index.html'))) { throw new Error(`Conn's window is not built: run npx vite build in ${conn}`); }

fs.mkdirSync(work, { recursive: true });
const builder = (name, config, ...args) => {
	const file = path.join(work, `${name}.json`);
	fs.writeFileSync(file, JSON.stringify({ ...build, ...config, npmRebuild: false }, null, '\t'));
	execFileSync(process.execPath, [path.join(conn, 'node_modules/electron-builder/cli.js'), '--linux', ...args, '--projectDir', conn, '--config', file, '--publish', 'never'], { stdio: ['ignore', 'ignore', 'inherit'] });
};

// Conn's files, packed as for a release of its own. Only its resources are used.
// Conn's speech and search run on the processor, so the 380 MB for NVIDIA cards and other systems stay out.
const unused = ['bin/napi-v6/{darwin,win32}/**', 'bin/napi-v6/linux/arm64/**', '**/libonnxruntime_providers_{cuda,tensorrt}.so'].map((files) => `!node_modules/onnxruntime-node/${files}`);
builder('conn', { files: [...build.files, ...unused], directories: { ...build.directories, output: path.join(work, 'conn') }, afterPack: path.join(conn, build.afterPack) }, '--dir');

fs.rmSync(app, { recursive: true, force: true });
execFileSync('cp', ['-a', editor, app]);
// 390 MB of maps, for debugging.
for (const name of fs.readdirSync(app, { recursive: true })) { if (name.endsWith('.map')) { fs.rmSync(at(name)); } }
const packed = path.join(work, 'conn/linux-unpacked/resources');
fs.mkdirSync(at('resources/conn'));
for (const name of fs.readdirSync(packed)) { execFileSync('cp', ['-a', path.join(packed, name), at('resources', /^app\.asar/.test(name) ? 'conn' : '.', name)]); }

// Where Conn's files used to be, for what still looks there: install.sh and the package's own script for the
// `conn` command, the updater for install.sh, and the .mcp.json files `conn setup` wrote for the server. The
// archive must have no package.json, or Electron would start it in place of the editor.
const old = at('resources/app.asar.unpacked');
fs.mkdirSync(path.join(old, 'cli'), { recursive: true });
fs.copyFileSync(path.join(root, 'conn/cli.js'), path.join(old, 'cli/conn.js'));
fs.copyFileSync(path.join(conn, 'install.sh'), path.join(old, 'install.sh'));
const stub = path.join(work, 'old-paths');
fs.rmSync(stub, { recursive: true, force: true }); fs.mkdirSync(path.join(stub, 'mcp'), { recursive: true });
fs.writeFileSync(path.join(stub, 'mcp/server.js'), `'use strict';\nrequire(require('path').join(__dirname, '../../conn/app.asar/mcp/server.js'));\n`);
await createRequire(path.join(conn, 'package.json'))('@electron/asar').createPackage(stub, at('resources/app.asar'));

// The editor's program, started through Conn's script that sees to the sandbox.
fs.renameSync(at('conn'), at('conn.real'));
fs.copyFileSync(path.join(conn, 'scripts/linux-sandbox-wrapper.sh'), at('conn'));
fs.chmodSync(at('conn'), 0o755);
if (!fs.existsSync(at('chrome-sandbox'))) { fs.copyFileSync(path.join(root, '.build/electron', fs.existsSync(path.join(root, '.build/electron/chrome-sandbox')) ? 'chrome-sandbox' : 'chrome-sandbox.unused'), at('chrome-sandbox')); }
fs.chmodSync(at('chrome-sandbox'), 0o755);
console.log(`Conn ${version} is in ${app}`);

if (!process.argv.includes('--dir')) {
	const out = path.join(work, 'installers');
	fs.rmSync(out, { recursive: true, force: true });
	builder('installers', {
		directories: { ...build.directories, output: out },
		afterPack: undefined,
		// What the editor's own native parts need on top of Conn's.
		deb: { ...build.deb, depends: [...build.deb.depends, 'libkrb5-3', 'libgssapi-krb5-2', 'libxkbfile1'] },
	}, 'AppImage', 'deb', '--prepackaged', app);
	for (const name of fs.readdirSync(out).filter((name) => /\.(deb|AppImage)$/.test(name))) { console.log(path.join(out, name), Math.round(fs.statSync(path.join(out, name)).size / 1e6), 'MB'); }
}
