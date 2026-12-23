# LP Store

Un solo lugar para instalar, abrir y actualizar las apps de la usuaria publicadas en GitHub, en Android y en Windows.
La pantalla es una sola, HTML/JS sin compilar en `ui/`; la parte nativa es `android/` (Capacitor 8, celular y tablet)
o `electron/` (Electron, Windows). La pantalla sabe dónde corre (`window.lpStore` = Windows) y muestra solo las apps
que tienen versión para esa plataforma.
Base copiada de LP Exchange (`C:\Develop\lp-cambio`). Diseño en línea con LP Cine Vault: oscuro por defecto,
violeta `#9b5cff` de acento y verde para "al día" (mismos tokens en `ui/styles.css`, con su versión clara).

## Catálogo
- **Lista a mano (`apps.json`):** solo aparecen los repos de `"repos"` (desde 2026-12-09; antes entraba todo repo
  público con APK). Así la usuaria controla qué se publica. Para sumar una app: agregar su repo en un PR. Tiene que
  ser público, de `mmunozpatino`, no archivado, y su última release tiene que traer un `.apk`. Si no, el workflow lo
  avisa en el log y lo saltea. Un `apps.json` con forma inválida hace fallar el workflow (y `npm test`) en vez de
  vaciar la tienda.
- Lo arma `.github/workflows/catalog.yml` con `scripts/catalog.mjs` y lo publica como `catalog.json` en la versión
  `catalogo` del repo (pre-release, no cuenta como "latest"). Corre cada 30 minutos, a mano, al cambiar `apps.json`
  en `main` y después de cada versión de LP Store. Solo lo vuelve a subir si cambió algo. En un PR que toca
  `apps.json` lo arma sin publicarlo, para ver en el log qué apps entrarían. Cambiar solo `apps.json` no saca una
  versión nueva de LP Store (`paths-ignore` en `version.yml`).
- Por app guarda: nombre (el del APK), descripción (la del repo), paquete, `versionName`, `versionCode`, tag,
  novedades (texto de la release), tamaño y SHA-256 del APK (calculados bajando ese APK; si GitHub informa `digest`,
  tiene que coincidir) e ícono. Paquete, versión y nombre salen de `aapt2 dump badging`. Solo baja el APK de las apps
  que cambiaron de versión; las demás se reusan del catálogo anterior.
- **Íconos:** Android acorta los nombres de recursos dentro del APK (`res/BW.xml`), así que salen del código del repo
  en ese tag (`scripts/catalog-lib.mjs`, `resolveIcon`): el ícono adaptable del manifiesto (fondo + frente, cada
  uno color, dibujo vectorial o PNG) armado como SVG, o el PNG clásico. Si la app está instalada, la tienda muestra el
  ícono real que le da Android.
- **Botón de actualizar (y "Buscar actualizaciones"):** además del catálogo publicado, la parte nativa le pregunta a
  la API de GitHub la última release de cada app (`StoreCatalog.fetchFresh` en Android, `freshCatalog` en
  `electron/main.cjs`; misma lógica en `applyLatestRelease` de los dos lados). Si hay una más nueva con su APK y/o
  instalador y la huella (`digest`) informada, la app aparece con esa versión, marcada `fresh`. El versionCode se
  supone igual al último número de la versión (como lo arma el workflow de las apps LP); al instalar se comprueba el
  nombre de versión del APK bajado. Instalar siempre vuelve a consultar esa app. Las revisiones automáticas usan solo
  el catálogo publicado (la API permite 60 consultas por hora por IP; si se agotan, se avisa) y `keepFresher` no
  deja volver atrás lo encontrado por el botón.
- Las tareas programadas de GitHub se pausan si el repo pasa 60 días sin actividad: si el catálogo deja de
  actualizarse, correr "Catálogo" a mano desde Actions (o hacer un push).

## Windows
- Entra al catálogo una app cuya última release trae un instalador `.exe` (el que tiene "setup" en el nombre, o el
  único) **y** cuyo `package.json` en ese tag tiene `build.appId` (Electron + electron-builder, instalador NSIS).
  Los .exe sueltos que no son de una app Electron (por ejemplo `instalar-bot.exe`) no entran.
