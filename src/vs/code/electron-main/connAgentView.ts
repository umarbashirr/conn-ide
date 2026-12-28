/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import electron from 'electron';
import type { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { createRequire } from 'module';
import { promisify } from 'util';
import { ConnEvent, ConnRequest, IConnOpen, IConnPlacement, IConnRewrite } from '../../platform/conn/common/conn.js';
import { validatedIpcMain } from '../../base/parts/ipc/electron-main/ipcMain.js';
import { Event } from '../../base/common/event.js';
import { Disposable, toDisposable } from '../../base/common/lifecycle.js';
import { basename, join, resolve, sep } from '../../base/common/path.js';
import { IProcessEnvironment, isMacintosh } from '../../base/common/platform.js';
import { sanitizeProcessEnvironment } from '../../base/common/processes.js';
import { IEnvironmentMainService } from '../../platform/environment/electron-main/environmentMainService.js';
import { ILifecycleMainService } from '../../platform/lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../platform/log/common/log.js';
import { ConnEdits } from './connEdits.js';
import { CONN_LINK } from './connPage.js';
import { ConnRewriter } from './connRewriter.js';
import { ConnWindow } from './connWindow.js';

type Listener = (...args: unknown[]) => void;
type ModuleLoader = { _load(request: string, parent: { filename?: string } | undefined, isMain: boolean): unknown };

// The Conn window's own storage. VS Code answers file: requests in the default session, and refuses ours.
const PARTITION = 'persist:conn-agent';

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
 * Runs Conn's main process inside this one, and puts its window in an editor's. Conn is the same code as the app of
 * its own, and is not told where it runs: it is handed an `electron` that keeps the things there is only one of (the
 * menu, the data folder, quitting) from reaching VS Code's, and whose main window is a view (see ConnWindow).
 */
export class ConnAgentView extends Disposable {

	private readonly root: string;
	private readonly userData: string;
	private readonly windows = new Set<Electron.BrowserWindow>();
	private readonly onActivate: Listener[] = [];
	private readonly onQuit: Listener[] = [];
	private menu: Electron.Menu | null = null;
	private loaded = false;

	private window: ConnWindow | undefined;
	private host: Electron.BrowserWindow | undefined;
	private placement: IConnPlacement | undefined;
	private folder: string | undefined;

	private readonly rewriter = new ConnRewriter();
	private readonly edits = new ConnEdits(() => this.folder, path => this.tellAll(ConnEvent.Editing, path), edited => this.tellAll(ConnEvent.Edited, edited));

	constructor(
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@ILogService private readonly logService: ILogService
	) {
		super();

		this.root = process.env['CONN_APP_ROOT'] || join(environmentMainService.appRoot, '..', 'conn');
		this.userData = join(environmentMainService.userDataPath, 'conn-agent');

		const place = (event: Electron.IpcMainEvent, placement: IConnPlacement) => this.place(electron.BrowserWindow.fromWebContents(event.sender), placement);
		validatedIpcMain.on(ConnRequest.Place, place);
		const focus = () => this.window?.focusChat();
		validatedIpcMain.on(ConnRequest.Focus, focus);
		validatedIpcMain.handle(ConnRequest.Picture, async event => this.host?.webContents === event.sender ? this.window?.picture() ?? [] : []);
		validatedIpcMain.handle(ConnRequest.Rewrite, async (_event, request: IConnRewrite) => {
			try {
				if (!this.loaded) {
					await this.start(request.folder);
				}
				return { lines: await this.rewriter.rewrite(request) };
			} catch (error) {
				this.logService.error('[conn] could not rewrite', error);
				return { error: error.message };
			}
		});
		const came = (_event: unknown, window: Electron.BrowserWindow) => {
			if (this.loaded && window !== this.host && !this.windows.has(window)) {
				window.webContents.send(ConnEvent.Come);
			}
		};
		electron.app.on('browser-window-focus', came);
		this._register(toDisposable(() => {
			electron.app.removeListener('browser-window-focus', came);
			validatedIpcMain.removeListener(ConnRequest.Place, place);
			validatedIpcMain.removeListener(ConnRequest.Focus, focus);
			validatedIpcMain.removeHandler(ConnRequest.Picture);
			validatedIpcMain.removeHandler(ConnRequest.Rewrite);
		}));

		// Not before-quit, where Conn does this on its own: an editor with unsaved work can still call the quit off.
		this._register(Event.once(lifecycleMainService.onWillShutdown)(() => this.onQuit.forEach(listener => listener())));
	}

	private place(host: Electron.BrowserWindow | null, placement: IConnPlacement): void {
		if (!host || (this.host && this.host !== host && !placement.claim)) {
			return;
		}
		if (this.host !== host) {
			this.tell(ConnEvent.Moved);
			this.host = host;
			host.once('closed', () => this.left(host));
		}
		this.placement = placement;
		if (this.window) {
			this.window.place(host, placement.bounds, placement.visible, placement.mode);
			if (placement.folder && placement.folder !== this.folder) {
				this.folder = placement.folder;
				this.window.webContents.executeJavaScript(`window.conn.project.open(${JSON.stringify({ dir: placement.folder, evict: false })})`)
					.catch(error => this.logService.error('[conn] could not open the folder', error));
			}
		} else if (placement.visible) {
			this.start(placement.folder);
		}
	}

	private left(host: Electron.BrowserWindow): void {
		if (this.host !== host) {
			return;
		}
		this.host = undefined;
		this.window?.detach();
		const next = electron.BrowserWindow.getFocusedWindow();
		if (next && !this.windows.has(next)) {
			next.webContents.send(ConnEvent.Come);
		}
		// With no editor left there is no window to have Conn in, which for Conn is its window closing.
		if (!electron.BrowserWindow.getAllWindows().some(window => !this.windows.has(window))) {
			this.window?.destroy();
			this.window = undefined;
		}
	}

	private tell(event: ConnEvent, ...args: unknown[]): void {
		if (this.host && !this.host.isDestroyed()) {
			this.host.webContents.send(event, ...args);
		}
	}

	private tellAll(event: ConnEvent, ...args: unknown[]): void {
		for (const window of electron.BrowserWindow.getAllWindows()) {
			if (!this.windows.has(window) && !connContents.has(window.webContents)) {
				window.webContents.send(event, ...args);
			}
		}
	}

	/** What the docked page asks of the editor (see PAGE_SCRIPT). */
	private async asked(link: URL): Promise<{ ok?: true; error?: string }> {
		switch (link.hostname) {
			case 'has':
			case 'open': {
				const args = link.searchParams;
				const path = resolve(args.get('dir') || this.folder || '/', args.get('path') ?? '');
				if (!await fs.stat(path).then(stat => stat.isFile(), () => false)) {
					return { error: 'there is no such file' };
				}
				if (link.hostname === 'open') {
					this.tell(ConnEvent.Open, { path, line: Number(args.get('line')) || undefined } satisfies IConnOpen);
				}
				return { ok: true };
			}
			case 'review': this.tell(ConnEvent.Review); return { ok: true };
			case 'widen': this.tell(ConnEvent.Widen); return { ok: true };
			default: return { error: 'the editor does not know that' };
		}
	}

	private async start(folder: string | undefined): Promise<void> {
		if (this.loaded) {
			this.onActivate.forEach(listener => listener());
			return;
		}
		this.loaded = true;
		this.folder = folder;
		try {
			const { version } = JSON.parse(await fs.readFile(join(this.root, 'package.json'), 'utf8'));
			await fs.mkdir(this.userData, { recursive: true });
			this.load(version, folder);
		} catch (error) {
			this.loaded = false;
			this.logService.error('[conn] the agent view did not start', error);
			this.tell(ConnEvent.Failed, error.message);
		}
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
				case 'activate': this.onActivate.push(listener); break;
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
		// The windows Conn's pages open are made by Electron, and Conn moves them between its own.
		const opened = (_event: unknown, window: Electron.BrowserWindow) => {
			if (connContents.has(window.webContents)) {
				const setParentWindow = window.setParentWindow.bind(window);
				window.setParentWindow = parent => setParentWindow(this.real(parent) ?? null);
			}
		};
		electron.app.on('browser-window-created', opened);
		this._register(toDisposable(() => electron.app.removeListener('browser-window-created', opened)));

		const BrowserWindow = new Proxy(electron.BrowserWindow, {
			construct: (target, [options = {}]: [Electron.BrowserWindowConstructorOptions?]) => {
				const webPreferences = { partition: PARTITION, ...options.webPreferences };
				// The one window with the whole app in it. Conn's others are small and stay windows.
				if (options.webPreferences?.preload === join(this.root, 'src', 'preload', 'index.js')) {
					return this.make(() => this.embed({ ...options, webPreferences }));
				}
				const window = this.make(() => new target({ ...options, webPreferences, parent: this.real(options.parent) }));
				connContents.add(window.webContents);
				this.windows.add(window);
				window.on('closed', () => this.windows.delete(window));
				return window;
			},
			get: (target, key) => key === 'getAllWindows' ? () => [...(this.window ? [this.window] : []), ...this.windows] : Reflect.get(target, key)
		});
		const WebContentsView = new Proxy(electron.WebContentsView, {
			construct: (target, args: [Electron.WebContentsViewConstructorOptions?]) => {
				const view = this.make(() => new target(...args));
				connContents.add(view.webContents);
				const setWindowOpenHandler = view.webContents.setWindowOpenHandler.bind(view.webContents);
				view.webContents.setWindowOpenHandler = handler => setWindowOpenHandler(details => {
					const response = handler(details);
					const options = response.action === 'allow' ? response.overrideBrowserWindowOptions : undefined;
					return options?.parent ? { ...response, overrideBrowserWindowOptions: { ...options, parent: this.real(options.parent) } } : response;
				});
				return view;
			}
		});
		const dialog = new Proxy(electron.dialog, {
			get: (target, key) => {
				const show = Reflect.get(target, key);
				return typeof show !== 'function' ? show : (first: unknown, ...args: unknown[]) => {
					const parent = first instanceof ConnWindow ? this.real(first) : first;
					return parent ? show.call(target, parent, ...args) : show.call(target, ...args);
				};
			}
		});
		const Menu = new Proxy(electron.Menu, {
			get: (target, key) => key === 'setApplicationMenu' ? (menu: Electron.Menu | null) => { this.menu = menu; } : Reflect.get(target, key)
		});

		const ipcMain = new Proxy(electron.ipcMain, {
			get: (target, key) => {
				if (key === 'handle') {
					return (channel: string, handler: Parameters<Electron.IpcMain['handle']>[1]) => target.handle(channel, channel !== 'links:openExternal' ? handler : (event, args) =>
						String(args?.url).startsWith(CONN_LINK) ? this.asked(new URL(args.url)) : handler(event, args));
				}
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});

		return this.over(electron, { app, BrowserWindow, WebContentsView, Menu, dialog, ipcMain });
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

	private embed(options: Electron.BrowserWindowConstructorOptions): ConnWindow {
		delete process.env['CONN_CWD'];
		const window = this.window = new ConnWindow(options, {
			reveal: () => this.tell(ConnEvent.Reveal),
			putAway: () => this.tell(ConnEvent.PutAway),
			told: (channel, payload) => {
				try {
					this.rewriter.heard(channel, payload);
					this.edits.heard(channel, payload);
				} catch (error) {
					this.logService.error('[conn] could not follow a message', error); // Conn still gets it
				}
			}
		});
		connContents.add(window.webContents);
		if (this.host && this.placement) {
			window.place(this.host, this.placement.bounds, this.placement.visible, this.placement.mode);
		}
		return window;
	}

	/** The window behind one of Conn's, for Electron, which knows only real ones. */
	private real(window: Electron.BaseWindow | ConnWindow | null | undefined): Electron.BrowserWindow | undefined {
		return window instanceof ConnWindow ? window.hostWindow : window as Electron.BrowserWindow | undefined ?? undefined;
	}

	/** The shortcuts a window's menu would take. Conn's menu is on no window here, so that no editor gets its shortcuts. */
	private onKey(event: Electron.Event, input: Electron.Input, contents: Electron.WebContents): void {
		if (input.type !== 'keyDown') {
			return;
		}
		if (isPress(input, 'CmdOrCtrl+E')) {
			event.preventDefault();
			this.tell(ConnEvent.Switch);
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
			item.click(undefined, this.window?.hostWindow, contents);
		}
	}
}
