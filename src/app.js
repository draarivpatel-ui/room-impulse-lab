/* Room Impulse Lab UI controller. ES module, zero dependencies, offline.
 * Audio policy: no AudioContext is ever created on page load. Every audio
 * path (playback, auralization) exists only inside a real user click. */
import {
  SURFACE_IDS, MATERIALS, MAX_PANELS, materialById
} from './acoustics.js';
import { simulate } from './sim.js';
import { encodeWav, toCsv, rt60Rows, pathRows, exportJson } from './export.js';
import { drawPlan, drawWaveform, drawDecay, drawBands } from './charts.js';
import { clarityRating } from './clarity.js';
import { renderRayPlan } from './raysvg.js';
import { buildReport, reportJson, clarityRows, ansiRows } from './report.js';
import { encodeState, decodeState } from './urlstate.js';
import { runSelfTests } from './selftest.js';
import { DEFAULT_PRESET_ID, presetById, presetIdFor } from './presets.js';

const $ = (id) => document.getElementById(id);
const state = { sim: null, timer: null, actx: null };
const HOME = presetById(DEFAULT_PRESET_ID).room;
const pct = (x) => (x * 100).toFixed(1) + '%';
const num = (x, d = 2) => (Number.isFinite(x) ? Number(x).toFixed(d) : '--');
const decayText = (x, flagged, unit = '') => Number.isFinite(x) ? num(x) + unit + (flagged ? '*' : '') : '--';
const clampNum = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

/* ---------- controls ---------- */

function populateMaterials() {
  for (const id of SURFACE_IDS) {
    const sel = $('mat-' + id);
    if (!sel) continue;
    sel.replaceChildren();
    for (const m of MATERIALS) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.label;
      sel.append(o);
    }
    sel.value = sel.dataset.default || 'gypsum';
  }
}

function readControls() {
  return {
    dims: {
      x: clampNum($('dim-x').value, 0.5, 60, HOME.dims.x),
      y: clampNum($('dim-y').value, 0.5, 60, HOME.dims.y),
      z: clampNum($('dim-z').value, 0.5, 20, HOME.dims.z)
    },
    source: {
      x: clampNum($('src-x').value, 0, 60, HOME.source.x),
      y: clampNum($('src-y').value, 0, 60, HOME.source.y),
      z: clampNum($('src-z').value, 0, 20, HOME.source.z)
    },
    listener: {
      x: clampNum($('lis-x').value, 0, 60, HOME.listener.x),
      y: clampNum($('lis-y').value, 0, 60, HOME.listener.y),
      z: clampNum($('lis-z').value, 0, 20, HOME.listener.z)
    },
    materials: Object.fromEntries(SURFACE_IDS.map((id) => [id, $('mat-' + id).value])),
    maxOrder: Math.round(clampNum($('order').value, 0, 6, 3)),
    seed: Math.max(1, Math.floor(clampNum($('seed').value, 1, 999999, 7))),
    duration: clampNum($('duration').value, 0.3, 4, 1.5),
    panels: Math.round(clampNum($('panels').value, 0, MAX_PANELS, 0)),
    sampleRate: 44100
  };
}

function schedule() {
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(run, 90);
}

/* Copy a decoded bookmark or a chosen preset into the form controls. */
function writeControls(cfg) {
  $('dim-x').value = cfg.dims.x; $('dim-y').value = cfg.dims.y; $('dim-z').value = cfg.dims.z;
  $('src-x').value = cfg.source.x; $('src-y').value = cfg.source.y; $('src-z').value = cfg.source.z;
  $('lis-x').value = cfg.listener.x; $('lis-y').value = cfg.listener.y; $('lis-z').value = cfg.listener.z;
  for (const id of SURFACE_IDS) {
    const sel = $('mat-' + id);
    if (sel) sel.value = cfg.materials[id] || sel.value;
  }
  $('order').value = cfg.maxOrder;
  $('order-value').textContent = String(cfg.maxOrder);
  $('seed').value = cfg.seed;
  $('duration').value = cfg.duration;
  $('panels').value = cfg.panels ?? 0;
}

