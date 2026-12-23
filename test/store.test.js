import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appState, downloadLink, formatSize, isNewer, keepFresher, normalizeCatalog, parseNotes, shareMessage, sortApps } from '../ui/store.js';

const app = (over = {}) => ({ repo: 'lp-x', name: 'LP X', packageId: 'ar.lp.x', versionName: '0.1.5', versionCode: 5, ...over });

test('estado de cada app según lo instalado', () => {
  assert.equal(appState(app(), undefined), 'install');
  assert.equal(appState(app(), { versionName: '0.1.3', versionCode: 3 }), 'update');
  assert.equal(appState(app(), { versionName: '0.1.5', versionCode: 5 }), 'current');
  assert.equal(appState(app(), { versionName: '0.1.6', versionCode: 6 }), 'newer');
  assert.equal(appState(app(), { versionName: '0.0.0-dev', versionCode: 1 }), 'dev');
});

test('catálogo: descarta lo inválido y los íconos que no son imágenes', () => {
  assert.equal(normalizeCatalog({ owner: 'otra', apps: [] }), null);
  const catalog = normalizeCatalog({
    owner: 'mmunozpatino',
    apps: [
      { ...app(), apk: { size: 10 }, icon: 'data:image/png;base64,AAAA' },
      { ...app({ repo: 'lp-y' }), apk: { size: 1 }, icon: 'javascript:alert(1)' },
      { repo: 'roto' },
    ],
  });
  assert.equal(catalog.apps.length, 2);
  assert.equal(catalog.apps[0].icon, 'data:image/png;base64,AAAA');
  assert.equal(catalog.apps[0].size, 10);
  assert.equal(catalog.apps[1].icon, null);
});

test('orden: primero las actualizaciones, después las instaladas', () => {
  const apps = [app({ repo: 'a', name: 'A', packageId: 'a.a', key: 'a.a' }), app({ repo: 'b', name: 'B', packageId: 'b.b', key: 'b.b' }), app({ repo: 'c', name: 'C', packageId: 'c.c', key: 'c.c' })];
  const installed = { 'c.c': { versionName: '0.1.1', versionCode: 1 }, 'b.b': { versionName: '0.1.5', versionCode: 5 } };
  assert.deepEqual(sortApps(apps, installed).map((a) => a.repo), ['c', 'b', 'a']);
});

test('novedades de la release', () => {
  assert.deepEqual(parseNotes('- Uno\n\n  Explicación\n  larga\n\n- Dos\n'), [
    { title: 'Uno', body: 'Explicación larga' },
    { title: 'Dos', body: '' },
  ]);
  assert.deepEqual(parseNotes('Texto suelto'), [{ title: '', body: 'Texto suelto' }]);
  assert.deepEqual(parseNotes(''), []);
});

test('versiones y tamaños', () => {
  assert.ok(isNewer('v0.1.10', '0.1.9'));
  assert.ok(!isNewer('0.1.9', '0.1.9'));
  assert.equal(formatSize(3102661), '3 MB');
  assert.equal(formatSize(40863191), '39 MB');
  assert.equal(formatSize(2048), '2 KB');
});

test('catálogo de Windows', () => {
  const raw = {
    owner: 'mmunozpatino',
    apps: [
      { repo: 'solo-android', name: 'A', packageId: 'ar.a', versionName: '0.1.2', versionCode: 2, apk: { size: 1 } },
      { repo: 'las-dos', name: 'B', packageId: 'ar.b', versionName: '0.1.3', versionCode: 3, apk: { size: 1 }, windows: { version: '0.1.3', size: 9, uninstallKey: '1c6b9afc-5c8c-57dd-aa54-9baa602d6e4e' } },
      { repo: 'clave-mala', windows: { version: '0.1.3', uninstallKey: 'HKCU\\algo' } },
    ],
  };
  const win = normalizeCatalog(raw, 'windows');
  assert.deepEqual(win.apps.map((a) => a.repo), ['las-dos']);
  assert.equal(win.apps[0].size, 9);
  assert.deepEqual(normalizeCatalog(raw).apps.map((a) => a.repo), ['solo-android', 'las-dos']);
  // En Windows se compara la versión (no hay versionCode).
  const app = win.apps[0];
  assert.equal(appState(app, { versionName: '0.1.2' }), 'update');
  assert.equal(appState(app, { versionName: '0.1.3' }), 'current');
  assert.equal(appState(app, { versionName: '0.1.10' }), 'newer');
});

test('lo que encontró el botón de actualizar no vuelve atrás con el catálogo publicado', () => {
  const published = { owner: 'mmunozpatino', apps: [{ repo: 'a', tag: 'v0.1.5' }, { repo: 'b', tag: 'v0.1.2' }] };
  const previous = { owner: 'mmunozpatino', apps: [{ repo: 'a', tag: 'v0.1.6', fresh: true }, { repo: 'b', tag: 'v0.1.1', fresh: true }] };
  assert.deepEqual(keepFresher(published, previous).apps.map((a) => a.tag), ['v0.1.6', 'v0.1.2']);
  assert.equal(keepFresher(published, null), published);
});

test('compartir: el link baja directo el APK de la última versión', () => {
  const base = 'https://github.com/mmunozpatino/lp-x/releases';
  const windows = { name: 'LP-X-Setup.exe', version: '0.1.5' };
  assert.deepEqual(downloadLink({ ...app(), apk: { name: 'LP-X.apk' }, windows }), { url: `${base}/latest/download/LP-X.apk`, system: 'Android' });
  assert.deepEqual(downloadLink({ repo: 'lp-x', windows }), { url: `${base}/latest/download/LP-X-Setup.exe`, system: 'Windows' });
  // Con la versión en el nombre, el archivo cambia en cada una: el link es de esa versión.
  assert.equal(downloadLink({ ...app(), tag: 'v0.1.5', apk: { name: 'LP-X-0.1.5.apk' } }).url, `${base}/download/v0.1.5/LP-X-0.1.5.apk`);
  assert.equal(downloadLink({ ...app(), apk: { name: '../otra.apk' } }), null);
  assert.equal(downloadLink({ ...app(), apk: {} }), null);
  const [listed] = normalizeCatalog({ owner: 'mmunozpatino', apps: [{ ...app(), apk: { name: 'LP-X.apk', size: 1 } }] }).apps;
  assert.equal(shareMessage(listed).url, `${base}/latest/download/LP-X.apk`);
  assert.match(shareMessage(listed).text, /LP X para Android/);
});
