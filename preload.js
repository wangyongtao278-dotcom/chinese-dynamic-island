const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('heqiAPI', {
  getInitData: () => ipcRenderer.invoke('get-init-data'),
  getRecentFiles: () => ipcRenderer.invoke('get-recent-files'),
  saveStore: (data) => ipcRenderer.invoke('save-store', data),
  syncUiState: (patch) => ipcRenderer.send('sync-ui-state', patch),
  setIgnoreMouse: (ignore) => ipcRenderer.send('set-ignore-mouse', ignore),
  setDockPos: (patch) => ipcRenderer.invoke('set-dock-pos', patch),
  setPrivacy: (enabled) => ipcRenderer.invoke('set-privacy', enabled),
  setAutoHideFull: (enabled) => ipcRenderer.invoke('set-auto-hide-full', enabled),
  mediaControl: (action) => ipcRenderer.invoke('media-control', action),
  playOrStartMusic: (hasSession) => ipcRenderer.invoke('play-or-start-music', hasSession),
  openMusicApp: () => ipcRenderer.invoke('open-music-app'),
  setWallpaper: () => ipcRenderer.invoke('set-wallpaper'),
  openPath: (targetPath) => ipcRenderer.invoke('open-path', targetPath),
  showInFolder: (targetPath) => ipcRenderer.invoke('show-in-folder', targetPath),
  openScreenshot: () => ipcRenderer.invoke('open-screenshot'),
  appendIdea: (text) => ipcRenderer.invoke('append-idea', text),
  cleanDesktop: () => ipcRenderer.invoke('clean-desktop'),
  pickItem: (mode) => ipcRenderer.invoke('pick-item', mode),
  startDragOut: (filePath) => ipcRenderer.send('start-drag-out', filePath),
  getDroppedFilePath: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return file.path || ''; }
  },
  onCmdSetMode: (cb) => ipcRenderer.on('cmd-set-mode', (_e, mode) => cb(mode)),
  onCmdToggleExpand: (cb) => ipcRenderer.on('cmd-toggle-expand', () => cb()),
  onCmdFullSuppress: (cb) => ipcRenderer.on('cmd-full-suppress', (_e, hidden) => cb(hidden)),
  onCmdMediaUpdate: (cb) => ipcRenderer.on('cmd-media-update', (_e, info) => cb(info)),
  onCmdLyricsUpdate: (cb) => ipcRenderer.on('cmd-lyrics-update', (_e, payload) => cb(payload))
});
