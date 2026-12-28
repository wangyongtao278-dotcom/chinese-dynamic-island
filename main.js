const { app, BrowserWindow, ipcMain, screen, globalShortcut, shell, dialog, Tray, Menu, nativeImage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

// 单实例锁
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

// 缓存放进 D 盘项目内部
app.setPath('userData', path.join(__dirname, 'data', 'electron-cache'));

const DATA_DIR = path.join(__dirname, 'data');
const ASSETS_DIR = path.join(__dirname, 'assets');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const DESKTOP_DIR = app.getPath('desktop');
const DOWNLOADS_DIR = app.getPath('downloads');
const IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const TXT_EXTS = new Set(['.txt', '.md']);

let mainWindow = null;
let tray = null;
let watcherProc = null;
let autoHideOnFull = true;
let isSuppressedByFull = false;
let manualRevealUntil = 0;
let hideDelayTimer = null;
let lastIgnoreFlag = null;
let uiState = { mode: 'compact', drawerOpen: false, pinned: false, typing: false };
let cursorTimer = null;
let hoverInsideSince = 0;
let hoverOutsideSince = 0;
let lastTrackKey = '';
const lyricCache = new Map();

function applyIgnoreMouse(ignore) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (lastIgnoreFlag === ignore) return;
  lastIgnoreFlag = ignore;
  if (ignore) mainWindow.setIgnoreMouseEvents(true, { forward: true });
  else mainWindow.setIgnoreMouseEvents(false);
}

// 解析 LRC 歌词为时间轴数组 [{ t: 秒, text: 正文 }]
function parseLrc(lrcText) {
  if (!lrcText) return [];
  const lines = lrcText.split(/\r?\n/);
  const result = [];
  const timeRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const raw of lines) {
    let m;
    const times = [];
    while ((m = timeRe.exec(raw)) !== null) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const ms = m[3] ? parseInt(m[3].padEnd(3, '0'), 10) : 0;
      times.push(min * 60 + sec + ms / 1000);
    }
    const text = raw.replace(timeRe, '').trim();
    if (!text) continue;
    for (const t of times) result.push({ t, text });
  }
  result.sort((a, b) => a.t - b.t);
  return result;
}

