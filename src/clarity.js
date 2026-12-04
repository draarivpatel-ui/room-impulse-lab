/* ISO 3382 speech and music clarity metrics plus the ANSI S12.60 classroom
 * RT screen. Pure ES module, zero dependencies, deterministic.
 *
 * Early-to-late energy ratios measured on an impulse response:
 *   C50  = 10 log10( E(0..50 ms) / E(50 ms..end) )   speech clarity, dB
 *   C80  = 10 log10( E(0..80 ms) / E(80 ms..end) )   music clarity, dB
 *   D50  = E(0..50 ms) / E(total)                    definition, 0..1
 * EDT and T20/T30 come from the Schroeder fits in ir.js and are bundled into
 * the per-band table so the whole ISO 3382 parameter set lives in one place.
 */

import {
  OCTAVE_BANDS, SABINE_K, PANEL_AREA, PANEL_MATERIAL_ID, roomVolume,
  equivalentAbsorptionArea, materialById, safeDiv
} from './acoustics.js';
import { schroeder, fitDecay, applyBandpass, bandpassBiquad, BAND_Q, BAND_STAGES } from './ir.js';

export { PANEL_AREA };

/** Split at a time in milliseconds after the possibly fractional direct sample. */
export function energySplit(ir, sampleRate, ms, directSample = 0) {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const n = ir ? ir.length : 0;
  const start = Math.max(0, Math.floor(directSample));
  const idx = Math.max(0, Math.min(n, Math.round(directSample + (ms / 1000) * sr)));
  let early = 0, late = 0;
  for (let i = start; i < n; i++) {
    const e = ir[i] * ir[i];
    if (i < idx) early += e; else late += e;
  }
  return { early, late, index: idx };
}

/**
 * Clarity index in dB: 10 log10(early/late). A signal with no late energy is
 * perfectly clear (+Infinity); with no early energy the metric is -Infinity.
 */
export function clarityDb(ir, sampleRate, ms, directSample = 0) {
  const { early, late } = energySplit(ir, sampleRate, ms, directSample);
  if (!(early > 0) && !(late > 0)) return NaN; // silence: undefined
  if (!(late > 0)) return Infinity;
  if (!(early > 0)) return -Infinity;
  return 10 * Math.log10(early / late);
}

/** C50, the speech clarity index (ISO 3382-1). */
export function c50(ir, sampleRate, directSample = 0) { return clarityDb(ir, sampleRate, 50, directSample); }

/** C80, the music clarity index (ISO 3382-1). */
export function c80(ir, sampleRate, directSample = 0) { return clarityDb(ir, sampleRate, 80, directSample); }

/** D50 ("definition"): early energy fraction within 0..50 ms, range 0..1. */
export function d50(ir, sampleRate, directSample = 0) {
  const { early, late } = energySplit(ir, sampleRate, 50, directSample);
  const total = early + late;
  return total > 0 ? early / total : NaN;
}

/* Teaching-band speech intelligibility rating from C50, after the common
 * ISO 3382 guidance: C50 >= +2 dB is generally good for speech. */
export const CLARITY_RATINGS = [
  { min: 2, label: 'Good', note: 'meets the usual classroom target' },
  { min: -2, label: 'Fair', note: 'borderline for unamplified speech' },
  { min: -Infinity, label: 'Poor', note: 'speech intelligibility at risk' }
];

export function clarityRating(c50Db) {
  for (const r of CLARITY_RATINGS) if (c50Db >= r.min) return r;
  return CLARITY_RATINGS[CLARITY_RATINGS.length - 1];
}

/**
 * Full per-band clarity + decay table on one impulse response: each octave
 * band is isolated with the same cascaded biquad chain the measurement code
 * uses, then C50, C80, D50 and the EDT/T20/T30 Schroeder fits are measured.
 * Broadband (unfiltered) metrics ride along as `broadband`.
 */
export function clarityTable(ir, sampleRate, directSample = 0) {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const edc = schroeder(ir);
  const broadband = {
    c50: c50(ir, sr, directSample),
    c80: c80(ir, sr, directSample),
    d50: d50(ir, sr, directSample),
    edt: fitDecay(edc, sr, 0, -10, directSample).t60,
    t20: fitDecay(edc, sr, -5, -25, directSample).t60,
    t30: fitDecay(edc, sr, -5, -35, directSample).t60
  };
  const bands = OCTAVE_BANDS.map((f, b) => {
    const shaped = applyBandpass(bandpassBiquad(f, BAND_Q, sr), ir, BAND_STAGES);
    const edc = schroeder(shaped);
    const edt = fitDecay(edc, sr, 0, -10, directSample);
    const t20 = fitDecay(edc, sr, -5, -25, directSample);
    const t30 = fitDecay(edc, sr, -5, -35, directSample);
    return {
      band: b,
      frequency: f,
      c50: c50(shaped, sr, directSample),
      c80: c80(shaped, sr, directSample),
      d50: d50(shaped, sr, directSample),
      edt: Number.isFinite(edt.t60) ? Math.min(edt.t60, 30) : NaN,
      t20: Number.isFinite(t20.t60) ? Math.min(t20.t60, 30) : NaN,
      t30: Number.isFinite(t30.t60) ? Math.min(t30.t60, 30) : NaN
    };
  });
  return { broadband, bands };
}

