/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'conn.openAgentView',
			title: localize2('conn.openAgentView', "Open Agent View"),
			category: localize2('conn', "Conn"),
			f1: true
		});
	}

	run(accessor: ServicesAccessor): void {
		const folder = accessor.get(IWorkspaceContextService).getWorkspace().folders.find(folder => folder.uri.scheme === Schemas.file);
		ipcRenderer.send('vscode:connOpenAgentView', folder?.uri.fsPath);
	}
});
