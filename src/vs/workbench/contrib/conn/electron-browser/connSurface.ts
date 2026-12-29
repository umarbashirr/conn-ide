/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, getDomNodePagePosition, getWindow, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { getZoomFactor } from '../../../../base/browser/browser.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../../nls.js';
import { ConnEvent, ConnPage, ConnRequest, IConnBounds, IConnKey, IConnPlacement } from '../../../../platform/conn/common/conn.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { BrowserOverlayManager, BrowserOverlayType } from '../../browserView/electron-browser/overlayManager.js';

/** What a notification has to leave of a page for the page to make room for it rather than wait behind it. */
const LEAST_HEIGHT = 240;

/** Keeps a page of Conn's, a view of the main process's, where the workbench has a place for it. */
export class ConnSurface extends Disposable {

	private readonly overlays = this._register(new BrowserOverlayManager(mainWindow));
	private surface: HTMLElement | undefined;
	private pictured = false;
	private pending = false;
	private focusOnceShown = false;
	private last = '';

	constructor(
		private readonly page: ConnPage,
		/** The folder the page is on, once it may show. */
		private readonly start: () => { readonly folder: string | undefined } | undefined,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService
	) {
		super();
		this._register(layoutService.onDidLayoutMainContainer(() => this.layout()));
		this._register(layoutService.onDidChangePartVisibility(() => this.layout()));
		this._register(this.overlays.onDidChangeOverlayState(() => this.layout()));
		const pressed = (_event: unknown, key: IConnKey) => key.page === page && this.pressed(key);
		const failed = (_event: unknown, reason: string) => this.say(localize('conn.failed', "Conn did not start: {0}", reason), true);
		ipcRenderer.on(ConnEvent.Key, pressed as (...args: unknown[]) => void);
		ipcRenderer.on(ConnEvent.Failed, failed as (...args: unknown[]) => void);
		this._register(toDisposable(() => {
			ipcRenderer.removeListener(ConnEvent.Key, pressed as (...args: unknown[]) => void);
			ipcRenderer.removeListener(ConnEvent.Failed, failed as (...args: unknown[]) => void);
		}));
	}

	/** Gives the keyboard to the page, as soon as it is on show. */
	passFocus(): void {
		this.focusOnceShown = true;
		this.layout();
	}

	/** A shortcut of the editor's, pressed in the page. The page has the keyboard again unless the command took it. */
	private pressed(key: IConnKey): void {
		if (!this.surface) {
			return;
		}
		this.surface.focus();
		this.keybindingService.dispatchEvent(new StandardKeyboardEvent(new KeyboardEvent('keydown', key)), this.surface);
		mainWindow.setTimeout(() => {
			if (mainWindow.document.activeElement === this.surface && !this.keybindingService.inChordMode) {
				this.passFocus();
			}
		}, 150);
	}

	/** The page goes over this element. */
	dock(element: HTMLElement): void {
		this.surface = element;
		this.layout();
	}

	/** Not any more, unless it is over another one by now. */
	undock(element: HTMLElement): void {
		if (this.surface === element) {
			this.surface = undefined;
			this.layout();
		}
	}

	/** The element moved, or was shown or hidden. */
	layout(): void {
		if (this.pending) {
			return;
		}
		this.pending = true;
		scheduleAtNextAnimationFrame(mainWindow, () => {
			this.pending = false;
			this.update();
		});
	}

	private update(): void {
		const surface = this.surface;
		const started = this.start();
		if (!started || (!surface && !this.last)) {
			return;
		}

		let visible = false;
		let bounds: IConnBounds = { x: 0, y: 0, width: 0, height: 0 };
		if (surface?.isConnected && getWindow(surface) !== mainWindow) {
			this.say(localize('conn.elsewhere', "This shows in the main window only. Move the tab back there."), false);
		} else if (surface?.isConnected) {
			const { left, top, width, height } = getDomNodePagePosition(surface);
			let room = height;
			let covered = false;
			for (const overlay of this.overlays.getOverlappingOverlays(surface)) {
				const above = overlay.rect.top - top - 8;
				if (overlay.type === BrowserOverlayType.Notification && above >= LEAST_HEIGHT) {
					room = Math.min(room, above);
				} else {
					covered = true;
				}
			}
			visible = width > 0 && height > 0;
			if (visible && covered) {
				// A view of Electron's is over everything the page draws, so a menu needs it gone. Its picture stays.
				if (!this.pictured) {
					this.pictured = true;
					this.showPicture(surface);
				}
				return;
			}
			const zoom = getZoomFactor(mainWindow);
			bounds = { x: Math.round(left * zoom), y: Math.round(top * zoom), width: Math.round(width * zoom), height: Math.round(room * zoom) };
		}
		this.pictured = false;
		this.place(bounds, visible);
	}

	private place(bounds: IConnBounds, visible: boolean): void {
		const placement: IConnPlacement = { page: this.page, bounds, visible, folder: this.start()?.folder };
		const key = JSON.stringify(placement);
		if (key !== this.last) {
			this.last = key;
			ipcRenderer.send(ConnRequest.Place, placement);
		}
		if (visible && this.focusOnceShown) {
			this.focusOnceShown = false;
			ipcRenderer.send(ConnRequest.Focus, this.page);
		}
	}

	private async showPicture(surface: HTMLElement): Promise<void> {
		const url = await ipcRenderer.invoke(ConnRequest.Picture, this.page) as string | undefined;
		if (url && this.pictured) {
			const image = $<HTMLImageElement>('img.conn-picture');
			image.src = url;
			await image.decode().catch(() => { });
			surface.replaceChildren(image);
		}
		if (this.pictured) { // unless the menu has closed again
			this.place({ x: 0, y: 0, width: 0, height: 0 }, false);
		}
	}

	private say(message: string, again: boolean): void {
		const element = $('.conn-message');
		element.textContent = message;
		if (again) {
			element.onclick = () => { element.remove(); this.last = ''; this.layout(); };
		}
		this.surface?.replaceChildren(element);
	}
}
