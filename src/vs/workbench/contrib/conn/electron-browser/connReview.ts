/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { autorun, constObservable, IObservable, IReader, observableValue, ValueWithChangeEventFromObservable } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IRange } from '../../../../editor/common/core/range.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { ConnEvent, IConnEdited } from '../../../../platform/conn/common/conn.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { IMultiDiffSourceResolverService, MultiDiffEditorItem } from '../../multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { ChatEditingModifiedDocumentEntry } from '../../chat/browser/chatEditing/chatEditingModifiedDocumentEntry.js';
import { ChatUserAction } from '../../chat/common/chatService/chatService.js';
import { ChatEditKind, IChatEditingService, IChatEditReviewSession, ModifiedFileEntryState } from '../../chat/common/editing/chatEditingService.js';

/** All of it in one editor. */
export const CONN_REVIEW = URI.from({ scheme: 'conn-review', path: '/' });

export const IConnReviewService = createDecorator<IConnReviewService>('connReviewService');

/** What agents changed in this window's files and the person has not yet kept or undone. */
export interface IConnReviewService {
	readonly _serviceBrand: undefined;

	readonly entries: IObservable<readonly ConnReviewEntry[]>;

	accept(...uris: URI[]): Promise<void>;
	reject(...uris: URI[]): Promise<void>;
	/** Makes an edit an agent wrote, for review. */
	edit(model: ITextModel, range: IRange, text: string): Promise<void>;
}

/** A file under review, in the editor's own review of changes. */
export class ConnReviewEntry extends ChatEditingModifiedDocumentEntry {

	protected override _notifyAction(action: ChatUserAction): void {
		super._notifyAction(action);
		// The agent wrote to the disk, so an undo that stays in the editor would be news to it.
		if (action.kind === 'chatEditingHunkAction' && action.outcome === 'rejected') {
			this.save();
		}
	}

	/** Leaves the review when nothing is left to decide. */
	async settle(): Promise<void> {
		await this.getDiffInfo();
		if (await this._areOriginalAndModifiedIdentical()) {
			this._stateObs.set(ModifiedFileEntryState.Accepted, undefined);
		}
	}
}

class ConnReviewService extends Disposable implements IConnReviewService, IChatEditReviewSession {

	declare readonly _serviceBrand: undefined;

	// What the editor's review asks of the chat that made the changes. This one is all of Conn's.
	readonly chatSessionResource = URI.from({ scheme: 'conn', path: '/review' });
	readonly isGlobalEditingSession = constObservable(true);
	private readonly _onDidDispose = this._register(new Emitter<void>());
	readonly onDidDispose = this._onDidDispose.event;

	private readonly _entries = observableValue<readonly ConnReviewEntry[]>(this, []);
	readonly entries: IObservable<readonly ConnReviewEntry[]> = this._entries;

	private readonly stores = this._register(new DisposableMap<ConnReviewEntry, DisposableStore>());
	/** How many calls are writing a file. */
	private readonly writing = new ResourceMap<number>();
	private readonly sequencer = new Sequencer();

	constructor(
		@IChatEditingService chatEditingService: IChatEditingService,
		@IMultiDiffSourceResolverService multiDiffSourceResolverService: IMultiDiffSourceResolverService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ITextModelService private readonly textModelService: ITextModelService,
		@ITextFileService private readonly textFileService: ITextFileService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@ILogService private readonly logService: ILogService
	) {
		super();
		this._register(chatEditingService.registerEditReviewSession(this));
		const resources = this._entries.map(entries => entries.map(entry => new MultiDiffEditorItem(entry.originalURI, entry.modifiedURI, entry.modifiedURI)));
		this._register(multiDiffSourceResolverService.registerResolver({
			canHandleUri: uri => uri.scheme === CONN_REVIEW.scheme,
			resolveDiffSource: async () => ({ resources: new ValueWithChangeEventFromObservable(resources) })
		}));

		this.listen(ConnEvent.Editing, (path: string) => {
			const uri = URI.file(path);
			if (this.contextService.isInsideWorkspace(uri)) {
				this.writing.set(uri, (this.writing.get(uri) ?? 0) + 1);
				this.getEntry(uri)?.startExternalEdit();
			}
		});
		this.listen(ConnEvent.Edited, (edited: IConnEdited) => {
			const uri = URI.file(edited.path);
			const left = (this.writing.get(uri) ?? 0) - 1;
			if (left > 0) {
				this.writing.set(uri, left);
			} else {
				this.writing.delete(uri);
			}
			if (this.contextService.isInsideWorkspace(uri)) {
				this.sequencer.queue(() => this.edited(uri, edited)).catch(error => this.logService.error(`[conn] no review of ${uri}`, error));
			}
		});
	}

