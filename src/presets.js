/* Room presets offered on the first screen. Pure data and one matching
 * function, with no DOM access, so the Node suite can check every claim the
 * page makes about them. Each preset is a complete room: dimensions, source
 * and listener positions, the six surface materials, reflection order, noise
 * seed, impulse-response length and the number of acoustic panels. */

import { DEFAULT_ROOM, SURFACE_IDS } from './acoustics.js';

function preset(room) {
  return { ...DEFAULT_ROOM, ...room, materials: { ...room.materials }, panels: room.panels ?? 0 };
}

export const ROOM_PRESETS = [
  {
    id: 'classroom',
    label: 'Untreated classroom',
    room: preset({
      dims: { x: 9, y: 7, z: 3 },
      source: { x: 2.2, y: 1.2, z: 1.5 },
      listener: { x: 7, y: 5.2, z: 1.1 },
      materials: {
        xMin: 'gypsum', xMax: 'gypsum',
        yMin: 'glass', yMax: 'gypsum',
        floor: 'wood', ceiling: 'gypsum'
      },
      maxOrder: 3,
      seed: 7,
      duration: 1.5
    })
  },
  {
    id: 'studio',
    label: 'Small studio',
    room: preset({ ...DEFAULT_ROOM, materials: { ...DEFAULT_ROOM.materials } })
  },
  {
    id: 'hall',
    label: 'Hall',
    room: preset({
      dims: { x: 16, y: 11, z: 6.5 },
      source: { x: 5, y: 5.5, z: 1.6 },
      listener: { x: 12.5, y: 7.8, z: 1.2 },
      materials: {
        xMin: 'wood', xMax: 'wood',
        yMin: 'wood', yMax: 'wood',
        floor: 'wood', ceiling: 'gypsum'
      },
      duration: 3
    })
  }
];

export const DEFAULT_PRESET_ID = 'classroom';
export const CUSTOM_PRESET_ID = 'custom';

export function presetById(id) {
  return ROOM_PRESETS.find((p) => p.id === id) || null;
}

const same = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9;

function matches(room, cfg) {
  const c = cfg || {};
  const d = c.dims || {}, s = c.source || {}, l = c.listener || {}, m = c.materials || {};
  for (const k of ['x', 'y', 'z']) {
    if (!same(room.dims[k], d[k]) || !same(room.source[k], s[k]) || !same(room.listener[k], l[k])) return false;
  }
  return SURFACE_IDS.every((id) => room.materials[id] === m[id]) &&
    room.maxOrder === c.maxOrder &&
    room.seed === c.seed &&
    same(room.duration, c.duration) &&
    (room.panels || 0) === (c.panels || 0);
}

/** The id of the preset a room configuration reproduces, or 'custom'. */
export function presetIdFor(cfg) {
  const hit = ROOM_PRESETS.find((p) => matches(p.room, cfg));
  return hit ? hit.id : CUSTOM_PRESET_ID;
}
