const CRANE_INNER = `
  <path d="M27 24 C22 14, 15 6, 9 3 C11 9, 14 14, 18 19 C15 16, 11 12, 8 10 C11 16, 15 21, 21 25 Z" fill="currentColor" opacity="0.72"/>
  <path d="M31 27 C27 16, 21 7, 13 2 C15 8, 17 13, 20 18 C17 14, 13 9, 10 7 C13 13, 16 18, 20 22 C16 19, 12 16, 9 15 C13 21, 18 26, 25 29 Z" fill="currentColor"/>
  <path d="M13 2 C15 5, 17 8, 19 11 M10 7 C12 10, 15 13, 17 16 M9 15 C12 18, 15 20, 18 22" stroke="#182721" stroke-width="1.3" stroke-linecap="round" opacity="0.62"/>
  <path d="M20 31 C25 27, 32 25, 39 23 C45 21, 49 16, 54 14 C56 13, 59 13.2, 62 12.5 C59 15, 56 16, 53 17.5 C49 19.5, 46 25, 39 29 C33 32, 26 33, 20 31 Z" fill="currentColor"/>
  <path d="M18 31 C21 29, 24 29, 27 30 C24 33, 20 34, 16 33 Z" fill="#182721"/>
  <ellipse cx="55.2" cy="13.4" rx="2.3" ry="1.3" transform="rotate(-12 55.2 13.4)" fill="#D14D36"/>
  <path d="M23 32 L11 39 M25 32.5 L14 42" stroke="#C8AE78" stroke-width="1.3" stroke-linecap="round" opacity="0.9"/>
`;

document.querySelectorAll('.crane-slot').forEach(slot => {
  slot.innerHTML = `<svg width="${slot.dataset.w || 26}" height="${slot.dataset.h || 19}" viewBox="0 0 64 48" fill="none">${CRANE_INNER}</svg>`;
});

const stageRoot = document.getElementById('stageRoot');
const island = document.getElementById('island');
const drawer = document.getElementById('drawerPopover');
const drawerSearch = document.getElementById('drawerSearch');
const inlineToast = document.getElementById('inlineToast');
const photoViewToggle = document.getElementById('photoViewToggle');

let store = {
  theme: 'jade',
  dockPos: 'center',
  displayIndex: 0,
  privacy: true,
  autoHideFull: true,
  photoViewMode: 'gallery',
  todos: [],
  folders: [],
  photos: [],
  texts: [],
  shelfFiles: []
};
let recentFiles = [];
let displayCount = 1;
let currentMode = 'compact'; // 平常优雅展示常驻歌词条
let activeDrawer = null;
let isPinned = false;
let isFullHidden = false;
let lastIgnoreState = true;
let expandTimer = null;
let collapseTimer = null;
let mediaInfo = { playing: false, status: 'Stopped', title: '', artist: '', pos: 0, dur: 0, ts: 0 };
let currentLyrics = [];
let lyricFallbackIdx = 0;
let lastDisplayedText = '';
let poemIndex = 0;

// 上下翻滚核心动画函数：旧句向上滑出淡出，新句从下方滑入居中
function rollToText(newText) {
  if (!newText || newText === lastDisplayedText) return;
  lastDisplayedText = newText;
  const vp = document.getElementById('lyricViewport');
  if (!vp) return;

  const oldLine = vp.querySelector('.lyric-line.active');
  const nextLine = document.createElement('div');
  nextLine.className = 'lyric-line enter';
  nextLine.textContent = newText;
  vp.appendChild(nextLine);

  // 强制触发回流后再开启动画
  void nextLine.offsetWidth;
  if (oldLine) {
    oldLine.classList.remove('active');
    oldLine.classList.add('exit');
    setTimeout(() => oldLine.remove(), 460);
  }
  nextLine.classList.remove('enter');
  nextLine.classList.add('active');
}

// 根据当前播放进度秒数精确匹配当前歌词句
function getActiveLyricLine() {
  if (!currentLyrics.length) {
    return mediaInfo.artist ? `♪ ${mediaInfo.title} · ${mediaInfo.artist}` : `♪ ${mediaInfo.title}`;
  }
  const hasTimeline = mediaInfo.pos > 0 || mediaInfo.dur > 0;
  if (hasTimeline) {
    const elapsed = mediaInfo.playing ? (Date.now() - mediaInfo.ts) / 1000 : 0;
    const curSec = mediaInfo.pos + elapsed + 0.35;
    let best = currentLyrics[0].text;
    for (let i = 0; i < currentLyrics.length; i++) {
      if (currentLyrics[i].t <= curSec) best = currentLyrics[i].text;
      else break;
    }
    return best;
  }
  // 兜底：若播放器未报进度秒数，按顺序轮播歌词
  return currentLyrics[lyricFallbackIdx % currentLyrics.length].text;
}

