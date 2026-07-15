/* ══ GRIMOIRE DM ══════════════════════════════════════════════════ */

import { CartomancerRTC } from '/shared/script/rtc.js?v=23';

/* ── State ───────────────────────────────────────────────────────── */

const dm = {
  key:         localStorage.getItem('cm_key') || '',
  session:     null,
  library:     { maps: [], folders: [], favourites: [], campaign: [] },
  canUpload:   false,
  folderId:    '',          // current folder; '' = root, '__fav__' = favourites
  panel:       null,        // in-drawer action/move panel state
  rtc:         null,
  mapImg:      null,
  activeMapId: null,
  curtain:     false,
  vpLocked:    false,
  axisLock:    'none', // 'none' | 'h' | 'v' | 'rot'
  drawMode:    false,
  ann: {
    strokes:   [],          // committed strokes: {color,width,opacity,pts:[{mapX,mapY}]}
    active:    null,        // stroke being drawn right now
    color:     '#ff3333',
    width:     5,
    opacity:   1.0,
    erasing:   false,
    stylusDetected: false,
  },
  grid:        { enabled: false, cell_px: 50, offset_x: 0, offset_y: 0, opacity: 55 },
  dayNight:    { mode: 'day', intensity: 0 },
  // vp: x,y = screen-space top-left of the scaled image (rotation-independent)
  //     scale = pixels per image pixel
  //     rotation = radians, around the image centre in screen space
  vp:          { x: 0, y: 0, scale: 1, rotation: 0 },
};

/* ── DOM ─────────────────────────────────────────────────────────── */

const gate        = document.getElementById('gate');
const gateId      = document.getElementById('gate-id');
const gatePass    = document.getElementById('gate-pass');
const gateForm    = document.getElementById('gate-form');
const gateError   = document.getElementById('gate-error');
const gateForge   = document.getElementById('gate-forge');
const gateCreds   = document.getElementById('gate-creds');
const credsId     = document.getElementById('creds-id');
const credsPass   = document.getElementById('creds-pass');
const credsCopy   = document.getElementById('creds-copy');
const credsEnter  = document.getElementById('creds-enter');
const app         = document.getElementById('app');

const canvasWrap  = document.getElementById('canvas-wrap');
const mapCanvas   = document.getElementById('map-canvas');
const ovCanvas    = document.getElementById('overlay-canvas');
const annCanvas   = document.getElementById('ann-canvas');
const mapCtx      = mapCanvas.getContext('2d');
const ovCtx       = ovCanvas.getContext('2d');
const annCtx      = annCanvas.getContext('2d');
const noMap       = document.getElementById('no-map');

const tableDot    = document.getElementById('table-dot');
const statusId    = document.getElementById('status-id');
const sessionRotate = document.getElementById('session-rotate');
const logoutBtn     = document.getElementById('logout-btn');
const logoutModal   = document.getElementById('logout-modal');
const logoutCancel  = document.getElementById('logout-cancel');
const logoutConfirm = document.getElementById('logout-confirm');

const toolMaps    = document.getElementById('tool-maps');
const toolCampaign = document.getElementById('tool-campaign');
const toolRotCCW  = document.getElementById('tool-rot-ccw');
const toolRotCW   = document.getElementById('tool-rot-cw');
const toolGrid    = document.getElementById('tool-grid');
const toolCurtain = document.getElementById('tool-curtain');
const toolVpLock  = document.getElementById('tool-vplock');
const toolFit     = document.getElementById('tool-fit');
const toolDraw    = document.getElementById('tool-draw');
const annBar      = document.getElementById('ann-bar');
const annUndo     = document.getElementById('ann-undo');
const annClear    = document.getElementById('ann-clear');
const annErase    = document.getElementById('ann-erase');

const dnBar          = document.getElementById('daynight-bar');
const gridWrap       = document.getElementById('grid-slider-wrap');
const gridSlider     = document.getElementById('grid-size');
const gridVal        = document.getElementById('grid-size-val');
const gridOpSlider   = document.getElementById('grid-opacity');
const gridOpVal      = document.getElementById('grid-opacity-val');
const vpLockBadge    = document.getElementById('vp-lock-badge');
const toolAxisLock   = document.getElementById('tool-axis-lock');
const axisLockIcon   = document.getElementById('axis-lock-icon');

const drawerMaps  = document.getElementById('drawer-maps');
const mapsGrid    = document.getElementById('maps-grid');
const mapFile     = document.getElementById('map-file');
const uploadBar   = document.getElementById('upload-bar');
const uploadFill  = document.getElementById('upload-fill');
const drawerTitle = document.getElementById('drawer-title');
const newFolderBtn= document.getElementById('new-folder-btn');
const uploadBtn   = document.getElementById('upload-btn');
const breadcrumb  = document.getElementById('breadcrumb');
const panelView   = document.getElementById('drawer-panel');
const panelBack   = document.getElementById('panel-back');
const panelTitle  = document.getElementById('panel-title');
const panelList   = document.getElementById('panel-list');
const drawerCampaign = document.getElementById('drawer-campaign');
const campaignList   = document.getElementById('campaign-list');
const campSectionBtn = document.getElementById('camp-section-btn');
const textModal      = document.getElementById('text-modal');
const textModalTitle = document.getElementById('text-modal-title');
const textModalInput = document.getElementById('text-modal-input');
const textModalOk    = document.getElementById('text-modal-ok');
const textModalCancel= document.getElementById('text-modal-cancel');
const textModalSwatches = document.getElementById('text-modal-swatches');
const zoomIn      = document.getElementById('zoom-in');
const zoomOut     = document.getElementById('zoom-out');
const zoomVal     = document.getElementById('zoom-val');

/* ── Gate: auto-hyphen ───────────────────────────────────────────── */

gateId.addEventListener('input', () => {
  let v = gateId.value.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (v.length > 9) v = v.slice(0, 9);
  let fmt = '';
  for (let i = 0; i < v.length; i++) {
    if (i === 3 || i === 6) fmt += '-';
    fmt += v[i];
  }
  gateId.value = fmt;
});

/* ── Gate: login ─────────────────────────────────────────────────── */

if (dm.key) tryLogin(dm.key);

gateForm.addEventListener('submit', async e => {
  e.preventDefault();
  const id   = gateId.value.trim();
  const pass = gatePass.value;
  if (id.length < 11 || !pass) return;
  gateError.hidden = true;
  const ok = await loginWith(id, pass);
  if (!ok) { gateError.textContent = 'Invalid credentials'; gateError.hidden = false; }
});

// Verify id+password, then enter with the combined credential.
async function loginWith(id, pass) {
  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, password: pass }),
    });
    if (!res.ok) return false;
    enterPortal(`${id}:${pass}`);
    return true;
  } catch { return false; }
}

// Re-validate a stored credential string ("id:password" or a legacy bare id).
async function tryLogin(cred) {
  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: cred }),
    });
    if (!res.ok) { localStorage.removeItem('cm_key'); return false; }
    enterPortal(cred);
    return true;
  } catch { return false; }
}

function enterPortal(cred) {
  dm.key = cred;
  localStorage.setItem('cm_key', cred);
  gate.hidden = true;
  app.hidden  = false;
  resizeCanvases();
  loadLibrary();
  loadSession();
}

/* ── Gate: forge a new portal ────────────────────────────────────── */

gateForge.addEventListener('click', async () => {
  gateError.hidden = true;
  gateForge.disabled = true;
  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) throw new Error('register failed');
    const { id, password } = await res.json();
    credsId.value   = id;
    credsPass.value = password;
    gateForm.hidden  = true;
    gateCreds.hidden = false;
  } catch {
    gateError.textContent = 'Could not forge a portal — try again';
    gateError.hidden = false;
  } finally {
    gateForge.disabled = false;
  }
});

credsCopy.addEventListener('click', async () => {
  const text = `Grimoire portal\nID: ${credsId.value}\nPassword: ${credsPass.value}`;
  try { await navigator.clipboard.writeText(text); } catch {}
  credsCopy.textContent = 'Copied';
  setTimeout(() => { credsCopy.textContent = 'Copy'; }, 1500);
});

