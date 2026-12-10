// Мост страницы в Electron: тот же вызов, что в WKWebView (mac/src/OfficeWindow.swift) —
// window.webkit.messageHandlers.office.postMessage({type:'openChat', args:{hostSessionId}}). Больше страница ничего не получает.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('webkit', {
  messageHandlers: {
    office: {
      postMessage: (msg) => {
        try { ipcRenderer.send('office', JSON.parse(JSON.stringify(msg))); } catch { /* не JSON — молча мимо */ }
      },
    },
  },
});
