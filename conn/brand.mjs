// Makes product.json and the artwork Conn's. Safe to run twice; run it again
// after an upstream merge:  node conn/brand.mjs [path to the Conn repo]
//
// The names are those of the Conn app this one replaces, so that it installs over
// that and finds its data. .conn-ide is only for the editor's own extensions.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const connRepo = path.resolve(process.argv[2] ?? path.join(root, '../conn'));
const at = (p) => path.join(root, p);

const product = JSON.parse(fs.readFileSync(at('product.json'), 'utf8'));
Object.assign(product, {
	nameShort: 'Conn',
	nameLong: 'Conn',
	applicationName: 'conn',
	dataFolderName: '.conn-ide',
	sharedDataFolderName: '.conn-ide-shared',
	urlProtocol: 'conn',
	licenseUrl: 'https://github.com/umarbashirr/Conn/blob/main/LICENSE',
	reportIssueUrl: 'https://github.com/umarbashirr/Conn/issues/new',
	serverLicenseUrl: 'https://github.com/umarbashirr/Conn/blob/main/LICENSE',
	serverApplicationName: 'conn-ide-server',
	serverDataFolderName: '.conn-ide-server',
	tunnelApplicationName: 'conn-ide-tunnel',
	linuxDesktopName: 'conn',
	linuxIconName: 'conn',
	darwinBundleIdentifier: 'dev.conn.app',
	win32DirName: 'Conn',
	win32NameVersion: 'Conn',
	win32RegValueName: 'Conn',
	win32MutexName: 'conn',
	win32AppUserModelId: 'dev.conn.app',
	win32ShellNameShort: 'C&onn',
	win32TunnelServiceMutex: 'connide-tunnelservice',
	win32TunnelMutex: 'connide-tunnel',
	win32x64AppId: '{{7C8D0A43-6E0B-4C0E-9B1E-2F5B8C1D7A61}',
	win32arm64AppId: '{{A2F4E9B8-3D57-4E1C-8A60-5C7E1B9F0D24}',
	win32x64UserAppId: '{{5E1B7D92-84CF-4A3B-B6D8-0F9A2C6E4B73}',
	win32arm64UserAppId: '{{E9034C6F-1A8D-47B5-92CE-6B8D3F7A5E10}',
	// Microsoft's store is for Microsoft's own editors, so extensions come from Open VSX.
	extensionsGallery: {
		serviceUrl: 'https://open-vsx.org/vscode/gallery',
		itemUrl: 'https://open-vsx.org/vscode/item',
		latestUrlTemplate: 'https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest',
		controlUrl: 'https://raw.githubusercontent.com/EclipseFdn/publish-extensions/refs/heads/master/extension-control/extensions.json',
	},
	linkProtectionTrustedDomains: ['https://open-vsx.org'],
	builtInExtensionsEnabledWithAutoUpdates: [],
	trustedExtensionAuthAccess: {},
});
// Microsoft's voice service, and Microsoft's signing identity for macOS.
delete product.voiceWsUrl;
delete product.darwinProfileUUID;
delete product.darwinProfilePayloadUUID;
fs.writeFileSync(at('product.json'), JSON.stringify(product, null, '\t') + '\n');

const { VIEW, BODY, ANTENNA, SCREEN, eyes, markSvg } = createRequire(import.meta.url)(path.join(connRepo, 'src/shared/conn-mark.js'));
const svg = (body, attrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEW}"${attrs}>${body}</svg>\n`;
fs.writeFileSync(at('src/vs/workbench/browser/media/code-icon.svg'), svg(markSvg()));
// The watermark of an empty editor: the same shape in one faint colour, with the face cut out.
const [x, y, s] = VIEW.split(' ');
const ghost = (ink, opacity) => svg(
	`<mask id="face" maskUnits="userSpaceOnUse" x="${x}" y="${y}" width="${s}" height="${s}"><rect x="${x}" y="${y}" width="${s}" height="${s}" fill="#fff"/><path d="${SCREEN}" fill="#000"/>${eyes('#fff')}</mask>`
	+ `<g mask="url(#face)"><path d="${ANTENNA}" stroke="${ink}" stroke-width="5" stroke-linecap="round"/><path d="${BODY}" fill="${ink}"/></g>`,
	` width="260" height="260" opacity="${opacity}"`);
for (const [name, ink, opacity] of [['dark', '#e4dfd6', .1], ['light', '#312c26', .1], ['hcDark', '#ffffff', .3], ['hcLight', '#000000', .3]]) {
	fs.writeFileSync(at(`src/vs/workbench/browser/parts/editor/media/letterpress-${name}.svg`), ghost(ink, opacity));
}
const icon = path.join(connRepo, 'build/icon.png');
fs.copyFileSync(icon, at('resources/linux/code.png'));
const sharp = createRequire(path.join(connRepo, 'package.json'))('sharp');
const png = (size) => sharp(icon).resize(size, size).png().toBuffer();
// Windows: the icon the Conn before this one had, and the tile in the Start menu.
fs.copyFileSync(path.join(connRepo, 'setup/windows/conn.ico'), at('resources/win32/code.ico'));
for (const size of [70, 150]) { fs.writeFileSync(at(`resources/win32/code_${size}x${size}.png`), await png(size)); }
// macOS: a list of PNGs, each with its name and its length.
const parts = [];
for (const [name, size] of [['icp4', 16], ['icp5', 32], ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512]]) {
	const picture = await png(size), head = Buffer.alloc(8);
	head.write(name, 'latin1'); head.writeUInt32BE(picture.length + 8, 4);
	parts.push(head, picture);
}
const head = Buffer.alloc(8);
head.write('icns', 'latin1'); head.writeUInt32BE(Buffer.concat(parts).length + 8, 4);
fs.writeFileSync(at('resources/darwin/code.icns'), Buffer.concat([head, ...parts]));
console.log('branded as', product.nameLong);
