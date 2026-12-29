/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename } from '../../../../base/common/path.js';
import Severity from '../../../../base/common/severity.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../../nls.js';
import { ConnEvent, ConnRequest, IConnTrust, IConnTrustNotice } from '../../../../platform/conn/common/conn.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';

const enum Answer { Trust, Details, Restricted }

/** Text for a dialog that takes markdown. The names are the folder's own, and none of them may become a link. */
const asText = (text: string) => text.replace(/[^\p{L}\p{N} ]/gu, char => `&#${char.codePointAt(0)};`);

/** After the folder changes, what the editor says about trust is about the new one, and nobody's answer. */
const SETTLES = 2000;

/**
 * One answer to whether a folder is trusted. Conn and the editor each keep a list of their own: Conn's is for agents,
 * the editor's for terminals, tasks and extensions. What a person says to one of them goes for both.
 */
class ConnTrustContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.connTrust';

	/** The question is up, or waits for another to go. Cancelled once there is an answer from elsewhere. */
	private asking: CancellationTokenSource | undefined;
	/** The editor is taking on what was said to Conn. */
	private following = 0;
	private moved = 0;

	constructor(
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trustService: IWorkspaceTrustManagementService,
		@IWorkspaceTrustEnablementService private readonly enablementService: IWorkspaceTrustEnablementService
	) {
		super();

		const listen = <T>(event: ConnEvent, handler: (arg: T) => void) => {
			const listener = (_event: unknown, arg: unknown) => handler(arg as T);
			ipcRenderer.on(event, listener);
			this._register(toDisposable(() => ipcRenderer.removeListener(event, listener)));
		};
		listen<IConnTrustNotice>(ConnEvent.AskTrust, notice => this.ask(notice));
		listen<IConnTrust>(ConnEvent.Trust, trust => {
			if (trust.trusted && trust.folder === this.folder) {
				this.asking?.cancel();
			}
			this.follow(trust);
		});

		this._register(contextService.onDidChangeWorkspaceFolders(() => this.moved = Date.now()));
		trustService.workspaceTrustInitialized.then(() => {
			if (!this._store.isDisposed) {
				this._register(trustService.onDidChangeTrust(trusted => {
					if (trusted) {
						this.asking?.cancel();
					}
					if (this.folder && !this.following && Date.now() - this.moved > SETTLES && enablementService.isWorkspaceTrustEnabled()) {
						this.tell({ folder: this.folder, trusted });
					}
				}));
			}
		});
	}

	private get folder(): string | undefined {
		return this.contextService.getWorkspace().folders.find(folder => folder.uri.scheme === Schemas.file)?.uri.fsPath;
	}

	private async tell(trust: IConnTrust): Promise<void> {
		const error = await ipcRenderer.invoke(ConnRequest.Trust, trust) as string | undefined;
		if (error) {
			this.notificationService.error(localize('conn.trust.failed', "This did not reach your agents. {0}", error));
		}
	}

	private async follow({ folder, trusted, parent }: IConnTrust): Promise<void> {
		if (folder !== this.folder || !this.enablementService.isWorkspaceTrustEnabled()) {
			return;
		}
		await this.trustService.workspaceTrustInitialized;
		if (trusted === this.trustService.isWorkspaceTrusted() || !this.trustService.canSetWorkspaceTrust()) {
			return;
		}
		this.following++;
		try {
			await (parent ? this.trustService.setParentFolderTrust(trusted) : this.trustService.setWorkspaceTrust(trusted));
		} finally {
			this.following--;
		}
	}

	private async ask(notice: IConnTrustNotice): Promise<void> {
		if (this.asking) {
			return;
		}
		const { token } = this.asking = new CancellationTokenSource();
		try {
			let answer = await this.prompt(notice, token, false);
			if (answer.result === Answer.Details) {
				answer = await this.prompt(notice, token, true, answer.parent);
			}
			const trust = { folder: notice.dir, trusted: token.isCancellationRequested || answer.result === Answer.Trust, parent: answer.parent };
			if (trust.trusted) {
				await this.follow(trust);
			}
			await this.tell(trust);
		} finally {
			this.asking.dispose();
			this.asking = undefined;
		}
	}

	private async prompt({ dir, items, runsAnyway, exactly, parent }: IConnTrustNotice, token: CancellationToken, detailed: boolean, checked = false): Promise<{ result: Answer; parent: boolean }> {
		const list = (lines: readonly string[]) => new MarkdownString(lines.map(line => `- ${asText(line)}`).join('\n'));
		const markdownDetails = [
			{ markdown: new MarkdownString(localize('conn.trust.why', "Some of what is in it can run on your computer. Trust it only if you know who made it.")) },
			{ markdown: new MarkdownString(asText(dir)) }
		];
		if (detailed) {
			for (const { label, lines, more } of exactly) {
				markdownDetails.push({ markdown: new MarkdownString(asText(label)) }, { markdown: list(more ? [...lines, localize('conn.trust.more', "and {0} more", more)] : lines) });
			}
		} else {
			markdownDetails.push(
				{ markdown: new MarkdownString(localize('conn.trust.off', "Until you do, these stay off:")) },
				{ markdown: list([...items.map(item => item.charAt(0).toUpperCase() + item.slice(1)), ...(runsAnyway ? [localize('conn.trust.agent', "{0}, which cannot start without them. Other agents can.", runsAnyway)] : []), localize('conn.trust.editor', "Tasks, debugging, and some extensions")]) }
			);
		}
		const { result, checkboxChecked } = await this.dialogService.prompt<Answer>({
			type: Severity.Info,
			message: localize('conn.trust.question', "Do you trust the files in {0}?", basename(dir)),
			buttons: [
				{ label: localize({ key: 'conn.trust.yes', comment: ['&& denotes a mnemonic'] }, "&&Trust Folder"), run: () => Answer.Trust },
				...(!detailed && exactly.length ? [{ label: localize({ key: 'conn.trust.details', comment: ['&& denotes a mnemonic'] }, "&&See What Is in It"), run: () => Answer.Details }] : [])
			],
			cancelButton: { label: localize('conn.trust.no', "Keep Restricted"), run: () => Answer.Restricted },
			checkbox: parent ? { label: localize('conn.trust.parent', "Also trust every folder in {0}", basename(parent)), checked } : undefined,
			custom: { icon: Codicon.shield, markdownDetails },
			token
		});
		return { result: result ?? Answer.Restricted, parent: !!checkboxChecked };
	}
}

// Conn starts once the editor is restored, and its chat asks right away.
registerWorkbenchContribution2(ConnTrustContribution.ID, ConnTrustContribution, WorkbenchPhase.BlockRestore);
