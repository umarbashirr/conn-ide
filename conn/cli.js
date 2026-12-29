#!/usr/bin/env node
'use strict';
// The `conn` command. Conn's own commands (conn ., conn go 3000, conn quit) are
// Conn's own code, as they always were. What is meant for an
// editor (a file, a file with --goto, --wait, --diff, --install-extension) goes
// to the editor's command line, so `conn` also works as $EDITOR and as git's.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const isFile = (arg) => { try { return fs.statSync(arg).isFile(); } catch { return false; } };
const first = args[0] ?? '';
const forEditor = first.startsWith('-') ? !['-h', '--help', '--json'].includes(first) : /[./\\]/.test(first) && isFile(first.replace(/(:\d+){1,2}$/, ''));

if (!forEditor) {
	require('../../conn/app.asar.unpacked/cli/conn.js');
} else {
	if (!first.startsWith('-') && !isFile(first)) { args.unshift('--goto'); } // conn src/app.ts:12
	const app = path.dirname(process.execPath);
	const { spawnSync } = require('child_process');
	// The editor's command line starts the app itself, past the script on Linux that knows whether its sandbox can be on.
	const script = process.execPath.replace(/\.real$/, '');
	if (script !== process.execPath && spawnSync(script, ['--sandbox-check']).status) { args.unshift('--no-sandbox'); }
	const { status } = spawnSync(process.execPath, [path.join(app, 'resources/app/out/cli.js'), ...args], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
	process.exit(status ?? 1);
}
