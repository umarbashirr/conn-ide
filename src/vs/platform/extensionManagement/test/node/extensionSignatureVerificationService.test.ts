/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { generateKeyPairSync, sign } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { bufferToStream, VSBuffer } from '../../../../base/common/buffer.js';
import { join } from '../../../../base/common/path.js';
import { mock } from '../../../../base/test/common/mock.js';
import { zip } from '../../../../base/node/zip.js';
import { getRandomTestPath } from '../../../../base/test/node/testUtils.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TargetPlatform } from '../../../extensions/common/extensions.js';
import { NullLogService } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { IRequestService } from '../../../request/common/request.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { ExtensionSignatureVerificationCode } from '../../common/extensionManagement.js';
import { ExtensionSignatureVerificationService } from '../../node/extensionSignatureVerificationService.js';

suite('ExtensionSignatureVerificationService', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const file = Buffer.from('an extension');
	let dir: string;
	setup(async () => { dir = getRandomTestPath(tmpdir(), 'vsctests', 'signature'); await fs.mkdir(dir, { recursive: true }); });
	teardown(() => fs.rm(dir, { recursive: true, force: true }));

	async function verify(downloaded: Buffer, key: string, statusCode = 200) {
		const asked: string[] = [];
		const service = new ExtensionSignatureVerificationService(new NullLogService(), NullTelemetryService,
			{ ...product, _serviceBrand: undefined, extensionsGallery: { serviceUrl: 'https://registry.test/vscode/gallery' } } as unknown as IProductService,
			new class extends mock<IRequestService>() {
				override async request(options: { url?: string }) { asked.push(options.url!); return { res: { statusCode, headers: {} }, stream: bufferToStream(VSBuffer.fromString(key)) }; }
			});
		await fs.writeFile(join(dir, 'a.vsix'), downloaded);
		await zip(join(dir, 'a.sigzip'), [{ path: '.signature.sig', contents: sign(null, file, privateKey) }]);
		const result = await service.verify('pub.name', '1.0.0', join(dir, 'a.vsix'), join(dir, 'a.sigzip'), TargetPlatform.LINUX_X64);
		return { code: result?.code, asked };
	}
	const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

	test('accepts the file the registry signed', async () => {
		assert.deepStrictEqual(await verify(file, pem), { code: ExtensionSignatureVerificationCode.Success, asked: ['https://registry.test/vscode/asset/pub/name/1.0.0/Microsoft.VisualStudio.Services.PublicKey?targetPlatform=linux-x64'] });
	});

	test('refuses a changed file, another key, and no key', async () => {
		const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
		assert.deepStrictEqual([(await verify(Buffer.from('an Extension'), pem)).code, (await verify(file, other)).code, (await verify(file, 'gone', 404)).code],
			[ExtensionSignatureVerificationCode.SignatureIsInvalid, ExtensionSignatureVerificationCode.SignatureIsInvalid, ExtensionSignatureVerificationCode.UnknownError]);
	});
});
