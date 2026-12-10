import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  apkAsset,
  catalogChanged,
  cssColor,
  parseAppList,
  parseBadging,
  resolveIcon,
  resourceFiles,
  sameRelease,
  windowsAsset,
  electronInfo,
  electronUninstallKey,
  versionFromTag,
  buildEntry,
  usableRepo,
  vectorToSvg,
} from '../scripts/catalog-lib.mjs';

test('lista de apps.json', () => {
  assert.deepEqual(parseAppList('{"repos": ["a", "b", "a"]}'), ['a', 'b']);
  assert.throws(() => parseAppList('{"apps": []}'));
  assert.throws(() => parseAppList('{"repos": ["../otro"]}'));
  assert.throws(() => parseAppList('{"repos": [3]}'));
});

test('apps.json del repo es válido', () => {
  const repos = parseAppList(readFileSync(new URL('../apps.json', import.meta.url), 'utf8'));
  assert.ok(repos.length > 0);
});

test('solo repos públicos y no archivados', () => {
  assert.ok(usableRepo({ name: 'a' }));
  assert.ok(!usableRepo({ name: 'b', private: true }));
  assert.ok(!usableRepo({ name: 'c', archived: true }));
  assert.ok(!usableRepo(null));
});

test('el APK de la versión publicada', () => {
  const release = { assets: [{ name: 'Setup.exe' }, { name: 'LP-Cine-Vault.apk', id: 1 }] };
  assert.equal(apkAsset(release).id, 1);
  assert.equal(apkAsset({ assets: [{ name: 'x.exe' }] }), null);
  assert.equal(apkAsset({ prerelease: true, assets: [{ name: 'x.apk' }] }), null);
  assert.equal(apkAsset(null), null);
});

test('aapt2 dump badging', () => {
  const out = "package: name='ar.lp.exchange' versionCode='5' versionName='0.1.5' platformBuildVersionName='16'\napplication-label:'LP Exchange'\n";
  assert.deepEqual(parseBadging(out), { packageId: 'ar.lp.exchange', versionCode: 5, versionName: '0.1.5', label: 'LP Exchange' });
  assert.throws(() => parseBadging('nada'));
});

test('reusa lo calculado si es la misma versión y el mismo APK', () => {
  const previous = { repo: 'a', tag: 'v1', apk: { name: 'a.apk', size: 3, assetId: 9 } };
  assert.ok(sameRelease(previous, { name: 'a' }, { tag_name: 'v1' }, { apkAsset: { name: 'a.apk', size: 3, id: 9 } }));
  assert.ok(!sameRelease(previous, { name: 'a' }, { tag_name: 'v2' }, { apkAsset: { name: 'a.apk', size: 3, id: 9 } }));
  // Si la versión suma un instalador de Windows que antes no estaba, se vuelve a calcular.
  assert.ok(!sameRelease(previous, { name: 'a' }, { tag_name: 'v1' }, { apkAsset: { name: 'a.apk', size: 3, id: 9 }, exeAsset: { name: 'a.exe', size: 5, id: 10 } }));
});

test('el catálogo cambió solo si cambió algo más que la fecha', () => {
  const a = { owner: 'x', generatedAt: '1', apps: [{ repo: 'a' }] };
  assert.ok(!catalogChanged(a, { ...a, generatedAt: '2' }));
  assert.ok(catalogChanged(a, { ...a, apps: [] }));
  assert.ok(catalogChanged(null, a));
});

test('colores de Android', () => {
  assert.equal(cssColor('#6D3FD6'), '#6d3fd6');
  assert.equal(cssColor('#FF6D3FD6'), '#6d3fd6');
  assert.equal(cssColor('#00000000'), null);
  assert.equal(cssColor('#80000000'), 'rgba(0,0,0,0.502)');
  assert.equal(cssColor('@color/fondo', { fondo: '#fff' }), '#ffffff');
});

test('dibujo vectorial a SVG', () => {
  const svg = vectorToSvg(
    '<vector xmlns:android="x" android:viewportWidth="54" android:viewportHeight="54">' +
      '<group android:translateX="2"><path android:pathData="M0,0 L10,10" android:strokeColor="#FFFFFF" android:strokeWidth="3" android:strokeLineCap="round"/></group>' +
      '<path android:pathData="M1,1Z" android:fillColor="#000"/></vector>',
  );
  assert.equal(
    svg,
    '<g transform="scale(2 2)"><g transform="translate(2 0)"><path d="M0,0 L10,10" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/></g><path d="M1,1Z" fill="#000000"/></g>',
  );
  assert.equal(vectorToSvg('<shape/>'), null);
});

