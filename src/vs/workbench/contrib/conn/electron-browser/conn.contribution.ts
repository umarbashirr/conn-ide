/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { BaseActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { fromNow } from '../../../../base/common/date.js';
import { Event } from '../../../../base/common/event.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { EditorAction2 } from '../../../../editor/browser/editorExtensions.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { Range } from '../../../../editor/common/core/range.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConnEvent, ConnPage, IConnOpen } from '../../../../platform/conn/common/conn.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { FocusedViewContext } from '../../../common/contextkeys.js';
import { Extensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { EditorsOrder } from '../../../common/editor.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IBrowserViewWorkbenchService } from '../../browserView/common/browserView.js';
import { BROWSER_EDITOR_ACTIVE, BrowserEditor, CONTEXT_BROWSER_HAS_ERROR, CONTEXT_BROWSER_HAS_URL } from '../../browserView/electron-browser/browserEditor.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { VIEWLET_ID as SCM_VIEW_ID } from '../../scm/common/scm.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { onConnEvent } from './connEvents.js';
import { CONN_REVIEW, IConnReviewService } from './connReview.js';
import { ConnRewriteController } from './connRewrite.js';
import { ConnChatTabs } from './connChatTabs.js';
import { CONN_CONTAINER_ID, CONN_VIEW_ID, IConnService, NEW_CHAT } from './connService.js';
import { CONN_SETTINGS_ID } from './connSettings.js';
import { ConnSurface } from './connSurface.js';
import './connTrust.js';

const SWITCH_ID = 'conn.switchMode';
const category = localize2('conn', "Conn");

/** Holds the place of this window's chat. */
class ConnChatView extends ViewPane {

	private surface: ConnSurface | undefined;
	private readonly tabs = this._register(new MutableDisposable<ConnChatTabs>());

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		const surface = this.surface = this.instantiationService.invokeFunction(accessor => accessor.get(IConnService)).surface(ConnPage.Chat);
		const element = append(container, $('.conn-surface', { tabindex: -1 }));
		surface.dock(element);
		this._register(toDisposable(() => surface.undock(element)));
		this._register(this.onDidChangeBodyVisibility(visible => this.tabs.value?.setShown(visible)));
		this._register(this.onDidChangeBodyVisibility(() => surface.layout()));
		this._register(this.instantiationService.invokeFunction(accessor => accessor.get(IWorkbenchLayoutService)).hideAuxiliaryBarMaximize());
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		// The title of the part it is in, which it is in only by now, and can be moved to another.
		const title = this.element.closest('.part')?.querySelector<HTMLElement>(':scope > .title');
		if (title && title !== this.tabs.value?.title) {
			this.tabs.value = this.instantiationService.createInstance(ConnChatTabs, title);
			this.tabs.value.setShown(this.isBodyVisible());
		}
		this.surface?.layout();
	}

	override focus(): void {
		super.focus();
		this.surface?.passFocus();
	}
}

const LONGEST_TITLE = 32;
const chatTitle = observableValue('connChatTitle', NEW_CHAT);
const name = localize2('conn.chat', "Conn Chat");
// Where the chat has a name and not its tabs, it is the name of the one on show.
const title = { original: name.original, get value() { return chatTitle.get(); } };
const container = Registry.as<IViewContainersRegistry>(Extensions.ViewContainersRegistry).registerViewContainer({
	id: CONN_CONTAINER_ID,
	title,
	icon: Codicon.comment,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [CONN_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: CONN_CONTAINER_ID,
	onDidChangeTitle: Event.fromObservableLight(chatTitle),
	order: 0
}, ViewContainerLocation.AuxiliaryBar, { isDefault: true, doNotRegisterOpenCommand: true });

Registry.as<IViewsRegistry>(Extensions.ViewsRegistry).registerViews([{
	id: CONN_VIEW_ID,
	name,
	containerIcon: container.icon,
	ctorDescriptor: new SyncDescriptor(ConnChatView),
	canToggleVisibility: false,
	canMoveView: false
}], container);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SWITCH_ID,
			title: localize2('conn.showAgent', "Go to the Agent Window"),
			category,
			f1: true,
			keybinding: { weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | KeyCode.KeyE },
			menu: { id: MenuId.TitleBarAdjacentCenter, order: -1000 }
		});
	}
	run(accessor: ServicesAccessor): void {
		accessor.get(IConnService).showAgent();
	}
});

