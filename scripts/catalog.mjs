// Arma catalog.json: las apps que muestra LP Store, que son las de apps.json. Corre en el workflow "Catálogo" (cada
// media hora, al cambiar apps.json y después de cada versión de LP Store), con el token del workflow, que tiene un
// límite de consultas mucho más alto que el de cada celular. Solo baja el APK de las apps que cambiaron de versión
// desde el catálogo anterior.
//
// node scripts/catalog.mjs --owner <usuario> --aapt2 <ruta> --out catalog.json [--previous anterior.json] [--apps apps.json]
//
// Si el catálogo cambió (sin contar la fecha), escribe changed=true en $GITHUB_OUTPUT.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_ICON_CHARS,
  apkAsset,
  buildCatalog,
  buildEntry,
  catalogChanged,
  electronInfo,
  parseAppList,
  parseBadging,
  resolveElectronIcon,
  resolveIcon,
  sameRelease,
  usableRepo,
  windowsAsset,
} from './catalog-lib.mjs';

function arg(name) {
  const index = process.argv.indexOf('--' + name);
  return index === -1 ? null : process.argv[index + 1];
}

const owner = arg('owner');
const aapt2 = arg('aapt2');
const out = arg('out');
const previousFile = arg('previous');
const appsFile = arg('apps') ?? new URL('../apps.json', import.meta.url);
if (!owner || !aapt2 || !out) {
  console.error('Uso: node scripts/catalog.mjs --owner <usuario> --aapt2 <ruta> --out catalog.json [--previous anterior.json]');
  process.exit(1);
}

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const headers = { 'User-Agent': 'LP-Store-Catalog', Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };

