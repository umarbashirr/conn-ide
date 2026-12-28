/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { BaseActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { EditorAction2 } from '../../../../editor/browser/editorExtensions.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConnEvent, ConnMode, IConnOpen } from '../../../../platform/conn/common/conn.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { Extensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { EditorsOrder } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { VIEWLET_ID as SCM_VIEW_ID } from '../../scm/common/scm.js';
import { CONN_REVIEW, IConnReviewService } from './connReview.js';
import { ConnRewriteController } from './connRewrite.js';
import { CONN_CONTAINER_ID, CONN_VIEW_ID, IConnService } from './connService.js';

const SWITCH_ID = 'conn.switchMode';
const category = localize2('conn', "Conn");

/** Holds the place of Conn's chat beside the code. */
class ConnChatView extends ViewPane {

	private service: IConnService | undefined;

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		const service = this.service = this.instantiationService.invokeFunction(accessor => accessor.get(IConnService));
		service.dock(append(container, $('.conn-surface')));
		this._register(toDisposable(() => service.dock(undefined)));
		this._register(this.onDidChangeBodyVisibility(() => service.layout()));
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.service?.layout();
	}

	override focus(): void {
		super.focus();
		this.service?.passFocus();
	}
}

const title = localize2('conn.chat', "Conn");
const container = Registry.as<IViewContainersRegistry>(Extensions.ViewContainersRegistry).registerViewContainer({
	id: CONN_CONTAINER_ID,
	title,
	icon: Codicon.commentDiscussion,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [CONN_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: CONN_CONTAINER_ID,
	order: 0
}, ViewContainerLocation.AuxiliaryBar, { isDefault: true, doNotRegisterOpenCommand: true });

Registry.as<IViewsRegistry>(Extensions.ViewsRegistry).registerViews([{
	id: CONN_VIEW_ID,
	name: title,
	containerIcon: container.icon,
	ctorDescriptor: new SyncDescriptor(ConnChatView),
	canToggleVisibility: false,
	canMoveView: false
}], container);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SWITCH_ID,
			title: localize2('conn.switchMode', "Switch Between Agent and Editor"),
			category,
			f1: true,
			keybinding: { weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | KeyCode.KeyE },
			menu: { id: MenuId.TitleBarAdjacentCenter, order: -1000 }
		});
	}
	run(accessor: ServicesAccessor): void {
		const service = accessor.get(IConnService);
		service.setMode(service.mode === 'agent' ? 'docked' : 'agent');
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

/** The Agent and Editor switch in the title bar. */
class ConnSwitch extends BaseActionViewItem {

	constructor(action: ConstructorParameters<typeof BaseActionViewItem>[1], @IConnService private readonly service: IConnService) {
		super(undefined, action);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const group = append(container, $('.conn-switch', { role: 'radiogroup', 'aria-label': localize('conn.mode', "Conn mode") }));
		const add = (mode: ConnMode, label: string) => {
			const button = append(group, $<HTMLButtonElement>('button', { role: 'radio' }, label));
			this._register(addDisposableListener(button, EventType.CLICK, event => { event.stopPropagation(); this.service.setMode(mode); }));
			const update = () => button.setAttribute('aria-checked', String(this.service.mode === mode));
			this._register(this.service.onDidChangeMode(update));
			update();
		};
		add('agent', localize('conn.agent', "Agent"));
		add('docked', localize('conn.editor', "Editor"));
	}
}

class ConnContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.conn';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		// Here for it to start with the window, which may open in Agent mode.
		@IConnService _connService: IConnService
	) {
		super();
		this._register(actionViewItemService.register(MenuId.TitleBarAdjacentCenter, SWITCH_ID, (action, _options, instantiationService) => instantiationService.createInstance(ConnSwitch, action)));
	}
}

registerWorkbenchContribution2(ConnContribution.ID, ConnContribution, WorkbenchPhase.BlockStartup);

/** What agents changed, in the status bar, and what is clicked in the docked chat. */
class ConnReviewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.connReview';

	constructor(
		@IConnService connService: IConnService,
		@IConnReviewService reviewService: IConnReviewService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IStatusbarService statusbarService: IStatusbarService,
		@IEditorService editorService: IEditorService,
		@ICommandService commandService: ICommandService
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

		const listen = (event: ConnEvent, handler: (arg: unknown) => void) => {
			const listener = (_event: unknown, arg: unknown) => handler(arg);
			ipcRenderer.on(event, listener);
			this._register(toDisposable(() => ipcRenderer.removeListener(event, listener)));
		};
		listen(ConnEvent.Open, arg => {
			const { path, line } = arg as IConnOpen;
			editorService.openEditor({ resource: URI.file(path), options: line ? { selection: { startLineNumber: line, startColumn: 1 } } : {} });
		});
		listen(ConnEvent.Review, () => commandService.executeCommand(REVIEW_ID));
		listen(ConnEvent.Widen, () => connService.setMode('agent'));
	}
}

registerWorkbenchContribution2(ConnReviewContribution.ID, ConnReviewContribution, WorkbenchPhase.AfterRestored);
