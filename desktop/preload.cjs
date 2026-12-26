'use strict';

// 预加载脚本：向页面暴露只读运行环境（离线/在线、局域网角色、在线服务器地址、本地 wsBase），
// 以及白名单化的「主菜单 / 局域网大厅」动作。不开放任何 Node 文件或任意进程能力。
const { contextBridge, ipcRenderer } = require('electron');

let info = {
  standalone: true,
  mode: 'offline',
  runtime: null,
  platform: process.platform,
  versions: {},
};
try {
  let runtime = null;
  try {
    runtime = ipcRenderer.sendSync('hexrush:runtime');
  } catch (e) {
    runtime = null;
  }
  const mode = runtime && runtime.mode === 'online' ? 'online' : 'offline';
  info = {
    standalone: true,
    mode,
    runtime: runtime && typeof runtime === 'object' ? Object.freeze({ ...runtime }) : null,
    platform: process.platform,
    versions: {
      electron: process.versions.electron || '',
      chrome: process.versions.chrome || '',
    },
  };
} catch (e) { /* 保持最小标记 */ }

// v0.4.0 统一主菜单：仅暴露固定 IPC 通道，参数只传主机 ID / 6 位房间码，由主进程再次校验。
const lanLauncher = Object.freeze({
  state: () => ipcRenderer.invoke('hexrush:hub:state'),
  listHosts: () => ipcRenderer.invoke('hexrush:hub:hosts'),
  playSolo: () => ipcRenderer.invoke('hexrush:hub:solo'),
  hostLan: () => ipcRenderer.invoke('hexrush:hub:host'),
  joinLan: (hostId) => ipcRenderer.invoke('hexrush:hub:join', String(hostId || '')),
  backToHub: () => ipcRenderer.invoke('hexrush:hub:back'),
});

info.lanLauncher = lanLauncher;
// 单人游戏大厅页的「局域网联机」按钮：回到统一主菜单并恢复离线运行时。
info.openHub = () => lanLauncher.backToHub();
// 联机大厅页把当前房间码告诉主进程，由房主 UDP Beacon 带给局域网里的其它玩家。
info.reportLanRoom = (code) => ipcRenderer.send('hexrush:lan:room', String(code || ''));

contextBridge.exposeInMainWorld('hexrushDesktop', Object.freeze(info));
