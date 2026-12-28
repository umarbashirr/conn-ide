/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { BaseActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConnMode } from '../../../../platform/conn/common/conn.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { Extensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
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