// 精确当日节气判断（当天正好是节气才返回节气名，否则返回 null）
function getExactSolarTermToday(m, d) {
  const exactMap = {
    '1-5': '小寒', '1-20': '大寒', '2-4': '立春', '2-19': '雨水',
    '3-5': '惊蛰', '3-20': '春分', '4-4': '清明', '4-20': '谷雨',
    '5-5': '立夏', '5-21': '小满', '6-5': '芒种', '6-21': '夏至',
    '7-7': '小暑', '7-22': '大暑', '8-7': '立秋', '8-23': '处暑',
    '9-7': '白露', '9-23': '秋分', '10-8': '寒露', '10-23': '霜降',
    '11-7': '立冬', '11-22': '小雪', '12-7': '大雪', '12-21': '冬至'
  };
  return exactMap[`${m}-${d}`] || null;
}

function fmtRelativeTime(ms) {
  const diff = Date.now() - ms;
  const min = Math.floor(diff / 60000);
  if (min < 2) return '刚刚';
  if (min < 60) return `${min}分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}小时前`;
  const day = Math.floor(hr / 24);
  return day === 1 ? '昨天' : `${day}天前`;
}

function getSeasonInfo(m) {
  if (m >= 3 && m <= 5) {
    return {
      name: '春',
      poems: ['春风又绿江南岸，明月何时照我还', '草长莺飞二月天，拂堤杨柳醉春烟', '等闲识得东风面，万紫千红总是春']
    };
  }
  if (m >= 6 && m <= 8) {
    return {
      name: '夏',
      poems: ['接天莲叶无穷碧，映日荷花别样红', '绿树阴浓夏日长，楼台倒影入池塘', '明月别枝惊鹊，清风半夜鸣蝉']
    };
  }
  if (m >= 9 && m <= 11) {
    return {
      name: '秋',
      poems: ['空山新雨后，天气晚来秋', '落霞与孤鹜齐飞，秋水共长天一色', '停车坐爱枫林晚，霜叶红于二月花']
    };
  }
  return {
    name: '冬',
    poems: ['晚来天欲雪，能饮一杯无', '墙角数枝梅，凌寒独自开', '孤舟蓑笠翁，独钓寒江雪']
  };
}

function renderCompactBar() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');

  const todayTerm = getExactSolarTermToday(m, d);
  const season = getSeasonInfo(m);

  // 展开态顶栏保持精简
  document.getElementById('expTime').textContent = `${hh}:${mm}`;
  document.getElementById('expTerm').textContent = todayTerm || season.name;

  const timeEl = document.getElementById('compactTime');
  const termEl = document.getElementById('compactTerm');
  const eqEl = document.getElementById('eqBars');

  if (mediaInfo.playing && mediaInfo.title) {
    // 唱歌时：显示时间 + 自动上下翻滚的实时歌词 + 动态淡金音柱
    timeEl.textContent = `${hh}:${mm}`;
    termEl.textContent = todayTerm || season.name;
    termEl.classList.toggle('is-solar-day', Boolean(todayTerm));
    rollToText(getActiveLyricLine());
    eqEl.classList.remove('idle');
  } else {
    // 不唱歌时：完整年月日几时几分 + 季节（当天有节气则显示节气）+ 上下翻滚的当季古诗词
    timeEl.textContent = `${y}年${m}月${d}日 ${hh}:${mm}`;
    termEl.textContent = todayTerm ? `${season.name} · ${todayTerm}` : `${season.name}季`;
    termEl.classList.toggle('is-solar-day', Boolean(todayTerm));
    rollToText(season.poems[poemIndex % season.poems.length]);
    eqEl.classList.add('idle');
  }

  // 同步更新展开态里的雅乐显示与播放/暂停矢量图标
  const expTitle = document.getElementById('expSongTitle');
  const expSub = document.getElementById('expSongSub');
  const playSvg = document.getElementById('playSvg');
  if (playSvg) {
    playSvg.innerHTML = mediaInfo.playing
      ? '<rect x="6" y="4" width="3.8" height="16" rx="1"></rect><rect x="14.2" y="4" width="3.8" height="16" rx="1"></rect>'
      : '<polygon points="7 4 20 12 7 20 7 4"></polygon>';
  }
  if (expTitle && expSub) {
    if (mediaInfo.title) {
      expTitle.textContent = mediaInfo.title;
      expSub.textContent = (mediaInfo.artist ? `${mediaInfo.artist} · ` : '') + (mediaInfo.playing ? '正在播放' : '已暂停');
    } else {
      expTitle.textContent = '系统雅乐控制';
      expSub.textContent = 'QQ音乐 / 浏览器 / VLC';
    }
  }
}

