/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import electron from 'electron';
import type { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { CONN_PARTITION } from '../../platform/conn/node/connStart.js';
import { ConnEvent, ConnPage, ConnRequest, IConnChat, IConnCode, IConnColors, IConnOpen, IConnPlacement, IConnRewrite, IConnTrust } from '../../platform/conn/common/conn.js';
import { validatedIpcMain } from '../../base/parts/ipc/electron-main/ipcMain.js';
import { DeferredPromise, timeout } from '../../base/common/async.js';
import { Disposable, toDisposable } from '../../base/common/lifecycle.js';
import { basename, join, resolve, sep } from '../../base/common/path.js';
import { IProcessEnvironment, isMacintosh, isWindows } from '../../base/common/platform.js';
import { sanitizeProcessEnvironment } from '../../base/common/processes.js';
import { URI } from '../../base/common/uri.js';
import { BrowserSession } from '../../platform/browserView/electron-main/browserSession.js';
import { IBrowserViewMainService } from '../../platform/browserView/electron-main/browserViewMainService.js';
import { IEnvironmentMainService } from '../../platform/environment/electron-main/environmentMainService.js';
import { ILifecycleMainService } from '../../platform/lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../platform/log/common/log.js';
import { IStateService } from '../../platform/state/node/state.js';
import { IWindowsMainService, OpenContext } from '../../platform/windows/electron-main/windows.js';
import { ConnEdits } from './connEdits.js';
import { AGENT_SCRIPT, AGENT_STYLE, CONN_LINK, painter } from './connPage.js';
import { ConnPanel } from './connPanel.js';
import { ConnRewriter } from './connRewriter.js';
import { ConnTabs } from './connTabs.js';

type Listener = (...args: unknown[]) => void;
type ModuleLoader = { _load(request: string, parent: { filename?: string } | undefined, isMain: boolean): unknown };

// The storage of Conn's window, and of the chats in the editor's. VS Code answers file: requests in the default
// session, and refuses ours. The two are apart because a page of Conn's keeps its layout and what it had open there.
const PARTITION = `persist:${CONN_PARTITION}`;
const PANEL_PARTITION = `persist:${CONN_PARTITION}-panel`;

/** Which windows there were, for the next start. */
const WINDOWS_KEY = 'conn.windows';
/** The theme of the last editor, which the agent window has when it is there first. */
const COLORS_KEY = 'conn.colors';
/** The agent window's page loads by then even if no chat came up. */
const LONGEST_WAIT = 10_000;
interface IOpenWindows { readonly agent: boolean; readonly editor: boolean }

type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
/** What Conn's pages send along, as far as it matters here. */
interface IArgs { chat?: string; session?: string; id?: string; project?: string; url?: string; dir?: string; title?: string; body?: string; list?: unknown[] }
interface IProject { readonly dir: string; readonly name?: string }
interface IProjectInfo { readonly projects: IProject[]; readonly focused?: string; readonly chats: string }
interface ISession { readonly id: string; readonly title?: string; readonly at?: number; readonly teammate?: string }
interface IHistory { readonly projects: { readonly dir: string; readonly sessions: ISession[] }[] }
interface ISettings { readonly appearance?: { readonly theme?: string; readonly accent?: string }; readonly startup?: object; readonly notifications?: { enabled?: boolean; sound?: boolean } }

/** What Conn tells its page that a chat in an editor window has to know too. What is about one chat goes by its owner. */
const FOR_PANELS = /^(?:settings:changed|project:changed|agent:(?:driver|catalog|historyChanged|activity|decided|stderr)|trust:changed|usage:plans|dictation:progress|limits:waiting|skills:changed|actions:changed)$/;
/** What the page of an editor's chat says about a window, a browser or files on show, which is not for Conn's window. */
const NOT_FROM_PANELS = /^(?:win|browser|preview|composer|desktop):|^(?:files:watch|agent:active|updates:whatsNew)$/;
/** What Conn's page has to do for someone else: a phone, another teammate, the schedule. The rest it asks for once it is there. */
const WORK = /^(?:agent:phoneTurn|limits:resume|[a-z]+:deliver)$/;
/** What the page of an editor's chat asks for as it loads and has no place to show. Most of it starts every agent there is. */
const NOT_YET = /^(?:agent:history|usage:plans|editors:list)$/;
/** What chats start on, chosen in the settings. Conn tells no other page, for it knows of one. */
const STARTS_ON = /^agent:(?:setModel|setProvider|forgetModel)$/;
/** Lists a page sends whole, of its own chats. Conn is told those of all pages as one. */
const LISTS = /^agent:(?:threadSegments|pendingHandoffs)$/;

/** `env` without what VS Code put in this process for itself. What Conn set on purpose stays. */
function withoutOurs(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const theirs = { ...env };
	sanitizeProcessEnvironment(theirs as IProcessEnvironment);
	for (const key of Object.keys(env)) {
		if (env[key] !== process.env[key]) {
			theirs[key] = env[key];
		}
	}
	if (process.env['VSCODE_DEV'] && theirs.NODE_ENV === process.env.NODE_ENV) {
		delete theirs.NODE_ENV;
	}
	return theirs;
}

/** A function that starts a process, with its options (any place after the command, or left out) given a clean `env`. */
function startsClean(start: Function): Function {
	return function (this: unknown, ...args: unknown[]) {
		const at = args.findIndex((arg, i) => i > 0 && !!arg && typeof arg === 'object' && !Array.isArray(arg));
		if (at > 0) {
			const options = args[at] as { env?: NodeJS.ProcessEnv };
			args[at] = { ...options, env: withoutOurs(options.env ?? process.env) };
		} else {
			const callback = args.findIndex(arg => typeof arg === 'function');
			args.splice(callback < 0 ? args.length : callback, 0, { env: withoutOurs(process.env) });
		}
		return start.apply(this, args);
	};
}

/** The modules through which Conn starts its agents, terminals and tools, by name. */
const startsProcesses: { [name: string]: ((exports: Record<string, Function>) => unknown) | undefined } = {
	'child_process': exports => {
		const own = { ...exports };
		for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
			own[name] = startsClean(exports[name]);
		}
		// `promisify(execFile)` answers with { stdout, stderr } only by way of this.
		for (const name of ['exec', 'execFile']) {
			Object.defineProperty(own[name], promisify.custom, { value: startsClean(promisify(exports[name] as typeof execFile)) });
		}
		return own;
	},
	'node-pty': exports => ({ ...exports, spawn: startsClean(exports.spawn) }),
	// Conn's own, for the agents its libraries start.
	'shell-env': exports => ({ ...exports, env: (...args: unknown[]) => withoutOurs(exports.env(...args)) })
};