credsEnter.addEventListener('click', () => {
  loginWith(credsId.value, credsPass.value);
});

/* ── Canvas resize ───────────────────────────────────────────────── */

function resizeCanvases() {
  mapCanvas.width = ovCanvas.width = annCanvas.width  = window.innerWidth;
  mapCanvas.height = ovCanvas.height = annCanvas.height = window.innerHeight;
  redraw();
  redrawAnn();
}
window.addEventListener('resize', resizeCanvases);

/* ── Transform helpers ───────────────────────────────────────────────
 *
 * The canvas draw call is:
 *   ctx.save()
 *   ctx.translate(icx, icy)       // move to image centre in screen space
 *   ctx.rotate(rotation)
 *   ctx.translate(-iW*s/2, -iH*s/2)  // back to image top-left (rotated frame)
 *   ctx.scale(s, s)
 *   ctx.drawImage(img, 0, 0)
 *   ctx.restore()
 *
 * where icx = vp.x + iW*s/2,  icy = vp.y + iH*s/2
 *
 * This means vp.x/vp.y are ALWAYS the screen-space position of the
 * image top-left corner (as if rotation == 0), which makes pan trivial:
 *   vp.x += dx_screen;  vp.y += dy_screen;  // always correct
 *
 ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── */

function imgCenter(vp, img) {
  const s = vp.scale;
  return {
    icx: vp.x + img.naturalWidth  * s / 2,
    icy: vp.y + img.naturalHeight * s / 2,
  };
}

// Screen → map-pixel coords
function screenToMap(sx, sy, vp, img) {
  const { icx, icy } = imgCenter(vp, img);
  const cos = Math.cos(-vp.rotation), sin = Math.sin(-vp.rotation);
  const dx = sx - icx, dy = sy - icy;
  return {
    mapX: (dx * cos - dy * sin) / vp.scale,
    mapY: (dx * sin + dy * cos) / vp.scale,
  };
}

// Map-pixel → screen coords
function mapToScreen(mapX, mapY, vp, img) {
  const { icx, icy } = imgCenter(vp, img);
  const px = mapX * vp.scale, py = mapY * vp.scale;
  const cos = Math.cos(vp.rotation), sin = Math.sin(vp.rotation);
  return {
    sx: px * cos - py * sin + icx,
    sy: px * sin + py * cos + icy,
  };
}

/* ── Touch gestures ──────────────────────────────────────────────── */

const activeTouches = new Map();
let gesture = null;

canvasWrap.addEventListener('touchstart', onTouchStart, { passive: false });
canvasWrap.addEventListener('touchmove',  onTouchMove,  { passive: false });
canvasWrap.addEventListener('touchend',   onTouchEnd,   { passive: false });
canvasWrap.addEventListener('touchcancel',onTouchEnd,   { passive: false });

function onTouchStart(e) {
  e.preventDefault();
  for (const t of e.changedTouches) {
    activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
  }
  if (activeTouches.size === 2) {
    // Record start state for 2-finger tap detection
    twoFingerTap = { time: Date.now(), positions: new Map(activeTouches) };
    initGesture();
  } else if (activeTouches.size > 2) {
    twoFingerTap = null;
    initGesture();
  } else {
    twoFingerTap = null;
    gesture = null;
  }
}

function initGesture() {
  const [a, b] = [...activeTouches.values()];
  gesture = {
    prevDist: Math.hypot(b.x - a.x, b.y - a.y),
    prevVecX: b.x - a.x,
    prevVecY: b.y - a.y,
    // anchor in map-space, locked at gesture start
    anchor: dm.mapImg
      ? screenToMap((a.x + b.x) / 2, (a.y + b.y) / 2, dm.vp, dm.mapImg)
      : null,
  };
}

function onTouchMove(e) {
  e.preventDefault();

  const prev = new Map(activeTouches);
  for (const t of e.changedTouches) {
    if (activeTouches.has(t.identifier)) {
      activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
    }
  }

  // ── 1-finger pan (blocked in draw mode — use 2 fingers to pan) ── //
  if (activeTouches.size === 1) {
    if (!dm.drawMode) {
      const [id] = activeTouches.keys();
      const cur = activeTouches.get(id), old = prev.get(id);
      if (old) {
        let dx = cur.x - old.x, dy = cur.y - old.y;
        if (dm.axisLock === 'h') dy = 0;
        if (dm.axisLock === 'v') dx = 0;
        dm.vp.x += dx;
        dm.vp.y += dy;
        redraw(); throttleSend();
      }
    }
    return;
  }

  // ── 2-finger pinch+rotate ─────────────────────────────────────── //
  if (activeTouches.size >= 2 && gesture) {
    const [a, b] = [...activeTouches.values()];
    const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
    const dx = b.x - a.x, dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);

    // Zoom
    const zoomFactor = gesture.prevDist > 1 ? dist / gesture.prevDist : 1;
    const newScale   = Math.max(0.05, Math.min(10, dm.vp.scale * zoomFactor));

    // Rotation — only when fingers are well-separated to avoid noise, and not locked
    const pvx = gesture.prevVecX, pvy = gesture.prevVecY;
    let dRot = 0;
    if (dm.axisLock === 'none' && Math.hypot(pvx, pvy) > 80 && dist > 80) {
      const cross = pvx * dy - pvy * dx;
      const dot   = pvx * dx + pvy * dy;
      dRot = Math.atan2(cross, dot);
      dRot = Math.max(-0.05, Math.min(0.05, dRot));
    }
    const newRot = dm.vp.rotation + dRot;

    gesture.prevDist = dist;
    gesture.prevVecX = dx;
    gesture.prevVecY = dy;

    if (!dm.mapImg || !gesture.anchor) {
      // No image: just pan with midpoint delta
      const pmid = prev.size >= 2
        ? (() => { const [pa, pb] = [...prev.values()]; return { x:(pa.x+pb.x)/2, y:(pa.y+pb.y)/2 }; })()
        : { x: midX, y: midY };
      let pdx = midX - pmid.x, pdy = midY - pmid.y;
      if (dm.axisLock === 'h') pdy = 0;
      if (dm.axisLock === 'v') pdx = 0;
      dm.vp.x += pdx;
      dm.vp.y += pdy;
    } else {
      // Apply new scale+rotation, then reposition so anchor stays under midpoint.
      // For axis-locked pan: compute unconstrained position, then lock the translation delta.
      const newVp = { ...dm.vp, scale: newScale, rotation: newRot };
      const { sx, sy } = mapToScreen(gesture.anchor.mapX, gesture.anchor.mapY, newVp, dm.mapImg);
      let vpDx = midX - sx, vpDy = midY - sy;
      if (dm.axisLock === 'h') vpDy = 0;
      if (dm.axisLock === 'v') vpDx = 0;
      newVp.x += vpDx;
      newVp.y += vpDy;
      dm.vp = newVp;
    }

    redraw(); throttleSend();
  }
}

// 2-finger tap detection for undo
// Recorded when exactly 2 fingers are down: {time, positions: Map<id,{x,y}>}
let twoFingerTap = null;

function onTouchEnd(e) {
  // Snapshot current positions before deletion for movement check
  const snapBefore = new Map(activeTouches);

  for (const t of e.changedTouches) activeTouches.delete(t.identifier);
  gesture = null;
  if (activeTouches.size >= 2) initGesture();

  // 2-finger tap: both fingers just lifted (size goes 2→0 or 2→1 with 1 changed)
  if (twoFingerTap && snapBefore.size === 2) {
    const dt = Date.now() - twoFingerTap.time;
    if (dt < 350) {
      // Check neither finger moved more than 14px from where it started
      let moved = false;
      for (const [id, start] of twoFingerTap.positions) {
        const cur = snapBefore.get(id);
        if (cur && Math.hypot(cur.x - start.x, cur.y - start.y) > 14) { moved = true; break; }
      }
      if (!moved) {
        annUndoStroke();
        twoFingerTap = null;
        return;
      }
    }
    twoFingerTap = null;
  }
}

/* ── Pointer events: stylus draw + mouse pan ─────────────────────── */

let mouseDown = false, lastMX = 0, lastMY = 0;

