import * as THREE from 'three';
import { Biome, SpeciesId, TownVariant, getTownVariant } from './types';
import {
  GridCell,
  GridEdge,
  Vec2,
  hashCellId,
  pointInCellAlongAngle,
  seededRandom,
} from './grid';
import {
  FoliageKind,
  INITIAL_SEASON_PHASE,
  evaluateFoliageColor,
  evaluateHighlandCrestColor,
  evaluateSeasonalBiomePalette,
} from './seasons';

export interface TileVisualEntry {
  biome: Biome;
  originBiome?: Biome;
}

export const TILE_BASE_HEIGHT = 0.26;
const TOP_Y = TILE_BASE_HEIGHT;
const CAP_HEIGHT = 0.055;
const CAP_TOP_Y = TOP_Y + CAP_HEIGHT;
const FLUSH_SCALE = 1.004;

const plinthMat = new THREE.MeshStandardMaterial({
  color: 0xcab394,
  roughness: 0.88,
  metalness: 0.02,
});

const BIOME_TOP_COLORS: Record<Biome, number> = {
  grassland: 0x8bc366,
  forest: 0x5c9652,
  water: 0x84b868,
  mountain: 0x82847e,
  highland: 0x9aa462,
  urban: 0x9eb96e,
  marsh: 0x6c9067,
  river: 0x7cb063,
  ancient_forest: 0x3b7662,
};

const BIOME_COLOR_OBJ: Record<Biome, THREE.Color> = {
  grassland: new THREE.Color(BIOME_TOP_COLORS.grassland),
  forest: new THREE.Color(BIOME_TOP_COLORS.forest),
  water: new THREE.Color(BIOME_TOP_COLORS.water),
  mountain: new THREE.Color(BIOME_TOP_COLORS.mountain),
  highland: new THREE.Color(BIOME_TOP_COLORS.highland),
  urban: new THREE.Color(BIOME_TOP_COLORS.urban),
  marsh: new THREE.Color(BIOME_TOP_COLORS.marsh),
  river: new THREE.Color(BIOME_TOP_COLORS.river),
  ancient_forest: new THREE.Color(BIOME_TOP_COLORS.ancient_forest),
};

const _seasonCapPalette: Record<Biome, THREE.Color> = {
  grassland: new THREE.Color(),
  forest: new THREE.Color(),
  water: new THREE.Color(),
  mountain: new THREE.Color(),
  highland: new THREE.Color(),
  urban: new THREE.Color(),
  marsh: new THREE.Color(),
  river: new THREE.Color(),
  ancient_forest: new THREE.Color(),
};
const _seasonHighlandCrest = new THREE.Color();
const _seasonTmpCol = new THREE.Color();
const _seasonMtnMidCol = new THREE.Color(0x757771);

export interface SeasonalMaterialBinding {
  material: THREE.MeshStandardMaterial;
  kind: FoliageKind;
  elevation: number;
  variant: number;
}

export interface SeasonalCapVertexRecipe {
  biomes: Biome[];
  scale: number;
}

export interface SeasonalCapBinding {
  geometry: THREE.BufferGeometry;
  recipes: SeasonalCapVertexRecipe[];
}

export interface SeasonalTerrainVertexRecipe {
  kind: 'highland' | 'mountain_base';
  t: number;
  nTint: number;
  vertexIndex: number;
}

export interface SeasonalTerrainBinding {
  geometry: THREE.BufferGeometry;
  recipes: SeasonalTerrainVertexRecipe[];
}

const seamlessCapMat = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.84,
  metalness: 0.02,
});

const mountainTerrainMat = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.88,
  metalness: 0.03,
  flatShading: true,
});

const highlandTerrainMat = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.86,
  metalness: 0.02,
  flatShading: true,
});

const waterSurfaceMat = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  vertexColors: true,
  roughness: 0.32,
  metalness: 0.08,
});

const lakeBankMat = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  vertexColors: true,
  roughness: 0.9,
  metalness: 0.01,
});

const riverSurfaceMat = new THREE.MeshStandardMaterial({
  color: 0x3496c6,
  roughness: 0.38,
  metalness: 0.07,
});

const riverBankMat = new THREE.MeshStandardMaterial({
  color: 0xc9bc94,
  roughness: 0.9,
  metalness: 0.01,
});

const cobbleRoadMat = new THREE.MeshStandardMaterial({
  color: 0xd5c4a8,
  roughness: 0.92,
  metalness: 0.01,
});

const marshPoolMat = new THREE.MeshStandardMaterial({
  color: 0x4c8a96,
  roughness: 0.28,
  metalness: 0.06,
});

export interface BuiltTileVisual {
  group: THREE.Group;
  swayParts: THREE.Object3D[];
  waterMeshes: THREE.Mesh[];
  fireflies: THREE.Object3D[];
  seasonalMaterials: SeasonalMaterialBinding[];
  seasonalCap: SeasonalCapBinding | null;
  seasonalTerrain: SeasonalTerrainBinding | null;
}

function makeMat(
  color: number,
  roughness = 0.78,
  emissive = 0x000000,
  emissiveIntensity = 0
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness: 0.04,
    emissive,
    emissiveIntensity,
  });
}