/* URL-hash bookmarking: the live config rides in location.hash so any tuned
 * room is a shareable link. Restores before the first run, rewrites after
 * every successful simulation. */
function restoreFromHash() {
  let cfg = null;
  try { cfg = decodeState(location.hash); } catch { cfg = null; }
  if (!cfg) return false;
  writeControls(cfg);
  return true;
}

function writeHash(cfg) {
  try {
    const h = '#' + encodeState(cfg);
    if (location.hash !== h) history.replaceState(null, '', h);
  } catch { /* replaceState is best-effort */ }
}

function run() {
  const cfg = readControls();
  const sim = simulate(cfg);
  state.sim = sim.ok ? sim : null;
  if (!sim.ok) {
    showErrors(sim.errors);
    return;
  }
  hideErrors();
  renderAll(sim);
  writeHash(cfg);
}

function runJudgeDemo() {
  clearTimeout(state.timer);
  $('judge-metrics').hidden = true;
  $('judge-note').hidden = true;
  writeControls(presetById('classroom').room);
  run();
  const before = state.sim;
  if (!before) {
    $('judge-result').textContent = 'The classroom simulation could not run. Review the room errors and try again.';
    return;
  }
  const treatment = before.ansi.treatment;
  $('panels').value = treatment ? treatment.panelCount : 0;
  run();
  const after = state.sim;
  if (!after) {
    $('judge-result').textContent = 'The treatment simulation could not run. Review the room errors and try again.';
    return;
  }
  $('judge-result').textContent = 'Classroom demo snapshot. Eyring RT screen ' + before.ansi.verdict +
    ' to ' + after.ansi.verdict + ' with ' + after.config.panels + ' computed acoustic panels.';
  $('judge-rt').textContent = num(before.ansi.worstT60) + ' s to ' + num(after.ansi.worstT60) +
    ' s against a ' + num(after.ansi.limit) + ' s limit.';
  $('judge-clarity').textContent = dbText(before.clarity.broadband.c50) + ' to ' + dbText(after.clarity.broadband.c50);
  $('judge-metrics').hidden = false;
  $('judge-note').textContent = 'Simulation snapshot, not a measurement or compliance determination.' +
    (treatment ? ' ' + treatment.basis + '. Estimated panel coverage ' + num(treatment.panelCoverageM2, 1) +
      ' m2 ' + (treatment.exceedsCeilingArea ? 'exceeds' : 'fits within') + ' the ' +
      num(treatment.ceilingAreaM2, 1) + ' m2 ceiling area.' : '') +
    (before.broadband.decayMayBeTruncated || after.broadband.decayMayBeTruncated
      ? ' Short impulse responses may bias decay and clarity estimates.' : '');
  $('judge-note').hidden = false;
}

function showErrors(errors) {
  const el = $('error-banner');
  el.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = 'Room needs fixing: ';
  el.append(strong, document.createTextNode(errors.join('. ') + '.'));
  el.hidden = false;
  $('rt60-body').replaceChildren();
  $('path-body').replaceChildren();
  $('clarity-body').replaceChildren();
  for (const id of ['card-eyring1k', 'card-sabine1k', 'card-measured1k', 'card-paths', 'card-mfp', 'card-volume', 'hero-t60', 'hero-paths', 'hero-direct', 'status-line', 'path-note',
    'card-c50', 'card-c80', 'card-d50', 'card-edt', 'card-c50-rate', 'ansi-badge', 'ansi-detail', 'ansi-note', 'report-sha', 'ray-note',
    'hero-ansi-badge', 'hero-ansi-detail', 'hero-ansi-note']) {
    const t = $(id);
    if (t) t.textContent = '--';
  }
  for (const id of ['plan-canvas', 'wave-canvas', 'decay-canvas', 'bands-canvas']) {
    const c = $(id);
    const ctx = c && c.getContext ? c.getContext('2d') : null;
    if (ctx) ctx.clearRect(0, 0, c.width, c.height);
  }
  const svg = $('ray-svg');
  if (svg) svg.replaceChildren();
  for (const id of ['ansi-card', 'hero-screen']) {
    const card = $(id);
    if (card) card.classList.remove('pass', 'fail', 'scope');
  }
  const toggle = $('panel-toggle');
  if (toggle) {
    toggle.disabled = true;
    toggle.setAttribute('aria-pressed', 'false');
    toggle.firstChild.nodeValue = 'Add acoustic panels ';
  }
}