function normText(s) {
  return (s || '').toLowerCase().replace(/[\(（\[【].*?[\)）\]】]/g, '').replace(/[\s\-_·.,，。!?！？'"’“”]/g, '');
}

function isSongMatch(candName, candArtist, targetTitle, targetArtist) {
  const cn = normText(candName);
  const tt = normText(targetTitle);
  if (!cn || !tt) return false;
  const titleOk = cn === tt || cn.includes(tt) || tt.includes(cn);
  if (!titleOk) return false;
  if (!targetArtist) return true;
  const ca = normText(candArtist);
  const ta = normText(targetArtist);
  return !ca || ca.includes(ta) || ta.includes(ca);
}

async function httpGetJson(url, headers = {}) {
  const fn = (net && typeof net.fetch === 'function') ? net.fetch : fetch;
  const r = await fn(url, { headers });
  return await r.json();
}

function logLyricDebug(msg) {
  try {
    ensureDirs();
    fs.appendFileSync(path.join(DATA_DIR, 'lyric_debug.log'), `[${new Date().toLocaleTimeString()}] ${msg}\n`, 'utf8');
  } catch {}
}

// 自动拉取当前歌曲的精准 LRC 歌词（严格校验歌名 + 歌手 + 时长吻合，不缓存失败空结果）
async function fetchTrackLyrics(title, artist, durSec = 0) {
  if (!title) return [];
  const durBucket = durSec > 0 ? Math.round(durSec / 5) * 5 : 0;
  const key = `${title}__${artist}__${durBucket}`;
  if (lyricCache.has(key) && lyricCache.get(key).length > 0) return lyricCache.get(key);

  const isDurationCompatible = (candDurSec) => {
    if (!durSec || !candDurSec) return true;
    return Math.abs(candDurSec - durSec) <= 18;
  };

  // 引擎 1：酷狗（优先按时长最接近匹配，严格过滤试听片段错位）
  try {
    const q = encodeURIComponent(artist ? `${title} ${artist}` : title);
    const j = await httpGetJson(`http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${q}&page=1&pagesize=8`);
    const list = (j?.data?.info || []).filter(x =>
      isSongMatch(x.songname, x.singername, title, artist) && isDurationCompatible(x.duration || 0)
    );
    if (list.length) {
      if (durSec > 0) list.sort((a, b) => Math.abs((a.duration || 0) - durSec) - Math.abs((b.duration || 0) - durSec));
      const best = list[0];
      const j2 = await httpGetJson(
        `http://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${encodeURIComponent(best.singername + '-' + best.songname)}&duration=${(best.duration || 0) * 1000}&hash=${best.hash}`
      );
      const cand = (j2?.candidates || []).sort((a, b) => (b.score || 0) - (a.score || 0))[0];
      if (cand) {
        const j3 = await httpGetJson(`http://lyrics.kugou.com/download?ver=1&client=pc&id=${cand.id}&accesskey=${cand.accesskey}&fmt=lrc&charset=utf8`);
        if (j3?.content) {
          const lrcStr = Buffer.from(j3.content, 'base64').toString('utf8');
          const parsed = parseLrc(lrcStr);
          if (parsed.length) {
            lyricCache.set(key, parsed);
            logLyricDebug(`KUGOU HIT: ${title} - ${artist} (dur=${durSec}) -> ${parsed.length} lines`);
            return parsed;
          }
        }
      }
    }
  } catch (e) {
    logLyricDebug(`KUGOU ERR: ${title} -> ${e.message}`);
  }

  // 引擎 2：网易云严格匹配兜底
  try {
    const q = encodeURIComponent(artist ? `${title} ${artist}` : title);
    const j1 = await httpGetJson(`https://music.163.com/api/search/get/web?s=${q}&type=1&limit=8`, {
      'User-Agent': 'Mozilla/5.0'
    });
    const songs = (j1?.result?.songs || []).filter(s =>
      isSongMatch(s.name, s.artists?.[0]?.name || '', title, artist) && isDurationCompatible((s.duration || 0) / 1000)
    );
    if (songs.length) {
      if (durSec > 0) songs.sort((a, b) => Math.abs(((a.duration || 0) / 1000) - durSec) - Math.abs(((b.duration || 0) / 1000) - durSec));
      const j2 = await httpGetJson(`https://music.163.com/api/song/lyric?id=${songs[0].id}&lv=1&tv=-1`, {
        'User-Agent': 'Mozilla/5.0'
      });
      const parsed = parseLrc(j2?.lrc?.lyric || '');
      if (parsed.length) {
        lyricCache.set(key, parsed);
        logLyricDebug(`NETEASE HIT: ${title} - ${artist} (dur=${durSec}) -> ${parsed.length} lines`);
        return parsed;
      }
    }
  } catch (e) {
    logLyricDebug(`NETEASE ERR: ${title} -> ${e.message}`);
  }

  logLyricDebug(`NO MATCH: ${title} - ${artist} (dur=${durSec})`);
  return [];
}

let currentDock = {
  dockPos: 'center',
  displayIndex: 0
};

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(ASSETS_DIR)) fs.mkdirSync(ASSETS_DIR, { recursive: true });
}

function scanDesktopAssets() {
  const folders = [];
  const photos = [];
  const texts = [];
  const seenFolder = new Set();
  const seenPhoto = new Set();
  const seenText = new Set();

  const scanFiles = (dir) => {
    if (!fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        const full = path.join(dir, entry.name);
        if (IMG_EXTS.has(ext) && !seenPhoto.has(full)) {
          seenPhoto.add(full);
          photos.push({ name: entry.name, path: full });
        } else if (TXT_EXTS.has(ext) && !seenText.has(full)) {
          seenText.add(full);
          texts.push({ name: entry.name, path: full });
        }
      }
    } catch {}
  };

  const scanFolders = (dir) => {
    if (!fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(dir, entry.name);
        if (!seenFolder.has(full)) {
          seenFolder.add(full);
          folders.push({ name: entry.name, path: full });
        }
      }
    } catch {}
  };

  scanFolders(DESKTOP_DIR);
  scanFolders(path.join(DESKTOP_DIR, '归档文件夹'));
  scanFiles(DESKTOP_DIR);
  scanFiles(path.join(DESKTOP_DIR, '素材'));
  scanFiles(path.join(DESKTOP_DIR, '文本文档'));
  scanFiles(path.join(DESKTOP_DIR, '归档文件夹', '素材'));
  scanFiles(path.join(DESKTOP_DIR, '归档文件夹', '文本文档'));
  scanFiles(path.join(DESKTOP_DIR, '归档文件夹', '个人照'));

  return { folders, photos, texts };
}

