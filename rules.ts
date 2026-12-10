import {
  ALL_SPECIES,
  ANCIENT_FOREST_TURNS,
  BIOME_META,
  BaseBiome,
  Biome,
  EcosystemSnapshot,
  GameMode,
  MilestoneEvent,
  POPULATION_MILESTONES,
  POPULATION_MILESTONE_REPEAT_BONUS,
  POPULATION_MILESTONE_REPEAT_STEP,
  PlacedTile,
  PlaceableBiome,
  PlacementPreviewData,
  PlacementResult,
  RegionInfo,
  RegionPopulationDelta,
  SPECIES_META,
  SpeciesId,
  TOWN_ADJACENT_BONUS,
  TOWN_MAX_CHANCE,
  TOWN_UNIQUE_NEIGHBOR_BONUS,
  TileTooltipData,
  TurnHistoryPoint,
  getRegionAnimalCapacity,
  getTownLabel,
  resolvePlaceableTile,
} from './types';
import { DEFAULT_GRID_SEED, ProceduralGrid } from './grid';

export const WEIGHTED_BAG_COUNTS: ReadonlyArray<readonly [BaseBiome, number]> = [
  ['grassland', 6], // 30%
  ['forest', 6], // 30%
  ['water', 5], // 25%
  ['mountain', 3], // 15%
];

function isForestLike(biome: Biome): boolean {
  return biome === 'forest' || biome === 'ancient_forest';
}

function isWaterLike(biome: Biome): boolean {
  return biome === 'water' || biome === 'river';
}

/**
 * Checks whether a placed tile counts as `biome` for adjacency rules.
 * Towns (`urban`) also count as their underlying `originBiome`.
 */
function tileHasBiome(tile: PlacedTile | undefined, biome: Biome): boolean {
  if (!tile) return false;
  if (tile.biome === biome) return true;
  if (tile.biome === 'urban' && tile.originBiome !== undefined) {
    return tile.originBiome === biome;
  }
  return false;
}

/**
 * Checks whether a placed tile matches any biome in `biomes` for adjacency rules.
 * Towns (`urban`) also match their underlying `originBiome`.
 */
function tileMatchesAnyBiome(
  tile: PlacedTile | undefined,
  biomes: ReadonlyArray<Biome>
): boolean {
  if (!tile) return false;
  if (biomes.includes(tile.biome)) return true;
  if (tile.biome === 'urban' && tile.originBiome !== undefined) {
    return biomes.includes(tile.originBiome);
  }
  return false;
}

function tileIsForestLike(tile: PlacedTile | undefined): boolean {
  return tileMatchesAnyBiome(tile, ['forest', 'ancient_forest']);
}

function tileIsWaterLike(tile: PlacedTile | undefined): boolean {
  return tileMatchesAnyBiome(tile, ['water', 'river']);
}

function getPrimaryRegions(snapshot: EcosystemSnapshot): RegionInfo[] {
  const seen = new Set<string>();
  const out: RegionInfo[] = [];
  for (const r of snapshot.regions) {
    if (!isForestLike(r.biome) && !isWaterLike(r.biome)) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        out.push(r);
      }
    }
  }
  for (const fr of snapshot.forestRegions) {
    if (!seen.has(fr.id)) {
      seen.add(fr.id);
      out.push(fr);
    }
  }
  for (const wr of snapshot.waterRegions) {
    if (!seen.has(wr.id)) {
      seen.add(wr.id);
      out.push(wr);
    }
  }
  return out;
}

export interface SharedPreySource {
  id: string;
  supply: number;
}

export interface SharedPredatorConsumer {
  id: string;
  canonicalKey: string;
  size: number;
  maxPredators: number;
  preySourceIds: string[];
}

export interface SharedPreyAllocationResult {
  predatorsByConsumer: Map<string, number>;
  allocatedPreyByConsumer: Map<string, number>;
  sourceFlowByConsumer: Map<string, Map<string, number>>;
}

interface ResidualEdge {
  to: number;
  rev: number;
  cap: number;
}

function canonicalRegionKey(tileKeys: string[]): string {
  let best = tileKeys[0] ?? '';
  for (let i = 1; i < tileKeys.length; i++) {
    if (tileKeys[i] < best) best = tileKeys[i];
  }
  return best;
}

/**
 * Deterministically allocates integer prey individuals from prey sources to bordering
 * predator consumers without ever double-counting a prey individual across multiple
 * predator regions.
 *
 * Uses a residual flow network so already-formed predators keep their prey while
 * augmenting paths can reroute shared prey optimally, prioritizing consumers closest
 * to completing their next predator (smallest deficit), then balancing fairly across
 * competing regions (fewest predators so far), then larger regions, then canonical key.
 */
export function allocateSharedPrey(
  sources: SharedPreySource[],
  consumers: SharedPredatorConsumer[],
  preyPerPredator: number
): SharedPreyAllocationResult {
  const predatorsByConsumer = new Map<string, number>();
  const allocatedPreyByConsumer = new Map<string, number>();
  const sourceFlowByConsumer = new Map<string, Map<string, number>>();
  for (const c of consumers) {
    predatorsByConsumer.set(c.id, 0);
    allocatedPreyByConsumer.set(c.id, 0);
    sourceFlowByConsumer.set(c.id, new Map());
  }

  if (preyPerPredator <= 0 || sources.length === 0 || consumers.length === 0) {
    return { predatorsByConsumer, allocatedPreyByConsumer, sourceFlowByConsumer };
  }

  const validSources = sources
    .filter((s) => s.supply > 0)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  if (validSources.length === 0) {
    return { predatorsByConsumer, allocatedPreyByConsumer, sourceFlowByConsumer };
  }

  const sourceIndexById = new Map<string, number>();
  for (let i = 0; i < validSources.length; i++) {
    sourceIndexById.set(validSources[i].id, i);
  }

  const activeConsumers: Array<{
    consumer: SharedPredatorConsumer;
    sourceIndices: number[];
  }> = [];

  for (const c of consumers) {
    if (c.maxPredators <= 0) continue;
    const seen = new Set<number>();
    for (const sid of c.preySourceIds) {
      const idx = sourceIndexById.get(sid);
      if (idx !== undefined) seen.add(idx);
    }
    if (seen.size === 0) continue;
    const sourceIndices = Array.from(seen).sort((a, b) => a - b);
    activeConsumers.push({ consumer: c, sourceIndices });
  }

  if (activeConsumers.length === 0) {
    return { predatorsByConsumer, allocatedPreyByConsumer, sourceFlowByConsumer };
  }

  activeConsumers.sort((a, b) => {
    if (b.consumer.size !== a.consumer.size) return b.consumer.size - a.consumer.size;
    return a.consumer.canonicalKey < b.consumer.canonicalKey
      ? -1
      : a.consumer.canonicalKey > b.consumer.canonicalKey
        ? 1
        : 0;
  });

  const m = validSources.length;
  const n = activeConsumers.length;
  const SRC = 0;
  const nodeCount = 1 + m + n;
  const adj: ResidualEdge[][] = Array.from({ length: nodeCount }, () => []);

  const addEdge = (u: number, v: number, cap: number): void => {
    const fwdIdx = adj[u].length;
    const revIdx = adj[v].length;
    adj[u].push({ to: v, rev: revIdx, cap });
    adj[v].push({ to: u, rev: fwdIdx, cap: 0 });
  };

  for (let i = 0; i < m; i++) {
    addEdge(SRC, 1 + i, validSources[i].supply);
  }

  const sourceDegree = new Array<number>(m).fill(0);
  const soleConsumer = new Array<number>(m).fill(-1);

  for (let j = 0; j < n; j++) {
    const consumerNode = 1 + m + j;
    for (const i of activeConsumers[j].sourceIndices) {
      addEdge(1 + i, consumerNode, validSources[i].supply);
      sourceDegree[i] += 1;
      soleConsumer[i] = j;
    }
  }

  const inflow = new Array<number>(n).fill(0);
  const predators = new Array<number>(n).fill(0);

  // Step 1: Assign dedicated prey sources (bordering only one active predator consumer).
  for (let i = 0; i < m; i++) {
    if (sourceDegree[i] !== 1) continue;
    const j = soleConsumer[i];
    const maxPreds = activeConsumers[j].consumer.maxPredators;
    const maxUnits = Number.isFinite(maxPreds) ? maxPreds * preyPerPredator : Infinity;
    const toPush = Math.min(validSources[i].supply, maxUnits - inflow[j]);
    if (toPush <= 0) continue;

    const srcNode = 1 + i;
    const consumerNode = 1 + m + j;
    const srcEdge = adj[SRC].find((e) => e.to === srcNode);
    const midEdge = adj[srcNode].find((e) => e.to === consumerNode);
    if (srcEdge && midEdge) {
      srcEdge.cap -= toPush;
      adj[srcNode][srcEdge.rev].cap += toPush;
      midEdge.cap -= toPush;
      adj[consumerNode][midEdge.rev].cap += toPush;
      inflow[j] += toPush;
      predators[j] = Math.min(maxPreds, Math.floor(inflow[j] / preyPerPredator));
    }
  }

  const tryPushUnits = (targetNode: number, units: number): boolean => {
    const applied: Array<{ u: number; edgeIdx: number; pushed: number }> = [];
    let remaining = units;

    const parentNode = new Int32Array(nodeCount);
    const parentEdge = new Int32Array(nodeCount);
    const queue = new Int32Array(nodeCount);

    while (remaining > 0) {
      parentNode.fill(-1);
      let head = 0;
      let tail = 0;
      queue[tail++] = SRC;
      parentNode[SRC] = SRC;

      while (head < tail && parentNode[targetNode] === -1) {
        const u = queue[head++];
        const edges = adj[u];
        for (let ei = 0; ei < edges.length; ei++) {
          const e = edges[ei];
          if (e.cap > 0 && parentNode[e.to] === -1) {
            parentNode[e.to] = u;
            parentEdge[e.to] = ei;
            queue[tail++] = e.to;
            if (e.to === targetNode) break;
          }
        }
      }

      if (parentNode[targetNode] === -1) {
        for (let k = applied.length - 1; k >= 0; k--) {
          const op = applied[k];
          const e = adj[op.u][op.edgeIdx];
          e.cap += op.pushed;
          adj[e.to][e.rev].cap -= op.pushed;
        }
        return false;
      }

      let bn = remaining;
      for (let v = targetNode; v !== SRC; v = parentNode[v]) {
        const u = parentNode[v];
        const e = adj[u][parentEdge[v]];
        if (e.cap < bn) bn = e.cap;
      }

      for (let v = targetNode; v !== SRC; v = parentNode[v]) {
        const u = parentNode[v];
        const ei = parentEdge[v];
        const e = adj[u][ei];
        e.cap -= bn;
        adj[e.to][e.rev].cap += bn;
        applied.push({ u, edgeIdx: ei, pushed: bn });
      }
      remaining -= bn;
    }

    return true;
  };

  // Step 2: Iteratively allocate shared prey in exact predator bundles.
  const exhausted = new Array<boolean>(n).fill(false);

  while (true) {
    let bestJ = -1;
    let bestDeficit = Infinity;
    let bestPreds = Infinity;

    for (let j = 0; j < n; j++) {
      if (exhausted[j]) continue;
      if (predators[j] >= activeConsumers[j].consumer.maxPredators) continue;

      const rem = inflow[j] - predators[j] * preyPerPredator;
      const deficit = preyPerPredator - rem;

      if (
        bestJ === -1 ||
        deficit < bestDeficit ||
        (deficit === bestDeficit && predators[j] < bestPreds)
      ) {
        // activeConsumers is already sorted by size desc, then canonicalKey asc
        bestJ = j;
        bestDeficit = deficit;
        bestPreds = predators[j];
      }
    }

    if (bestJ === -1) break;

    if (tryPushUnits(1 + m + bestJ, bestDeficit)) {
      inflow[bestJ] += bestDeficit;
      predators[bestJ] += 1;
    } else {
      exhausted[bestJ] = true;
    }
  }

  for (let j = 0; j < n; j++) {
    const cid = activeConsumers[j].consumer.id;
    predatorsByConsumer.set(cid, predators[j]);
    allocatedPreyByConsumer.set(cid, predators[j] * preyPerPredator);
    const consumerNode = 1 + m + j;
    const flows = sourceFlowByConsumer.get(cid) ?? new Map<string, number>();
    for (const e of adj[consumerNode]) {
      if (e.cap > 0 && e.to >= 1 && e.to <= m) {
        flows.set(validSources[e.to - 1].id, e.cap);
      }
    }
    sourceFlowByConsumer.set(cid, flows);
  }

  return { predatorsByConsumer, allocatedPreyByConsumer, sourceFlowByConsumer };
}