renderCompactBar();
setInterval(renderCompactBar, 10000);
setInterval(() => { poemIndex++; if (!mediaInfo.playing) renderCompactBar(); }, 25000);
// 每 300ms 同步推进歌词时间轴，精准触发上下翻滚
setInterval(() => {
  if (mediaInfo.playing && mediaInfo.title) {
    rollToText(getActiveLyricLine());
  }
}, 300);
setInterval(() => {
  if (mediaInfo.playing && currentLyrics.length && mediaInfo.pos === 0 && mediaInfo.dur === 0) {
    lyricFallbackIdx++;
  }
}, 3800);

// 青玉流光随动（进出展开/自动收回已交由主进程全局光标 80ms 精准托管，彻底告别丢事件）
island.addEventListener('mousemove', (e) => {
  const rIsland = island.getBoundingClientRect();
  island.style.setProperty('--mx', (e.clientX - rIsland.left) + 'px');
  island.style.setProperty('--my', (e.clientY - rIsland.top) + 'px');
});

// 输入框聚焦时暂停自动收回，失焦恢复
document.addEventListener('focusin', (e) => {
  if (e.target.tagName === 'INPUT') window.heqiAPI.syncUiState({ typing: true });
});
document.addEventListener('focusout', (e) => {
  if (e.target.tagName === 'INPUT') window.heqiAPI.syncUiState({ typing: false });
});

window.addEventListener('dragenter', () => {
  if (!isFullHidden) window.heqiAPI.setIgnoreMouse(false);
});

let toastTimer = null;
function showToast(msg) {
  inlineToast.textContent = msg;
  inlineToast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => inlineToast.classList.remove('show'), 2400);
}

function triggerPulse() {
  island.classList.remove('cinnabar-pulse');
  void island.offsetWidth;
  island.classList.add('cinnabar-pulse');
}

function persist() { window.heqiAPI.saveStore(store); }

async function setMode(mode) {
  currentMode = mode;
  if (mode !== 'expanded') closeDrawer();
  island.setAttribute('data-mode', mode);
  window.heqiAPI.syncUiState({ mode, drawerOpen: Boolean(activeDrawer) });
  if (mode === 'expanded') {
    recentFiles = await window.heqiAPI.getRecentFiles();
    renderAll();
  }
  if (mode === 'quicknote') {
    window.heqiAPI.setIgnoreMouse(false);
    setTimeout(() => document.getElementById('quicknoteInput').focus(), 80);
  }
}

async function openLocalPath(p) {
  const res = await window.heqiAPI.openPath(p);
  if (!res.ok) showToast(res.msg || '无法打开该文件');
}

function openDrawer(type) {
  if (activeDrawer === type) { closeDrawer(); return; }
  activeDrawer = type;
  drawerSearch.value = '';
  drawer.classList.add('open');
  window.heqiAPI.syncUiState({ drawerOpen: true });
  renderDrawer();
}

function closeDrawer() {
  activeDrawer = null;
  drawer.classList.remove('open');
  window.heqiAPI.syncUiState({ drawerOpen: false });
}

