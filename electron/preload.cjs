// Lo único que la pantalla puede pedirle a la parte nativa de Windows (electron/main.cjs).
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lpStore', {
  platform: 'windows',
  /** El catálogo (texto JSON). Con { fresh: true }, puesto al día preguntándole a GitHub por cada app. */
  catalog: (options) => ipcRenderer.invoke('catalog', { fresh: Boolean(options?.fresh) }),
  installed: (keys) => ipcRenderer.invoke('installed', keys),
  launch: (key) => ipcRenderer.invoke('launch', key),
  openUrl: (url) => ipcRenderer.invoke('open-url', url),
  /** Compartir un link: target es 'copy', 'whatsapp', 'telegram' o 'mail'; message, { title, text, url }. */
  share: (target, message) => ipcRenderer.invoke('share', target, message),
  /** Desinstala la app de `repo`. Responde true cuando ya no está. */
  uninstall: (repo) => ipcRenderer.invoke('uninstall', repo),
  /** Instala la app de `repo`. onProgress recibe { state: 'progress' | 'installing' | 'restarting', ... }. */
  install: async (repo, onProgress) => {
    const listener = (_event, data) => {
      if (data?.repo === repo) onProgress?.(data);
    };
    ipcRenderer.on('install-progress', listener);
    try {
      return await ipcRenderer.invoke('install', repo);
    } finally {
      ipcRenderer.removeListener('install-progress', listener);
    }
  },
});
