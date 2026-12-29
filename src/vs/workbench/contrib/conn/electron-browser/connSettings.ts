/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConnPage, ConnRequest } from '../../../../platform/conn/common/conn.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IsAuxiliaryWindowContext } from '../../../common/contextkeys.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { CONN_VIEW_ID, IConnService } from './connService.js';
import { ConnSurface } from './connSurface.js';

export const CONN_SETTINGS_ID = 'conn.settings';
const NAME = localize2('conn.settings', "Conn Settings");
const icon = registerIcon('conn-settings-editor-label-icon', Codicon.settingsGear, localize('conn.settings.icon', "Icon of the tab with Conn's settings."));

class ConnSettingsInput extends EditorInput {

	static readonly ID = 'workbench.input.connSettings';

	private static current: ConnSettingsInput | undefined;
	static get instance(): ConnSettingsInput {
		if (!this.current || this.current.isDisposed()) {
			this.current = new ConnSettingsInput();
		}
		return this.current;
	}

	readonly resource = URI.from({ scheme: 'conn-settings', path: 'default' });

	override get typeId(): string { return ConnSettingsInput.ID; }
	override get editorId(): string { return ConnSettingsInput.ID; }
	override get capabilities(): EditorInputCapabilities { return EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton; }

	override getName(): string { return NAME.value; }
	override getIcon(): ThemeIcon { return icon; }

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof ConnSettingsInput;
	}

	override dispose(): void {
		ipcRenderer.send(ConnRequest.SettingsClosed);
		super.dispose();
	}
}

/** The place of Conn's settings: its agents and their models, and all else there is to set. */
class ConnSettingsEditor extends EditorPane {

	static readonly ID = 'workbench.editor.connSettings';

	private element!: HTMLElement;
	private readonly surface: ConnSurface;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IConnService connService: IConnService
	) {
		super(ConnSettingsEditor.ID, group, telemetryService, themeService, storageService);
		this.surface = connService.surface(ConnPage.Settings);
		this._register(toDisposable(() => this.surface.undock(this.element)));
	}

	protected override createEditor(parent: HTMLElement): void {
		this.element = append(parent, $('.conn-surface.conn-settings', { tabindex: -1 }));
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			this.surface.dock(this.element);
		} else {
			this.surface.undock(this.element);
		}
	}

	override layout(): void {
		this.surface.layout();
	}

	override focus(): void {
		super.focus();
		this.surface.passFocus();
	}
}

class ConnSettingsSerializer implements IEditorSerializer {
	canSerialize(): boolean { return true; }
	serialize(): string { return ''; }
	deserialize(): EditorInput { return ConnSettingsInput.instance; }
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(ConnSettingsEditor, ConnSettingsEditor.ID, NAME.value), [new SyncDescriptor(ConnSettingsInput)]);
Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ConnSettingsInput.ID, ConnSettingsSerializer);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CONN_SETTINGS_ID,
			title: NAME,
			icon: Codicon.settingsGear,
			f1: true,
			keybinding: { weight: KeybindingWeight.WorkbenchContrib, primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyJ },
			menu: [
				{ id: MenuId.GlobalActivity, group: '2_configuration', order: 1 },
				{ id: MenuId.MenubarPreferencesMenu, group: '2_configuration', order: 1 },
				{ id: MenuId.ViewTitle, when: ContextKeyExpr.equals('view', CONN_VIEW_ID), group: '2_settings' },
				{ id: MenuId.LayoutControlMenu, when: IsAuxiliaryWindowContext.negate(), group: 'navigation', order: 10 }
			]
		});
	}
	async run(accessor: ServicesAccessor, section?: unknown): Promise<void> {
		if (typeof section === 'string') {
			ipcRenderer.send(ConnRequest.Settings, section);
		}
		await accessor.get(IEditorService).openEditor(ConnSettingsInput.instance, { pinned: true });
	}
});