export class WeightedTileBag {
  private bag: BaseBiome[] = [];

  constructor() {
    this.refillAndShuffle();
  }

  public reset(): void {
    this.refillAndShuffle();
  }

  public get remainingCount(): number {
    return this.bag.length;
  }

  private refillAndShuffle(): void {
    const next: BaseBiome[] = [];
    for (const [biome, count] of WEIGHTED_BAG_COUNTS) {
      for (let i = 0; i < count; i++) {
        next.push(biome);
      }
    }
    for (let i = next.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [next[i], next[j]] = [next[j], next[i]];
    }
    this.bag = next;
  }

  public draw(): BaseBiome {
    if (this.bag.length === 0) {
      this.refillAndShuffle();
    }
    const tile = this.bag.pop()!;
    if (this.bag.length === 0) {
      this.refillAndShuffle();
    }
    return tile;
  }

  public drawMany(count: number): BaseBiome[] {
    const out: BaseBiome[] = [];
    for (let i = 0; i < count; i++) {
      out.push(this.draw());
    }
    return out;
  }
}

export class EcosystemSimulation {
  public mode: GameMode = 'standard';
  public grid: ProceduralGrid;
  public tiles = new Map<string, PlacedTile>();
  public deck: BaseBiome[] = [];
  public tileBag = new WeightedTileBag();
  public activeTile: PlaceableBiome | null = null;
  public turn = 0;
  public snapshot: EcosystemSnapshot;
  public unlockedMilestones = new Set<string>();
  public discoveredSpecies = new Set<SpeciesId>();
  public history: TurnHistoryPoint[] = [];

  constructor(mode: GameMode = 'standard', gridSeed = DEFAULT_GRID_SEED) {
    this.mode = mode;
    this.grid = new ProceduralGrid(gridSeed);
    this.snapshot = this.emptySnapshot();
    this.reset(mode, false);
  }

  private emptySnapshot(): EcosystemSnapshot {
    const speciesTotals = {} as Record<SpeciesId, number>;
    for (const s of ALL_SPECIES) speciesTotals[s] = 0;
    return {
      regions: [],
      tileToRegion: new Map(),
      forestRegions: [],
      tileToForestRegion: new Map(),
      waterRegions: [],
      tileToWaterRegion: new Map(),
      tileAnimals: new Map(),
      speciesTotals,
      totalAnimals: 0,
    };
  }

  public reset(mode?: GameMode, regenerateGrid = false): void {
    if (mode !== undefined) {
      this.mode = mode;
    }
    if (regenerateGrid) {
      this.grid.regenerate();
    }
    this.tiles.clear();
    this.unlockedMilestones.clear();
    this.discoveredSpecies.clear();
    this.turn = 0;
    this.tileBag.reset();

    // Starting board: single Grassland cell at the center of the irregular grid
    const centerKey = this.grid.centerId;
    this.tiles.set(centerKey, {
      key: centerKey,
      biome: 'grassland',
      undisturbedTurns: 0,
      frozenUndisturbed: false,
      placedTurn: 0,
    });

    if (this.mode === 'troubleshooting') {
      // Troubleshooting: no deck limit; player picks any placeable tile freely (defaults to Grassland).
      this.deck = [];
      this.activeTile = 'grassland';
    } else if (this.mode === 'endless') {
      // Endless: draw continuously from the weighted bag-of-marbles (auto-refills when empty).
      this.deck = [];
      this.activeTile = this.tileBag.draw();
    } else {
      // Standard: 30 weighted bag-of-marbles base tiles (1 active + 29 remaining).
      this.deck = this.tileBag.drawMany(30);
      this.activeTile = this.deck.shift() ?? null;
    }
    this.snapshot = this.evaluateEcosystem();
    this.history = [
      {
        turn: 0,
        totalAnimals: this.snapshot.totalAnimals,
        speciesCounts: { ...this.snapshot.speciesTotals },
        newDiscoveries: [],
      },
    ];
  }

  public setActiveTile(biome: PlaceableBiome): boolean {
    if (this.mode !== 'troubleshooting') return false;
    this.activeTile = biome;
    return true;
  }

  public getRemainingDeckCount(): number {
    if (this.mode === 'endless' || this.mode === 'troubleshooting') return Infinity;
    return this.deck.length + (this.activeTile ? 1 : 0);
  }

  public getValidSlots(): string[] {
    const valid = new Set<string>();
    for (const tile of this.tiles.values()) {
      for (const nk of this.grid.getNeighborIds(tile.key)) {
        if (!this.tiles.has(nk) && this.grid.cells.has(nk)) {
          valid.add(nk);
        }
      }
    }
    return Array.from(valid);
  }

  public isValidSlot(cellId: string): boolean {
    if (!this.grid.cells.has(cellId)) return false;
    if (this.tiles.has(cellId)) return false;
    for (const nk of this.grid.getNeighborIds(cellId)) {
      if (this.tiles.has(nk)) return true;
    }
    return false;
  }