function toFileUrl(p) {
  if (!p) return '';
  return 'file:///' + encodeURI(p.replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

function renderAll() {
  document.body.classList.toggle('theme-paper', store.theme === 'paper');
  document.getElementById('themeSub').textContent = store.theme === 'paper' ? '月白宣纸' : '松烟墨玉';

  const posMap = { left: '偏左', center: '居中', right: '偏右' };
  document.getElementById('dockPosSub').textContent = (displayCount > 1 ? `屏${(store.displayIndex||0)+1}·` : '') + (posMap[store.dockPos] || '居中');

  document.getElementById('privacyTile').classList.toggle('on', store.privacy !== false);
  document.getElementById('privacySub').textContent = store.privacy !== false ? '共享不可见' : '普通窗口';

  document.getElementById('autoHideTile').classList.toggle('on', store.autoHideFull !== false);
  document.getElementById('autoHideSub').textContent = store.autoHideFull !== false ? '铺满自动隐藏' : '始终显示';

  document.getElementById('folderCount').textContent = (store.folders || []).length;
  document.getElementById('photoCount').textContent = (store.photos || []).length;
  document.getElementById('txtCount').textContent = (store.texts || []).length;
  document.getElementById('recentCount').textContent = recentFiles.length;
  const sc = document.getElementById('shelfCount');
  sc.textContent = (store.shelfFiles || []).length;
  sc.style.display = (store.shelfFiles || []).length ? 'inline-flex' : 'none';

  // 近一周产生（含图片，纯列表显示）
  const rm = document.getElementById('recentMiniList');
  if (!recentFiles.length) {
    rm.innerHTML = '<div style="font-size:11.5px;color:var(--text-muted);text-align:center;padding:28px 0;">近 7 天暂无新产生内容</div>';
  } else {
    rm.innerHTML = recentFiles.slice(0, 5).map((f, i) => `
      <div class="recent-item" data-ridx="${i}" title="${f.path}">
        <div class="recent-left">
          <span>${f.isImg ? '🖼️' : f.isTxt ? '📝' : '📄'}</span>
          <span class="recent-name">${f.name}</span>
          <span class="recent-src">[${f.source}]</span>
        </div>
        <span class="recent-time">${fmtRelativeTime(f.mtimeMs)}</span>
      </div>`).join('');
    rm.querySelectorAll('.recent-item').forEach(el => {
      const f = recentFiles[Number(el.dataset.ridx)];
      el.onclick = () => openLocalPath(f.path);
    });
  }

  // 今日待办
  const tl = document.getElementById('todoList');
  if (!store.todos.length) {
    tl.innerHTML = '<div style="font-size:11.5px;color:var(--text-muted);text-align:center;padding:24px 0;">暂无待办，点右上角 + 新增</div>';
  } else {
    tl.innerHTML = store.todos.map((t, i) => `
      <div class="todo-item ${t.done ? 'done' : ''}" data-tidx="${i}">
        <div class="todo-item-left">
          <span class="todo-box">${t.done ? '✓' : ''}</span>
          <span class="todo-text">${t.text}</span>
        </div>
        <span class="todo-del" data-del="${i}">删除</span>
      </div>`).join('');
    tl.querySelectorAll('.todo-item').forEach(el => {
      const i = Number(el.dataset.tidx);
      el.onclick = (e) => {
        if (e.target.classList.contains('todo-del')) { store.todos.splice(i, 1); persist(); renderAll(); return; }
        store.todos[i].done = !store.todos[i].done; persist(); renderAll();
      };
    });
  }

  if (activeDrawer) renderDrawer();
}

function renderDrawer() {
  const q = drawerSearch.value.trim().toLowerCase();
  const titleEl = document.getElementById('drawerTitle');
  const box = document.getElementById('drawerContent');
  const addBtn = document.getElementById('drawerAddBtn');

  photoViewToggle.classList.toggle('show', activeDrawer === 'photos');
  addBtn.style.display = activeDrawer === 'recent' ? 'none' : 'inline-block';

  document.getElementById('btnPhotoList').classList.toggle('active', store.photoViewMode === 'list');
  document.getElementById('btnPhotoGallery').classList.toggle('active', store.photoViewMode !== 'list');

  if (activeDrawer === 'folders') {
    titleEl.textContent = `📁 全部文件夹（${store.folders.length}）`;
    const list = store.folders.filter(f => f.name.toLowerCase().includes(q));
    box.innerHTML = `<div class="folder-grid">${list.map(f => `
      <div class="folder-card" data-path="${encodeURIComponent(f.path)}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📁 ${f.name}</span>
        <span style="font-size:10px;color:var(--accent-gold);flex-shrink:0;">打开</span>
      </div>`).join('') || '<div style="font-size:12px;color:var(--text-muted);">未找到匹配文件夹</div>'}</div>`;
    box.querySelectorAll('.folder-card').forEach(c => { c.onclick = () => openLocalPath(decodeURIComponent(c.dataset.path)); });

  } else if (activeDrawer === 'texts') {
    // 专属 TXT 文本文档全览与搜索
    titleEl.textContent = `📝 全部文本文档（${store.texts.length}）`;
    const list = store.texts.filter(t => t.name.toLowerCase().includes(q));
    box.innerHTML = `<div class="photo-list">${list.map(t => `
      <div class="photo-row" data-path="${encodeURIComponent(t.path)}">
        <div class="photo-row-left">
          <span>📝</span>
          <span class="photo-row-name">${t.name}</span>
        </div>
        <div class="photo-row-acts">
          <span class="drag-pill" draggable="true" data-dragpath="${encodeURIComponent(t.path)}">拖出</span>
          <button class="mini-act loc-btn" data-loc="${encodeURIComponent(t.path)}">位置</button>
          <button class="mini-act">打开</button>
        </div>
      </div>`).join('') || '<div style="font-size:12px;color:var(--text-muted);text-align:center;padding:14px 0;">暂无文本文档，可拖入 .txt/.md 或点一键清尘收纳</div>'}</div>`;
    box.querySelectorAll('.photo-row').forEach(row => {
      const p = decodeURIComponent(row.dataset.path);
      row.onclick = (e) => {
        if (e.target.classList.contains('loc-btn')) { window.heqiAPI.showInFolder(p); return; }
        if (e.target.classList.contains('drag-pill')) return;
        openLocalPath(p);
      };
    });
    box.querySelectorAll('.drag-pill').forEach(dp => {
      dp.ondragstart = (e) => { e.preventDefault(); window.heqiAPI.startDragOut(decodeURIComponent(dp.dataset.dragpath)); };
    });

  } else if (activeDrawer === 'photos') {
    titleEl.textContent = `🖼️ 全部照片（${store.photos.length}）`;
    const list = store.photos.filter(p => p.name.toLowerCase().includes(q));
    if (!list.length) { box.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:16px 0;text-align:center;">暂无照片</div>'; return; }

    if (store.photoViewMode === 'list') {
      box.innerHTML = `<div class="photo-list">${list.map(p => `
        <div class="photo-row" data-path="${encodeURIComponent(p.path)}">
          <div class="photo-row-left">
            <img class="photo-mini" src="${toFileUrl(p.path)}" alt="" />
            <span class="photo-row-name">${p.name}</span>
          </div>
          <div class="photo-row-acts">
            <span class="drag-pill" draggable="true" data-dragpath="${encodeURIComponent(p.path)}">拖出</span>
            <button class="mini-act loc-btn" data-loc="${encodeURIComponent(p.path)}">位置</button>
            <button class="mini-act">打开</button>
          </div>
        </div>`).join('')}</div>`;
      box.querySelectorAll('.photo-row').forEach(row => {
        const p = decodeURIComponent(row.dataset.path);
        row.onclick = (e) => {
          if (e.target.classList.contains('loc-btn')) { window.heqiAPI.showInFolder(p); return; }
          if (e.target.classList.contains('drag-pill')) return;
          openLocalPath(p);
        };
      });
    } else {
      box.innerHTML = `<div class="photo-grid">${list.map(p => `
        <div class="photo-card" data-path="${encodeURIComponent(p.path)}">
          <img class="photo-thumb" src="${toFileUrl(p.path)}" alt="${p.name}" />
          <div class="photo-card-bar">
            <span class="photo-name">${p.name}</span>
            <span class="drag-pill" draggable="true" data-dragpath="${encodeURIComponent(p.path)}">拖出</span>
          </div>
        </div>`).join('')}</div>`;
      box.querySelectorAll('.photo-card').forEach(card => {
        const p = decodeURIComponent(card.dataset.path);
        card.onclick = (e) => { if (!e.target.classList.contains('drag-pill')) openLocalPath(p); };
      });
    }
    box.querySelectorAll('.drag-pill').forEach(dp => {
      dp.ondragstart = (e) => { e.preventDefault(); window.heqiAPI.startDragOut(decodeURIComponent(dp.dataset.dragpath)); };
    });

  } else if (activeDrawer === 'recent') {
    titleEl.textContent = `🕒 近一周产生内容（${recentFiles.length} · 列表）`;
    const list = recentFiles.filter(f => f.name.toLowerCase().includes(q));
    box.innerHTML = `<div class="photo-list">${list.map(f => `
      <div class="photo-row" data-path="${encodeURIComponent(f.path)}">
        <div class="photo-row-left">
          <span>${f.isImg ? '🖼️' : f.isTxt ? '📝' : '📄'}</span>
          <span class="photo-row-name">${f.name}</span>
          <span style="font-size:10px;color:var(--accent-gold);flex-shrink:0;">[${f.source}]</span>
        </div>
        <div class="photo-row-acts">
          <span style="font-size:10.5px;color:var(--text-muted);margin-right:4px;">${fmtRelativeTime(f.mtimeMs)}</span>
          <span class="drag-pill" draggable="true" data-dragpath="${encodeURIComponent(f.path)}">拖出</span>
          <button class="mini-act loc-btn" data-loc="${encodeURIComponent(f.path)}">位置</button>
        </div>
      </div>`).join('') || '<div style="font-size:12px;color:var(--text-muted);">未找到近一周匹配文件</div>'}</div>`;
    box.querySelectorAll('.photo-row').forEach(row => {
      const p = decodeURIComponent(row.dataset.path);
      row.onclick = (e) => {
        if (e.target.classList.contains('loc-btn')) { window.heqiAPI.showInFolder(p); return; }
        if (e.target.classList.contains('drag-pill')) return;
        openLocalPath(p);
      };
    });
    box.querySelectorAll('.drag-pill').forEach(dp => {
      dp.ondragstart = (e) => { e.preventDefault(); window.heqiAPI.startDragOut(decodeURIComponent(dp.dataset.dragpath)); };
    });

  } else if (activeDrawer === 'shelf') {
    titleEl.textContent = `📥 暂存匣（${store.shelfFiles.length}）`;
    const list = store.shelfFiles.filter(s => s.name.toLowerCase().includes(q));
    box.innerHTML = `<div class="folder-grid">${list.map((s, i) => `
      <div class="folder-card" data-path="${encodeURIComponent(s.path)}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📄 ${s.name}</span>
        <div style="display:flex;gap:4px;flex-shrink:0;">
          <span class="drag-pill" draggable="true" data-dragpath="${encodeURIComponent(s.path)}">拖</span>
          <span class="del-shelf" data-sidx="${i}" style="opacity:0.6;cursor:pointer;">×</span>
        </div>
      </div>`).join('') || '<div style="font-size:12px;color:var(--text-muted);">暂存匣为空</div>'}</div>`;
    box.querySelectorAll('.folder-card').forEach(c => {
      const p = decodeURIComponent(c.dataset.path);
      c.onclick = (e) => {
        if (e.target.classList.contains('del-shelf')) { store.shelfFiles.splice(Number(e.target.dataset.sidx), 1); persist(); renderAll(); return; }
        if (!e.target.classList.contains('drag-pill')) openLocalPath(p);
      };
    });
    box.querySelectorAll('.drag-pill').forEach(dp => {
      dp.ondragstart = (e) => { e.preventDefault(); window.heqiAPI.startDragOut(decodeURIComponent(dp.dataset.dragpath)); };
    });
  }
}

function bindDropZone(el, handler) {
  el.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); el.classList.add('drag-over', 'drop-hover'); });
  el.addEventListener('dragleave', () => el.classList.remove('drag-over', 'drop-hover'));
  el.addEventListener('drop', e => {
    e.preventDefault(); e.stopPropagation(); el.classList.remove('drag-over', 'drop-hover');
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    files.forEach(f => {
      const fullPath = window.heqiAPI.getDroppedFilePath(f);
      if (fullPath) handler({ name: f.name, path: fullPath });
    });
    persist(); renderAll(); triggerPulse();
  });
}
bindDropZone(document.getElementById('folderVault'), item => { if (!store.folders.some(x => x.path === item.path)) store.folders.unshift(item); showToast(`已收录文件夹：${item.name}`); });
bindDropZone(document.getElementById('photoVault'), item => { if (!store.photos.some(x => x.path === item.path)) store.photos.unshift(item); showToast(`已收录照片：${item.name}`); });
bindDropZone(document.getElementById('txtVault'), item => { if (!store.texts.some(x => x.path === item.path)) store.texts.unshift(item); showToast(`已收录文本文档：${item.name}`); });
bindDropZone(document.getElementById('shelfBtn'), item => { if (!store.shelfFiles.some(x => x.path === item.path)) store.shelfFiles.unshift(item); showToast(`已存入暂存匣：${item.name}`); });

