'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

let viewState = {};
let listener = null;

ipcRenderer.on('md-reader:message', (_event, data) => {
  if (typeof listener === 'function') listener(data);
});

contextBridge.exposeInMainWorld('MdReaderHost', Object.freeze({
  isDesktop: true,
  postMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    ipcRenderer.send('md-reader:message', message);
  },
  onMessage(handler) {
    if (typeof handler !== 'function') return;
    listener = handler;
  },
  getState() {
    return { ...viewState };
  },
  setState(next) {
    if (next && typeof next === 'object' && !Array.isArray(next)) {
      viewState = { outlineOpen: Boolean(next.outlineOpen) };
    }
  },
  openDroppedFile(file) {
    if (!(file instanceof File)) return;
    const filePath = webUtils.getPathForFile(file);
    if (typeof filePath === 'string' && filePath.length > 0) {
      ipcRenderer.send('md-reader:open-dropped', filePath);
    }
  },
}));
