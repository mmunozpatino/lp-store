// Lógica de la tienda, sin pantalla ni parte nativa (la prueban los tests).

export const OWNER = 'mmunozpatino';
export const STORE_REPO = 'lp-store';
export const RELEASES_PAGE = `https://github.com/${OWNER}/${STORE_REPO}/releases`;
export const releasesPageOf = (repo) => `https://github.com/${OWNER}/${repo}/releases`;

/** "v0.1.12" -> [0, 1, 12]. null si no es una versión. */
export function versionParts(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(text ?? '').trim());
  return match ? match.slice(1).map(Number) : null;
}

/** Si `candidate` es más nueva que `current`. */
export function isNewer(candidate, current) {
  const [a, b] = [versionParts(candidate), versionParts(current)];
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * El catálogo publicado (`raw`), pero conservando las apps que el botón de actualizar ya encontró en GitHub más
 * nuevas (`previous`, marcadas "fresh"): el catálogo publicado se vuelve a armar cada 30 minutos y, mientras tanto,
 * no tiene que volver atrás.
 */
export function keepFresher(raw, previous) {
  if (!raw || !Array.isArray(raw.apps) || !Array.isArray(previous?.apps)) return raw;
  const fresh = new Map(previous.apps.filter((app) => app?.fresh && typeof app.repo === 'string').map((app) => [app.repo, app]));
  if (!fresh.size) return raw;
  return { ...raw, apps: raw.apps.map((app) => (fresh.has(app?.repo) && isNewer(fresh.get(app.repo).tag, app.tag) ? fresh.get(app.repo) : app)) };
}

const FILE = /^[A-Za-z0-9._-]{1,120}\.(apk|exe)$/i;
const TAG = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * El link que baja directo el archivo de una app desde GitHub: { url, system }. El APK o, si la app es solo de Windows, su
 * instalador. Apunta siempre a la última versión, así no se vence; solo si el archivo lleva la versión en el nombre
 * (cambia con cada una), a esa versión. null si el catálogo no trae un archivo válido.
 */
export function downloadLink(app) {
  const file = app?.apk?.name ?? app?.windows?.name;
  if (!FILE.test(String(file)) || !TAG.test(String(app.repo))) return null;
  const versioned = [app.versionName, app.windows?.version].some((version) => version && file.includes(version));
  if (versioned && !TAG.test(String(app.tag))) return null;
  const folder = versioned ? `download/${app.tag}` : 'latest/download';
  return { url: `${releasesPageOf(app.repo)}/${folder}/${file}`, system: /\.apk$/i.test(file) ? 'Android' : 'Windows' };
}

/** Lo que se manda al compartir una app: { title, text, url }. El link va aparte: cada destino lo agrega a su manera. */
export function shareMessage(app) {
  return { title: app.name, text: `Te comparto ${app.name} para ${app.link.system}. Se baja directo de este link:`, url: app.link.url };
}

const text = (value, max = 2000) => (typeof value === 'string' ? value.slice(0, max) : '');

const ICON = /^data:image\/(png|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * El catálogo para una plataforma ("android" o "windows"), solo con lo que se muestra y con tipos seguros (viene de
 * afuera). Quedan solo las apps que tienen versión para esa plataforma. `key` es lo que identifica a la app instalada:
 * el paquete en Android y la clave del registro en Windows. Los íconos solo se aceptan como imágenes en data URI.
 */
export function normalizeCatalog(raw, platform = 'android') {
  if (!raw || raw.owner !== OWNER || !Array.isArray(raw.apps)) return null;
  const common = (app) => ({
    repo: text(app.repo, 100),
    name: text(app.name, 100) || app.repo,
    description: text(app.description, 400),
    publishedAt: text(app.publishedAt, 40),
    notes: text(app.notes, 20000),
    link: downloadLink(app),
    icon: typeof app.icon === 'string' && ICON.test(app.icon) ? app.icon : null,
  });
  const apps = raw.apps
    .filter((app) => app && typeof app.repo === 'string')
    .map((app) => {
      if (platform === 'windows') {
        const win = app.windows;
        if (!win || typeof win.uninstallKey !== 'string' || !UUID.test(win.uninstallKey) || !versionParts(win.version)) return null;
        return { ...common(app), key: win.uninstallKey, versionName: win.version, versionCode: null, size: Number.isFinite(win.size) ? win.size : 0 };
      }
      if (typeof app.packageId !== 'string' || !Number.isFinite(app.versionCode) || !app.apk) return null;
      return {
        ...common(app),
        key: text(app.packageId, 200),
        packageId: text(app.packageId, 200),
        versionName: text(app.versionName, 40),
        versionCode: app.versionCode,
        size: Number.isFinite(app.apk?.size) ? app.apk.size : 0,
      };
    })
    .filter(Boolean);
  return { generatedAt: text(raw.generatedAt, 40), apps };
}

/**
 * Qué se puede hacer con una app: "install" (no está), "update" (hay una más nueva), "current" (al día),
 * "dev" (versión de desarrollo, que no se puede actualizar encima) o "newer" (tiene una más nueva que la publicada).
 * En Android se compara el versionCode; en Windows, la versión.
 */
export function appState(app, installed) {
  if (!installed) return 'install';
  if (String(installed.versionName ?? '').includes('dev')) return 'dev';
  if (Number.isFinite(installed.versionCode) && Number.isFinite(app.versionCode)) {
    if (installed.versionCode < app.versionCode) return 'update';
    if (installed.versionCode > app.versionCode) return 'newer';
    return 'current';
  }
  if (isNewer(app.versionName, installed.versionName)) return 'update';
  if (isNewer(installed.versionName, app.versionName)) return 'newer';
  return 'current';
}

/** "4,1 MB" */
export function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / 1024 / 1024;
  return `${mb.toLocaleString('es-AR', { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

/** "19 nov 2026" */
export function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const month = date.toLocaleDateString('es-AR', { month: 'short' }).replace('.', '');
  return `${date.getDate()} ${month} ${date.getFullYear()}`;
}

/**
 * Novedades de una release de GitHub ("- Título" con la explicación con sangría debajo) como [{ title, body }].
 * Si el texto no tiene ese formato, queda todo como un solo cambio sin título.
 */
export function parseNotes(notes) {
  const source = String(notes ?? '').replace(/\r\n/g, '\n').trim();
  if (!source) return [];
  if (!/^- /m.test(source)) return [{ title: '', body: source }];
  const changes = [];
  for (const line of source.split('\n')) {
    if (line.startsWith('- ')) changes.push({ title: line.slice(2).trim(), body: '' });
    else if (changes.length && line.trim()) changes.at(-1).body += (changes.at(-1).body ? ' ' : '') + line.trim();
    else if (changes.length && !line.trim() && changes.at(-1).body) changes.at(-1).body += '\n';
  }
  return changes.map(({ title, body }) => ({ title, body: body.replace(/ ?\n ?/g, '\n').trim() }));
}

/** Orden de la lista: primero las que tienen actualización, después las instaladas y al final las demás. */
export function sortApps(apps, installedMap) {
  const rank = { update: 0, current: 1, newer: 1, dev: 1, install: 2 };
  return [...apps].sort((a, b) => {
    const diff = rank[appState(a, installedMap[a.key])] - rank[appState(b, installedMap[b.key])];
    return diff || a.name.localeCompare(b.name, 'es', { sensitivity: 'base' });
  });
}
