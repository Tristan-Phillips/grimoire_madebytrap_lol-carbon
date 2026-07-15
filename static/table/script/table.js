/* ══ CARTOMANCER TABLE ═══════════════════════════════════════════ */

import { CartomancerRTC } from '/shared/script/rtc.js?v=23';

const state = {
  sessionId: null,
  map: null, mapId: null,
  pendingMapId: null,
  pendingVp: null,
  vp: { x: 0, y: 0, scale: 1, rotation: 0 },
  grid: { enabled: false, cell_px: 60, offset_x: 0, offset_y: 0, opacity: 55 },
  dayNight: { mode: 'day', intensity: 0 },
  locked: false,
  ann: {
    strokes:  [],   // committed strokes
    active:   null, // stroke being drawn live
  },
};

/* ── DOM ─────────────────────────────────────────────────────────── */

const joinScreen  = document.getElementById('join-screen');
const joinForm    = document.getElementById('join-form');
const joinInput   = document.getElementById('join-id');
const joinError   = document.getElementById('join-error');
const tableEl     = document.getElementById('table');
const curtainEl   = document.getElementById('curtain');
const hudDot      = document.getElementById('hud-dot');
const hudId       = document.getElementById('hud-id');
const hudSep      = document.getElementById('hud-sep');
const hudTod      = document.getElementById('hud-tod');

const mapCanvas = document.getElementById('map-canvas');
const envCanvas = document.getElementById('env-canvas');
const ovCanvas  = document.getElementById('ov-canvas');
const annCanvas = document.getElementById('ann-canvas');
const mapCtx    = mapCanvas.getContext('2d');
const envCtx    = envCanvas.getContext('2d');
const ovCtx     = ovCanvas.getContext('2d');
const annCtx    = annCanvas.getContext('2d');

/* ── TOD SVG icons ───────────────────────────────────────────────── */

const TOD_ICONS = {
  day: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="color:#f5c842">
    <circle cx="12" cy="12" r="4"/>
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>
  </svg>`,
  dawn: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="color:#f59a42">
    <path d="M5 12a7 7 0 0 1 14 0"/>
    <line x1="12" y1="2" x2="12" y2="5"/>
    <line x1="4.22" y1="9.22" x2="6.34" y2="11.34"/>
    <line x1="19.78" y1="9.22" x2="17.66" y2="11.34"/>
    <line x1="2" y1="12" x2="22" y2="12"/>
  </svg>`,
  dusk: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="color:#f07040">
    <path d="M17 18a5 5 0 0 0-10 0"/>
    <line x1="12" y1="9" x2="12" y2="2"/>
    <line x1="4.22" y1="10.22" x2="5.64" y2="11.64"/>
    <line x1="1" y1="18" x2="3" y2="18"/>
    <line x1="21" y1="18" x2="23" y2="18"/>
    <line x1="18.36" y1="11.64" x2="19.78" y2="10.22"/>
  </svg>`,
  night: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="color:#a0b8e8">
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
  </svg>`,
};

/* ── Join ────────────────────────────────────────────────────────── */

joinForm.addEventListener('submit', async e => {
  e.preventDefault();
  joinError.hidden = true;
  const id = joinInput.value.trim().toUpperCase();
  if (id.length !== 6) { showErr('Enter 6-character session code'); return; }

  const probe = await fetch(`/api/session/${id}/probe`).catch(() => null);
  if (!probe || !probe.ok) { showErr('Session not found'); return; }

  state.sessionId = id;
  connect();
});

function showErr(msg) { joinError.textContent = msg; joinError.hidden = false; }

/* ── RTC ─────────────────────────────────────────────────────────── */

let rtc;

function connect() {
  rtc = new CartomancerRTC({
    role: 'table', sessionId: state.sessionId, baseUrl: location.origin,
  });
  rtc.onopen = () => {
    setDot('on');
    joinScreen.hidden = true;
    tableEl.hidden = false;
    hudId.textContent = state.sessionId;
    hudSep.hidden = false;
    rtc.send({ type: 'table_ready' });
  };
  rtc.onclose = () => setDot('off');
  rtc.onmessage = handleMsg;
  rtc.connect();
}

function setDot(s) { hudDot.className = `hud__dot hud__dot--${s}`; }

/* ── Messages ────────────────────────────────────────────────────── */

