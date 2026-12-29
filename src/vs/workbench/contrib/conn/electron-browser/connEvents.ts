/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { ConnEvent } from '../../../../platform/conn/common/conn.js';

// An agent can be at work before the window has restored its editors, and what listens is made after that. Until then
// these wait: an edit that was missed would not be up for review.
const listeners = new Map<ConnEvent, (arg: unknown) => void>();
const waiting = new Map<ConnEvent, unknown[]>();
for (const event of [ConnEvent.Editing, ConnEvent.Edited, ConnEvent.Open, ConnEvent.Review, ConnEvent.Move, ConnEvent.ShowSettings, ConnEvent.ChooseTheme, ConnEvent.Browse, ConnEvent.ShowTab, ConnEvent.Run, ConnEvent.OpenChats, ConnEvent.Pick, ConnEvent.Picking]) {
	waiting.set(event, []);
	ipcRenderer.on(event, (_event: unknown, arg: unknown) => {
		const listener = listeners.get(event);
		if (listener) {
			listener(arg);
		} else {
			waiting.get(event)?.push(arg);
		}
	});
}

/** Listens to what Conn asks of this window, from the first on. One listener each. */
export function onConnEvent<T>(event: ConnEvent, listener: (arg: T) => void): IDisposable {
	if (!waiting.has(event)) {
		throw new Error(`Nothing hears ${event}. It has to be in the list above.`);
	}
	listeners.set(event, arg => listener(arg as T));
	for (const arg of waiting.get(event)?.splice(0) ?? []) {
		listener(arg as T);
	}
	return toDisposable(() => listeners.delete(event));
}