// 交互绑定
document.getElementById('compactView').onclick = () => setMode('expanded');
document.getElementById('collapseBtn').onclick = () => { isPinned = false; pinBtn.classList.remove('pinned'); setMode('compact'); };

const pinBtn = document.getElementById('pinBtn');
pinBtn.onclick = () => {
  isPinned = !isPinned;
  pinBtn.classList.toggle('pinned', isPinned);
  window.heqiAPI.syncUiState({ pinned: isPinned });
  showToast(isPinned ? '已固定展开（鼠标移开不缩回）' : '鼠标移开自动丝滑缩回常驻条');
};

document.querySelectorAll('.nav-tab').forEach(tab => {
  tab.onclick = () => {
    closeDrawer();
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.toggle('active', t === tab));
    document.querySelectorAll('.exp-body').forEach(p => p.classList.toggle('active', p.dataset.panel === tab.dataset.tab));
  };
});

document.getElementById('btnPhotoList').onclick = () => { store.photoViewMode = 'list'; persist(); renderDrawer(); };
document.getElementById('btnPhotoGallery').onclick = () => { store.photoViewMode = 'gallery'; persist(); renderDrawer(); };

document.getElementById('folderVault').onclick = () => openDrawer('folders');
document.getElementById('photoVault').onclick = () => openDrawer('photos');
document.getElementById('txtVault').onclick = () => openDrawer('texts');
document.getElementById('recentVault').onclick = async () => { recentFiles = await window.heqiAPI.getRecentFiles(); renderAll(); openDrawer('recent'); };
document.getElementById('openRecentAllBtn').onclick = async () => { recentFiles = await window.heqiAPI.getRecentFiles(); renderAll(); openDrawer('recent'); };
document.getElementById('shelfBtn').onclick = () => openDrawer('shelf');
document.getElementById('drawerCloseBtn').onclick = () => closeDrawer();
drawerSearch.addEventListener('input', renderDrawer);
document.getElementById('drawerAddBtn').onclick = async () => {
  const picked = await window.heqiAPI.pickItem(activeDrawer === 'folders' ? 'folder' : 'file');
  if (!picked) return;
  if (activeDrawer === 'folders') store.folders.unshift(picked);
  else if (activeDrawer === 'photos') store.photos.unshift(picked);
  else if (activeDrawer === 'texts') store.texts.unshift(picked);
  else store.shelfFiles.unshift(picked);
  persist(); renderAll();
};

