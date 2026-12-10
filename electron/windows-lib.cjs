// Lógica de LP Store para Windows sin Electron ni red (la prueban los tests): validar una app del catálogo, leer lo
// que informa el registro de Windows y comparar versiones.
'use strict';

const { createHash } = require('node:crypto');

const OWNER = 'mmunozpatino';
const CATALOG_URL = `https://github.com/${OWNER}/lp-store/releases/download/catalogo/catalog.json`;
/** Los instaladores de hoy pesan unos 120 MB; más que esto no es nuestro. */
const MAX_BYTES = 600 * 1024 * 1024;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const EXE_NAME = /^[A-Za-z0-9._ -]{1,120}\.exe$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION = /^\d+\.\d+\.\d+$/;

/** El catálogo publicado (texto JSON), comprobando que sea uno. */
function parseCatalog(text) {
  const catalog = JSON.parse(text);
  if (!catalog || catalog.owner !== OWNER || !Array.isArray(catalog.apps)) throw new Error('El catálogo publicado no es el esperado.');
  return catalog;
}

/**
 * Lo que hace falta para instalar la app de `repo` en Windows, validado. La dirección del instalador se arma acá
 * (dueña fija, repo, tag y nombre del archivo), nunca se toma del catálogo tal cual.
 */
function windowsApp(catalog, repo) {
  const app = catalog.apps.find((entry) => entry && entry.repo === repo);
  if (!app) throw new Error('Esa app ya no está en el catálogo.');
  const win = app.windows;
  if (!win) throw new Error('Esa app no tiene versión para Windows.');
  if (!NAME.test(app.repo) || !NAME.test(String(app.tag))) throw new Error('El catálogo trae datos inválidos.');
  if (!EXE_NAME.test(String(win.name))) throw new Error('El catálogo trae un instalador inválido.');
  if (!SHA256.test(String(win.sha256))) throw new Error('No se informa la huella del instalador: no se puede comprobar.');
  if (!Number.isInteger(win.size) || win.size <= 0 || win.size > MAX_BYTES) throw new Error('El tamaño del instalador no es el esperado.');
  if (!UUID.test(String(win.uninstallKey))) throw new Error('El catálogo trae datos inválidos.');
  if (!VERSION.test(String(win.version))) throw new Error('El catálogo no informa la versión.');
  return {
    repo: app.repo,
    name: typeof app.name === 'string' ? app.name : app.repo,
    version: win.version,
    url: `https://github.com/${OWNER}/${app.repo}/releases/download/${app.tag}/${encodeURIComponent(win.name)}`,
    sha256: win.sha256,
    size: win.size,
    uninstallKey: win.uninstallKey,
  };
}

/** Salida de `reg query <clave>` -> { DisplayVersion, DisplayIcon, ... } (solo los valores de texto). */
function parseRegQuery(output) {
  const values = {};
  for (const line of String(output ?? '').split(/\r?\n/)) {
    const match = /^\s{2,}(\S[^\t]*?)\s{2,}(REG_SZ|REG_EXPAND_SZ)\s{2,}(.*)$/.exec(line);
    if (match) values[match[1]] = match[3].trim();
  }
  return values;
}

/** DisplayIcon ("C:\...\App.exe,0" o entre comillas) -> la ruta del .exe. null si no es un .exe. */
function exeFromDisplayIcon(value) {
  const path = String(value ?? '').trim().replace(/,\s*-?\d+$/, '').replace(/^"(.*)"$/, '$1');
  return /\.exe$/i.test(path) ? path : null;
}

/** Las claves del registro donde un instalador NSIS deja la app: primero la del usuario, después la de la máquina. */
function uninstallRegistryPaths(key) {
  if (!UUID.test(String(key))) return [];
  const tail = `Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${key}`;
  return [`HKCU\\${tail}`, `HKLM\\${tail}`, `HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${key}`];
}

/** Clave con la que el instalador NSIS de electron-builder registra la app: un UUID v5 del appId. */
function electronUninstallKey(appId) {
  const namespace = Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex');
  const hash = createHash('sha1').update(Buffer.concat([namespace, Buffer.from(appId, 'utf8')])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function allowedUrl(url) {
  return typeof url === 'string' && url.startsWith(`https://github.com/${OWNER}/`);
}

module.exports = {
  OWNER,
  CATALOG_URL,
  MAX_BYTES,
  UUID,
  parseCatalog,
  windowsApp,
  parseRegQuery,
  exeFromDisplayIcon,
  uninstallRegistryPaths,
  electronUninstallKey,
  allowedUrl,
};
