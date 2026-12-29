/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { BrowserWindow, Rectangle, WebContents } from 'electron';
import { IBrowserDeviceProfile } from '../../platform/browserView/common/browserView.js';
import { BrowserView } from '../../platform/browserView/electron-main/browserView.js';
import { IBrowserViewMainService } from '../../platform/browserView/electron-main/browserViewMainService.js';
import { ConnEvent, IConnColors } from '../../platform/conn/common/conn.js';

/**
 * A tab of an editor's browser, as Conn's browser has it (see src/main/browser.js there). It is a view of the
 * workbench's, which places it: Conn only borrows it for a moment, to draw one that is hidden.
 */
export class ConnTab {

	readonly id: string;
	readonly webContents: WebContents;
	private borrowed = false;
	private listener: (() => void) | undefined;

	constructor(private readonly view: BrowserView, readonly host: BrowserWindow, private readonly colorsOf: (host: BrowserWindow) => IConnColors | undefined) {
		this.id = view.id;
		this.webContents = view.webContents;
	}

	/** The editor's theme, for what Conn has over the page. Without colors it has Conn's own. */
	get look(): { theme: 'dark' | 'light'; colors?: { readonly [name: string]: string } } {
		const colors = this.colorsOf(this.host);
		return { theme: colors?.dark === false ? 'light' : 'dark', colors: colors?.overlay };
	}

	/** The window it is in, which can be one of its own. */
	get window(): BrowserWindow { return this.view.getElectronWindow() ?? this.host; }
	get visible(): boolean { return this.view.isVisible(); }

	getBounds(): Rectangle { return this.view.getWebContentsView().getBounds(); }

	/** To be drawn with nobody seeing it, until it is put back. */
	borrow(bounds: Rectangle): void {
		this.borrowed = true;
		this.view.getWebContentsView().setBounds(bounds);
		this.view.getWebContentsView().setVisible(true);
	}

	putBack(): void {
		this.borrowed = false;
		this.view.putBack();
	}

	/** It has another place, another size or another look. */
	onPlaced(listener: () => void): void {
		this.listener = listener;
		this.view.onDidPlace(() => this.placed());
	}

	placed(): void {
		if (!this.borrowed) {
			this.listener?.();
		}
	}

	attachDebugger(): void { this.view.debugger.ensureAttached(); }

	emulate(device: IBrowserDeviceProfile | undefined): Promise<void> { return this.view.emulator.setDevice(device); }

	/** Brings it to the front, and leaves the keyboard where it is. */
	show(): void { this.host.webContents.send(ConnEvent.ShowTab, this.id); }

	close(): void { this.view.dispose(); }
}

/** The browser of the editor a chat is beside, for Conn. Its agents work there, where the person sees it. */
export class ConnTabs {

	private readonly tabs = new Map<BrowserView, ConnTab>();

	constructor(
		private readonly browserViews: IBrowserViewMainService,
		private readonly hostOf: (chat: string) => { readonly window: BrowserWindow; readonly id: number } | undefined,
		private readonly colorsOf: (host: BrowserWindow) => IConnColors | undefined
	) { }

	/** The window has another theme. */
	colored(host: BrowserWindow): void {
		for (const tab of this.tabs.values()) {
			if (tab.host === host) {
				tab.placed();
			}
		}
	}

	/** The tabs beside a chat, or nothing if it is not beside an editor. */
	of(chat: string): ConnTab[] | undefined {
		const host = this.hostOf(chat);
		return host && this.browserViews.viewsOf(host.id).map(view => this.tab(view, host.window));
	}

	open(chat: string, background: boolean): ConnTab | undefined {
		const host = this.hostOf(chat);
		return host && this.tab(this.browserViews.openTab(host.id, background), host.window);
	}

	private tab(view: BrowserView, window: BrowserWindow): ConnTab {
		let tab = this.tabs.get(view);
		if (!tab) {
			this.tabs.set(view, tab = new ConnTab(view, window, this.colorsOf));
			view.webContents.once('destroyed', () => this.tabs.delete(view));
		}
		return tab;
	}
}