canvasWrap.addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch') return;

  // Stylus: auto-enter draw mode; button 5 = eraser end on Apple Pencil
  if (e.pointerType === 'stylus') {
    if (!dm.ann.stylusDetected) {
      dm.ann.stylusDetected = true;
      if (!dm.drawMode) enterDrawMode();
    }
    if (!dm.drawMode) return;
    canvasWrap.setPointerCapture(e.pointerId);
    const isEraser = e.button === 5;
    annBegin(e.clientX, e.clientY, isEraser);
    return;
  }

  // Mouse pan
  if (dm.drawMode) {
    // In draw mode, mouse also draws
    canvasWrap.setPointerCapture(e.pointerId);
    annBegin(e.clientX, e.clientY, dm.ann.erasing);
    return;
  }
  mouseDown = true; lastMX = e.clientX; lastMY = e.clientY;
  canvasWrap.setPointerCapture(e.pointerId);
});

canvasWrap.addEventListener('pointermove', e => {
  if (e.pointerType === 'touch') return;

  if (e.pointerType === 'stylus') {
    if (dm.drawMode && dm.ann.active) annMove(e.clientX, e.clientY);
    return;
  }

  if (dm.drawMode && dm.ann.active) {
    annMove(e.clientX, e.clientY);
    return;
  }

  if (!mouseDown) return;
  let dx = e.clientX - lastMX, dy = e.clientY - lastMY;
  if (dm.axisLock === 'h') dy = 0;
  if (dm.axisLock === 'v') dx = 0;
  dm.vp.x += dx;
  dm.vp.y += dy;
  lastMX = e.clientX; lastMY = e.clientY;
  redraw(); throttleSend();
});

canvasWrap.addEventListener('pointerup', e => {
  if (e.pointerType === 'touch') return;
  if (dm.ann.active) { annEnd(); return; }
  mouseDown = false;
});
canvasWrap.addEventListener('pointercancel', e => {
  if (e.pointerType === 'touch') return;
  if (dm.ann.active) { annEnd(); return; }
  mouseDown = false;
});

/* ── Mouse wheel zoom ────────────────────────────────────────────── */

canvasWrap.addEventListener('wheel', e => {
  e.preventDefault();
  if (!dm.mapImg) return;
  const factor   = e.deltaY < 0 ? 1.08 : 0.93;
  const newScale = Math.max(0.05, Math.min(10, dm.vp.scale * factor));
  const anchor   = screenToMap(e.clientX, e.clientY, dm.vp, dm.mapImg);
  const newVp    = { ...dm.vp, scale: newScale };
  const { sx, sy } = mapToScreen(anchor.mapX, anchor.mapY, newVp, dm.mapImg);
  newVp.x += e.clientX - sx;
  newVp.y += e.clientY - sy;
  dm.vp = newVp;
  redraw(); throttleSend();
}, { passive: false });

/* ── Throttled send ──────────────────────────────────────────────── */

let vpTimer = null;
function throttleSend() {
  if (dm.vpLocked || vpTimer) return;
  vpTimer = setTimeout(() => { vpTimer = null; sendViewport(); }, 16);
}

function vpPayload() {
  const p = { ...dm.vp, sw: mapCanvas.width, sh: mapCanvas.height };
  if (dm.mapImg) { p.iw = dm.mapImg.naturalWidth; p.ih = dm.mapImg.naturalHeight; }
  return p;
}

function sendViewport() { sendCmd('viewport', vpPayload()); }

/* ── Rotation buttons (90° snap, rotate around image centre) ─────── */

function rotateAround(delta) {
  // Rotating changes vp.rotation but not the image centre's screen pos
  // (icx,icy stay fixed ↔ vp.x,vp.y stay fixed in new model)
  dm.vp.rotation += delta;
  redraw();
  if (!dm.vpLocked) sendViewport();
}

toolRotCCW.addEventListener('click', () => { if (dm.axisLock !== 'rot') rotateAround(-Math.PI / 2); });
toolRotCW.addEventListener('click',  () => { if (dm.axisLock !== 'rot') rotateAround( Math.PI / 2); });

/* ── Viewport Lock ───────────────────────────────────────────────── */

toolVpLock.addEventListener('click', () => {
  dm.vpLocked = !dm.vpLocked;
  toolVpLock.classList.toggle('tool--active', dm.vpLocked);
  vpLockBadge.hidden = !dm.vpLocked;
  if (!dm.vpLocked) sendViewport();
});

/* ── Fit — fills table screen corner-to-corner ───────────────────── */

toolFit.addEventListener('click', () => {
  if (!dm.mapImg) return;

  // Mirror the fit on the DM canvas
  const w = mapCanvas.width, h = mapCanvas.height;
  const iW = dm.mapImg.naturalWidth, iH = dm.mapImg.naturalHeight;
  const s = Math.min(w / iW, h / iH);
  animateToVp({ scale: s, rotation: 0, x: (w - iW * s) / 2, y: (h - iH * s) / 2 }, 300);

  // Only push to table if viewport isn't locked
  if (!dm.vpLocked) sendCmd('fit_table', {});
});

function animateToVp(target, ms) {
  const start = { ...dm.vp };
  const t0 = performance.now();
  function step(now) {
    const t = Math.min((now - t0) / ms, 1);
    const e = 1 - Math.pow(1 - t, 3);
    dm.vp.x        = start.x        + (target.x        - start.x)        * e;
    dm.vp.y        = start.y        + (target.y        - start.y)        * e;
    dm.vp.scale    = start.scale    + (target.scale    - start.scale)    * e;
    dm.vp.rotation = start.rotation + (target.rotation - start.rotation) * e;
    redraw();
    if (!dm.vpLocked) throttleSend();
    if (t < 1) requestAnimationFrame(step);
    else { dm.vp = { ...target }; redraw(); if (!dm.vpLocked) sendViewport(); }
  }
  requestAnimationFrame(step);
}

/* ── Zoom buttons ────────────────────────────────────────────────── */

function updateZoomVal() {
  zoomVal.textContent = Math.round(dm.vp.scale * 100) + '%';
}

function zoomBy(factor) {
  if (!dm.mapImg) {
    dm.vp.scale = Math.max(0.05, Math.min(10, dm.vp.scale * factor));
    redraw(); updateZoomVal(); throttleSend();
    return;
  }
  const w = mapCanvas.width, h = mapCanvas.height;
  const cx = w / 2, cy = h / 2;
  const newScale = Math.max(0.05, Math.min(10, dm.vp.scale * factor));
  const anchor   = screenToMap(cx, cy, dm.vp, dm.mapImg);
  const newVp    = { ...dm.vp, scale: newScale };
  const { sx, sy } = mapToScreen(anchor.mapX, anchor.mapY, newVp, dm.mapImg);
  newVp.x += cx - sx;
  newVp.y += cy - sy;
  dm.vp = newVp;
  redraw(); updateZoomVal(); throttleSend();
}

let zoomInterval = null;
function startZoom(f) { zoomBy(f); zoomInterval = setInterval(() => zoomBy(f), 80); }
function stopZoom()   { clearInterval(zoomInterval); zoomInterval = null; }

zoomIn.addEventListener('pointerdown',   e => { e.preventDefault(); startZoom(1.06); });
zoomOut.addEventListener('pointerdown',  e => { e.preventDefault(); startZoom(0.94); });
['pointerup','pointercancel'].forEach(ev => {
  zoomIn.addEventListener(ev, stopZoom);
  zoomOut.addEventListener(ev, stopZoom);
});

/* ── Drawing ─────────────────────────────────────────────────────── */

