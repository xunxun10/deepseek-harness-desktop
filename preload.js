// 在窗口与后台(主进程)之间传递数据, 参考 snippet-note 的 preload.js
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    // 前台调后台接口(send 单向)
    CallSys: (msg) => ipcRenderer.send('send-to-bgsys', msg),

    // 后台调前台接口
    OnBgErrorMsg: (callback) => ipcRenderer.on('error-on-bg', callback),
    OnSysCall: (callback) => ipcRenderer.on('send-to-web', callback),
    OnServerStatus: (callback) => ipcRenderer.on('server-status', callback),
    OnServerLog: (callback) => ipcRenderer.on('server-log', callback),
    OnServerLogs: (callback) => ipcRenderer.on('server-logs', callback),
});