- En `windows` de cada app: archivo, tamaño, SHA-256 (el `digest` de GitHub), versión (la del tag) y
  `uninstallKey`: la clave con la que el instalador NSIS registra la app en
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\<clave>` (UUID v5 del appId, igual que electron-builder).
  De ahí `electron/main.cjs` lee `DisplayVersion` (versión instalada) y `DisplayIcon` (el .exe, para "Abrir").
- Instalar: la parte nativa vuelve a bajar el catálogo, arma la dirección, baja el .exe, comprueba tamaño y SHA-256 y
  lo corre con `/S`. LP Store misma se actualiza igual pero con `--updated /S --force-run`, cerrándose antes.
- Ícono: el de Android si la app tiene; si no, el PNG de `build.win.icon`/`build.icon` (o `build/icon.png`).
- `npm run app`: la app de Windows en desarrollo. Con `LP_STORE_CATALOG=<archivo>` usa un catálogo local.
  `npm run dist`: instalador en `dist\LP-Store-Setup.exe` (sin firma de código: Windows SmartScreen puede avisar
  la primera vez). En el navegador, `?plataforma=windows` muestra la pantalla de Windows.

## Instalar y actualizar (Android)
- La pantalla no habla con GitHub. `LpStorePlugin.java` + `StoreCatalog.java` bajan el catálogo, informan qué hay
  instalado (`<queries>` de apps del lanzador en el manifiesto; versión, ícono y si se puede abrir) e instalan.
- Para instalar, la pantalla solo dice el repo. La parte nativa vuelve a bajar el catálogo, arma la dirección
  (`github.com/mmunozpatino/<repo>/releases/download/<tag>/<apk>`, todo validado), baja el APK, comprueba tamaño y
  SHA-256, y que paquete y `versionCode` sean los anunciados. Después abre el instalador de Android (siempre pide
  confirmar). Si la app instalada está firmada con otra clave (por ejemplo, una versión de desarrollo), Android no la
  instala encima: hay que desinstalarla.
- Estados (`ui/store.js`, `appState`): sin instalar, actualización (`versionCode` menor), al día, desarrollo
  (`versionName` con "dev") y más nueva que la publicada.

## Compartir (pedido de la usuaria, 2026-12-23)
- En el detalle de cada app, "Compartir" manda el link que baja directo el APK de GitHub (`downloadLink` en `ui/store.js`):
  `releases/latest/download/<apk>`, siempre la última versión. Si el nombre del archivo lleva la versión, el link es de esa versión.
  Una app que es solo de Windows comparte su instalador.
- Android: el menú de compartir del sistema (`share` en `LpStorePlugin.java`). Windows no tiene uno para Electron: un diálogo
  con Copiar link, WhatsApp, Telegram y Correo; la dirección la arma `shareUrl` en `electron/windows-lib.cjs`.

## Desinstalar (pedido de la usuaria, 2026-12-23)
- En el detalle de una app instalada (menos LP Store misma), con un aviso antes: en Android se borran sus datos.
- Android: `uninstall` en `LpStorePlugin.java` abre el cartel del sistema y espera su respuesta. Windows: `electron/main.cjs` corre en
  silencio el desinstalador que registró la app (`uninstallCommand`), solo si es del catálogo, y espera a que salga del registro.
- Con una versión de desarrollo instalada se ofrece "Instalar la publicada" (entra encima si está firmada con la misma clave).

## Desarrollo
- `npm test`: lógica de la tienda (`ui/store.js`) y del catálogo (`scripts/catalog-lib.mjs`).
- `npm run dev`: la pantalla en http://localhost:5174 (`/dev/catalog.json` trae el catálogo publicado; con
  `--catalog <archivo>`, uno local). `?instaladas=ar.lp.exchange:3,ar.lp.mediacenter:21` simula apps instaladas.
- Catálogo local: `GH_TOKEN=$(gh auth token) node scripts/catalog.mjs --owner mmunozpatino --aapt2 <aapt2.exe> --out dist/catalog.json`
  (aapt2 en `%LOCALAPPDATA%\Android\Sdk\build-tools\<versión>\`).
- `npm run apk`: APK en `dist\LP Store.apk`. **Gradle solo corre desde una pestaña del panel Terminal** (en la
  consola aislada falla con "Unable to establish loopback connection").
- "Atrás" de Android: cada diálogo agrega un paso al historial y `MainActivity` hace `goBack()` si se puede.

## Versiones y actualizaciones de LP Store
Igual que las demás apps (ver CLAUDE.md global): cada push a `main` corre `.github/workflows/version.yml` (tests,
APK firmado e instalador de Windows, release `v0.1.<corrida>` con `LP-Store.apk` y `LP-Store-Setup.exe`). `scripts/build-info.mjs` escribe `ui/build-info.json` y
`ui/changelog.json` (no se commitean; sin ellos la app es de desarrollo y no se ofrece actualizarse).
- LP Store se actualiza con el mismo catálogo: aparece en su propia lista ("Esta app"), avisa con un diálogo una vez
  por versión, y Ajustes tiene "Buscar actualizaciones", "Actualizar ahora", las novedades de la versión instalada y
  "Ver versiones anteriores en GitHub". Después de actualizarse muestra sus novedades una vez.
- **Novedades = mensajes de commit**, públicos y leídos en la app: en español, entendibles, sin datos personales.
- **Firma:** `~/.lp-store-firma` (`lp-release.jks`, `clave.txt`), fuera del repo; en GitHub, secretos
  `ANDROID_KEYSTORE_BASE64` y `ANDROID_KEYSTORE_PASSWORD`. Si se pierde, hay que desinstalar en cada dispositivo.