// --- Deterministic world-space noise for seamless cross-tile terrain welding ---
function hash2D(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function ridgedNoise2D(x: number, z: number): number {
  const n = valueNoise2D(x, z);
  return 1 - Math.abs(n * 2 - 1);
}

/**
 * Guaranteed upward-facing (+Y) triangle writer with per-vertex colors.
 */
function pushTopTri(
  positions: number[],
  colors: number[],
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  c: { x: number; y: number; z: number },
  ca: THREE.Color,
  cb: THREE.Color,
  cc: THREE.Color
): void {
  // In Three.js XZ plane, (v1-v0)x(v2-v0) has +Y component when (b.z-a.z)*(c.x-a.x) - (b.x-a.x)*(c.z-a.z) > 0
  const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
  if (ny >= 0) {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    colors.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
  } else {
    positions.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
    colors.push(ca.r, ca.g, ca.b, cc.r, cc.g, cc.b, cb.r, cb.g, cb.b);
  }
}

/**
 * Guaranteed upward-facing (+Y) triangle writer without vertex colors.
 */
function pushFlatTri(
  positions: number[],
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  c: { x: number; y: number; z: number }
): void {
  const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
  if (ny >= 0) {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  } else {
    positions.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
  }
}

function averageBiomeColors(biomes: Biome[]): THREE.Color {
  const out = new THREE.Color(0, 0, 0);
  for (const b of biomes) {
    const c = BIOME_COLOR_OBJ[b];
    out.r += c.r;
    out.g += c.g;
    out.b += c.b;
  }
  const inv = 1 / Math.max(1, biomes.length);
  out.r *= inv;
  out.g *= inv;
  out.b *= inv;
  return out;
}

interface SideNeighbor {
  edge: GridEdge | null;
  biome: Biome | undefined;
  originBiome: Biome | undefined;
  surfaceBiome: Biome | undefined;
}

function getSurfaceBiomeForCap(biome: Biome, originBiome?: Biome): Biome {
  if (biome !== 'urban') return biome;
  switch (originBiome) {
    case 'forest':
    case 'ancient_forest':
      return 'forest';
    case 'water':
    case 'river':
      return 'water';
    case 'mountain':
      return 'mountain';
    case 'highland':
      return 'highland';
    case 'marsh':
      return 'marsh';
    default:
      return 'urban';
  }
}

function isWaterfrontTown(biome: Biome | undefined, originBiome?: Biome): boolean {
  return biome === 'urban' && (originBiome === 'water' || originBiome === 'river');
}

/**
 * Maps each polygon side i (vertices[i] -> vertices[(i+1)%N]) to its matching GridEdge & neighbor biome.
 */
function mapSideNeighbors(
  cell: GridCell,
  tileMap: Map<string, TileVisualEntry>
): SideNeighbor[] {
  const n = cell.vertices.length;
  const result: SideNeighbor[] = [];
  for (let i = 0; i < n; i++) {
    const a = cell.worldVertices[i];
    const b = cell.worldVertices[(i + 1) % n];
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;

    let matched: GridEdge | null = null;
    for (const e of cell.edges) {
      if (Math.hypot(e.mid.x - mx, e.mid.z - mz) < 0.03) {
        matched = e;
        break;
      }
    }
    const nt = matched ? tileMap.get(matched.neighborId) : undefined;
    const nb = nt?.biome;
    const ob = nt?.originBiome;
    result.push({
      edge: matched,
      biome: nb,
      originBiome: ob,
      surfaceBiome: nb ? getSurfaceBiomeForCap(nb, ob) : undefined,
    });
  }
  return result;
}

/**
 * Builds a flush, seam-free top cap with smooth vertex-color blending into every adjacent placed tile.
 * Only outer island edges (bordering empty slots) receive a side skirt.
 * Also returns per-vertex biome recipes so seasonal ground colors update smoothly without rebuilding geometry.
 */
function createSeamlessCapGeometry(
  cell: GridCell,
  surfaceBiome: Biome,
  sides: SideNeighbor[]
): { geometry: THREE.BufferGeometry; binding: SeasonalCapBinding } {
  const n = cell.vertices.length;
  const positions: number[] = [];
  const colors: number[] = [];
  const recipes: SeasonalCapVertexRecipe[] = [];

  const selfBiomes: Biome[] = [surfaceBiome];
  const selfColor = BIOME_COLOR_OBJ[surfaceBiome];
  const centerPt = { x: 0, y: CAP_TOP_Y, z: 0 };
  const innerScale = 0.54;

  const pushCapTri = (
    a: { x: number; y: number; z: number },
    b: { x: number; y: number; z: number },
    c: { x: number; y: number; z: number },
    ca: THREE.Color,
    cb: THREE.Color,
    cc: THREE.Color,
    ba: Biome[],
    bb: Biome[],
    bc: Biome[]
  ): void => {
    const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
    if (ny >= 0) {
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      colors.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
      recipes.push({ biomes: ba, scale: 1 }, { biomes: bb, scale: 1 }, { biomes: bc, scale: 1 });
    } else {
      positions.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
      colors.push(ca.r, ca.g, ca.b, cc.r, cc.g, cc.b, cb.r, cb.g, cb.b);
      recipes.push({ biomes: ba, scale: 1 }, { biomes: bc, scale: 1 }, { biomes: bb, scale: 1 });
    }
  };

  // Precompute outer ring (2*N points: corner i, edge midpoint i) with mathematically symmetric neighbor colors
  const outerPts: Array<{ x: number; y: number; z: number; col: THREE.Color; biomes: Biome[] }> = [];
  const innerPts: Array<{ x: number; y: number; z: number; col: THREE.Color; biomes: Biome[] }> = [];

  for (let i = 0; i < n; i++) {
    const v = cell.vertices[i];
    const vNext = cell.vertices[(i + 1) % n];
    const prevNb = sides[(i + n - 1) % n].surfaceBiome;
    const currNb = sides[i].surfaceBiome;

    // Corner i color: average of self + any placed neighbors meeting at this vertex
    const cornerBiomes: Biome[] = [surfaceBiome];
    if (prevNb) cornerBiomes.push(prevNb);
    if (currNb) cornerBiomes.push(currNb);
    const cornerCol = averageBiomeColors(cornerBiomes);

    // Edge midpoint i color: average of self + neighbor across side i
    const midBiomes: Biome[] = currNb ? [surfaceBiome, currNb] : [surfaceBiome];
    const midCol = averageBiomeColors(midBiomes);

    outerPts.push({ x: v.x * FLUSH_SCALE, y: CAP_TOP_Y, z: v.z * FLUSH_SCALE, col: cornerCol, biomes: cornerBiomes });
    outerPts.push({
      x: ((v.x + vNext.x) * 0.5) * FLUSH_SCALE,
      y: CAP_TOP_Y,
      z: ((v.z + vNext.z) * 0.5) * FLUSH_SCALE,
      col: midCol,
      biomes: midBiomes,
    });

    innerPts.push({ x: v.x * innerScale, y: CAP_TOP_Y, z: v.z * innerScale, col: selfColor, biomes: selfBiomes });
    innerPts.push({
      x: ((v.x + vNext.x) * 0.5) * innerScale,
      y: CAP_TOP_Y,
      z: ((v.z + vNext.z) * 0.5) * innerScale,
      col: selfColor,
      biomes: selfBiomes,
    });
  }

  const m = outerPts.length;
  for (let k = 0; k < m; k++) {
    const kNext = (k + 1) % m;
    const in0 = innerPts[k];
    const in1 = innerPts[kNext];
    const out0 = outerPts[k];
    const out1 = outerPts[kNext];

    // Inner fan
    pushCapTri(centerPt, in0, in1, selfColor, in0.col, in1.col, selfBiomes, in0.biomes, in1.biomes);
    // Outer blending band
    pushCapTri(in0, out0, out1, in0.col, out0.col, out1.col, in0.biomes, out0.biomes, out1.biomes);
    pushCapTri(in0, out1, in1, in0.col, out1.col, in1.col, in0.biomes, out1.biomes, in1.biomes);
  }

  // Outer island rim skirt ONLY on exposed (unoccupied) edges
  const skirtCol = selfColor.clone().multiplyScalar(0.84);
  for (let i = 0; i < n; i++) {
    if (sides[i].biome !== undefined) continue;
    const a = cell.vertices[i];
    const b = cell.vertices[(i + 1) % n];
    const ax = a.x * FLUSH_SCALE;
    const az = a.z * FLUSH_SCALE;
    const bx = b.x * FLUSH_SCALE;
    const bz = b.z * FLUSH_SCALE;

    // Outward normal check: cross(edge, up) should point away from origin
    const mx = (ax + bx) * 0.5;
    const mz = (az + bz) * 0.5;
    const ex = bx - ax;
    const ez = bz - az;
    // Candidate normal (-ez, ex)
    const dot = -ez * mx + ex * mz;
    const p0 = dot >= 0 ? { x: ax, z: az } : { x: bx, z: bz };
    const p1 = dot >= 0 ? { x: bx, z: bz } : { x: ax, z: az };

    positions.push(
      p0.x, TOP_Y, p0.z,
      p1.x, TOP_Y, p1.z,
      p1.x, CAP_TOP_Y, p1.z,

      p0.x, TOP_Y, p0.z,
      p1.x, CAP_TOP_Y, p1.z,
      p0.x, CAP_TOP_Y, p0.z
    );
    for (let v = 0; v < 6; v++) {
      colors.push(skirtCol.r, skirtCol.g, skirtCol.b);
      recipes.push({ biomes: selfBiomes, scale: 0.84 });
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return { geometry: geo, binding: { geometry: geo, recipes } };
}

/**
 * Builds a seamless sculpted terrain mesh (used for continuous Mountain ranges & rolling Highlands).
 * Shared boundary vertices depend ONLY on world (x, z) and symmetric neighbor weights,
 * guaranteeing airtight welding across adjacent tiles with zero visible seams.
 */
function createContinuousTerrainGeometry(
  cell: GridCell,
  targetBiome: 'mountain' | 'highland',
  sides: Array<{ edge: GridEdge | null; biome: Biome | undefined }>
): { geometry: THREE.BufferGeometry; binding: SeasonalTerrainBinding } {
  const n = cell.vertices.length;
  const positions: number[] = [];
  const colors: number[] = [];
  const recipes: SeasonalTerrainVertexRecipe[] = [];

  const isSame = (b: Biome | undefined) => b === targetBiome;
  const ringFracs = [0.36, 0.72, FLUSH_SCALE];

  // Outer perimeter (2*N points: corner i, edge midpoint i) with symmetric boundary weight
  const boundaryDirs: Array<{ x: number; z: number; edgeWeight: number }> = [];
  for (let i = 0; i < n; i++) {
    const v = cell.vertices[i];
    const vNext = cell.vertices[(i + 1) % n];
    const prevSame = isSame(sides[(i + n - 1) % n].biome);
    const currSame = isSame(sides[i].biome);

    const cornerW = prevSame && currSame ? 0.9 : prevSame || currSame ? 0.48 : 0.0;
    const midW = currSame ? 0.8 : 0.0;

    boundaryDirs.push({ x: v.x, z: v.z, edgeWeight: cornerW });
    boundaryDirs.push({ x: (v.x + vNext.x) * 0.5, z: (v.z + vNext.z) * 0.5, edgeWeight: midW });
  }

  interface TerrainVert {
    x: number;
    y: number;
    z: number;
    col: THREE.Color;
    seasonal?: { kind: 'highland' | 'mountain_base'; t: number; nTint: number };
  }

  const m = boundaryDirs.length;
  const evalVertMeta = (
    h: number,
    wx: number,
    wz: number
  ): { col: THREE.Color; seasonal?: { kind: 'highland' | 'mountain_base'; t: number; nTint: number } } => {
    const nTint = (valueNoise2D(wx * 1.4, wz * 1.4) - 0.5) * 0.06;
    if (targetBiome === 'mountain') {
      if (h >= 0.72) {
        return { col: new THREE.Color(0xf4f6f9) };
      }
      if (h >= 0.56) {
        const t = (h - 0.56) / 0.16;
        return { col: new THREE.Color(0x7c7d7f).lerp(new THREE.Color(0xf4f6f9), t) };
      }
      if (h >= 0.18) {
        const t = (h - 0.18) / 0.38;
        const c = new THREE.Color(0x757771).lerp(new THREE.Color(0x646464), t);
        c.offsetHSL(0, 0, nTint);
        return { col: c };
      }
      const t = Math.max(0, h / 0.18);
      return {
        col: BIOME_COLOR_OBJ.mountain.clone().lerp(new THREE.Color(0x757771), t),
        seasonal: { kind: 'mountain_base', t, nTint: 0 },
      };
    } else {
      // Highland rolling hills
      const base = BIOME_COLOR_OBJ.highland.clone();
      const crest = new THREE.Color(0x889456);
      const t = Math.min(1, h / 0.24);
      const c = base.lerp(crest, t);
      c.offsetHSL(0, 0, nTint);
      return { col: c, seasonal: { kind: 'highland', t, nTint } };
    }
  };

  const pushTerrainTri = (a: TerrainVert, b: TerrainVert, c: TerrainVert): void => {
    const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
    const ordered = ny >= 0 ? [a, b, c] : [a, c, b];
    for (const v of ordered) {
      const vIdx = positions.length / 3;
      positions.push(v.x, v.y, v.z);
      colors.push(v.col.r, v.col.g, v.col.b);
      if (v.seasonal) {
        recipes.push({
          kind: v.seasonal.kind,
          t: v.seasonal.t,
          nTint: v.seasonal.nTint,
          vertexIndex: vIdx,
        });
      }
    }
  };

  const evalHeight = (lx: number, lz: number, tFrac: number, edgeWeight: number): number => {
    const wx = cell.center.x + lx;
    const wz = cell.center.z + lz;
    const tNorm = Math.min(1, tFrac / FLUSH_SCALE);
    const weight = (1 - tNorm) * 1.0 + tNorm * edgeWeight;

    if (targetBiome === 'mountain') {
      const ridge1 = ridgedNoise2D(wx * 0.72 + 3.1, wz * 0.72 - 2.4);
      const ridge2 = ridgedNoise2D(wx * 1.85 - 11.2, wz * 1.85 + 7.9);
      const coreBoost = (1 - tNorm) * (1 - tNorm) * (0.28 + 0.22 * ridge1);
      return weight * (0.38 + 0.56 * ridge1 + 0.22 * ridge2) + coreBoost;
    } else {
      const hill1 = valueNoise2D(wx * 0.85 + 5.7, wz * 0.85 + 1.9);
      const hill2 = valueNoise2D(wx * 2.1 - 3.3, wz * 2.1 + 8.1);
      const coreBoost = (1 - tNorm) * (1 - tNorm) * 0.08;
      return weight * (0.11 + 0.14 * hill1 + 0.05 * hill2) + coreBoost;
    }
  };

  const centerH = evalHeight(0, 0, 0, 1.0);
  const centerMeta = evalVertMeta(centerH, cell.center.x, cell.center.z);
  const centerPt: TerrainVert = {
    x: 0,
    y: CAP_TOP_Y + centerH,
    z: 0,
    col: centerMeta.col,
    seasonal: centerMeta.seasonal,
  };

  const rings: TerrainVert[][] = [];
  for (const frac of ringFracs) {
    const ring: TerrainVert[] = [];
    for (let k = 0; k < m; k++) {
      const d = boundaryDirs[k];
      const lx = d.x * frac;
      const lz = d.z * frac;
      const h = evalHeight(lx, lz, frac, d.edgeWeight);
      const meta = evalVertMeta(h, cell.center.x + lx, cell.center.z + lz);
      ring.push({
        x: lx,
        y: CAP_TOP_Y + h,
        z: lz,
        col: meta.col,
        seasonal: meta.seasonal,
      });
    }
    rings.push(ring);
  }

  // Center fan to ring 0
  for (let k = 0; k < m; k++) {
    const kNext = (k + 1) % m;
    pushTerrainTri(centerPt, rings[0][k], rings[0][kNext]);
  }

  // Ring-to-ring quads
  for (let r = 0; r < rings.length - 1; r++) {
    const inner = rings[r];
    const outer = rings[r + 1];
    for (let k = 0; k < m; k++) {
      const kNext = (k + 1) % m;
      const i0 = inner[k];
      const i1 = inner[kNext];
      const o0 = outer[k];
      const o1 = outer[kNext];
      pushTerrainTri(i0, o0, o1);
      pushTerrainTri(i0, o1, i1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return { geometry: geo, binding: { geometry: geo, recipes } };
}

/**
 * Smoothly applies the seasonal palette and elevation-tier foliage tints
 * to a built tile's materials and vertex-colored ground cap / rolling hills.
 */
export function applySeasonToBuiltTile(built: BuiltTileVisual, seasonPhase: number): void {
  evaluateSeasonalBiomePalette(seasonPhase, _seasonCapPalette);
  evaluateHighlandCrestColor(seasonPhase, _seasonHighlandCrest);

  // 1. Update foliage materials (oaks, pines, ancient pines, grass tufts, heather, reeds)
  for (let i = 0; i < built.seasonalMaterials.length; i++) {
    const b = built.seasonalMaterials[i];
    evaluateFoliageColor(seasonPhase, b.kind, b.variant, b.elevation, b.material.color);
  }

  // 2. Update seamless ground cap vertex colors (maintains airtight cross-tile blending)
  if (built.seasonalCap) {
    const attr = built.seasonalCap.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (attr) {
      const arr = attr.array as Float32Array;
      const recipes = built.seasonalCap.recipes;
      for (let i = 0; i < recipes.length; i++) {
        const rec = recipes[i];
        let r = 0;
        let g = 0;
        let bl = 0;
        const len = rec.biomes.length;
        for (let j = 0; j < len; j++) {
          const c = _seasonCapPalette[rec.biomes[j]];
          r += c.r;
          g += c.g;
          bl += c.b;
        }
        const factor = rec.scale / Math.max(1, len);
        const idx = i * 3;
        arr[idx] = r * factor;
        arr[idx + 1] = g * factor;
        arr[idx + 2] = bl * factor;
      }
      attr.needsUpdate = true;
    }
  }

  // 3. Update rolling Highland hills & Mountain foothill base vertices
  if (built.seasonalTerrain && built.seasonalTerrain.recipes.length > 0) {
    const attr = built.seasonalTerrain.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (attr) {
      const arr = attr.array as Float32Array;
      const recipes = built.seasonalTerrain.recipes;
      const highlandBase = _seasonCapPalette.highland;
      const mtnBase = _seasonCapPalette.mountain;
      for (let i = 0; i < recipes.length; i++) {
        const rec = recipes[i];
        if (rec.kind === 'highland') {
          _seasonTmpCol.copy(highlandBase).lerp(_seasonHighlandCrest, rec.t);
          if (rec.nTint !== 0) {
            _seasonTmpCol.offsetHSL(0, 0, rec.nTint);
          }
        } else {
          _seasonTmpCol.copy(mtnBase).lerp(_seasonMtnMidCol, rec.t);
        }
        const idx = rec.vertexIndex * 3;
        arr[idx] = _seasonTmpCol.r;
        arr[idx + 1] = _seasonTmpCol.g;
        arr[idx + 2] = _seasonTmpCol.b;
      }
      attr.needsUpdate = true;
    }
  }
}

interface LakeContourPoint {
  x: number;
  z: number;
  /** 'lake_inner' = shared interior of adjacent lakes, 'lake_shore' = shoreline crossing on shared lake edge, 'river' = river mouth, 'dry' = organic rounded shoreline */
  role: 'lake_inner' | 'lake_shore' | 'river' | 'dry';
}

const LAKE_DEEP_COL = new THREE.Color(0x2579ac);
const LAKE_MID_COL = new THREE.Color(0x2d88bc);
const LAKE_SHALLOW_COL = new THREE.Color(0x5bc0dc);
const LAKE_RIVER_COL = new THREE.Color(0x3496c6);

const BANK_SAND_COL = new THREE.Color(0xd9c698);
const BANK_EDGE_COL = new THREE.Color(0xacc07c);
const BANK_RIVER_COL = new THREE.Color(0xc9bc94);

/**
 * Builds a smooth, C1-continuous rounded organic lake/bank perimeter strictly inside `cell`.
 * - Dry corners are rounded with quadratic B-spline arcs + gentle organic wobble.
 * - Shared Lake-Lake edges meet flush at identical world points with perpendicular shoreline tangents
 *   for invisible, continuous multi-tile lake bodies.
 * - River edges flare smoothly into a rounded river mouth matching the river's half-width.
 */
function buildRoundedLakeContour(
  cell: GridCell,
  sides: SideNeighbor[],
  dryScale: number,
  pullDist: number,
  riverHalfWidth: number,
  wobbleAmp: number
): LakeContourPoint[] {
  const n = cell.vertices.length;

  interface SideGeom {
    v0: Vec2;
    v1: Vec2;
    midX: number;
    midZ: number;
    len: number;
    tx: number;
    tz: number;
    nx: number; // inward unit normal
    nz: number;
    kind: 'lake' | 'river' | 'dry';
    enterPt: Vec2;
    exitPt: Vec2;
    midAnchor: Vec2;
  }

  const sideKinds: Array<'lake' | 'river' | 'dry'> = [];
  for (let i = 0; i < n; i++) {
    const b = sides[i].biome;
    const ob = sides[i].originBiome;
    if (b === 'water' || isWaterfrontTown(b, ob)) sideKinds.push('lake');
    else if (b === 'river') sideKinds.push('river');
    else sideKinds.push('dry');
  }

  const sideGeoms: SideGeom[] = [];
  for (let i = 0; i < n; i++) {
    const v0 = cell.vertices[i];
    const v1 = cell.vertices[(i + 1) % n];
    const dx = v1.x - v0.x;
    const dz = v1.z - v0.z;
    const len = Math.max(1e-4, Math.hypot(dx, dz));
    const tx = dx / len;
    const tz = dz / len;
    const midX = (v0.x + v1.x) * 0.5;
    const midZ = (v0.z + v1.z) * 0.5;

    // Inward unit normal pointing toward cell local origin (0, 0)
    let nx = -tz;
    let nz = tx;
    if (nx * -midX + nz * -midZ < 0) {
      nx = -nx;
      nz = -nz;
    }

    const kind = sideKinds[i];
    const prevKind = sideKinds[(i + n - 1) % n];
    const nextKind = sideKinds[(i + 1) % n];

    const wmx = cell.center.x + midX;
    const wmz = cell.center.z + midZ;
    const wobble = (valueNoise2D(wmx * 2.1 + 4.3, wmz * 2.1 - 1.7) - 0.5) * wobbleAmp;
    const s = dryScale + wobble;
    const midAnchor: Vec2 = { x: midX * s, z: midZ * s };

    let enterPt: Vec2;
    let exitPt: Vec2;
    if (kind === 'lake') {
      const pullFrac = Math.min(0.32, pullDist / Math.max(0.25, len));
      enterPt =
        prevKind === 'lake'
          ? { x: v0.x * FLUSH_SCALE, z: v0.z * FLUSH_SCALE }
          : { x: (v0.x + dx * pullFrac) * FLUSH_SCALE, z: (v0.z + dz * pullFrac) * FLUSH_SCALE };
      exitPt =
        nextKind === 'lake'
          ? { x: v1.x * FLUSH_SCALE, z: v1.z * FLUSH_SCALE }
          : { x: (v1.x - dx * pullFrac) * FLUSH_SCALE, z: (v1.z - dz * pullFrac) * FLUSH_SCALE };
    } else if (kind === 'river') {
      const hw = Math.min(riverHalfWidth, len * 0.36);
      enterPt = { x: (midX - tx * hw) * FLUSH_SCALE, z: (midZ - tz * hw) * FLUSH_SCALE };
      exitPt = { x: (midX + tx * hw) * FLUSH_SCALE, z: (midZ + tz * hw) * FLUSH_SCALE };
    } else {
      enterPt = midAnchor;
      exitPt = midAnchor;
    }

    sideGeoms.push({
      v0,
      v1,
      midX,
      midZ,
      len,
      tx,
      tz,
      nx,
      nz,
      kind,
      enterPt,
      exitPt,
      midAnchor,
    });
  }

  const pts: LakeContourPoint[] = [];
  const pushPt = (x: number, z: number, role: LakeContourPoint['role']) => {
    if (pts.length > 0) {
      const last = pts[pts.length - 1];
      if (Math.hypot(last.x - x, last.z - z) < 1e-4) return;
    }
    pts.push({ x, z, role });
  };

  const sampleQuad = (
    p0: Vec2,
    c: Vec2,
    p2: Vec2,
    steps: number,
    role: LakeContourPoint['role']
  ) => {
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const inv = 1 - t;
      const x = inv * inv * p0.x + 2 * inv * t * c.x + t * t * p2.x;
      const z = inv * inv * p0.z + 2 * inv * t * c.z + t * t * p2.z;
      pushPt(x, z, role);
    }
  };

  const sampleCubic = (
    p0: Vec2,
    p1: Vec2,
    p2: Vec2,
    p3: Vec2,
    steps: number,
    endRole: LakeContourPoint['role']
  ) => {
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const inv = 1 - t;
      const x =
        inv * inv * inv * p0.x +
        3 * inv * inv * t * p1.x +
        3 * inv * t * t * p2.x +
        t * t * t * p3.x;
      const z =
        inv * inv * inv * p0.z +
        3 * inv * inv * t * p1.z +
        3 * inv * t * t * p2.z +
        t * t * t * p3.z;
      pushPt(x, z, k === steps ? endRole : 'dry');
    }
  };

  for (let i = 0; i < n; i++) {
    const prev = sideGeoms[(i + n - 1) % n];
    const curr = sideGeoms[i];
    const v = cell.vertices[i];

    // 1. Corner transition from prev.exitPt -> curr.enterPt around vertex v
    if (prev.kind === 'lake' && curr.kind === 'lake') {
      // Both sides are shared lake edges: exact vertex weld at v * FLUSH_SCALE
      pushPt(curr.enterPt.x, curr.enterPt.z, 'lake_inner');
    } else if (prev.kind === 'dry' && curr.kind === 'dry') {
      // Smooth quadratic B-spline rounding of dry polygonal corner
      const wvx = cell.center.x + v.x;
      const wvz = cell.center.z + v.z;
      const cWobble = (valueNoise2D(wvx * 2.3 - 3.1, wvz * 2.3 + 5.7) - 0.5) * wobbleAmp;
      const cs = dryScale + cWobble;
      const ctrl: Vec2 = { x: v.x * cs, z: v.z * cs };
      sampleQuad(prev.exitPt, ctrl, curr.enterPt, 6, 'dry');
    } else if ((prev.kind === 'lake' || prev.kind === 'river') && curr.kind === 'dry') {
      // Leave shared wet edge perpendicularly into the tile and blend smoothly into dry side
      const p0 = prev.exitPt;
      const p3 = curr.enterPt;
      const chord = Math.hypot(p3.x - p0.x, p3.z - p0.z);
      const h1 = Math.min(0.28, chord * 0.34);
      const p1: Vec2 = { x: p0.x + prev.nx * h1, z: p0.z + prev.nz * h1 };

      const ctrl: Vec2 = { x: v.x * dryScale, z: v.z * dryScale };
      const cdx = ctrl.x - p3.x;
      const cdz = ctrl.z - p3.z;
      const cLen = Math.max(1e-4, Math.hypot(cdx, cdz));
      const h2 = Math.min(chord * 0.34, cLen * 0.65);
      const p2: Vec2 = { x: p3.x + (cdx / cLen) * h2, z: p3.z + (cdz / cLen) * h2 };
      sampleCubic(p0, p1, p2, p3, 7, 'dry');
    } else if (prev.kind === 'dry' && (curr.kind === 'lake' || curr.kind === 'river')) {
      // Leave dry side smoothly and arrive perpendicularly at shared wet edge
      const p0 = prev.exitPt;
      const p3 = curr.enterPt;
      const chord = Math.hypot(p3.x - p0.x, p3.z - p0.z);
      const ctrl: Vec2 = { x: v.x * dryScale, z: v.z * dryScale };
      const cdx = ctrl.x - p0.x;
      const cdz = ctrl.z - p0.z;
      const cLen = Math.max(1e-4, Math.hypot(cdx, cdz));
      const h1 = Math.min(chord * 0.34, cLen * 0.65);
      const p1: Vec2 = { x: p0.x + (cdx / cLen) * h1, z: p0.z + (cdz / cLen) * h1 };

      const h2 = Math.min(0.28, chord * 0.34);
      const p2: Vec2 = { x: p3.x + curr.nx * h2, z: p3.z + curr.nz * h2 };
      const endRole: LakeContourPoint['role'] = curr.kind === 'lake' ? 'lake_shore' : 'river';
      sampleCubic(p0, p1, p2, p3, 7, endRole);
    } else {
      // River-to-lake, lake-to-river, or river-to-river corner: smooth perpendicular C-curve
      const p0 = prev.exitPt;
      const p3 = curr.enterPt;
      const chord = Math.hypot(p3.x - p0.x, p3.z - p0.z);
      const h = Math.min(0.28, chord * 0.36);
      const p1: Vec2 = { x: p0.x + prev.nx * h, z: p0.z + prev.nz * h };
      const p2: Vec2 = { x: p3.x + curr.nx * h, z: p3.z + curr.nz * h };
      const endRole: LakeContourPoint['role'] = curr.kind === 'lake' ? 'lake_shore' : 'river';
      sampleCubic(p0, p1, p2, p3, 6, endRole);
    }

    // 2. Straight flush segment along side i (for shared Lake or River edges)
    if (curr.kind === 'lake') {
      const nextKind = sideKinds[(i + 1) % n];
      const endRole: LakeContourPoint['role'] = nextKind === 'lake' ? 'lake_inner' : 'lake_shore';
      const ex = curr.exitPt.x - curr.enterPt.x;
      const ez = curr.exitPt.z - curr.enterPt.z;
      // Symmetric interior transition points so shallow rim stays crisp & matches across shared edge
      if (prev.kind !== 'lake') {
        pushPt(curr.enterPt.x + ex * 0.22, curr.enterPt.z + ez * 0.22, 'lake_inner');
      }
      pushPt(curr.enterPt.x + ex * 0.5, curr.enterPt.z + ez * 0.5, 'lake_inner');
      if (nextKind !== 'lake') {
        pushPt(curr.enterPt.x + ex * 0.78, curr.enterPt.z + ez * 0.78, 'lake_inner');
      }
      pushPt(curr.exitPt.x, curr.exitPt.z, endRole);
    } else if (curr.kind === 'river') {
      pushPt(curr.exitPt.x, curr.exitPt.z, 'river');
    }
  }

  // Remove closing duplicate if first and last coincide
  if (pts.length > 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first.x - last.x, first.z - last.z) < 1e-4) {
      pts.pop();
    }
  }

  return pts;
}

/**
 * Builds the soft, rounded sandy shoreline bank inset within a Lake tile,
 * smoothly blending from grassy-sand at its outer edge to warm beach sand beneath the water.
 */
function createSeamlessLakeBankGeometry(
  cell: GridCell,
  sides: SideNeighbor[]
): THREE.BufferGeometry {
  const bankY = CAP_TOP_Y + 0.006;
  const perimeter = buildRoundedLakeContour(cell, sides, 0.89, 0.13, 0.265, 0.05);
  const positions: number[] = [];
  const colors: number[] = [];
  const centerPt = { x: 0, y: bankY, z: 0 };

  const m = perimeter.length;
  const innerRing: Array<{ x: number; y: number; z: number; col: THREE.Color }> = [];
  const outerRing: Array<{ x: number; y: number; z: number; col: THREE.Color }> = [];

  for (let k = 0; k < m; k++) {
    const p = perimeter[k];
    const isDry = p.role === 'dry';
    const isRiver = p.role === 'river';
    const outCol = isDry ? BANK_EDGE_COL : isRiver ? BANK_RIVER_COL : BANK_SAND_COL;
    const inCol = isRiver ? BANK_RIVER_COL : BANK_SAND_COL;
    const inFrac = isDry ? 0.84 : 0.76;

    outerRing.push({ x: p.x, y: bankY, z: p.z, col: outCol });
    innerRing.push({ x: p.x * inFrac, y: bankY, z: p.z * inFrac, col: inCol });
  }

  for (let k = 0; k < m; k++) {
    const kNext = (k + 1) % m;
    const i0 = innerRing[k];
    const i1 = innerRing[kNext];
    const o0 = outerRing[k];
    const o1 = outerRing[kNext];

    pushTopTri(positions, colors, centerPt, i0, i1, BANK_SAND_COL, i0.col, i1.col);
    pushTopTri(positions, colors, i0, o0, o1, i0.col, o0.col, o1.col);
    pushTopTri(positions, colors, i0, o1, i1, i0.col, o1.col, i1.col);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a smooth, rounded organic Lake water surface with shallow-to-deep vertex color shading.
 * Adjacent Lake tiles weld flush with identical interior colors and tangent-continuous shorelines.
 */
function createSeamlessLakeGeometry(
  cell: GridCell,
  sides: SideNeighbor[]
): THREE.BufferGeometry {
  const waterY = CAP_TOP_Y + 0.014;
  const perimeter = buildRoundedLakeContour(cell, sides, 0.78, 0.22, 0.21, 0.05);
  const positions: number[] = [];
  const colors: number[] = [];
  const centerPt = { x: 0, y: waterY, z: 0 };

  const m = perimeter.length;
  const innerRing: Array<{ x: number; y: number; z: number; col: THREE.Color }> = [];
  const outerRing: Array<{ x: number; y: number; z: number; col: THREE.Color }> = [];

  for (let k = 0; k < m; k++) {
    const p = perimeter[k];
    const outCol =
      p.role === 'lake_inner'
        ? LAKE_DEEP_COL
        : p.role === 'river'
          ? LAKE_RIVER_COL
          : LAKE_SHALLOW_COL;
    const inCol = p.role === 'lake_inner' ? LAKE_DEEP_COL : LAKE_MID_COL;
    const inFrac = p.role === 'lake_inner' ? 0.72 : 0.76;

    outerRing.push({ x: p.x, y: waterY, z: p.z, col: outCol });
    innerRing.push({ x: p.x * inFrac, y: waterY, z: p.z * inFrac, col: inCol });
  }

  for (let k = 0; k < m; k++) {
    const kNext = (k + 1) % m;
    const i0 = innerRing[k];
    const i1 = innerRing[kNext];
    const o0 = outerRing[k];
    const o1 = outerRing[kNext];

    pushTopTri(positions, colors, centerPt, i0, i1, LAKE_DEEP_COL, i0.col, i1.col);
    pushTopTri(positions, colors, i0, o0, o1, i0.col, o0.col, o1.col);
    pushTopTri(positions, colors, i0, o1, i1, i0.col, o1.col, i1.col);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a smooth Quadratic Bezier flat ribbon mesh in XZ at height `y` (no center dots or harsh corners).
 */
function createBezierRibbonGeometry(
  p0: Vec2,
  ctrl: Vec2,
  p2: Vec2,
  halfWidthStart: number,
  halfWidthEnd: number,
  y: number,
  segments = 12
): THREE.BufferGeometry {
  const positions: number[] = [];
  const leftPts: Array<{ x: number; y: number; z: number }> = [];
  const rightPts: Array<{ x: number; y: number; z: number }> = [];

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const inv = 1 - t;
    const px = inv * inv * p0.x + 2 * inv * t * ctrl.x + t * t * p2.x;
    const pz = inv * inv * p0.z + 2 * inv * t * ctrl.z + t * t * p2.z;

    let tx = 2 * inv * (ctrl.x - p0.x) + 2 * t * (p2.x - ctrl.x);
    let tz = 2 * inv * (ctrl.z - p0.z) + 2 * t * (p2.z - ctrl.z);
    const tLen = Math.hypot(tx, tz);
    if (tLen > 1e-5) {
      tx /= tLen;
      tz /= tLen;
    } else {
      tx = 1;
      tz = 0;
    }
    const nx = -tz;
    const nz = tx;
    const hw = halfWidthStart + (halfWidthEnd - halfWidthStart) * t;

    leftPts.push({ x: px + nx * hw, y, z: pz + nz * hw });
    rightPts.push({ x: px - nx * hw, y, z: pz - nz * hw });
  }

  for (let i = 0; i < segments; i++) {
    const l0 = leftPts[i];
    const r0 = rightPts[i];
    const l1 = leftPts[i + 1];
    const r1 = rightPts[i + 1];
    pushFlatTri(positions, l0, l1, r1);
    pushFlatTri(positions, l0, r1, r0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Extrudes a 2D convex polygon (in local XZ coordinates) vertically into a 3D prism
 * sitting from `yOffset` to `yOffset + height`.
 */
export function createPolygonPrismGeometry(
  vertices: ReadonlyArray<Vec2>,
  height: number,
  scaleXY = 1.0,
  yOffset = 0,
  bevelSize = 0
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < vertices.length; i++) {
    const vx = vertices[i].x * scaleXY;
    // Negate Z so rotateX(-PI/2) maps (vx, -vz, z) -> (vx, z, vz)
    const vy = -vertices[i].z * scaleXY;
    if (i === 0) shape.moveTo(vx, vy);
    else shape.lineTo(vx, vy);
  }
  shape.closePath();

  const effectiveDepth = Math.max(0.005, height - bevelSize * 1.4);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: effectiveDepth,
    bevelEnabled: bevelSize > 0,
    bevelThickness: bevelSize * 0.7,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI * 0.5);
  geo.translate(0, yOffset + (bevelSize > 0 ? bevelSize * 0.7 : 0), 0);
  geo.computeVertexNormals();
  return geo;
}

export function createGhostPolygonGeometry(cell: GridCell): THREE.BufferGeometry {
  return createPolygonPrismGeometry(cell.vertices, 0.075, 0.92, 0.005, 0.012);
}

function createPineTree(
  scale: number,
  color: number,
  onFoliageMat?: (mat: THREE.MeshStandardMaterial) => void
): THREE.Group {
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.035 * scale, 0.05 * scale, 0.22 * scale, 6),
    makeMat(0x735138, 0.9)
  );
  trunk.position.y = 0.11 * scale;
  trunk.castShadow = true;
  g.add(trunk);

  const foliageMat = makeMat(color, 0.8);
  if (onFoliageMat) onFoliageMat(foliageMat);
  const c1 = new THREE.Mesh(new THREE.ConeGeometry(0.2 * scale, 0.34 * scale, 7), foliageMat);
  c1.position.y = 0.32 * scale;
  c1.castShadow = true;
  g.add(c1);

  const c2 = new THREE.Mesh(new THREE.ConeGeometry(0.15 * scale, 0.28 * scale, 7), foliageMat);
  c2.position.y = 0.5 * scale;
  c2.castShadow = true;
  g.add(c2);

  return g;
}

function createOakTree(
  scale: number,
  color: number,
  onFoliageMat?: (mat: THREE.MeshStandardMaterial) => void
): THREE.Group {
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.035 * scale, 0.055 * scale, 0.25 * scale, 6),
    makeMat(0x7a563b, 0.9)
  );
  trunk.position.y = 0.125 * scale;
  trunk.castShadow = true;
  g.add(trunk);

  const crownMat = makeMat(color, 0.8);
  if (onFoliageMat) onFoliageMat(crownMat);
  const main = new THREE.Mesh(new THREE.DodecahedronGeometry(0.19 * scale, 0), crownMat);
  main.position.y = 0.36 * scale;
  main.castShadow = true;
  g.add(main);

  const puff = new THREE.Mesh(new THREE.DodecahedronGeometry(0.13 * scale, 0), crownMat);
  puff.position.set(0.09 * scale, 0.32 * scale, 0.05 * scale);
  puff.castShadow = true;
  g.add(puff);

  return g;
}

function createCottage(scale: number, roofColor: number, windowMat: THREE.MeshStandardMaterial): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.28 * scale, 0.22 * scale, 0.24 * scale),
    makeMat(0xf5ead4, 0.85)
  );
  body.position.y = 0.11 * scale;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(0.24 * scale, 0.18 * scale, 4),
    makeMat(roofColor, 0.78)
  );
  roof.rotation.y = Math.PI * 0.25;
  roof.position.y = 0.3 * scale;
  roof.castShadow = true;
  g.add(roof);

  const chimney = new THREE.Mesh(
    new THREE.BoxGeometry(0.05 * scale, 0.12 * scale, 0.05 * scale),
    makeMat(0x9c5a44, 0.88)
  );
  chimney.position.set(0.07 * scale, 0.32 * scale, -0.04 * scale);
  g.add(chimney);

  const door = new THREE.Mesh(
    new THREE.BoxGeometry(0.055 * scale, 0.1 * scale, 0.016 * scale),
    makeMat(0x7c4e2d, 0.88)
  );
  door.position.set(-0.065 * scale, 0.05 * scale, 0.122 * scale);
  g.add(door);

  const win1 = new THREE.Mesh(new THREE.BoxGeometry(0.064 * scale, 0.064 * scale, 0.018 * scale), windowMat);
  win1.position.set(0.05 * scale, 0.125 * scale, 0.122 * scale);
  g.add(win1);

  const win2 = new THREE.Mesh(new THREE.BoxGeometry(0.018 * scale, 0.064 * scale, 0.064 * scale), windowMat);
  win2.position.set(0.142 * scale, 0.125 * scale, 0);
  g.add(win2);

  return g;
}