function redraw() {
  const w = mapCanvas.width, h = mapCanvas.height;
  mapCtx.clearRect(0, 0, w, h);
  ovCtx.clearRect(0, 0, w, h);
  updateZoomVal();

  if (!dm.mapImg) { noMap.style.display = 'flex'; return; }
  noMap.style.display = 'none';

  const { x, y, scale, rotation } = dm.vp;
  const iW = dm.mapImg.naturalWidth, iH = dm.mapImg.naturalHeight;
  const icx = x + iW * scale / 2;
  const icy = y + iH * scale / 2;

  mapCtx.save();
  mapCtx.translate(icx, icy);
  mapCtx.rotate(rotation);
  mapCtx.translate(-iW * scale / 2, -iH * scale / 2);
  mapCtx.scale(scale, scale);
  mapCtx.drawImage(dm.mapImg, 0, 0);
  mapCtx.restore();

  // Day/night overlay
  const { mode, intensity } = dm.dayNight;
  if (intensity > 0 && mode !== 'day') {
    const overlays = {
      night: `rgba(5,5,30,${intensity * 0.0072})`,
      dusk:  `rgba(60,20,5,${intensity * 0.0055})`,
      dawn:  `rgba(80,35,10,${intensity * 0.0045})`,
    };
    ovCtx.fillStyle = overlays[mode] || 'transparent';
    ovCtx.fillRect(0, 0, w, h);
  }

  // Grid
  if (dm.grid.enabled) {
    const cell = dm.grid.cell_px * scale;
    const ox = ((dm.grid.offset_x * scale + x) % cell + cell) % cell;
    const oy = ((dm.grid.offset_y * scale + y) % cell + cell) % cell;
    const op = (dm.grid.opacity ?? 55) / 100;
    ovCtx.save();
    ovCtx.strokeStyle = `rgba(180,180,180,${op})`;
    ovCtx.lineWidth = 1.5;
    ovCtx.beginPath();
    for (let gx = ox; gx < w; gx += cell) { ovCtx.moveTo(gx, 0); ovCtx.lineTo(gx, h); }
    for (let gy = oy; gy < h; gy += cell) { ovCtx.moveTo(0, gy); ovCtx.lineTo(w, gy); }
    ovCtx.stroke();
    ovCtx.restore();
  }

  // Annotations follow the map transform
  if (typeof redrawAnn === 'function') redrawAnn();
}

/* ── Annotation engine ───────────────────────────────────────────── */

// Redraw all committed strokes + active stroke onto annCanvas.
// Stroke width is fixed in screen pixels, independent of zoom.
function redrawAnn() {
  const w = annCanvas.width, h = annCanvas.height;
  annCtx.clearRect(0, 0, w, h);
  for (const s of dm.ann.strokes) drawStroke(annCtx, s);
  if (dm.ann.active) drawStroke(annCtx, dm.ann.active);
}

function drawStroke(ctx, s) {
  if (!s.pts || s.pts.length < 1) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (s.eraser) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
    ctx.lineWidth = s.width;
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = s.opacity ?? 1;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width;
  }

  const first = mapToScreenPt(s.pts[0]);
  ctx.beginPath();
  ctx.moveTo(first.sx, first.sy);
  if (s.pts.length === 1) {
    // Single dot
    ctx.lineTo(first.sx + 0.1, first.sy + 0.1);
  } else {
    for (let i = 1; i < s.pts.length; i++) {
      const p = mapToScreenPt(s.pts[i]);
      ctx.lineTo(p.sx, p.sy);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function mapToScreenPt(pt) {
  if (!dm.mapImg) return { sx: 0, sy: 0 };
  return mapToScreen(pt.mapX, pt.mapY, dm.vp, dm.mapImg);
}

function screenToMapPt(sx, sy) {
  if (!dm.mapImg) return { mapX: 0, mapY: 0 };
  return screenToMap(sx, sy, dm.vp, dm.mapImg);
}

// Throttled point batch sender
let annSendTimer = null;
let annPendingPts = [];

function annFlushPts() {
  if (!annPendingPts.length) return;
  sendCmd('ann_points', { pts: annPendingPts });
  annPendingPts = [];
  annSendTimer = null;
}

function annQueuePt(pt) {
  annPendingPts.push(pt);
  if (!annSendTimer) annSendTimer = setTimeout(annFlushPts, 16);
}

function annBegin(sx, sy, eraser = false) {
  const pt = screenToMapPt(sx, sy);
  const isEraser = eraser || dm.ann.erasing;
  const s = {
    color:   dm.ann.color,
    width:   isEraser ? Math.max(dm.ann.width * 3, 24) : dm.ann.width,
    opacity: isEraser ? 1 : (dm.ann.width >= 20 ? 0.35 : 1.0),
    eraser:  isEraser,
    pts:     [pt],
  };
  dm.ann.active = s;
  sendCmd('ann_begin', { color: s.color, width: s.width, opacity: s.opacity, eraser: s.eraser });
  annQueuePt(pt);
}

function annMove(sx, sy) {
  if (!dm.ann.active) return;
  const pt = screenToMapPt(sx, sy);
  dm.ann.active.pts.push(pt);
  redrawAnn();
  annQueuePt(pt);
}

function annEnd() {
  if (!dm.ann.active) return;
  annFlushPts();
  sendCmd('ann_end', {});
  dm.ann.strokes.push(dm.ann.active);
  dm.ann.active = null;
  redrawAnn();
}

function annUndoStroke() {
  if (!dm.ann.strokes.length && !dm.ann.active) return;
  if (dm.ann.active) { dm.ann.active = null; annFlushPts(); }
  else dm.ann.strokes.pop();
  sendCmd('ann_undo', {});
  redrawAnn();
}

function annClearAll() {
  dm.ann.strokes = [];
  dm.ann.active  = null;
  annFlushPts();
  sendCmd('ann_clear', {});
  redrawAnn();
}

/* ── Draw mode UI ────────────────────────────────────────────────── */

function enterDrawMode() {
  dm.drawMode = true;
  toolDraw.classList.add('tool--active');
  annBar.hidden = false;
  canvasWrap.style.cursor = 'crosshair';
}

function exitDrawMode() {
  dm.drawMode = false;
  toolDraw.classList.remove('tool--active');
  annBar.hidden = true;
  canvasWrap.style.cursor = '';
  if (dm.ann.active) annEnd();
}

toolDraw.addEventListener('click', () => {
  dm.drawMode ? exitDrawMode() : enterDrawMode();
});

// Color swatches
annBar.querySelectorAll('.ann-color').forEach(btn => {
  btn.addEventListener('click', () => {
    dm.ann.color = btn.dataset.color;
    dm.ann.erasing = false;
    annBar.querySelectorAll('.ann-color').forEach(b => b.classList.remove('ann-color--active'));
    annBar.querySelectorAll('.ann-tool').forEach(b => b.classList.remove('ann-tool--active'));
    btn.classList.add('ann-color--active');
  });
});
// Activate first color on load
annBar.querySelector('.ann-color')?.classList.add('ann-color--active');

// Brush sizes
annBar.querySelectorAll('.ann-brush').forEach(btn => {
  btn.addEventListener('click', () => {
    dm.ann.width = Number(btn.dataset.brush);
    dm.ann.erasing = false;
    annBar.querySelectorAll('.ann-brush').forEach(b => b.classList.remove('ann-brush--active'));
    annBar.querySelectorAll('.ann-tool').forEach(b => b.classList.remove('ann-tool--active'));
    btn.classList.add('ann-brush--active');
  });
});
// Activate medium brush on load
annBar.querySelectorAll('.ann-brush')[1]?.classList.add('ann-brush--active');

// Eraser
annErase.addEventListener('click', () => {
  dm.ann.erasing = !dm.ann.erasing;
  annBar.querySelectorAll('.ann-color').forEach(b => b.classList.remove('ann-color--active'));
  annBar.querySelectorAll('.ann-brush').forEach(b => b.classList.remove('ann-brush--active'));
  annErase.classList.toggle('ann-tool--active', dm.ann.erasing);
});

// Undo / Clear
annUndo.addEventListener('click', annUndoStroke);
annClear.addEventListener('click', () => {
  if (dm.ann.strokes.length === 0 && !dm.ann.active) return;
  if (!confirm('Clear all annotations?')) return;
  annClearAll();
});

/* ── Map loading ─────────────────────────────────────────────────── */

function fitToCanvas(img) {
  const w = mapCanvas.width, h = mapCanvas.height;
  const s = Math.min(w / img.naturalWidth, h / img.naturalHeight) * 0.92;
  dm.vp = { scale: s, rotation: 0,
    x: (w - img.naturalWidth  * s) / 2,
    y: (h - img.naturalHeight * s) / 2 };
}

function loadMapImage(mapId) {
  dm.activeMapId = mapId;
  // Clear annotations when switching maps
  dm.ann.strokes = [];
  dm.ann.active  = null;
  sendCmd('ann_clear', {});
  const img = new Image();
  img.onload = () => {
    dm.mapImg = img;
    fitToCanvas(img);
    redraw();
    redrawAnn();
    if (!dm.vpLocked) sendViewport();
  };
  img.src = `/maps/${mapId}/med.jpg`;
}

/* ── Toolbar toggles ─────────────────────────────────────────────── */

let activeDrawer = null;

function toggleDrawer(drawer, btn) {
  if (activeDrawer === drawer) {
    drawer.hidden = true; btn.classList.remove('tool--active'); activeDrawer = null; return;
  }
  if (activeDrawer) {
    activeDrawer.hidden = true;
    document.querySelectorAll('.tool').forEach(t => t.classList.remove('tool--active'));
  }
  drawer.hidden = false; btn.classList.add('tool--active'); activeDrawer = drawer;
}

toolMaps.addEventListener('click', () => {
  toggleDrawer(drawerMaps, toolMaps);
  if (!drawerMaps.hidden) renderDrawer();
});

canvasWrap.addEventListener('pointerdown', () => {
  if (activeDrawer) {
    activeDrawer.hidden = true;
    document.querySelectorAll('.tool').forEach(t => t.classList.remove('tool--active'));
    activeDrawer = null;
  }
}, { capture: true });

/* ── Grid ────────────────────────────────────────────────────────── */

let gridHideTimer = null;

toolGrid.addEventListener('click', () => {
  dm.grid.enabled = !dm.grid.enabled;
  toolGrid.classList.toggle('tool--active', dm.grid.enabled);
  dm.grid.enabled ? showGridSlider() : (gridWrap.hidden = true, clearTimeout(gridHideTimer));
  sendCmd('grid_config', dm.grid);
  redraw();
});

function showGridSlider() {
  // Sync display label to current step
  gridVal.textContent = GRID_STEPS[Number(gridSlider.value)];
  gridWrap.hidden = false;
  clearTimeout(gridHideTimer);
  gridHideTimer = setTimeout(() => { gridWrap.hidden = true; }, 3000);
}

const GRID_STEPS = [20, 50, 100, 150, 200];

gridSlider.addEventListener('input', () => {
  const px = GRID_STEPS[Number(gridSlider.value)];
  dm.grid.cell_px = px;
  gridVal.textContent = px;
  clearTimeout(gridHideTimer);
  gridHideTimer = setTimeout(() => { gridWrap.hidden = true; }, 2000);
  sendCmd('grid_config', dm.grid);
  redraw();
});

gridOpSlider.addEventListener('input', () => {
  dm.grid.opacity = Number(gridOpSlider.value);
  gridOpVal.textContent = gridOpSlider.value;
  clearTimeout(gridHideTimer);
  gridHideTimer = setTimeout(() => { gridWrap.hidden = true; }, 2000);
  sendCmd('grid_config', dm.grid);
  redraw();
});

/* ── Axis lock ────────────────────────────────────────────────────── */

const AXIS_ICONS = {
  none: `<line x1="5" y1="12" x2="19" y2="12"/><line x1="12" y1="5" x2="12" y2="19"/>`,
  h:    `<line x1="3" y1="12" x2="21" y2="12"/><path d="M7 8l-4 4 4 4"/><path d="M17 8l4 4-4 4"/>`,
  v:    `<line x1="12" y1="3" x2="12" y2="21"/><path d="M8 7l4-4 4 4"/><path d="M8 17l4 4 4-4"/>`,
  rot:  `<path d="M12 2a10 10 0 0 1 0 20"/><path d="M12 2a10 10 0 0 0 0 20"/><line x1="4" y1="4" x2="20" y2="20"/>`,
};

toolAxisLock.addEventListener('click', () => {
  const cycle = { none: 'h', h: 'v', v: 'rot', rot: 'none' };
  dm.axisLock = cycle[dm.axisLock];
  axisLockIcon.innerHTML = AXIS_ICONS[dm.axisLock];
  const active = dm.axisLock !== 'none';
  toolAxisLock.classList.toggle('zoom-btn--active', active);
});

/* ── Curtain ─────────────────────────────────────────────────────── */

toolCurtain.addEventListener('click', () => {
  dm.curtain = !dm.curtain;
  toolCurtain.classList.toggle('tool--danger', dm.curtain);
  sendCmd(dm.curtain ? 'session_lock' : 'session_unlock', {});
});

/* ── Day/Night ───────────────────────────────────────────────────── */

const DN_INTENSITY = { day: 0, dawn: 55, dusk: 65, night: 80 };

dnBar.querySelectorAll('.dn-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    dnBar.querySelectorAll('.dn-btn').forEach(b => b.classList.remove('dn-btn--active'));
    btn.classList.add('dn-btn--active');
    dm.dayNight.mode      = btn.dataset.mode;
    dm.dayNight.intensity = DN_INTENSITY[btn.dataset.mode];
    sendCmd('day_night', dm.dayNight);
    redraw();
  });
});