function scanRecentWeekFiles() {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const dirsToScan = [
    DESKTOP_DIR,
    path.join(DESKTOP_DIR, '素材'),
    path.join(DESKTOP_DIR, '文本文档'),
    path.join(DESKTOP_DIR, '视频'),
    path.join(DESKTOP_DIR, '产品所需'),
    path.join(DESKTOP_DIR, '学习内容'),
    path.join(DESKTOP_DIR, '归档文件夹'),
    DOWNLOADS_DIR
  ];

  const archiveDir = path.join(DESKTOP_DIR, '归档文件夹');
  if (fs.existsSync(archiveDir)) {
    try {
      for (const e of fs.readdirSync(archiveDir, { withFileTypes: true })) {
        if (e.isDirectory()) dirsToScan.push(path.join(archiveDir, e.name));
      }
    } catch {}
  }

  const results = [];
  const seen = new Set();

  for (const dir of dirsToScan) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === '.lnk' || ext === '.ini' || ext === '.tmp' || entry.name.startsWith('~$')) continue;
        const fullPath = path.join(dir, entry.name);
        if (seen.has(fullPath)) continue;
        try {
          const stat = fs.statSync(fullPath);
          const ts = Math.max(stat.mtimeMs, stat.birthtimeMs || 0);
          if (ts >= cutoff) {
            seen.add(fullPath);
            results.push({
              name: entry.name,
              path: fullPath,
              mtimeMs: ts,
              source: path.basename(dir),
              isImg: IMG_EXTS.has(ext),
              isTxt: TXT_EXTS.has(ext)
            });
          }
        } catch {}
      }
    } catch {}
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, 60);
}

function loadStore() {
  ensureDirs();
  const { folders: freshFolders, photos: freshPhotos, texts: freshTexts } = scanDesktopAssets();

  if (fs.existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));

      const mergeValid = (saved, fresh) => {
        const valid = (saved || []).filter(x => x.path && fs.existsSync(x.path));
        const set = new Set(valid.map(x => x.path));
        for (const item of fresh) if (!set.has(item.path)) valid.push(item);
        return valid;
      };

      parsed.photos = mergeValid(parsed.photos, freshPhotos);
      parsed.folders = mergeValid(parsed.folders, freshFolders);
      parsed.texts = mergeValid(parsed.texts, freshTexts);

      if (!parsed.photoViewMode) parsed.photoViewMode = 'gallery';
      if (!Array.isArray(parsed.todos)) parsed.todos = [];
      if (typeof parsed.autoHideFull !== 'boolean') parsed.autoHideFull = true;
      return parsed;
    } catch {}
  }

  const initial = {
    theme: 'jade',
    dockPos: 'center',
    displayIndex: 0,
    privacy: true,
    autoHideFull: true,
    photoViewMode: 'gallery',
    todos: [],
    folders: freshFolders,
    photos: freshPhotos,
    texts: freshTexts,
    shelfFiles: []
  };
  fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8');
  return initial;
}

function saveStore(data) {
  ensureDirs();
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), 'utf8');
}