  public placeActiveTile(cellId: string): PlacementResult | null {
    if (!this.activeTile) return null;
    if (!this.isValidSlot(cellId)) return null;

    const prevTotals = { ...this.snapshot.speciesTotals };
    const prevTileTotals = new Map<string, number>();
    for (const [tk, spMap] of this.snapshot.tileAnimals.entries()) {
      let sum = 0;
      for (const c of Object.values(spMap)) sum += c ?? 0;
      prevTileTotals.set(tk, sum);
    }
    const placedKey = cellId;
    const resolved = resolvePlaceableTile(this.activeTile);
    this.turn += 1;

    this.tiles.set(placedKey, {
      key: placedKey,
      biome: resolved.biome,
      originBiome: resolved.originBiome,
      undisturbedTurns: 0,
      frozenUndisturbed: false,
      placedTurn: this.turn,
    });

    // 1. Update undisturbed counters on all existing Forest tiles
    const placedNeighbors = new Set(this.grid.getNeighborIds(placedKey));
    for (const tile of this.tiles.values()) {
      if (tile.key === placedKey) continue;
      if (tile.biome === 'forest') {
        const adjUrban = this.countAdjacentBiomes(tile.key, ['urban']);
        if (adjUrban > 0) {
          tile.frozenUndisturbed = true;
        } else {
          tile.frozenUndisturbed = false;
          if (placedNeighbors.has(tile.key)) {
            tile.undisturbedTurns = 0;
          } else {
            tile.undisturbedTurns += 1;
          }
        }
      }
    }

    // 2. Evaluate mutually exclusive transformations
    const transformedKeys = this.evaluateTransformations(placedKey);

    // 3. Re-sync frozen status on forests in case an Urban Settlement just formed
    for (const tile of this.tiles.values()) {
      if (tile.biome === 'forest') {
        tile.frozenUndisturbed = this.countAdjacentBiomes(tile.key, ['urban']) > 0;
      }
    }

    // 4. Recompute unified regions & strict predator-prey populations
    this.snapshot = this.evaluateEcosystem();

    // 5. Detect newly spawned animals & per-tile population changes for glow/pop effects
    const newAnimals: Array<{ species: SpeciesId; delta: number; tileKeys: string[] }> = [];
    for (const s of ALL_SPECIES) {
      const delta = this.snapshot.speciesTotals[s] - prevTotals[s];
      if (delta > 0) {
        const hostTiles: string[] = [];
        for (const [tk, map] of this.snapshot.tileAnimals.entries()) {
          if ((map[s] ?? 0) > 0) hostTiles.push(tk);
        }
        newAnimals.push({ species: s, delta, tileKeys: hostTiles });
      }
    }

    const regionPopulationDeltas: RegionPopulationDelta[] = [];
    for (const region of getPrimaryRegions(this.snapshot)) {
      let before = 0;
      for (const tk of region.tileKeys) {
        before += prevTileTotals.get(tk) ?? 0;
      }
      const after = region.totalAnimals;
      const delta = after - before;
      if (delta !== 0) {
        regionPopulationDeltas.push({
          regionId: region.id,
          biome: region.biome,
          tileKeys: [...region.tileKeys],
          delta,
        });
      }
    }

    // 6. Check milestones and inject bonus tiles (Standard mode adds tiles; Endless & Troubleshooting celebrate without deck limit)
    const milestones: MilestoneEvent[] = [];
    const newlyDiscovered: SpeciesId[] = [];
    const isUnlimited = this.mode === 'endless' || this.mode === 'troubleshooting';

    for (const s of ALL_SPECIES) {
      if (this.snapshot.speciesTotals[s] > 0 && !this.discoveredSpecies.has(s)) {
        this.discoveredSpecies.add(s);
        newlyDiscovered.push(s);
        const id = `species_${s}`;
        if (!this.unlockedMilestones.has(id)) {
          this.unlockedMilestones.add(id);
          const bonusTiles = isUnlimited ? 0 : 3;
          if (bonusTiles > 0) {
            this.deck.push(...this.tileBag.drawMany(bonusTiles));
          }
          milestones.push({
            id,
            title: `First ${SPECIES_META[s].label} Spawned!`,
            bonusTiles,
          });
        }
      }
    }

    // Record per-turn population history & species discoveries for the end-game stacked graph
    this.history.push({
      turn: this.turn,
      totalAnimals: this.snapshot.totalAnimals,
      speciesCounts: { ...this.snapshot.speciesTotals },
      newDiscoveries: newlyDiscovered,
    });

    if (
      !this.unlockedMilestones.has('first_ancient_forest') &&
      Array.from(this.tiles.values()).some((t) => t.biome === 'ancient_forest')
    ) {
      this.unlockedMilestones.add('first_ancient_forest');
      const bonusTiles = isUnlimited ? 0 : 2;
      if (bonusTiles > 0) {
        this.deck.push(...this.tileBag.drawMany(bonusTiles));
      }
      milestones.push({
        id: 'first_ancient_forest',
        title: 'First Ancient Forest Formed!',
        bonusTiles,
      });
    }

    if (
      !this.unlockedMilestones.has('first_urban') &&
      Array.from(this.tiles.values()).some((t) => t.biome === 'urban')
    ) {
      this.unlockedMilestones.add('first_urban');
      const bonusTiles = isUnlimited ? 0 : 2;
      if (bonusTiles > 0) {
        this.deck.push(...this.tileBag.drawMany(bonusTiles));
      }
      milestones.push({
        id: 'first_urban',
        title: 'First Urban Settlement Formed!',
        bonusTiles,
      });
    }

    // Population-based bonus tile milestones (total living wildlife)
    const totalPop = this.snapshot.totalAnimals;
    for (const pm of POPULATION_MILESTONES) {
      const id = `pop_${pm.threshold}`;
      if (totalPop >= pm.threshold && !this.unlockedMilestones.has(id)) {
        this.unlockedMilestones.add(id);
        const bonusTiles = isUnlimited ? 0 : pm.bonusTiles;
        if (bonusTiles > 0) {
          this.deck.push(...this.tileBag.drawMany(bonusTiles));
        }
        milestones.push({
          id,
          title: `Population Reached ${pm.threshold}!`,
          bonusTiles,
        });
      }
    }
    const lastTableThreshold =
      POPULATION_MILESTONES[POPULATION_MILESTONES.length - 1]?.threshold ?? 180;
    if (totalPop >= lastTableThreshold + POPULATION_MILESTONE_REPEAT_STEP) {
      const steps = Math.floor(
        (totalPop - lastTableThreshold) / POPULATION_MILESTONE_REPEAT_STEP
      );
      for (let step = 1; step <= steps; step++) {
        const threshold = lastTableThreshold + step * POPULATION_MILESTONE_REPEAT_STEP;
        const id = `pop_${threshold}`;
        if (!this.unlockedMilestones.has(id)) {
          this.unlockedMilestones.add(id);
          const bonusTiles = isUnlimited ? 0 : POPULATION_MILESTONE_REPEAT_BONUS;
          if (bonusTiles > 0) {
            this.deck.push(...this.tileBag.drawMany(bonusTiles));
          }
          milestones.push({
            id,
            title: `Population Reached ${threshold}!`,
            bonusTiles,
          });
        }
      }
    }

    // 7. Draw next active tile
    if (this.mode === 'troubleshooting') {
      // Keep the player's currently selected tile active for rapid testing
    } else if (this.mode === 'endless') {
      this.activeTile = this.tileBag.draw();
    } else {
      this.activeTile = this.deck.shift() ?? null;
    }

    const remainingDeck = this.getRemainingDeckCount();
    const gameOver = isUnlimited ? false : remainingDeck === 0;

    return {
      placedKey,
      transformedKeys,
      newAnimals,
      regionPopulationDeltas,
      milestones,
      totalScore: this.snapshot.totalAnimals,
      remainingDeck,
      activeTile: this.activeTile,
      gameOver,
    };
  }

  private countAdjacentBiomes(cellId: string, biomes: Biome[]): number {
    let count = 0;
    for (const nk of this.grid.getNeighborIds(cellId)) {
      const nt = this.tiles.get(nk);
      if (tileMatchesAnyBiome(nt, biomes)) count++;
    }
    return count;
  }

  private isAdjacentToUrban(cellId: string): boolean {
    return this.countAdjacentBiomes(cellId, ['urban']) > 0;
  }

  /**
   * Breakdown of Town (Urban Settlement) spawn probability for a newly placed tile:
   * 2% per unique biome/tile type among its immediate neighbors + 12% per adjacent existing Town (capped at 75%).
   */
  public getTownSpawnBreakdown(cellId: string): {
    chance: number;
    uniqueNeighborTypes: number;
    adjacentTowns: number;
  } {
    const uniqueBiomes = new Set<Biome>();
    let adjacentTowns = 0;
    for (const nk of this.grid.getNeighborIds(cellId)) {
      const nt = this.tiles.get(nk);
      if (!nt) continue;
      uniqueBiomes.add(nt.biome);
      if (nt.biome === 'urban') adjacentTowns++;
    }
    const chance = Math.min(
      TOWN_MAX_CHANCE,
      uniqueBiomes.size * TOWN_UNIQUE_NEIGHBOR_BONUS + adjacentTowns * TOWN_ADJACENT_BONUS
    );
    return {
      chance,
      uniqueNeighborTypes: uniqueBiomes.size,
      adjacentTowns,
    };
  }

  public getTownSpawnChance(cellId: string): number {
    return this.getTownSpawnBreakdown(cellId).chance;
  }

  /**
   * Counts total tiles across all connected areas matching `biomes` that touch `startKeys`,
   * excluding any keys in `excludeKeys`. Towns also match their underlying `originBiome`.
   */
  private countConnectedAdjacentArea(
    startKeys: Iterable<string>,
    biomes: Biome[],
    excludeKeys?: Set<string>
  ): number {
    const visited = new Set<string>();
    const queue: string[] = [];

    for (const sk of startKeys) {
      if (excludeKeys?.has(sk) || visited.has(sk)) continue;
      const t = this.tiles.get(sk);
      if (tileMatchesAnyBiome(t, biomes)) {
        visited.add(sk);
        queue.push(sk);
      }
    }

    while (queue.length > 0) {
      const currKey = queue.shift()!;
      for (const nk of this.grid.getNeighborIds(currKey)) {
        if (excludeKeys?.has(nk) || visited.has(nk)) continue;
        const nt = this.tiles.get(nk);
        if (tileMatchesAnyBiome(nt, biomes)) {
          visited.add(nk);
          queue.push(nk);
        }
      }
    }

    return visited.size;
  }