const connContents = new WeakSet<Electron.WebContents>();
let making = 0;

/**
 * Whether Conn made this page: its window, a tab of its browser, or a window one of those opened.
 * Conn guards its own pages, so VS Code's rules for links and new windows are not for them.
 */
export function isConnContents(contents: Electron.WebContents): boolean {
	if (making > 0 || connContents.has(contents)) {
		connContents.add(contents);
		return true;
	}
	const opener = contents.opener && electron.webContents.fromFrame(contents.opener);
	if (opener && connContents.has(opener)) {
		connContents.add(contents);
		return true;
	}
	return false;
}

/** Whether a key press is the menu shortcut `accelerator`, such as `CmdOrCtrl+Shift+F`. */
function isPress(input: Electron.Input, accelerator: string): boolean {
	const parts = accelerator.toLowerCase().split('+').map(part => part || 'plus');
	const key = parts.pop();
	const has = (...names: string[]) => names.some(name => parts.includes(name));
	const either = has('cmdorctrl', 'commandorcontrol');
	return input.control === (has('ctrl', 'control') || (either && !isMacintosh))
		&& input.meta === (has('cmd', 'command', 'super', 'meta') || (either && isMacintosh))
		&& input.shift === has('shift')
		&& input.alt === has('alt', 'option')
		&& (input.key.toLowerCase() === (key === 'plus' ? '+' : key) || input.code.toLowerCase() === `key${key}`);
}

/**
 * Runs Conn's main process inside this one. Conn is the same code as the app of its own, and is not told where it runs:
 * it is handed an `electron` that keeps the things there is only one of (the menu, the data folder, quitting) from
 * reaching VS Code's. It has its window, the agent window. An editor window has a page of Conn's as well, for its chat
 * (see ConnPanel). Conn knows of one page, so what the others ask is asked in the name of that one, and what it
 * answers goes to the page whose chat it is about.
 */
export class ConnAgentView extends Disposable {

	private readonly root: string;
	private readonly userData: string;
	private readonly windows = new Set<Electron.BrowserWindow>();
	private readonly onQuit: Listener[] = [];
	private readonly handlers = new Map<string, Handler>();
	private menu: Electron.Menu | null = null;

	private agent: Electron.BrowserWindow | undefined;
	private pagePreferences: Electron.WebPreferences | undefined;
	/** Conn answers from here on. */
	private readonly answers = new DeferredPromise<void>();
	/** The agent window's page may load. An editor's chat comes first: both at once make each of them slow. */
	private readonly agentWanted = new DeferredPromise<void>();
	private readonly agentLoaded = new DeferredPromise<void>();
	private started: Promise<void> | undefined;
	private showOnceMade = false;
	private quitting = false;

	/** The pages the editor windows have, and where: the chat beside the code, and the tab with Conn's settings. */
	private readonly panels = { [ConnPage.Chat]: new Map<Electron.BrowserWindow, ConnPanel>(), [ConnPage.Settings]: new Map<Electron.BrowserWindow, ConnPanel>() };
	private readonly placements = { [ConnPage.Chat]: new Map<Electron.BrowserWindow, IConnPlacement>(), [ConnPage.Settings]: new Map<Electron.BrowserWindow, IConnPlacement>() };
	/** The section to open the settings of a window at. */
	private readonly sections = new WeakMap<Electron.BrowserWindow, string>();
	/** What was picked to talk about, until the chat is there to take it. */
	private readonly code = new WeakMap<Electron.BrowserWindow, IConnCode[]>();
	/** The chats the pages have, by Conn's key for them. */
	private readonly chats = new Map<string, { panel?: ConnPanel; folder?: string; session?: string }>();
	private readonly lists = new Map<string, Map<ConnPanel | undefined, unknown[]>>();
	private readonly notes = new Set<Electron.Notification>();

	/** The theme of each editor window, and the one the agent window goes by. */
	private readonly colors = new WeakMap<Electron.BrowserWindow, IConnColors>();
	private agentColors: IConnColors | undefined;
	private paintAgent: ((css: string | undefined) => Promise<void>) | undefined;
	/** The editor windows asking whether to trust their folder, and what Conn last said about it. */
	private readonly trustAsked = new Map<Electron.BrowserWindow, DeferredPromise<{ restricted: boolean }>>();
	private readonly trusted = new WeakMap<ConnPanel, string>();
	private readonly tabs: ConnTabs;
	/** The browser tab to point at something in, until the chat is there to take that. */
	private readonly toPick = new WeakMap<Electron.BrowserWindow, string>();
	private readonly rewriter = new ConnRewriter();
	private readonly edits = new ConnEdits(chat => this.chats.get(chat)?.folder, path => this.tellEditors(ConnEvent.Editing, path), edited => this.tellEditors(ConnEvent.Edited, edited));