/* ---------------- ANSI S12.60 classroom RT thresholds ----------------
 * ANSI/ASA S12.60 limits reverberation time in unoccupied classrooms to
 *   0.6 s for rooms up to 283 m3 (10,000 ft3)
 *   0.7 s for rooms from 283 to 566 m3 (20,000 ft3)
 * evaluated in the 500, 1000 and 2000 Hz octave bands. Volumes above the
 * standard's scope return verdict 'SCOPE'. */

export const ANSI_BAND_INDICES = [2, 3, 4]; // 500, 1000, 2000 Hz in OCTAVE_BANDS

export function ansiVolumeLimit(volumeM3) {
  const v = Number(volumeM3);
  if (!(v > 0)) return NaN;
  if (v <= 283) return 0.6;
  if (v <= 566) return 0.7;
  return NaN; // outside the standard classroom scope
}

/**
 * Compare caller-supplied per-band T60 values with ANSI S12.60 thresholds.
 * verdict: 'PASS' | 'FAIL' | 'SCOPE'. For a failing room, `treatment` is the
 * preliminary estimate for the screened band that needs the most additional
 * panels on top of the `panels` already in the room. Because that estimate
 * is Sabine and the screen reads Eyring, which never runs longer than Sabine
 * for the same room, applying the estimate clears every screened band.
 */
export function ansiClassroom(dims, materials, getT60, panelMaterialId = PANEL_MATERIAL_ID, panels = 0) {
  const v = roomVolume(dims);
  const limit = ansiVolumeLimit(v);
  const read = typeof getT60 === 'function' ? getT60 : null;
  const bandInfo = ANSI_BAND_INDICES.map((b) => ({
    band: b,
    frequency: OCTAVE_BANDS[b],
    t60: read ? read(b) : NaN
  }));
  let worst = null;
  for (const b of bandInfo) {
    if (Number.isFinite(b.t60) && (!worst || b.t60 > worst.t60)) worst = b;
  }
  if (!Number.isFinite(limit)) {
    return {
      standard: 'ANSI S12.60',
      limit,
      verdict: 'SCOPE',
      worstBand: worst ? worst.frequency : NaN,
      worstT60: worst ? worst.t60 : NaN,
      bands: bandInfo,
      treatment: null
    };
  }
  const pass = bandInfo.every((b) => Number.isFinite(b.t60) && b.t60 <= limit + 1e-9);
  return {
    standard: 'ANSI S12.60',
    limit,
    verdict: pass ? 'PASS' : 'FAIL',
    worstBand: worst ? worst.frequency : NaN,
    worstT60: worst ? worst.t60 : NaN,
    bands: bandInfo,
    treatment: pass ? null : governingTreatment(dims, materials, limit, bandInfo, panelMaterialId, panels)
  };
}

/* The estimate for the screened band that needs the most additional panels.
 * Panels absorb less at 500 Hz than at 2 kHz, so the liveliest band is not
 * always the one that governs the panel count. */
function governingTreatment(dims, materials, limit, bandInfo, panelMaterialId, panels) {
  let governing = null;
  for (const b of bandInfo) {
    if (Number.isFinite(b.t60) && b.t60 <= limit + 1e-9) continue;
    const estimate = treatmentFor(dims, materials, limit, b.band, panelMaterialId, panels);
    if (estimate && (!governing || estimate.panelCount > governing.panelCount)) governing = estimate;
  }
  return governing;
}

/**
 * Absorption needed to pull one band down to the limit: Sabine needs
 * A_req = 0.161 V / T_limit; the gap is filled with panels of a chosen
 * material (default acoustic ceiling tile) of PANEL_AREA square metres each,
 * counting the `panels` already in the room. Returns panel count and
 * geometry, or null when no finite deficit exists.
 */
export function treatmentFor(dims, materials, limitT60, band = 3, panelMaterialId = PANEL_MATERIAL_ID, panels = 0) {
  const v = roomVolume(dims);
  if (!(v > 0) || !(limitT60 > 0)) return null;
  const mat = materialById(panelMaterialId);
  const alpha = Math.max(0.01, mat.alpha[band] ?? 0.5);
  const applied = Number.isInteger(panels) && panels > 0 ? panels : 0;
  const aNow = equivalentAbsorptionArea(dims, materials, band, { air: true }) + applied * PANEL_AREA * alpha;
  const aReq = (SABINE_K * v) / limitT60;
  const deficit = aReq - aNow;
  if (!(deficit > 0)) return null;
  const areaNeeded = deficit / alpha;
  const panelsNeeded = Math.ceil(areaNeeded / PANEL_AREA - 1e-9);
  const panelCoverageM2 = panelsNeeded * PANEL_AREA;
  const ceilingAreaM2 = dims.x * dims.y;
  return {
    basis: 'Preliminary Sabine estimate assuming added absorption',
    panelCoverageM2,
    ceilingAreaM2,
    exceedsCeilingArea: panelCoverageM2 > ceilingAreaM2 + 1e-9,
    band,
    frequency: OCTAVE_BANDS[band] ?? NaN,
    currentA: aNow,
    requiredA: aReq,
    deficitSabines: deficit,
    material: mat.label,
    materialId: mat.id,
    panelAlpha: alpha,
    panelAreaM2: PANEL_AREA,
    areaNeededM2: areaNeeded,
    panelCount: panelsNeeded,
    panelsApplied: applied
  };
}