  private evaluateTransformations(
    placedKey: string,
    options?: { skipRandomUrban?: boolean; skipAncientForest?: boolean }
  ): Array<{ key: string; from: Biome; to: Biome }> {
    const changes = new Map<string, { from: Biome; to: Biome }>();
    const placed = this.tiles.get(placedKey);
    if (!placed) return [];

    // Sub-pass 0: Universal probabilistic Town (Urban Settlement) roll on the newly placed tile.
    // Any base tile type (Grassland, Forest, Lake, Mountain) has 2% per unique immediate neighbor biome
    // + 12% per adjacent Town (max 75%).
    // Mutually exclusive: if it becomes a Town, it skips deterministic transformations; otherwise normal rules run.
    if (!options?.skipRandomUrban && placed.biome !== 'urban') {
      const townChance = this.getTownSpawnChance(placedKey);
      if (townChance > 0 && Math.random() < townChance) {
        const orig = placed.biome;
        let originBiome: Biome = orig;
        if (orig === 'water') {
          const adjRiver = this.countAdjacentBiomes(placedKey, ['river']);
          const adjMountain = this.countAdjacentBiomes(placedKey, ['mountain']);
          const adjWaterOrRiver = this.countAdjacentBiomes(placedKey, ['water', 'river']);
          if (adjRiver >= 1 || (adjMountain >= 1 && adjWaterOrRiver >= 1)) {
            originBiome = 'river';
          }
        } else if (orig === 'grassland') {
          const adjMountain = this.countAdjacentBiomes(placedKey, ['mountain']);
          const adjWaterOrMarshDirect = this.countAdjacentBiomes(placedKey, ['water', 'river', 'marsh']);
          if (adjMountain >= 1) {
            originBiome = 'highland';
          } else if (adjWaterOrMarshDirect >= 3) {
            originBiome = 'marsh';
          }
        }
        placed.originBiome = originBiome;
        placed.biome = 'urban';
        changes.set(placedKey, { from: orig, to: 'urban' });
      }
    }

    // Candidate set: newly placed tile, its immediate neighbors, plus all Forests (for undisturbed Ancient Forest check)
    const candidates = new Set<string>([placedKey, ...this.grid.getNeighborIds(placedKey)]);
    for (const tile of this.tiles.values()) {
      if (tile.biome === 'forest') {
        candidates.add(tile.key);
      }
    }

    // Stabilize deterministic transformations (up to 4 passes)
    for (let pass = 0; pass < 4; pass++) {
      let changedThisPass = false;

      // Sub-pass A: Lake (water) -> River (adjacent to >=1 Mountain AND >=1 other Lake/River)
      // plus downstream propagation: all connected Lake tiles reachable from any River become Rivers.
      // Water Towns also upgrade their underlying originBiome to River so they propagate flow downstream.
      for (const key of Array.from(candidates)) {
        const tile = this.tiles.get(key);
        if (!tile) continue;
        const isPlainLake = tile.biome === 'water';
        const isWaterTown = tile.biome === 'urban' && tile.originBiome === 'water';
        if (!isPlainLake && !isWaterTown) continue;
        const adjMountain = this.countAdjacentBiomes(tile.key, ['mountain']);
        const adjWaterOrRiver = this.countAdjacentBiomes(tile.key, ['water', 'river']);
        if (adjMountain >= 1 && adjWaterOrRiver >= 1) {
          if (isPlainLake) {
            const orig = changes.get(key)?.from ?? tile.biome;
            tile.biome = 'river';
            changes.set(key, { from: orig, to: 'river' });
          } else {
            tile.originBiome = 'river';
          }
          changedThisPass = true;
          for (const nk of this.grid.getNeighborIds(tile.key)) candidates.add(nk);
        }
      }

      // Downstream river propagation BFS: every Lake (water) tile connected to any River (or Riverfront Town) becomes a River
      const riverQueue: string[] = [];
      for (const tile of this.tiles.values()) {
        if (tileHasBiome(tile, 'river')) riverQueue.push(tile.key);
      }
      while (riverQueue.length > 0) {
        const rk = riverQueue.shift()!;
        for (const nk of this.grid.getNeighborIds(rk)) {
          const nt = this.tiles.get(nk);
          if (nt && nt.biome === 'water') {
            const orig = changes.get(nk)?.from ?? nt.biome;
            nt.biome = 'river';
            changes.set(nk, { from: orig, to: 'river' });
            changedThisPass = true;
            riverQueue.push(nk);
            candidates.add(nk);
            for (const nnk of this.grid.getNeighborIds(nk)) candidates.add(nnk);
          } else if (nt && nt.biome === 'urban' && nt.originBiome === 'water') {
            nt.originBiome = 'river';
            changedThisPass = true;
            riverQueue.push(nk);
            candidates.add(nk);
            for (const nnk of this.grid.getNeighborIds(nk)) candidates.add(nnk);
          }
        }
      }

      // Sub-pass B: Deterministic Grassland transformations (Highland & direct-contact Marsh)
      for (const key of Array.from(candidates)) {
        const tile = this.tiles.get(key);
        if (!tile || tile.biome !== 'grassland') continue;

        const adjMountain = this.countAdjacentBiomes(tile.key, ['mountain']);
        // Direct contact only: count individual immediately adjacent Lake, River, or Marsh tiles
        const adjWaterOrMarshDirect = this.countAdjacentBiomes(tile.key, ['water', 'river', 'marsh']);

        let target: Biome | null = null;
        if (adjMountain >= 1) {
          target = 'highland';
        } else if (adjWaterOrMarshDirect >= 3) {
          target = 'marsh';
        }

        if (target) {
          const orig = changes.get(key)?.from ?? tile.biome;
          tile.biome = target;
          changes.set(key, { from: orig, to: target });
          changedThisPass = true;
          for (const nk of this.grid.getNeighborIds(tile.key)) candidates.add(nk);
        }
      }

      if (!changedThisPass) break;
    }

    // Sub-pass E: Forest -> Ancient Forest (20 undisturbed turns & 0 adjacent Urban Settlements)
    if (!options?.skipAncientForest) {
      for (const key of candidates) {
        const tile = this.tiles.get(key);
        if (!tile || tile.biome !== 'forest') continue;
        const adjUrban = this.countAdjacentBiomes(tile.key, ['urban']);
        if (adjUrban === 0 && tile.undisturbedTurns >= ANCIENT_FOREST_TURNS) {
          const orig = changes.get(key)?.from ?? tile.biome;
          tile.biome = 'ancient_forest';
          changes.set(key, { from: orig, to: 'ancient_forest' });
        }
      }
    }

    return Array.from(changes.entries()).map(([key, c]) => ({
      key,
      from: c.from,
      to: c.to,
    }));
  }

  /**
   * Non-mutating deterministic preview of placing the current active tile at `cellId`.
   */
  public previewPlacement(cellId: string): PlacementPreviewData | null {
    if (!this.activeTile) return null;
    if (!this.isValidSlot(cellId)) return null;

    const clone = Object.create(EcosystemSimulation.prototype) as EcosystemSimulation;
    clone.mode = this.mode;
    clone.grid = this.grid;
    clone.tiles = new Map<string, PlacedTile>();
    for (const [k, t] of this.tiles.entries()) {
      clone.tiles.set(k, { ...t });
    }
    clone.deck = [];
    clone.activeTile = this.activeTile;
    clone.turn = this.turn + 1;
    clone.unlockedMilestones = new Set(this.unlockedMilestones);
    clone.discoveredSpecies = new Set(this.discoveredSpecies);
    clone.snapshot = this.snapshot;

    const placedKey = cellId;
    const baseBiome = this.activeTile;
    const resolved = resolvePlaceableTile(baseBiome);

    clone.tiles.set(placedKey, {
      key: placedKey,
      biome: resolved.biome,
      originBiome: resolved.originBiome,
      undisturbedTurns: 0,
      frozenUndisturbed: false,
      placedTurn: clone.turn,
    });

    const placedNeighbors = new Set(this.grid.getNeighborIds(placedKey));
    for (const tile of clone.tiles.values()) {
      if (tile.key === placedKey) continue;
      if (tile.biome === 'forest') {
        const adjUrban = clone.countAdjacentBiomes(tile.key, ['urban']);
        if (adjUrban > 0) {
          tile.frozenUndisturbed = true;
        } else {
          tile.frozenUndisturbed = false;
          if (placedNeighbors.has(tile.key)) {
            tile.undisturbedTurns = 0;
          } else {
            tile.undisturbedTurns += 1;
          }
        }
      }
    }

    const transformedKeys = clone.evaluateTransformations(placedKey, {
      skipRandomUrban: true,
      skipAncientForest: true,
    });
    const nextSnapshot = clone.evaluateEcosystem();

    const placedAfter = clone.tiles.get(placedKey)!;
    const resultingBiome = placedAfter.biome;
    const resultingOriginBiome = placedAfter.originBiome;
    const selfChange = transformedKeys.find((t) => t.key === placedKey) ?? null;
    const neighborTransforms = transformedKeys.filter((t) => t.key !== placedKey);

    const animalChanges: Array<{ species: SpeciesId; delta: number; newTotal: number }> = [];
    const newSpecies: SpeciesId[] = [];

    for (const s of ALL_SPECIES) {
      const before = this.snapshot.speciesTotals[s] ?? 0;
      const after = nextSnapshot.speciesTotals[s] ?? 0;
      const delta = after - before;
      if (delta !== 0) {
        animalChanges.push({ species: s, delta, newTotal: after });
      }
      if (after > 0 && !this.discoveredSpecies.has(s)) {
        newSpecies.push(s);
      }
    }

    const isUnlimited = this.mode === 'endless' || this.mode === 'troubleshooting';
    const newMilestones: Array<{ title: string; bonusTiles: number }> = [];
    const nextTotal = nextSnapshot.totalAnimals;
    for (const pm of POPULATION_MILESTONES) {
      const id = `pop_${pm.threshold}`;
      if (nextTotal >= pm.threshold && !this.unlockedMilestones.has(id)) {
        newMilestones.push({
          title: `Population ${pm.threshold}`,
          bonusTiles: isUnlimited ? 0 : pm.bonusTiles,
        });
      }
    }

    const resultingRegionSize = isForestLike(resultingBiome)
      ? nextSnapshot.tileToForestRegion.get(placedKey)?.tileKeys.length ?? 1
      : isWaterLike(resultingBiome)
        ? nextSnapshot.tileToWaterRegion.get(placedKey)?.tileKeys.length ?? 1
        : nextSnapshot.tileToRegion.get(placedKey)?.tileKeys.length ?? 1;

    const townBreakdown =
      resolved.biome === 'urban'
        ? { chance: 0, uniqueNeighborTypes: 0, adjacentTowns: 0 }
        : this.getTownSpawnBreakdown(cellId);

    return {
      cellId,
      baseBiome,
      resultingBiome,
      resultingOriginBiome,
      selfTransform: selfChange ? { from: selfChange.from, to: selfChange.to } : null,
      neighborTransforms,
      animalChanges,
      totalScoreDelta: nextSnapshot.totalAnimals - this.snapshot.totalAnimals,
      newSpecies,
      newMilestones,
      resultingRegionSize,
      townChancePercent: Math.round(townBreakdown.chance * 100),
      townUniqueNeighborTypes: townBreakdown.uniqueNeighborTypes,
      townAdjacentCount: townBreakdown.adjacentTowns,
    };
  }

