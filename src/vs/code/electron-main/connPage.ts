/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Keeps one style sheet in a page, the last one asked for, and puts the next one in before it takes that away. A page
 * that loads gets it once it is there: one put in on its way could not be told from the page's own, and would stay.
 */
export function painter(contents: Electron.WebContents): (css: string | undefined) => Promise<void> {
	let wanted: string | undefined;
	let there = false;
	let last: Promise<string | undefined> = Promise.resolve(undefined);
	const put = async () => {
		last = last.then(async key => {
			const next = wanted ? await contents.insertCSS(wanted) : undefined;
			if (key) {
				await contents.removeInsertedCSS(key);
			}
			return next;
		}).catch(() => undefined); // the page went away
		await last;
	};
	contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
		if (isMainFrame && !isSameDocument) {
			there = false;
		}
	});
	contents.on('dom-ready', () => {
		there = true;
		last = Promise.resolve(undefined);
		put();
	});
	return async css => {
		wanted = css;
		if (there) {
			await put();
		}
	};
}

/** The scheme of what Conn's pages ask of the editor. */
export const CONN_LINK = 'conn-ide:';

//#region The agent window: all of Conn, and the switch to the editor

export const AGENT_STYLE = `
#sheet { --winctl: 236px !important; }
#conn-ide-switch { position: fixed; top: 16px; right: 112px; z-index: 21; display: flex; padding: 2px; border-radius: 7px;
	background: color-mix(in srgb, currentColor 9%, transparent); -webkit-app-region: no-drag; }
#conn-ide-switch button { height: 20px; padding: 0 9px; border-radius: 5px; font-size: 12px; line-height: 20px; opacity: .65; }
#conn-ide-switch button:hover { opacity: 1; }
#conn-ide-switch button[aria-checked=true] { background: color-mix(in srgb, currentColor 14%, transparent); opacity: 1; }
`;

export const AGENT_SCRIPT = String.raw`(() => {
	const toEditor = async () => window.conn.links.openExternal('${CONN_LINK}//editor?' + new URLSearchParams({ dir: (await window.conn.project.info()).focused || '' }));
	const group = document.createElement('div');
	group.id = 'conn-ide-switch';
	group.setAttribute('role', 'radiogroup');
	group.setAttribute('aria-label', 'Conn mode');
	for (const name of ['Agent', 'Editor']) {
		const button = document.createElement('button');
		button.textContent = name;
		button.setAttribute('role', 'radio');
		button.setAttribute('aria-checked', String(name === 'Agent'));
		if (name === 'Editor') {
			button.title = 'Go to the editor (Ctrl+E)';
			button.addEventListener('click', toEditor);
		}
		group.append(button);
	}
	const place = () => {
		// In the sheet, so that what Conn puts over the sheet is over this too.
		const sheet = document.querySelector('#sheet');
		if (sheet && group.parentElement !== sheet) {
			sheet.append(group);
		}
	};
	place();
	new MutationObserver(place).observe(document.querySelector('#root'), { childList: true, subtree: true });
	window.connIde = { toEditor };
})()`;

//#endregion

//#region The chat of an editor window: Conn's chat, and nothing around it

