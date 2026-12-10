import * as THREE from 'three';
import { Biome } from './types';

export type SeasonName = 'spring' | 'summer' | 'autumn' | 'winter';

export type FoliageKind =
  | 'deciduous'
  | 'conifer'
  | 'ancient'
  | 'grass'
  | 'heather'
  | 'reed';

/** Full 4-season cycle length in seconds (40s per season for cozy, gradual progression). */
export const SEASON_CYCLE_SECONDS = 160;

/** Starting phase: 0.25 = mid-Spring so the diorama opens bright & fresh, flowing into Summer. */
export const INITIAL_SEASON_PHASE = 0.25;

export const SEASON_ORDER: ReadonlyArray<SeasonName> = ['spring', 'summer', 'autumn', 'winter'];

const SEASON_BIOME_HEX: Record<SeasonName, Record<Biome, number>> = {
  spring: {
    grassland: 0x8fd06b,
    forest: 0x5ea355,
    water: 0x88c46c,
    mountain: 0x828780,
    highland: 0x97ad69,
    urban: 0xa1c472,
    marsh: 0x6d9968,
    river: 0x7fbb66,
    ancient_forest: 0x3c8369,
  },
  summer: {
    grassland: 0x82ba5c,
    forest: 0x4f8949,
    water: 0x7eb263,
    mountain: 0x82847e,
    highland: 0x8f9d60,
    urban: 0x98b36a,
    marsh: 0x668b62,
    river: 0x76a95e,
    ancient_forest: 0x34715d,
  },
  autumn: {
    grassland: 0xb8aa58,
    forest: 0x8c7a48,
    water: 0xa89d5a,
    mountain: 0x888278,
    highland: 0xb08c54,
    urban: 0xbfa966,
    marsh: 0x8a8656,
    river: 0x9d9454,
    ancient_forest: 0x5a7757,
  },
  winter: {
    grassland: 0xc4d1bf,
    forest: 0x8ea89c,
    water: 0xb8c7b8,
    mountain: 0xa7b1b8,
    highland: 0xd0dad3,
    urban: 0xcad3c4,
    marsh: 0x8ea398,
    river: 0xaebfb2,
    ancient_forest: 0x5a8682,
  },
};

const HIGHLAND_CREST_HEX: Record<SeasonName, number> = {
  spring: 0x8aa35d,
  summer: 0x849154,
  autumn: 0xa67c46,
  winter: 0xdbe4df,
};

const SEASON_BIOME_COLORS: Record<SeasonName, Record<Biome, THREE.Color>> = {
  spring: buildBiomeColorRecord(SEASON_BIOME_HEX.spring),
  summer: buildBiomeColorRecord(SEASON_BIOME_HEX.summer),
  autumn: buildBiomeColorRecord(SEASON_BIOME_HEX.autumn),
  winter: buildBiomeColorRecord(SEASON_BIOME_HEX.winter),
};

const HIGHLAND_CREST_COLORS: Record<SeasonName, THREE.Color> = {
  spring: new THREE.Color(HIGHLAND_CREST_HEX.spring),
  summer: new THREE.Color(HIGHLAND_CREST_HEX.summer),
  autumn: new THREE.Color(HIGHLAND_CREST_HEX.autumn),
  winter: new THREE.Color(HIGHLAND_CREST_HEX.winter),
};

function buildBiomeColorRecord(hexMap: Record<Biome, number>): Record<Biome, THREE.Color> {
  return {
    grassland: new THREE.Color(hexMap.grassland),
    forest: new THREE.Color(hexMap.forest),
    water: new THREE.Color(hexMap.water),
    mountain: new THREE.Color(hexMap.mountain),
    highland: new THREE.Color(hexMap.highland),
    urban: new THREE.Color(hexMap.urban),
    marsh: new THREE.Color(hexMap.marsh),
    river: new THREE.Color(hexMap.river),
    ancient_forest: new THREE.Color(hexMap.ancient_forest),
  };
}