// 固定全画布透明窗口（720 × 540），靠精准鼠标穿透实现 60fps 丝滑弹簧动画，零窗口闪烁硬切！
function updateWindowPosition() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const displays = screen.getAllDisplays();
  const disp = displays[currentDock.displayIndex] || screen.getPrimaryDisplay();
  const area = disp.workArea;

  const w = 720;
  const h = 540;
  let x = area.x + Math.round((area.width - w) / 2);
  if (currentDock.dockPos === 'left') x = area.x + 12;
  else if (currentDock.dockPos === 'right') x = area.x + area.width - w - 12;
  const y = area.y;

  mainWindow.setBounds({ x, y, width: w, height: h }, false);
}

function startFullscreenWatcher() {
  if (watcherProc) return;
  const watcherScript = path.join(__dirname, 'watcher.ps1');

  watcherProc = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', watcherScript, String(process.pid)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  watcherProc.stdout.on('data', (chunk) => {
    const lines = chunk.toString('utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const line of lines) {
      if (!mainWindow || mainWindow.isDestroyed()) continue;

      if (line.startsWith('FG|')) {
        const state = line.slice(3);
        if (!autoHideOnFull) continue;
        if (state === 'FULL') {
          if (Date.now() < manualRevealUntil) continue;
          isSuppressedByFull = true;
          mainWindow.webContents.send('cmd-full-suppress', true);
          applyIgnoreMouse(true);
          clearTimeout(hideDelayTimer);
          hideDelayTimer = setTimeout(() => {
            if (isSuppressedByFull && mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
          }, 300);
        } else if (state === 'NORMAL') {
          clearTimeout(hideDelayTimer);
          isSuppressedByFull = false;
          if (!mainWindow.isVisible()) mainWindow.showInactive();
          mainWindow.setAlwaysOnTop(true, 'screen-saver');
          mainWindow.moveTop();
          updateWindowPosition();
          mainWindow.webContents.send('cmd-full-suppress', false);
        }
      } else if (line.startsWith('MEDIA|')) {
        const parts = line.split('|');
        const info = {
          playing: parts[1] === 'Playing',
          status: parts[1] || 'Stopped',
          title: parts[2] || '',
          artist: parts[3] || '',
          pos: parseFloat(parts[4]) || 0,
          dur: parseFloat(parts[5]) || 0,
          ts: Date.now()
        };
        mainWindow.webContents.send('cmd-media-update', info);

        const trackKey = `${info.title}__${info.artist}`;
        if (info.title && trackKey !== lastTrackKey) {
          lastTrackKey = trackKey;
          fetchTrackLyrics(info.title, info.artist, info.dur).then((lyrics) => {
            if (mainWindow && !mainWindow.isDestroyed() && lastTrackKey === trackKey) {
              mainWindow.webContents.send('cmd-lyrics-update', { trackKey, lyrics });
            }
          });
        }
      }
    }
  });
}

function runPS(script) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, out: '', err: stderr || String(err) });
      else resolve({ ok: true, out: (stdout || '').trim(), err: '' });
    });
  });
}

async function sendMediaKey(action) {
  const vkMap = { playpause: '0xB3', next: '0xB0', prev: '0xB1' };
  const vk = vkMap[action];
  if (!vk) return false;
  const ps = `
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public class MediaKey {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, uint dwExtraInfo);
}
"@
[MediaKey]::keybd_event(${vk}, 0, 0, 0)
[MediaKey]::keybd_event(${vk}, 0, 2, 0)
`;
  const r = await runPS(ps);
  return r.ok;
}

// 通过离屏高精度 Canvas 渲染 2560×1440 宋韵宣纸青松远山壁纸，并一键设为 Windows 桌面壁纸
async function ensureArtWallpaper() {
  ensureDirs();
  const artPath = path.join(ASSETS_DIR, 'heqi_guofeng_wallpaper.jpg');
  const genHtml = path.join(ASSETS_DIR, 'gen_wallpaper.html');

  const offWin = new BrowserWindow({
    width: 1280,
    height: 720,
    show: false,
    webPreferences: { offscreen: true }
  });
  await offWin.loadFile(genHtml);
  const dataUrl = await offWin.webContents.executeJavaScript(`document.getElementById('c').toDataURL('image/jpeg', 0.94)`);
  offWin.destroy();

  const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  fs.writeFileSync(artPath, Buffer.from(base64, 'base64'));
  return artPath;
}

