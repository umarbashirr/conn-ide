/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/conn.css';
import { $, append, getDomNodePagePosition, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { getZoomFactor } from '../../../../base/browser/browser.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../../nls.js';
import { ConnEvent, ConnMode, ConnRequest, IConnBounds, IConnPicture, IConnPlacement } from '../../../../platform/conn/common/conn.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { BrowserOverlayManager, BrowserOverlayType } from '../../browserView/electron-browser/overlayManager.js';

export const CONN_CONTAINER_ID = 'workbench.view.conn';
export const CONN_VIEW_ID = 'workbench.view.conn.chat';

const MODE_KEY = 'conn.mode';
/** What a notification has to leave of Conn for Conn to make room for it rather than wait behind it. */
const LEAST_HEIGHT = 240;

export const IConnService = createDecorator<IConnService>('connService');

export interface IConnService {
	readonly _serviceBrand: undefined;

	readonly mode: ConnMode;
	readonly onDidChangeMode: Event<void>;

	setMode(mode: ConnMode): void;
	/** Docked, opens the chat beside the code when it is closed. */
	focusChat(): Promise<void>;
	/** Gives the keyboard to the chat, as soon as it is on show. */
	passFocus(): void;
	/** Where the docked chat goes, for as long as there is a view for it. */
	dock(element: HTMLElement | undefined): void;
	/** The docked view moved, or was shown or hidden. */
	layout(): void;
}

/** Keeps the one Conn where this window wants it: under the title bar, or in the docked view. */
class ConnService extends Disposable implements IConnService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeMode = this._register(new Emitter<void>());
	readonly onDidChangeMode = this._onDidChangeMode.event;

	private _mode: ConnMode;
	get mode() { return this._mode; }

	private readonly cover = $('.conn-surface.conn-cover');
	private readonly overlays = this._register(new BrowserOverlayManager(mainWindow));
	private docked: HTMLElement | undefined;
	private ready = false;
	private pictured = false;
	private pending = false;
	private claiming = true;
	private focusOnceShown = false;
	private last = '';

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IViewsService private readonly viewsService: IViewsService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@ILifecycleService lifecycleService: ILifecycleService
	) {
		super();

		this._mode = storageService.get(MODE_KEY, StorageScope.WORKSPACE) === 'agent' ? 'agent' : 'docked';

		append(layoutService.mainContainer, this.cover);
		this._register(toDisposable(() => this.cover.remove()));
		this.updateCover();

		this._register(layoutService.onDidLayoutMainContainer(() => { this.updateCover(); this.layout(); }));
		this._register(layoutService.onDidChangePartVisibility(() => { this.updateCover(); this.layout(); }));
		this._register(this.overlays.onDidChangeOverlayState(() => this.layout()));
		// There is one Conn, and it follows the person to the window they are in.
		this.listen(ConnEvent.Come, () => { this.claiming = true; this.layout(); });
		this.listen(ConnEvent.Switch, () => this.setMode(this._mode === 'agent' ? 'docked' : 'agent'));
		this.listen(ConnEvent.Reveal, () => this.focusChat());
		this.listen(ConnEvent.PutAway, () => this._mode === 'agent' ? this.setMode('docked') : this.viewsService.closeViewContainer(CONN_CONTAINER_ID));
		this.listen(ConnEvent.Moved, () => { this.last = ''; this.say(localize('conn.elsewhere', "Conn is in another window. Click here to bring it back.")); });
		this.listen(ConnEvent.Failed, reason => this.say(localize('conn.failed', "Conn did not start: {0}", String(reason))));

		// Conn starts once the editor has, so that it does not hold it up.
		lifecycleService.when(this._mode === 'agent' ? LifecyclePhase.Ready : LifecyclePhase.Restored).then(() => {
			this.ready = true;
			this.layout();
		});
	}

	private listen(event: ConnEvent, handler: (...args: unknown[]) => void): void {
		const listener = (_event: unknown, ...args: unknown[]) => handler(...args);
		ipcRenderer.on(event, listener);
		this._register(toDisposable(() => ipcRenderer.removeListener(event, listener)));
	}

	setMode(mode: ConnMode): void {
		if (this._mode === mode) {
			return;
		}
		this._mode = mode;
		this.storageService.store(MODE_KEY, mode, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.updateCover();
		this._onDidChangeMode.fire();
		this.layout();
		if (mode === 'agent') {
			this.focusChat();
		} else {
			this.layoutService.focusPart(Parts.EDITOR_PART, mainWindow);
		}
	}

	async focusChat(): Promise<void> {
		if (this._mode === 'docked') {
			await this.viewsService.openView(CONN_VIEW_ID);
		}
		this.passFocus();
	}

	passFocus(): void {
		this.focusOnceShown = true;
		this.layout();
	}

	dock(element: HTMLElement | undefined): void {
		this.docked = element;
		this.layout();
	}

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

	private updateCover(): void {
		this.cover.style.top = `${this.layoutService.mainContainerOffset.top}px`;
		this.cover.classList.toggle('visible', this._mode === 'agent');
		this.layoutService.mainContainer.classList.toggle('conn-agent-mode', this._mode === 'agent');
	}

	private get surface(): HTMLElement | undefined {
		return this._mode === 'agent' ? this.cover : this.docked;
	}

	private update(): void {
		const surface = this.surface;
		if (!this.ready || (!surface && !this.last)) {
			return;
		}

		let visible = false;
		let bounds: IConnBounds = { x: 0, y: 0, width: 0, height: 0 };
		if (surface?.isConnected) {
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
		this.place({ mode: this._mode, bounds, visible });
	}

	private place(placement: Pick<IConnPlacement, 'mode' | 'bounds' | 'visible'>): void {
		const key = JSON.stringify(placement);
		if (key !== this.last || this.claiming) {
			this.last = key;
			const folder = this.contextService.getWorkspace().folders.find(folder => folder.uri.scheme === Schemas.file)?.uri.fsPath;
			ipcRenderer.send(ConnRequest.Place, { ...placement, claim: this.claiming, folder } satisfies IConnPlacement);
			this.claiming = false;
		}
		if (placement.visible && this.focusOnceShown) {
			this.focusOnceShown = false;
			ipcRenderer.send(ConnRequest.Focus);
		}
	}

	private async showPicture(surface: HTMLElement): Promise<void> {
		const pictures = await ipcRenderer.invoke(ConnRequest.Picture) as IConnPicture[];
		if (!this.pictured) {
			return; // the menu has closed again
		}
		const zoom = getZoomFactor(mainWindow);
		surface.replaceChildren(...await Promise.all(pictures.map(async ({ bounds, url }) => {
			const image = $<HTMLImageElement>('img.conn-picture');
			image.src = url;
			image.style.left = `${bounds.x / zoom}px`;
			image.style.top = `${bounds.y / zoom}px`;
			image.style.width = `${bounds.width / zoom}px`;
			image.style.height = `${bounds.height / zoom}px`;
			await image.decode().catch(() => { });
			return image;
		})));
		if (this.pictured) {
			this.place({ mode: this._mode, bounds: { x: 0, y: 0, width: 0, height: 0 }, visible: false });
		}
	}

	private say(message: string): void {
		const surface = this.surface;
		if (surface) {
			const element = $('.conn-message');
			element.textContent = message;
			element.onclick = () => { this.claiming = true; this.last = ''; this.layout(); };
			surface.replaceChildren(element);
		}
	}
}

registerSingleton(IConnService, ConnService, InstantiationType.Eager);
