/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

// Conn's defaults, over VS Code's. A person's own settings still win.
Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerDefaultConfigurations([{
	overrides: {
		// Conn brings its own agents, so the built-in Copilot chat stays out of sight.
		'chat.disableAIFeatures': true,
		// Without this every terminal gets a `copilot` command that hides the person's own.
		'chat.copilotCliCommand.enabled': false,
		'telemetry.telemetryLevel': 'off',
		'workbench.enableExperiments': false,
		'workbench.settings.enableNaturalLanguageSearch': false,
		// It opens for Copilot's chat, and is an empty column without it.
		'workbench.secondarySideBar.defaultVisibility': 'hidden',
		// Both of these introduce VS Code, not Conn.
		'workbench.startupEditor': 'none',
		'workbench.welcomePage.experimentalOnboarding': false,
	}
}]);