const IN_CHAT_TITLE = ContextKeyExpr.equals('view', CONN_VIEW_ID);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'conn.newChat', title: localize2('conn.newChat', "New Chat"), icon: Codicon.add, category, f1: true, menu: { id: MenuId.ViewTitle, when: IN_CHAT_TITLE, group: 'navigation', order: 1 } });
	}
	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IConnService).newChat();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'conn.chats', title: localize2('conn.chats', "Show Past Chats"), icon: Codicon.history, category, f1: true, menu: { id: MenuId.ViewTitle, when: IN_CHAT_TITLE, group: 'navigation', order: 2 } });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IConnService);
		const items = service.chats().then(chats => chats.map(({ id, title, at, current }) => ({
			id,
			label: title,
			description: current ? localize('conn.chats.current', "On show") : service.open.chats.some(({ session }) => session === id) ? localize('conn.chats.open', "Open") : at ? fromNow(at, true) : undefined
		})));
		const picked = await accessor.get(IQuickInputService).pick(items, { placeHolder: localize('conn.chats.pick', "Chats in this folder"), matchOnDescription: true });
		if (picked) {
			await service.openChat(picked.id);
		}
	}
});

const IN_CHAT = FocusedViewContext.isEqualTo(CONN_VIEW_ID);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'conn.closeChat', title: localize2('conn.closeChat', "Close Chat"), category, f1: true,
			keybinding: { weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | KeyCode.KeyW, when: IN_CHAT }
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const { open } = accessor.get(IConnService);
		if (open.active) {
			await open.close(open.active);
		}
	}
});

for (const next of [true, false]) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: next ? 'conn.nextChat' : 'conn.previousChat', title: next ? localize2('conn.nextChat', "Next Chat") : localize2('conn.previousChat', "Previous Chat"), category, f1: true,
				keybinding: { weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | (next ? KeyCode.PageDown : KeyCode.PageUp), when: IN_CHAT }
			});
		}
		async run(accessor: ServicesAccessor): Promise<void> {
			const service = accessor.get(IConnService);
			await service.open.showNext(next ? 1 : -1);
			await service.focusChat();
		}
	});
}

const PICKING = new RawContextKey<boolean>('connPicking', false, localize('connPicking', "Whether something in the browser is being pointed at for the chat"));
const PICK_ID = 'conn.pickElement';

registerAction2(class extends Action2 {
	constructor() {
		const loaded = ContextKeyExpr.and(BROWSER_EDITOR_ACTIVE, CONTEXT_BROWSER_HAS_URL, CONTEXT_BROWSER_HAS_ERROR.negate());
		super({
			id: PICK_ID,
			title: localize2('conn.pickElement', "Point at an Element for the Chat"),
			icon: Codicon.inspect,
			category,
			f1: true,
			precondition: loaded,
			toggled: PICKING,
			menu: { id: MenuId.BrowserActionsToolbar, group: 'navigation', order: 1 },
			keybinding: { weight: KeybindingWeight.WorkbenchContrib + 50, primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyC, when: loaded }
		});
	}
	async run(accessor: ServicesAccessor, from?: unknown): Promise<void> {
		const service = accessor.get(IConnService);
		const { activeEditorPane, visibleEditorPanes } = accessor.get(IEditorService);
		const pane = [from, activeEditorPane, ...visibleEditorPanes].find(pane => pane instanceof BrowserEditor);
		if (!pane?.model?.url) {
			accessor.get(INotificationService).info(localize('conn.pick.none', "Open a page in the browser first, then point at something in it."));
			return;
		}
		await service.pick(pane.model.id);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'conn.moveChat', title: localize2('conn.moveChat', "Continue in the Agent Window"), category, f1: true, menu: { id: MenuId.ViewTitle, when: IN_CHAT_TITLE, group: '1_chat' } });
	}
	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IConnService).moveChat();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'conn.focusChat', title: localize2('conn.focusChat', "Focus Chat"), category, f1: true });
	}
	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IConnService).focusChat();
	}
});

const HAS_REVIEW = new RawContextKey<boolean>('connHasReview', false, localize('connHasReview', "Whether agents changed files that are not kept or undone yet"));
const REVIEW_ID = 'conn.review';
const IN_REVIEW = ContextKeyExpr.equals('resourceScheme', CONN_REVIEW.scheme);