	private listen<T>(event: ConnEvent, handler: (arg: T) => void): void {
		const listener = (_event: unknown, arg: unknown) => handler(arg as T);
		ipcRenderer.on(event, listener);
		this._register(toDisposable(() => ipcRenderer.removeListener(event, listener)));
	}

	getEntry(uri: URI): ConnReviewEntry | undefined {
		return this._entries.get().find(entry => isEqual(entry.modifiedURI, uri));
	}

	readEntry(uri: URI, reader: IReader): ConnReviewEntry | undefined {
		return this._entries.read(reader).find(entry => isEqual(entry.modifiedURI, uri));
	}

	async accept(...uris: URI[]): Promise<void> {
		await Promise.all(this.pick(uris).map(entry => entry.accept()));
	}

	async reject(...uris: URI[]): Promise<void> {
		await Promise.all(this.pick(uris).map(entry => entry.reject()));
	}

	private pick(uris: readonly URI[]): readonly ConnReviewEntry[] {
		return uris.length ? this._entries.get().filter(entry => uris.some(uri => isEqual(entry.modifiedURI, uri))) : this._entries.get();
	}

	/** The agent is done with a file on the disk. */
	private async edited(uri: URI, { before, created }: IConnEdited): Promise<void> {
		let entry = this.getEntry(uri);
		// With unsaved work in it the editor keeps that, and asks on saving, as for any change from outside.
		if (!this.textFileService.isDirty(uri)) {
			if (!entry && before !== undefined) {
				entry = await this.add(uri, before.replace(/^\uFEFF/, ''), created ? ChatEditKind.Created : ChatEditKind.Modified);
			}
			if (entry) {
				entry.startExternalEdit();
				await entry.revertToDisk();
				await entry.settle();
			}
		}
		if (!this.writing.has(uri)) {
			entry?.stopExternalEdit();
		}
	}

	async edit(model: ITextModel, range: IRange, text: string): Promise<void> {
		await this.sequencer.queue(async () => {
			const entry = this.getEntry(model.uri) ?? await this.add(model.uri, model.getValue(), ChatEditKind.Modified);
			entry.startExternalEdit();
			model.pushStackElement();
			model.pushEditOperations(null, [{ range, text }], () => null);
			model.pushStackElement();
			entry.stopExternalEdit();
			await entry.settle();
		});
	}

	private async add(uri: URI, before: string, kind: ChatEditKind): Promise<ConnReviewEntry> {
		const reference = await this.textModelService.createModelReference(uri);
		const entry = this.instantiationService.createInstance(ConnReviewEntry, reference, { collapse: () => { } }, {
			agentId: undefined,
			command: undefined,
			sessionResource: this.chatSessionResource,
			requestId: generateUuid(),
			result: undefined,
			modelId: undefined,
			modeId: undefined,
			applyCodeBlockSuggestionId: undefined,
			feature: undefined
		}, kind, before);

		const store = new DisposableStore();
		store.add(entry);
		store.add(this.fileService.onDidFilesChange(async event => {
			// It is looked for, because many tools write a file by putting another in its place.
			if (event.contains(uri) && !this.writing.has(uri) && !await this.fileService.exists(uri)) {
				this.remove(entry);
			}
		}));
		this.stores.set(entry, store);
		this._entries.set([...this._entries.get(), entry], undefined);
		store.add(autorun(reader => {
			if (entry.state.read(reader) !== ModifiedFileEntryState.Modified) {
				this.remove(entry);
			}
		}));
		return entry;
	}

	private remove(entry: ConnReviewEntry): void {
		if (this._entries.get().includes(entry)) {
			this._entries.set(this._entries.get().filter(other => other !== entry), undefined);
			// Not under the feet of the command that decided it.
			setTimeout(() => this.stores.deleteAndDispose(entry), 1000);
		}
	}
}

registerSingleton(IConnReviewService, ConnReviewService, InstantiationType.Delayed);