/* ── WebRTC ──────────────────────────────────────────────────────── */

function connectRTC(sessionId) {
  if (dm.rtc) dm.rtc.close();
  setDot('connecting');
  dm.rtc = new CartomancerRTC({ role: 'dm', sessionId, key: dm.key, baseUrl: location.origin });
  dm.rtc.onopen    = () => { setDot('on'); pushFullState(); };
  dm.rtc.onclose   = () => { setDot('off'); };
  dm.rtc.onmessage = msg => { if (msg.type === 'table_ready') pushFullState(); };
  dm.rtc.connect();
}

function setDot(state) {
  tableDot.className = `status-pill__dot status-pill__dot--${state}`;
}

// Auto-reconnect: if the table disconnects, reconnect after a short delay
setInterval(() => {
  if (dm.session && dm.rtc && !dm.rtc.connected) {
    // Only re-trigger if the RTC itself isn't already mid-reconnect
    // The CartomancerRTC already has its own exponential backoff reconnect,
    // but if it fails to recover after 30s we force a fresh connect.
  }
}, 30000);

function pushFullState() {
  if (!dm.session || !dm.rtc) return;
  dm.rtc.send({ type: 'session_state', payload: {
    map_id:    dm.activeMapId || dm.session.map_id,
    viewport:  vpPayload(),
    grid:      dm.grid,
    day_night: dm.dayNight,
    locked:    dm.curtain,
    strokes:   dm.ann.strokes,
  }});
}

async function sendCmd(type, payload = {}) {
  if (!dm.session) return;
  fetch(`/api/session/${dm.session.session_id}/cmd`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Account-Key': dm.key },
    body: JSON.stringify({ type, payload }),
  }).catch(() => {});
  dm.rtc?.send({ type, payload });
}

/* ── Session ─────────────────────────────────────────────────────── */

async function loadSession() {
  try {
    const r = await fetch('/api/session/mine', { headers: { 'X-Account-Key': dm.key } });
    if (!r.ok) return;
    openSession(await r.json());
  } catch {}
}

sessionRotate.addEventListener('click', async () => {
  if (!confirm('Generate a new session code? The table will need to re-join.')) return;
  try {
    const r = await fetch('/api/session/mine/rotate', {
      method: 'POST', headers: { 'X-Account-Key': dm.key },
    });
    if (!r.ok) return;
    openSession(await r.json());
  } catch {}
});

/* ── Logout ──────────────────────────────────────────────────────── */

logoutBtn.addEventListener('click', () => { logoutModal.hidden = false; });
logoutCancel.addEventListener('click', () => { logoutModal.hidden = true; });
logoutModal.addEventListener('click', e => { if (e.target === logoutModal) logoutModal.hidden = true; });

logoutConfirm.addEventListener('click', () => {
  dm.rtc?.close();
  localStorage.removeItem('cm_key');
  location.reload();
});

function openSession(sess) {
  dm.session = sess;
  statusId.textContent = sess.session_id;
  sessionRotate.hidden = false;
  connectRTC(sess.session_id);
  if (sess.map_id && sess.map_id !== dm.activeMapId) loadMapImage(sess.map_id);
}