registerAction2(class extends Action2 {
	constructor() {
		super({ id: REVIEW_ID, title: localize2('conn.review', "Review Agent Changes"), category, f1: true });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const entries = accessor.get(IConnReviewService).entries.get();
		const editorService = accessor.get(IEditorService);
		if (!entries.length) {
			// All decided on: what is left to see is what git sees.
			await accessor.get(IViewsService).openViewContainer(SCM_VIEW_ID, true);
		} else if (entries.length === 1) {
			await editorService.openEditor({ resource: entries[0].modifiedURI, options: { pinned: true } });
		} else {
			await editorService.openEditor({
				multiDiffSource: CONN_REVIEW,
				label: localize('conn.review.title', "Agent Changes")
			});
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'conn.keepAll', title: localize2('conn.keepAll', "Keep All Agent Changes"), icon: Codicon.checkAll, category, f1: true, precondition: HAS_REVIEW, menu: { id: MenuId.EditorTitle, when: IN_REVIEW, group: 'navigation', order: -20 } });
	}
	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IConnReviewService).accept();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'conn.undoAll', title: localize2('conn.undoAll', "Undo All Agent Changes"), icon: Codicon.discard, category, f1: true, precondition: HAS_REVIEW, menu: { id: MenuId.EditorTitle, when: IN_REVIEW, group: 'navigation', order: -19 } });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const reviewService = accessor.get(IConnReviewService);
		const count = reviewService.entries.get().length;
		const { confirmed } = await accessor.get(IDialogService).confirm({
			message: count === 1 ? localize('conn.undoAll.one', "Undo what agents changed in 1 file?") : localize('conn.undoAll.many', "Undo what agents changed in {0} files?", count),
			detail: localize('conn.undoAll.detail', "Files they created are deleted."),
			primaryButton: localize('conn.undoAll.button', "Undo Changes")
		});
		if (confirmed) {
			await reviewService.reject();
		}
	}
});

for (const keep of [true, false]) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: keep ? 'conn.keepFile' : 'conn.undoFile',
				title: keep ? localize2('conn.keepFile', "Keep") : localize2('conn.undoFile', "Undo"),
				icon: keep ? Codicon.check : Codicon.discard,
				menu: { id: MenuId.MultiDiffEditorFileToolbar, when: IN_REVIEW, group: 'navigation', order: keep ? 1 : 2 }
			});
		}
		async run(accessor: ServicesAccessor, uri: unknown): Promise<void> {
			const reviewService = accessor.get(IConnReviewService);
			if (URI.isUri(uri)) {
				await (keep ? reviewService.accept(uri) : reviewService.reject(uri));
			}
		}
	});
}

registerAction2(class extends EditorAction2 {
	constructor() {
		const writable = ContextKeyExpr.and(EditorContextKeys.editorTextFocus, EditorContextKeys.readOnly.negate(), EditorContextKeys.inDiffEditor.negate());
		super({
			id: 'conn.rewrite',
			title: localize2('conn.rewrite', "Edit Lines With an Agent"),
			category,
			f1: true,
			precondition: writable,
			keybinding: [
				// Ctrl+K starts many of the editor's shortcuts, so it is this one only while something is selected.
				{ weight: KeybindingWeight.ExternalExtension + 100, primary: KeyMod.CtrlCmd | KeyCode.KeyK, when: ContextKeyExpr.and(writable, EditorContextKeys.hasNonEmptySelection) },
				{ weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | KeyCode.KeyI, when: writable }
			]
		});
	}
	runEditorCommand(_accessor: ServicesAccessor, editor: ICodeEditor): void {
		editor.getContribution<ConnRewriteController>(ConnRewriteController.ID)?.open();
	}
});

/** More than this the agent reads for itself, when it can. */
const LONGEST_CODE = 20000;

registerAction2(class extends EditorAction2 {
	constructor() {
		super({
			id: 'conn.addToChat',
			title: localize2('conn.addToChat', "Add to Chat"),
			category,
			f1: true,
			precondition: EditorContextKeys.editorTextFocus,
			keybinding: { weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | KeyCode.KeyL, when: EditorContextKeys.editorTextFocus },
			menu: { id: MenuId.EditorContext, when: EditorContextKeys.hasNonEmptySelection, group: '0_conn' }
		});
	}
	/** Adds the selected lines. With none, it only goes to the chat. */
	runEditorCommand(accessor: ServicesAccessor, editor: ICodeEditor): Promise<void> {
		const service = accessor.get(IConnService);
		const model = editor.getModel();
		const selections = editor.getSelections()?.filter(selection => !selection.isEmpty()) ?? [];
		if (!model || !selections.length) {
			return service.focusChat();
		}
		const { uri } = model;
		const path = uri.scheme === Schemas.file ? uri.fsPath : undefined;
		const unsaved = !!path && accessor.get(ITextFileService).isDirty(uri);
		return service.addCode(selections.map(({ startLineNumber: from, endLineNumber, endColumn }) => {
			// A selection up to the start of a line has nothing of that line.
			const to = endColumn === 1 ? endLineNumber - 1 : endLineNumber;
			const code = model.getValueInRange(new Range(from, 1, to, model.getLineMaxColumn(to)));
			return { name: basename(uri), path, from, to, unsaved, code: path && !unsaved && code.length > LONGEST_CODE ? undefined : code };
		}));
	}
});

/** The Agent and Editor switch in the title bar. Each is a window, and this is the editor's. */
class ConnSwitch extends BaseActionViewItem {