const todoInputRow = document.getElementById('todoInputRow');
const todoInput = document.getElementById('todoInput');
document.getElementById('addTodoToggle').onclick = () => { todoInputRow.classList.toggle('show'); if (todoInputRow.classList.contains('show')) todoInput.focus(); };
todoInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && todoInput.value.trim()) {
    store.todos.push({ text: todoInput.value.trim(), done: false }); todoInput.value = ''; todoInputRow.classList.remove('show'); persist(); renderAll();
  }
});

// 点击音乐封面或歌名直接打开 QQ 音乐
async function openMusicPlayer() {
  const r = await window.heqiAPI.openMusicApp();
  showToast(r.ok ? `正在打开 ${r.name}` : r.msg);
}
document.getElementById('musicLaunchArea').onclick = openMusicPlayer;
document.getElementById('musicInfoLaunch').onclick = openMusicPlayer;

// 真实系统媒体控制：点播放按钮直接开始播放（未启动则后台拉起并自动触发播放），点封面/标题才打开 QQ 音乐界面
document.getElementById('prevBtn').onclick = async () => { await window.heqiAPI.mediaControl('prev'); showToast('已切换上一首'); };
document.getElementById('playBtn').onclick = async () => {
  const r = await window.heqiAPI.playOrStartMusic(Boolean(mediaInfo.title));
  if (r.mode === 'launching') showToast(`正在拉起 ${r.name} 并自动播放...`);
  else showToast(mediaInfo.playing ? '已暂停播放' : '已开始播放');
};
document.getElementById('nextBtn').onclick = async () => { await window.heqiAPI.mediaControl('next'); showToast('已切换下一首'); };

