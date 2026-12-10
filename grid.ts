export interface Vec2 {
  x: number;
  z: number;
}

export interface GridEdge {
  neighborId: string;
  v0: Vec2;
  v1: Vec2;
  mid: Vec2;
  length: number;
  /** Direction from cell center to edge midpoint: Math.atan2(dx, dz) */
  angle: number;
  /** Distance from cell center to edge midpoint */
  distToMid: number;
}

export interface GridCell {
  id: string;
  center: Vec2;
  /** Local polygon vertices relative to center (CCW in XZ plane) */
  vertices: Vec2[];
  /** World-space polygon vertices */
  worldVertices: Vec2[];
  /** Explicit adjacency list of edge-sharing cell IDs */
  neighbors: string[];
  /** Shared edges matching playable neighbors */
  edges: GridEdge[];
  area: number;
  inradius: number;
  circumradius: number;
}

interface ClipVertex {
  x: number;
  z: number;
  edgeNeighbor: number;
}

export const DEFAULT_GRID_SEED = 1337;
const CELL_SPACING = 1.64;
const GUARD_RING_RADIUS = 10.5;
const PLAYABLE_RADIUS = 8.4;
const LLOYD_ITERATIONS = 3;
const MIN_EDGE_LENGTH = 0.08;

/** Deterministic PRNG (Mulberry32) */
export function seededRandom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic integer hash for string cell IDs */
export function hashCellId(id: string, salt = 0): number {
  let h = (2166136261 ^ salt) | 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h = (h ^ (h >>> 13)) * 1274126177;
  return h ^ (h >>> 16);
}

/**
 * Ray distance from local origin (0, 0) to the boundary of a convex polygon
 * along unit direction (dirX, dirZ).
 */
export function polygonRayDistance(vertices: ReadonlyArray<Vec2>, dirX: number, dirZ: number): number {
  let minT = Infinity;
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    // Solve t * (dirX, dirZ) = a + u * (ex, ez)
    const denom = dirX * ez - dirZ * ex;
    if (Math.abs(denom) < 1e-8) continue;
    const t = (a.x * ez - a.z * ex) / denom;
    const u = (a.x * dirZ - a.z * dirX) / denom;
    if (t > 0 && u >= -1e-4 && u <= 1 + 1e-4 && t < minT) {
      minT = t;
    }
  }
  return isFinite(minT) ? minT : 0.7;
}

/**
 * Sample a local (x, z) point strictly inside a convex cell polygon at angle `angle`
 * and normalized radial fraction `radialFrac` in [0, 1].
 */
export function pointInCellAlongAngle(
  cell: GridCell,
  angle: number,
  radialFrac: number
): Vec2 {
  const dx = Math.cos(angle);
  const dz = Math.sin(angle);
  const maxR = polygonRayDistance(cell.vertices, dx, dz);
  const r = maxR * radialFrac;
  return { x: dx * r, z: dz * r };
}

function clipPolygonHalfPlane(
  poly: ClipVertex[],
  mx: number,
  mz: number,
  nx: number,
  nz: number,
  neighborIndex: number
): ClipVertex[] {
  const n = poly.length;
  if (n === 0) return poly;
  const out: ClipVertex[] = [];

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dA = (a.x - mx) * nx + (a.z - mz) * nz;
    const dB = (b.x - mx) * nx + (b.z - mz) * nz;

    if (dA >= 0) {
      out.push(a);
      if (dB < 0) {
        const t = dA / (dA - dB);
        out.push({
          x: a.x + t * (b.x - a.x),
          z: a.z + t * (b.z - a.z),
          edgeNeighbor: neighborIndex,
        });
      }
    } else if (dB >= 0) {
      const t = dA / (dA - dB);
      out.push({
        x: a.x + t * (b.x - a.x),
        z: a.z + t * (b.z - a.z),
        edgeNeighbor: a.edgeNeighbor,
      });
    }
  }

  return out;
}

function computePolygonMetrics(poly: ReadonlyArray<{ x: number; z: number }>): {
  area: number;
  cx: number;
  cz: number;
} {
  let signedArea2 = 0;
  let cx = 0;
  let cz = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const cross = a.x * b.z - b.x * a.z;
    signedArea2 += cross;
    cx += (a.x + b.x) * cross;
    cz += (a.z + b.z) * cross;
  }
  const area = Math.abs(signedArea2) * 0.5;
  if (Math.abs(signedArea2) < 1e-7) {
    let sx = 0;
    let sz = 0;
    for (const p of poly) {
      sx += p.x;
      sz += p.z;
    }
    return { area: 0, cx: sx / Math.max(1, n), cz: sz / Math.max(1, n) };
  }
  return {
    area,
    cx: cx / (3 * signedArea2),
    cz: cz / (3 * signedArea2),
  };
}