	constructor(action: ConstructorParameters<typeof BaseActionViewItem>[1], @IConnService private readonly service: IConnService) {
		super(undefined, action);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const group = append(container, $('.conn-switch', { role: 'radiogroup', 'aria-label': localize('conn.mode', "Conn mode") }));
		const add = (label: string, checked: boolean) => {
			const button = append(group, $<HTMLButtonElement>('button', { role: 'radio', 'aria-checked': String(checked) }, label));
			this._register(addDisposableListener(button, EventType.CLICK, event => {
				event.stopPropagation();
				if (!checked) {
					this.service.showAgent();
				}
			}));
		};
		add(localize('conn.agent', "Agent"), false);
		add(localize('conn.editor', "Editor"), true);
	}
}

class ConnContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.conn';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		// Here for it to start with the window.
		@IConnService connService: IConnService
	) {
		super();
		this._register(connService.open.onDidChange(() => {
			const title = connService.open.active?.title || NEW_CHAT;
			chatTitle.set(title.length > LONGEST_TITLE ? `${title.slice(0, LONGEST_TITLE).trimEnd()}…` : title, undefined);
		}));
		this._register(actionViewItemService.register(MenuId.TitleBarAdjacentCenter, SWITCH_ID, (action, _options, instantiationService) => instantiationService.createInstance(ConnSwitch, action)));
	}
}

registerWorkbenchContribution2(ConnContribution.ID, ConnContribution, WorkbenchPhase.BlockStartup);

/** What agents changed, in the status bar, and what is clicked in the chat. */
class ConnReviewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.connReview';

	constructor(
		@IConnService connService: IConnService,
		@IConnReviewService reviewService: IConnReviewService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IStatusbarService statusbarService: IStatusbarService,
		@IEditorService editorService: IEditorService,
		@ICommandService commandService: ICommandService,
		@ITerminalService terminalService: ITerminalService,
		@IBrowserViewWorkbenchService browserService: IBrowserViewWorkbenchService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService
	) {
		super();

		const hasReview = HAS_REVIEW.bindTo(contextKeyService);
		const status = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
		this._register(autorun(reader => {
			const count = reviewService.entries.read(reader).length;
			hasReview.set(count > 0);
			if (!count) {
				status.clear();
				for (const { editor, groupId } of editorService.getEditors(EditorsOrder.SEQUENTIAL)) {
					if (editor.resource?.scheme === CONN_REVIEW.scheme) {
						editorService.closeEditor({ editor, groupId }); // nothing is left in it
					}
				}
				return;
			}
			const name = localize('conn.review.status', "Agent Changes");
			const label = count === 1 ? localize('conn.review.one', "1 file to review") : localize('conn.review.many', "{0} files to review", count);
			const entry = { name, text: `$(diff) ${label}`, ariaLabel: label, tooltip: localize('conn.review.tooltip', "What agents changed, to keep or undo"), command: REVIEW_ID };
			if (status.value) {
				status.value.update(entry);
			} else {
				status.value = statusbarService.addEntry(entry, 'status.conn.review', StatusbarAlignment.LEFT, 0);
			}
		}));

		const listen = (event: ConnEvent, handler: (arg: unknown) => void) => this._register(onConnEvent(event, handler));
		listen(ConnEvent.Open, arg => {
			const { path, line } = arg as IConnOpen;
			editorService.openEditor({ resource: URI.file(path), options: line ? { selection: { startLineNumber: line, startColumn: 1 } } : {} });
		});
		listen(ConnEvent.Review, () => commandService.executeCommand(REVIEW_ID));
		listen(ConnEvent.Move, () => connService.moveChat());
		listen(ConnEvent.Pick, () => commandService.executeCommand(PICK_ID));
		const picking = PICKING.bindTo(contextKeyService);
		listen(ConnEvent.Picking, now => picking.set(!!now));
		listen(ConnEvent.ShowSettings, section => commandService.executeCommand(CONN_SETTINGS_ID, section));
		listen(ConnEvent.ChooseTheme, () => commandService.executeCommand('workbench.action.selectTheme'));
		listen(ConnEvent.Browse, url => commandService.executeCommand('workbench.action.browser.open', String(url)));
		listen(ConnEvent.ShowTab, id => {
			const tab = browserService.getKnownBrowserViews().get(String(id));
			if (tab) {
				const group = editorGroupsService.groups.find(group => group.contains(tab));
				editorService.openEditor(tab, { preserveFocus: true, pinned: true }, group);
			}
		});
		listen(ConnEvent.Run, async command => {
			const terminal = await terminalService.getActiveOrCreateInstance({ acceptsInput: true });
			await terminalService.revealTerminal(terminal);
			await terminal.sendText(String(command).trimEnd(), true);
		});
	}
}

registerWorkbenchContribution2(ConnReviewContribution.ID, ConnReviewContribution, WorkbenchPhase.AfterRestored);