export const PANEL_STYLE = `
#boot, section#agent [data-head-right], [data-chat-column]:has(> h1), [data-starter-prompts],
/* The chat is on this window's folder. */
#composer [data-slot=dropdown-menu-trigger]:has(> svg[class*=lucide-folder]) { display: none !important; }
#shell, #shell * { -webkit-app-region: no-drag !important; }
#sheet { margin: 0 !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; }
html, body, #root, #shell, #sheet, section#agent, section#agent > div { background: hsl(var(--sheet)) !important; }
/* A new chat starts at the top, as it does in an editor's side bar. */
section#agent :has(> #composer) > .mt-auto { margin-top: 0 !important; }
section#agent :has(> #composer):has([data-chat-column] > h1) { padding-top: 12px; }
/* One box: what is typed on top, and the row under Conn's own box inside it, at the bottom. */
#composer { position: relative; padding: 0 12px 12px !important; }
#composer [data-slot=input-group] { border-radius: 12px !important; box-shadow: none !important; padding: 0 0 6px !important; }
#composer .conn-input { order: 1; flex: 1 1 100% !important; min-height: 54px !important; padding: 10px 12px 6px !important; font-size: 13px !important; }
section#agent :has(> #composer):has([data-chat-column] > h1) .conn-input { min-height: 104px !important; }
#composer .conn-input[data-placeholder^="Plan, build"]:is(:empty, [data-empty])::before { content: "Plan, build, / for skills, @ for context"; }
#composer div:has(> button[title^="Attach a file"]) { order: 2; height: 28px; margin-left: auto; padding: 0 4px 0 0; }
#composer .conn-composer [data-slot=input-group] > :has(.conn-send) { order: 3; flex: none !important; height: 28px; padding: 0 8px 0 0; gap: 4px; }
#composer .conn-send { width: 26px !important; height: 26px !important; }
#composer > div:last-child:not(.relative) { position: absolute; left: 20px; right: 88px; bottom: 19px; height: 28px; margin: 0; padding: 0; }
#composer:has(.conn-send .lucide-square) > div:last-child:not(.relative) { right: 122px; }
/* The branch is in the status bar, skills come with a /, and how full the chat is belongs to the agent window. */
#composer > div:last-child:not(.relative) > div:not(:last-child),
#composer > div:last-child:not(.relative) > div:last-child > span,
#composer [data-fold="1"] { display: none !important; }
#composer > div:last-child:not(.relative) button { height: 22px !important; padding: 0 8px !important; border: 0; border-radius: 11px; box-shadow: none; font-size: 12px !important; }
#composer > div:last-child:not(.relative) button[aria-label*=" mode"] { gap: 5px; background-color: color-mix(in srgb, currentColor 11%, transparent); }
#composer button.conn-chip { background: none !important; }
#composer button.conn-chip:hover { background: color-mix(in srgb, currentColor 9%, transparent) !important; }
#composer button.conn-chip > .lucide-chevron-down { display: none; }
#composer button[aria-label*=" mode"]::after, #composer button[title^="Attach a file"]::before { content: ""; flex: none; background: currentColor; mask: var(--shape) center / contain no-repeat; }
#composer button[aria-label*=" mode"]::after { width: 12px; height: 12px; opacity: .7; --shape: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E"); }
#composer button[title^="Attach a file"] > svg { display: none; }
#composer button[title^="Attach a file"]::before { width: 15px; height: 15px; --shape: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48'/%3E%3C/svg%3E"); }
/* Over a new chat's box there is no room for the list a / or an @ brings up. */
section#agent :has(> #composer):has([data-chat-column] > h1) #composer .bottom-full { top: 100%; bottom: auto; margin: 6px 0 0; }
[data-place=yes], .tok-code { cursor: pointer; }
[data-place=yes]:hover, .tok-code:hover { text-decoration: underline; }
`;

