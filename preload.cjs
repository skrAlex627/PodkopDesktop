const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('podkopDesktop', {
  profile: () => ipcRenderer.invoke('podkop:profile'),
  login: input => ipcRenderer.invoke('podkop:login', input),
  sections: () => ipcRenderer.invoke('podkop:sections'),
  changeSection: input => ipcRenderer.invoke('podkop:change-section', input),
  diagnostics: () => ipcRenderer.invoke('podkop:diagnostics'),
  settings: () => ipcRenderer.invoke('podkop:settings'),
  saveSettings: input => ipcRenderer.invoke('podkop:save-settings', input),
  routerOverview: () => ipcRenderer.invoke('podkop:router-overview'),
  wireless: () => ipcRenderer.invoke('podkop:wireless'),
  saveWireless: input => ipcRenderer.invoke('podkop:save-wireless', input),
  latency: name => ipcRenderer.invoke('podkop:latency', name),
  logout: () => ipcRenderer.invoke('podkop:logout'),
  forget: () => ipcRenderer.invoke('podkop:forget')
});