function hideErrors() { $('error-banner').hidden = true; }

/* ---------- rendering ---------- */

function renderAll(sim) {
  const b1k = sim.summary.bands[3];
  $('card-eyring1k').textContent = num(b1k.eyringClamped) + ' s';
  $('card-sabine1k').textContent = num(b1k.sabineClamped) + ' s';
  const measured1k = sim.measured[3];
  $('card-measured1k').textContent = decayText(measured1k.t30, measured1k.decayMayBeTruncated, ' s');
  $('card-paths').textContent = String(sim.stats.imageCount);
  $('card-mfp').textContent = num(sim.summary.meanFreePath) + ' m';
  $('card-volume').textContent = num(sim.summary.volume) + ' m3';

  $('hero-t60').textContent = num(b1k.eyringClamped) + ' s';
  $('hero-paths').textContent = String(sim.stats.imageCount);
  $('hero-direct').textContent = num(sim.stats.directDelayMs, 1) + ' ms';

  renderTable(sim);
  renderPaths(sim);
  renderCharts(sim);
  renderClarity(sim);
  renderScreen(sim, SCREEN_IDS.lab);
  renderScreen(sim, SCREEN_IDS.hero);
  renderPanelToggle(sim);
  renderRay(sim);
  renderFingerprint(sim);
  $('room-preset').value = presetIdFor(sim.config);
  const alpha = materialById(sim.config.materials.floor).alpha[3];
  $('status-line').textContent =
    'Room ' + num(sim.config.dims.x, 1) + ' x ' + num(sim.config.dims.y, 1) + ' x ' + num(sim.config.dims.z, 1) +
    ' m. Eyring T60 at 1 kHz ' + num(b1k.eyringClamped) + ' s, simulated IR T30 ' +
    decayText(measured1k.t30, measured1k.decayMayBeTruncated, ' s') +
    (Number.isFinite(measured1k.t30) ? ' (R2 ' + num(measured1k.r2, 3) + ')' : '') +
    '. Floor alpha ' + pct(alpha) + ' at 1 kHz.' +
    (sim.config.panels > 0 ? ' ' + sim.config.panels + ' acoustic panels added.' : '') +
    (sim.broadband.decayMayBeTruncated ? ' * Short impulse response may bias decay fits. Increase IR duration.' : '');
}

function renderTable(sim) {
  const tbody = $('rt60-body');
  tbody.replaceChildren();
  sim.summary.bands.forEach((b, i) => {
    const tr = document.createElement('tr');
    const cells = [
      b.frequency >= 1000 ? (b.frequency / 1000) + ' kHz' : b.frequency + ' Hz',
      b.meanAlpha.toFixed(2),
      b.absorptionArea.toFixed(1),
      num(b.sabineClamped),
      num(b.eyringClamped),
      num(b.millingtonClamped),
      decayText(sim.measured[i].t30, sim.measured[i].decayMayBeTruncated)
    ];
    for (const [j, v] of cells.entries()) {
      const td = j === 0 ? document.createElement('th') : document.createElement('td');
      if (j === 0) td.scope = 'row';
      td.textContent = v;
      tr.append(td);
    }
    tbody.append(tr);
  });
}

