/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { join } from '../../../base/common/path.js';

/** The storage of Conn's window, in the data folder. The Conn before this one used the app's own, which here is the editor's. */
export const CONN_PARTITION = 'conn-agent';

/**
 * Takes over from the Conn app that was only the agent view. This one has its data folder, so its browser's sign-ins,
 * its vault and its settings are already in place. All that moves is what its window stored, and that is copied, so
 * that the older Conn still works for someone who goes back to it.
 *
 * Runs before the app is ready, while nothing has the storage open.
 */
/* eslint-disable local/code-no-sync-fs -- Before the app is ready and once in its life: Electron opens the storage as soon as this returns. */
export function takeOver(app: { setName(name: string): void }, userDataPath: string): void {
	// The key to the vault is in the system's keyring under this name. With another, nobody's vault opens.
	app.setName('conn');

	const to = join(userDataPath, 'Partitions', CONN_PARTITION);
	const stored = ['Local Storage', 'IndexedDB'].filter(name => fs.existsSync(join(userDataPath, name)));
	if (!stored.length || fs.existsSync(to)) {
		return;
	}
	const half = `${to}.new`;
	try {
		fs.rmSync(half, { recursive: true, force: true });
		for (const name of stored) {
			fs.cpSync(join(userDataPath, name), join(half, name), { recursive: true });
		}
		fs.renameSync(half, to);
	} catch (error) {
		console.error('[conn] could not bring over what the window stored', error);
	}
}
/* eslint-enable local/code-no-sync-fs */

/** `conn <folder>` names the folder in CONN_CWD. The editor wants it as an argument. */
export function folderFromConn(argv: string[], env: NodeJS.ProcessEnv, hasPaths: boolean): void {
	const folder = env.CONN_CWD;
	delete env.CONN_CWD;
	if (folder && !hasPaths) {
		argv.splice(1, 0, folder); // before the flags, or the last of them takes it for its value
	}
}