// Per-season foliage palettes (low/mid/high variant stops)
const DECIDUOUS_STOPS: Record<SeasonName, [THREE.Color, THREE.Color, THREE.Color]> = {
  spring: [new THREE.Color(0x68bc50), new THREE.Color(0x88cf60), new THREE.Color(0xf2b9c7)],
  summer: [new THREE.Color(0x3f8242), new THREE.Color(0x52944c), new THREE.Color(0x66a352)],
  autumn: [new THREE.Color(0xe2b23b), new THREE.Color(0xd97834), new THREE.Color(0xbe4d3a)],
  winter: [new THREE.Color(0xb4c4bc), new THREE.Color(0xc5d2cb), new THREE.Color(0xd6e0dc)],
};

const CONIFER_STOPS: Record<SeasonName, [THREE.Color, THREE.Color]> = {
  spring: [new THREE.Color(0x3a7e44), new THREE.Color(0x529450)],
  summer: [new THREE.Color(0x2d663a), new THREE.Color(0x447d45)],
  autumn: [new THREE.Color(0x466d3e), new THREE.Color(0x637a43)],
  winter: [new THREE.Color(0x6a938d), new THREE.Color(0x8db2ac)],
};

const ANCIENT_STOPS: Record<SeasonName, [THREE.Color, THREE.Color]> = {
  spring: [new THREE.Color(0x226d5c), new THREE.Color(0x32846e)],
  summer: [new THREE.Color(0x1c594e), new THREE.Color(0x2b7060)],
  autumn: [new THREE.Color(0x3c6f56), new THREE.Color(0x607e54)],
  winter: [new THREE.Color(0x508c8a), new THREE.Color(0x74a8a6)],
};

const GRASS_COLORS: Record<SeasonName, THREE.Color> = {
  spring: new THREE.Color(0x78bd53),
  summer: new THREE.Color(0x69a349),
  autumn: new THREE.Color(0xb59a4a),
  winter: new THREE.Color(0xb8c8b6),
};

const HEATHER_COLORS: Record<SeasonName, THREE.Color> = {
  spring: new THREE.Color(0xb884b4),
  summer: new THREE.Color(0xa674a1),
  autumn: new THREE.Color(0xa86a5e),
  winter: new THREE.Color(0xc4bacb),
};

const REED_COLORS: Record<SeasonName, THREE.Color> = {
  spring: new THREE.Color(0x5e8a4e),
  summer: new THREE.Color(0x527545),
  autumn: new THREE.Color(0x998648),
  winter: new THREE.Color(0x8ea192),
};

const ALPINE_COOL_TINT = new THREE.Color(0x7f9c96);
const ALPINE_AUTUMN_TINT = new THREE.Color(0xc78945);
const ALPINE_FROST_TINT = new THREE.Color(0xe6eff4);

const _tmpA = new THREE.Color();
const _tmpB = new THREE.Color();

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Wraps `phase` into [0, 4) where:
 *   0..1 = Spring -> Summer
 *   1..2 = Summer -> Autumn
 *   2..3 = Autumn -> Winter
 *   3..4 = Winter -> Spring
 */
export function normalizeSeasonPhase(phase: number): number {
  const wrapped = phase % 4;
  return wrapped < 0 ? wrapped + 4 : wrapped;
}

export function getSeasonBlend(phase: number): {
  from: SeasonName;
  to: SeasonName;
  t: number;
  dominant: SeasonName;
} {
  const p = normalizeSeasonPhase(phase);
  const idx = Math.floor(p) % 4;
  const frac = p - Math.floor(p);
  const smoothT = smoothstep01(frac);
  const from = SEASON_ORDER[idx];
  const to = SEASON_ORDER[(idx + 1) % 4];
  const dominant = frac < 0.5 ? from : to;
  return { from, to, t: smoothT, dominant };
}

export function getSeasonName(phase: number): SeasonName {
  return getSeasonBlend(phase).dominant;
}

/**
 * Evaluates the current seasonal ground-cap palette for every biome.
 * Writes directly into `target` to avoid per-frame allocations.
 */