function cleanDegenerateEdges(poly: ClipVertex[]): ClipVertex[] {
  if (poly.length <= 3) return poly;
  const cleaned: ClipVertex[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const curr = poly[i];
    const next = poly[(i + 1) % n];
    const len = Math.hypot(next.x - curr.x, next.z - curr.z);
    if (len >= MIN_EDGE_LENGTH * 0.5 || poly.length - cleaned.length <= 3) {
      cleaned.push(curr);
    }
  }
  return cleaned.length >= 3 ? cleaned : poly;
}

export class ProceduralGrid {
  public cells = new Map<string, GridCell>();
  public centerId = 'c_0';
  public seed: number;

  constructor(seed = DEFAULT_GRID_SEED) {
    this.seed = seed;
    this.generate(seed);
  }

  public regenerate(seed?: number): void {
    this.seed = seed ?? ((this.seed * 1664525 + 1013904223) >>> 0);
    this.generate(this.seed);
  }

  public getCell(id: string): GridCell | undefined {
    return this.cells.get(id);
  }

  public getCenterCell(): GridCell {
    return this.cells.get(this.centerId)!;
  }

  public getNeighborIds(id: string): string[] {
    return this.cells.get(id)?.neighbors ?? [];
  }

  private generate(seed: number): void {
    this.cells.clear();
    const rand = seededRandom(seed);

    interface Site {
      x: number;
      z: number;
      isPlayable: boolean;
      pinned: boolean;
    }

    const sites: Site[] = [];
    // Site 0 is always the center starting cell
    sites.push({ x: 0, z: 0, isPlayable: true, pinned: true });

    const maxRing = Math.ceil(GUARD_RING_RADIUS);
    const guardMaxR2 = (GUARD_RING_RADIUS * CELL_SPACING) ** 2;
    const playableMaxR2 = (PLAYABLE_RADIUS * CELL_SPACING) ** 2;

    // Seed an organic jittered lattice (square-base + strong jitter breaks all hex/square regularity
    // and yields natural 4-, 5-, and 6-sided polygons after Lloyd relaxation).
    for (let ix = -maxRing; ix <= maxRing; ix++) {
      for (let iz = -maxRing; iz <= maxRing; iz++) {
        if (ix === 0 && iz === 0) continue;
        const bx = ix * CELL_SPACING;
        const bz = iz * CELL_SPACING;
        if (bx * bx + bz * bz > guardMaxR2) continue;

        const isPlayable = bx * bx + bz * bz <= playableMaxR2;
        const jitterAmp = isPlayable ? 0.86 * CELL_SPACING : 0.45 * CELL_SPACING;
        const jx = (rand() - 0.5) * jitterAmp;
        const jz = (rand() - 0.5) * jitterAmp;

        sites.push({
          x: bx + jx,
          z: bz + jz,
          isPlayable,
          pinned: !isPlayable,
        });
      }
    }

    // Gentle minimum-spacing separation pass before Voronoi clipping
    const minDist = CELL_SPACING * 0.62;
    const minDist2 = minDist * minDist;
    for (let i = 1; i < sites.length; i++) {
      if (sites[i].pinned) continue;
      for (let j = 0; j < sites.length; j++) {
        if (i === j) continue;
        const dx = sites[i].x - sites[j].x;
        const dz = sites[i].z - sites[j].z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 1e-6 && d2 < minDist2) {
          const d = Math.sqrt(d2);
          const push = (minDist - d) * 0.5;
          sites[i].x += (dx / d) * push;
          sites[i].z += (dz / d) * push;
        }
      }
    }

    const searchRadius = CELL_SPACING * 2.85;
    const searchRadius2 = searchRadius * searchRadius;
    const boxHalf = CELL_SPACING * 2.4;