/* ── Maps: library, folders, favourites ──────────────────────────── */

const FAV_ID = '__fav__';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function hdrJSON() { return { 'Content-Type': 'application/json', 'X-Account-Key': dm.key }; }

async function loadLibrary() {
  try {
    const r = await fetch('/api/library', { headers: { 'X-Account-Key': dm.key } });
    const d = await r.json();
    dm.library = { maps: d.maps || [], folders: d.folders || [], favourites: d.favourites || [], campaign: d.campaign || [] };
    dm.canUpload = !!d.can_upload;
  } catch {
    dm.library = { maps: [], folders: [], favourites: [], campaign: [] };
    dm.canUpload = false;
  }
  newFolderBtn.hidden = !dm.canUpload;
  uploadBtn.hidden    = !dm.canUpload;
  // current folder may have been deleted by another DM — fall back to root
  if (dm.folderId !== '' && dm.folderId !== FAV_ID && !folderById(dm.folderId)) dm.folderId = '';
  renderDrawer();
}

/* data helpers */
const mapById    = id  => dm.library.maps.find(m => m.id === id);
const folderById = id  => dm.library.folders.find(f => f.id === id);
const foldersIn  = pid => dm.library.folders.filter(f => (f.parent_id || '') === pid)
                            .sort((a, b) => a.name.localeCompare(b.name));
const mapsIn     = fid => dm.library.maps.filter(m => (m.folder_id || '') === fid)
                            .sort((a, b) => a.original_name.localeCompare(b.original_name));
const isFav      = id  => dm.library.favourites.includes(id);

function orient(m) {
  const w = m.width || 0, h = m.height || 0;
  if (!w || !h) return ICON_SQUARE;
  const r = w / h;
  if (r > 1.15) return ICON_LAND;
  if (r < 0.87) return ICON_PORT;
  return ICON_SQUARE;
}

function folderPath(fid) {
  const path = []; let cur = fid, guard = 0;
  while (cur && guard++ < 64) { const f = folderById(cur); if (!f) break; path.unshift(f); cur = f.parent_id; }
  return path;
}

/* render */
function renderDrawer() {
  dm.panel = null;
  panelView.hidden = true;
  mapsGrid.hidden = false;
  renderBreadcrumb();

  let html = '';
  if (dm.folderId === FAV_ID) {
    drawerTitle.textContent = 'Favourites';
    const favs = dm.library.favourites.map(mapById).filter(Boolean);
    html = favs.length
      ? favs.map(mapCardHTML).join('')
      : '<p class="drawer__empty">No favourites yet — tap the ★ on a map</p>';
  } else {
    drawerTitle.textContent = 'Maps';
    const subs = foldersIn(dm.folderId);
    const maps = mapsIn(dm.folderId);
    if (dm.folderId === '') html += favFolderCardHTML();
    html += subs.map(folderCardHTML).join('');
    html += maps.map(mapCardHTML).join('');
    if (!subs.length && !maps.length && dm.folderId !== '') html += '<p class="drawer__empty">Empty folder</p>';
  }
  mapsGrid.innerHTML = html;
  wireGrid();
}

function renderBreadcrumb() {
  if (dm.folderId === '') { breadcrumb.hidden = true; breadcrumb.innerHTML = ''; return; }
  breadcrumb.hidden = false;
  const segs = [`<button class="breadcrumb__seg" data-go="">Maps</button>`];
  if (dm.folderId === FAV_ID) {
    segs.push(`<span class="breadcrumb__sep">/</span><span class="breadcrumb__seg breadcrumb__seg--current">★ Favourites</span>`);
  } else {
    folderPath(dm.folderId).forEach((f, i, arr) => {
      segs.push(`<span class="breadcrumb__sep">/</span>`);
      segs.push(i === arr.length - 1
        ? `<span class="breadcrumb__seg breadcrumb__seg--current">${esc(f.name)}</span>`
        : `<button class="breadcrumb__seg" data-go="${f.id}">${esc(f.name)}</button>`);
    });
  }
  breadcrumb.innerHTML = segs.join('');
  breadcrumb.querySelectorAll('[data-go]').forEach(b => {
    b.addEventListener('click', () => { dm.folderId = b.dataset.go; renderDrawer(); });
    if (dm.canUpload && dm.folderId !== FAV_ID) bindDropTarget(b, id => moveMapTo(id, b.dataset.go));
  });
}

/* card templates */
function favFolderCardHTML() {
  return `<div class="folder-card folder-card--fav" data-fav="1">
    <span class="folder-card__icon">${ICON_STAR}</span>
    <span class="folder-card__name">Favourites</span>
  </div>`;
}
function folderCardHTML(f) {
  const more = dm.canUpload
    ? `<button class="folder-card__more" data-folder-more="${f.id}" aria-label="Folder options">${ICON_DOTS}</button>` : '';
  return `<div class="folder-card" data-folder="${f.id}">
    <span class="folder-card__icon">${ICON_FOLDER}</span>
    <span class="folder-card__name">${esc(f.name)}</span>${more}
  </div>`;
}
function mapCardHTML(m) {
  const fav = isFav(m.id);
  const star = `<button class="map-card__star ${fav ? 'map-card__star--on' : ''}" data-star="${m.id}" aria-label="Favourite">${ICON_STAR}</button>`;
  const camp = `<button class="map-card__camp ${isInCampaign(m.id) ? 'map-card__camp--on' : ''}" data-camp="${m.id}" aria-label="Add to campaign">${ICON_FLAG}</button>`;
  const move = (dm.canUpload && dm.folderId !== FAV_ID)
    ? `<button class="map-card__move" data-move-map="${m.id}" aria-label="Move">${ICON_MOVE}</button>` : '';
  return `<div class="map-card ${dm.activeMapId === m.id ? 'map-card--active' : ''}" data-id="${m.id}" draggable="true">
    <img class="map-card__img" src="/maps/${m.id}/thumb.jpg" loading="lazy" alt="${esc(m.original_name)}" />
    <span class="map-card__name">${orient(m)}${esc(m.original_name)}</span>
    ${star}${camp}${move}
    <button class="map-card__del" data-del="${m.id}" aria-label="Delete">✕</button>
  </div>`;
}

/* wiring */
function wireGrid() {
  mapsGrid.querySelectorAll('.folder-card[data-folder]').forEach(card => {
    card.addEventListener('click', e => {
      if (e.target.closest('[data-folder-more]')) return;
      dm.folderId = card.dataset.folder; renderDrawer();
    });
    if (dm.canUpload) bindDropTarget(card, id => moveMapTo(id, card.dataset.folder));
  });
  mapsGrid.querySelectorAll('[data-fav]').forEach(card => {
    card.addEventListener('click', () => { dm.folderId = FAV_ID; renderDrawer(); });
    bindDropTarget(card, id => favSet(id, true));
  });
  mapsGrid.querySelectorAll('[data-folder-more]').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); openFolderActions(b.dataset.folderMore); }));

  mapsGrid.querySelectorAll('.map-card').forEach(card => {
    card.addEventListener('click', e => {
      if (e.target.closest('[data-del],[data-star],[data-move-map],[data-camp]')) return;
      selectMap(card.dataset.id);
    });
    bindMapDrag(card);
  });
  mapsGrid.querySelectorAll('[data-star]').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); toggleFav(b.dataset.star); }));
  mapsGrid.querySelectorAll('[data-camp]').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); toggleCampaignMap(b.dataset.camp); }));
  mapsGrid.querySelectorAll('[data-move-map]').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); openMovePicker('map', b.dataset.moveMap); }));
  mapsGrid.querySelectorAll('[data-del]').forEach(b =>
    b.addEventListener('click', async e => {
      e.stopPropagation();
      if (!confirm('Delete map?')) return;
      const res = await fetch(`/api/maps/${b.dataset.del}`, { method: 'DELETE', headers: { 'X-Account-Key': dm.key } });
      if (res.status === 403) alert('Only the uploader or an admin can delete this map.');
      loadLibrary();
    }));
}

