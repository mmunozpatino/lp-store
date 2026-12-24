// LP Store para Windows: la misma pantalla que en Android (ui/), con esta parte nativa. Baja el catálogo, sabe qué
// apps hay instaladas y en qué versión (lo que registran sus instaladores en Windows), instala o actualiza bajando
// el instalador y comprobando tamaño y SHA-256, y abre las apps instaladas. Qué bajar lo decide esta parte, nunca la
// pantalla: la pantalla solo dice qué repo.
'use strict';

const { app, BrowserWindow, clipboard, ipcMain, net, protocol, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('./windows-lib.cjs');

const APP_ID = 'ar.lp.store';
const SELF_KEY = lib.electronUninstallKey(APP_ID);
const UI_DIR = path.join(__dirname, '..', 'ui');
const MAX_CATALOG_BYTES = 4 * 1024 * 1024;
/** El instalador de electron-builder: --updated y --force-run para volver a abrir LP Store después de actualizarse. */
const SELF_INSTALLER_ARGS = ['--updated', '/S', '--force-run'];
const INSTALLER_ARGS = ['/S'];

app.setAppUserModelId(APP_ID);
if (!app.requestSingleInstanceLock()) app.quit();

// La pantalla se sirve como lpstore://app/... (no file://): así puede leer sus propios archivos (build-info.json,
// changelog.json) y la política de contenido 'self' funciona igual que en Android.
protocol.registerSchemesAsPrivileged([{ scheme: 'lpstore', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win = null;
let installing = false;

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 420,
    minHeight: 560,
    backgroundColor: '#08090d',
    autoHideMenuBar: true,
    title: 'LP Store',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadURL('lpstore://app/index.html');
  // Los enlaces externos se abren en el navegador, solo si son de GitHub de la dueña.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (lib.allowedUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('lpstore://app/')) event.preventDefault();
  });
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  protocol.handle('lpstore', async (request) => {
    const url = new URL(request.url);
    const file = path.normalize(path.join(UI_DIR, decodeURIComponent(url.pathname)));
    if (url.host !== 'app' || !file.startsWith(UI_DIR + path.sep)) return new Response('', { status: 403 });
    try {
      return await net.fetch(require('node:url').pathToFileURL(file).toString());
    } catch {
      return new Response('', { status: 404 });
    }
  });
  createWindow();
});
app.on('window-all-closed', () => app.quit());

// ---------- Catálogo ----------

async function fetchCatalogText() {
  // Solo en desarrollo (npm run app): LP_STORE_CATALOG=<archivo> usa un catálogo local, por ejemplo el que arma
  // scripts/catalog.mjs antes de publicarlo.
  if (!app.isPackaged && process.env.LP_STORE_CATALOG) {
    const text = fs.readFileSync(process.env.LP_STORE_CATALOG, 'utf8');
    lib.parseCatalog(text);
    return text;
  }
  const response = await fetch(lib.CATALOG_URL, { headers: { 'User-Agent': 'LP-Store' }, cache: 'no-store' });
  if (response.status === 404) throw new Error('Todavía no hay catálogo publicado. Probá en unos minutos.');
  if (!response.ok) throw new Error(`GitHub respondió ${response.status} al buscar el catálogo.`);
  const text = await response.text();
  if (text.length > MAX_CATALOG_BYTES) throw new Error('El catálogo es más grande de lo esperado.');
  lib.parseCatalog(text);
  return text;
}

/** La última release de un repo de la dueña, según la API de GitHub. null si no hay; error si GitHub no responde. */
async function latestRelease(repo) {
  const response = await fetch(`https://api.github.com/repos/${lib.OWNER}/${encodeURIComponent(repo)}/releases/latest`, {
    headers: { 'User-Agent': 'LP-Store', Accept: 'application/vnd.github+json' },
    cache: 'no-store',
  });
  if (response.status === 404) return null;
  if (response.status === 403 || response.status === 429) throw Object.assign(new Error('limit'), { limit: true });
  if (!response.ok) throw new Error(`GitHub respondió ${response.status}`);
  return response.json();
}

/**
 * El catálogo puesto al día preguntándole a GitHub la última versión de cada app (o solo la de `onlyRepo`), sin
 * esperar a que el workflow lo vuelva a armar. La API de GitHub permite 60 consultas por hora: si se agotan, queda el
 * catálogo publicado y se avisa con `limited`.
 */
async function freshCatalog(onlyRepo = null) {
  const catalog = lib.parseCatalog(await fetchCatalogText());
  let limited = false;
  const apps = [];
  for (const app of catalog.apps) {
    if (limited || (onlyRepo && app?.repo !== onlyRepo) || typeof app?.repo !== 'string') {
      apps.push(app);
      continue;
    }
    try {
      apps.push(lib.applyLatestRelease(app, await latestRelease(app.repo)));
    } catch (error) {
      if (error.limit) limited = true;
      apps.push(app);
    }
  }
  return { ...catalog, apps, ...(limited ? { limited: true } : {}) };
}

ipcMain.handle('catalog', async (_event, options) => (options?.fresh ? JSON.stringify(await freshCatalog()) : fetchCatalogText()));

// ---------- Apps instaladas ----------

function regQuery(key) {
  return new Promise((resolve) => {
    execFile('reg', ['query', key], { windowsHide: true }, (error, stdout) => resolve(error ? null : lib.parseRegQuery(stdout)));
  });
}

/** Lo que registró el instalador de la app con esa clave: { DisplayVersion, DisplayIcon, ... } o null. */
async function registryEntry(uninstallKey) {
  for (const key of lib.uninstallRegistryPaths(uninstallKey)) {
    const values = await regQuery(key);
    if (values?.DisplayVersion) return values;
  }
  return null;
}

