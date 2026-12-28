// Draws extensions/theme-conn from VS Code's own 2026 themes: same syntax
// colours, with the surfaces and the accent swapped for Conn's palette
// (src/renderer/styles.css in the Conn repo). Run again after an upstream merge:
//   node conn/theme.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const stock = path.join(root, 'extensions/theme-defaults/themes');
const out = path.join(root, 'extensions/theme-conn/themes');

const hsl = (h, s, l) => {
	const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
	const f = (n) => {
		const k = (n + h / 30) % 12;
		return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
	};
	return `#${f(0)}${f(8)}${f(4)}`;
};
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (over, under, a) => `#${rgb(over).map((v, i) => Math.round(v * a + rgb(under)[i] * (1 - a)).toString(16).padStart(2, '0')).join('')}`;

const PALETTES = {
	dark: { ground: hsl(30, 7, 8.5), sheet: hsl(32, 7, 13), list: hsl(32, 7, 11.5), raised: hsl(32, 7, 17), fg: hsl(38, 20, 87), brand: hsl(16, 100, 56.1), button: hsl(16, 85, 46), line: .08, line2: .14, fg2: .66, fg3: .46 },
	light: { ground: hsl(36, 16, 89), sheet: hsl(40, 30, 97.5), list: hsl(38, 22, 94.5), raised: hsl(38, 18, 93), fg: hsl(30, 12, 17), brand: hsl(16, 88.1, 46), button: hsl(16, 85, 45), line: .11, line2: .2, fg2: .7, fg3: .56 },
};

// By what a colour is for. The first pattern that matches a key wins.
const rules = (p) => {
	const line = mix(p.fg, p.sheet, p.line);
	const line2 = mix(p.fg, p.sheet, p.line2);
	const fg2 = mix(p.fg, p.sheet, p.fg2);
	const fg3 = mix(p.fg, p.sheet, p.fg3);
	return [
		[/^(charts|confetti|gitDecoration|diffEditor|inputValidation|editorOverviewRuler|activityWarningBadge|activityErrorBadge|editorGutter\.(added|deleted))|^notifications(Info|Warning|Error)Icon|(error|warning)Foreground$/i, null],
		[/^(titleBar\.(in)?activeBackground|activityBar\.background|statusBar\.(background|inactiveBackground|noFolderBackground))$/, p.ground],
		[/^(sideBar|sideBarSectionHeader|panel|terminal|terminalCursor|agentsPanel|surface)\.background$/, p.list],
		[/^(editorGroupHeader\.(tabs|connectedTabs)Background|tab\.(inactive|unfocusedInactive)Background)$/, p.list],
		[/^(editor|editorGutter|editorStickyScroll|breadcrumb|agents|peekViewEditor|peekViewResult)\.background$|^tab\.(active|hover|unfocusedActive)Background$|^tab\.activeBorder$/, p.sheet],
		[/^(input|dropdown|checkbox|agentsChatInput)\.background$|^dropdown\.listBackground$/, p.raised],
		[/^(menu|quickInput|quickInputTitle|editorWidget|editorSuggestWidget|editorHoverWidget|notifications|notificationCenterHeader|breadcrumbPicker|peekViewTitle|editorStickyScrollHover|menubar\.selectionBackground|text(BlockQuote|CodeBlock|Preformat))(\.background)?$/, p.raised],
		[/^commandCenter\.background$/, p.raised],
		[/^(activityBar\.activeBackground|inputOption\.activeBackground|toolbar\.activeBackground|statusBarItem\.(hover|active)Background)$/, `${p.fg}1c`],
		[/^editor\.lineHighlightBackground$/, `${p.fg}0a`],
		[/^editor\.selectionBackground$/, `${p.brand}47`],
		[/^editor\.(inactiveSelection|selectionHighlight|wordHighlight|wordHighlightStrong|findMatch|findMatchHighlight)Background$/, `${p.brand}2e`],
		[/^(button|extensionButton)\.(background|prominentBackground|border)$|^(statusBarItem\.(remote|prominent)|badge\.|activityBarBadge\.|agentsBadge\.|agentsUnreadBadge\.|statusBar\.debugging)background$/i, p.button],
		[/^(button|extensionButton)\.(hoverBackground|prominentHoverBackground)$|^statusBarItem\.(remote|prominent)HoverBackground$/, mix('#000000', p.button, .1)],
		[/^quickInputList\.focusBackground$/, `${p.brand}38`],
		[/^quickInputList\.focus(Icon|Highlight)?Foreground$/, p.fg],
		[/^list\.(active|inactive)Selection(Background)$|^list\.(focus|hover)Background$|^editorSuggestWidget\.selectedBackground$|^menu\.selectionBackground$/, `${p.fg}17`],
		[/^menu\.selectionBorder$/, '#00000000'],
		[/(focusBorder|activeBorderTop|activeFocusBorder|focusOutline|panelTitle\.activeBorder|textLink\.|[lL]ink\.(active)?[fF]oreground|highlightForeground|findMatchBorder|inputWorkingBorderColor1|agentsGradient\.tintColor|editorCursor\.foreground)/, p.brand],
		[/^terminal\.selectionBackground$|^list\.dropBackground$|matchHighlightBackground$|^editorCommentsWidget|^editorBracketMatch\.background$|^peekViewResult\.selectionBackground$/, `${p.brand}33`],
		[/^(input|dropdown|checkbox|button\.secondary|commandCenter|agentsChatInput|agentsNewSessionButton)\.?.*border$/i, line2],
		[/border$|separatorBackground$|textSeparator|lastPinnedBorder$|\.activeBorder$/i, line],
		[/placeholder|disabledForeground|unfocusedInactiveForeground|ignoredResource|LineNumber\.foreground/i, fg3],
		[/^(badge|button|activityBarBadge|agentsBadge|agentsUnreadBadge|extensionButton)\..*foreground$|^statusBar\.debuggingForeground$|^statusBarItem\.prominentForeground$/i, null],
		[/inactiveForeground|descriptionForeground|^icon\.|unfocusedActiveForeground|statusBar\.(noFolder)?foreground|breadcrumb\.foreground|titleBar\.|CodeLens|lineForeground|DescriptionForeground|Preformat\.foreground|checkbox\.foreground/i, fg2],
		[/foreground$/i, p.fg],
	];
};

const load = (file) => Function(`return (${fs.readFileSync(path.join(stock, file), 'utf8')})`)();

fs.mkdirSync(out, { recursive: true });
for (const [kind, p] of Object.entries(PALETTES)) {
	const theme = load(`2026-${kind}.json`);
	const table = rules(p);
	const colors = {};
	for (const [key] of Object.entries(theme.colors)) {
		const value = table.find(([re]) => re.test(key))?.[1];
		if (value) { colors[key] = value; }
	}
	// Not named by the stock theme, and blue by default.
	Object.assign(colors, { 'sash.hoverBorder': p.brand, 'statusBarItem.remoteForeground': '#ffffff', 'activityBarTop.background': p.list, 'activityBarTop.activeBorder': p.brand, 'activityBar.activeBorder': p.brand, 'progressBar.background': p.brand });
	const file = path.join(out, `conn-${kind}.json`);
	fs.writeFileSync(file, JSON.stringify({ $schema: 'vscode://schemas/color-theme', name: `Conn ${kind === 'dark' ? 'Dark' : 'Light'}`, type: kind, include: `../../theme-defaults/themes/2026-${kind}.json`, colors, tokenColors: [] }, null, '\t') + '\n');
	console.log(path.relative(root, file), Object.keys(colors).length, 'colours');
}