function renderPaths(sim) {
  const tbody = $('path-body');
  tbody.replaceChildren();
  const shown = sim.paths.slice(0, 15);
  for (const p of shown) {
    const tr = document.createElement('tr');
    const cells = [
      p.order === 0 ? 'direct' : p.path,
      String(p.order),
      (p.delay * 1000).toFixed(1) + ' ms',
      p.distance.toFixed(2) + ' m',
      (p.gains[3] * 100).toFixed(2) + '%'
    ];
    for (const [j, v] of cells.entries()) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(td);
    }
    tbody.append(tr);
  }
  $('path-note').textContent = sim.paths.length > shown.length
    ? 'Showing ' + shown.length + ' of ' + sim.paths.length + ' specular paths (direct + ' + sim.stats.imageCount + ' images).'
    : 'All ' + sim.paths.length + ' specular paths.';
}

function renderCharts(sim) {
  drawPlan($('plan-canvas'), sim.config, sim.paths);
  drawWaveform($('wave-canvas'), sim.playback, sim.sampleRate);
  const fit = { ...sim.broadband.t30Fit, decayMayBeTruncated: sim.broadband.decayMayBeTruncated };
  drawDecay($('decay-canvas'), sim.broadband.edc, fit, sim.sampleRate, [
    { t: sim.direct.delay + 0.05, label: 'C50' }, { t: sim.direct.delay + 0.08, label: 'C80' }
  ]);
  drawBands($('bands-canvas'), sim.summary, sim.measured);
}

const dbText = (x) => {
  if (x === Infinity) return '> +60 dB';
  if (x === -Infinity) return '< -60 dB';
  return Number.isFinite(x) ? x.toFixed(1) + ' dB' : '--';
};

/* ISO 3382 speech/music clarity cards plus the per-band table. */
function renderClarity(sim) {
  const c = sim.clarity.broadband;
  $('card-c50').textContent = dbText(c.c50);
  $('card-c80').textContent = dbText(c.c80);
  $('card-d50').textContent = Number.isFinite(c.d50) ? (c.d50 * 100).toFixed(1) + '%' : '--';
  $('card-edt').textContent = decayText(sim.broadband.edt, sim.broadband.decayMayBeTruncated, ' s');
  $('card-c50-rate').textContent = Number.isFinite(c.c50) ? clarityRating(c.c50).label : '--';

  const tbody = $('clarity-body');
  tbody.replaceChildren();
  for (const b of sim.clarity.bands) {
    const tr = document.createElement('tr');
    const cells = [
      b.frequency >= 1000 ? (b.frequency / 1000) + ' kHz' : b.frequency + ' Hz',
      dbText(b.c50), dbText(b.c80),
      Number.isFinite(b.d50) ? (b.d50 * 100).toFixed(1) + '%' : '--',
      decayText(b.edt, b.decayMayBeTruncated), decayText(b.t20, b.decayMayBeTruncated), decayText(b.t30, b.decayMayBeTruncated)
    ];
    for (const [j, v] of cells.entries()) {
      const td = j === 0 ? document.createElement('th') : document.createElement('td');
      if (j === 0) td.scope = 'row';
      td.textContent = v;
      tr.append(td);
    }
    tbody.append(tr);
  }
}

/* The same classroom screen fills the card in the hero and the card in the
 * lab, so the two verdicts can never disagree. */
const SCREEN_IDS = {
  lab: { card: 'ansi-card', badge: 'ansi-badge', detail: 'ansi-detail', note: 'ansi-note' },
  hero: { card: 'hero-screen', badge: 'hero-ansi-badge', detail: 'hero-ansi-detail', note: 'hero-ansi-note' }
};