	constructor(
		@IEnvironmentMainService private readonly environmentMainService: IEnvironmentMainService,
		@ILifecycleMainService private readonly lifecycleMainService: ILifecycleMainService,
		@IWindowsMainService private readonly windowsMainService: IWindowsMainService,
		@IStateService private readonly stateService: IStateService,
		@IBrowserViewMainService browserViews: IBrowserViewMainService,
		@ILogService private readonly logService: ILogService
	) {
		super();

		this.tabs = new ConnTabs(browserViews, chat => {
			const window = this.chats.get(chat)?.panel?.host;
			const id = window && !window.isDestroyed() ? windowsMainService.getWindows().find(({ win }) => win === window)?.id : undefined;
			return window && id !== undefined ? { window, id } : undefined;
		}, host => this.colors.get(host));

		const root = process.env['CONN_APP_ROOT'] || (environmentMainService.isBuilt ? join(environmentMainService.appRoot, '..', 'conn', 'app.asar') : join(environmentMainService.appRoot, '..', 'conn'));
		// Conn knows its pages by their address, in which Chromium writes the drive large and VS Code small.
		this.root = isWindows ? root.replace(/^[a-z]:/, drive => drive.toUpperCase()) : root;
		// Agents work in the editor's browser too, with what Conn puts in the pages of its own.
		BrowserSession.preloads.add(join(this.root, 'src', 'main', 'page-script.js'));
		// The app has the folder Conn has always had. A build run from its source keeps away from that.
		this.userData = environmentMainService.isBuilt ? environmentMainService.userDataPath : join(environmentMainService.userDataPath, 'conn-agent');

		const windowOf = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => electron.BrowserWindow.fromWebContents(event.sender) ?? undefined;
		const panelOf = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, page = ConnPage.Chat) => { const window = windowOf(event); return window && this.panels[page].get(window); };
		const on = (request: ConnRequest, listener: (event: Electron.IpcMainEvent, arg: never) => void) => {
			validatedIpcMain.on(request, listener as (event: Electron.IpcMainEvent, arg: unknown) => void);
			this._register(toDisposable(() => validatedIpcMain.removeListener(request, listener as (event: Electron.IpcMainEvent, arg: unknown) => void)));
		};
		const handle = (request: ConnRequest, handler: (event: Electron.IpcMainInvokeEvent, arg: never) => Promise<unknown>) => {
			validatedIpcMain.handle(request, handler as (event: Electron.IpcMainInvokeEvent, arg: unknown) => Promise<unknown>);
			this._register(toDisposable(() => validatedIpcMain.removeHandler(request)));
		};
		on(ConnRequest.Place, (event, placement: IConnPlacement) => this.place(windowOf(event), placement));
		on(ConnRequest.Colors, (event, colors: IConnColors) => this.setColors(windowOf(event), colors));
		on(ConnRequest.Focus, (event, page: ConnPage) => panelOf(event, page)?.focus());
		on(ConnRequest.Settings, (event, section: string) => { const window = windowOf(event); if (window) { this.sections.set(window, section); this.panels[ConnPage.Settings].get(window)?.goTo(section); } });
		on(ConnRequest.SettingsClosed, event => { const window = windowOf(event); if (window) { this.sections.delete(window); this.gone(window, ConnPage.Settings); } });
		on(ConnRequest.Agent, (_event, folder: string | undefined) => this.showAgent(folder));
		on(ConnRequest.NewChat, event => panelOf(event)?.run('window.connChat.newChat()'));
		on(ConnRequest.ShowChat, (event, key: string) => panelOf(event)?.run(`window.connChat.open(${JSON.stringify({ key })})`));
		on(ConnRequest.CloseChat, (event, key: string) => panelOf(event)?.run(`window.connChat.close(${JSON.stringify(key)})`));
		on(ConnRequest.Code, (event, code: IConnCode[]) => { const window = windowOf(event); if (window) { this.code.set(window, [...this.code.get(window) ?? [], ...code]); this.addCode(window); } });
		handle(ConnRequest.Picture, async (event, page: ConnPage) => panelOf(event, page)?.picture());
		handle(ConnRequest.OpenChat, async (event, id: string) => { const panel = panelOf(event); return !!panel && this.openChat(panel, id); });
		handle(ConnRequest.OpenChats, async event => panelOf(event)?.open);
		handle(ConnRequest.Pick, async (event, id: string) => { const window = windowOf(event); return window && (this.toPick.set(window, id), this.pick(window)); });
		handle(ConnRequest.Chats, async event => { const panel = panelOf(event); return panel ? this.chatsOf(panel) : []; });
		handle(ConnRequest.MoveChat, async event => { const panel = panelOf(event); return panel && this.moveChat(panel); });
		handle(ConnRequest.Rewrite, async (_event, request: IConnRewrite) => {
			try {
				await this.start(request.folder);
				return { lines: await this.rewriter.rewrite(request) };
			} catch (error) {
				this.logService.error('[conn] could not rewrite', error);
				return { error: error.message };
			}
		});

		handle(ConnRequest.Trust, async (event, trust: IConnTrust) => this.trust(windowOf(event), trust).catch(error => { this.logService.error('[conn] could not trust a folder', error); return error.message; }));

