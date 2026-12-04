/* Simulation orchestrator: validate the room, compute the RT60 model,
 * enumerate image sources, synthesize the impulse response and measure it
 * back per octave band. One entry point for the app and the test suite. */

import {
  DEFAULT_ROOM, OCTAVE_BANDS, PANEL_MATERIAL_ID, validateRoom, roomSummary, distance
} from './acoustics.js';
import { allPaths, directPath } from './images.js';
import { synthesizeIR, normalizePeak, schroeder, fitDecay, applyBandpass, bandpassBiquad, estimateRT60, BAND_Q, BAND_STAGES } from './ir.js';
import { clarityTable, ansiClassroom } from './clarity.js';

export function mergeConfig(cfg = {}) {
  const base = DEFAULT_ROOM;
  return {
    dims: { ...base.dims, ...(cfg.dims || {}) },
    source: { ...base.source, ...(cfg.source || {}) },
    listener: { ...base.listener, ...(cfg.listener || {}) },
    materials: { ...base.materials, ...(cfg.materials || {}) },
    maxOrder: cfg.maxOrder ?? base.maxOrder,
    seed: cfg.seed ?? base.seed,
    sampleRate: cfg.sampleRate ?? base.sampleRate,
    duration: cfg.duration ?? base.duration,
    panels: cfg.panels ?? base.panels
  };
}

/**
 * Run the full lab. Fail closed: an invalid room returns { ok:false, errors }
 * and nothing is synthesized or measured.
 */
export function simulate(cfg = {}) {
  const config = mergeConfig(cfg);
  const check = validateRoom(config);
  if (!check.ok) return { ok: false, errors: check.errors, config };

  const summary = roomSummary(config.dims, config.materials, config.panels);
  const paths = allPaths(config);
  const direct = directPath(config);
  const { ir, sampleRate, tailGain } = synthesizeIR(config);
  const { samples: playback, gain: normGain } = normalizePeak(ir, 0.98);
  const directSample = direct.delay * sampleRate;
  const postArrivalDuration = (ir.length - directSample) / sampleRate;

  // Measured per-band T30 on the synthesized IR, the same workflow a real
  // measurement chain uses: cascaded octave-band filter, Schroeder curve,
  // slope fit. The 3-stage cascade keeps neighbouring bands from leaking
  // into the fit window.
  const measured = OCTAVE_BANDS.map((f, b) => {
    const shaped = applyBandpass(bandpassBiquad(f, BAND_Q, sampleRate), ir, BAND_STAGES);
    const edc = schroeder(shaped);
    const fit = fitDecay(edc, sampleRate, -5, -35, directSample);
    return {
      band: b, frequency: f,
      t30: Number.isFinite(fit.t60) ? Math.min(fit.t60, 30) : NaN,
      r2: fit.r2, slope: fit.slope,
      // Allow 10 dB of modeled decay beyond the -35 dB T30 endpoint.
      decayMayBeTruncated: postArrivalDuration < (45 / 60) * summary.bands[b].eyring
    };
  });
  const broadband = {
    ...estimateRT60(ir, sampleRate, directSample),
    decayMayBeTruncated: measured.some((b) => b.decayMayBeTruncated)
  };
  const clarity = clarityTable(ir, sampleRate, directSample);
  for (const band of clarity.bands) band.decayMayBeTruncated = measured[band.band].decayMayBeTruncated;
  const ansi = {
    ...ansiClassroom(config.dims, config.materials, (b) => summary.bands[b].eyring, PANEL_MATERIAL_ID, config.panels),
    basis: 'Eyring',
    scope: 'RT screen only; not a compliance determination'
  };

  return {
    ok: true,
    errors: [],
    config,
    summary,
    paths,
    direct,
    ir,
    playback,
    normGain,
    tailGain,
    sampleRate,
    measured,
    broadband,
    clarity,
    ansi,
    stats: {
      pathCount: paths.length,
      imageCount: paths.length - 1,
      directDelayMs: direct.delay * 1000,
      directDistance: distance(config.source, config.listener)
    }
  };
}