/**
 * { self, apps: { clave: { versionName, launchable } } } para las claves pedidas que estén instaladas. Sin ícono: el
 * que da Windows para los .exe de Electron suele ser el genérico, así que la pantalla usa el del catálogo.
 */
ipcMain.handle('installed', async (_event, keys) => {
  const apps = {};
  for (const key of Array.isArray(keys) ? keys.slice(0, 200) : []) {
    if (!lib.UUID.test(String(key))) continue;
    const entry = await registryEntry(key);
    if (!entry) continue;
    const exe = lib.exeFromDisplayIcon(entry.DisplayIcon);
    const launchable = Boolean(exe && fs.existsSync(exe));
    apps[key] = { versionName: entry.DisplayVersion, launchable };
  }
  return { self: SELF_KEY, apps };
});

ipcMain.handle('launch', async (_event, key) => {
  const entry = lib.UUID.test(String(key)) ? await registryEntry(key) : null;
  const exe = lib.exeFromDisplayIcon(entry?.DisplayIcon);
  if (!exe || !fs.existsSync(exe)) throw new Error('No se puede abrir esa app.');
  spawn(exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) }).unref();
});

/**
 * "Desinstalar": corre en silencio el desinstalador que registró la app y espera a que desaparezca del registro (el de NSIS
 * se copia a otra carpeta y vuelve enseguida). Solo apps del catálogo, y no LP Store misma.
 */
ipcMain.handle('uninstall', async (_event, repo) => {
  if (installing) throw new Error('Se está instalando una app. Esperá a que termine.');
  installing = true;
  try {
    const { uninstallKey } = lib.windowsApp(lib.parseCatalog(await fetchCatalogText()), String(repo));
    if (uninstallKey === SELF_KEY) throw new Error('LP Store no se puede desinstalar desde acá.');
    const command = lib.uninstallCommand(await registryEntry(uninstallKey));
    if (!command || !fs.existsSync(command.file)) throw new Error('No se encontró el desinstalador. Probá desde la configuración de Windows.');
    await new Promise((resolve, reject) => {
      const child = spawn(command.file, command.args, { windowsHide: true, stdio: 'ignore' });
      child.on('error', reject);
      child.on('exit', resolve);
    });
    for (let i = 0; i < 60; i += 1) {
      if (!(await registryEntry(uninstallKey))) return true;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error('No se pudo desinstalar. Cerrá la app y probá de nuevo.');
  } finally {
    installing = false;
  }
});

ipcMain.handle('open-url', async (_event, url) => {
  if (!lib.allowedUrl(url)) throw new Error('Dirección no permitida');
  await shell.openExternal(url);
});

ipcMain.handle('share', async (_event, target, message) => {
  if (target === 'copy') {
    if (!lib.allowedUrl(message?.url)) throw new Error('Dirección no permitida');
    clipboard.writeText(message.url);
    return;
  }
  await shell.openExternal(lib.shareUrl(target, message));
});

// ---------- Instalar ----------

/** Baja el instalador a `file` comprobando tamaño y huella. Si algo falla, borra el archivo. */
async function download(target, file, onProgress) {
  const response = await fetch(target.url, { headers: { 'User-Agent': 'LP-Store' } });
  if (!response.ok || !response.body) throw new Error(`GitHub respondió ${response.status} al bajar el instalador.`);
  const hash = createHash('sha256');
  const out = fs.createWriteStream(file);
  let received = 0;
  let lastPercent = -1;
  try {
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > target.size) throw new Error('El instalador bajado es más grande de lo esperado.');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
      const percent = Math.floor((received * 100) / target.size);
      if (percent !== lastPercent) {
        lastPercent = percent;
        onProgress({ state: 'progress', received, total: target.size });
      }
    }
    await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
    if (received !== target.size) throw new Error('El instalador se bajó incompleto.');
    if (hash.digest('hex') !== target.sha256) throw new Error('La huella del instalador no coincide: no se instala.');
  } catch (error) {
    out.destroy();
    fs.rmSync(file, { force: true });
    throw error;
  }
}

function runInstaller(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, INSTALLER_ARGS, { windowsHide: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`El instalador terminó con un error (código ${code}).`))));
  });
}

/**
 * "Instalar" / "Actualizar": vuelve a bajar el catálogo, baja el instalador de esa app, lo comprueba y lo corre en
 * silencio. Manda el avance por "install-progress". Si es LP Store misma, lo corre aparte y se cierra: el instalador
 * la vuelve a abrir.
 */
ipcMain.handle('install', async (event, repo) => {
  if (installing) throw new Error('Ya se está instalando otra app. Esperá a que termine.');
  installing = true;
  const send = (data) => {
    if (!event.sender.isDestroyed()) event.sender.send('install-progress', { repo, ...data });
  };
  try {
    const target = lib.windowsApp(await freshCatalog(String(repo)), String(repo));
    const isSelf = target.uninstallKey === SELF_KEY;
    if (isSelf && !app.isPackaged) throw new Error('Esta es una versión de desarrollo: no se actualiza sola.');
    const dir = path.join(app.getPath('temp'), 'lp-store-descargas');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${target.repo}-${target.version}-setup.exe`);
    await download(target, file, send);
    if (isSelf) {
      send({ state: 'restarting' });
      spawn(file, SELF_INSTALLER_ARGS, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      setTimeout(() => app.quit(), 800);
      return { state: 'restarting', version: target.version };
    }
    send({ state: 'installing' });
    await runInstaller(file);
    fs.rmSync(file, { force: true });
    return { state: 'installed', version: target.version };
  } finally {
    installing = false;
  }
});
