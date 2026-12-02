const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("goldenDesktop", {
  bundled: true, platform: process.platform,
  info: () => ipcRenderer.invoke("app:info"),
  setBadge: n => ipcRenderer.send("app:badge", n),
  setTheme: t => ipcRenderer.send("app:theme", t),
  setSetting: (k, v) => ipcRenderer.send("app:setting", k, v),
  flash: () => ipcRenderer.send("app:flash"),
  showWindow: () => ipcRenderer.send("app:show"),
  onFocus: cb => { const f = (_e, v) => cb(!!v); ipcRenderer.on("win:focus", f); return () => ipcRenderer.removeListener("win:focus", f); },
});