test('recursos: primero el ícono adaptable, después los PNG de mayor densidad', () => {
  const res = 'app/src/main/res';
  const paths = [`${res}/mipmap-mdpi/ic_launcher.png`, `${res}/mipmap-xxxhdpi/ic_launcher.png`, `${res}/mipmap-anydpi-v26/ic_launcher.xml`, `${res}/mipmap-xxxhdpi/ic_launcher_round.png`];
  assert.deepEqual(resourceFiles(paths, res, '@mipmap/ic_launcher'), [paths[2], paths[1], paths[0]]);
});

test('ícono adaptable con fondo de color y frente vectorial', async () => {
  const res = 'android/app/src/main/res';
  const files = {
    'android/app/src/main/AndroidManifest.xml': '<manifest><application android:icon="@mipmap/ic_launcher"/></manifest>',
    [`${res}/mipmap-anydpi-v26/ic_launcher.xml`]:
      '<adaptive-icon><background android:drawable="@color/ic_launcher_background"/><foreground android:drawable="@drawable/frente"/></adaptive-icon>',
    [`${res}/drawable/frente.xml`]: '<vector android:viewportWidth="108" android:viewportHeight="108"><path android:pathData="M0,0Z" android:fillColor="#FFF"/></vector>',
    [`${res}/values/ic_launcher_background.xml`]: '<resources><color name="ic_launcher_background">#5B34C9</color></resources>',
  };
  const icon = await resolveIcon({ paths: Object.keys(files), read: async (p) => (files[p] ? Buffer.from(files[p]) : null) });
  const svg = Buffer.from(icon.split(',')[1], 'base64').toString();
  assert.ok(svg.includes('<rect width="108" height="108" fill="#5b34c9"/>'));
  assert.ok(svg.includes('<path d="M0,0Z" fill="#ffffff"/>'));
});

test('sin ícono adaptable, el PNG clásico', async () => {
  const res = 'android/app/src/main/res';
  const files = {
    'android/app/src/main/AndroidManifest.xml': '<manifest><application android:icon="@mipmap/ic_launcher"/></manifest>',
    [`${res}/mipmap-xxxhdpi/ic_launcher.png`]: 'png',
  };
  const icon = await resolveIcon({ paths: Object.keys(files), read: async (p) => (files[p] ? Buffer.from(files[p]) : null) });
  assert.equal(icon, 'data:image/png;base64,' + Buffer.from('png').toString('base64'));
});

test('instalador de Windows de una release', () => {
  const release = (names) => ({ assets: names.map((name, id) => ({ name, id, size: 1 })) });
  assert.equal(windowsAsset(release(['LP-Cine-Vault-Setup.exe', 'otra.exe']))?.name, 'LP-Cine-Vault-Setup.exe');
  assert.equal(windowsAsset(release(['instalar-bot.exe']))?.name, 'instalar-bot.exe');
  assert.equal(windowsAsset(release(['a.exe', 'b.exe'])), null);
  assert.equal(windowsAsset(release(['app.apk'])), null);
  assert.equal(windowsAsset({ prerelease: true, assets: [{ name: 'x-setup.exe' }] }), null);
});

test('datos de una app Electron y su clave en el registro', () => {
  const info = electronInfo(JSON.stringify({ name: 'x', build: { appId: 'ar.lp.mediacenter', productName: 'LP Media Center', nsis: { uninstallDisplayName: 'LP Cine Vault' } } }));
  assert.deepEqual(info, { appId: 'ar.lp.mediacenter', displayName: 'LP Cine Vault', perMachine: false, iconPath: null });
  assert.equal(electronInfo('{"name":"sin-build"}'), null);
  assert.equal(electronInfo('no es json'), null);
  // La clave real con la que quedó instalado LP Cine Vault en Windows.
  assert.equal(electronUninstallKey('ar.lp.mediacenter'), '1c6b9afc-5c8c-57dd-aa54-9baa602d6e4e');
  assert.equal(versionFromTag('v0.1.27'), '0.1.27');
  assert.equal(versionFromTag('instalador-v0.1.15'), null);
});

test('entrada del catálogo solo de Windows', () => {
  const entry = buildEntry({
    repo: { name: 'app', description: 'd' },
    release: { tag_name: 'v0.1.4', published_at: 'x', body: '' },
    exeAsset: { name: 'App-Setup.exe', size: 10, id: 1 },
    windows: { sha256: 'a'.repeat(64), appId: 'ar.lp.app', displayName: 'App', perMachine: false },
  });
  assert.equal(entry.name, 'App');
  assert.equal(entry.packageId, undefined);
  assert.equal(entry.windows.version, '0.1.4');
  assert.equal(entry.windows.uninstallKey, electronUninstallKey('ar.lp.app'));
});