function renderScreen(sim, ids) {
  const a = sim.ansi;
  const card = $(ids.card);
  card.classList.remove('pass', 'fail', 'scope');
  card.classList.add(a.verdict === 'PASS' ? 'pass' : a.verdict === 'FAIL' ? 'fail' : 'scope');
  $(ids.badge).textContent = a.verdict;
  $(ids.detail).textContent = a.verdict === 'SCOPE'
    ? 'classroom scope ends at 566 m3'
    : 'ANSI S12.60 RT limit ' + num(a.limit, 1) + ' s, 500 to 2000 Hz';
  const tr = a.treatment;
  let note = a.verdict === 'SCOPE'
    ? 'Above the classroom volume scope.'
    : 'Longest modeled RT60 is ' + num(a.worstT60) + ' s at ' + a.worstBand + ' Hz.';
  if (sim.config.panels > 0) note += ' ' + sim.config.panels + ' acoustic panels are in the room.';
  if (tr) {
    note += ' Preliminary Sabine estimate for added absorption at ' + tr.frequency + ' Hz: ' +
      tr.panelCount + (tr.panelsApplied > 0 ? ' more' : '') + ' ' + tr.material +
      ' panels would cover ' + num(tr.panelCoverageM2, 1) + ' m2.';
    if (tr.exceedsCeilingArea) {
      note += ' This exceeds the ' + num(tr.ceilingAreaM2, 1) + ' m2 ceiling area and cannot fit on the ceiling.';
    }
  }
  $(ids.note).textContent = a.scope + '. ' + note;
}

/* The one-control treatment. Pressed, it removes every panel. At rest while
 * the room fails, one press adds exactly the estimated panel count. Once the
 * room passes, or leaves the classroom scope, there is no estimate to apply
 * and the button rests. */
function renderPanelToggle(sim) {
  const btn = $('panel-toggle');
  const tr = sim.ansi.treatment;
  if (sim.config.panels > 0) {
    btn.disabled = false;
    btn.setAttribute('aria-pressed', 'true');
    btn.firstChild.nodeValue = 'Remove the ' + sim.config.panels + ' panels ';
    $('panel-glyph').textContent = '-';
  } else {
    btn.disabled = !tr;
    btn.setAttribute('aria-pressed', 'false');
    btn.firstChild.nodeValue = tr ? 'Add ' + tr.panelCount + ' acoustic panels ' : 'Add acoustic panels ';
    $('panel-glyph').textContent = '+';
  }
}

