/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import electron from 'electron';
import type { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { createRequire } from 'module';
import { promisify } from 'util';
import { validatedIpcMain } from '../../base/parts/ipc/electron-main/ipcMain.js';
import { Event } from '../../base/common/event.js';
import { Disposable, toDisposable } from '../../base/common/lifecycle.js';
import { basename, join, sep } from '../../base/common/path.js';
import { IProcessEnvironment, isMacintosh } from '../../base/common/platform.js';
import { sanitizeProcessEnvironment } from '../../base/common/processes.js';
import { localize } from '../../nls.js';
import { IEnvironmentMainService } from '../../platform/environment/electron-main/environmentMainService.js';
import { ILifecycleMainService } from '../../platform/lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../platform/log/common/log.js';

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

/**
 * Runs Conn's main process inside this one. Conn is the same code as the app of its own, and is not
 * told where it runs: it is handed an `electron` that keeps the things there is only one of (the
 * menu, the data folder, quitting) from reaching VS Code's.
 */
export class ConnAgentView extends Disposable {

	private readonly root: string;
	private readonly userData: string;
	private readonly windows = new Set<Electron.BrowserWindow>();
	private readonly onActivate: Listener[] = [];
	private readonly onQuit: Listener[] = [];
	private menu: Electron.Menu | null = null;
	private loaded = false;

	constructor(
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@ILifecycleMainService private readonly lifecycleMainService: ILifecycleMainService,
		@ILogService private readonly logService: ILogService
	) {
		super();

		this.root = process.env['CONN_APP_ROOT'] || join(environmentMainService.appRoot, '..', 'conn');
		this.userData = join(environmentMainService.userDataPath, 'conn-agent');

		const open = (_event: unknown, folder?: unknown) => this.open(typeof folder === 'string' ? folder : undefined);
		validatedIpcMain.on('vscode:connOpenAgentView', open);
		this._register(toDisposable(() => validatedIpcMain.removeListener('vscode:connOpenAgentView', open)));

		// Not before-quit, where Conn does this on its own: an editor with unsaved work can still call the quit off.
		this._register(Event.once(lifecycleMainService.onWillShutdown)(() => this.onQuit.forEach(listener => listener())));

		// Closing the agent view only hides it, so its agents go on. With no other window left, that is a quit.
		const closed = () => {
			const others = electron.BrowserWindow.getAllWindows().filter(window => window.isVisible() || !this.windows.has(window));
			if (this.windows.size && !others.length) {
				electron.app.quit();
			}
		};
		const created = (_event: unknown, window: Electron.BrowserWindow) => { window.on('closed', closed); };
		electron.app.on('browser-window-created', created);
		this._register(toDisposable(() => electron.app.removeListener('browser-window-created', created)));
	}

	private async open(folder: string | undefined): Promise<void> {
		const window = [...this.windows].find(window => !window.getParentWindow());
		if (window) {
			if (window.isMinimized()) {
				window.restore();
			}
			window.show();
			window.focus();
			return;
		}
		if (this.loaded) {
			this.onActivate.forEach(listener => listener());
			return;
		}

		this.loaded = true;
		try {
			const { version } = JSON.parse(await fs.readFile(join(this.root, 'package.json'), 'utf8'));
			await fs.mkdir(this.userData, { recursive: true });
			this.load(version, folder);
		} catch (error) {
			this.logService.error('[conn] the agent view did not start', error);
			// Not showErrorBox, which stops the whole process until it is answered.
			electron.dialog.showMessageBox({ type: 'error', title: 'Conn', message: localize('conn.agentViewFailed', "The agent view did not start"), detail: error.message });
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
		loader._load = function (request, parent, isMain) {
			const conns = !!parent?.filename?.startsWith(inside);
			if (conns && request === 'electron') {
				return facade;
			}
			const exports = original.call(this, request, parent, isMain);
			const clean = conns && startsProcesses[basename(request)];
			if (!clean) {
				return exports;
			}
			if (!cleaned.has(exports)) {
				cleaned.set(exports, clean(exports as Record<string, Function>));
			}
			return cleaned.get(exports);
		};

		// Conn opens on the folder named here, as it does for `conn <folder>`. It looks again while it
		// starts, to tell a bare launch apart, so this stays until its window is there.
		if (folder) {
			process.env['CONN_CWD'] = folder;
		}
		// It may have handed over last time (see exit), and starts from the top.
		for (const file of Object.keys(require.cache)) {
			if (file.startsWith(inside)) {
				delete require.cache[file];
			}
		}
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
			// Opened without a folder, Conn brings forward a Conn already running in the background and exits.
			// That must not take the editor with it, and the next time has to look again.
			exit: () => {
				this.logService.info('[conn] another Conn is running and was brought forward instead');
				this.loaded = false;
			}
		});

		const created = (_event: unknown, contents: Electron.WebContents) => {
			if (isConnContents(contents)) {
				contents.session.setUserAgent(app.userAgentFallback);
				contents.setUserAgent(app.userAgentFallback);
			}
		};
		electron.app.on('web-contents-created', created);
		this._register(toDisposable(() => electron.app.removeListener('web-contents-created', created)));

		const BrowserWindow = new Proxy(electron.BrowserWindow, {
			construct: (target, [options]: [Electron.BrowserWindowConstructorOptions?]) => this.adopt(this.make(() => new target({
				...options,
				webPreferences: { partition: PARTITION, ...options?.webPreferences }
			}))),
			get: (target, key) => key === 'getAllWindows' ? () => [...this.windows] : Reflect.get(target, key)
		});
		const WebContentsView = new Proxy(electron.WebContentsView, {
			construct: (target, args: [Electron.WebContentsViewConstructorOptions?]) => {
				const view = this.make(() => new target(...args));
				connContents.add(view.webContents);
				return view;
			}
		});
		const Menu = new Proxy(electron.Menu, {
			get: (target, key) => key === 'setApplicationMenu' ? (menu: Electron.Menu | null) => this.setMenu(menu) : Reflect.get(target, key)
		});

		return this.over(electron, { app, BrowserWindow, WebContentsView, Menu });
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

	private adopt(window: Electron.BrowserWindow): Electron.BrowserWindow {
		delete process.env['CONN_CWD'];
		connContents.add(window.webContents);
		this.windows.add(window);
		window.on('closed', () => this.windows.delete(window));
		window.on('close', event => {
			const others = electron.BrowserWindow.getAllWindows().some(other => other !== window && other.isVisible() && !this.windows.has(other));
			if (!this.lifecycleMainService.quitRequested && !window.getParentWindow() && others) {
				event.preventDefault();
				window.hide();
			}
		});

		// Conn's background mode turns a close into a hide, which would stop VS Code's quit half way.
		const on = window.on.bind(window) as (event: string, listener: Listener) => Electron.BrowserWindow;
		window.on = ((event: string, listener: Listener) => on(event, event === 'close' ? (...args) => {
			if (!this.lifecycleMainService.quitRequested) {
				listener(...args);
			}
		} : listener)) as typeof window.on;

		if (this.menu && !isMacintosh) {
			window.setMenu(this.menu);
		}
		return window;
	}

	/** Conn's menu holds its shortcuts, so on its windows only. macOS has the one menu, and it stays VS Code's. */
	private setMenu(menu: Electron.Menu | null): void {
		this.menu = menu;
		if (!isMacintosh) {
			this.windows.forEach(window => window.setMenu(menu));
		}
	}
}