// There is no room for Conn's side panel here, so what would open there goes to the editor: files, changes, links and
// commands. Conn's preload has one function that takes a link, and ConnAgentView answers these before Conn would.
export const PANEL_SCRIPT = String.raw`(() => {
	const PLACE = /^((?:[\w@.+~-]*\/)*[\w@.+-]*\.\w{1,8})(?::(\d+))?(?::\d+)?$/;
	const tell = (what, args = {}) => window.conn.links.openExternal('${CONN_LINK}//' + what + '?' + new URLSearchParams(args));
	const file = async (what, path, line) => tell(what, { dir: (await window.conn.project.info()).focused || '', path, line: line || '' });
	const panel = () => document.querySelector('#sheet')?.dataset.right ? document.querySelector('#right [role=tab][data-state=active]')?.id || 'open' : '';

	// Which chats there are, and the one on screen. Conn tells its own list, which is not shown here: the editor has them in tabs.
	let active, told;
	const rail = window.connRail;
	const sync = rail.sync;
	const follow = (state) => {
		const chats = new Map(state.chats?.map((chat) => [chat.key, chat]));
		active = chats.get(state.active) || { key: state.active };
		const open = state.open.map((key) => {
			const { session, title, waiting, activity } = chats.get(key) || {};
			return { key, session: session || undefined, title: title || '', state: waiting ? 'waiting' : ['working', 'finished'].includes(activity?.state) ? activity.state : undefined };
		});
		const list = JSON.stringify({ chats: open, active: state.active, page: performance.timeOrigin });
		if (list !== told) {
			tell('chats', { list });
			told = list;
		}
	};
	rail.sync = (state) => { sync(state); follow(state); };
	if (rail.last) {
		follow(rail.last);
	}
	window.connIde = {
		chat: () => active && JSON.parse(JSON.stringify(active)),
		settings: (section) => tell('settings', { section: typeof section === 'string' ? section : '' })
	};
	window.pickElement = () => tell('pick');

	let opened = 0;
	const files = window.connFiles;
	const show = files.open;
	files.open = (path, line) => {
		show(path, line);
		opened = Date.now();
		file('open', path, line);
	};

	document.addEventListener('mouseover', async (event) => {
		const code = event.target instanceof Element && event.target.closest('[data-streamdown=inline-code]');
		const place = code && !code.dataset.place && PLACE.exec(code.textContent.trim());
		if (place) {
			code.dataset.place = (await file('has', place[1])).ok ? 'yes' : 'no';
		}
	});

	document.addEventListener('click', (event) => {
		if (event.button || !(event.target instanceof Element)) {
			return;
		}
		const on = (selector) => event.target.closest(selector);
		const instead = (does) => { event.preventDefault(); event.stopImmediatePropagation(); does(); };
		const turnFile = on('[data-turn-file]');
		if (turnFile) {
			return instead(() => file('open', turnFile.dataset.turnFile));
		}
		if (on('[data-turn-edits] button[title="Open the Changes tab"], [data-work-view-changes]')) {
			return instead(() => tell('review'));
		}
		// Lines that were picked in the editor say where they are from.
		const picked = /^\[attached code\].* (\d+)(?:-\d+)?\n {2}path: (.+)/.exec(on('.tok-code')?.title);
		if (picked) {
			return instead(() => file('open', picked[2], picked[1]));
		}
		const run = on('[data-slot=shell-block] button[aria-label="Run in terminal"]');
		if (run) {
			return instead(() => tell('run', { command: run.closest('[data-slot=shell-block]').querySelector('pre').textContent }));
		}
		const link = on('a[href^="http"]');
		if (link && !event.ctrlKey && !event.metaKey) {
			return instead(() => tell('browse', { url: link.href }));
		}
		const code = on('[data-streamdown=inline-code]');
		const place = code && PLACE.exec(code.textContent.trim());
		if (place) {
			file('open', place[1], place[2]);
			return;
		}
		const before = panel();
		setTimeout(() => {
			if (Date.now() - opened > 500 && panel() && panel() !== before) {
				tell('move');
			}
		}, 250);
	}, true);
})()`;

//#endregion

//#region Conn's settings, in a tab of the editor's

export const SETTINGS_STYLE = `
#boot { display: none !important; }
#shell, #shell * { -webkit-app-region: no-drag !important; }
#sheet { margin: 0 !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; }
`;

/** What Conn's settings leave to the editor: its terminal, its theme, and the setup, which is the agent window's. */
export const SETTINGS_SCRIPT = String.raw`(() => {
	const tell = (what, args = {}) => window.conn.links.openExternal('${CONN_LINK}//' + what + '?' + new URLSearchParams(args));
	const does = { runInTerminal: (command) => tell('run', { command }), editorTheme: () => tell('theme'), setup: () => tell('setup') };
	window.connIde = { command: (name, arg) => !!does[name] && (does[name](arg), true) };
})()`;

//#endregion