// 系统设置
document.getElementById('dockPosTile').onclick = () => {
  const order = ['center','left','right'];
  store.dockPos = order[(order.indexOf(store.dockPos)+1)%3];
  persist(); renderAll();
  window.heqiAPI.setDockPos({ dockPos: store.dockPos, displayIndex: store.displayIndex || 0 });
};
document.getElementById('autoHideTile').onclick = async () => {
  store.autoHideFull = !(store.autoHideFull !== false);
  await window.heqiAPI.setAutoHideFull(store.autoHideFull);
  persist(); renderAll();
  showToast(store.autoHideFull ? '全屏/最大化时丝滑隐藏' : '始终在顶部展示');
};
document.getElementById('privacyTile').onclick = async () => {
  store.privacy = !(store.privacy !== false);
  await window.heqiAPI.setPrivacy(store.privacy);
  persist(); renderAll();
  showToast(store.privacy ? '已开启防录屏隐身' : '已关闭防录屏保护');
};
document.getElementById('themeTile').onclick = () => { store.theme = store.theme === 'paper' ? 'jade' : 'paper'; persist(); renderAll(); };
document.getElementById('wallpaperTile').onclick = async () => {
  const r = await window.heqiAPI.setWallpaper();
  if (r.canceled) return;
  showToast(r.ok ? '已成功换上你挑选的国风桌面壁纸！' : (r.msg || '壁纸切换失败'));
};

document.getElementById('shotBtn').onclick = () => window.heqiAPI.openScreenshot();
document.getElementById('quickBtn').onclick = () => setMode('quicknote');
const quicknoteInput = document.getElementById('quicknoteInput');
quicknoteInput.addEventListener('keydown', async e => {
  if (e.key === 'Enter' && quicknoteInput.value.trim()) {
    await window.heqiAPI.appendIdea(quicknoteInput.value.trim());
    quicknoteInput.value = ''; setMode('compact'); triggerPulse(); showToast('已写入「金点子.txt」');
  } else if (e.key === 'Escape') setMode('compact');
});