export function evaluateSeasonalBiomePalette(
  phase: number,
  target: Record<Biome, THREE.Color>
): void {
  const { from, to, t } = getSeasonBlend(phase);
  const fromMap = SEASON_BIOME_COLORS[from];
  const toMap = SEASON_BIOME_COLORS[to];
  for (const biome of Object.keys(target) as Biome[]) {
    target[biome].copy(fromMap[biome]).lerp(toMap[biome], t);
  }
}

export function evaluateHighlandCrestColor(phase: number, out: THREE.Color): THREE.Color {
  const { from, to, t } = getSeasonBlend(phase);
  return out.copy(HIGHLAND_CREST_COLORS[from]).lerp(HIGHLAND_CREST_COLORS[to], t);
}

function sampleKindForSeason(
  kind: FoliageKind,
  season: SeasonName,
  variant: number,
  out: THREE.Color
): THREE.Color {
  switch (kind) {
    case 'deciduous': {
      const [c0, c1, c2] = DECIDUOUS_STOPS[season];
      if (season === 'spring') {
        // Most spring oaks are fresh sunlit greens; ~18% show soft spring blossoms
        if (variant > 0.82) {
          return out.copy(c1).lerp(c2, (variant - 0.82) / 0.18);
        }
        return out.copy(c0).lerp(c1, variant / 0.82);
      }
      if (variant < 0.5) {
        return out.copy(c0).lerp(c1, variant * 2);
      }
      return out.copy(c1).lerp(c2, (variant - 0.5) * 2);
    }
    case 'conifer': {
      const [c0, c1] = CONIFER_STOPS[season];
      return out.copy(c0).lerp(c1, variant);
    }
    case 'ancient': {
      const [c0, c1] = ANCIENT_STOPS[season];
      return out.copy(c0).lerp(c1, variant);
    }
    case 'grass':
      return out.copy(GRASS_COLORS[season]);
    case 'heather':
      return out.copy(HEATHER_COLORS[season]);
    case 'reed':
      return out.copy(REED_COLORS[season]);
  }
}

/**
 * Computes the sunlit seasonal color for a foliage mesh, blending smoothly
 * across seasons and applying subtle elevation-tier tinting (lowland vs. highland vs. alpine).
 */
export function evaluateFoliageColor(
  phase: number,
  kind: FoliageKind,
  variant: number,
  elevation: number,
  out: THREE.Color
): THREE.Color {
  const { from, to, t } = getSeasonBlend(phase);
  sampleKindForSeason(kind, from, variant, _tmpA);
  sampleKindForSeason(kind, to, variant, _tmpB);
  out.copy(_tmpA).lerp(_tmpB, t);

  // Subtle elevation-tier tinting: higher elevations (Highlands / Mountains) look crisper,
  // slightly more golden-russet in Autumn, and frostier in Winter than lower Grasslands/Forests.
  const elev = Math.max(0, Math.min(1, elevation));
  if (elev > 0.01) {
    const p = normalizeSeasonPhase(phase);
    // Compute smooth seasonal weights for autumn (peak at 2.0) and winter (peak at 3.0)
    const winterDist = Math.min(Math.abs(p - 3.0), 4.0 - Math.abs(p - 3.0));
    const winterWeight = smoothstep01(1.0 - winterDist);
    const autumnDist = Math.min(Math.abs(p - 2.0), 4.0 - Math.abs(p - 2.0));
    const autumnWeight = smoothstep01(1.0 - autumnDist);
    const warmSeasonWeight = Math.max(0, 1 - winterWeight - autumnWeight);

    if (warmSeasonWeight > 0.001) {
      out.lerp(ALPINE_COOL_TINT, elev * 0.14 * warmSeasonWeight);
    }
    if (autumnWeight > 0.001) {
      out.lerp(ALPINE_AUTUMN_TINT, elev * 0.18 * autumnWeight);
    }
    if (winterWeight > 0.001) {
      out.lerp(ALPINE_FROST_TINT, elev * 0.3 * winterWeight);
    }
  }

  return out;
}