  public evaluateEcosystem(): EcosystemSnapshot {
    const regions: RegionInfo[] = [];
    const tileToRegion = new Map<string, RegionInfo>();
    const visited = new Set<string>();

    // Flood-fill connected regions by identical biome
    let regionIdx = 0;
    for (const tile of this.tiles.values()) {
      if (visited.has(tile.key)) continue;
      const queue = [tile.key];
      visited.add(tile.key);
      const tileKeys: string[] = [];

      while (queue.length > 0) {
        const currKey = queue.shift()!;
        tileKeys.push(currKey);
        for (const nk of this.grid.getNeighborIds(currKey)) {
          if (visited.has(nk)) continue;
          const nt = this.tiles.get(nk);
          if (nt && nt.biome === tile.biome) {
            visited.add(nk);
            queue.push(nk);
          }
        }
      }

      const region: RegionInfo = {
        id: `r_${regionIdx++}`,
        biome: tile.biome,
        tileKeys,
        animals: {},
        capacity: getRegionAnimalCapacity(tileKeys.length),
        totalAnimals: 0,
        uncappedTotal: 0,
      };
      regions.push(region);
      for (const tk of tileKeys) {
        tileToRegion.set(tk, region);
      }
    }

    // Flood-fill unified Forest regions (Forest + Ancient Forest count together as continuous Forest)
    const forestRegions: RegionInfo[] = [];
    const tileToForestRegion = new Map<string, RegionInfo>();
    const visitedForest = new Set<string>();
    let forestRegionIdx = 0;
    for (const tile of this.tiles.values()) {
      if (!isForestLike(tile.biome) || visitedForest.has(tile.key)) continue;
      const queue = [tile.key];
      visitedForest.add(tile.key);
      const tileKeys: string[] = [];

      while (queue.length > 0) {
        const currKey = queue.shift()!;
        tileKeys.push(currKey);
        for (const nk of this.grid.getNeighborIds(currKey)) {
          if (visitedForest.has(nk)) continue;
          const nt = this.tiles.get(nk);
          if (nt && isForestLike(nt.biome)) {
            visitedForest.add(nk);
            queue.push(nk);
          }
        }
      }

      const fRegion: RegionInfo = {
        id: `fr_${forestRegionIdx++}`,
        biome: 'forest',
        tileKeys,
        animals: {},
        capacity: getRegionAnimalCapacity(tileKeys.length),
        totalAnimals: 0,
        uncappedTotal: 0,
      };
      forestRegions.push(fRegion);
      for (const tk of tileKeys) {
        tileToForestRegion.set(tk, fRegion);
      }
    }

    // Flood-fill unified Water regions (Lake + River count together as continuous Water/Lake)
    const waterRegions: RegionInfo[] = [];
    const tileToWaterRegion = new Map<string, RegionInfo>();
    const visitedWater = new Set<string>();
    let waterRegionIdx = 0;
    for (const tile of this.tiles.values()) {
      if (!isWaterLike(tile.biome) || visitedWater.has(tile.key)) continue;
      const queue = [tile.key];
      visitedWater.add(tile.key);
      const tileKeys: string[] = [];

      while (queue.length > 0) {
        const currKey = queue.shift()!;
        tileKeys.push(currKey);
        for (const nk of this.grid.getNeighborIds(currKey)) {
          if (visitedWater.has(nk)) continue;
          const nt = this.tiles.get(nk);
          if (nt && isWaterLike(nt.biome)) {
            visitedWater.add(nk);
            queue.push(nk);
          }
        }
      }

      const wRegion: RegionInfo = {
        id: `wr_${waterRegionIdx++}`,
        biome: 'water',
        tileKeys,
        animals: {},
        capacity: getRegionAnimalCapacity(tileKeys.length),
        totalAnimals: 0,
        uncappedTotal: 0,
      };
      waterRegions.push(wRegion);
      for (const tk of tileKeys) {
        tileToWaterRegion.set(tk, wRegion);
      }
    }

    const tileAnimals = new Map<string, Partial<Record<SpeciesId, number>>>();
    const addTileAnimal = (key: string, species: SpeciesId, count: number) => {
      if (count <= 0) return;
      const map = tileAnimals.get(key) ?? {};
      map[species] = (map[species] ?? 0) + count;
      tileAnimals.set(key, map);
    };

    const distributeToTileKeys = (
      region: RegionInfo,
      tileKeys: string[],
      species: SpeciesId,
      count: number
    ) => {
      if (count <= 0 || tileKeys.length === 0) return;
      region.animals[species] = (region.animals[species] ?? 0) + count;
      for (let i = 0; i < count; i++) {
        const tk = tileKeys[i % tileKeys.length];
        addTileAnimal(tk, species, 1);
      }
    };

    const distributeRegionAnimals = (region: RegionInfo, species: SpeciesId, count: number) => {
      distributeToTileKeys(region, region.tileKeys, species, count);
    };

    const getAdjacentTileKeysForRegion = (region: RegionInfo): Set<string> => {
      const regionSet = new Set(region.tileKeys);
      const adj = new Set<string>();
      for (const tk of region.tileKeys) {
        for (const nk of this.grid.getNeighborIds(tk)) {
          if (!regionSet.has(nk) && this.tiles.has(nk)) {
            adj.add(nk);
          }
        }
      }
      return adj;
    };

    const regionTouchesUrban = (region: RegionInfo): boolean => {
      for (const ak of getAdjacentTileKeysForRegion(region)) {
        if (this.tiles.get(ak)?.biome === 'urban') return true;
      }
      return false;
    };

    const getAdjacentRegionsByBiome = (region: RegionInfo, biome: Biome): RegionInfo[] => {
      const seen = new Set<string>();
      const out: RegionInfo[] = [];
      for (const ak of getAdjacentTileKeysForRegion(region)) {
        const nt = this.tiles.get(ak);
        if (nt && nt.biome === biome) {
          const r = tileToRegion.get(ak);
          if (r && !seen.has(r.id)) {
            seen.add(r.id);
            out.push(r);
          }
        }
      }
      return out;
    };

    const getAdjacentForestRegions = (region: RegionInfo): RegionInfo[] => {
      const seen = new Set<string>();
      const out: RegionInfo[] = [];
      for (const ak of getAdjacentTileKeysForRegion(region)) {
        const nt = this.tiles.get(ak);
        if (nt && isForestLike(nt.biome)) {
          const fr = tileToForestRegion.get(ak);
          if (fr && !seen.has(fr.id)) {
            seen.add(fr.id);
            out.push(fr);
          }
        }
      }
      return out;
    };

    // PASS 1: Prey & independent wildlife
    // Rabbits (Urban-adapted): Pop = 2 per connected Lake/River + 1 per adjacent Town,
    // using shared resource-budget allocation so no Water or Town tile is double-counted
    // across multiple separate Grassland regions. Water/River Towns provide both roles.
    const rabbitResourceSources: SharedPreySource[] = [];
    for (const tile of this.tiles.values()) {
      if (tileIsWaterLike(tile)) {
        rabbitResourceSources.push({ id: `water:${tile.key}`, supply: 2 });
      }
      if (tile.biome === 'urban') {
        rabbitResourceSources.push({ id: `urban:${tile.key}`, supply: 1 });
      }
    }
    const rabbitConsumers: SharedPredatorConsumer[] = [];
    const grasslandRegionsById = new Map<string, RegionInfo>();

    for (const region of regions) {
      const adjKeys = getAdjacentTileKeysForRegion(region);

      if (region.biome === 'grassland') {
        const sourceIds: string[] = [];
        for (const ak of adjKeys) {
          const nt = this.tiles.get(ak)!;
          if (tileIsWaterLike(nt)) sourceIds.push(`water:${ak}`);
          if (nt.biome === 'urban') sourceIds.push(`urban:${ak}`);
        }
        if (sourceIds.length > 0) {
          grasslandRegionsById.set(region.id, region);
          rabbitConsumers.push({
            id: region.id,
            canonicalKey: canonicalRegionKey(region.tileKeys),
            size: region.tileKeys.length,
            maxPredators: Infinity,
            preySourceIds: sourceIds,
          });
        }
      } else if (region.biome === 'marsh') {
        // Frogs (Wilderness): adjacent to connected Lake/River area of >= 2 tiles.
        // Suppressed on Marsh tiles directly adjacent to a Town. Pop = 2 per wild Marsh tile.
        const waterArea = this.countConnectedAdjacentArea(adjKeys, ['water', 'river']);
        const wildTiles = region.tileKeys.filter((tk) => !this.isAdjacentToUrban(tk));
        if (waterArea >= 2 && wildTiles.length > 0) {
          distributeToTileKeys(region, wildTiles, 'frogs', wildTiles.length * 2);
        }
      } else if (region.biome === 'highland') {
        // Badgers (Wilderness): continuous Highland region adjacent to connected Forest/Ancient Forest area of >= 3 tiles.
        // Town-adjacent Highland tiles do not count. Pop = 1 per 2 wild Highland tiles.
        const forestArea = this.countConnectedAdjacentArea(adjKeys, ['forest', 'ancient_forest']);
        const wildTiles = region.tileKeys.filter((tk) => !this.isAdjacentToUrban(tk));
        if (forestArea >= 3 && wildTiles.length >= 2) {
          distributeToTileKeys(region, wildTiles, 'badgers', Math.floor(wildTiles.length / 2));
        }
      } else if (region.biome === 'mountain') {
        // Eagles (Apex): continuous Mountain region of 5+ tiles with no adjacent Urban. Pop = 1 Eagle per 5 Mountain tiles
        if (!regionTouchesUrban(region) && region.tileKeys.length >= 5) {
          distributeRegionAnimals(region, 'eagles', Math.floor(region.tileKeys.length / 5));
        }
      }
    }

    const rabbitAlloc = allocateSharedPrey(rabbitResourceSources, rabbitConsumers, 1);
    for (const [regionId, region] of grasslandRegionsById.entries()) {
      const pop = rabbitAlloc.predatorsByConsumer.get(regionId) ?? 0;
      if (pop > 0) {
        distributeRegionAnimals(region, 'rabbits', pop);
        const flows = rabbitAlloc.sourceFlowByConsumer.get(regionId);
        let urbanRabbitBoost = 0;
        if (flows) {
          for (const [sid, amt] of flows.entries()) {
            if (sid.startsWith('urban:')) urbanRabbitBoost += amt;
          }
        }
        if (urbanRabbitBoost > 0) {
          region.townBoost = (region.townBoost ?? 0) + urbanRabbitBoost;
        }
      }
    }

    // Unified Water regions Pass 1: Ducks (continuous Lake + River region adjacent to >= 1 Grassland. Pop = 1 per 2 tiles)
    for (const wRegion of waterRegions) {
      const adjKeys = getAdjacentTileKeysForRegion(wRegion);
      let hasGrass = false;
      for (const ak of adjKeys) {
        if (tileHasBiome(this.tiles.get(ak), 'grassland')) {
          hasGrass = true;
          break;
        }
      }
      if (hasGrass) {
        distributeRegionAnimals(wRegion, 'ducks', Math.floor(wRegion.tileKeys.length / 2));
      }
    }

    // Unified Forest regions Pass 1: Deer (Wilderness: 4+ non-Town-adjacent Forest/Ancient Forest tiles. Pop = 1 per 2 wild tiles)
    for (const fRegion of forestRegions) {
      const wildTiles = fRegion.tileKeys.filter((tk) => !this.isAdjacentToUrban(tk));
      if (wildTiles.length >= 4) {
        distributeToTileKeys(fRegion, wildTiles, 'deer', Math.floor(wildTiles.length / 2));
      }
    }

    // Tile-level Pass 1: Beavers (Wilderness), Songbirds (Urban-adapted hub)
    for (const tile of this.tiles.values()) {
      const region = tileToRegion.get(tile.key)!;
      if (tile.biome === 'river') {
        const adjForest = this.countAdjacentBiomes(tile.key, ['forest', 'ancient_forest']);
        const adjGrass = this.countAdjacentBiomes(tile.key, ['grassland']);
        if (adjForest >= 1 && adjGrass >= 1 && !this.isAdjacentToUrban(tile.key)) {
          addTileAnimal(tile.key, 'beavers', 1);
          region.animals.beavers = (region.animals.beavers ?? 0) + 1;
        }
      } else if (tile.biome === 'urban') {
        // Songbirds: Base 2 per Town tile + 1 per adjacent Town tile (urban cluster bonus!)
        const adjUrban = this.countAdjacentBiomes(tile.key, ['urban']);
        const songbirds = 2 + adjUrban;
        addTileAnimal(tile.key, 'songbirds', songbirds);
        region.animals.songbirds = (region.animals.songbirds ?? 0) + songbirds;
        if (adjUrban > 0) {
          region.townBoost = (region.townBoost ?? 0) + adjUrban;
        }
      }
    }

    const capSpeciesCounts = (
      counts: Partial<Record<SpeciesId, number>>,
      capacity: number
    ): { capped: Partial<Record<SpeciesId, number>>; uncappedTotal: number; cappedTotal: number } => {
      let uncappedTotal = 0;
      const present: Array<{ species: SpeciesId; count: number }> = [];
      for (const s of ALL_SPECIES) {
        const c = counts[s] ?? 0;
        if (c > 0) {
          uncappedTotal += c;
          present.push({ species: s, count: c });
        }
      }
      if (uncappedTotal <= capacity) {
        const copy: Partial<Record<SpeciesId, number>> = {};
        for (const p of present) copy[p.species] = p.count;
        return { capped: copy, uncappedTotal, cappedTotal: uncappedTotal };
      }
      if (capacity <= 0) {
        return { capped: {}, uncappedTotal, cappedTotal: 0 };
      }

      // Proportional largest-remainder allocation (deterministic by ALL_SPECIES order)
      const allocs = present.map((p) => {
        const exact = (p.count / uncappedTotal) * capacity;
        const base = Math.floor(exact);
        return { species: p.species, base, rem: exact - base };
      });
      let used = 0;
      for (const a of allocs) used += a.base;
      let leftover = capacity - used;
      const byRem = [...allocs].sort((a, b) => {
        if (Math.abs(b.rem - a.rem) > 1e-9) return b.rem - a.rem;
        return ALL_SPECIES.indexOf(a.species) - ALL_SPECIES.indexOf(b.species);
      });
      for (let i = 0; i < leftover && i < byRem.length; i++) {
        byRem[i].base += 1;
      }

      const capped: Partial<Record<SpeciesId, number>> = {};
      let cappedTotal = 0;
      for (const a of allocs) {
        if (a.base > 0) {
          capped[a.species] = a.base;
          cappedTotal += a.base;
        }
      }
      return { capped, uncappedTotal, cappedTotal };
    };

    // Cap Pass 1 prey regions before Pass 2 so predators see true capped prey populations
    const rebuildRegionTileAnimals = (region: RegionInfo) => {
      for (const tk of region.tileKeys) {
        tileAnimals.delete(tk);
      }
      if (region.tileKeys.length === 0) return;
      for (const s of ALL_SPECIES) {
        const c = region.animals[s] ?? 0;
        for (let i = 0; i < c; i++) {
          addTileAnimal(region.tileKeys[i % region.tileKeys.length], s, 1);
        }
      }
    };

    for (const region of regions) {
      if (region.biome === 'grassland' || region.biome === 'marsh') {
        const res = capSpeciesCounts(region.animals, region.capacity);
        region.uncappedTotal = Math.max(region.uncappedTotal, res.uncappedTotal);
        if (res.uncappedTotal > region.capacity) {
          region.animals = res.capped;
          rebuildRegionTileAnimals(region);
        }
      }
    }
    for (const fRegion of forestRegions) {
      const res = capSpeciesCounts(fRegion.animals, fRegion.capacity);
      fRegion.uncappedTotal = Math.max(fRegion.uncappedTotal, res.uncappedTotal);
      if (res.uncappedTotal > fRegion.capacity) {
        fRegion.animals = res.capped;
        rebuildRegionTileAnimals(fRegion);
      }
    }

    // PASS 2: Dependent Wildlife & Predators (Herons, Foxes, Wolves, Bears, Lynx)
    // All predator-prey relationships use shared prey-budget allocation so prey individuals
    // in any region are never double-counted across multiple bordering predator regions.

    // 2A. Herons (Wilderness): Lake or River tile adjacent to a Marsh containing Frogs,
    // with 0 adjacent Towns. Ratio: 1 Frog per 1 Heron (max 1 Heron per qualifying tile).
    const frogSources: SharedPreySource[] = [];
    for (const region of regions) {
      if (region.biome === 'marsh' && (region.animals.frogs ?? 0) > 0) {
        frogSources.push({
          id: `marsh:${canonicalRegionKey(region.tileKeys)}`,
          supply: region.animals.frogs ?? 0,
        });
      }
    }
    const heronConsumers: SharedPredatorConsumer[] = [];
    for (const tile of this.tiles.values()) {
      if (isWaterLike(tile.biome) && !this.isAdjacentToUrban(tile.key)) {
        const adjMarshIds: string[] = [];
        for (const nk of this.grid.getNeighborIds(tile.key)) {
          const nt = this.tiles.get(nk);
          if (nt && nt.biome === 'marsh') {
            const marshRegion = tileToRegion.get(nk);
            if (marshRegion && (marshRegion.animals.frogs ?? 0) > 0) {
              adjMarshIds.push(`marsh:${canonicalRegionKey(marshRegion.tileKeys)}`);
            }
          }
        }
        if (adjMarshIds.length > 0) {
          heronConsumers.push({
            id: tile.key,
            canonicalKey: tile.key,
            size: 1,
            maxPredators: 1,
            preySourceIds: adjMarshIds,
          });
        }
      }
    }
    const heronAlloc = allocateSharedPrey(frogSources, heronConsumers, 1);
    for (const [tileKey, count] of heronAlloc.predatorsByConsumer.entries()) {
      if (count > 0) {
        const wRegion = tileToWaterRegion.get(tileKey)!;
        addTileAnimal(tileKey, 'herons', count);
        wRegion.animals.herons = (wRegion.animals.herons ?? 0) + count;
      }
    }

    // 2B. Unified Forest regions Pass 2: Foxes (Urban-adapted) & Wolves (Apex)
    const rabbitSources: SharedPreySource[] = [];
    for (const region of regions) {
      if (region.biome === 'grassland' && (region.animals.rabbits ?? 0) > 0) {
        rabbitSources.push({
          id: `grass:${canonicalRegionKey(region.tileKeys)}`,
          supply: region.animals.rabbits ?? 0,
        });
      }
    }

    const urbanFoxSources: SharedPreySource[] = [];
    for (const tile of this.tiles.values()) {
      if (tile.biome === 'urban') {
        urbanFoxSources.push({ id: `urban:${tile.key}`, supply: 1 });
      }
    }
    const foxUrbanConsumers: SharedPredatorConsumer[] = [];
    const foxConsumers: SharedPredatorConsumer[] = [];
    const wolfConsumers: SharedPredatorConsumer[] = [];

    for (const fRegion of forestRegions) {
      const adjKeys = getAdjacentTileKeysForRegion(fRegion);
      const touchesUrban = regionTouchesUrban(fRegion);
      const cKey = canonicalRegionKey(fRegion.tileKeys);

      const adjUrbanIds: string[] = [];
      let hasWaterOrRiver = false;
      for (const ak of adjKeys) {
        const nt = this.tiles.get(ak)!;
        if (nt.biome === 'urban') adjUrbanIds.push(`urban:${ak}`);
        if (tileIsWaterLike(nt)) hasWaterOrRiver = true;
      }
      if (adjUrbanIds.length > 0) {
        foxUrbanConsumers.push({
          id: fRegion.id,
          canonicalKey: cKey,
          size: fRegion.tileKeys.length,
          maxPredators: Infinity,
          preySourceIds: adjUrbanIds,
        });
      }

      const adjGrassIds = getAdjacentRegionsByBiome(fRegion, 'grassland')
        .filter((gr) => (gr.animals.rabbits ?? 0) > 0)
        .map((gr) => `grass:${canonicalRegionKey(gr.tileKeys)}`);

      if (adjGrassIds.length > 0) {
        // Foxes: 2 Rabbits per 1 Fox (shared across bordering Forests)
        foxConsumers.push({
          id: fRegion.id,
          canonicalKey: cKey,
          size: fRegion.tileKeys.length,
          maxPredators: Infinity,
          preySourceIds: adjGrassIds,
        });

        // Wolves (Apex): Forest/Ancient Forest adjacent to >= 1 Lake/River AND Grassland with Rabbits
        // (4 Rabbits per 1 Wolf, shared across bordering Forests), 0 adj Urban.
        if (!touchesUrban && hasWaterOrRiver) {
          wolfConsumers.push({
            id: fRegion.id,
            canonicalKey: cKey,
            size: fRegion.tileKeys.length,
            maxPredators: Infinity,
            preySourceIds: adjGrassIds,
          });
        }
      }
    }

    const foxUrbanAlloc = allocateSharedPrey(urbanFoxSources, foxUrbanConsumers, 1);
    const foxAlloc = allocateSharedPrey(rabbitSources, foxConsumers, 2);
    const wolfAlloc = allocateSharedPrey(rabbitSources, wolfConsumers, 4);

    for (const fRegion of forestRegions) {
      const foxUrbanPop = foxUrbanAlloc.predatorsByConsumer.get(fRegion.id) ?? 0;
      const foxPop = foxUrbanPop + (foxAlloc.predatorsByConsumer.get(fRegion.id) ?? 0);
      if (foxPop > 0) {
        distributeRegionAnimals(fRegion, 'foxes', foxPop);
      }
      if (foxUrbanPop > 0) {
        fRegion.townBoost = (fRegion.townBoost ?? 0) + foxUrbanPop;
      }
      const wolfPop = wolfAlloc.predatorsByConsumer.get(fRegion.id) ?? 0;
      if (wolfPop > 0) {
        distributeRegionAnimals(fRegion, 'wolves', wolfPop);
      }
    }

    // 2C. Bears (Apex) in Mountain regions:
    // Mountain region adjacent to a Forest/Ancient Forest area of 3+ tiles AND a River, 0 adj Urban.
    // Strict Math: 3 Deer in adj Forest (shared across bordering Mountains) OR 2 Beavers in adj River
    // (shared across bordering Mountains) per 1 Bear.
    const deerSources: SharedPreySource[] = [];
    for (const fr of forestRegions) {
      if ((fr.animals.deer ?? 0) > 0) {
        deerSources.push({
          id: `forest:${canonicalRegionKey(fr.tileKeys)}`,
          supply: fr.animals.deer ?? 0,
        });
      }
    }
    const beaverSources: SharedPreySource[] = [];
    for (const [tk, spMap] of tileAnimals.entries()) {
      const beavers = spMap.beavers ?? 0;
      if (beavers > 0) {
        beaverSources.push({
          id: `river:${tk}`,
          supply: beavers,
        });
      }
    }

    const bearDeerConsumers: SharedPredatorConsumer[] = [];
    const bearBeaverConsumers: SharedPredatorConsumer[] = [];
    const mountainRegionsById = new Map<string, RegionInfo>();

    // 2D. Lynx (Apex) in Ancient Forest regions:
    // Continuous Ancient Forest of 5+ tiles bordering connected Mountain area of >= 2 tiles,
    // 0 adj Urban. Strict Math: 1 Lynx per 5 Ancient Forest tiles, requiring 2 shared prey
    // (Deer in its unified Forest area and/or Rabbits in adj Grasslands) per Lynx.
    const lynxPreySources: SharedPreySource[] = [
      ...deerSources.map((s) => ({ id: `deer:${s.id}`, supply: s.supply })),
      ...rabbitSources.map((s) => ({ id: `rabbit:${s.id}`, supply: s.supply })),
    ];
    const lynxConsumers: SharedPredatorConsumer[] = [];
    const ancientRegionsById = new Map<string, RegionInfo>();

    for (const region of regions) {
      const adjKeys = getAdjacentTileKeysForRegion(region);
      const touchesUrban = regionTouchesUrban(region);

      if (region.biome === 'mountain') {
        if (!touchesUrban) {
          const adjForestRegions = getAdjacentForestRegions(region);
          const hasBigForest = adjForestRegions.some((fr) => fr.tileKeys.length >= 3);
          const adjRiverKeys = Array.from(adjKeys).filter((ak) =>
            tileHasBiome(this.tiles.get(ak), 'river')
          );
          if (hasBigForest && adjRiverKeys.length >= 1) {
            mountainRegionsById.set(region.id, region);
            const cKey = canonicalRegionKey(region.tileKeys);
            const adjDeerIds = adjForestRegions
              .filter((fr) => (fr.animals.deer ?? 0) > 0)
              .map((fr) => `forest:${canonicalRegionKey(fr.tileKeys)}`);
            if (adjDeerIds.length > 0) {
              bearDeerConsumers.push({
                id: region.id,
                canonicalKey: cKey,
                size: region.tileKeys.length,
                maxPredators: Infinity,
                preySourceIds: adjDeerIds,
              });
            }
            const adjBeaverIds = adjRiverKeys
              .filter((rk) => (tileAnimals.get(rk)?.beavers ?? 0) > 0)
              .map((rk) => `river:${rk}`);
            if (adjBeaverIds.length > 0) {
              bearBeaverConsumers.push({
                id: region.id,
                canonicalKey: cKey,
                size: region.tileKeys.length,
                maxPredators: Infinity,
                preySourceIds: adjBeaverIds,
              });
            }
          }
        }
      } else if (region.biome === 'ancient_forest') {
        if (!touchesUrban && region.tileKeys.length >= 5) {
          const adjMountainArea = this.countConnectedAdjacentArea(adjKeys, ['mountain']);
          if (adjMountainArea >= 2) {
            const preyIds: string[] = [];
            const unifiedForest = tileToForestRegion.get(region.tileKeys[0]);
            if (unifiedForest && (unifiedForest.animals.deer ?? 0) > 0) {
              preyIds.push(`deer:forest:${canonicalRegionKey(unifiedForest.tileKeys)}`);
            }
            for (const gr of getAdjacentRegionsByBiome(region, 'grassland')) {
              if ((gr.animals.rabbits ?? 0) > 0) {
                preyIds.push(`rabbit:grass:${canonicalRegionKey(gr.tileKeys)}`);
              }
            }
            const maxLynx = Math.floor(region.tileKeys.length / 5);
            if (preyIds.length > 0 && maxLynx > 0) {
              ancientRegionsById.set(region.id, region);
              lynxConsumers.push({
                id: region.id,
                canonicalKey: canonicalRegionKey(region.tileKeys),
                size: region.tileKeys.length,
                maxPredators: maxLynx,
                preySourceIds: preyIds,
              });
            }
          }
        }
      }
    }

    const bearDeerAlloc = allocateSharedPrey(deerSources, bearDeerConsumers, 3);
    const bearBeaverAlloc = allocateSharedPrey(beaverSources, bearBeaverConsumers, 2);
    for (const [regionId, region] of mountainRegionsById.entries()) {
      const bears =
        (bearDeerAlloc.predatorsByConsumer.get(regionId) ?? 0) +
        (bearBeaverAlloc.predatorsByConsumer.get(regionId) ?? 0);
      if (bears > 0) {
        distributeRegionAnimals(region, 'bears', bears);
      }
    }

    const lynxAlloc = allocateSharedPrey(lynxPreySources, lynxConsumers, 2);
    for (const [regionId, region] of ancientRegionsById.entries()) {
      const lynx = lynxAlloc.predatorsByConsumer.get(regionId) ?? 0;
      if (lynx > 0) {
        distributeRegionAnimals(region, 'lynx', lynx);
      }
    }

    // PASS 3: Enforce super-linear animal carrying capacity per connected biome region
    // Merge sub-region species (e.g. Lynx on ancient_forest, Beavers on river) into their unified forest/water regions
    for (const region of regions) {
      if (isForestLike(region.biome)) {
        const fRegion = tileToForestRegion.get(region.tileKeys[0]);
        if (fRegion && fRegion !== region) {
          for (const s of ALL_SPECIES) {
            const c = region.animals[s] ?? 0;
            if (c > 0) {
              fRegion.animals[s] = (fRegion.animals[s] ?? 0) + c;
            }
          }
          region.animals = {};
        }
      } else if (isWaterLike(region.biome)) {
        const wRegion = tileToWaterRegion.get(region.tileKeys[0]);
        if (wRegion && wRegion !== region) {
          for (const s of ALL_SPECIES) {
            const c = region.animals[s] ?? 0;
            if (c > 0) {
              wRegion.animals[s] = (wRegion.animals[s] ?? 0) + c;
            }
          }
          region.animals = {};
        }
      }
    }

    const finalizeCapacityRegion = (capRegion: RegionInfo) => {
      const res = capSpeciesCounts(capRegion.animals, capRegion.capacity);
      capRegion.uncappedTotal = Math.max(capRegion.uncappedTotal, res.uncappedTotal);
      capRegion.totalAnimals = res.cappedTotal;
      capRegion.animals = res.capped;
      if (res.uncappedTotal > capRegion.capacity) {
        rebuildRegionTileAnimals(capRegion);
      }
    };

    for (const region of regions) {
      if (!isForestLike(region.biome) && !isWaterLike(region.biome)) {
        finalizeCapacityRegion(region);
      }
    }
    for (const fRegion of forestRegions) {
      finalizeCapacityRegion(fRegion);
    }
    for (const wRegion of waterRegions) {
      finalizeCapacityRegion(wRegion);
    }

    // Tally species totals from per-tile counts (single source of truth across all regions)
    const speciesTotals = {} as Record<SpeciesId, number>;
    for (const s of ALL_SPECIES) speciesTotals[s] = 0;
    let totalAnimals = 0;
    for (const map of tileAnimals.values()) {
      for (const s of ALL_SPECIES) {
        const c = map[s] ?? 0;
        speciesTotals[s] += c;
        totalAnimals += c;
      }
    }

    return {
      regions,
      tileToRegion,
      forestRegions,
      tileToForestRegion,
      waterRegions,
      tileToWaterRegion,
      tileAnimals,
      speciesTotals,
      totalAnimals,
    };
  }