function createLogCabin(scale: number, roofColor: number, windowMat: THREE.MeshStandardMaterial): THREE.Group {
  const g = new THREE.Group();
  const logMat = makeMat(0x8a5b36, 0.88);
  const darkLogMat = makeMat(0x633f24, 0.9);
  const stoneMat = makeMat(0x7c7a74, 0.9);

  // Main timber log body
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.28 * scale, 0.21 * scale, 0.24 * scale), logMat);
  body.position.y = 0.105 * scale;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // Interlocking protruding corner log-ends
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const corner = new THREE.Mesh(
        new THREE.BoxGeometry(0.045 * scale, 0.2 * scale, 0.045 * scale),
        darkLogMat
      );
      corner.position.set(sx * 0.142 * scale, 0.1 * scale, sz * 0.122 * scale);
      corner.castShadow = true;
      g.add(corner);
    }
  }

  // Steep mossy / dark-wood pitched roof
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(0.26 * scale, 0.25 * scale, 4),
    makeMat(roofColor, 0.84)
  );
  roof.rotation.y = Math.PI * 0.25;
  roof.position.y = 0.33 * scale;
  roof.castShadow = true;
  g.add(roof);

  // Stone chimney
  const chimney = new THREE.Mesh(
    new THREE.BoxGeometry(0.056 * scale, 0.15 * scale, 0.056 * scale),
    stoneMat
  );
  chimney.position.set(0.075 * scale, 0.36 * scale, -0.04 * scale);
  chimney.castShadow = true;
  g.add(chimney);

  const door = new THREE.Mesh(
    new THREE.BoxGeometry(0.055 * scale, 0.098 * scale, 0.018 * scale),
    darkLogMat
  );
  door.position.set(-0.055 * scale, 0.049 * scale, 0.122 * scale);
  g.add(door);

  const win1 = new THREE.Mesh(new THREE.BoxGeometry(0.062 * scale, 0.062 * scale, 0.018 * scale), windowMat);
  win1.position.set(0.055 * scale, 0.12 * scale, 0.122 * scale);
  g.add(win1);

  const win2 = new THREE.Mesh(new THREE.BoxGeometry(0.018 * scale, 0.062 * scale, 0.062 * scale), windowMat);
  win2.position.set(0.142 * scale, 0.12 * scale, 0);
  g.add(win2);

  return g;
}