function handleMsg(msg) {
  switch (msg.type) {
    case 'session_state':  applyState(msg.payload); break;
    case 'map_select':
      if (state.locked) { state.pendingMapId = msg.payload.map_id; }
      else { annClearLocal(); loadMap(msg.payload.map_id); }
      break;
    case 'viewport':
      if (state.locked) { state.pendingVp = msg.payload; }
      else { applyViewport(msg.payload); drawMap(); drawEnv(); drawOv(); drawAnn(); }
      break;
    case 'grid_config':    applyGrid(msg.payload); break;
    case 'day_night':      Object.assign(state.dayNight, msg.payload); drawEnv(); drawOv(); updateHudTod(); break;
    case 'session_lock':   showCurtain(); break;
    case 'session_unlock': hideCurtain(); break;
    case 'fit_table':
      if (state.map && !state.locked) { fitMap(state.map); drawMap(); drawEnv(); drawOv(); drawAnn(); }
      break;
    // ── Annotations ──────────────────────────────────────────────── //
    case 'ann_begin':
      state.ann.active = { ...msg.payload, pts: [] };
      break;
    case 'ann_points':
      if (state.ann.active) {
        state.ann.active.pts.push(...msg.payload.pts);
        drawAnn();
      }
      break;
    case 'ann_end':
      if (state.ann.active) {
        state.ann.strokes.push(state.ann.active);
        state.ann.active = null;
        drawAnn();
      }
      break;
    case 'ann_undo':
      if (state.ann.active) { state.ann.active = null; }
      else { state.ann.strokes.pop(); }
      drawAnn();
      break;
    case 'ann_clear':
      annClearLocal();
      break;
  }
}

function annClearLocal() {
  state.ann.strokes = [];
  state.ann.active  = null;
  drawAnn();
}

/* ── Viewport / grid ─────────────────────────────────────────────── */

function applyViewport(vp) {
  state.vp.scale    = vp.scale;
  state.vp.rotation = vp.rotation;

  const tw = window.innerWidth, th = window.innerHeight;
  const sw = vp.sw, sh = vp.sh;

  if (sw && sh && vp.iw && vp.ih) {
    const imgW = vp.iw * vp.scale, imgH = vp.ih * vp.scale;
    const dmIcx = vp.x + imgW / 2, dmIcy = vp.y + imgH / 2;
    const offX = dmIcx - sw / 2, offY = dmIcy - sh / 2;
    const tIcx = tw / 2 + offX * (tw / sw);
    const tIcy = th / 2 + offY * (th / sh);
    state.vp.x = tIcx - imgW / 2;
    state.vp.y = tIcy - imgH / 2;
  } else {
    state.vp.x = vp.x;
    state.vp.y = vp.y;
  }
}

function applyGrid(g) {
  state.grid.enabled  = g.enabled;
  state.grid.cell_px  = g.cell_px  ?? g.cellPx  ?? state.grid.cell_px;
  state.grid.offset_x = g.offset_x ?? g.offsetX ?? state.grid.offset_x;
  state.grid.offset_y = g.offset_y ?? g.offsetY ?? state.grid.offset_y;
  state.grid.opacity  = g.opacity  ?? state.grid.opacity;
  drawOv();
}

function applyState(s) {
  applyGrid(s.grid);
  Object.assign(state.dayNight, s.day_night);
  state.locked = s.locked;
  updateHudTod();

  // Restore any strokes sent with session_state
  if (s.strokes) { state.ann.strokes = s.strokes; state.ann.active = null; }

  if (state.locked) {
    showCurtain();
    if (s.map_id && s.map_id !== state.mapId) state.pendingMapId = s.map_id;
    state.pendingVp = s.viewport;
    if (s.map_id && s.map_id !== state.mapId) {
      const img = new Image();
      img.onload = () => { state.map = img; state.mapId = s.map_id; };
      img.src = `/maps/${s.map_id}/med.jpg`;
    }
    drawMap(); drawEnv(); drawOv(); drawAnn();
  } else {
    hideCurtain();
    if (s.map_id && s.map_id !== state.mapId) {
      loadMap(s.map_id, false, s.viewport);
    } else {
      applyViewport(s.viewport);
      drawMap(); drawEnv(); drawOv(); drawAnn();
    }
  }
}

/* ── Curtain ─────────────────────────────────────────────────────── */

