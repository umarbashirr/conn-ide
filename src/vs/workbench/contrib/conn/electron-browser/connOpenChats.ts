/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../../nls.js';
import { ConnEvent, ConnRequest, IConnOpenChat, IConnOpenChats } from '../../../../platform/conn/common/conn.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { onConnEvent } from './connEvents.js';

const STORAGE_KEY = 'conn.openChats';

/** What is kept for the next time the window opens. */
interface IKept { readonly chats: readonly { readonly session: string; readonly title: string }[]; readonly active?: string }

/**
 * The chats this window has open, in the order of their tabs. They run in the chat's page, each on its own. One from the
 * last time the window was open has only its tab, and no `key`, until somebody goes to it.
 */
export class ConnOpenChats extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _chats: readonly IConnOpenChat[] = [];
	get chats(): readonly IConnOpenChat[] { return this._chats; }

	private page: number | undefined;
	private key: string | undefined;
	get active(): IConnOpenChat | undefined { return this._chats.find(chat => chat.key && chat.key === this.key); }

	constructor(
		@IDialogService private readonly dialogService: IDialogService,
		@IStorageService private readonly storageService: IStorageService
	) {
		super();
		this._register(onConnEvent(ConnEvent.OpenChats, chats => this.follow(chats as IConnOpenChats)));
		ipcRenderer.invoke(ConnRequest.OpenChats).then(chats => {
			if (chats && !this.page) {
				this.follow(chats as IConnOpenChats);
			}
		});
	}

	private follow({ chats, active, page }: IConnOpenChats): void {
		let before = this._chats;
		let again: string | undefined;
		if (page !== this.page) {
			this.page = page;
			const kept = before.length ? this.kept() : this.storageService.getObject<IKept>(STORAGE_KEY, StorageScope.WORKSPACE);
			before = kept?.chats ?? [];
			again = chats.some(({ session }) => session === kept?.active) ? undefined : kept?.active;
		}
		const left = [...chats];
		const known = before.flatMap(chat => {
			const at = left.findIndex(({ key, session }) => chat.key ? key === chat.key : session === chat.session);
			return at >= 0 ? left.splice(at, 1) : chat.key ? [] : [chat];
		});
		this.set([...known, ...left], active);
		if (again) {
			this.open(again);
		}
	}

	private set(chats: readonly IConnOpenChat[], key = this.key): void {
		this._chats = chats;
		this.key = key;
		const kept = this.kept();
		if (kept.chats.length) {
			this.storageService.store(STORAGE_KEY, kept, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(STORAGE_KEY, StorageScope.WORKSPACE);
		}
		this._onDidChange.fire();
	}

	private kept(): IKept {
		return { chats: this._chats.flatMap(({ session, title }) => session ? [{ session, title }] : []), active: this.active?.session };
	}

	/** Opens a chat there was before, or goes to its tab. */
	async open(session: string): Promise<void> {
		if (!await ipcRenderer.invoke(ConnRequest.OpenChat, session)) {
			this.set(this._chats.filter(chat => chat.key || chat.session !== session)); // deleted meanwhile
		}
	}

	async show(chat: IConnOpenChat): Promise<void> {
		if (chat.key) {
			ipcRenderer.send(ConnRequest.ShowChat, chat.key);
		} else if (chat.session) {
			await this.open(chat.session);
		}
	}

	/** Goes to the tab this many after the one on show, around the end. */
	async showNext(by: 1 | -1): Promise<void> {
		const at = this._chats.findIndex(chat => chat === this.active);
		const next = this._chats[(at + by + this._chats.length) % this._chats.length];
		if (next && next !== this.active) {
			await this.show(next);
		}
	}

	/** Closes these tabs, once the person is sure if an agent is at work in one. The chats stay with the past ones. */
	async close(...chats: IConnOpenChat[]): Promise<void> {
		const busy = chats.filter(({ state }) => state === 'working' || state === 'waiting');
		if (busy.length) {
			const { confirmed } = await this.dialogService.confirm({
				message: busy.length === 1 ? localize('conn.close.one', "Stop the agent in \"{0}\"?", busy[0].title) : localize('conn.close.many', "Stop the agents in {0} chats?", busy.length),
				detail: localize('conn.close.detail', "It has not finished. The chat stays in the list of past chats."),
				primaryButton: localize('conn.close.button', "Stop and Close")
			});
			if (!confirmed) {
				return;
			}
		}
		// Who they are may have changed while the question was up: a chat gets its id with the first message.
		const closing = (chat: IConnOpenChat) => chats.some(({ key, session }) => key ? key === chat.key : session === chat.session);
		if (this.active && closing(this.active)) {
			const at = this._chats.indexOf(this.active);
			const next = this._chats.slice(at).find(chat => !closing(chat)) ?? this._chats.slice(0, at).findLast(chat => !closing(chat));
			if (next) {
				await this.show(next);
			}
		}
		const gone = this._chats.filter(closing);
		this.set(this._chats.filter(chat => chat.key || !closing(chat)));
		for (const { key } of gone) {
			if (key) {
				ipcRenderer.send(ConnRequest.CloseChat, key);
			}
		}
	}
}