function createWoodpile(scale: number): THREE.Group {
  const g = new THREE.Group();
  const barkMat = makeMat(0x6e4729, 0.9);
  const cutMat = makeMat(0xd9be93, 0.85);
  const logR = 0.022 * scale;
  const logLen = 0.13 * scale;
  const offsets: Array<[number, number]> = [
    [-logR * 2.0, logR],
    [0, logR],
    [logR * 2.0, logR],
    [-logR * 1.0, logR * 2.75],
    [logR * 1.0, logR * 2.75],
    [0, logR * 4.5],
  ];
  const logGeo = new THREE.CylinderGeometry(logR, logR, logLen, 6);
  const capGeo = new THREE.CylinderGeometry(logR * 0.78, logR * 0.78, logLen + 0.004 * scale, 6);
  for (const [ox, oy] of offsets) {
    const log = new THREE.Mesh(logGeo, barkMat);
    log.rotation.x = Math.PI * 0.5;
    log.position.set(ox, oy, 0);
    log.castShadow = true;
    g.add(log);
    const ends = new THREE.Mesh(capGeo, cutMat);
    ends.rotation.x = Math.PI * 0.5;
    ends.position.set(ox, oy, 0);
    g.add(ends);
  }
  return g;
}

function createStiltCottage(
  scale: number,
  wallColor: number,
  roofColor: number,
  windowMat: THREE.MeshStandardMaterial,
  stiltHeight = 0.09
): THREE.Group {
  const g = new THREE.Group();
  const stiltMat = makeMat(0x5a3e26, 0.9);
  const deckMat = makeMat(0x967048, 0.88);
  const sh = stiltHeight * scale;

  // 4 timber pilings rising out of water/marsh
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const piling = new THREE.Mesh(
        new THREE.CylinderGeometry(0.017 * scale, 0.02 * scale, sh + 0.03 * scale, 6),
        stiltMat
      );
      piling.position.set(sx * 0.13 * scale, sh * 0.5 - 0.01 * scale, sz * 0.115 * scale);
      piling.castShadow = true;
      g.add(piling);
    }
  }

  // Raised wooden deck platform
  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(0.34 * scale, 0.028 * scale, 0.3 * scale),
    deckMat
  );
  deck.position.y = sh;
  deck.castShadow = true;
  deck.receiveShadow = true;
  g.add(deck);

  const baseY = sh + 0.014 * scale;

  // Cottage body
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.26 * scale, 0.2 * scale, 0.22 * scale),
    makeMat(wallColor, 0.84)
  );
  body.position.y = baseY + 0.1 * scale;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // Roof
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(0.23 * scale, 0.18 * scale, 4),
    makeMat(roofColor, 0.78)
  );
  roof.rotation.y = Math.PI * 0.25;
  roof.position.y = baseY + 0.285 * scale;
  roof.castShadow = true;
  g.add(roof);

  // Slender chimney / stovepipe
  const chimney = new THREE.Mesh(
    new THREE.CylinderGeometry(0.02 * scale, 0.024 * scale, 0.12 * scale, 6),
    makeMat(0x5c534c, 0.85)
  );
  chimney.position.set(0.065 * scale, baseY + 0.31 * scale, -0.04 * scale);
  g.add(chimney);

  const win1 = new THREE.Mesh(new THREE.BoxGeometry(0.062 * scale, 0.062 * scale, 0.018 * scale), windowMat);
  win1.position.set(0, baseY + 0.11 * scale, 0.112 * scale);
  g.add(win1);

  const win2 = new THREE.Mesh(new THREE.BoxGeometry(0.018 * scale, 0.062 * scale, 0.062 * scale), windowMat);
  win2.position.set(0.132 * scale, baseY + 0.11 * scale, 0);
  g.add(win2);

  return g;
}

function createRowboat(scale: number): THREE.Group {
  const g = new THREE.Group();
  const hullMat = makeMat(0x8c5934, 0.84);
  const innerMat = makeMat(0x5e3a1f, 0.9);
  const seatMat = makeMat(0xd9be93, 0.85);

  const hull = new THREE.Mesh(new THREE.BoxGeometry(0.1 * scale, 0.042 * scale, 0.22 * scale), hullMat);
  hull.position.y = 0.021 * scale;
  hull.castShadow = true;
  g.add(hull);

  // Tapered bow and stern
  const bow = new THREE.Mesh(new THREE.ConeGeometry(0.052 * scale, 0.08 * scale, 4), hullMat);
  bow.rotation.x = Math.PI * 0.5;
  bow.rotation.y = Math.PI * 0.25;
  bow.position.set(0, 0.024 * scale, 0.135 * scale);
  g.add(bow);

  const stern = new THREE.Mesh(new THREE.ConeGeometry(0.052 * scale, 0.065 * scale, 4), hullMat);
  stern.rotation.x = -Math.PI * 0.5;
  stern.rotation.y = Math.PI * 0.25;
  stern.position.set(0, 0.024 * scale, -0.13 * scale);
  g.add(stern);

  const inner = new THREE.Mesh(new THREE.BoxGeometry(0.072 * scale, 0.02 * scale, 0.17 * scale), innerMat);
  inner.position.y = 0.036 * scale;
  g.add(inner);

  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.082 * scale, 0.012 * scale, 0.034 * scale), seatMat);
  seat.position.set(0, 0.046 * scale, 0.01 * scale);
  g.add(seat);

  const oar = new THREE.Mesh(new THREE.CylinderGeometry(0.006 * scale, 0.006 * scale, 0.16 * scale, 5), seatMat);
  oar.rotation.x = Math.PI * 0.5;
  oar.rotation.z = 0.22;
  oar.position.set(0.02 * scale, 0.054 * scale, -0.01 * scale);
  g.add(oar);

  return g;
}

function createAlpineChalet(
  scale: number,
  roofColor: number,
  windowMat: THREE.MeshStandardMaterial,
  snowTrim: boolean
): THREE.Group {
  const g = new THREE.Group();
  const stoneMat = makeMat(0x8a8882, 0.9);
  const timberMat = makeMat(0x8c623d, 0.85);

  // Sturdy stone lower story
  const stoneBase = new THREE.Mesh(
    new THREE.BoxGeometry(0.28 * scale, 0.14 * scale, 0.24 * scale),
    stoneMat
  );
  stoneBase.position.y = 0.07 * scale;
  stoneBase.castShadow = true;
  stoneBase.receiveShadow = true;
  g.add(stoneBase);

  // Warm timber upper story / alpine balcony level
  const upper = new THREE.Mesh(
    new THREE.BoxGeometry(0.26 * scale, 0.1 * scale, 0.22 * scale),
    timberMat
  );
  upper.position.y = 0.19 * scale;
  upper.castShadow = true;
  upper.receiveShadow = true;
  g.add(upper);

  // Broad slate/stone alpine roof
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(0.265 * scale, 0.21 * scale, 4),
    makeMat(roofColor, 0.8)
  );
  roof.rotation.y = Math.PI * 0.25;
  roof.position.y = 0.34 * scale;
  roof.castShadow = true;
  g.add(roof);

  if (snowTrim) {
    const snowCap = new THREE.Mesh(
      new THREE.ConeGeometry(0.14 * scale, 0.11 * scale, 4),
      makeMat(0xf2f5f8, 0.72)
    );
    snowCap.rotation.y = Math.PI * 0.25;
    snowCap.position.y = 0.395 * scale;
    g.add(snowCap);
  }

  // Stone chimney
  const chimney = new THREE.Mesh(
    new THREE.BoxGeometry(0.058 * scale, 0.14 * scale, 0.058 * scale),
    makeMat(0x74736f, 0.9)
  );
  chimney.position.set(0.08 * scale, 0.36 * scale, -0.04 * scale);
  chimney.castShadow = true;
  g.add(chimney);

  const win1 = new THREE.Mesh(new THREE.BoxGeometry(0.068 * scale, 0.058 * scale, 0.018 * scale), windowMat);
  win1.position.set(0, 0.185 * scale, 0.112 * scale);
  g.add(win1);

  const win2 = new THREE.Mesh(new THREE.BoxGeometry(0.018 * scale, 0.058 * scale, 0.068 * scale), windowMat);
  win2.position.set(0.132 * scale, 0.185 * scale, 0);
  g.add(win2);

  return g;
}