document.getElementById('cleanBtn').onclick = async () => {
  const res = await window.heqiAPI.cleanDesktop();
  triggerPulse();
  if (res.ok) {
    if (res.folders) store.folders = res.folders;
    if (res.photos) store.photos = res.photos;
    if (res.texts) store.texts = res.texts;
    if (res.recentFiles) recentFiles = res.recentFiles;
    renderAll();
    const total = (res.movedImages || 0) + (res.movedTexts || 0) + (res.movedFolders || 0);
    showToast(total > 0
      ? `清尘完成：图片 ${res.movedImages}、文档 ${res.movedTexts}、文件夹 ${res.movedFolders}`
      : '桌面已非常整洁，无待归档项目');
  } else {
    showToast('清尘失败：' + res.msg);
  }
};

// 一炷香计时
let pomoTotal = 25 * 60, pomoSec = 25 * 60, pomoInt = null;
function renderPomo() {
  document.getElementById('pomoDisplay').textContent = String(Math.floor(pomoSec/60)).padStart(2,'0') + ':' + String(pomoSec%60).padStart(2,'0');
}
document.querySelectorAll('[data-pomo]').forEach(btn => {
  btn.onclick = () => {
    clearInterval(pomoInt); pomoInt = null;
    pomoTotal = Number(btn.dataset.pomo) * 60; pomoSec = pomoTotal;
    document.getElementById('pomoToggle').textContent = '开始专注';
    document.querySelectorAll('[data-pomo]').forEach(b => b.classList.toggle('active', b === btn));
    renderPomo();
  };
});
document.getElementById('pomoToggle').onclick = (e) => {
  if (pomoInt) { clearInterval(pomoInt); pomoInt = null; e.target.textContent = '继续专注'; }
  else {
    e.target.textContent = '暂停';
    pomoInt = setInterval(() => {
      if (pomoSec > 0) { pomoSec--; renderPomo(); }
      else { clearInterval(pomoInt); pomoInt = null; e.target.textContent = '开始专注'; triggerPulse(); showToast('一炷香专注完成！'); }
    }, 1000);
  }
};
document.getElementById('pomoReset').onclick = () => {
  clearInterval(pomoInt); pomoInt = null; pomoSec = pomoTotal;
  document.getElementById('pomoToggle').textContent = '开始专注'; renderPomo();
};

const eqBars = Array.from(document.querySelectorAll('#eqBars .eq-bar'));
const eqW = [0.35, 0.6, 0.85, 1, 0.72, 0.95, 0.78, 0.55, 0.35];
let wt = 0;
(function loop() {
  wt += 0.14;
  eqBars.forEach((b, i) => b.style.height = Math.max(3, 3.5 + eqW[i] * (7 + Math.sin(wt + i * 0.9) * 5.5)).toFixed(1) + 'px');
  requestAnimationFrame(loop);
})();

// 主进程指令：全屏丝滑隐藏/恢复 + 快捷键
window.heqiAPI.onCmdFullSuppress(hidden => {
  isFullHidden = Boolean(hidden);
  stageRoot.classList.toggle('is-full-hidden', isFullHidden);
  if (isFullHidden) {
    closeDrawer();
    setMode('compact');
    window.heqiAPI.setIgnoreMouse(true);
  }
});
window.heqiAPI.onCmdSetMode(mode => setMode(mode));
window.heqiAPI.onCmdToggleExpand(() => setMode(currentMode === 'expanded' ? 'compact' : 'expanded'));
window.heqiAPI.onCmdMediaUpdate(info => {
  const prevKey = `${mediaInfo.title}__${mediaInfo.artist}`;
  mediaInfo = info || { playing: false, status: 'Stopped', title: '', artist: '', pos: 0, dur: 0, ts: Date.now() };
  const nextKey = `${mediaInfo.title}__${mediaInfo.artist}`;
  if (prevKey !== nextKey) {
    currentLyrics = [];
    lyricFallbackIdx = 0;
  }
  renderCompactBar();
});
window.heqiAPI.onCmdLyricsUpdate(payload => {
  if (!payload) return;
  const curKey = `${mediaInfo.title}__${mediaInfo.artist}`;
  if (payload.trackKey === curKey) {
    currentLyrics = payload.lyrics || [];
    lyricFallbackIdx = 0;
    renderCompactBar();
  }
});

(async function init() {
  const data = await window.heqiAPI.getInitData();
  store = data.store;
  displayCount = data.displayCount;
  recentFiles = data.recentFiles || [];
  renderAll();
})();
