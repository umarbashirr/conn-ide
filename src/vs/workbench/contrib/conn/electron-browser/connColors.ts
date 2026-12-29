/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Color } from '../../../../base/common/color.js';
import { IConnColors } from '../../../../platform/conn/common/conn.js';
import { buttonBackground, buttonForeground, contrastBorder, editorBackground, editorForeground, editorWarningForeground, editorWidgetBackground, errorForeground, focusBorder, foreground, menuBackground, menuForeground, scrollbarSliderBackground, textLinkForeground } from '../../../../platform/theme/common/colorRegistry.js';
import { chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsYellow } from '../../../../platform/theme/common/colors/chartsColors.js';
import { isDark } from '../../../../platform/theme/common/theme.js';
import { IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { getModernSideBarBackground, MODERN_SIDE_BAR_FOREGROUND, SIDE_BAR_BACKGROUND, SIDE_BAR_FOREGROUND, TITLE_BAR_ACTIVE_BACKGROUND } from '../../../common/theme.js';
import { TERMINAL_BACKGROUND_COLOR, TERMINAL_CURSOR_FOREGROUND_COLOR, TERMINAL_FOREGROUND_COLOR, TERMINAL_SELECTION_BACKGROUND_COLOR } from '../../terminal/common/terminalColorRegistry.js';

/** Conn colors code with GitHub's two themes. These are their colors, and what they are for. */
const CODE: [hexes: string[], token: string][] = [
	[['#F97583', '#D73A49'], 'keyword'],
	[['#79B8FF', '#005CC5'], 'number'],
	[['#9ECBFF', '#032F62'], 'string'],
	[['#DBEDFF'], 'regexp'],
	[['#B392F0', '#6F42C1'], 'function'],
	[['#FFAB70', '#E36209'], 'parameter'],
	[['#85E89D', '#22863A'], 'type'],
	[['#6A737D'], 'comment'],
	[['#E1E4E8', '#24292E'], '']
];

/** The colors Conn has for what a command prints, after Tailwind's names for them. */
const PRINTED: [hue: string, ansi: string][] = [['red', 'Red'], ['emerald', 'Green'], ['amber', 'Yellow'], ['blue', 'Blue'], ['fuchsia', 'Magenta'], ['cyan', 'Cyan']];
const ANSI = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'];

/** Conn writes links in the color of its buttons, which in many themes is one to write on and not with. */
const LINKS = '.text-primary { color: hsl(var(--info)) !important; }';

/**
 * An editor's theme for Conn's pages, as the custom properties those are drawn with (Conn's `styles.css`). `own` is one
 * of Conn's two themes as it came: the pages have its colors already, and the accent chosen in Conn's settings.
 */
export function connColors(theme: IColorTheme, own: boolean): IConnColors {
	const dark = isDark(theme.type);
	const black = dark ? Color.white : Color.black;
	const get = (id: string) => theme.getColor(id);
	const editor = get(editorBackground) ?? black.opposite();
	const side = (getModernSideBarBackground(theme) ?? get(SIDE_BAR_BACKGROUND) ?? editor).makeOpaque(editor);
	const frame = (get(TITLE_BAR_ACTIVE_BACKGROUND) ?? side).makeOpaque(editor);
	const accent = get(buttonBackground)?.makeOpaque(side);

	/** The first that can be read on this. Some themes have a color for a few places only, and none for others. */
	const readable = (on: Color, least: number, ...ids: string[]): Color | undefined =>
		ids.map(id => get(id)?.makeOpaque(on)).find(color => color && color.getContrastRatio(on) >= least);
	const hsl = (color: Color | undefined) => {
		if (!color) {
			return undefined;
		}
		const { h, s, l, a } = color.hsla;
		const round = (n: number) => Math.round(n * 1000) / 10;
		return `${h} ${round(s)}% ${round(l)}%${a < 1 ? ` / ${a}` : ''}`;
	};
	const rule = (selector: string, properties: Record<string, string | undefined>) =>
		`${selector} { ${Object.entries(properties).filter(([, value]) => value).map(([name, value]) => `${name}: ${value} !important;`).join(' ')} }`;

	const look = (sheet: Color, list: Color, ground: Color, text: string[]) => {
		const fg = readable(sheet, 4.5, ...text) ?? black;
		// Conn's quieter text is the text at an alpha, which is too little of a color that is soft already.
		const softer = (share: number, least: number) => {
			let color = sheet.mix(fg, share);
			for (; share < 1 && color.getContrastRatio(sheet) < least; share += 0.05) {
				color = sheet.mix(fg, share);
			}
			return color;
		};
		const raised = sheet.mix(fg, 0.07);
		const over = (get(menuBackground) ?? get(editorWidgetBackground) ?? raised).makeOpaque(sheet);
		const edge = get(contrastBorder);
		const warm = readable(sheet, 3, editorWarningForeground, chartsYellow);
		// A high contrast theme has buttons with an edge and no color, and Conn has only a color for them.
		const flat = !accent || accent.getContrastRatio(sheet) < 1.2;
		const link = readable(sheet, 3, textLinkForeground, chartsBlue);
		const good = readable(sheet, 3, chartsGreen);
		const purple = readable(sheet, 3, chartsPurple);
		const orange = readable(sheet, 3, chartsOrange);
		return {
			'--ground': hsl(ground), '--sheet': hsl(sheet), '--list': hsl(list), '--raised': hsl(raised),
			'--popover': hsl(over.getContrastRatio(fg) >= 4.5 ? over : raised),
			'--fg': hsl(fg), '--fg-2': hsl(softer(0.65, 4.5)), '--fg-3': hsl(softer(0.48, 3)), '--line': hsl(edge), '--line-2': hsl(edge),
			'--brand': hsl(flat ? link ?? fg : accent), '--on-brand': hsl(flat ? sheet : get(buttonForeground)), '--ring': hsl(get(focusBorder)?.makeOpaque(sheet)),
			'--info': hsl(link), '--working': hsl(good), '--needs': hsl(warm), '--failed': hsl(readable(sheet, 3, errorForeground)),
			'--token-skill': hsl(purple), '--token-skill-fg': hsl(purple), '--token-path': hsl(link), '--token-path-fg': hsl(link),
			'--token-element': hsl(orange), '--token-element-fg': hsl(orange), '--token-conn': hsl(good), '--token-conn-fg': hsl(good),
			'--scroll': get(scrollbarSliderBackground)?.toString()
		};
	};

	const printed: Record<string, string | undefined> = {
		'--term-bg': (get(TERMINAL_BACKGROUND_COLOR) ?? editor).toString(), '--term-fg': get(TERMINAL_FOREGROUND_COLOR)?.toString(),
		'--term-cursor': (get(TERMINAL_CURSOR_FOREGROUND_COLOR) ?? get(TERMINAL_FOREGROUND_COLOR))?.toString(), '--term-selection': get(TERMINAL_SELECTION_BACKGROUND_COLOR)?.toString()
	};
	const ansi = (name: string) => get(`terminal.ansi${name}`)?.toString();
	for (const name of ANSI) {
		printed[`--term-${name.toLowerCase()}`] = ansi(name);
		printed[`--term-bright-${name.toLowerCase()}`] = ansi(`Bright${name}`);
	}
	for (const [hue, name] of PRINTED) {
		printed[`--color-${hue}-400`] = printed[`--color-${hue}-600`] = ansi(name);
		printed[`--color-${hue}-300`] = printed[`--color-${hue}-500`] = ansi(`Bright${name}`);
	}

	const code = CODE.map(([hexes, token]) => {
		const style = token ? theme.getTokenStyleMetadata(token, [], 'typescript') : undefined;
		const color = (style?.foreground !== undefined ? theme.tokenColorMap[style.foreground] : undefined) ?? get(editorForeground)?.toString();
		return `${hexes.map(hex => `[data-streamdown] [style*="${hex}" i], .shiki [style*="${hex}" i]`).join(', ')} { color: ${color} !important; }`;
	});

	const kind = `html[data-theme=${dark ? 'dark' : 'light'}]`;
	const panel = own ? { '--ground': hsl(side), '--sheet': hsl(side), '--list': hsl(side) } : look(side, side, side, [MODERN_SIDE_BAR_FOREGROUND, SIDE_BAR_FOREGROUND, foreground, editorForeground]);
	// On a page of the browser, which can have any color: a small box of the editor's own over it.
	const box = (get(menuBackground) ?? get(editorWidgetBackground) ?? editor).makeOpaque(editor);
	const text = readable(box, 4.5, menuForeground, foreground, editorForeground) ?? black;
	const filled = accent && accent.getContrastRatio(box) >= 1.2 ? accent : undefined;
	const overlay = {
		'--surface': box, '--edge': (get(contrastBorder) ?? box.mix(text, 0.18)).makeOpaque(box), '--strong': text, '--on-strong': box, '--text': box.mix(text, 0.75),
		'--brand': filled ?? readable(box, 3, textLinkForeground, focusBorder) ?? text, '--on-brand': filled && get(buttonForeground)?.makeOpaque(filled) || box
	};
	return {
		dark,
		background: side.toString(),
		overlay: own ? undefined : Object.fromEntries(Object.entries(overlay).map(([name, color]) => [name, color.toString()])),
		panel: [
			rule('html:root', { ...panel, ...printed }),
			own ? '' : LINKS,
			...code
		].join('\n'),
		agent: own ? undefined : [
			`${kind} { ${LINKS} }`,
			rule(`${kind}:root`, { ...look(editor, side, frame, [foreground, editorForeground]), ...printed }),
			...code.map(line => line.replaceAll('[data-streamdown]', `${kind} [data-streamdown]`).replaceAll('.shiki', `${kind} .shiki`))
		].join('\n'),
		ground: own ? undefined : frame.toString()
	};
}
