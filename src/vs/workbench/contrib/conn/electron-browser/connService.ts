/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/conn.css';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { ConnEvent, ConnPage, ConnRequest, IConnChat, IConnCode } from '../../../../platform/conn/common/conn.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { localize } from '../../../../nls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IWorkbenchThemeService } from '../../../services/themes/common/workbenchThemeService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { connColors } from './connColors.js';
import { ConnOpenChats } from './connOpenChats.js';
import { ConnSurface } from './connSurface.js';

export const CONN_CONTAINER_ID = 'workbench.view.conn';
export const CONN_VIEW_ID = 'workbench.view.conn.chat';

/** The name of a chat nobody has said anything in. */
export const NEW_CHAT = localize('conn.chat.new', "New Chat");

/** Conn's own two themes, which `conn/theme.mjs` writes with the colors of Conn's pages. */
const OWN_THEMES = new Set(['Conn Dark', 'Conn Light']);

export const IConnService = createDecorator<IConnService>('connService');

export interface IConnService {
	readonly _serviceBrand: undefined;

	/** The chats there are tabs of. */
	readonly open: ConnOpenChats;

	/** Goes to the agent window, which has all of Conn in it. */
	showAgent(): void;
	/** Goes on with this chat there. */
	moveChat(): Promise<void>;
	newChat(): Promise<void>;
	/** The chats there were in this folder. */
	chats(): Promise<IConnChat[]>;
	openChat(id: string): Promise<void>;
	/** Lets the person point at something in this tab of the browser, for the chat. The same again calls that off. */
	pick(tab: string): Promise<void>;
	/** Puts code with what is being written in the chat. */
	addCode(code: IConnCode[]): Promise<void>;
	/** Opens the chat beside the code when it is closed. */
	focusChat(): Promise<void>;
	/** Where this window has a page of Conn's. */
	surface(page: ConnPage): ConnSurface;
}

class ConnService extends Disposable implements IConnService {

	declare readonly _serviceBrand: undefined;

	readonly open: ConnOpenChats;

	private readonly surfaces = new Map<ConnPage, ConnSurface>();
	private ready = false;

	constructor(
		@IViewsService private readonly viewsService: IViewsService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IWorkbenchThemeService private readonly themeService: IWorkbenchThemeService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILifecycleService lifecycleService: ILifecycleService
	) {
		super();

		this._register(themeService.onDidColorThemeChange(() => this.paint()));
		this._register(contextService.onDidChangeWorkspaceFolders(() => this.layout()));
		this.listen(ConnEvent.Reveal, () => this.focusChat());
		this.open = this._register(instantiationService.createInstance(ConnOpenChats));

		// Conn starts once the editor has, so that it does not hold it up.
		lifecycleService.when(LifecyclePhase.Restored).then(() => {
			this.ready = true;
			this.paint();
			this.layout();
		});
	}

	private listen(event: ConnEvent, handler: (...args: unknown[]) => void): void {
		const listener = (_event: unknown, ...args: unknown[]) => handler(...args);
		ipcRenderer.on(event, listener);
		this._register(toDisposable(() => ipcRenderer.removeListener(event, listener)));
	}

	private get folder(): string | undefined {
		return this.contextService.getWorkspace().folders.find(folder => folder.uri.scheme === Schemas.file)?.uri.fsPath;
	}

	surface(page: ConnPage): ConnSurface {
		let surface = this.surfaces.get(page);
		if (!surface) {
			surface = this._register(this.instantiationService.createInstance(ConnSurface, page, () => this.ready ? { folder: this.folder } : undefined));
			this.surfaces.set(page, surface);
		}
		return surface;
	}

	showAgent(): void {
		ipcRenderer.send(ConnRequest.Agent, this.folder);
	}

	async moveChat(): Promise<void> {
		const refused = await ipcRenderer.invoke(ConnRequest.MoveChat) as string | undefined;
		if (refused) {
			this.notificationService.info(refused);
		}
	}

	async newChat(): Promise<void> {
		ipcRenderer.send(ConnRequest.NewChat);
		await this.focusChat();
	}

	async chats(): Promise<IConnChat[]> {
		return await ipcRenderer.invoke(ConnRequest.Chats) as IConnChat[];
	}

	async openChat(id: string): Promise<void> {
		await this.open.open(id);
		await this.focusChat();
	}

	async pick(tab: string): Promise<void> {
		await this.viewsService.openView(CONN_VIEW_ID); // it takes what is pointed at
		const refused = await ipcRenderer.invoke(ConnRequest.Pick, tab) as string | undefined;
		if (refused) {
			this.notificationService.info(refused);
		}
	}

	async addCode(code: IConnCode[]): Promise<void> {
		ipcRenderer.send(ConnRequest.Code, code);
		await this.focusChat();
	}

	async focusChat(): Promise<void> {
		await this.viewsService.openView(CONN_VIEW_ID);
		this.surface(ConnPage.Chat).passFocus();
	}

	private layout(): void {
		this.surfaces.forEach(surface => surface.layout());
	}

	private paint(): void {
		if (this.ready) {
			const theme = this.themeService.getColorTheme();
			const customized = Object.keys(this.configurationService.getValue<object>('workbench.colorCustomizations') ?? {}).length > 0;
			ipcRenderer.send(ConnRequest.Colors, connColors(theme, OWN_THEMES.has(theme.settingsId) && !customized));
		}
	}
}

registerSingleton(IConnService, ConnService, InstantiationType.Eager);
