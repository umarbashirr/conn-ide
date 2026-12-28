/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import electron from 'electron';
import { EventEmitter } from 'events';
import { ConnMode, IConnPicture } from '../../platform/conn/common/conn.js';

// What Conn's page leaves out while it is part of an editor window: the window's own buttons and, docked beside
// the code, everything but the chat. Its chat list is not hidden here but put away, so its Sessions button floats it.
const PAGE_STYLE = `
html[data-ide] #window-controls { display: none !important; }
html[data-ide] #sheet { --winctl: 6px !important; }
html[data-ide] #shell, html[data-ide] #shell * { -webkit-app-region: no-drag !important; }
html[data-ide=docked] [data-slot=spaces-rail], html[data-ide=docked] [data-panel]#rail, html[data-ide=docked] [data-panel]#right,
html[data-ide=docked] [data-separator] { display: none !important; }
html[data-ide=docked] [data-panel]#content, html[data-ide=docked] [data-panel]#agent { flex: 1 1 100% !important; }
html[data-ide=docked] #sheet { margin: 0 !important; border: 0 !important; border-radius: 0 !important; }
`;

/** The events of its window that Conn listens to, and that come from the editor's here. */
const HOST_EVENTS = ['focus', 'blur', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'minimize', 'restore'];

/** What Conn's window asks of the editor it is part of. */
export interface IConnWindowOwner {
	reveal(): void;
	putAway(): void;
}

/**
 * Conn's main window, as far as Conn can tell. It is a view inside an editor window: `contentView` is where Conn puts
 * its browser and the rest, and what is about the window itself goes to the editor's. Only what Conn uses is here.
 */
export class ConnWindow extends EventEmitter {

	readonly contentView = new electron.View();

	private readonly page: Electron.WebContentsView;
	private readonly forward = new Map<string, () => void>();
	private host: Electron.BrowserWindow | undefined;
	private shown = false;
	private destroyed = false;
	private mode: ConnMode | undefined;
	private railPutAway = false;

	constructor(options: Electron.BrowserWindowConstructorOptions, private readonly owner: IConnWindowOwner) {
		super();

		this.page = new electron.WebContentsView({ webPreferences: options.webPreferences });
		if (options.backgroundColor) {
			this.page.setBackgroundColor(options.backgroundColor);
		}
		this.contentView.addChildView(this.page);
		this.contentView.setVisible(false);
		this.page.webContents.on('dom-ready', () => {
			this.page.webContents.insertCSS(PAGE_STYLE);
			const mode = this.mode;
			this.mode = undefined;
			this.railPutAway = false;
			if (mode) {
				this.setMode(mode);
			}
		});
		for (const event of HOST_EVENTS) {
			this.forward.set(event, () => this.emit(event));
		}
	}

	//#region For the editor

	place(host: Electron.BrowserWindow, bounds: Electron.Rectangle, visible: boolean, mode: ConnMode): void {
		if (this.host !== host) {
			this.detach();
			this.host = host;
			host.contentView.addChildView(this.contentView);
			this.forward.forEach((listener, event) => host.on(event as 'focus', listener));
		}
		if (visible) {
			this.contentView.setBounds(bounds);
			this.page.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
			this.setMode(mode);
		}
		if (this.shown !== visible) {
			this.shown = visible;
			this.contentView.setVisible(visible);
			this.emit(visible ? 'show' : 'hide');
		}
	}

	/** Out of the editor window, which is closing, and still running. */
	detach(): void {
		const host = this.host;
		this.host = undefined;
		this.shown = false;
		if (host && !host.isDestroyed()) {
			this.forward.forEach((listener, event) => host.removeListener(event as 'focus', listener));
			host.contentView.removeChildView(this.contentView);
		}
	}

	get hostWindow(): Electron.BrowserWindow | undefined {
		return this.host;
	}

	/** Everything on show, for the editor to draw while a menu of its own is over it. */
	async picture(): Promise<IConnPicture[]> {
		if (!this.shown) {
			return [];
		}
		const views = this.contentView.children.filter((view): view is Electron.WebContentsView => view instanceof electron.WebContentsView && view.getVisible() && !view.webContents.isDestroyed());
		const pictures = await Promise.all(views.map(async view => {
			const image = await view.webContents.capturePage().catch(() => undefined);
			return image && !image.isEmpty() ? { bounds: view.getBounds(), url: view === this.page ? `data:image/jpeg;base64,${image.toJPEG(90).toString('base64')}` : image.toDataURL() } : undefined;
		}));
		return pictures.filter(picture => !!picture);
	}

	focusChat(): void {
		this.page.webContents.focus();
		this.command('focusComposer');
	}

	private setMode(mode: ConnMode): void {
		if (this.mode === mode) {
			return;
		}
		this.mode = mode;
		const contents = this.page.webContents;
		const code = `document.documentElement.dataset.ide = '${mode}'; !!document.querySelector('[data-panel]#rail')?.firstElementChild?.offsetWidth`;
		contents.executeJavaScript(code).then((railOpen: boolean) => {
			if (mode === 'docked' && railOpen && !this.railPutAway) {
				this.railPutAway = true;
				this.command('rail');
			} else if (mode === 'agent' && this.railPutAway) {
				this.railPutAway = false;
				this.command('rail');
			}
		}).catch(() => { /* it is loading, and dom-ready asks again */ });
	}

	private command(name: string): void {
		this.page.webContents.send('app:command', { name });
	}

	//#endregion

	//#region For Conn

	get webContents(): Electron.WebContents { return this.page.webContents; }
	get id(): number { return this.host?.id ?? -1; }

	loadFile(file: string): Promise<void> { return this.page.webContents.loadFile(file); }

	isDestroyed(): boolean { return this.destroyed; }
	isVisible(): boolean { return this.shown && !!this.host?.isVisible(); }
	isFocused(): boolean { return this.shown && !!this.host?.isFocused(); }
	isMinimized(): boolean { return !!this.host?.isMinimized(); }
	isMaximized(): boolean { return !!this.host?.isMaximized(); }
	isFullScreen(): boolean { return !!this.host?.isFullScreen(); }

	getContentBounds(): Electron.Rectangle {
		const at = this.host?.getContentBounds() ?? { x: 0, y: 0 };
		const bounds = this.contentView.getBounds();
		return { ...bounds, x: at.x + bounds.x, y: at.y + bounds.y };
	}
	getContentSize(): number[] { const { width, height } = this.contentView.getBounds(); return [width, height]; }
	getSize(): number[] { return this.getContentSize(); }
	getTitle(): string { return this.page.webContents.getTitle(); }

	minimize(): void { this.host?.minimize(); }
	maximize(): void { this.host?.maximize(); }
	unmaximize(): void { this.host?.unmaximize(); }
	restore(): void { this.host?.restore(); }
	setFullScreen(flag: boolean): void { this.host?.setFullScreen(flag); }
	flashFrame(flag: boolean): void { this.host?.flashFrame(flag); }
	setBackgroundColor(color: string): void { this.page.setBackgroundColor(color); }

	show(): void { this.host?.show(); this.owner.reveal(); }
	focus(): void { this.host?.focus(); }
	hide(): void { this.owner.putAway(); }
	close(): void { this.owner.putAway(); }

	// The title and the icon are the editor window's own.
	setTitle(): void { }
	setIcon(): void { }

	destroy(): void {
		if (this.destroyed) {
			return;
		}
		this.detach();
		this.destroyed = true;
		this.emit('closed');
		if (!this.page.webContents.isDestroyed()) {
			this.page.webContents.close();
		}
	}

	//#endregion
}
