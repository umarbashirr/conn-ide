/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The scheme of what the page asks of the editor. */
export const CONN_LINK = 'conn-ide:';

// What Conn's page leaves out while it is part of an editor window: the window's own buttons and, docked beside
// the code, everything but the chat. Its chat list is not hidden here but put away, so its Sessions button floats it.
export const PAGE_STYLE = `
html[data-ide] #window-controls { display: none !important; }
html[data-ide] #sheet { --winctl: 6px !important; }
html[data-ide] #shell, html[data-ide] #shell * { -webkit-app-region: no-drag !important; }
html[data-ide=docked] [data-slot=spaces-rail], html[data-ide=docked] [data-panel]#rail, html[data-ide=docked] [data-panel]#right,
html[data-ide=docked] [data-separator] { display: none !important; }
html[data-ide=docked] [data-panel]#content, html[data-ide=docked] [data-panel]#agent { flex: 1 1 100% !important; }
html[data-ide=docked] [data-place=yes] { cursor: pointer; }
html[data-ide=docked] [data-place=yes]:hover { text-decoration: underline; }
html[data-ide=docked] #sheet { margin: 0 !important; border: 0 !important; border-radius: 0 !important; }
`;

// Beside the code there is no room for Conn's side panel, so what would open there goes to the editor: files and
// changes to be read there, and the rest, such as a page or a terminal, by giving Conn the window. Conn's preload has
// one function that takes a link, and ConnAgentView answers these before Conn would.
export const PAGE_SCRIPT = String.raw`(() => {
	const PLACE = /^((?:[\w@.+~-]*\/)*[\w@.+-]*\.\w{1,8})(?::(\d+))?(?::\d+)?$/;
	const docked = () => document.documentElement.dataset.ide === 'docked';
	const tell = (what, args = {}) => window.conn.links.openExternal('${CONN_LINK}//' + what + '?' + new URLSearchParams(args));
	const file = async (what, path, line) => tell(what, { dir: (await window.conn.project.info()).focused || '', path, line: line || '' });
	const panel = () => document.querySelector('#sheet')?.dataset.right ? document.querySelector('#right [role=tab][data-state=active]')?.id || 'open' : '';

	let opened = 0;
	const files = window.connFiles;
	const show = files.open;
	files.open = (path, line) => {
		show(path, line);
		if (docked()) {
			opened = Date.now();
			file('open', path, line);
		}
	};

	document.addEventListener('mouseover', async (event) => {
		const code = docked() && event.target instanceof Element && event.target.closest('[data-streamdown=inline-code]');
		const place = code && !code.dataset.place && PLACE.exec(code.textContent.trim());
		if (place) {
			code.dataset.place = (await file('has', place[1])).ok ? 'yes' : 'no';
		}
	});

	document.addEventListener('click', (event) => {
		if (!docked() || event.button || !(event.target instanceof Element)) {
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
		if (on('button[title="Hide the side panel"]')) {
			return instead(() => tell('widen'));
		}
		const code = on('[data-streamdown=inline-code]');
		const place = code && PLACE.exec(code.textContent.trim());
		if (place) {
			file('open', place[1], place[2]);
			return;
		}
		const link = on('a[href^="http"]');
		const before = panel();
		setTimeout(() => {
			if (docked() && Date.now() - opened > 500 && panel() && (link ? !event.ctrlKey && !event.metaKey : panel() !== before)) {
				tell('widen');
			}
		}, 250);
	}, true);
})()`;