		lifecycleMainService.keepRunning = () => this.staysWithoutEditor();
		lifecycleMainService.comeBack = () => this.comeBack();
		this._register(windowsMainService.onDidOpenWindow(() => this.remember()));
		this._register(windowsMainService.onDidDestroyWindow(() => this.remember()));

	}

	/** The app is ending. Not before-quit, where Conn does this on its own: an editor with unsaved work can still call that off. */
	override dispose(): void {
		this.quit();
		for (const window of [...this.windows]) {
			window.destroy();
		}
		super.dispose();
	}

	//#region Windows

	/** At the start, with nothing named to open: the windows there were. Answers whether an editor was one of them. */
	restore(): boolean {
		const { agent, editor } = this.stateService.getItem<IOpenWindows>(WINDOWS_KEY) ?? { agent: true, editor: false };
		if (agent) {
			this.showAgent(undefined);
		}
		return editor;
	}

	private remember(): void {
		const open: IOpenWindows = { agent: !!this.agent && !this.agent.isDestroyed() && this.agent.isVisible(), editor: this.windowsMainService.getWindowCount() > 0 };
		// The last window to close is one to come back to.
		if ((open.agent || open.editor) && !this.quitting && !this.lifecycleMainService.quitRequested) {
			this.stateService.setItem(WINDOWS_KEY, open);
		}
	}

	/** Conn started with the computer: it runs, and has no window until it is asked for. */
	startHidden(): void {
		this.agentWanted.complete();
		this.start(undefined).catch(() => { /* logged */ });
	}

	async showAgent(folder: string | undefined): Promise<void> {
		this.showOnceMade = true;
		this.agentWanted.complete();
		try {
			await this.start(folder);
			await this.agentLoaded.p;
		} catch {
			return; // the editor says so
		}
		if (this.agent && !this.agent.isDestroyed()) {
			if (this.agent.isMinimized()) {
				this.agent.restore();
			}
			this.agent.show();
			this.agent.focus();
			if (folder) {
				await this.openFolder(folder);
			}
		}
	}

	/** The editor for the folder the agent window is on, or the one there is. */
	private async showEditor(): Promise<void> {
		const { focused, chats } = await this.ask<IProjectInfo>('project:info');
		const folder = focused && focused !== chats ? focused : undefined;
		const last = this.windowsMainService.getLastActiveWindow();
		if (!folder && last) {
			last.focus();
			return;
		}
		await this.windowsMainService.open({
			context: OpenContext.API,
			cli: this.environmentMainService.args,
			urisToOpen: folder ? [{ folderUri: URI.file(folder) }] : undefined,
			forceEmpty: !folder,
			forceNewWindow: true // unless a window has the folder already
		});
	}

	/** The app was started again, with nothing to open. */
	private comeBack(): boolean {
		const agent = this.agent && !this.agent.isDestroyed() ? this.agent : undefined;
		const last = this.windowsMainService.getLastActiveWindow();
		if (last && !agent?.isVisible()) {
			last.focus();
		} else {
			this.showAgent(undefined);
		}
		return true;
	}

	private staysWithoutEditor(): boolean {
		const agent = this.agent;
		if (!agent || agent.isDestroyed() || this.quitting) {
			return false;
		}
		if (agent.isVisible() || agent.isMinimized()) {
			return true;
		}
		// Hidden, it stays for its routines if Conn would hide rather than close.
		let stays = false;
		agent.emit('close', { preventDefault: () => { stays = true; }, asking: true });
		return stays;
	}

	private onAgentClose(event: Electron.Event & { asking?: boolean }): void {
		if (event.asking) {
			return;
		}
		const editors = this.windowsMainService.getWindowCount() > 0;
		if (this.lifecycleMainService.quitRequested) {
			if (editors) {
				event.preventDefault(); // they may have unsaved work, and once they are closed it is this one's turn
			} else {
				this.quit();
			}
		} else if (editors || isMacintosh) {
			// The chats of the editor windows are Conn's as well, and it does not run without its window.
			event.preventDefault();
			this.agent?.hide();
		}
	}

	private quit(): void {
		if (!this.quitting) {
			this.quitting = true;
			this.onQuit.forEach(listener => listener());
		}
	}

	private tellEditors(event: ConnEvent, ...args: unknown[]): void {
		for (const window of this.windowsMainService.getWindows()) {
			window.win?.webContents.send(event, ...args);
		}
	}

	//#endregion

	//#region Chats in editor windows

	private place(host: Electron.BrowserWindow | undefined, placement: IConnPlacement): void {
		if (!host) {
			return;
		}
		const { page } = placement;
		const known = this.placements[page].has(host);
		if (known || placement.visible) {
			this.placements[page].set(host, placement);
		}
		const panel = this.panels[page].get(host);
		if (panel) {
			panel.place(placement);
			if (panel.folder !== placement.folder) {
				this.moveTo(panel, placement.folder);
			}
		} else if (!known && placement.visible) {
			host.once('closed', () => this.gone(host, page));
			this.openPanel(host, placement);
		}
	}

	private async setColors(host: Electron.BrowserWindow | undefined, colors: IConnColors): Promise<void> {
		if (!host) {
			return;
		}
		this.colors.set(host, colors);
		this.tabs.colored(host);
		for (const panel of this.pages(host)) {
			const dark = panel.dark;
			await panel.setColors(colors);
			if (dark !== colors.dark) {
				panel.send('settings:changed', this.forPanel(panel, 'settings:changed', await this.ask<ISettings>('settings:get')));
			}
		}
		const before = this.agentColors ?? this.stateService.getItem<IConnColors>(COLORS_KEY);
		if (JSON.stringify(before) !== JSON.stringify(colors)) {
			this.agentColors = colors;
			this.stateService.setItem(COLORS_KEY, colors);
			await this.colorAgent(!!before);
		}
	}

	/** The agent window has the editor's theme too. Light or dark is a setting of Conn's, so with `switched` that goes along. */
	private async colorAgent(switched: boolean): Promise<void> {
		const contents = this.agent && !this.agent.isDestroyed() ? this.agent.webContents : undefined;
		if (!contents || !this.agentColors) {
			return;
		}
		const { agent, dark, ground } = this.agentColors;
		await this.paintAgent?.(agent);
		const settings = await this.ask<ISettings>('settings:get');
		const chosen = settings.appearance?.theme;
		if (switched && dark !== (chosen === 'system' ? electron.nativeTheme.shouldUseDarkColors : chosen === 'dark')) {
			await this.ask('settings:set', { appearance: { theme: dark ? 'dark' : 'light' } });
		} else {
			// Conn's terminals read their colors when a setting for the look changes, so one does, and is what it was again.
			contents.send('settings:changed', { ...settings, appearance: { ...settings.appearance, accent: '' } });
			contents.send('settings:changed', settings);
		}
		if (ground) {
			this.agent?.setBackgroundColor(ground);
		}
	}

	private async openPanel(host: Electron.BrowserWindow, { page, folder }: IConnPlacement): Promise<void> {
		try {
			await this.start(folder);
			if (folder) {
				await this.openFolder(folder);
			}
		} catch (error) {
			if (this.placements[page].delete(host)) {
				host.webContents.send(ConnEvent.Failed, error.message);
			}
			return;
		}
		const placement = this.placements[page].get(host);
		if (!placement) {
			return; // it closed meanwhile
		}
		const panel: ConnPanel = this.make(() => new ConnPanel(page, host, { ...this.pagePreferences, partition: PANEL_PARTITION }, join(this.root, 'build', 'renderer', 'index.html'), () => this.stopChats(panel)));
		connContents.add(panel.webContents);
		panel.folder = folder;
		panel.section = this.sections.get(host) ?? '';
		this.panels[page].set(host, panel);
		const colors = this.colors.get(host);
		if (colors) {
			panel.setColors(colors);
		}
		panel.place(placement);
		panel.loaded.then(() => timeout(1500)).then(() => this.agentWanted.complete()); // the chat is still drawing
		panel.load();
		if (placement.folder !== folder) {
			this.moveTo(panel, placement.folder);
		}
		if (page === ConnPage.Chat) {
			this.addCode(host);
			this.pick(host);
			this.tellTrust(panel);
		}
	}

	/** The editor window is on another folder. Its chat was about the last one, so there is a new one. */
	private async moveTo(panel: ConnPanel, folder: string | undefined): Promise<void> {
		panel.folder = folder;
		if (folder) {
			await this.openFolder(folder);
		}
		panel.send('project:changed', this.forPanel(panel, 'project:changed', await this.ask('project:info')));
		if (panel.page === ConnPage.Chat) {
			panel.run('window.connChat.newChat()');
			this.tellTrust(panel);
		}
	}

	/** What a person said in the editor about its folder, for the agents. */
	private async trust(host: Electron.BrowserWindow | undefined, { folder, trusted, parent }: IConnTrust): Promise<string | undefined> {
		const asked = host && this.trustAsked.get(host);
		if (host) {
			this.trustAsked.delete(host);
		}
		if (trusted || !asked) {
			await this.start(folder);
			await this.openFolder(folder);
			const failed = trusted
				? await this.ask<{ error?: string }>('trust:grant', { project: folder, parent: !!parent })
				: await this.ask<{ error?: string }>('trust:revoke', { dir: await fs.realpath(folder).catch(() => folder) });
			if (failed.error) {
				asked?.complete({ restricted: false });
				return failed.error;
			}
		}
		asked?.complete({ restricted: !trusted });
		return undefined;
	}

	/** Tells an editor when Conn trusts its folder, and when it stops to. An editor that already trusts one Conn does not is left alone. */
	private async tellTrust(panel: ConnPanel): Promise<void> {
		const { folder } = panel;
		if (!folder || panel.page !== ConnPage.Chat) {
			return;
		}
		const { trusted } = await this.ask<{ trusted: boolean }>('trust:state', { project: folder });
		const before = this.trusted.get(panel);
		if (trusted ? before !== folder : before === folder) {
			this.trusted.set(panel, trusted ? folder : '');
			panel.host.webContents.send(ConnEvent.Trust, { folder, trusted } satisfies IConnTrust);
		}
	}

	/** The pages of one editor window, or of all. */
	private pages(host?: Electron.BrowserWindow): ConnPanel[] {
		return Object.values(this.panels).flatMap(panels => [...panels.values()]).filter(panel => !host || panel.host === host);
	}

	private gone(host: Electron.BrowserWindow, page: ConnPage): void {
		this.placements[page].delete(host);
		const panel = this.panels[page].get(host);
		if (panel) {
			this.panels[page].delete(host);
			this.stopChats(panel);
			panel.dispose();
		}
	}

	/** Its page is gone, and with it whoever would hear of its chats. They are saved, as every chat is. */
	private stopChats(panel: ConnPanel): void {
		for (const [chat, { panel: owner }] of this.chats) {
			if (owner === panel) {
				this.chats.delete(chat);
				if (!this.quitting) {
					this.ask('agent:reset', { chat }).catch(error => this.logService.error('[conn] could not stop a chat', error));
				}
			}
		}
		this.lists.forEach(list => list.delete(panel));
	}

	/** Conn runs chats only in folders it has open. Which one its window is on stays as it is. */
	private async openFolder(dir: string): Promise<void> {
		const opened = await this.ask<{ error?: string }>('project:open', { dir, focus: false, evict: false });
		if (opened?.error) {
			await this.ask('project:open', { dir, focus: false }); // full: the one longest unused makes way
		}
	}

	private async sessionsOf(panel: ConnPanel): Promise<(ISession & { project: string })[]> {
		const { chats } = await this.ask<IProjectInfo>('project:info');
		const dir = panel.folder ?? chats;
		const { projects } = await this.ask<IHistory>('agent:history');
		return (projects.find(project => project.dir === dir)?.sessions ?? []).filter(session => !session.teammate).map(session => ({ ...session, project: dir }));
	}

	private async chatsOf(panel: ConnPanel): Promise<IConnChat[]> {
		const [sessions, current] = await Promise.all([this.sessionsOf(panel), panel.run<{ session?: string } | undefined>('window.connIde.chat()')]);
		return sessions
			.map(({ id, title, at }) => ({ id, title: title || 'Untitled', at: at ?? 0, current: id === current?.session }))
			.sort((a, b) => b.at - a.at);
	}

	private async openChat(panel: ConnPanel, id: string): Promise<boolean> {
		const session = (await this.sessionsOf(panel)).find(session => session.id === id);
		if (session) {
			await panel.run(`window.connChat.openTab(${JSON.stringify(session)})`);
		}
		return !!session;
	}

	/** Has the person point at something in a tab of the browser, and puts it with what is being written in the chat. */
	private async pick(host: Electron.BrowserWindow): Promise<string | undefined> {
		const panel = this.panels[ConnPage.Chat].get(host);
		await panel?.loaded;
		const id = this.toPick.get(host);
		if (!panel || !id) {
			return undefined; // the chat is on its way, and this comes again with it
		}
		this.toPick.delete(host);
		const chat = await panel.run<{ key: string }>('window.connIde.chat()');
		if (!chat) {
			return undefined;
		}
		host.webContents.send(ConnEvent.Picking, true);
		const picked = await this.ask<{ hit?: unknown; shotPath?: string; error?: string } | null>('editor:pick', { chat: chat.key, id });
		if (host.isDestroyed()) {
			return undefined;
		}
		host.webContents.send(ConnEvent.Picking, false);
		if (picked?.hit) {
			await panel.run(`window.addAttachment(${JSON.stringify(picked.hit)}, ${JSON.stringify(picked.shotPath ?? null)})`);
			panel.focus();
		}
		return picked?.error;
	}

	/** The chat may have to open first, for which the code waits. */
	private async addCode(host: Electron.BrowserWindow): Promise<void> {
		const panel = this.panels[ConnPage.Chat].get(host);
		await panel?.loaded;
		const code = this.code.get(host);
		if (panel && code) {
			this.code.delete(host);
			await panel.run(`window.connChat.addCode(${JSON.stringify(code)})`);
			panel.focus();
		}
	}

	private async moveChat(panel: ConnPanel): Promise<string | undefined> {
		const chat = await panel.run<{ key: string; session?: string; title?: string; busy?: boolean } | undefined>('window.connIde.chat()');
		if (chat?.busy) {
			return 'This chat can move to the agent window once its reply ends.';
		}
		const session = chat?.session && (await this.sessionsOf(panel)).find(({ id }) => id === chat.session);
		await this.showAgent(panel.folder);
		if (chat && session) {
			await this.ask('agent:reset', { chat: chat.key, idleOnly: true });
			await this.agent?.webContents.executeJavaScript(`window.connRail?.refresh(); window.connChat.open(${JSON.stringify(session)})`);
			await panel.run(`window.connChat.close(${JSON.stringify(chat.key)})`);
		}
		return undefined;
	}

	/** What Conn answers or tells, as it is for an editor's chat: on that window's folder, in its colors, and with no teammates. */
	private forPanel(panel: ConnPanel, channel: string, value: unknown): unknown {
		if (!value || typeof value !== 'object') {
			return value;
		}
		if (channel.startsWith('project:') && Array.isArray((value as IProjectInfo).projects)) {
			const info = value as IProjectInfo;
			const dir = panel.folder ?? info.chats;
			return { ...info, ...(info.projects.find(project => project.dir === dir) ?? { dir, name: basename(dir) }), focused: dir };
		}
		if (channel.startsWith('settings:') && (value as ISettings).appearance) {
			const settings = value as ISettings;
			if (panel.page === ConnPage.Settings) {
				return { ...settings, appearance: { ...settings.appearance, theme: panel.dark ? 'dark' : 'light' } };
			}
			return {
				...settings,
				appearance: { ...settings.appearance, theme: panel.dark ? 'dark' : 'light' },
				startup: { ...settings.startup, checkUpdates: false },
				onboarding: { done: true, step: 0, version: 1 },
				tours: { off: true }
			};
		}
		if (channel === 'trust:notice') {
			return panel.page === ConnPage.Chat ? { ...value, inEditor: true } : null;
		}
		if (channel === 'teammates:list') {
			return [];
		}
		if (channel === 'agent:history') {
			const history = value as IHistory;
			return { ...history, projects: history.projects.map(project => ({ ...project, sessions: project.sessions.filter(session => !session.teammate) })), teammateLatest: {} };
		}
		return value;
	}

	//#endregion

	//#region Between Conn and its pages

	/** Asks Conn something, as its page does. */
	private async ask<T>(channel: string, args?: unknown): Promise<T> {
		const handler = this.handlers.get(channel);
		if (!handler || !this.agent || this.agent.isDestroyed()) {
			throw new Error(`Conn does not answer ${channel}.`);
		}
		const sender = this.agent.webContents;
		const event: Partial<Electron.IpcMainInvokeEvent> = { sender, senderFrame: sender.mainFrame };
		return handler(event as Electron.IpcMainInvokeEvent, args) as T;
	}

	/** The editor's chat a message is from. */
	private panelOf(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): ConnPanel | undefined {
		for (const panel of this.pages()) {
			if (panel.webContents === event.sender) {
				return event.senderFrame === event.sender.mainFrame ? panel : undefined;
			}
		}
		return undefined;
	}

	/** Conn has a message from a page. */
	private heard(channel: string, handler: Handler, event: Electron.IpcMainInvokeEvent, args: unknown[]): unknown {
		const panel = this.panelOf(event);
		let arg = args[0] as IArgs | undefined;
		if (channel === 'links:openExternal' && String(arg?.url).startsWith(CONN_LINK)) {
			return this.asked(panel, new URL(arg!.url!));
		}
		if (LISTS.test(channel) && Array.isArray(arg?.list)) {
			const all = this.lists.get(channel) ?? new Map();
			this.lists.set(channel, all.set(panel, arg.list));
			arg = { ...arg, list: [...all.values()].flat() };
		}
		if (channel.startsWith('agent:') && typeof arg?.chat === 'string' && (panel || arg.project)) {
			this.chats.set(arg.chat, { ...this.chats.get(arg.chat), panel, ...(arg.project && { folder: arg.project }) });
		}
		if (panel && this.agent) {
			if (channel === 'trust:ask') {
				const asked = this.trustAsked.get(panel.host) ?? new DeferredPromise();
				this.trustAsked.set(panel.host, asked);
				panel.host.webContents.send(ConnEvent.AskTrust, arg);
				return asked.p;
			}
			if (channel === 'win:state') {
				return { maximized: false, fullScreen: false };
			}
			if (NOT_FROM_PANELS.test(channel)) {
				return undefined;
			}
			if (NOT_YET.test(channel) && !this.agentLoaded.isSettled) {
				return this.agentLoaded.p.then(() => this.heard(channel, handler, event, args));
			}
			if (channel === 'agent:notify') {
				return this.notify(panel, arg ?? {});
			}
			if (channel === 'project:focus') {
				channel = 'project:info';
				handler = this.handlers.get(channel)!;
			} else if (channel === 'project:open') {
				arg = { ...arg, ...{ focus: false } };
			}
			const contents = this.agent.webContents;
			const own = event;
			event = new Proxy(own, {
				get: (target, key) => key === 'sender' ? contents : key === 'senderFrame' ? contents.mainFrame : Reflect.get(target, key),
				// The one thing Conn sets: its answer to a page that waits for it.
				set: (target, key, value) => Reflect.set(target, key, key === 'returnValue' ? this.forPanel(panel, channel, value) : value)
			});
		}
		const answer = () => handler(event, arg, ...args.slice(1));
		if (channel === 'agent:send' || channel === 'agent:resume') {
			return this.freed(arg ?? {}).then(taken => taken ?? answer());
		}
		if (!panel) {
			return answer();
		}
		const result = answer();
		if (panel.page === ConnPage.Settings && STARTS_ON.test(channel)) {
			Promise.resolve(result).then(() => this.ask<object>('agent:models')).then(starts => {
				const payload = { ...starts, picked: true };
				this.pages().filter(other => other !== panel).forEach(other => other.send('agent:driver', payload));
				this.agent?.webContents.send('agent:driver', payload);
			}).catch(error => this.logService.error('[conn] could not tell what chats start on', error));
		}
		return result instanceof Promise ? result.then(value => this.forPanel(panel, channel, value)) : this.forPanel(panel, channel, result);
	}

	/** A chat can be open in several windows, and runs in one: the one it is written in. Answers why not when it is at work in another. */
	private async freed({ chat, session, id }: IArgs): Promise<{ error: string } | undefined> {
		const wanted = session ?? id;
		for (const [other, { session }] of this.chats) {
			if (wanted && session === wanted && other !== chat) {
				const { working } = await this.ask<{ working?: boolean }>('agent:reset', { chat: other, idleOnly: true });
				if (working) {
					return { error: 'This chat is at work in another window.' };
				}
				this.chats.set(other, { ...this.chats.get(other), session: undefined });
			}
		}
		return undefined;
	}

	/** Conn tells its page something. */
	private told(channel: string, payload: unknown, send: (payload: unknown) => void): void {
		try {
			this.rewriter.heard(channel, payload);
			this.edits.heard(channel, payload);
		} catch (error) {
			this.logService.error('[conn] could not follow a message', error); // Conn still gets it
		}
		const { chat, msg, sessionId } = (payload ?? {}) as { chat?: string; msg?: { type?: string; session_id?: string }; sessionId?: string };
		const known = typeof chat === 'string' ? this.chats.get(chat) : undefined;
		if (typeof chat === 'string' && channel === 'agent:closed') {
			this.chats.set(chat, { ...known, session: undefined });
		} else if (typeof chat === 'string' && (msg?.session_id || sessionId)) {
			this.chats.set(chat, { ...known, session: msg?.session_id || sessionId });
		}
		if (!known?.panel) {
			send(payload);
			if (typeof chat !== 'string' && FOR_PANELS.test(channel)) {
				this.pages().forEach(panel => panel.send(channel, this.forPanel(panel, channel, payload)));
				if (channel === 'trust:changed') {
					this.pages().forEach(panel => this.tellTrust(panel));
				}
			}
			return;
		}
		known.panel.send(channel, payload);
		if (channel === 'agent:reveal') {
			this.reveal(known.panel);
		} else if (msg?.type === 'result') {
			this.agent?.webContents.executeJavaScript('window.connRail?.refresh()').catch(() => { /* it is loading */ });
		}
	}

	private reveal(panel: ConnPanel): void {
		panel.host.show();
		panel.host.focus();
		panel.host.webContents.send(ConnEvent.Reveal);
	}

	/** A chat in an editor window has news. Conn would look at its own window for whether it is seen, and show that one. */
	private async notify(panel: ConnPanel, { chat, title, body }: IArgs): Promise<void> {
		const { notifications } = await this.ask<ISettings>('settings:get');
		if (!notifications?.enabled || panel.host.isFocused() || !electron.Notification.isSupported()) {
			return;
		}
		const note = new electron.Notification({ title: String(title), body: String(body ?? ''), silent: notifications.sound === false });
		this.notes.add(note); // or it is collected, and a click on it does nothing
		note.on('close', () => this.notes.delete(note));
		note.on('click', () => {
			this.notes.delete(note);
			panel.send('agent:reveal', { chat });
			this.reveal(panel);
		});
		note.show();
	}

	/** What the pages ask of the editor (see connPage). */
	private async asked(panel: ConnPanel | undefined, link: URL): Promise<{ ok?: true; error?: string }> {
		const args = link.searchParams;
		if (!panel) {
			await this.showEditor();
			return { ok: true };
		}
		const tell = (event: ConnEvent, arg?: unknown): { ok: true } => {
			panel.host.webContents.send(event, arg);
			return { ok: true };
		};
		switch (link.hostname) {
			case 'has':
			case 'open': {
				const path = resolve(args.get('dir') || panel.folder || '/', args.get('path') ?? '');
				if (!await fs.stat(path).then(stat => stat.isFile(), () => false)) {
					return { error: 'there is no such file' };
				}
				return link.hostname === 'has' ? { ok: true } : tell(ConnEvent.Open, { path, line: Number(args.get('line')) || undefined } satisfies IConnOpen);
			}
			case 'chats': return tell(ConnEvent.OpenChats, panel.open = JSON.parse(args.get('list')!));
			case 'pick': return tell(ConnEvent.Pick);
			case 'browse': return tell(ConnEvent.Browse, args.get('url'));
			case 'run': return tell(ConnEvent.Run, args.get('command'));
			case 'review': return tell(ConnEvent.Review);
			case 'move': return tell(ConnEvent.Move);
			case 'settings': return tell(ConnEvent.ShowSettings, args.get('section') || undefined);
			case 'theme': return tell(ConnEvent.ChooseTheme);
			case 'setup': {
				await this.showAgent(undefined);
				await this.agent?.webContents.executeJavaScript('window.connOnboarding?.open()');
				return { ok: true };
			}
			default: return { error: 'the editor does not know that' };
		}
	}

	//#endregion

	//#region Conn's main process

	private start(folder: string | undefined): Promise<void> {
		return this.started ??= this.doStart(folder).catch(error => {
			this.started = undefined;
			this.logService.error('[conn] Conn did not start', error);
			throw error;
		});
	}

	private async doStart(folder: string | undefined): Promise<void> {
		const { version } = JSON.parse(await fs.readFile(join(this.root, 'package.json'), 'utf8'));
		await fs.mkdir(this.userData, { recursive: true });
		this.load(version, folder);
		await this.answers.p;
	}

	private load(version: string, folder: string | undefined): void {
		const main = join(this.root, 'src', 'main', 'index.js');
		const require = createRequire(main);
		const loader = require('module') as ModuleLoader;
		const facade = this.facade(version);
		const inside = join(this.root, 'src', sep);
		const original = loader._load;
		const cleaned = new Map<unknown, unknown>();
		const rewriter = this.rewriter;
		loader._load = function (request, parent, isMain) {
			const conns = !!parent?.filename?.startsWith(inside);
			if (conns && request === 'electron') {
				return facade;
			}
			const exports = original.call(this, request, parent, isMain);
			if (conns && basename(request) === 'memory-review') {
				return rewriter.listen(exports as Record<string, Function>);
			}
			const clean = conns && startsProcesses[basename(request)];
			if (!clean) {
				return exports;
			}
			if (!cleaned.has(exports)) {
				cleaned.set(exports, clean(exports as Record<string, Function>));
			}
			return cleaned.get(exports);
		};

		// Conn opens on the folder named here, as it does for `conn <folder>`. With anything here it is also no bare
		// launch, which would bring forward a Conn already running in the background instead of opening in this one.
		// It looks while it starts, so this stays until its window is there.
		process.env['CONN_CWD'] = folder ?? 'none';
		require(main);
	}

	private facade(version: string): unknown {
		const listen = (event: string, listener: Listener) => {
			switch (event) {
				case 'window-all-closed': break; // VS Code's to decide
				case 'activate': break; // and its window is only ever hidden
				case 'before-quit': this.onQuit.push(listener); break;
				default: electron.app.on(event as 'quit', listener);
			}
			return app;
		};
		const app: Electron.App = this.over(electron.app, {
			on: listen,
			addListener: listen,
			getPath: (name: Parameters<Electron.App['getPath']>[0]) => name === 'userData' ? this.userData : electron.app.getPath(name),
			getAppPath: () => this.root,
			getVersion: () => version,
			// Conn takes the names of the app and of Electron out of this, or Google refuses its sign-ins. Here the
			// app has another name, and what Conn makes of it is for Conn's pages only (see below).
			userAgentFallback: electron.app.userAgentFallback.replace(/\S+(?= Chrome\/)/, `conn/${version}`),
			editorTabs: this.tabs,
			exit: () => this.logService.info('[conn] asked to exit, which is the editor\'s to do')
		});

		const created = (_event: unknown, contents: Electron.WebContents) => {
			if (isConnContents(contents)) {
				contents.session.setUserAgent(app.userAgentFallback);
				contents.setUserAgent(app.userAgentFallback);
				contents.on('before-input-event', (event, input) => this.onKey(event, input, contents));
			}
		};
		electron.app.on('web-contents-created', created);
		this._register(toDisposable(() => electron.app.removeListener('web-contents-created', created)));
		const BrowserWindow = new Proxy(electron.BrowserWindow, {
			construct: (target, [options = {}]: [Electron.BrowserWindowConstructorOptions?]) => {
				const webPreferences = { partition: PARTITION, ...options.webPreferences };
				// The one window with the whole app in it.
				const agent = options.webPreferences?.preload === join(this.root, 'src', 'preload', 'index.js');
				const window = this.make(() => new target({ ...options, webPreferences, ...(agent && { show: this.showOnceMade }) }));
				connContents.add(window.webContents);
				this.windows.add(window);
				window.on('closed', () => this.windows.delete(window));
				if (agent) {
					this.pagePreferences = webPreferences;
					this.adopt(window);
				}
				return window;
			},
			get: (target, key) => key === 'getAllWindows' ? () => [...this.windows] : Reflect.get(target, key)
		});
		const WebContentsView = new Proxy(electron.WebContentsView, {
			construct: (target, [options = {}]: [Electron.WebContentsViewConstructorOptions?]) => {
				// A view with no storage of its own shows a page of Conn's, such as what an agent does to the page under it.
				const own = options.webContents || options.webPreferences?.session;
				const view = this.make(() => new target(own ? options : { ...options, webPreferences: { partition: PARTITION, ...options.webPreferences } }));
				connContents.add(view.webContents);
				return view;
			}
		});
		const Menu = new Proxy(electron.Menu, {
			get: (target, key) => key === 'setApplicationMenu' ? (menu: Electron.Menu | null) => { this.menu = menu; } : Reflect.get(target, key)
		});

		const listeners = new Map<Handler, (event: Electron.IpcMainEvent, ...args: unknown[]) => void>();
		const ipcMain = new Proxy(electron.ipcMain, {
			get: (target, key) => {
				if (key === 'handle') {
					return (channel: string, handler: Handler) => {
						this.handlers.set(channel, handler);
						target.handle(channel, (event, ...args) => this.heard(channel, handler, event, args));
					};
				}
				if (key === 'on') {
					return (channel: string, listener: Handler) => {
						const heard = (event: Electron.IpcMainEvent, ...args: unknown[]) => { this.heard(channel, listener, event as unknown as Electron.IpcMainInvokeEvent, args); };
						listeners.set(listener, heard);
						target.on(channel, heard);
					};
				}
				if (key === 'removeListener' || key === 'off') {
					return (channel: string, listener: Handler) => target.removeListener(channel, listeners.get(listener) ?? listener as () => void);
				}
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});

		return this.over(electron, { app, BrowserWindow, WebContentsView, Menu, ipcMain });
	}

	/** `target` with some of its members replaced. The rest run on `target` itself, as Electron's own objects insist. */
	private over<T extends object>(target: T, own: Record<string, unknown>): T {
		return new Proxy(target, {
			get: (_target, key) => {
				if (typeof key === 'string' && Object.hasOwn(own, key)) {
					return own[key];
				}
				const value = Reflect.get(target, key);
				return target === electron.app as object && typeof value === 'function' ? value.bind(target) : value;
			},
			set: (_target, key, value) => Reflect.set(own, key, value)
		});
	}

	private make<T>(create: () => T): T {
		making++;
		try {
			return create();
		} finally {
			making--;
		}
	}

	/** Conn's window is made. */
	private adopt(window: Electron.BrowserWindow): void {
		delete process.env['CONN_CWD'];
		this.agent = window;
		window.on('close', event => this.onAgentClose(event));
		for (const event of ['show', 'hide']) {
			window.on(event as 'show', () => this.remember());
		}
		const contents = window.webContents;
		const send = contents.send.bind(contents);
		contents.send = (channel, ...args) => this.told(channel, args[0], payload => {
			if (this.agentLoaded.isSettled) {
				send(channel, payload);
			} else if (WORK.test(channel)) {
				this.agentWanted.complete();
				this.agentLoaded.p.then(() => window.isDestroyed() || send(channel, payload));
			}
		});
		this.agentColors ??= this.stateService.getItem<IConnColors>(COLORS_KEY);
		contents.on('dom-ready', () => contents.insertCSS(AGENT_STYLE));
		this.paintAgent = painter(contents);
		this.paintAgent(this.agentColors?.agent);
		contents.on('did-finish-load', () => contents.executeJavaScript(AGENT_SCRIPT).catch(() => { /* it is loading again */ }));
		// A page that loads again has new names for its chats, and Conn stops the ones it had. Those are its own only.
		contents.once('did-finish-load', () => contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
			if (isMainFrame && !isSameDocument) {
				this.pages().forEach(panel => { this.stopChats(panel); panel.load(); });
			}
		}));
		contents.once('dom-ready', () => this.agentLoaded.complete());

		// Conn loads the page as soon as it is ready to answer it. It answers that page only, by its address, so until
		// the page is there a stand-in has that address, for what the editors' chats ask in its name.
		const load = window.loadFile.bind(window);
		window.loadFile = async (file, options) => {
			window.loadFile = load;
			const standIn = { url: pathToFileURL(file).href };
			Object.defineProperty(contents, 'mainFrame', { configurable: true, get: () => standIn });
			this.answers.complete();
			await Promise.race([this.agentWanted.p, timeout(LONGEST_WAIT)]);
			if (window.isDestroyed()) {
				return;
			}
			// Until then the page on its way in has no address, and what a chat asked meanwhile would be refused.
			contents.once('did-navigate', () => delete (contents as { mainFrame?: unknown }).mainFrame);
			return load(file, options);
		};
		this.remember();
	}

	/** The shortcuts a window's menu would take. Conn's menu is on no window here, so that no editor gets its shortcuts. */
	private onKey(event: Electron.Event, input: Electron.Input, contents: Electron.WebContents): void {
		if (input.type !== 'keyDown' || this.pages().some(panel => panel.webContents === contents)) {
			return;
		}
		if (isPress(input, 'CmdOrCtrl+E')) {
			event.preventDefault();
			this.showEditor();
			return;
		}
		const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
			for (const item of items) {
				// The ones with a role, such as Copy, the page does itself.
				const found = item.submenu ? find(item.submenu.items) : !item.role && item.accelerator && item.registerAccelerator && item.enabled && isPress(input, String(item.accelerator)) ? item : undefined;
				if (found) {
					return found;
				}
			}
			return undefined;
		};
		const item = this.menu && find(this.menu.items);
		if (item) {
			event.preventDefault();
			item.click(undefined, this.agent, contents);
		}
	}
}