function createLanternPost(
  postColor: number,
  windowMat: THREE.MeshStandardMaterial,
  height = 0.24,
  stoneBase = false
): THREE.Group {
  const g = new THREE.Group();
  if (stoneBase) {
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.036, 0.048, 0.055, 6),
      makeMat(0x7c7a74, 0.9)
    );
    base.position.y = 0.027;
    g.add(base);
  }
  const post = new THREE.Mesh(
    new THREE.CylinderGeometry(0.014, 0.018, height, 5),
    makeMat(postColor, 0.85)
  );
  post.position.y = height * 0.5;
  post.castShadow = true;
  g.add(post);

  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.036, 7, 6), windowMat);
  bulb.position.y = height + 0.015;
  g.add(bulb);
  return g;
}

function isWaterLike(b: Biome | undefined): boolean {
  return b === 'water' || b === 'river';
}

function isForestLike(b: Biome | undefined): boolean {
  return b === 'forest' || b === 'ancient_forest';
}

export function buildTileVisual(
  cell: GridCell,
  biome: Biome,
  tileMap: Map<string, TileVisualEntry>,
  originBiome?: Biome,
  seasonPhase = INITIAL_SEASON_PHASE
): BuiltTileVisual {
  const group = new THREE.Group();
  const swayParts: THREE.Object3D[] = [];
  const waterMeshes: THREE.Mesh[] = [];
  const fireflies: THREE.Object3D[] = [];
  const seasonalMaterials: SeasonalMaterialBinding[] = [];
  let seasonalTerrain: SeasonalTerrainBinding | null = null;

  const resolvedOrigin = originBiome ?? tileMap.get(cell.id)?.originBiome;
  const seedSalt = biome === 'urban' ? biome.length * 31 + (resolvedOrigin?.length ?? 0) * 17 : biome.length * 31;
  const rand = seededRandom(hashCellId(cell.id, seedSalt));
  const cellScale = Math.max(0.75, Math.min(1.18, cell.inradius / 0.78));
  const sides = mapSideNeighbors(cell, tileMap);
  const surfaceBiome = getSurfaceBiomeForCap(biome, resolvedOrigin);

  // Determine elevation tier for subtle alpine/highland vs. lowland foliage tinting
  let baseElevation = 0.0;
  if (biome === 'mountain' || (biome === 'urban' && resolvedOrigin === 'mountain')) {
    baseElevation = 0.95;
  } else if (biome === 'highland' || (biome === 'urban' && resolvedOrigin === 'highland')) {
    baseElevation = 0.58;
  } else {
    // Lowland tiles bordering Mountains or Highlands pick up a subtle foothill elevation tint
    let touchesMountain = false;
    let touchesHighland = false;
    for (const s of sides) {
      if (s.biome === 'mountain') touchesMountain = true;
      else if (s.biome === 'highland') touchesHighland = true;
    }
    if (touchesMountain) baseElevation = 0.28;
    else if (touchesHighland) baseElevation = 0.16;
  }

  const registerFoliage = (
    material: THREE.MeshStandardMaterial,
    kind: FoliageKind,
    variant: number,
    elevation = baseElevation
  ): void => {
    seasonalMaterials.push({ material, kind, elevation, variant });
  };

  // 1. Flush, seam-free clay island plinth (fuses adjacent tiles into one continuous island)
  const plinthGeo = createPolygonPrismGeometry(cell.vertices, TILE_BASE_HEIGHT, FLUSH_SCALE, 0, 0);
  const plinth = new THREE.Mesh(plinthGeo, plinthMat);
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  group.add(plinth);

  // 2. Seamless vertex-color-blended top ground cap (zero gaps, smooth transitions between biomes)
  const capRes = createSeamlessCapGeometry(cell, surfaceBiome, sides);
  const cap = new THREE.Mesh(capRes.geometry, seamlessCapMat);
  cap.receiveShadow = true;
  group.add(cap);
  const seasonalCap = capRes.binding;

  // 3. Biome-specific WFC-style seamless multi-tile features
  if (biome === 'grassland') {
    const flowerColors = [0xfff6d6, 0xf7b2ad, 0xa8d8f0, 0xffe07d];
    const tuftMat = makeMat(0x6fa84d, 0.85);
    registerFoliage(tuftMat, 'grass', rand());
    for (let i = 0; i < 7; i++) {
      const a = rand() * Math.PI * 2;
      const pt = pointInCellAlongAngle(cell, a, 0.12 + rand() * 0.68);
      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.11, 5), tuftMat);
      tuft.position.set(pt.x, CAP_TOP_Y + 0.04, pt.z);
      tuft.rotation.y = rand() * Math.PI;
      group.add(tuft);
      swayParts.push(tuft);
    }
    for (let i = 0; i < 6; i++) {
      const a = rand() * Math.PI * 2;
      const pt = pointInCellAlongAngle(cell, a, 0.1 + rand() * 0.72);
      const fl = new THREE.Mesh(
        new THREE.SphereGeometry(0.032, 6, 5),
        makeMat(flowerColors[Math.floor(rand() * flowerColors.length)], 0.6)
      );
      fl.position.set(pt.x, CAP_TOP_Y + 0.028, pt.z);
      group.add(fl);
    }

    // Cross-boundary meadow tufts & wildflowers across shared Grassland edges
    for (const edge of cell.edges) {
      if (tileMap.get(edge.neighborId)?.biome !== 'grassland') continue;
      if (cell.id >= edge.neighborId) continue;
      const eRand = seededRandom(hashCellId(`${cell.id}:${edge.neighborId}`, 17));
      const mx = edge.mid.x - cell.center.x;
      const mz = edge.mid.z - cell.center.z;
      const tx = edge.v1.x - edge.v0.x;
      const tz = edge.v1.z - edge.v0.z;
      for (let k = 0; k < 2; k++) {
        const u = (eRand() - 0.5) * 0.55;
        const px = mx + tx * u;
        const pz = mz + tz * u;
        const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.052, 0.105, 5), tuftMat);
        tuft.position.set(px, CAP_TOP_Y + 0.04, pz);
        tuft.rotation.y = eRand() * Math.PI;
        group.add(tuft);
        swayParts.push(tuft);
      }
      const fl = new THREE.Mesh(
        new THREE.SphereGeometry(0.032, 6, 5),
        makeMat(flowerColors[Math.floor(eRand() * flowerColors.length)], 0.6)
      );
      fl.position.set(mx + tx * (eRand() - 0.5) * 0.4, CAP_TOP_Y + 0.028, mz + tz * (eRand() - 0.5) * 0.4);
      group.add(fl);
    }
  } else if (biome === 'forest') {
    const greens = [0x3d7541, 0x4b8749, 0x2f6338, 0x5d944e];
    const count = 5;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.55;
      const frac = i === 0 ? rand() * 0.22 : 0.42 + rand() * 0.34;
      const pt = pointInCellAlongAngle(cell, a, frac);
      const s = (0.78 + rand() * 0.38) * cellScale;
      const col = greens[Math.floor(rand() * greens.length)];
      const variant = rand();
      const isPine = rand() > 0.42;
      const tree = isPine
        ? createPineTree(s, col, (m) => registerFoliage(m, 'conifer', variant))
        : createOakTree(s, col, (m) => registerFoliage(m, 'deciduous', variant));
      tree.position.set(pt.x, CAP_TOP_Y - 0.005, pt.z);
      tree.rotation.y = rand() * Math.PI * 2;
      group.add(tree);
      swayParts.push(tree);
    }

    // Continuous canopy: spawn bridging trees directly along shared Forest/Ancient Forest edges
    for (const edge of cell.edges) {
      const nb = tileMap.get(edge.neighborId)?.biome;
      if (!isForestLike(nb)) continue;
      if (cell.id >= edge.neighborId) continue;
      const eRand = seededRandom(hashCellId(`${cell.id}:${edge.neighborId}`, 43));
      const mx = edge.mid.x - cell.center.x;
      const mz = edge.mid.z - cell.center.z;
      const tx = edge.v1.x - edge.v0.x;
      const tz = edge.v1.z - edge.v0.z;
      const bridgeCount = edge.length > 0.72 ? 2 : 1;
      for (let k = 0; k < bridgeCount; k++) {
        const u = bridgeCount === 1 ? (eRand() - 0.5) * 0.26 : (k === 0 ? -0.22 : 0.22) + (eRand() - 0.5) * 0.1;
        const s = (0.82 + eRand() * 0.34) * cellScale;
        const col = greens[Math.floor(eRand() * greens.length)];
        const variant = eRand();
        const isPine = eRand() > 0.42;
        const tree = isPine
          ? createPineTree(s, col, (m) => registerFoliage(m, 'conifer', variant))
          : createOakTree(s, col, (m) => registerFoliage(m, 'deciduous', variant));
        tree.position.set(mx + tx * u, CAP_TOP_Y - 0.005, mz + tz * u);
        tree.rotation.y = eRand() * Math.PI * 2;
        group.add(tree);
        swayParts.push(tree);
      }
    }
  } else if (biome === 'water') {
    const bankGeo = createSeamlessLakeBankGeometry(cell, sides);
    const bankMesh = new THREE.Mesh(bankGeo, lakeBankMat);
    bankMesh.receiveShadow = true;
    group.add(bankMesh);

    const lakeGeo = createSeamlessLakeGeometry(cell, sides);
    const surf = new THREE.Mesh(lakeGeo, waterSurfaceMat);
    surf.receiveShadow = true;
    group.add(surf);
    waterMeshes.push(surf);

    // Subtle specular shimmer rings on calm lake water
    const rippleMat = makeMat(0xc2ecfa, 0.25);
    for (let i = 0; i < 2; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry((0.12 + i * 0.09) * cellScale, 0.011, 5, 16),
        rippleMat
      );
      ring.rotation.x = Math.PI * 0.5;
      const pt = pointInCellAlongAngle(cell, rand() * Math.PI * 2, rand() * 0.24);
      ring.position.set(pt.x, CAP_TOP_Y + 0.02, pt.z);
      group.add(ring);
    }
  } else if (biome === 'mountain') {
    // Welded continuous alpine mountain range mesh (zero separate per-tile cones or gaps)
    const mtnRes = createContinuousTerrainGeometry(cell, 'mountain', sides);
    const mtnMesh = new THREE.Mesh(mtnRes.geometry, mountainTerrainMat);
    mtnMesh.castShadow = true;
    mtnMesh.receiveShadow = true;
    group.add(mtnMesh);
    seasonalTerrain = mtnRes.binding;
  } else if (biome === 'highland') {
    // Welded continuous rolling Highland hills
    const hillRes = createContinuousTerrainGeometry(cell, 'highland', sides);
    const hillMesh = new THREE.Mesh(hillRes.geometry, highlandTerrainMat);
    hillMesh.castShadow = true;
    hillMesh.receiveShadow = true;
    group.add(hillMesh);
    seasonalTerrain = hillRes.binding;

    const rockMat = makeMat(0x88847b, 0.9);
    const heatherMat = makeMat(0xa674a1, 0.82);
    registerFoliage(heatherMat, 'heather', rand());

    for (let i = 0; i < 4; i++) {
      const a = rand() * Math.PI * 2;
      const frac = 0.2 + rand() * 0.48;
      const pt = pointInCellAlongAngle(cell, a, frac);
      const boulder = new THREE.Mesh(new THREE.DodecahedronGeometry(0.08 + rand() * 0.05, 0), rockMat);
      boulder.position.set(pt.x, CAP_TOP_Y + 0.14 + (1 - frac) * 0.08, pt.z);
      boulder.scale.y = 0.7;
      boulder.castShadow = true;
      group.add(boulder);
    }

    for (let i = 0; i < 4; i++) {
      const a = rand() * Math.PI * 2;
      const frac = 0.16 + rand() * 0.52;
      const pt = pointInCellAlongAngle(cell, a, frac);
      const bush = new THREE.Mesh(new THREE.SphereGeometry(0.052, 6, 5), heatherMat);
      bush.position.set(pt.x, CAP_TOP_Y + 0.16 + (1 - frac) * 0.08, pt.z);
      group.add(bush);
    }

    // Cross-boundary heather & rocks across shared Highland edges
    for (const edge of cell.edges) {
      if (tileMap.get(edge.neighborId)?.biome !== 'highland') continue;
      if (cell.id >= edge.neighborId) continue;
      const eRand = seededRandom(hashCellId(`${cell.id}:${edge.neighborId}`, 61));
      const mx = edge.mid.x - cell.center.x;
      const mz = edge.mid.z - cell.center.z;
      const boulder = new THREE.Mesh(new THREE.DodecahedronGeometry(0.085, 0), rockMat);
      boulder.position.set(mx, CAP_TOP_Y + 0.16, mz);
      boulder.scale.y = 0.68;
      boulder.castShadow = true;
      group.add(boulder);
      const bush = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 5), heatherMat);
      bush.position.set(mx + (eRand() - 0.5) * 0.18, CAP_TOP_Y + 0.17, mz + (eRand() - 0.5) * 0.18);
      group.add(bush);
    }
  } else if (biome === 'urban') {
    const windowMat = makeMat(0xffe7a8, 0.3, 0xffad33, 0.22);
    const variant: TownVariant = getTownVariant(resolvedOrigin);
    const adjUrbanEdges = cell.edges.filter((e) => tileMap.get(e.neighborId)?.biome === 'urban');
    const townScale = Math.min(1.05, cellScale);

    const urbanReedStalkMat = makeMat(0x527545, 0.85);
    registerFoliage(urbanReedStalkMat, 'reed', rand());
    const addReedAt = (rx: number, rz: number, yBase: number) => {
      const reed = new THREE.Group();
      const stalk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.011, 0.014, 0.24, 5),
        urbanReedStalkMat
      );
      stalk.position.y = 0.12;
      reed.add(stalk);
      const tip = new THREE.Mesh(
        new THREE.CylinderGeometry(0.022, 0.022, 0.065, 6),
        makeMat(0x6b442b, 0.9)
      );
      tip.position.y = 0.21;
      reed.add(tip);
      reed.position.set(rx, yBase, rz);
      group.add(reed);
      swayParts.push(reed);
    };

    if (variant === 'water') {
      // --- WATER / LAKE / RIVERFRONT TOWN ---
      // Seamless sandy shoreline & shallow-to-deep water surface matching adjacent Lakes/Rivers
      const bankGeo = createSeamlessLakeBankGeometry(cell, sides);
      const bankMesh = new THREE.Mesh(bankGeo, lakeBankMat);
      bankMesh.receiveShadow = true;
      group.add(bankMesh);

      const lakeGeo = createSeamlessLakeGeometry(cell, sides);
      const surf = new THREE.Mesh(lakeGeo, waterSurfaceMat);
      surf.receiveShadow = true;
      group.add(surf);
      waterMeshes.push(surf);

      const plankMat = makeMat(0x9c764e, 0.88);
      const pilingMat = makeMat(0x5a3e26, 0.9);
      const dockY = CAP_TOP_Y + 0.072;

      // Central wooden harbor deck on pilings
      const hubR = Math.min(0.32, cell.inradius * 0.42);
      const hubDeck = new THREE.Mesh(
        new THREE.CylinderGeometry(hubR, hubR + 0.01, 0.026, 8),
        plankMat
      );
      hubDeck.position.y = dockY;
      hubDeck.castShadow = true;
      hubDeck.receiveShadow = true;
      group.add(hubDeck);

      for (let p = 0; p < 6; p++) {
        const pa = (p / 6) * Math.PI * 2;
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, 0.08, 6), pilingMat);
        post.position.set(Math.cos(pa) * (hubR - 0.03), CAP_TOP_Y + 0.04, Math.sin(pa) * (hubR - 0.03));
        post.castShadow = true;
        group.add(post);
      }

      // Helper to build a raised wooden pier/walkway from (x0,z0) to (x1,z1)
      const addWoodenPier = (x0: number, z0: number, x1: number, z1: number, width: number) => {
        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) return;
        const angle = Math.atan2(dx, dz);
        const deck = new THREE.Mesh(new THREE.BoxGeometry(width, 0.024, len), plankMat);
        deck.position.set((x0 + x1) * 0.5, dockY, (z0 + z1) * 0.5);
        deck.rotation.y = angle;
        deck.castShadow = true;
        deck.receiveShadow = true;
        group.add(deck);

        // Support pilings & bollards near pier end
        const perpX = Math.cos(angle) * (width * 0.42);
        const perpZ = -Math.sin(angle) * (width * 0.42);
        for (const t of [0.55, 0.94]) {
          const px = x0 + dx * t;
          const pz = z0 + dz * t;
          for (const s of [-1, 1]) {
            const pil = new THREE.Mesh(
              new THREE.CylinderGeometry(0.014, 0.017, t > 0.8 ? 0.115 : 0.075, 5),
              pilingMat
            );
            pil.position.set(px + perpX * s, CAP_TOP_Y + (t > 0.8 ? 0.058 : 0.038), pz + perpZ * s);
            pil.castShadow = true;
            group.add(pil);
          }
        }
      };

      // Wooden piers connecting to adjacent urban tiles
      for (const edge of adjUrbanEdges) {
        const mx = (edge.mid.x - cell.center.x) * 1.02;
        const mz = (edge.mid.z - cell.center.z) * 1.02;
        addWoodenPier(0, 0, mx, mz, 0.16);
      }

      // Harbor lantern on central deck
      const lantern = createLanternPost(0x3f332a, windowMat, 0.24);
      lantern.position.set(0.02, dockY + 0.012, 0.02);
      group.add(lantern);

      // 3 Waterfront stilt cottages around the harbor deck, linked by short piers
      const coastalRoofs = [0x4a748c, 0x567d6e, 0x8c6347];
      const coastalWalls = [0xf2efe4, 0xe4eceb, 0xefe7d5];
      const baseAngle = rand() * Math.PI * 2;
      const cottageScales = [0.96, 0.88, 0.84];
      for (let i = 0; i < 3; i++) {
        const a = baseAngle + (i * Math.PI * 2) / 3 + (rand() - 0.5) * 0.22;
        const pt = pointInCellAlongAngle(cell, a, 0.44);
        addWoodenPier(0, 0, pt.x * 0.78, pt.z * 0.78, 0.11);
        const c = createStiltCottage(
          cottageScales[i] * townScale,
          coastalWalls[i % coastalWalls.length],
          coastalRoofs[i % coastalRoofs.length],
          windowMat,
          0.085
        );
        c.position.set(pt.x, CAP_TOP_Y + 0.008, pt.z);
        c.rotation.y = a + Math.PI * 0.5;
        group.add(c);
      }

      // Extra fishing pier extending out into the water + moored wooden rowboat
      const pierAngle = baseAngle + Math.PI / 3;
      const pierTip = pointInCellAlongAngle(cell, pierAngle, 0.58);
      addWoodenPier(0, 0, pierTip.x, pierTip.z, 0.11);

      const boat = createRowboat(0.95 * townScale);
      const boatA = pierAngle + 0.34;
      const boatPt = pointInCellAlongAngle(cell, boatA, 0.54);
      boat.position.set(boatPt.x, CAP_TOP_Y + 0.012, boatPt.z);
      boat.rotation.y = pierAngle + 0.7;
      group.add(boat);

      // Shoreline reeds tucked near dry banks
      for (let i = 0; i < 5; i++) {
        const ra = rand() * Math.PI * 2;
        const rpt = pointInCellAlongAngle(cell, ra, 0.68 + rand() * 0.12);
        addReedAt(rpt.x, rpt.z, CAP_TOP_Y + 0.004);
      }
    } else if (variant === 'forest') {
      // --- FOREST TOWN ---
      const trailMat = makeMat(0x9c7b54, 0.92);
      const plazaR = Math.min(0.46, cell.inradius * 0.56);
      const clearing = new THREE.Mesh(
        new THREE.CylinderGeometry(plazaR, plazaR + 0.03, 0.015, 10),
        trailMat
      );
      clearing.position.y = CAP_TOP_Y + 0.007;
      clearing.receiveShadow = true;
      group.add(clearing);

      // Packed-earth timber trails to adjacent urban tiles
      for (const edge of adjUrbanEdges) {
        const mx = (edge.mid.x - cell.center.x) * 1.03;
        const mz = (edge.mid.z - cell.center.z) * 1.03;
        const laneGeo = createBezierRibbonGeometry(
          { x: 0, z: 0 },
          { x: mx * 0.5, z: mz * 0.5 },
          { x: mx, z: mz },
          0.14,
          0.14,
          CAP_TOP_Y + 0.014,
          6
        );
        const lane = new THREE.Mesh(laneGeo, trailMat);
        lane.receiveShadow = true;
        group.add(lane);
      }

      // Rustic timber lantern post in the clearing
      const lantern = createLanternPost(0x543822, windowMat, 0.23);
      lantern.position.set(0.02, CAP_TOP_Y + 0.01, 0.02);
      group.add(lantern);

      // 3 Timber log cabins with steep mossy / dark-wood roofs
      const forestRoofs = [0x445e3c, 0x523f31, 0x3b5239];
      const baseAngle = rand() * Math.PI * 2;
      const cabinScales = [0.98, 0.88, 0.84];
      for (let i = 0; i < 3; i++) {
        const a = baseAngle + (i * Math.PI * 2) / 3 + (rand() - 0.5) * 0.2;
        const pt = pointInCellAlongAngle(cell, a, 0.41);
        const cabin = createLogCabin(cabinScales[i] * townScale, forestRoofs[i], windowMat);
        cabin.position.set(pt.x, CAP_TOP_Y + 0.008, pt.z);
        cabin.rotation.y = a + Math.PI * 0.5;
        group.add(cabin);
      }

      // Smaller pine & leafy oak trees nestled around the cabins
      const treeColors = [0x3d7541, 0x4b8749, 0x2f6338, 0x5d944e];
      for (let i = 0; i < 4; i++) {
        const ta = baseAngle + Math.PI / 3 + (i * Math.PI * 2) / 4 + (rand() - 0.5) * 0.25;
        const tpt = pointInCellAlongAngle(cell, ta, 0.64 + rand() * 0.12);
        const ts = (0.56 + rand() * 0.18) * cellScale;
        const col = treeColors[Math.floor(rand() * treeColors.length)];
        const v = rand();
        const isPine = rand() > 0.4;
        const tree = isPine
          ? createPineTree(ts, col, (m) => registerFoliage(m, 'conifer', v))
          : createOakTree(ts, col, (m) => registerFoliage(m, 'deciduous', v));
        tree.position.set(tpt.x, CAP_TOP_Y - 0.004, tpt.z);
        tree.rotation.y = rand() * Math.PI * 2;
        group.add(tree);
        swayParts.push(tree);
      }

      // Stacked firewood woodpiles beside cabins
      for (let i = 0; i < 2; i++) {
        const wa = baseAngle + 0.65 + i * 2.15;
        const wpt = pointInCellAlongAngle(cell, wa, 0.34);
        const pile = createWoodpile(0.95 * townScale);
        pile.position.set(wpt.x, CAP_TOP_Y + 0.012, wpt.z);
        pile.rotation.y = wa + Math.PI * 0.5;
        group.add(pile);
      }
    } else if (variant === 'mountain') {
      // --- MOUNTAIN / HIGHLAND TOWN ---
      const isAlpine = resolvedOrigin === 'mountain';
      const rockMat = makeMat(isAlpine ? 0x7c7e7a : 0x858b6f, 0.9);
      const rockLightMat = makeMat(isAlpine ? 0x91928e : 0x94997a, 0.88);
      const stepMat = makeMat(0xaba79d, 0.9);

      // Lower rocky outcrop terrace
      const lowerR = Math.min(0.62, cell.inradius * 0.78);
      const lowerTerrace = new THREE.Mesh(
        new THREE.CylinderGeometry(lowerR * 0.94, lowerR * 1.05, 0.09, 7),
        rockMat
      );
      lowerTerrace.position.y = CAP_TOP_Y + 0.045;
      lowerTerrace.castShadow = true;
      lowerTerrace.receiveShadow = true;
      group.add(lowerTerrace);

      // Elevated cliffside upper outcrop terrace (offset to one side for picturesque verticality)
      const upperAngle = rand() * Math.PI * 2;
      const upperPt = pointInCellAlongAngle(cell, upperAngle, 0.24);
      const upperR = Math.min(0.32, cell.inradius * 0.4);
      const upperTerrace = new THREE.Mesh(
        new THREE.CylinderGeometry(upperR * 0.88, upperR * 1.08, 0.13, 6),
        rockLightMat
      );
      upperTerrace.position.set(upperPt.x, CAP_TOP_Y + 0.155, upperPt.z);
      upperTerrace.castShadow = true;
      upperTerrace.receiveShadow = true;
      group.add(upperTerrace);

      // Terraced rocky steps climbing from lower terrace to upper cliffside terrace
      const stepDirX = upperPt.x;
      const stepDirZ = upperPt.z;
      const stepAngle = Math.atan2(stepDirX, stepDirZ);
      for (let s = 0; s < 4; s++) {
        const frac = 0.08 + s * 0.26;
        const step = new THREE.Mesh(
          new THREE.BoxGeometry(0.11 * townScale, 0.032, 0.06 * townScale),
          stepMat
        );
        step.position.set(
          -stepDirX * 0.35 + stepDirX * frac,
          CAP_TOP_Y + 0.095 + s * 0.034,
          -stepDirZ * 0.35 + stepDirZ * frac
        );
        step.rotation.y = stepAngle;
        step.castShadow = true;
        step.receiveShadow = true;
        group.add(step);
      }

      // Stone flagstone paths connecting to adjacent urban tiles
      for (const edge of adjUrbanEdges) {
        const mx = (edge.mid.x - cell.center.x) * 1.03;
        const mz = (edge.mid.z - cell.center.z) * 1.03;
        const laneGeo = createBezierRibbonGeometry(
          { x: 0, z: 0 },
          { x: mx * 0.5, z: mz * 0.5 },
          { x: mx, z: mz },
          0.14,
          0.14,
          CAP_TOP_Y + 0.016,
          6
        );
        const lane = new THREE.Mesh(laneGeo, stepMat);
        lane.receiveShadow = true;
        group.add(lane);
      }

      // 3 Stone-walled alpine chalets (1 perched on the upper rocky outcrop, 2 on the lower terrace)
      const slateRoofs = [0x4d5561, 0x5b616b, 0x635c56];
      const topChalet = createAlpineChalet(0.95 * townScale, slateRoofs[0], windowMat, isAlpine);
      topChalet.position.set(upperPt.x, CAP_TOP_Y + 0.218, upperPt.z);
      topChalet.rotation.y = upperAngle + Math.PI;
      group.add(topChalet);

      for (let i = 0; i < 2; i++) {
        const a = upperAngle + Math.PI * (0.68 + i * 0.64) + (rand() - 0.5) * 0.16;
        const pt = pointInCellAlongAngle(cell, a, 0.42);
        const chalet = createAlpineChalet(
          (i === 0 ? 0.9 : 0.84) * townScale,
          slateRoofs[i + 1],
          windowMat,
          isAlpine
        );
        chalet.position.set(pt.x, CAP_TOP_Y + 0.088, pt.z);
        chalet.rotation.y = a + Math.PI * 0.5;
        group.add(chalet);
      }

      // Stone-base alpine lantern post
      const lantern = createLanternPost(0x3a3735, windowMat, 0.23, true);
      lantern.position.set(-upperPt.x * 0.35, CAP_TOP_Y + 0.09, -upperPt.z * 0.35);
      group.add(lantern);

      // Perimeter rocky outcrops & alpine pine / highland heather accents
      const heatherMat = makeMat(0xa674a1, 0.82);
      registerFoliage(heatherMat, 'heather', rand());
      for (let i = 0; i < 5; i++) {
        const ba = rand() * Math.PI * 2;
        const bpt = pointInCellAlongAngle(cell, ba, 0.66 + rand() * 0.12);
        const boulder = new THREE.Mesh(new THREE.DodecahedronGeometry(0.065 + rand() * 0.04, 0), rockMat);
        boulder.position.set(bpt.x, CAP_TOP_Y + 0.04, bpt.z);
        boulder.scale.y = 0.72;
        boulder.castShadow = true;
        group.add(boulder);
      }
      if (isAlpine) {
        const pa = upperAngle + Math.PI * 0.35;
        const ppt = pointInCellAlongAngle(cell, pa, 0.65);
        const pine = createPineTree(0.62 * cellScale, 0x356145, (m) =>
          registerFoliage(m, 'conifer', rand(), 0.95)
        );
        pine.position.set(ppt.x, CAP_TOP_Y + 0.02, ppt.z);
        group.add(pine);
        swayParts.push(pine);
      } else {
        for (let i = 0; i < 3; i++) {
          const ha = rand() * Math.PI * 2;
          const hpt = pointInCellAlongAngle(cell, ha, 0.62 + rand() * 0.12);
          const bush = new THREE.Mesh(new THREE.SphereGeometry(0.048, 6, 5), heatherMat);
          bush.position.set(hpt.x, CAP_TOP_Y + 0.045, hpt.z);
          group.add(bush);
        }
      }
    } else if (variant === 'marsh') {
      // --- MARSH TOWN ---
      // Shallow marsh pools & lily pads underneath the boardwalks
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + 0.4;
        const pt = pointInCellAlongAngle(cell, a, 0.35);
        const pool = new THREE.Mesh(
          new THREE.CylinderGeometry(0.24 * cellScale, 0.24 * cellScale, 0.014, 10),
          marshPoolMat
        );
        pool.position.set(pt.x, CAP_TOP_Y + 0.007, pt.z);
        group.add(pool);
        waterMeshes.push(pool);
      }

      const padMat = makeMat(0x5da152, 0.75);
      registerFoliage(padMat, 'reed', rand());
      for (let i = 0; i < 3; i++) {
        const a = rand() * Math.PI * 2;
        const pt = pointInCellAlongAngle(cell, a, 0.25 + rand() * 0.34);
        const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.01, 8), padMat);
        pad.position.set(pt.x, CAP_TOP_Y + 0.017, pt.z);
        group.add(pad);
      }

      // Raised wooden boardwalk hub & walkways on stilts
      const boardMat = makeMat(0x8a6948, 0.88);
      const stiltMat = makeMat(0x573e28, 0.9);
      const boardY = CAP_TOP_Y + 0.068;

      const hubR = Math.min(0.28, cell.inradius * 0.36);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(hubR, hubR + 0.01, 0.024, 8), boardMat);
      hub.position.y = boardY;
      hub.castShadow = true;
      hub.receiveShadow = true;
      group.add(hub);

      const addBoardwalk = (x0: number, z0: number, x1: number, z1: number, width: number) => {
        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) return;
        const angle = Math.atan2(dx, dz);
        const plank = new THREE.Mesh(new THREE.BoxGeometry(width, 0.022, len), boardMat);
        plank.position.set((x0 + x1) * 0.5, boardY, (z0 + z1) * 0.5);
        plank.rotation.y = angle;
        plank.castShadow = true;
        plank.receiveShadow = true;
        group.add(plank);

        const pil = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.017, 0.072, 5), stiltMat);
        pil.position.set((x0 + x1) * 0.5, CAP_TOP_Y + 0.036, (z0 + z1) * 0.5);
        group.add(pil);
      };

      for (const edge of adjUrbanEdges) {
        const mx = (edge.mid.x - cell.center.x) * 1.02;
        const mz = (edge.mid.z - cell.center.z) * 1.02;
        addBoardwalk(0, 0, mx, mz, 0.14);
      }

      const lantern = createLanternPost(0x4a3827, windowMat, 0.23);
      lantern.position.set(0.02, boardY + 0.01, 0.02);
      group.add(lantern);

      // 3 Marsh stilt cottages with mossy thatch roofs
      const thatchRoofs = [0x767346, 0x627349, 0x877b52];
      const marshWalls = [0xdacdb4, 0xcfbc9d, 0xd4c7ab];
      const baseAngle = rand() * Math.PI * 2;
      const cottageScales = [0.96, 0.88, 0.84];
      for (let i = 0; i < 3; i++) {
        const a = baseAngle + (i * Math.PI * 2) / 3 + (rand() - 0.5) * 0.22;
        const pt = pointInCellAlongAngle(cell, a, 0.43);
        addBoardwalk(0, 0, pt.x * 0.8, pt.z * 0.8, 0.1);
        const c = createStiltCottage(
          cottageScales[i] * townScale,
          marshWalls[i % marshWalls.length],
          thatchRoofs[i % thatchRoofs.length],
          windowMat,
          0.08
        );
        c.position.set(pt.x, CAP_TOP_Y + 0.004, pt.z);
        c.rotation.y = a + Math.PI * 0.5;
        group.add(c);
      }

      // Cattail reeds growing around the stilts and pools
      for (let i = 0; i < 7; i++) {
        const ra = rand() * Math.PI * 2;
        const rpt = pointInCellAlongAngle(cell, ra, 0.42 + rand() * 0.34);
        addReedAt(rpt.x, rpt.z, CAP_TOP_Y + 0.002);
      }
    } else {
      // --- GRASSLAND TOWN (default) ---
      const roofColors = [0xc96444, 0xb85942, 0xd48348];

      // Cozy cobblestone plaza scaled to cell inradius
      const plazaR = Math.min(0.48, cell.inradius * 0.6);
      const plaza = new THREE.Mesh(
        new THREE.CylinderGeometry(plazaR, plazaR + 0.02, 0.016, 10),
        cobbleRoadMat
      );
      plaza.position.y = CAP_TOP_Y + 0.008;
      plaza.receiveShadow = true;
      group.add(plaza);

      // Connect adjacent Urban tiles with seamless cobblestone lanes & shared-street cottages
      for (const edge of adjUrbanEdges) {
        const mx = (edge.mid.x - cell.center.x) * 1.03;
        const mz = (edge.mid.z - cell.center.z) * 1.03;
        const laneGeo = createBezierRibbonGeometry(
          { x: 0, z: 0 },
          { x: mx * 0.5, z: mz * 0.5 },
          { x: mx, z: mz },
          0.16,
          0.16,
          CAP_TOP_Y + 0.015,
          6
        );
        const lane = new THREE.Mesh(laneGeo, cobbleRoadMat);
        lane.receiveShadow = true;
        group.add(lane);

        // Place a connecting cottage beside the shared village lane (once per shared edge)
        if (cell.id < edge.neighborId && getTownVariant(tileMap.get(edge.neighborId)?.originBiome) === 'grassland') {
          const eRand = seededRandom(hashCellId(`${cell.id}:${edge.neighborId}`, 73));
          const tx = edge.v1.x - edge.v0.x;
          const tz = edge.v1.z - edge.v0.z;
          const tLen = Math.max(0.01, Math.hypot(tx, tz));
          const sideSign = eRand() > 0.5 ? 1 : -1;
          const off = 0.24 * sideSign;
          const c = createCottage(
            (0.84 + eRand() * 0.14) * townScale,
            roofColors[Math.floor(eRand() * roofColors.length)],
            windowMat
          );
          c.position.set(
            (edge.mid.x - cell.center.x) + (tx / tLen) * off,
            CAP_TOP_Y + 0.006,
            (edge.mid.z - cell.center.z) + (tz / tLen) * off
          );
          c.rotation.y = edge.angle + Math.PI * 0.5;
          group.add(c);
        }
      }

      // Central village lantern post
      const lantern = createLanternPost(0x3a322c, windowMat, 0.24);
      lantern.position.set(0.02, CAP_TOP_Y + 0.008, 0.02);
      group.add(lantern);

      const baseAngle = rand() * Math.PI * 2;
      const cottageScales = [1.0, 0.9, 0.86];
      for (let i = 0; i < 3; i++) {
        const a = baseAngle + (i * Math.PI * 2) / 3 + (rand() - 0.5) * 0.22;
        const pt = pointInCellAlongAngle(cell, a, 0.44);
        const c = createCottage(cottageScales[i] * townScale, roofColors[i], windowMat);
        c.position.set(pt.x, CAP_TOP_Y + 0.008, pt.z);
        c.rotation.y = a + Math.PI * 0.5;
        group.add(c);
      }

      // Cozy miniature garden bed with picket fence & flowers on the meadow edge
      const gardenA = baseAngle + Math.PI / 3;
      const gardenPt = pointInCellAlongAngle(cell, gardenA, 0.56);
      const garden = new THREE.Group();
      const soil = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.018, 0.14), makeMat(0x7a593c, 0.92));
      soil.position.y = 0.009;
      garden.add(soil);

      const vegMat = makeMat(0x5b9944, 0.8);
      registerFoliage(vegMat, 'grass', rand());
      const bloomCols = [0xf7b2ad, 0xffe07d, 0xfff6d6];
      for (let gx = -1; gx <= 1; gx++) {
        const bush = new THREE.Mesh(new THREE.SphereGeometry(0.026, 6, 5), vegMat);
        bush.position.set(gx * 0.06, 0.028, -0.025);
        garden.add(bush);
        const bloom = new THREE.Mesh(
          new THREE.SphereGeometry(0.02, 6, 5),
          makeMat(bloomCols[(gx + 1) % bloomCols.length], 0.6)
        );
        bloom.position.set(gx * 0.06, 0.026, 0.03);
        garden.add(bloom);
      }

      const fenceMat = makeMat(0xebe0cc, 0.84);
      const railBack = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.012, 0.01), fenceMat);
      railBack.position.set(0, 0.044, -0.075);
      garden.add(railBack);
      for (let px = -2; px <= 2; px++) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.06, 0.014), fenceMat);
        post.position.set(px * 0.056, 0.03, -0.075);
        garden.add(post);
      }
      garden.position.set(gardenPt.x, CAP_TOP_Y + 0.004, gardenPt.z);
      garden.rotation.y = gardenA + Math.PI * 0.5;
      group.add(garden);

      // Soft meadow grass tufts
      const tuftMat = makeMat(0x6fa84d, 0.85);
      registerFoliage(tuftMat, 'grass', rand());
      for (let i = 0; i < 3; i++) {
        const ta = baseAngle + Math.PI + i * 1.1;
        const tpt = pointInCellAlongAngle(cell, ta, 0.66);
        const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.048, 0.095, 5), tuftMat);
        tuft.position.set(tpt.x, CAP_TOP_Y + 0.035, tpt.z);
        group.add(tuft);
        swayParts.push(tuft);
      }
    }
  } else if (biome === 'marsh') {
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.3;
      const pt = pointInCellAlongAngle(cell, a, 0.34);
      const pool = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22 * cellScale, 0.22 * cellScale, 0.014, 10),
        marshPoolMat
      );
      pool.position.set(pt.x, CAP_TOP_Y + 0.007, pt.z);
      group.add(pool);
      waterMeshes.push(pool);
    }

    const stalkMat = makeMat(0x527545, 0.85);
    const tipMat = makeMat(0x6b442b, 0.9);
    const padMat = makeMat(0x5da152, 0.75);
    registerFoliage(stalkMat, 'reed', rand());
    registerFoliage(padMat, 'reed', rand());

    const spawnReed = (rx: number, rz: number) => {
      const reed = new THREE.Group();
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.015, 0.26, 5), stalkMat);
      stalk.position.y = 0.13;
      reed.add(stalk);
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.07, 6), tipMat);
      tip.position.y = 0.23;
      reed.add(tip);
      reed.position.set(rx, CAP_TOP_Y + 0.002, rz);
      group.add(reed);
      swayParts.push(reed);
    };

    for (let i = 0; i < 8; i++) {
      const a = rand() * Math.PI * 2;
      const pt = pointInCellAlongAngle(cell, a, 0.16 + rand() * 0.62);
      spawnReed(pt.x, pt.z);
    }

    for (let i = 0; i < 4; i++) {
      const a = rand() * Math.PI * 2;
      const pt = pointInCellAlongAngle(cell, a, 0.2 + rand() * 0.32);
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.012, 8), padMat);
      pad.position.set(pt.x, CAP_TOP_Y + 0.018, pt.z);
      group.add(pad);
    }

    // Seamless cross-boundary marsh pools & reed beds across shared Marsh/Lake edges
    for (const edge of cell.edges) {
      const nb = tileMap.get(edge.neighborId)?.biome;
      if (nb !== 'marsh' && nb !== 'water') continue;
      if (nb === 'marsh' && cell.id >= edge.neighborId) continue;
      const eRand = seededRandom(hashCellId(`${cell.id}:${edge.neighborId}`, 89));
      const mx = edge.mid.x - cell.center.x;
      const mz = edge.mid.z - cell.center.z;
      const tx = edge.v1.x - edge.v0.x;
      const tz = edge.v1.z - edge.v0.z;

      const bridgePool = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24 * cellScale, 0.24 * cellScale, 0.014, 10),
        marshPoolMat
      );
      bridgePool.position.set(mx, CAP_TOP_Y + 0.007, mz);
      group.add(bridgePool);
      waterMeshes.push(bridgePool);

      for (let k = 0; k < 2; k++) {
        const u = (eRand() - 0.5) * 0.45;
        spawnReed(mx + tx * u, mz + tz * u);
      }
    }
  } else if (biome === 'river') {
    // Continuous flowing Bezier river ribbons — NO center dot/cylinder!
    const ports: Array<{ pt: Vec2; biome: Biome | undefined; angle: number }> = [];
    for (const edge of cell.edges) {
      const nt = tileMap.get(edge.neighborId);
      const nb = nt?.biome;
      const waterTown = isWaterfrontTown(nb, nt?.originBiome);
      if (isWaterLike(nb) || nb === 'mountain' || waterTown) {
        const dx = edge.mid.x - cell.center.x;
        const dz = edge.mid.z - cell.center.z;
        const len = Math.max(0.01, Math.hypot(dx, dz));
        // Extend slightly past edge midpoint so adjacent river tiles overlap cleanly
        const ext = (len + 0.035) / len;
        ports.push({
          pt: { x: dx * ext, z: dz * ext },
          biome: waterTown ? 'water' : nb,
          angle: edge.angle,
        });
      }
    }

    // Gentle organic meander offset near cell center (tighter at 3+ way confluences so forks merge cleanly)
    const meanderA = rand() * Math.PI * 2;
    const meanderR = ports.length >= 3 ? cell.inradius * 0.04 : cell.inradius * 0.14;
    const ctrl: Vec2 = { x: Math.cos(meanderA) * meanderR, z: Math.sin(meanderA) * meanderR };

    const addRiverRibbon = (p0: Vec2, c: Vec2, p2: Vec2, w0: number, w1: number) => {
      const bankGeo = createBezierRibbonGeometry(p0, c, p2, w0 + 0.055, w1 + 0.055, CAP_TOP_Y + 0.006, 12);
      const bank = new THREE.Mesh(bankGeo, riverBankMat);
      bank.receiveShadow = true;
      group.add(bank);

      const waterGeo = createBezierRibbonGeometry(p0, c, p2, w0, w1, CAP_TOP_Y + 0.016, 12);
      const water = new THREE.Mesh(waterGeo, riverSurfaceMat);
      water.receiveShadow = true;
      group.add(water);
      waterMeshes.push(water);
    };

    const riverHalfW = 0.175;
    if (ports.length === 2) {
      // Single continuous meandering curve from port 0 to port 1
      const w0 = ports[0].biome === 'mountain' ? 0.13 : ports[0].biome === 'water' ? 0.21 : riverHalfW;
      const w1 = ports[1].biome === 'mountain' ? 0.13 : ports[1].biome === 'water' ? 0.21 : riverHalfW;
      addRiverRibbon(ports[0].pt, ctrl, ports[1].pt, w0, w1);
    } else if (ports.length >= 3) {
      // Smooth river confluence: curve each adjacent pair of ports through the shared confluence control point
      ports.sort((a, b) => a.angle - b.angle);
      for (let i = 0; i < ports.length; i++) {
        const pA = ports[i];
        const pB = ports[(i + 1) % ports.length];
        const wA = pA.biome === 'mountain' ? 0.13 : pA.biome === 'water' ? 0.2 : riverHalfW;
        const wB = pB.biome === 'mountain' ? 0.13 : pB.biome === 'water' ? 0.2 : riverHalfW;
        addRiverRibbon(pA.pt, ctrl, pB.pt, wA, wB);
      }
    } else if (ports.length === 1) {
      // Headwater spring or gentle stream curving inward from the single connected edge
      const p0 = ports[0].pt;
      const w0 = ports[0].biome === 'water' ? 0.21 : riverHalfW;
      const pEnd: Vec2 = { x: -p0.x * 0.45 + ctrl.x, z: -p0.z * 0.45 + ctrl.z };
      addRiverRibbon(p0, ctrl, pEnd, w0, 0.075);
    } else {
      // Standalone brook curving smoothly across the cell
      const a = rand() * Math.PI;
      const r = cell.inradius * 0.72;
      const p0 = { x: Math.cos(a) * r, z: Math.sin(a) * r };
      const p2 = { x: -p0.x, z: -p0.z };
      addRiverRibbon(p0, ctrl, p2, 0.13, 0.13);
    }

    // Pebbles along riverbanks
    const pebbleMat = makeMat(0x9a958b, 0.88);
    for (let i = 0; i < 4; i++) {
      const a = rand() * Math.PI * 2;
      const pt = pointInCellAlongAngle(cell, a, 0.56 + rand() * 0.18);
      const peb = new THREE.Mesh(new THREE.DodecahedronGeometry(0.052, 0), pebbleMat);
      peb.position.set(pt.x, CAP_TOP_Y + 0.018, pt.z);
      peb.scale.y = 0.55;
      group.add(peb);
    }
  } else if (biome === 'ancient_forest') {
    const glowMat = makeMat(0xffe48c, 0.25, 0xffca42, 0.72);
    const ancientColors = [0x1f5c52, 0x2a7060, 0x1a4d46];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.35;
      const pt = pointInCellAlongAngle(cell, a, i === 0 ? 0.1 : 0.5);
      const scale = (i === 0 ? 1.38 : 1.08) * cellScale;
      const v = rand();
      const tree = createPineTree(scale, ancientColors[i % ancientColors.length], (m) =>
        registerFoliage(m, 'ancient', v)
      );
      tree.position.set(pt.x, CAP_TOP_Y - 0.005, pt.z);
      group.add(tree);
      swayParts.push(tree);

      // Glowing golden canopy orb
      const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.072 * scale, 0), glowMat);
      orb.position.set(pt.x, CAP_TOP_Y + 0.61 * scale, pt.z);
      group.add(orb);
    }

    // Bridging ancient canopy across shared Forest/Ancient Forest edges
    for (const edge of cell.edges) {
      const nb = tileMap.get(edge.neighborId)?.biome;
      if (!isForestLike(nb)) continue;
      if (cell.id >= edge.neighborId) continue;
      const eRand = seededRandom(hashCellId(`${cell.id}:${edge.neighborId}`, 101));
      const mx = edge.mid.x - cell.center.x;
      const mz = edge.mid.z - cell.center.z;
      const s = (1.02 + eRand() * 0.28) * cellScale;
      const v = eRand();
      const tree = createPineTree(s, ancientColors[Math.floor(eRand() * ancientColors.length)], (m) =>
        registerFoliage(m, 'ancient', v)
      );
      tree.position.set(mx, CAP_TOP_Y - 0.005, mz);
      group.add(tree);
      swayParts.push(tree);
    }

    // Drifting golden grove motes
    for (let i = 0; i < 4; i++) {
      const ff = new THREE.Mesh(new THREE.SphereGeometry(0.032, 6, 5), glowMat);
      const pt = pointInCellAlongAngle(cell, rand() * Math.PI * 2, rand() * 0.62);
      ff.position.set(pt.x, CAP_TOP_Y + 0.46 + rand() * 0.45, pt.z);
      ff.userData = { baseY: ff.position.y, phase: rand() * Math.PI * 2, radius: 0.12 + rand() * 0.15 };
      group.add(ff);
      fireflies.push(ff);
    }
  }

  const built: BuiltTileVisual = {
    group,
    swayParts,
    waterMeshes,
    fireflies,
    seasonalMaterials,
    seasonalCap,
    seasonalTerrain,
  };
  applySeasonToBuiltTile(built, seasonPhase);
  return built;
}

