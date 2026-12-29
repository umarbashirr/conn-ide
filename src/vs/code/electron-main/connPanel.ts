/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import electron from 'electron';
import { DeferredPromise } from '../../base/common/async.js';
import { SCAN_CODE_STR_TO_EVENT_KEY_CODE } from '../../base/common/keyCodes.js';
import { ConnEvent, ConnPage, IConnColors, IConnKey, IConnOpenChats, IConnPlacement } from '../../platform/conn/common/conn.js';
import { PANEL_SCRIPT, PANEL_STYLE, painter, SETTINGS_SCRIPT, SETTINGS_STYLE } from './connPage.js';

/** Shortcuts for the text one is typing, which stay with the chat. */
const TYPING = /^(?:[acvxzy]|arrow\w+|home|end|enter|backspace|delete|control|shift|alt|meta)$/i;

/**
 * A page of Conn's in an editor window, in a view over the place the window has for it: the chat, over its side bar,
 * or Conn's settings, over an editor. Its chats are its own. The agents behind them are the ones the agent window has too.
 */
export class ConnPanel {

	folder: string | undefined;
	/** The chats open in it, as it said last. */
	open: IConnOpenChats | undefined;
	/** The section of the settings to load with. */
	section = '';

	private readonly view: Electron.WebContentsView;
	private colors: IConnColors | undefined;
	private readonly paint: (css: string | undefined) => Promise<void>;
	private wanted = false;
	private ready = false;
	private readonly _loaded = new DeferredPromise<void>();
	readonly loaded = this._loaded.p;

	constructor(readonly page: ConnPage, readonly host: Electron.BrowserWindow, webPreferences: Electron.WebPreferences, private readonly file: string, onGone: () => void) {
		this.view = new electron.WebContentsView({ webPreferences });
		this.view.setVisible(false);
		host.contentView.addChildView(this.view);

		const contents = this.view.webContents;
		contents.setWindowOpenHandler(() => ({ action: 'deny' }));
		contents.on('will-navigate', event => event.preventDefault());
		contents.on('dom-ready', () => contents.insertCSS(page === ConnPage.Chat ? PANEL_STYLE : SETTINGS_STYLE));
		this.paint = painter(contents);
		contents.on('did-finish-load', async () => {
			await this.run(page === ConnPage.Chat ? PANEL_SCRIPT : SETTINGS_SCRIPT);
			this.ready = true;
			this.show();
			this._loaded.complete();
		});
		contents.on('render-process-gone', () => {
			this.ready = false;
			onGone();
			if (!contents.isDestroyed()) {
				this.load();
			}
		});
		contents.on('before-input-event', (event, input) => {
			// The editor's shortcuts work here too, all but those for typing.
			const command = input.control || input.meta ? !TYPING.test(input.key) : /^F\d+$/.test(input.key);
			if (input.type === 'keyDown' && command) {
				event.preventDefault();
				host.webContents.focus();
				host.webContents.send(ConnEvent.Key, {
					page,
					key: input.key, code: input.code, keyCode: SCAN_CODE_STR_TO_EVENT_KEY_CODE[input.code] || 0,
					ctrlKey: input.control, shiftKey: input.shift, altKey: input.alt, metaKey: input.meta
				} satisfies IConnKey);
			}
		});
	}

	get webContents(): Electron.WebContents { return this.view.webContents; }

	load(): void {
		this.view.webContents.loadFile(this.file, { query: { [this.page]: this.section } }).catch(() => { /* the window closed meanwhile */ });
	}

	get dark(): boolean { return this.colors?.dark ?? true; }

	place({ bounds, visible }: IConnPlacement): void {
		this.wanted = visible;
		if (visible) {
			this.view.setBounds(bounds);
		}
		this.show();
	}

	private show(): void {
		this.view.setVisible(this.wanted && this.ready);
	}

	async setColors(colors: IConnColors): Promise<void> {
		this.colors = colors;
		const chat = this.page === ConnPage.Chat;
		this.view.setBackgroundColor(chat ? colors.background : colors.ground ?? colors.background);
		await this.paint(chat ? colors.panel : colors.agent);
	}

	/** Goes to a section of the settings. */
	goTo(section: string): void {
		this.section = section;
		if (this.ready) {
			this.run(`window.connChat.settings(${JSON.stringify(section)})`);
		}
	}

	send(channel: string, payload: unknown): void {
		if (!this.view.webContents.isDestroyed()) {
			this.view.webContents.send(channel, payload);
		}
	}

	/** Runs code in the page. `undefined` when it cannot, such as while the page loads again. */
	run<T>(code: string): Promise<T | undefined> {
		return this.view.webContents.executeJavaScript(code).catch(() => undefined);
	}

	focus(): void {
		this.view.webContents.focus();
		if (this.page === ConnPage.Chat) {
			this.send('app:command', { name: 'focusComposer' });
		}
	}

	async picture(): Promise<string | undefined> {
		if (!this.view.getVisible()) {
			return undefined;
		}
		const image = await this.view.webContents.capturePage().catch(() => undefined);
		return image && !image.isEmpty() ? `data:image/jpeg;base64,${image.toJPEG(90).toString('base64')}` : undefined;
	}

	dispose(): void {
		this._loaded.complete();
		if (!this.view.webContents.isDestroyed()) {
			this.view.webContents.close();
		}
	}
}
