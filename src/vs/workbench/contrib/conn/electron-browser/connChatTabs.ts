/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType, getWindow } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IConnOpenChat } from '../../../../platform/conn/common/conn.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IConnService, NEW_CHAT } from './connService.js';

const STATES = {
	working: { icon: ThemeIcon.modify(Codicon.loading, 'spin'), label: localize('conn.tab.working', "Working") },
	waiting: { icon: Codicon.circleFilled, label: localize('conn.tab.waiting', "Needs you") },
	finished: { icon: Codicon.circleFilled, label: localize('conn.tab.finished', "Finished") }
};

/** The tabs of the chats a window has open, in the title over them. */
export class ConnChatTabs extends Disposable {

	private readonly element = $('.conn-tabs', { role: 'tablist', 'aria-label': localize('conn.tabs', "Chats") });
	private readonly drawn = this._register(new DisposableStore());
	private shown: string | undefined;

	constructor(
		readonly title: HTMLElement,
		@IConnService private readonly service: IConnService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IHoverService private readonly hoverService: IHoverService
	) {
		super();
		title.prepend(this.element);
		title.classList.add('has-conn-tabs');
		this._register(toDisposable(() => { this.element.remove(); title.classList.remove('has-conn-tabs', 'conn-on-show'); }));
		this._register(addDisposableListener(this.element, EventType.WHEEL, event => {
			if (!event.shiftKey && event.deltaY) {
				this.element.scrollLeft += event.deltaY;
			}
		}, { passive: true }));
		this._register(service.open.onDidChange(() => this.draw()));
		this.draw();
	}

	/** Whether the chat is what the part shows. */
	setShown(shown: boolean): void {
		this.title.classList.toggle('conn-on-show', shown);
	}

	private draw(): void {
		const focused = this.element.contains(getWindow(this.element).document.activeElement);
		const { chats, active } = this.service.open;
		this.drawn.clear();
		this.element.replaceChildren(...(chats.length ? chats : [{ title: '' }]).map(chat => this.tab(chat, chat === active || !chats.length)));
		const current = this.element.querySelector<HTMLElement>('.checked');
		const shown = `${active?.key} of ${chats.length}`;
		if (this.shown !== shown) {
			this.shown = shown;
			current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
		if (focused) {
			current?.focus();
		}
	}

	private tab(chat: IConnOpenChat, checked: boolean): HTMLElement {
		const { open } = this.service;
		const title = chat.title || NEW_CHAT;
		const state = chat.state && STATES[chat.state];
		const label = state ? localize('conn.tab', "{0}, {1}", title, state.label) : title;
		const tab = $('.conn-tab', { role: 'tab', tabindex: checked ? 0 : -1, 'aria-selected': String(checked), 'aria-label': label });
		tab.classList.toggle('checked', checked);
		if (state) {
			append(tab, $(`span.conn-tab-state.${chat.state}${ThemeIcon.asCSSSelector(state.icon)}`));
		}
		append(tab, $('span.conn-tab-title', undefined, title));
		const closeButton = append(tab, $(`button.conn-tab-close${ThemeIcon.asCSSSelector(Codicon.close)}`, { tabindex: -1, 'aria-label': localize('conn.tab.close', "Close {0}", title) }));

		const show = async () => { await open.show(chat); await this.service.focusChat(); };
		this.drawn.add(this.hoverService.setupDelayedHover(tab, { content: label }));
		this.drawn.add(addDisposableListener(tab, EventType.MOUSE_DOWN, event => event.button === 1 && event.preventDefault())); // it would scroll
		this.drawn.add(addDisposableListener(tab, EventType.CLICK, show));
		this.drawn.add(addDisposableListener(tab, EventType.AUXCLICK, event => event.button === 1 && open.close(chat)));
		this.drawn.add(addDisposableListener(closeButton, EventType.CLICK, event => { event.stopPropagation(); open.close(chat); }));
		this.drawn.add(addDisposableListener(tab, EventType.KEY_DOWN, event => {
			const key = new StandardKeyboardEvent(event);
			const does = key.equals(KeyCode.Enter) || key.equals(KeyCode.Space) ? show
				: key.equals(KeyCode.LeftArrow) ? () => open.showNext(-1)
					: key.equals(KeyCode.RightArrow) ? () => open.showNext(1)
						: key.equals(KeyCode.Delete) ? () => open.close(chat) : undefined;
			if (does) {
				key.preventDefault();
				key.stopPropagation();
				does();
			}
		}));
		this.drawn.add(addDisposableListener(tab, EventType.CONTEXT_MENU, event => {
			event.preventDefault();
			event.stopPropagation(); // the part has a menu for its own title
			const others = open.chats.filter(other => other !== chat);
			this.contextMenuService.showContextMenu({
				getAnchor: () => new StandardMouseEvent(getWindow(tab), event),
				getActions: () => [
					toAction({ id: 'conn.tab.close', label: localize('conn.tab.menu.close', "Close"), run: () => open.close(chat) }),
					toAction({ id: 'conn.tab.closeOthers', label: localize('conn.tab.menu.closeOthers', "Close Others"), enabled: others.length > 0, run: () => open.close(...others) })
				]
			});
		}));
		return tab;
	}
}