async function api(url, { allow404 = false, raw = false } = {}) {
  const response = await fetch(url.startsWith('http') ? url : `https://api.github.com${url}`, {
    headers: raw ? { ...headers, Accept: 'application/vnd.github.raw' } : headers,
  });
  if (allow404 && response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub respondió ${response.status} a ${url}`);
  return raw ? Buffer.from(await response.arrayBuffer()) : response.json();
}

/** Los repos de apps.json que existen y son públicos. Los que no, se avisan y se saltean. */
async function listedRepos() {
  const repos = [];
  for (const name of parseAppList(readFileSync(appsFile, 'utf8'))) {
    const repo = await api(`/repos/${owner}/${name}`, { allow404: true });
    if (!usableRepo(repo)) {
      console.warn(`${name}: no existe, no es público o está archivado; no se muestra.`);
      continue;
    }
    repos.push(repo);
  }
  return repos;
}

/** Baja el APK, calcula su huella y lee paquete, versión y nombre con aapt2. */
async function inspectApk(asset) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lp-store-'));
  try {
    const response = await fetch(asset.browser_download_url, { headers: { 'User-Agent': headers['User-Agent'] } });
    if (!response.ok) throw new Error(`No se pudo bajar ${asset.name}: ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== asset.size) throw new Error(`${asset.name} se bajó incompleto.`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // Si GitHub informa la huella, tiene que coincidir con lo bajado.
    const digest = /^sha256:([a-f0-9]{64})$/.exec(asset.digest ?? '')?.[1];
    if (digest && digest !== sha256) throw new Error(`La huella de ${asset.name} no coincide con la de GitHub.`);
    const file = path.join(dir, 'app.apk');
    writeFileSync(file, bytes);
    const badging = execFileSync(aapt2, ['dump', 'badging', file], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return { ...parseBadging(badging), sha256 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Los archivos del repo en la versión publicada: { paths, read(path) }. */
async function repoFiles(repo, tag) {
  const tree = await api(`/repos/${owner}/${repo}/git/trees/${encodeURIComponent(tag)}?recursive=1`, { allow404: true });
  const paths = (tree?.tree ?? []).filter((item) => item.type === 'blob').map((item) => item.path).filter((p) => !p.includes('node_modules/'));
  const read = (file) => api(`/repos/${owner}/${repo}/contents/${file.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(tag)}`, { allow404: true, raw: true });
  return { paths, read };
}

/** Huella del instalador de Windows: la que informa GitHub o, si no la informa, bajándolo. */
async function exeSha256(asset) {
  const digest = /^sha256:([a-f0-9]{64})$/.exec(asset.digest ?? '')?.[1];
  if (digest) return digest;
  const response = await fetch(asset.browser_download_url, { headers: { 'User-Agent': headers['User-Agent'] } });
  if (!response.ok) throw new Error(`No se pudo bajar ${asset.name}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== asset.size) throw new Error(`${asset.name} se bajó incompleto.`);
  return createHash('sha256').update(bytes).digest('hex');
}

const previous = previousFile && existsSync(previousFile) ? JSON.parse(readFileSync(previousFile, 'utf8')) : null;
const previousApps = new Map((previous?.apps ?? []).map((app) => [app.repo, app]));

const apps = [];
for (const repo of await listedRepos()) {
  const release = await api(`/repos/${owner}/${repo.name}/releases/latest`, { allow404: true });
  const apkAssetFound = apkAsset(release);
  let exeAsset = windowsAsset(release);
  if (!apkAssetFound && !exeAsset) {
    console.warn(`${repo.name}: su última versión no trae un APK ni un instalador de Windows; no se muestra.`);
    continue;
  }
  const old = previousApps.get(repo.name);
  try {
    const { paths, read } = await repoFiles(repo.name, release.tag_name);
    // El instalador de Windows solo sirve si es de una app Electron (electron-builder): así se sabe con qué clave
    // queda registrada al instalarse.
    const pkgFile = paths.includes('package.json') ? await read('package.json') : null;
    const electron = pkgFile ? electronInfo(pkgFile.toString('utf8')) : null;
    if (exeAsset && !electron) {
      console.warn(`${repo.name}: ${exeAsset.name} no es de una app Electron (sin build.appId en package.json); solo se muestra en Android.`);
      exeAsset = null;
      if (!apkAssetFound) continue;
    }
    if (sameRelease(old, repo, release, { apkAsset: apkAssetFound, exeAsset })) {
      // Misma versión: se reusa todo lo calculado, pero la descripción y las novedades pueden haber cambiado.
      apps.push({ ...old, description: repo.description ?? '', notes: String(release.body ?? '').trim() });
      console.log(`${repo.name}: ${release.tag_name} (sin cambios)`);
      continue;
    }
    const apk = apkAssetFound ? await inspectApk(apkAssetFound) : null;
    const windows = exeAsset ? { ...electron, sha256: await exeSha256(exeAsset) } : null;
    let icon = null;
    try {
      icon = await resolveIcon({ paths, read });
      if (!icon && electron) icon = await resolveElectronIcon({ paths, read, iconPath: electron.iconPath });
      if (icon && icon.length > MAX_ICON_CHARS) icon = null;
    } catch (error) {
      console.warn(`${repo.name}: sin ícono (${error.message})`);
    }
    apps.push(buildEntry({ repo, release, apkAsset: apkAssetFound, apk, exeAsset, windows, icon }));
    const parts = [apk ? `Android ${apk.packageId} ${apk.versionName} (${apk.versionCode})` : null, windows ? `Windows ${windows.appId}` : null].filter(Boolean);
    console.log(`${repo.name}: ${release.tag_name} -> ${parts.join(', ')}${icon ? '' : ', sin ícono'}`);
  } catch (error) {
    // Una app con problemas no frena a las demás; si estaba en el catálogo anterior, queda como estaba.
    console.warn(`${repo.name}: ${error.message}`);
    if (old) apps.push(old);
  }
}

const catalog = buildCatalog(owner, apps);
const changed = catalogChanged(previous, catalog);
writeFileSync(out, JSON.stringify(catalog) + '\n');
console.log(`${apps.length} apps. ${changed ? 'Catálogo nuevo.' : 'Sin cambios.'}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