/* favourites */
async function favSet(mapId, on) {
  try {
    const r = await fetch('/api/favourites', { method: 'POST', headers: hdrJSON(), body: JSON.stringify({ map_id: mapId, on }) });
    if (r.ok) dm.library.favourites = (await r.json()).favourites || [];
  } catch {}
  renderDrawer();
}
const toggleFav = mapId => favSet(mapId, !isFav(mapId));

async function moveMapTo(mapId, folderId) {
  try {
    await fetch(`/api/maps/${mapId}/move`, { method: 'POST', headers: hdrJSON(), body: JSON.stringify({ folder_id: folderId }) });
  } catch {}
  await loadLibrary();
}

/* drag-and-drop: drag a map onto a folder card, the Favourites card, or a
   breadcrumb crumb. Touch has no native DnD — the move button covers that. */
let dragMapId = null;
function bindMapDrag(card) {
  card.addEventListener('dragstart', e => {
    dragMapId = card.dataset.id;
    card.classList.add('map-card--dragging');
    try { e.dataTransfer.setData('text/plain', dragMapId); e.dataTransfer.effectAllowed = 'move'; } catch {}
  });
  card.addEventListener('dragend', () => { card.classList.remove('map-card--dragging'); dragMapId = null; });
}
function bindDropTarget(el, onDrop) {
  el.addEventListener('dragover', e => { if (dragMapId) { e.preventDefault(); el.classList.add('folder-card--drop'); } });
  el.addEventListener('dragleave', () => el.classList.remove('folder-card--drop'));
  el.addEventListener('drop', e => {
    e.preventDefault(); el.classList.remove('folder-card--drop');
    if (dragMapId) onDrop(dragMapId);
  });
}

/* in-drawer panel: folder actions + move-destination picker */
function showPanel(title) {
  panelTitle.textContent = title;
  mapsGrid.hidden = true;
  breadcrumb.hidden = true;
  panelView.hidden = false;
}

function openFolderActions(folderId) {
  const f = folderById(folderId); if (!f) return;
  dm.panel = { mode: 'actions', id: folderId };
  showPanel(f.name);
  panelList.innerHTML = `
    <button class="panel-item" data-act="rename">${ICON_RENAME} Rename</button>
    <button class="panel-item" data-act="move">${ICON_MOVE} Move to…</button>
    <button class="panel-item panel-item--danger" data-act="delete">${ICON_TRASH} Delete folder</button>`;
  panelList.querySelector('[data-act="rename"]').onclick = async () => {
    const name = await askText('Rename folder', f.name); if (name == null || !name.trim()) return;
    await fetch(`/api/folders/${folderId}`, { method: 'POST', headers: hdrJSON(), body: JSON.stringify({ name }) });
    await loadLibrary();
  };
  panelList.querySelector('[data-act="move"]').onclick = () => openMovePicker('folder', folderId);
  panelList.querySelector('[data-act="delete"]').onclick = async () => {
    if (!confirm(`Delete “${f.name}”? Its maps and subfolders move to the parent.`)) return;
    await fetch(`/api/folders/${folderId}`, { method: 'DELETE', headers: { 'X-Account-Key': dm.key } });
    await loadLibrary();
  };
}

function openMovePicker(type, id) {
  dm.panel = { mode: 'move', type, id };
  showPanel('Move to…');
  const excluded = new Set();
  if (type === 'folder') { const collect = pid => { excluded.add(pid); foldersIn(pid).forEach(c => collect(c.id)); }; collect(id); }
  const current = type === 'map' ? (mapById(id)?.folder_id || '') : (folderById(id)?.parent_id || '');
  const rows = [{ id: '', name: 'Maps (root)', depth: 0 }];
  const walk = (pid, depth) => foldersIn(pid).forEach(f => {
    if (!excluded.has(f.id)) { rows.push({ id: f.id, name: f.name, depth }); walk(f.id, depth + 1); }
  });
  walk('', 1);
  panelList.innerHTML = rows.map(r =>
    `<button class="panel-item${r.id === current ? ' panel-item--current' : ''}" data-dest="${r.id}" style="padding-left:${12 + r.depth * 14}px">${ICON_FOLDER_SM} ${esc(r.name)}</button>`
  ).join('');
  panelList.querySelectorAll('[data-dest]').forEach(b =>
    b.addEventListener('click', async () => {
      const dest = b.dataset.dest;
      if (type === 'map') await fetch(`/api/maps/${id}/move`, { method: 'POST', headers: hdrJSON(), body: JSON.stringify({ folder_id: dest }) });
      else await fetch(`/api/folders/${id}`, { method: 'POST', headers: hdrJSON(), body: JSON.stringify({ parent_id: dest }) });
      await loadLibrary();
    }));
}

panelBack.addEventListener('click', () => renderDrawer());

/* select / new folder / upload */
// activateMap pushes a map to the table without touching any drawer.
function activateMap(mapId) {
  loadMapImage(mapId);
  sendCmd('map_select', { map_id: mapId });
  dm.activeMapId = mapId;
}

// selectMap = activate + close the Maps drawer (grid selection).
function selectMap(mapId) {
  activateMap(mapId);
  renderDrawer();
  drawerMaps.hidden = true;
  toolMaps.classList.remove('tool--active');
  activeDrawer = null;
}

newFolderBtn.addEventListener('click', async () => {
  const name = await askText('New folder', '', 'Folder name'); if (name == null || !name.trim()) return;
  const parent_id = dm.folderId === FAV_ID ? '' : dm.folderId;
  await fetch('/api/folders', { method: 'POST', headers: hdrJSON(), body: JSON.stringify({ name, parent_id }) });
  await loadLibrary();
});

uploadBtn.addEventListener('click', () => mapFile.click());
mapFile.addEventListener('change', async () => {
  const file = mapFile.files[0]; if (!file) return;
  mapFile.value = '';
  const fd = new FormData(); fd.append('map', file);
  const fid = dm.folderId === FAV_ID ? '' : dm.folderId;
  if (fid) fd.append('folder_id', fid);
  uploadBar.hidden = false; uploadFill.style.width = '30%';
  try {
    const res = await fetch('/api/maps', { method: 'POST', headers: { 'X-Account-Key': dm.key }, body: fd });
    uploadFill.style.width = res.ok ? '100%' : '0%';
    if (res.status === 403) alert('Uploads are disabled for this account. Ask the admin to enable them.');
    await loadLibrary();
    setTimeout(() => { uploadBar.hidden = true; uploadFill.style.width = '0%'; }, 800);
  } catch { setTimeout(() => { uploadBar.hidden = true; }, 1500); }
});

/* ── Styled text prompt (replaces window.prompt) ─────────────────── */

const SECTION_COLORS = ['#3a3a44', '#e9e2d4', '#c2453d', '#5aa472', '#d8a31e', '#9a6cd0'];

let textModalResolve = null;
let textModalMode = 'text';     // 'text' | 'section'
let textModalGetColor = () => '';

function askText(title, value = '', placeholder = '') {
  return new Promise(resolve => {
    textModalResolve = resolve;
    textModalMode = 'text';
    textModalSwatches.hidden = true;
    textModalTitle.textContent = title;
    textModalInput.value = value;
    textModalInput.placeholder = placeholder;
    textModal.hidden = false;
    setTimeout(() => { textModalInput.focus(); textModalInput.select(); }, 30);
  });
}

// askSection — text + optional colour; resolves {text, color} or null.
function askSection(title, value = '', color = '') {
  return new Promise(resolve => {
    textModalResolve = resolve;
    textModalMode = 'section';
    textModalTitle.textContent = title;
    textModalInput.value = value;
    textModalInput.placeholder = 'e.g. Taverns';
    let sel = color;
    textModalGetColor = () => sel;
    textModalSwatches.hidden = false;
    textModalSwatches.innerHTML = SECTION_COLORS.map(c =>
      `<button class="swatch ${c === sel ? 'swatch--on' : ''}" style="background:${c}" data-color="${c}" aria-label="colour"></button>`).join('');
    textModalSwatches.querySelectorAll('[data-color]').forEach(b =>
      b.addEventListener('click', () => {
        sel = (sel === b.dataset.color) ? '' : b.dataset.color;   // tap again to clear
        textModalSwatches.querySelectorAll('.swatch').forEach(s => s.classList.toggle('swatch--on', s.dataset.color === sel));
      }));
    textModal.hidden = false;
    setTimeout(() => { textModalInput.focus(); textModalInput.select(); }, 30);
  });
}

