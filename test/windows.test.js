import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const lib = createRequire(import.meta.url)('../electron/windows-lib.cjs');

const catalog = {
  owner: 'mmunozpatino',
  apps: [
    {
      repo: 'lp-media-center',
      name: 'LP Cine Vault',
      tag: 'v0.1.27',
      windows: { name: 'LP-Cine-Vault-Setup.exe', size: 100, sha256: 'a'.repeat(64), version: '0.1.27', uninstallKey: '1c6b9afc-5c8c-57dd-aa54-9baa602d6e4e' },
    },
    { repo: 'malo', tag: 'v1', windows: { name: '../../x.exe', size: 1, sha256: 'a'.repeat(64), version: '0.1.1', uninstallKey: '1c6b9afc-5c8c-57dd-aa54-9baa602d6e4e' } },
    { repo: 'solo-android', tag: 'v1', apk: {} },
  ],
};

test('qué bajar para instalar en Windows', () => {
  const target = lib.windowsApp(catalog, 'lp-media-center');
  assert.equal(target.url, 'https://github.com/mmunozpatino/lp-media-center/releases/download/v0.1.27/LP-Cine-Vault-Setup.exe');
  assert.equal(target.version, '0.1.27');
  assert.throws(() => lib.windowsApp(catalog, 'malo'), /instalador inválido/);
  assert.throws(() => lib.windowsApp(catalog, 'solo-android'), /no tiene versión para Windows/);
  assert.throws(() => lib.windowsApp(catalog, 'no-esta'), /ya no está/);
  assert.throws(() => lib.parseCatalog('{"owner":"otra","apps":[]}'));
});

test('lo que registra el instalador en Windows', () => {
  const out = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\1c6b9afc-5c8c-57dd-aa54-9baa602d6e4e',
    '    DisplayName    REG_SZ    LP Cine Vault',
    '    DisplayVersion    REG_SZ    0.1.27',
    '    DisplayIcon    REG_SZ    C:\\Users\\X Y\\AppData\\Local\\Programs\\LP Media Center\\LP Media Center.exe,0',
    '    EstimatedSize    REG_DWORD    0x1',
  ].join('\r\n');
  const values = lib.parseRegQuery(out);
  assert.equal(values.DisplayVersion, '0.1.27');
  assert.equal(values.EstimatedSize, undefined);
  assert.equal(lib.exeFromDisplayIcon(values.DisplayIcon), 'C:\\Users\\X Y\\AppData\\Local\\Programs\\LP Media Center\\LP Media Center.exe');
  assert.equal(lib.exeFromDisplayIcon('"C:\\a\\b.exe",0'), 'C:\\a\\b.exe');
  assert.equal(lib.exeFromDisplayIcon('C:\\a\\b.ico'), null);
  assert.deepEqual(lib.uninstallRegistryPaths('no-es-clave'), []);
  assert.equal(lib.electronUninstallKey('ar.lp.mediacenter'), '1c6b9afc-5c8c-57dd-aa54-9baa602d6e4e');
  assert.ok(lib.allowedUrl('https://github.com/mmunozpatino/lp-store/releases'));
  assert.ok(!lib.allowedUrl('https://github.com/otra/x'));
});

test('el botón de actualizar pone al día una app con la última release de GitHub', () => {
  const sha = 'b'.repeat(64);
  const app = {
    repo: 'lp-media-center',
    tag: 'v0.1.27',
    versionName: '0.1.27',
    versionCode: 27,
    apk: { name: 'LP-Cine-Vault.apk', size: 10, sha256: 'a'.repeat(64), assetId: 1 },
    windows: { name: 'LP-Cine-Vault-Setup.exe', size: 20, sha256: 'a'.repeat(64), assetId: 2, version: '0.1.27', uninstallKey: '1c6b9afc-5c8c-57dd-aa54-9baa602d6e4e' },
  };
  const release = (tag, assets) => ({ tag_name: tag, published_at: 'hoy', body: '- Nuevo', assets });
  const both = [
    { name: 'LP-Cine-Vault.apk', size: 11, id: 3, digest: `sha256:${sha}` },
    { name: 'LP-Cine-Vault-Setup.exe', size: 21, id: 4, digest: `sha256:${sha}` },
  ];
  const next = lib.applyLatestRelease(app, release('v0.1.30', both));
  assert.equal(next.tag, 'v0.1.30');
  assert.equal(next.versionCode, 30);
  assert.equal(next.fresh, true);
  assert.deepEqual(next.apk, { name: 'LP-Cine-Vault.apk', size: 11, sha256: sha, assetId: 3 });
  assert.equal(next.windows.version, '0.1.30');
  assert.equal(next.windows.uninstallKey, app.windows.uninstallKey);
  assert.equal(lib.windowsApp({ owner: 'mmunozpatino', apps: [next] }, 'lp-media-center').url, 'https://github.com/mmunozpatino/lp-media-center/releases/download/v0.1.30/LP-Cine-Vault-Setup.exe');
  // Misma versión, sin huella o sin alguno de los archivos: queda como estaba.
  assert.equal(lib.applyLatestRelease(app, release('v0.1.27', both)), app);
  assert.equal(lib.applyLatestRelease(app, release('v0.1.30', both.map((a) => ({ ...a, digest: null })))), app);
  assert.equal(lib.applyLatestRelease(app, release('v0.1.30', [both[0]])), app);
  assert.equal(lib.applyLatestRelease(app, { ...release('v0.1.30', both), prerelease: true }), app);
});

test('compartir: destinos fijos y solo links de la dueña', () => {
  const message = { title: 'LP X', text: 'Bajala & probá:', url: 'https://github.com/mmunozpatino/lp-x/releases/latest/download/LP-X.apk' };
  const whatsapp = new URL(lib.shareUrl('whatsapp', message));
  assert.equal(whatsapp.origin, 'https://wa.me');
  assert.equal(whatsapp.searchParams.get('text'), `${message.text}\n${message.url}`);
  const telegram = new URL(lib.shareUrl('telegram', message));
  assert.equal(telegram.searchParams.get('url'), message.url);
  assert.equal(telegram.searchParams.get('text'), message.text);
  assert.match(lib.shareUrl('mail', message), /^mailto:\?subject=LP%20X&body=Bajala%20%26%20prob%C3%A1/);
  assert.throws(() => lib.shareUrl('otro', message));
  assert.throws(() => lib.shareUrl('whatsapp', { ...message, url: 'https://ejemplo.test/x.apk' }));
});

test('desinstalar: solo el desinstalador que registra NSIS, en silencio', () => {
  const file = 'C:\\Users\\x\\AppData\\Local\\Programs\\lp-x\\Uninstall LP X.exe';
  assert.deepEqual(lib.uninstallCommand({ QuietUninstallString: `"${file}" /currentuser /S` }), { file, args: ['/currentuser', '/S'] });
  assert.deepEqual(lib.uninstallCommand({ UninstallString: `"${file}" /currentuser` }), { file, args: ['/currentuser', '/S'] });
  assert.equal(lib.uninstallCommand({ UninstallString: 'MsiExec.exe /X{ABC}' }), null);
  assert.equal(lib.uninstallCommand({ UninstallString: '"C:\\Windows\\System32\\cmd.exe" /c' }), null);
  assert.equal(lib.uninstallCommand(null), null);
});