/* The interactive ray-bounce plan: drag moves the real controls. */
function renderRay(sim) {
  const svg = $('ray-svg');
  renderRayPlan(svg, sim.config, sim.paths, {
    onMove: (which, pt) => {
      const ix = $(which === 'source' ? 'src-x' : 'lis-x');
      const iy = $(which === 'source' ? 'src-y' : 'lis-y');
      ix.value = pt.x.toFixed(2);
      iy.value = pt.y.toFixed(2);
      ix.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  const n1 = sim.paths.filter((p) => p.order === 1 && p.lattice[2] === 0).length;
  const n2 = sim.paths.filter((p) => p.order === 2 && p.lattice[2] === 0).length;
  $('ray-note').textContent =
    'Direct + ' + n1 + ' first-order + ' + n2 + ' second-order rays. Drag the source or listener to move it.';
}

/* SHA-256 fingerprint preview of the downloadable acoustic report. */
function renderFingerprint(sim) {
  const rep = buildReport(sim);
  const el = $('report-sha');
  el.textContent = 'SHA-256 ' + rep.fingerprintSha256.slice(0, 16) + '...';
  el.title = rep.fingerprintSha256;
}

/* ---------- audio (gesture-gated) ---------- */

function audioContext() {
  if (!state.actx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    state.actx = new AC();
  }
  if (state.actx.state === 'suspended') state.actx.resume();
  return state.actx;
}

function playSamples(samples, sampleRate, gainValue = 1, when = 0) {
  const ac = audioContext();
  if (!ac) { toast('Web Audio is not available in this browser.'); return null; }
  const buf = ac.createBuffer(1, samples.length, sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < samples.length; i++) data[i] = samples[i];
  const src = ac.createBufferSource();
  src.buffer = buf;
  const g = ac.createGain();
  g.gain.value = gainValue;
  src.connect(g).connect(ac.destination);
  src.start(Math.max(0, when));
  return ac;
}

/** Short log-sine sweep used as the dry excitation signal. */
function drySweep(sr, seconds = 0.5) {
  const n = Math.floor(sr * seconds);
  const out = new Float64Array(n);
  const f0 = 60, f1 = 12000;
  const k = Math.log(f1 / f0) / seconds;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = Math.min(1, t * 60) * Math.min(1, (seconds - t) * 12);
    out[i] = 0.5 * env * Math.sin((2 * Math.PI * f0 / k) * (Math.exp(k * t) - 1));
  }
  return out;
}

/* Convolve the dry sweep with the room IR in an OfflineAudioContext.
 * Returns the rendered Float32Array, or null when offline rendering is
 * unavailable or fails. */
async function renderWet(sim, dry, sr) {
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Offline) return null;
  const off = new Offline(1, dry.length + sim.playback.length, sr);
  const conv = off.createConvolver();
  const irBuf = off.createBuffer(1, sim.playback.length, sr);
  irBuf.copyToChannel(Float32Array.from(sim.playback), 0);
  conv.buffer = irBuf;
  const dryBuf = off.createBuffer(1, dry.length, sr);
  dryBuf.copyToChannel(Float32Array.from(dry), 0);
  const src = off.createBufferSource();
  src.buffer = dryBuf;
  const g = off.createGain();
  g.gain.value = 0.9;
  src.connect(conv).connect(g).connect(off.destination);
  src.start();
  try {
    const rendered = await off.startRendering();
    return rendered.getChannelData(0);
  } catch {
    return null;
  }
}

async function auralize() {
  const sim = state.sim;
  if (!sim) return;
  const ac = audioContext();
  if (!ac) { toast('Web Audio is not available in this browser.'); return; }
  const sr = sim.sampleRate;
  const dry = drySweep(sr);
  const wet = await renderWet(sim, dry, sr);
  if (!wet) { toast('Auralization failed; playing dry sweep.'); playSamples(dry, sr, 0.9); return; }
  if (playSamples(wet, sr, 0.9)) toast('Playing the room auralization.');
}

/* The A/B label appears beside the hero button and in the listen section. */
function setAbStatus(text) {
  for (const id of ['ab-status', 'hero-ab-status']) {
    const el = $(id);
    el.hidden = text === null;
    if (text !== null) el.textContent = text;
  }
}

/* A/B audition: the dry sweep, a beat of silence, then the same sweep
 * convolved with the room. Scheduled on one context so the comparison is
 * sample-aligned. */
async function abCompare() {
  const sim = state.sim;
  if (!sim) return;
  const ac = audioContext();
  if (!ac) { toast('Web Audio is not available in this browser.'); return; }
  const sr = sim.sampleRate;
  const dry = drySweep(sr);
  const wet = await renderWet(sim, dry, sr);
  const dryDur = dry.length / sr;
  const gap = 0.35;
  const t0 = ac.currentTime + 0.08;
  playSamples(dry, sr, 0.9, t0);
  playSamples(wet || dry, sr, 0.9, t0 + dryDur + gap);
  const ab = $('ab-status');
  setAbStatus('A: dry sweep');
  clearTimeout(ab._t1); clearTimeout(ab._t2);
  ab._t1 = setTimeout(() => {
    setAbStatus(wet ? 'B: the same sweep played through this room' : 'B: dry sweep (offline render unavailable)');
  }, (dryDur + gap) * 1000 + 80);
  ab._t2 = setTimeout(() => { setAbStatus(null); }, (2 * dryDur + gap + 0.6) * 1000);
}

/* ---------- downloads ---------- */

function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------- wiring ---------- */

function wire() {
  populateMaterials();
  const ids = [
    'dim-x', 'dim-y', 'dim-z', 'src-x', 'src-y', 'src-z',
    'lis-x', 'lis-y', 'lis-z', 'order', 'seed', 'duration', 'panels',
    ...SURFACE_IDS.map((id) => 'mat-' + id)
  ];
  for (const id of ids) {
    const el = $(id);
    if (el) el.addEventListener('input', schedule);
    if (el) el.addEventListener('change', schedule);
  }
  $('order').addEventListener('input', () => { $('order-value').textContent = $('order').value; });
  $('judge-demo').addEventListener('click', runJudgeDemo);

  $('room-preset').addEventListener('change', () => {
    const chosen = presetById($('room-preset').value);
    if (!chosen) {
      $('room-preset').value = state.sim ? presetIdFor(state.sim.config) : DEFAULT_PRESET_ID;
      return;
    }
    writeControls(chosen.room);
    run();
  });
  $('panel-toggle').addEventListener('click', () => {
    const sim = state.sim;
    if (!sim) return;
    $('panels').value = sim.config.panels > 0 ? 0 : (sim.ansi.treatment ? sim.ansi.treatment.panelCount : 0);
    run();
  });

  $('play-sweep').addEventListener('click', () => {
    const sim = state.sim;
    if (playSamples(drySweep(sim ? sim.sampleRate : 44100), sim ? sim.sampleRate : 44100, 0.9)) toast('Playing the dry sweep.');
  });
  $('play-ir').addEventListener('click', () => {
    if (state.sim && playSamples(state.sim.playback, state.sim.sampleRate, 0.9)) toast('Playing the impulse response.');
  });
  $('auralize').addEventListener('click', auralize);
  $('hear-room').addEventListener('click', abCompare);
  $('ab-compare').addEventListener('click', abCompare);

  $('export-wav').addEventListener('click', () => {
    if (!state.sim) return;
    download('room-impulse.wav', encodeWav(state.sim.playback, state.sim.sampleRate), 'audio/wav');
    toast('Impulse response exported as WAV.');
  });
  $('export-rt60').addEventListener('click', () => {
    if (!state.sim) return;
    download('room-rt60.csv', toCsv(rt60Rows(state.sim.summary, state.sim.measured)), 'text/csv');
    toast('RT60 table exported.');
  });
  $('export-paths').addEventListener('click', () => {
    if (!state.sim) return;
    download('room-paths.csv', toCsv(pathRows(state.sim.paths)), 'text/csv');
    toast('Reflection path table exported.');
  });
  $('export-json').addEventListener('click', () => {
    if (!state.sim) return;
    download('room-model.json', exportJson({
      config: state.sim.config,
      summary: state.sim.summary,
      measured: state.sim.measured,
      paths: state.sim.paths,
      meta: { pathCount: state.sim.stats.pathCount }
    }), 'application/json');
    toast('Room model exported as JSON.');
  });
  $('export-clarity').addEventListener('click', () => {
    if (!state.sim) return;
    download('room-clarity.csv', toCsv(clarityRows(state.sim.clarity)), 'text/csv');
    toast('Clarity table exported.');
  });
  $('export-ansi').addEventListener('click', () => {
    if (!state.sim) return;
    download('room-ansi.csv', toCsv(ansiRows(state.sim.ansi)), 'text/csv');
    toast('Classroom RT screen exported.');
  });
  $('export-report').addEventListener('click', () => {
    if (!state.sim) return;
    download('acoustic-report.json', reportJson(state.sim), 'application/json');
    toast('Fingerprinted acoustic report exported.');
  });

  $('run-selftests').addEventListener('click', () => {
    const out = runSelfTests();
    const ul = $('selftest-list');
    ul.replaceChildren();
    for (const r of out.results) {
      const li = document.createElement('li');
      li.className = r.ok ? 'selftest-pass' : 'selftest-fail';
      const name = document.createElement('span');
      name.className = 'selftest-name';
      name.textContent = r.name;
      const det = document.createElement('span');
      det.className = 'selftest-detail';
      det.textContent = (r.ok ? 'pass: ' : 'FAIL: ') + r.detail;
      li.append(name, det);
      ul.append(li);
    }
    $('selftest-summary').textContent =
      out.pass + ' of ' + out.results.length + ' checks passed' + (out.fail ? ', ' + out.fail + ' failed' : '');
    $('selftest-summary').className = out.fail ? 'selftest-summary fail' : 'selftest-summary pass';
  });

  $('theme-toggle').addEventListener('click', () => {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'light' : 'dark');
    if (state.sim) renderCharts(state.sim);
  });
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.sim) renderCharts(state.sim); }, 150);
  });
}

wire();
restoreFromHash();
run();