    const computeAllPolygons = (): ClipVertex[][] => {
      const polys: ClipVertex[][] = new Array(sites.length);

      for (let i = 0; i < sites.length; i++) {
        const si = sites[i];
        let poly: ClipVertex[] = [
          { x: si.x - boxHalf, z: si.z - boxHalf, edgeNeighbor: -1 },
          { x: si.x + boxHalf, z: si.z - boxHalf, edgeNeighbor: -1 },
          { x: si.x + boxHalf, z: si.z + boxHalf, edgeNeighbor: -1 },
          { x: si.x - boxHalf, z: si.z + boxHalf, edgeNeighbor: -1 },
        ];

        // Gather nearby sites sorted by distance for fast convergence
        const nearby: Array<{ idx: number; d2: number }> = [];
        for (let j = 0; j < sites.length; j++) {
          if (i === j) continue;
          const dx = sites[j].x - si.x;
          const dz = sites[j].z - si.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < searchRadius2) {
            nearby.push({ idx: j, d2 });
          }
        }
        nearby.sort((a, b) => a.d2 - b.d2);

        for (const nb of nearby) {
          const sj = sites[nb.idx];
          const mx = (si.x + sj.x) * 0.5;
          const mz = (si.z + sj.z) * 0.5;
          const nx = si.x - sj.x;
          const nz = si.z - sj.z;
          poly = clipPolygonHalfPlane(poly, mx, mz, nx, nz, nb.idx);
          if (poly.length < 3) break;
        }

        polys[i] = poly;
      }

      return polys;
    };

    // Lloyd relaxation iterations for cohesive, hand-crafted polygon areas & smooth organic shapes
    for (let iter = 0; iter < LLOYD_ITERATIONS; iter++) {
      const polys = computeAllPolygons();
      for (let i = 1; i < sites.length; i++) {
        if (sites[i].pinned) continue;
        const poly = polys[i];
        if (poly.length < 3) continue;
        const { cx, cz } = computePolygonMetrics(poly);
        // Relax 85% toward centroid so cells remain organic rather than overly crystalline
        sites[i].x += (cx - sites[i].x) * 0.85;
        sites[i].z += (cz - sites[i].z) * 0.85;
      }
    }

    const finalPolys = computeAllPolygons();

    // Assign stable string IDs to playable cells
    const idxToId = new Map<number, string>();
    let nextNum = 0;
    for (let i = 0; i < sites.length; i++) {
      if (!sites[i].isPlayable) continue;
      idxToId.set(i, `c_${nextNum++}`);
    }
    this.centerId = idxToId.get(0)!;

    // Build GridCell entries
    for (const [siteIdx, cellId] of idxToId.entries()) {
      const rawPoly = cleanDegenerateEdges(finalPolys[siteIdx]);
      if (rawPoly.length < 3) continue;

      const { area, cx, cz } = computePolygonMetrics(rawPoly);
      const center: Vec2 = { x: cx, z: cz };
      const worldVertices: Vec2[] = rawPoly.map((v) => ({ x: v.x, z: v.z }));
      const vertices: Vec2[] = rawPoly.map((v) => ({ x: v.x - cx, z: v.z - cz }));

      let circumradius = 0;
      for (const lv of vertices) {
        const d = Math.hypot(lv.x, lv.z);
        if (d > circumradius) circumradius = d;
      }

      let inradius = Infinity;
      const edges: GridEdge[] = [];
      const neighborSet = new Set<string>();

      for (let k = 0; k < rawPoly.length; k++) {
        const a = rawPoly[k];
        const b = rawPoly[(k + 1) % rawPoly.length];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const midX = (a.x + b.x) * 0.5;
        const midZ = (a.z + b.z) * 0.5;
        const dx = midX - cx;
        const dz = midZ - cz;
        const distToMid = Math.hypot(dx, dz);

        // Perpendicular distance from center to edge segment for true inradius
        if (len > 1e-6) {
          const perp = Math.abs((b.x - a.x) * (a.z - cz) - (a.x - cx) * (b.z - a.z)) / len;
          if (perp < inradius) inradius = perp;
        }

        const nbId = idxToId.get(a.edgeNeighbor);
        if (nbId && nbId !== cellId && len >= MIN_EDGE_LENGTH) {
          if (!neighborSet.has(nbId)) {
            neighborSet.add(nbId);
            edges.push({
              neighborId: nbId,
              v0: { x: a.x, z: a.z },
              v1: { x: b.x, z: b.z },
              mid: { x: midX, z: midZ },
              length: len,
              angle: Math.atan2(dx, dz),
              distToMid,
            });
          }
        }
      }

      if (!isFinite(inradius)) inradius = 0.65;

      this.cells.set(cellId, {
        id: cellId,
        center,
        vertices,
        worldVertices,
        neighbors: Array.from(neighborSet),
        edges,
        area,
        inradius,
        circumradius,
      });
    }

    // Guarantee symmetric adjacency (if A lists B, B lists A)
    for (const cell of this.cells.values()) {
      cell.neighbors = cell.neighbors.filter((nid) => {
        const other = this.cells.get(nid);
        return other !== undefined && other.neighbors.includes(cell.id);
      });
      cell.edges = cell.edges.filter((e) => cell.neighbors.includes(e.neighborId));
    }
  }
}