  public getTooltipData(key: string): TileTooltipData | null {
    const tile = this.tiles.get(key);
    if (!tile) return null;
    const region = this.snapshot.tileToRegion.get(key);
    if (!region) return null;
    const forestRegion = isForestLike(tile.biome)
      ? this.snapshot.tileToForestRegion.get(key) ?? region
      : null;
    const waterRegion = isWaterLike(tile.biome)
      ? this.snapshot.tileToWaterRegion.get(key) ?? region
      : null;

    const primaryRegion =
      isForestLike(tile.biome) && forestRegion
        ? forestRegion
        : isWaterLike(tile.biome) && waterRegion
          ? waterRegion
          : region;

    const animals: Array<{ species: SpeciesId; count: number }> = [];
    for (const s of ALL_SPECIES) {
      const c = primaryRegion.animals[s] ?? 0;
      if (c > 0) animals.push({ species: s, count: c });
    }

    const collectAdjKeys = (r: RegionInfo): Set<string> => {
      const rSet = new Set(r.tileKeys);
      const out = new Set<string>();
      for (const tk of r.tileKeys) {
        for (const nk of this.grid.getNeighborIds(tk)) {
          if (!rSet.has(nk) && this.tiles.has(nk)) out.add(nk);
        }
      }
      return out;
    };

    const missing: string[] = [];
    if (primaryRegion.uncappedTotal > primaryRegion.capacity) {
      missing.push(
        `Capacity full (${primaryRegion.totalAnimals}/${primaryRegion.capacity}) — expand region to raise limit`
      );
    }
    const adjKeys = collectAdjKeys(primaryRegion);

    let touchesUrban = false;
    for (const ak of adjKeys) {
      if (this.tiles.get(ak)!.biome === 'urban') touchesUrban = true;
    }

    const appendForestMissing = (fRegion: RegionInfo) => {
      const fAdjKeys = collectAdjKeys(fRegion);
      let fTouchesUrban = false;
      let hasWaterOrRiver = false;
      let adjRabbits = 0;
      const seenGrass = new Set<string>();
      for (const ak of fAdjKeys) {
        const nt = this.tiles.get(ak)!;
        if (nt.biome === 'urban') fTouchesUrban = true;
        if (tileIsWaterLike(nt)) hasWaterOrRiver = true;
        if (nt.biome === 'grassland') {
          const gr = this.snapshot.tileToRegion.get(ak);
          if (gr && !seenGrass.has(gr.id)) {
            seenGrass.add(gr.id);
            adjRabbits += gr.animals.rabbits ?? 0;
          }
        }
      }
      const wildForestCount = fRegion.tileKeys.filter((tk) => !this.isAdjacentToUrban(tk)).length;
      if (wildForestCount < 4) {
        const townNote =
          wildForestCount < fRegion.tileKeys.length ? ' (Town-adj. tiles suppressed)' : '';
        missing.push(`Deer: Add ${4 - wildForestCount} more wild Forest tile(s)${townNote}`);
      }
      if ((fRegion.animals.foxes ?? 0) === 0) {
        if (fTouchesUrban && adjRabbits >= 2) {
          missing.push('Foxes: Adj. Towns/Rabbits already sustaining Foxes in another Forest');
        } else if (fTouchesUrban) {
          missing.push('Foxes: Adj. Town already sustaining a Fox in another Forest');
        } else if (adjRabbits >= 2) {
          missing.push('Foxes: Adj. Rabbits already sustaining Foxes in another Forest');
        } else {
          missing.push('Foxes: Border Town (+1/Town) or Grassland with 2+ Rabbits');
        }
      }
      if (fTouchesUrban) {
        missing.push('Wolves: Blocked by Urban Settlement');
      } else if (!hasWaterOrRiver || adjRabbits < 4) {
        const parts: string[] = [];
        if (!hasWaterOrRiver) parts.push('Lake/River');
        if (adjRabbits < 4) parts.push(`${4 - adjRabbits} more adj. Rabbits`);
        missing.push(`Wolves: Needs ${parts.join(' & ')}`);
      } else if ((fRegion.animals.wolves ?? 0) === 0) {
        missing.push('Wolves: Adj. Rabbits already sustaining Wolves in another Forest');
      }
    };

    const appendWaterMissing = (wRegion: RegionInfo) => {
      const wAdjKeys = collectAdjKeys(wRegion);
      const hasGrass = Array.from(wAdjKeys).some((ak) =>
        tileHasBiome(this.tiles.get(ak), 'grassland')
      );
      if (!hasGrass) {
        missing.push('Ducks: Border at least 1 Grassland');
      } else if (wRegion.tileKeys.length < 2) {
        missing.push('Ducks: Expand to 2+ Lake/River tiles (1 per 2 tiles)');
      }
      if (this.isAdjacentToUrban(tile.key)) {
        missing.push('Herons: Suppressed by adjacent Town');
      } else {
        const hasFrogMarsh = this.grid.getNeighborIds(tile.key).some((nk) => {
          const nt = this.tiles.get(nk);
          return nt?.biome === 'marsh' && (this.snapshot.tileToRegion.get(nk)?.animals.frogs ?? 0) > 0;
        });
        if (!hasFrogMarsh) {
          missing.push('Herons: Border a Marsh with Frogs');
        } else if ((this.snapshot.tileAnimals.get(tile.key)?.herons ?? 0) === 0) {
          missing.push('Herons: Adj. Frogs already sustaining Herons on other water tiles');
        }
      }
    };

    if (tile.biome === 'grassland') {
      let waterLike = 0;
      let urbanCount = 0;
      for (const ak of adjKeys) {
        const nt = this.tiles.get(ak)!;
        if (tileIsWaterLike(nt)) waterLike++;
        if (nt.biome === 'urban') urbanCount++;
      }
      if (waterLike === 0 && urbanCount === 0) {
        missing.push('Rabbits: Connect to Lake/River (+2) or Town (+1)');
      } else if ((region.animals.rabbits ?? 0) === 0) {
        missing.push('Rabbits: Adj. Water/Town already sustaining Rabbits in another Grassland');
      }
      const adjWaterOrMarshDirect = this.countAdjacentBiomes(tile.key, ['water', 'river', 'marsh']);
      missing.push(`Transform: +Mountain → Highland; ${adjWaterOrMarshDirect}/3 direct Water/Marsh → Marsh`);
    } else if (tile.biome === 'forest' && forestRegion) {
      appendForestMissing(forestRegion);
    } else if (tile.biome === 'water' && waterRegion) {
      appendWaterMissing(waterRegion);
      missing.push('Transform: +Mountain & Lake → River (flows downstream)');
    } else if (tile.biome === 'river' && waterRegion) {
      if (this.isAdjacentToUrban(tile.key)) {
        missing.push('Beavers: Suppressed by adjacent Town');
      } else {
        const adjForest = this.countAdjacentBiomes(tile.key, ['forest', 'ancient_forest']);
        const adjGrass = this.countAdjacentBiomes(tile.key, ['grassland']);
        if (adjForest === 0 || adjGrass === 0) {
          const need: string[] = [];
          if (adjForest === 0) need.push('Forest');
          if (adjGrass === 0) need.push('Grassland');
          missing.push(`Beavers: Border ${need.join(' & ')}`);
        }
      }
      appendWaterMissing(waterRegion);
    } else if (tile.biome === 'marsh') {
      const waterArea = this.countConnectedAdjacentArea(adjKeys, ['water', 'river']);
      const wildMarsh = region.tileKeys.filter((tk) => !this.isAdjacentToUrban(tk)).length;
      if (this.isAdjacentToUrban(tile.key)) {
        missing.push('Frogs: Suppressed on Town-adjacent Marsh tiles');
      } else if (waterArea < 2) {
        missing.push(`Frogs: Border a Lake/River area of 2+ tiles (${waterArea}/2)`);
      } else if (wildMarsh === 0) {
        missing.push('Frogs: All Marsh tiles suppressed by adjacent Towns');
      }
    } else if (tile.biome === 'highland') {
      const forestArea = this.countConnectedAdjacentArea(adjKeys, ['forest', 'ancient_forest']);
      const wildHighland = region.tileKeys.filter((tk) => !this.isAdjacentToUrban(tk)).length;
      if (forestArea < 3) {
        missing.push(`Badgers: Border a Forest area of 3+ tiles (${forestArea}/3)`);
      } else if (wildHighland < 2) {
        const townNote = wildHighland < region.tileKeys.length ? ' (Town-adj. suppressed)' : '';
        missing.push(`Badgers: Need 2+ wild Highland tiles (${wildHighland}/2)${townNote}`);
      }
    } else if (tile.biome === 'mountain') {
      if (touchesUrban) {
        missing.push('Bears & Eagles: Blocked by nearby Urban Settlement');
      } else {
        if (region.tileKeys.length < 5) {
          missing.push(`Eagles: Grow Mountain area to 5+ tiles (${region.tileKeys.length}/5, 1 per 5 tiles)`);
        }
        const adjRiverKeys = Array.from(adjKeys).filter((ak) =>
          tileHasBiome(this.tiles.get(ak), 'river')
        );
        const adjRiver = adjRiverKeys.length > 0;
        const seenF = new Set<string>();
        let bigForest = false;
        let adjDeer = 0;
        for (const ak of adjKeys) {
          if (isForestLike(this.tiles.get(ak)!.biome)) {
            const fr = this.snapshot.tileToForestRegion.get(ak);
            if (fr && !seenF.has(fr.id)) {
              seenF.add(fr.id);
              if (fr.tileKeys.length >= 3) bigForest = true;
              adjDeer += fr.animals.deer ?? 0;
            }
          }
        }
        let adjBeavers = 0;
        for (const rk of adjRiverKeys) {
          adjBeavers += this.snapshot.tileAnimals.get(rk)?.beavers ?? 0;
        }
        if ((region.animals.bears ?? 0) === 0) {
          const need: string[] = [];
          if (!bigForest) need.push('3+ Forest area');
          if (!adjRiver) need.push('River');
          if (need.length > 0) {
            missing.push(`Bears: Needs ${need.join(' + ')}`);
          } else if (adjDeer < 3 && adjBeavers < 2) {
            missing.push('Bears: Needs 3 Deer or 2 Beavers');
          } else {
            missing.push('Bears: Adj. Deer/Beavers already sustaining Bears in another Mountain');
          }
        }
      }
    } else if (tile.biome === 'ancient_forest') {
      if (touchesUrban) {
        missing.push('Lynx: Blocked by nearby Urban Settlement');
      } else {
        const need: string[] = [];
        if (region.tileKeys.length < 5) {
          need.push(`${5 - region.tileKeys.length} more Ancient Forest(s) (${region.tileKeys.length}/5)`);
        }
        const adjMountainArea = this.countConnectedAdjacentArea(adjKeys, ['mountain']);
        if (adjMountainArea < 2) need.push(`2+ Mountain area (${adjMountainArea}/2)`);
        if (need.length > 0) {
          missing.push(`Lynx: Needs ${need.join(' & ')}`);
        } else if ((primaryRegion.animals.lynx ?? 0) === 0) {
          const availableDeer = forestRegion?.animals.deer ?? 0;
          let adjRabbits = 0;
          const seenG = new Set<string>();
          for (const ak of collectAdjKeys(region)) {
            if (this.tiles.get(ak)?.biome === 'grassland') {
              const gr = this.snapshot.tileToRegion.get(ak);
              if (gr && !seenG.has(gr.id)) {
                seenG.add(gr.id);
                adjRabbits += gr.animals.rabbits ?? 0;
              }
            }
          }
          if (availableDeer + adjRabbits >= 2) {
            missing.push('Lynx: Shared Deer/Rabbits already sustaining Lynx in another Ancient Forest');
          } else {
            missing.push('Lynx: Needs 2+ Deer or adjacent Rabbits');
          }
        }
      }
      if (forestRegion) {
        appendForestMissing(forestRegion);
      }
    } else if (tile.biome === 'urban') {
      missing.push('Hub: +1 Songbird/adj. Town, boosts Rabbits & Foxes; suppresses wilderness & Apex species');
    }

    const biomeLabel =
      tile.biome === 'urban' ? getTownLabel(tile.originBiome) : BIOME_META[tile.biome].label;

    const apexBanned =
      touchesUrban && (isForestLike(tile.biome) || tile.biome === 'mountain');
    const townBoostAmount = primaryRegion.townBoost ?? 0;
    const townBoosted = townBoostAmount > 0 && primaryRegion.totalAnimals > 0;

    return {
      key,
      biome: tile.biome,
      biomeLabel,
      regionSize: primaryRegion.tileKeys.length,
      regionAnimalCount: primaryRegion.totalAnimals,
      regionCapacity: primaryRegion.capacity,
      regionUncappedCount: primaryRegion.uncappedTotal,
      apexBanned,
      townBoosted,
      townBoostAmount,
      animals,
      missingRequirements: missing.slice(0, 3),
    };
  }
}
