/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addStandardDisposableListener, append } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorContributionInstantiation, registerEditorContribution } from '../../../../editor/browser/editorExtensions.js';
import { Position } from '../../../../editor/common/core/position.js';
import { Range } from '../../../../editor/common/core/range.js';
import { IEditorContribution } from '../../../../editor/common/editorCommon.js';
import { TrackedRangeStickiness } from '../../../../editor/common/model.js';
import { ZoneWidget } from '../../../../editor/contrib/zoneWidget/browser/zoneWidget.js';
import { localize } from '../../../../nls.js';
import { ConnRequest, IConnRewrite } from '../../../../platform/conn/common/conn.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IConnReviewService } from './connReview.js';

/** The box over some lines that says how an agent should change them. */
class ConnRewriteWidget extends ZoneWidget {

	private input!: InputBox;
	private status!: HTMLElement;
	private busy = false;
	private closed = false;

	constructor(
		editor: ICodeEditor,
		private readonly lines: Range,
		private readonly onClose: () => void,
		@IConnReviewService private readonly reviewService: IConnReviewService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService
	) {
		super(editor, { className: 'conn-rewrite', showArrow: false, showFrame: false, isAccessible: true, keepEditorSelection: true, ordinal: 50000 });
		this.create();
		this.show(new Position(lines.startLineNumber - 1, 1), 2.5);
		this.input.focus();
	}

	protected override _fillContainer(container: HTMLElement): void {
		const box = append(container, $('.conn-rewrite-box'));
		box.style.marginLeft = `${this.editor.getLayoutInfo().contentLeft}px`;
		const label = localize('conn.rewrite', "Describe the change");
		this.input = this._disposables.add(new InputBox(box, undefined, { placeholder: label, ariaLabel: label, inputBoxStyles: { ...defaultInputBoxStyles, inputBorder: undefined } }));
		this.status = append(box, $('.conn-rewrite-status', { role: 'status' }, localize('conn.rewrite.keys', "Enter to edit, Escape to close")));
		this._disposables.add(addStandardDisposableListener(this.input.inputElement, 'keydown', event => {
			if (event.equals(KeyCode.Escape)) {
				event.preventDefault();
				event.stopPropagation();
				this.close();
			} else if (event.equals(KeyCode.Enter) && !event.browserEvent.isComposing) {
				event.preventDefault();
				event.stopPropagation();
				this.run();
			}
		}));
	}

	private async run(): Promise<void> {
		const model = this.editor.getModel();
		const instruction = this.input.value.trim();
		if (this.busy || !model || !instruction) {
			return;
		}
		this.busy = true;
		this.say(localize('conn.rewrite.busy', "Working\u2026 Escape to stop"));
		// The file can be edited meanwhile, and the lines may move.
		const [mark] = model.deltaDecorations([], [{ range: this.lines, options: { description: 'conn-rewrite', className: 'conn-rewrite-lines', isWholeLine: true, stickiness: TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges } }]);
		this._disposables.add({ dispose: () => !model.isDisposed() && model.deltaDecorations([mark], []) });
		const lines = model.getValueInRange(this.lines);
		const end = model.getFullModelRange().getEndPosition();
		const answer = await ipcRenderer.invoke(ConnRequest.Rewrite, {
			path: model.uri.fsPath,
			language: model.getLanguageId(),
			folder: (this.contextService.getWorkspaceFolder(model.uri) ?? this.contextService.getWorkspace().folders.at(0))?.uri.fsPath,
			above: model.getValueInRange(new Range(1, 1, this.lines.startLineNumber, 1)),
			lines,
			below: model.getValueInRange(Range.fromPositions(this.lines.getEndPosition(), end)),
			instruction
		} satisfies IConnRewrite) as { lines?: string; error?: string };
		if (this.closed || model.isDisposed()) {
			return;
		}
		const now = model.getDecorationRange(mark);
		if (answer.lines === undefined || !now || model.getValueInRange(now) !== lines) {
			this.busy = false;
			model.deltaDecorations([mark], []);
			this.say(answer.error ?? localize('conn.rewrite.changed', "Those lines have changed since. Close this and select them again."), true);
			this.input.focus();
			return;
		}
		this.close();
		await this.reviewService.edit(model, now, answer.lines);
	}

	private say(message: string, failed = false): void {
		this.status.textContent = message;
		this.status.title = message;
		this.status.classList.toggle('failed', failed);
	}

	close(): void {
		if (!this.closed) {
			this.closed = true;
			this.editor.focus();
			this.onClose();
		}
	}
}

export class ConnRewriteController implements IEditorContribution {

	static readonly ID = 'editor.contrib.connRewrite';

	private widget: ConnRewriteWidget | undefined;

	constructor(
		private readonly editor: ICodeEditor,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) { }

	/** Opens the box over the selected lines, or the one with the cursor. */
	open(): void {
		const model = this.editor.getModel();
		const selection = this.editor.getSelection();
		if (!model || !selection) {
			return;
		}
		this.dispose();
		const { startLineNumber, endLineNumber, endColumn } = selection;
		// A selection of whole lines ends at the start of the next.
		const last = endColumn === 1 && endLineNumber > startLineNumber ? endLineNumber - 1 : endLineNumber;
		const lines = new Range(startLineNumber, 1, last, model.getLineMaxColumn(last));
		const widget: ConnRewriteWidget = this.widget = this.instantiationService.createInstance(ConnRewriteWidget, this.editor, lines, () => this.dispose());
		const onDidChangeModel = this.editor.onDidChangeModel(() => { onDidChangeModel.dispose(); if (this.widget === widget) { widget.close(); } });
	}

	dispose(): void {
		const widget = this.widget;
		this.widget = undefined;
		widget?.dispose();
	}
}

registerEditorContribution(ConnRewriteController.ID, ConnRewriteController, EditorContributionInstantiation.Lazy);