function showCurtain() {
  state.locked = true;
  curtainEl.hidden = false;
  curtainEl.classList.add('curtain--active');
}

function hideCurtain() {
  state.locked = false;
  curtainEl.classList.remove('curtain--active');

  const pendingMap = state.pendingMapId;
  const pendingVp  = state.pendingVp;
  state.pendingMapId = null;
  state.pendingVp    = null;

  if (pendingMap && pendingMap !== state.mapId) {
    loadMap(pendingMap, false, pendingVp);
  } else if (pendingVp) {
    applyViewport(pendingVp);
    drawMap(); drawEnv(); drawOv(); drawAnn();
  }

  setTimeout(() => {
    if (!state.locked) curtainEl.hidden = true;
  }, 900);
}

/* ── Canvas ──────────────────────────────────────────────────────── */

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  for (const c of [mapCanvas, envCanvas, ovCanvas, annCanvas]) { c.width = w; c.height = h; }
  drawMap(); drawEnv(); drawOv(); drawAnn();
}
window.addEventListener('resize', resize);
resize();

function drawMap() {
  const w = mapCanvas.width, h = mapCanvas.height;
  mapCtx.clearRect(0, 0, w, h);
  if (!state.map) return;
  const { x, y, scale, rotation } = state.vp;
  const iW = state.map.naturalWidth, iH = state.map.naturalHeight;
  const icx = x + iW * scale / 2;
  const icy = y + iH * scale / 2;
  mapCtx.save();
  mapCtx.translate(icx, icy);
  mapCtx.rotate(rotation || 0);
  mapCtx.translate(-iW * scale / 2, -iH * scale / 2);
  mapCtx.scale(scale, scale);
  mapCtx.drawImage(state.map, 0, 0);
  mapCtx.restore();
}