function closeTextModal(confirmed) {
  if (textModal.hidden) return;
  textModal.hidden = true;
  textModalSwatches.hidden = true;
  const r = textModalResolve; textModalResolve = null;
  if (!r) return;
  if (!confirmed) { r(null); return; }
  if (textModalMode === 'section') r({ text: textModalInput.value, color: textModalGetColor() });
  else r(textModalInput.value);
}
textModalOk.addEventListener('click', () => closeTextModal(true));
textModalCancel.addEventListener('click', () => closeTextModal(false));
textModal.addEventListener('click', e => { if (e.target === textModal) closeTextModal(false); });
textModalInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); closeTextModal(true); }
  else if (e.key === 'Escape') { e.preventDefault(); closeTextModal(false); }
});

/* ── Campaign: ordered playlist with collapsible sections ────────── */

const isInCampaign = mapId => dm.library.campaign.some(i => i.type === 'map' && i.map_id === mapId);
const campItem = id => dm.library.campaign.find(i => i.id === id);
const newItemId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

async function persistCampaign() {
  try {
    const r = await fetch('/api/campaign', { method: 'POST', headers: hdrJSON(), body: JSON.stringify({ items: dm.library.campaign }) });
    if (r.ok) dm.library.campaign = (await r.json()).campaign || [];
  } catch {}
}

async function toggleCampaignMap(mapId) {
  if (isInCampaign(mapId)) {
    dm.library.campaign = dm.library.campaign.filter(i => !(i.type === 'map' && i.map_id === mapId));
  } else {
    // Insert at the end of the leading "loose" region (before the first
    // section header) so a collapsed section never swallows new additions.
    const item = { id: newItemId(), type: 'map', map_id: mapId };
    const firstHeader = dm.library.campaign.findIndex(i => i.type === 'header');
    if (firstHeader === -1) dm.library.campaign.push(item);
    else dm.library.campaign.splice(firstHeader, 0, item);
  }
  await persistCampaign();
  renderDrawer();                                   // refresh the map-card flag
  if (!drawerCampaign.hidden) renderCampaign();
}

function renderCampaign() {
  const items = dm.library.campaign;
  let html = '', n = 0, collapsed = false, color = '';
  for (const it of items) {
    if (it.type === 'header') {
      collapsed = !!it.collapsed;
      color = it.color || '';
      html += campHeaderHTML(it);
    } else if (it.type === 'map') {
      const m = mapById(it.map_id);
      if (!m) continue;             // deleted map — server prunes on next save
      n++;
      html += campRowHTML(it, m, n, collapsed, color);
    }
  }
  campaignList.innerHTML = items.length ? html
    : '<p class="drawer__empty">No maps yet — tap the ⚑ on a map to add it</p>';
  wireCampaign();
  // disable the up arrow on the first row and the down arrow on the last
  const rows = campaignList.querySelectorAll('[data-item]');
  if (rows.length) {
    rows[0].querySelector('[data-up]')?.setAttribute('disabled', '');
    rows[rows.length - 1].querySelector('[data-down]')?.setAttribute('disabled', '');
  }
}

function campArrows() {
  return `<span class="camp-arrows">
    <button class="camp-arrow" data-up aria-label="Move up">${ICON_UP}</button>
    <button class="camp-arrow" data-down aria-label="Move down">${ICON_DOWN}</button>
  </span>`;
}

function campRowHTML(it, m, n, hidden, color) {
  const style = color ? ` style="--sec:${color}"` : '';
  return `<div class="camp-row ${dm.activeMapId === m.id ? 'camp-row--active' : ''} ${hidden ? 'camp-row--hidden' : ''}" data-item="${it.id}" data-map="${m.id}"${style}>
    ${campArrows()}
    <span class="camp-row__num">${n}</span>
    <img class="camp-row__thumb" src="/maps/${m.id}/thumb.jpg" loading="lazy" alt="" />
    <button class="camp-row__load" data-load aria-label="Load to table">${ICON_LOAD}</button>
    <button class="camp-row__del" data-remove aria-label="Remove">${ICON_TRASH}</button>
  </div>`;
}

function campHeaderHTML(it) {
  const style = it.color ? ` style="--sec:${it.color}"` : '';
  return `<div class="camp-header ${it.collapsed ? 'camp-header--collapsed' : ''}" data-item="${it.id}"${style}>
    ${campArrows()}
    <button class="camp-header__toggle" data-collapse aria-label="Collapse">${ICON_CHEVRON}</button>
    <span class="camp-header__dot"></span>
    <span class="camp-header__title" data-title>${esc(it.title)}</span>
    <button class="camp-row__del" data-remove aria-label="Remove">${ICON_TRASH}</button>
  </div>`;
}

function wireCampaign() {
  const itemOf = el => el.closest('[data-item]').dataset.item;
  campaignList.querySelectorAll('[data-up]').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); moveItem(itemOf(b), -1); }));
  campaignList.querySelectorAll('[data-down]').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); moveItem(itemOf(b), 1); }));
  campaignList.querySelectorAll('[data-load]').forEach(b =>
    b.addEventListener('click', e => {
      e.stopPropagation();
      activateMap(b.closest('[data-item]').dataset.map);
      renderCampaign();                              // keep drawer open; refresh highlight
    }));
  campaignList.querySelectorAll('[data-collapse]').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); toggleSection(itemOf(b)); }));
  campaignList.querySelectorAll('[data-title]').forEach(t =>
    t.addEventListener('click', e => { e.stopPropagation(); renameSection(itemOf(t)); }));
  campaignList.querySelectorAll('[data-remove]').forEach(b =>
    b.addEventListener('click', e => { e.stopPropagation(); removeItem(itemOf(b)); }));
}

async function moveItem(id, dir) {
  const items = dm.library.campaign;
  const i = items.findIndex(x => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
  await persistCampaign(); renderCampaign();
}

async function toggleSection(id) {
  const it = campItem(id); if (!it) return;
  it.collapsed = !it.collapsed;
  await persistCampaign(); renderCampaign();
}
async function renameSection(id) {
  const it = campItem(id); if (!it) return;
  const res = await askSection('Edit section', it.title, it.color || '');
  if (!res) return;
  it.title = res.text; it.color = res.color;
  await persistCampaign(); renderCampaign();
}
async function removeItem(id) {
  dm.library.campaign = dm.library.campaign.filter(i => i.id !== id);
  await persistCampaign(); renderCampaign(); renderDrawer();
}

campSectionBtn.addEventListener('click', async () => {
  const res = await askSection('New section');
  if (!res || !res.text.trim()) return;
  dm.library.campaign.push({ id: newItemId(), type: 'header', title: res.text, color: res.color, collapsed: false });
  await persistCampaign(); renderCampaign();
});

toolCampaign.addEventListener('click', () => {
  toggleDrawer(drawerCampaign, toolCampaign);
  if (!drawerCampaign.hidden) renderCampaign();
});

/* inline icons */
const ICON_STAR ='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><polygon points="12 2 15 9 22 9.3 16.5 14 18.5 21 12 17 5.5 21 7.5 14 2 9.3 9 9"/></svg>';
const ICON_FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>';
const ICON_FOLDER_SM = ICON_FOLDER;
const ICON_DOTS = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
const ICON_MOVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/><polyline points="12 11 15 14 12 17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>';
const ICON_RENAME = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>';
const ICON_LAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="20" height="12" rx="1.5"/></svg>';
const ICON_PORT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="2" width="12" height="20" rx="1.5"/></svg>';
const ICON_SQUARE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="1.5"/></svg>';
const ICON_FLAG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 21V4"/><path d="M5 4h12l-2.5 3.5L17 11H5"/></svg>';
const ICON_GRIP = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/></svg>';
const ICON_CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>';
const ICON_LOAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';
const ICON_UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="6 15 12 9 18 15"/></svg>';
const ICON_DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="6 9 12 15 18 9"/></svg>';