export type AnimalMotion = 'hop' | 'stroll' | 'swim' | 'soar' | 'flutter';

export interface AnimalVisual {
  group: THREE.Group;
  species: SpeciesId;
  motion: AnimalMotion;
  baseY: number;
  homeX: number;
  homeZ: number;
  wanderRadius: number;
  phase: number;
  speed: number;
}

export function buildAnimalVisual(species: SpeciesId, seed: number): {
  group: THREE.Group;
  motion: AnimalMotion;
  baseY: number;
} {
  const g = new THREE.Group();
  let motion: AnimalMotion = 'stroll';
  let baseY = TOP_Y + 0.06;

  if (species === 'rabbits') {
    motion = 'hop';
    const white = makeMat(0xfaf6ee, 0.75);
    const pink = makeMat(0xf0b8b8, 0.7);
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), white);
    body.scale.set(0.9, 0.85, 1.15);
    body.position.y = 0.06;
    body.castShadow = true;
    g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), white);
    head.position.set(0, 0.11, 0.06);
    g.add(head);
    for (const sx of [-0.022, 0.022]) {
      const ear = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.014, 0.075, 5), white);
      ear.position.set(sx, 0.17, 0.055);
      g.add(ear);
    }
    const tail = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 5), pink);
    tail.position.set(0, 0.06, -0.08);
    g.add(tail);
  } else if (species === 'frogs') {
    motion = 'hop';
    const green = makeMat(0x52b848, 0.55);
    const eyeMat = makeMat(0x222222, 0.3);
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.062, 8, 6), green);
    body.scale.set(1.15, 0.72, 1.1);
    body.position.y = 0.045;
    body.castShadow = true;
    g.add(body);
    for (const sx of [-0.032, 0.032]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.018, 6, 5), eyeMat);
      eye.position.set(sx, 0.085, 0.042);
      g.add(eye);
    }
  } else if (species === 'deer') {
    motion = 'stroll';
    const coat = makeMat(0xb57947, 0.8);
    const antlerMat = makeMat(0x5e422c, 0.85);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.18), coat);
    body.position.y = 0.14;
    body.castShadow = true;
    g.add(body);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.035, 0.1, 6), coat);
    neck.position.set(0, 0.21, 0.08);
    neck.rotation.x = 0.35;
    g.add(neck);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.05, 0.08), coat);
    head.position.set(0, 0.26, 0.11);
    g.add(head);
    for (const sx of [-0.03, 0.03]) {
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.009, 0.08, 4), antlerMat);
      ant.position.set(sx, 0.31, 0.1);
      ant.rotation.z = sx > 0 ? -0.35 : 0.35;
      g.add(ant);
    }
    for (const [lx, lz] of [[-0.03, -0.06], [0.03, -0.06], [-0.03, 0.06], [0.03, 0.06]]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.01, 0.11, 5), coat);
      leg.position.set(lx, 0.055, lz);
      g.add(leg);
    }
  } else if (species === 'ducks') {
    motion = 'swim';
    baseY = TOP_Y + 0.05;
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 6), makeMat(0xc4a47c, 0.7));
    body.scale.set(0.95, 0.72, 1.35);
    body.position.y = 0.035;
    g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 6), makeMat(0x2a6b48, 0.6));
    head.position.set(0, 0.095, 0.065);
    g.add(head);
    const beak = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.016, 0.045), makeMat(0xf0b23a, 0.5));
    beak.position.set(0, 0.088, 0.11);
    g.add(beak);
  } else if (species === 'beavers') {
    motion = 'swim';
    baseY = TOP_Y + 0.055;
    const brown = makeMat(0x784d2f, 0.82);
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), brown);
    body.scale.set(1.0, 0.8, 1.3);
    body.position.y = 0.05;
    g.add(body);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.016, 0.1), makeMat(0x4a3425, 0.85));
    tail.position.set(0, 0.025, -0.11);
    g.add(tail);
  } else if (species === 'badgers') {
    motion = 'stroll';
    baseY = TOP_Y + 0.18;
    const grey = makeMat(0x6c6d70, 0.82);
    const dark = makeMat(0x242426, 0.85);
    const white = makeMat(0xf5f5f5, 0.8);
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), grey);
    body.scale.set(1.05, 0.75, 1.35);
    body.position.y = 0.06;
    body.castShadow = true;
    g.add(body);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.06, 0.08), dark);
    head.position.set(0, 0.075, 0.1);
    g.add(head);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.062, 0.084), white);
    stripe.position.set(0, 0.077, 0.1);
    g.add(stripe);
  } else if (species === 'herons') {
    motion = 'stroll';
    baseY = TOP_Y + 0.045;
    const pale = makeMat(0xdce6ed, 0.72);
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), pale);
    body.scale.set(0.85, 0.9, 1.3);
    body.position.y = 0.18;
    g.add(body);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, 0.14, 6), pale);
    neck.position.set(0, 0.27, 0.05);
    g.add(neck);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.085, 5), makeMat(0xe8a735, 0.5));
    beak.rotation.x = Math.PI * 0.5;
    beak.position.set(0, 0.32, 0.1);
    g.add(beak);
    for (const sx of [-0.02, 0.02]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.16, 5), makeMat(0x52575c, 0.8));
      leg.position.set(sx, 0.08, 0);
      g.add(leg);
    }
  } else if (species === 'foxes') {
    motion = 'stroll';
    const orange = makeMat(0xd96b2b, 0.78);
    const white = makeMat(0xfcf9f2, 0.78);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.075, 0.16), orange);
    body.position.y = 0.095;
    body.castShadow = true;
    g.add(body);
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.052, 0.09, 5), orange);
    head.rotation.x = Math.PI * 0.5;
    head.position.set(0, 0.125, 0.11);
    g.add(head);
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.13, 6), orange);
    tail.rotation.x = -Math.PI * 0.38;
    tail.position.set(0, 0.11, -0.11);
    g.add(tail);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.026, 6, 5), white);
    tip.position.set(0, 0.13, -0.16);
    g.add(tip);
  } else if (species === 'wolves') {
    motion = 'stroll';
    const coat = makeMat(0x7d858c, 0.8);
    const dark = makeMat(0x4b5257, 0.85);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.095, 0.19), coat);
    body.position.y = 0.12;
    body.castShadow = true;
    g.add(body);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.068, 0.1), dark);
    head.position.set(0, 0.16, 0.12);
    g.add(head);
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.028, 0.12, 5), dark);
    tail.rotation.x = -0.6;
    tail.position.set(0, 0.13, -0.12);
    g.add(tail);
    for (const [lx, lz] of [[-0.032, -0.065], [0.032, -0.065], [-0.032, 0.065], [0.032, 0.065]]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.012, 0.09, 5), dark);
      leg.position.set(lx, 0.045, lz);
      g.add(leg);
    }
  } else if (species === 'bears') {
    motion = 'stroll';
    baseY = TOP_Y + 0.12;
    const umber = makeMat(0x5e3e28, 0.86);
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.105, 8, 7), umber);
    body.scale.set(1.05, 0.92, 1.35);
    body.position.y = 0.12;
    body.castShadow = true;
    g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.068, 8, 6), umber);
    head.position.set(0, 0.165, 0.125);
    g.add(head);
    for (const sx of [-0.045, 0.045]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 5), umber);
      ear.position.set(sx, 0.22, 0.115);
      g.add(ear);
    }
  } else if (species === 'eagles') {
    motion = 'soar';
    baseY = TOP_Y + 1.05;
    const wingMat = makeMat(0x5c4028, 0.78);
    const white = makeMat(0xf8f6f0, 0.72);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.036, 0.16, 6), wingMat);
    body.rotation.x = Math.PI * 0.5;
    g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.036, 7, 6), white);
    head.position.set(0, 0.01, 0.095);
    g.add(head);
    const wingL = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.014, 0.085), wingMat);
    wingL.position.set(-0.14, 0.01, 0.01);
    wingL.rotation.z = 0.14;
    g.add(wingL);
    const wingR = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.014, 0.085), wingMat);
    wingR.position.set(0.14, 0.01, 0.01);
    wingR.rotation.z = -0.14;
    g.add(wingR);
  } else if (species === 'lynx') {
    motion = 'stroll';
    const tawny = makeMat(0xd4a46a, 0.8);
    const tuft = makeMat(0x3a2e25, 0.85);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.085, 0.18), tawny);
    body.position.y = 0.115;
    body.castShadow = true;
    g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.055, 7, 6), tawny);
    head.position.set(0, 0.155, 0.11);
    g.add(head);
    for (const sx of [-0.032, 0.032]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.048, 4), tuft);
      ear.position.set(sx, 0.21, 0.1);
      g.add(ear);
    }
  } else if (species === 'songbirds') {
    motion = 'flutter';
    baseY = TOP_Y + 0.55;
    const blue = makeMat(seed % 2 === 0 ? 0x5ca4d6 : 0xf2c14e, 0.6);
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.038, 7, 6), blue);
    body.scale.set(0.9, 0.85, 1.3);
    g.add(body);
    const wingL = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.01, 0.04), blue);
    wingL.position.set(-0.045, 0.01, 0);
    g.add(wingL);
    const wingR = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.01, 0.04), blue);
    wingR.position.set(0.045, 0.01, 0);
    g.add(wingR);
  }

  return { group: g, motion, baseY };
}