async function setGuofengWallpaper() {
  try {
    // 弹出原生图片选择框，让用户直接挑选自己喜欢的 4K 国风壁纸设为桌面背景
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择一张你喜欢的国风壁纸图片',
      filters: [{ name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'webp'] }],
      properties: ['openFile']
    });
    if (picked.canceled || !picked.filePaths.length) {
      return { ok: false, canceled: true };
    }
    const targetPath = picked.filePaths[0];
    const escaped = targetPath.replace(/'/g, "''");
    const psScript = `
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public class Wallpaper {
  [DllImport("user32.dll", CharSet=CharSet.Auto)]
  public static extern int SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni);
}
"@
[Wallpaper]::SystemParametersInfo(20, 0, '${escaped}', 3) | Out-Null
Write-Output "OK"
`;
    const res = await runPS(psScript);
    return { ok: res.ok && res.out.includes('OK'), path: targetPath };
  } catch (e) {
    return { ok: false, msg: String(e) };
  }
}

function createTray() {
  const iconDataUrl =
    'data:image/svg+xml;base64,' +
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
        <rect x="2" y="2" width="28" height="28" rx="9" fill="#1C382F" stroke="#C8AE78" stroke-width="2"/>
        <circle cx="16" cy="16" r="5" fill="#BC503B"/>
      </svg>`
    ).toString('base64');

  const icon = nativeImage.createFromDataURL(iconDataUrl).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('鹤栖 · 中国风桌面灵动岛');

  const menu = Menu.buildFromTemplate([
    {
      label: '展开首页（创作）',
      click: () => {
        manualRevealUntil = Date.now() + 10000;
        mainWindow?.webContents.send('cmd-full-suppress', false);
        mainWindow?.webContents.send('cmd-set-mode', 'expanded');
      }
    },
    { label: '回到常驻歌词条', click: () => mainWindow?.webContents.send('cmd-set-mode', 'compact') },
    { type: 'separator' },
    {
      label: '极速灵感速记 (Alt+N)',
      click: () => {
        manualRevealUntil = Date.now() + 15000;
        mainWindow?.webContents.send('cmd-full-suppress', false);
        mainWindow?.focus();
        mainWindow?.webContents.send('cmd-set-mode', 'quicknote');
      }
    },
    { type: 'separator' },
    { label: '退出鹤栖灵动岛', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => {
    manualRevealUntil = Date.now() + 10000;
    mainWindow?.webContents.send('cmd-full-suppress', false);
    mainWindow?.webContents.send('cmd-set-mode', 'expanded');
  });
}

function createWindow() {
  const store = loadStore();
  currentDock.dockPos = store.dockPos || 'center';
  currentDock.displayIndex = store.displayIndex || 0;
  autoHideOnFull = store.autoHideFull !== false;

  mainWindow = new BrowserWindow({
    width: 720,
    height: 540,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    maximizable: false,
    minimizable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setContentProtection(store.privacy !== false);
  // 初始开启透明区域精准穿透
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  updateWindowPosition();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  createTray();
  mainWindow.webContents.once('did-finish-load', () => {
    startFullscreenWatcher();
    startCursorTracker();
  });

  globalShortcut.register('Alt+N', () => {
    if (!mainWindow) return;
    clearTimeout(hideDelayTimer);
    isSuppressedByFull = false;
    manualRevealUntil = Date.now() + 25000;
    uiState.mode = 'quicknote';
    if (!mainWindow.isVisible()) mainWindow.show();
    applyIgnoreMouse(false);
    mainWindow.focus();
    mainWindow.webContents.send('cmd-full-suppress', false);
    mainWindow.webContents.send('cmd-set-mode', 'quicknote');
  });
  globalShortcut.register('Alt+Space', () => {
    if (!mainWindow) return;
    clearTimeout(hideDelayTimer);
    isSuppressedByFull = false;
    manualRevealUntil = Date.now() + 15000;
    const nextMode = uiState.mode === 'expanded' ? 'compact' : 'expanded';
    uiState.mode = nextMode;
    if (!mainWindow.isVisible()) mainWindow.show();
    applyIgnoreMouse(false);
    mainWindow.focus();
    mainWindow.webContents.send('cmd-full-suppress', false);
    mainWindow.webContents.send('cmd-set-mode', nextMode);
  });
}

// ==================== IPC ====================
ipcMain.handle('get-init-data', async () => {
  const store = loadStore();
  const displayCount = screen.getAllDisplays().length;
  const recentFiles = scanRecentWeekFiles();
  return { store, displayCount, desktopDir: DESKTOP_DIR, recentFiles };
});

ipcMain.handle('get-recent-files', () => scanRecentWeekFiles());
ipcMain.handle('save-store', (_e, data) => { saveStore(data); return true; });

// 全局真实光标追踪（只看窗口是否可见，绝不因全屏标志死锁，且仅在状态变化时切穿透避免点击抖动）
function startCursorTracker() {
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
    const pt = screen.getCursorScreenPoint();
    const b = mainWindow.getBounds();

    const centerX = b.x + Math.round(b.width / 2);
    let cardW = 580, cardH = 62;
    if (uiState.mode === 'expanded') {
      cardW = 700;
      cardH = uiState.drawerOpen ? 530 : 306;
    } else if (uiState.mode === 'quicknote') {
      cardW = 500;
      cardH = 66;
    }

    const left = centerX - Math.round(cardW / 2) - 10;
    const right = centerX + Math.round(cardW / 2) + 10;
    const top = b.y;
    const bottom = b.y + cardH + 12;

    const inside = pt.x >= left && pt.x <= right && pt.y >= top && pt.y <= bottom;

    if (inside) {
      hoverOutsideSince = 0;
      applyIgnoreMouse(false);
      if (uiState.mode === 'compact') {
        if (!hoverInsideSince) hoverInsideSince = Date.now();
        if (Date.now() - hoverInsideSince >= 90) {
          uiState.mode = 'expanded';
          mainWindow.webContents.send('cmd-set-mode', 'expanded');
        }
      }
    } else {
      hoverInsideSince = 0;
      applyIgnoreMouse(true);
      if (uiState.mode === 'expanded' && !uiState.pinned && !uiState.typing) {
        if (!hoverOutsideSince) hoverOutsideSince = Date.now();
        if (Date.now() - hoverOutsideSince >= 240) {
          uiState.mode = 'compact';
          uiState.drawerOpen = false;
          mainWindow.webContents.send('cmd-set-mode', 'compact');
        }
      }
    }
  }, 80);
}

ipcMain.on('sync-ui-state', (_e, patch) => {
  uiState = { ...uiState, ...patch };
});

ipcMain.on('set-ignore-mouse', (_e, ignore) => {
  applyIgnoreMouse(Boolean(ignore));
});

ipcMain.handle('set-dock-pos', (_e, patch) => {
  currentDock = { ...currentDock, ...patch };
  updateWindowPosition();
  return true;
});

ipcMain.handle('set-privacy', (_e, enabled) => { if (mainWindow) mainWindow.setContentProtection(Boolean(enabled)); return Boolean(enabled); });
ipcMain.handle('set-auto-hide-full', (_e, enabled) => {
  autoHideOnFull = Boolean(enabled);
  if (!autoHideOnFull && mainWindow) mainWindow.webContents.send('cmd-full-suppress', false);
  return autoHideOnFull;
});
function findMusicShortcut() {
  const dirs = [DESKTOP_DIR, 'C:\\Users\\Public\\Desktop'];
  const names = ['QQ音乐.lnk', '网易云音乐.lnk', '酷狗音乐.lnk', 'VLC 播放器.lnk'];
  for (const name of names) {
    for (const d of dirs) {
      const p = path.join(d, name);
      if (fs.existsSync(p)) return { path: p, name: name.replace('.lnk', '') };
    }
  }
  return null;
}

ipcMain.handle('media-control', async (_e, action) => await sendMediaKey(action));

// 点播放按钮：若播放器已在运行直接播放/暂停；若未启动则拉起并自动触发开始播放
ipcMain.handle('play-or-start-music', async (_e, hasActiveSession) => {
  if (hasActiveSession) {
    await sendMediaKey('playpause');
    return { ok: true, mode: 'toggle' };
  }
  // 检查 QQMusic 是否已在后台运行
  const chk = await runPS(`if (Get-Process -Name QQMusic,cloudmusic,KuGou -ErrorAction SilentlyContinue) { "RUNNING" } else { "STOPPED" }`);
  if (chk.out === 'RUNNING') {
    await sendMediaKey('playpause');
    return { ok: true, mode: 'toggle' };
  }
  // 未运行：自动启动播放器，等就绪后自动发播放键直接开唱
  const found = findMusicShortcut();
  if (!found) return { ok: false, msg: '未找到本地音乐播放器' };
  shell.openPath(found.path);
  setTimeout(() => { sendMediaKey('playpause'); }, 3200);
  setTimeout(() => { sendMediaKey('playpause'); }, 5200);
  return { ok: true, mode: 'launching', name: found.name };
});

// 点封面/标题区：打开或唤起 QQ 音乐窗口
ipcMain.handle('open-music-app', () => {
  const found = findMusicShortcut();
  if (found) {
    shell.openPath(found.path);
    return { ok: true, name: found.name };
  }
  return { ok: false, msg: '未在桌面找到音乐播放器快捷方式' };
});
ipcMain.handle('set-wallpaper', async () => await setGuofengWallpaper());
ipcMain.handle('open-screenshot', () => { shell.openExternal('ms-screenclip:'); return true; });

// 通用路径自愈查找（广度优先 BFS，不限文件夹嵌套层数，跳过软链接与代码依赖目录防卡死）
function findFileUnlimited(rootDir, targetName) {
  if (!rootDir || !fs.existsSync(rootDir)) return null;
  const targetLower = targetName.toLowerCase();
  const queue = [rootDir];
  const visited = new Set();
  const skipDirs = new Set(['node_modules', '.git', '.venv', '__pycache__', '$RECYCLE.BIN']);
  let scanned = 0;

  while (queue.length > 0 && scanned < 12000) {
    const dir = queue.shift();
    let realDir = dir;
    try { realDir = fs.realpathSync(dir); } catch {}
    if (visited.has(realDir)) continue;
    visited.add(realDir);

    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }

    for (const e of entries) {
      scanned++;
      if (e.name.toLowerCase() === targetLower) {
        return path.join(dir, e.name);
      }
      if (e.isDirectory() && !e.isSymbolicLink() && !skipDirs.has(e.name)) {
        queue.push(path.join(dir, e.name));
      }
    }
  }
  return null;
}

function healStorePath(oldPath, newPath) {
  try {
    const store = loadStore();
    let changed = false;
    for (const key of ['folders', 'photos', 'texts', 'shelfFiles']) {
      if (!Array.isArray(store[key])) continue;
      for (const item of store[key]) {
        if (item.path === oldPath) { item.path = newPath; changed = true; }
      }
    }
    if (changed) saveStore(store);
  } catch {}
}

function resolveExistingPath(targetPath) {
  if (!targetPath) return null;
  if (fs.existsSync(targetPath)) return targetPath;
  const base = path.basename(targetPath);
  const hit =
    findFileUnlimited(DESKTOP_DIR, base) ||
    findFileUnlimited(DOWNLOADS_DIR, base);
  if (hit && fs.existsSync(hit)) {
    healStorePath(targetPath, hit);
    return hit;
  }
  return null;
}

ipcMain.handle('open-path', async (_e, targetPath) => {
  const resolved = resolveExistingPath(targetPath);
  if (!resolved) return { ok: false, msg: '该文件已被删除' };
  const err = await shell.openPath(resolved);
  return { ok: !err, msg: err || '已打开', resolved };
});

ipcMain.handle('show-in-folder', (_e, targetPath) => {
  const resolved = resolveExistingPath(targetPath);
  if (resolved) { shell.showItemInFolder(resolved); return true; }
  return false;
});

ipcMain.handle('append-idea', (_e, text) => {
  const candidates = [
    path.join(DESKTOP_DIR, '归档文件夹', '文本文档', '金点子.txt'),
    path.join(DESKTOP_DIR, '文本文档', '金点子.txt'),
    path.join(DESKTOP_DIR, '金点子.txt')
  ];
  const filePath = candidates.find(p => fs.existsSync(p)) || candidates[2];

  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  fs.appendFileSync(filePath, `\r\n[${stamp}] ${text}`, 'utf8');
  return { ok: true, filePath };
});

// 一键清尘：智能识别归档目录，避免重复创建空文件夹
ipcMain.handle('clean-desktop', () => {
  const folderTargetDir = path.join(DESKTOP_DIR, '归档文件夹');
  const imgTargetDir = fs.existsSync(path.join(folderTargetDir, '素材'))
    ? path.join(folderTargetDir, '素材')
    : path.join(DESKTOP_DIR, '素材');
  const txtTargetDir = fs.existsSync(path.join(folderTargetDir, '文本文档'))
    ? path.join(folderTargetDir, '文本文档')
    : path.join(DESKTOP_DIR, '文本文档');
  [imgTargetDir, txtTargetDir, folderTargetDir].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });

  const keepDirs = new Set(['素材', '文本文档', '归档文件夹']);
  let movedImages = 0, movedTexts = 0, movedFolders = 0;

  try {
    for (const entry of fs.readdirSync(DESKTOP_DIR, { withFileTypes: true })) {
      const src = path.join(DESKTOP_DIR, entry.name);
      if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (IMG_EXTS.has(ext)) {
          let dest = path.join(imgTargetDir, entry.name);
          if (fs.existsSync(dest)) dest = path.join(imgTargetDir, `${path.basename(entry.name, ext)}_${Date.now()}${ext}`);
          fs.renameSync(src, dest);
          movedImages++;
        } else if (TXT_EXTS.has(ext)) {
          let dest = path.join(txtTargetDir, entry.name);
          if (fs.existsSync(dest)) dest = path.join(txtTargetDir, `${path.basename(entry.name, ext)}_${Date.now()}${ext}`);
          fs.renameSync(src, dest);
          movedTexts++;
        }
      } else if (entry.isDirectory()) {
        if (keepDirs.has(entry.name)) continue;
        let dest = path.join(folderTargetDir, entry.name);
        if (fs.existsSync(dest)) dest = path.join(folderTargetDir, `${entry.name}_${Date.now()}`);
        fs.renameSync(src, dest);
        movedFolders++;
      }
    }

    const { folders, photos, texts } = scanDesktopAssets();
    const store = loadStore();
    store.folders = folders;
    store.photos = photos;
    store.texts = texts;
    saveStore(store);

    return { ok: true, movedImages, movedTexts, movedFolders, folders, photos, texts, recentFiles: scanRecentWeekFiles() };
  } catch (e) {
    return { ok: false, movedImages, movedTexts, movedFolders, msg: String(e) };
  }
});

ipcMain.handle('pick-item', async (_e, mode) => {
  const properties = mode === 'folder' ? ['openDirectory'] : ['openFile'];
  const res = await dialog.showOpenDialog(mainWindow, { properties });
  if (res.canceled || !res.filePaths.length) return null;
  const p = res.filePaths[0];
  return { name: path.basename(p), path: p };
});

ipcMain.on('start-drag-out', (event, filePath) => {
  const resolved = resolveExistingPath(filePath);
  if (!resolved) return;
  const icon = nativeImage.createFromDataURL(
    'data:image/svg+xml;base64,' +
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="8" fill="#1C382F" stroke="#C8AE78" stroke-width="2"/></svg>`).toString('base64')
  );
  event.sender.startDrag({ file: resolved, icon });
});

app.whenReady().then(createWindow);
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (cursorTimer) { clearInterval(cursorTimer); cursorTimer = null; }
  if (watcherProc) { try { watcherProc.kill(); } catch {} watcherProc = null; }
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