function drawEnv() {
  const w = envCanvas.width, h = envCanvas.height;
  envCtx.clearRect(0, 0, w, h);
  const { mode, intensity } = state.dayNight;
  if (mode === 'day') {
    const grad = envCtx.createRadialGradient(w * 0.78, h * 0.08, 0, w * 0.78, h * 0.08, w * 0.55);
    grad.addColorStop(0, 'rgba(255,220,140,0.09)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    envCtx.fillStyle = grad;
    envCtx.fillRect(0, 0, w, h);
  } else if (mode === 'dawn') {
    const t = (intensity || 50) / 100;
    const grad = envCtx.createRadialGradient(w * 0.2, h * 0.85, 0, w * 0.2, h * 0.85, w * 0.7);
    grad.addColorStop(0, `rgba(255,140,60,${0.12 * t})`);
    grad.addColorStop(0.4, `rgba(200,80,20,${0.06 * t})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    envCtx.fillStyle = grad;
    envCtx.fillRect(0, 0, w, h);
  } else if (mode === 'dusk') {
    const t = (intensity || 65) / 100;
    const grad = envCtx.createRadialGradient(w * 0.8, h * 0.82, 0, w * 0.8, h * 0.82, w * 0.7);
    grad.addColorStop(0, `rgba(240,100,30,${0.14 * t})`);
    grad.addColorStop(0.4, `rgba(160,40,10,${0.07 * t})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    envCtx.fillStyle = grad;
    envCtx.fillRect(0, 0, w, h);
  } else if (mode === 'night') {
    const t = (intensity || 80) / 100;
    const grad = envCtx.createRadialGradient(w * 0.15, h * 0.1, 0, w * 0.15, h * 0.1, w * 0.5);
    grad.addColorStop(0, `rgba(140,160,220,${0.07 * t})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    envCtx.fillStyle = grad;
    envCtx.fillRect(0, 0, w, h);
  }
}

function drawOv() {
  const w = ovCanvas.width, h = ovCanvas.height;
  ovCtx.clearRect(0, 0, w, h);
  const { mode, intensity } = state.dayNight;
  if (intensity > 0 && mode !== 'day') {
    const tints = {
      night: `rgba(5,5,30,${intensity * 0.0068})`,
      dusk:  `rgba(50,15,5,${intensity * 0.005})`,
      dawn:  `rgba(70,25,5,${intensity * 0.004})`,
    };
    ovCtx.fillStyle = tints[mode] || 'transparent';
    ovCtx.fillRect(0, 0, w, h);
  }
  const vig = ovCtx.createRadialGradient(w/2, h/2, h * 0.28, w/2, h/2, h * 0.78);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.45)');
  ovCtx.fillStyle = vig;
  ovCtx.fillRect(0, 0, w, h);
  if (state.grid.enabled) drawGrid(w, h);
}

function drawGrid(w, h) {
  const { cell_px, offset_x, offset_y, opacity } = state.grid;
  const { x, y, scale } = state.vp;
  const cell = cell_px * scale;
  const ox = ((offset_x * scale + x) % cell + cell) % cell;
  const oy = ((offset_y * scale + y) % cell + cell) % cell;
  const op = (opacity ?? 55) / 100;
  ovCtx.save();
  ovCtx.strokeStyle = `rgba(180,180,180,${op})`;
  ovCtx.lineWidth = 1.5;
  ovCtx.beginPath();
  for (let gx = ox; gx < w; gx += cell) { ovCtx.moveTo(gx, 0); ovCtx.lineTo(gx, h); }
  for (let gy = oy; gy < h; gy += cell) { ovCtx.moveTo(0, gy); ovCtx.lineTo(w, gy); }
  ovCtx.stroke();
  ovCtx.restore();
}

/* ── Annotation rendering ────────────────────────────────────────── */

function mapToScreen(mapX, mapY) {
  if (!state.map) return { sx: 0, sy: 0 };
  const { x, y, scale, rotation } = state.vp;
  const iW = state.map.naturalWidth, iH = state.map.naturalHeight;
  const icx = x + iW * scale / 2, icy = y + iH * scale / 2;
  const px = mapX * scale, py = mapY * scale;
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  return { sx: px * cos - py * sin + icx, sy: px * sin + py * cos + icy };
}

function drawAnn() {
  const w = annCanvas.width, h = annCanvas.height;
  annCtx.clearRect(0, 0, w, h);
  for (const s of state.ann.strokes) renderStroke(s);
  if (state.ann.active) renderStroke(state.ann.active);
}

function renderStroke(s) {
  if (!s.pts || s.pts.length < 1) return;
  annCtx.save();
  annCtx.lineCap = 'round';
  annCtx.lineJoin = 'round';
  if (s.eraser) {
    annCtx.globalCompositeOperation = 'destination-out';
    annCtx.strokeStyle = 'rgba(0,0,0,1)';
    annCtx.lineWidth = s.width;
  } else {
    annCtx.globalCompositeOperation = 'source-over';
    annCtx.globalAlpha = s.opacity ?? 1;
    annCtx.strokeStyle = s.color;
    annCtx.lineWidth = s.width;
  }
  const first = mapToScreen(s.pts[0].mapX, s.pts[0].mapY);
  annCtx.beginPath();
  annCtx.moveTo(first.sx, first.sy);
  if (s.pts.length === 1) {
    annCtx.lineTo(first.sx + 0.1, first.sy + 0.1);
  } else {
    for (let i = 1; i < s.pts.length; i++) {
      const p = mapToScreen(s.pts[i].mapX, s.pts[i].mapY);
      annCtx.lineTo(p.sx, p.sy);
    }
  }
  annCtx.stroke();
  annCtx.restore();
}

/* ── Map loading ─────────────────────────────────────────────────── */

function fitMap(img) {
  const w = window.innerWidth, h = window.innerHeight;
  const iW = img.naturalWidth, iH = img.naturalHeight;
  const s = Math.min(w / iW, h / iH);
  state.vp.scale    = s;
  state.vp.rotation = 0;
  state.vp.x        = (w - iW * s) / 2;
  state.vp.y        = (h - iH * s) / 2;
}

function loadMap(mapId, skipViewport = false, overrideVp = null) {
  state.mapId = mapId;
  const img = new Image();
  img.onload = () => {
    state.map = img;
    if (overrideVp) {
      applyViewport(overrideVp);
    } else if (!skipViewport) {
      if (!state.vp.scale || state.vp.scale === 1) fitMap(img);
    }
    drawMap(); drawEnv(); drawOv(); drawAnn();
  };
  img.src = `/maps/${mapId}/med.jpg`;
}

/* ── HUD time-of-day ─────────────────────────────────────────────── */

function updateHudTod() {
  hudTod.innerHTML = TOD_ICONS[state.dayNight.mode] || '';
}
