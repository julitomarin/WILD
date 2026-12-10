export type BaseBiome = 'grassland' | 'forest' | 'water' | 'mountain';

export type TownPlaceableBiome =
  | 'town_grassland'
  | 'town_mountain'
  | 'town_water'
  | 'town_forest';

export type PlaceableBiome = BaseBiome | 'urban' | TownPlaceableBiome;

export type Biome =
  | BaseBiome
  | 'highland'
  | 'urban'
  | 'marsh'
  | 'river'
  | 'ancient_forest';

export type SpeciesId =
  | 'rabbits'
  | 'frogs'
  | 'deer'
  | 'ducks'
  | 'beavers'
  | 'badgers'
  | 'herons'
  | 'foxes'
  | 'wolves'
  | 'bears'
  | 'eagles'
  | 'lynx'
  | 'songbirds';

export type TownVariant = 'grassland' | 'forest' | 'water' | 'mountain' | 'marsh';

export function isTownPlaceable(tile: PlaceableBiome | null | undefined): boolean {
  return (
    tile === 'urban' ||
    tile === 'town_grassland' ||
    tile === 'town_mountain' ||
    tile === 'town_water' ||
    tile === 'town_forest'
  );
}

export function resolvePlaceableTile(tile: PlaceableBiome): {
  biome: Biome;
  originBiome?: Biome;
} {
  switch (tile) {
    case 'town_grassland':
    case 'urban':
      return { biome: 'urban', originBiome: 'grassland' };
    case 'town_mountain':
      return { biome: 'urban', originBiome: 'mountain' };
    case 'town_water':
      return { biome: 'urban', originBiome: 'water' };
    case 'town_forest':
      return { biome: 'urban', originBiome: 'forest' };
    default:
      return { biome: tile };
  }
}

export function getTownVariant(originBiome?: Biome): TownVariant {
  switch (originBiome) {
    case 'forest':
    case 'ancient_forest':
      return 'forest';
    case 'water':
    case 'river':
      return 'water';
    case 'mountain':
    case 'highland':
      return 'mountain';
    case 'marsh':
      return 'marsh';
    case 'grassland':
    case 'urban':
    default:
      return 'grassland';
  }
}

export function getTownLabel(originBiome?: Biome): string {
  switch (originBiome) {
    case 'forest':
    case 'ancient_forest':
      return 'Forest Town';
    case 'water':
      return 'Lake Town';
    case 'river':
      return 'Riverfront Town';
    case 'mountain':
      return 'Mountain Town';
    case 'highland':
      return 'Highland Town';
    case 'marsh':
      return 'Marsh Town';
    case 'grassland':
    default:
      return 'Grass Town';
  }
}

export interface PlacedTile {
  key: string;
  biome: Biome;
  originBiome?: Biome;
  undisturbedTurns: number;
  frozenUndisturbed: boolean;
  placedTurn: number;
}

export interface RegionInfo {
  id: string;
  biome: Biome;
  tileKeys: string[];
  animals: Partial<Record<SpeciesId, number>>;
  capacity: number;
  totalAnimals: number;
  uncappedTotal: number;
  townBoost?: number;
}

export interface TileTooltipData {
  key: string;
  biome: Biome;
  biomeLabel: string;
  regionSize: number;
  regionAnimalCount: number;
  regionCapacity: number;
  regionUncappedCount: number;
  apexBanned: boolean;
  townBoosted: boolean;
  townBoostAmount: number;
  undisturbedTurns?: number;
  frozenUndisturbed?: boolean;
  animals: Array<{ species: SpeciesId; count: number }>;
  missingRequirements: string[];
}

export const REGION_CAPACITY_BASE = 5;
export const REGION_CAPACITY_EXPONENT = 1.31;

/**
 * Super-linear animal carrying capacity for a connected biome region of N tiles.
 * Scales polynomially (~5 * N^1.31): 1 tile -> 5, 3 tiles -> 21, 5 tiles -> 41, 10 tiles -> 102.
 */
export function getRegionAnimalCapacity(tileCount: number): number {
  if (tileCount <= 0) return 0;
  return Math.round(REGION_CAPACITY_BASE * Math.pow(tileCount, REGION_CAPACITY_EXPONENT));
}

export const ANCIENT_FOREST_TURNS = 20;

export const TOWN_UNIQUE_NEIGHBOR_BONUS = 0.02;
export const TOWN_ADJACENT_BONUS = 0.12;
export const TOWN_MAX_CHANCE = 0.75;

export const POPULATION_MILESTONES: ReadonlyArray<{
  threshold: number;
  bonusTiles: number;
}> = [
  { threshold: 15, bonusTiles: 2 },
  { threshold: 30, bonusTiles: 2 },
  { threshold: 50, bonusTiles: 2 },
  { threshold: 75, bonusTiles: 3 },
  { threshold: 100, bonusTiles: 3 },
  { threshold: 140, bonusTiles: 3 },
  { threshold: 180, bonusTiles: 3 },
];

export const POPULATION_MILESTONE_REPEAT_STEP = 50;
export const POPULATION_MILESTONE_REPEAT_BONUS = 3;

export interface PlacementPreviewData {
  cellId: string;
  baseBiome: PlaceableBiome;
  resultingBiome: Biome;
  resultingOriginBiome?: Biome;
  selfTransform: { from: Biome; to: Biome } | null;
  neighborTransforms: Array<{ key: string; from: Biome; to: Biome }>;
  animalChanges: Array<{ species: SpeciesId; delta: number; newTotal: number }>;
  totalScoreDelta: number;
  newSpecies: SpeciesId[];
  newMilestones: Array<{ title: string; bonusTiles: number }>;
  resultingRegionSize: number;
  townChancePercent: number;
  townUniqueNeighborTypes: number;
  townAdjacentCount: number;
}

export interface MilestoneEvent {
  id: string;
  title: string;
  bonusTiles: number;
}

export interface RegionPopulationDelta {
  regionId: string;
  biome: Biome;
  tileKeys: string[];
  delta: number;
}

export interface PlacementResult {
  placedKey: string;
  transformedKeys: Array<{ key: string; from: Biome; to: Biome }>;
  newAnimals: Array<{ species: SpeciesId; delta: number; tileKeys: string[] }>;
  regionPopulationDeltas: RegionPopulationDelta[];
  milestones: MilestoneEvent[];
  totalScore: number;
  remainingDeck: number;
  activeTile: PlaceableBiome | null;
  gameOver: boolean;
}

export interface EcosystemSnapshot {
  regions: RegionInfo[];
  tileToRegion: Map<string, RegionInfo>;
  forestRegions: RegionInfo[];
  tileToForestRegion: Map<string, RegionInfo>;
  waterRegions: RegionInfo[];
  tileToWaterRegion: Map<string, RegionInfo>;
  tileAnimals: Map<string, Partial<Record<SpeciesId, number>>>;
  speciesTotals: Record<SpeciesId, number>;
  totalAnimals: number;
}

export interface TurnHistoryPoint {
  turn: number;
  totalAnimals: number;
  speciesCounts: Record<SpeciesId, number>;
  newDiscoveries: SpeciesId[];
}

export type ScreenState = 'title' | 'playing' | 'gameover';

export type GameMode = 'standard' | 'endless' | 'troubleshooting';

export const BASE_BIOMES: ReadonlyArray<BaseBiome> = ['grassland', 'forest', 'water', 'mountain'];
export const TROUBLESHOOTING_BIOMES: ReadonlyArray<PlaceableBiome> = [
  'grassland',
  'forest',
  'water',
  'mountain',
  'town_grassland',
  'town_mountain',
  'town_water',
  'town_forest',
];

export interface GameHandle {
  state: {
    screen: ScreenState;
    mode: GameMode;
    score: number;
    deckRemaining: number;
    activeTile: PlaceableBiome | null;
    tilesPlaced: number;
    turn: number;
    speciesCounts: Record<SpeciesId, number>;
    discoveredSpecies: SpeciesId[];
    historyLength: number;
    validSlotsCount: number;
    zoom: number;
    panOffset: { x: number; z: number };
    isPanned: boolean;
    cameraYaw?: number;
    gameOverModalOpen?: boolean;
    season?: string;
    seasonPhase?: number;
    audio?: {
      muted: boolean;
      zoomGain: number;
      waterTileCount: number;
      urbanTileCount: number;
      activeSpeciesCount: number;
      hoveredTileKey: string | null;
    };
  };
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  start(mode?: GameMode): void;
  restart(mode?: GameMode): void;
  setMode(mode: GameMode): void;
  endRun?(): void;
  setActiveTile(biome: PlaceableBiome): void;
  placeAt(cellId: string): PlacementResult | null;
  previewAt(cellId: string): PlacementPreviewData | null;
  getValidSlots(): string[];
  setZoom(zoom: number): void;
  panBy(dx: number, dz: number): void;
  rotateBy?(radians: number): void;
  setYaw?(radians: number): void;
  resetView(): void;
  setSeasonPhase?(phase: number): void;
  debugSetTile?(cellId: string, biome: Biome, originBiome?: Biome): void;
}

declare global {
  interface Window {
    game?: GameHandle;
    pillowfort?: {
      storage?: unknown;
      gamepad?: unknown;
      multiplayer?: unknown;
    };
  }
}

export const BIOME_META: Record<
  Biome,
  { label: string; emoji: string; color: string; hint: string }
> = {
  grassland: {
    label: 'Grassland',
    emoji: '🌿',
    color: '#88bc64',
    hint: 'Touches Mountain → Highland, 3+ direct Water/Marsh → Marsh. Any tile: 2%/unique neighbor biome + 12%/adj. Town.',
  },
  forest: {
    label: 'Forest',
    emoji: '🌲',
    color: '#467a48',
    hint: 'Group 4+ wild tiles for Deer, or leave undisturbed 20 turns for Ancient Forest. Towns boost Foxes.',
  },
  water: {
    label: 'Lake',
    emoji: '💧',
    color: '#4697bd',
    hint: 'Mountain + Lake → River (flows downstream, still counts as Lake). Border Grassland for Ducks; Herons avoid Towns.',
  },
  mountain: {
    label: 'Mountain',
    emoji: '⛰️',
    color: '#8d8c8a',
    hint: 'Turns Grassland → Highland, Lake → River, or 5+ Mountain range (no Town) for Eagles.',
  },
  highland: {
    label: 'Highland',
    emoji: '🪨',
    color: '#919a64',
    hint: 'Rocky hills. Border a 3+ Forest area (away from Towns) to attract Badgers.',
  },
  urban: {
    label: 'Urban Settlement',
    emoji: '🏡',
    color: '#d99a6c',
    hint: 'Hosts 2 Songbirds (+1/adj. Town) and boosts Rabbits & Foxes, but suppresses wilderness & Apex species.',
  },
  marsh: {
    label: 'Marsh',
    emoji: '🌾',
    color: '#6b8f68',
    hint: 'Reeds and pools. Border a 2+ Lake/River area (away from Towns) for Frogs.',
  },
  river: {
    label: 'River',
    emoji: '🌊',
    color: '#4596bd',
    hint: 'Counts as Lake/Water for all rules. Border Forest + Grassland (no adj. Town) for Beavers.',
  },
  ancient_forest: {
    label: 'Ancient Forest',
    emoji: '✨',
    color: '#2e6f5e',
    hint: 'Counts as Forest for all rules. Group 5+ bordering a 2+ Mountain area (no Town) for Lynx (1 per 5 tiles).',
  },
};

const TOWN_PLACEABLE_META: Record<
  TownPlaceableBiome,
  { label: string; emoji: string; color: string; hint: string }
> = {
  town_grassland: {
    label: 'Grass Town',
    emoji: '🏡',
    color: '#d99a6c',
    hint: 'Classic cottages on Grassland. Counts as Grassland & Town for adjacencies; hosts Songbirds and boosts Rabbits & Foxes.',
  },
  town_mountain: {
    label: 'Mountain Town',
    emoji: '🏡',
    color: '#a39d94',
    hint: 'Stone chalets on Mountain. Counts as Mountain & Town for adjacencies (triggers Highland on adj. Grassland & River on adj. Lake).',
  },
  town_water: {
    label: 'Lake Town',
    emoji: '🏡',
    color: '#5ca4c0',
    hint: 'Waterfront dock cottages on Lake. Counts as Lake/Water & Town for adjacencies (boosts Rabbits, feeds Marshes & Rivers).',
  },
  town_forest: {
    label: 'Forest Town',
    emoji: '🏡',
    color: '#5b8554',
    hint: 'Timber cabins in Forest. Counts as Forest & Town for adjacencies (counts toward Forest area for Badgers & Beavers).',
  },
};

export function getPlaceableMeta(tile: PlaceableBiome): {
  label: string;
  emoji: string;
  color: string;
  hint: string;
} {
  if (tile === 'urban') return TOWN_PLACEABLE_META.town_grassland;
  if (tile in TOWN_PLACEABLE_META) {
    return TOWN_PLACEABLE_META[tile as TownPlaceableBiome];
  }
  return BIOME_META[tile as BaseBiome];
}

export const SPECIES_META: Record<
  SpeciesId,
  {
    label: string;
    emoji: string;
    role: 'Prey' | 'Wildlife' | 'Predator' | 'Apex Predator';
    habitat: Biome;
    chartColor: string;
  }
> = {
  rabbits: { label: 'Rabbits', emoji: '🐇', role: 'Prey', habitat: 'grassland', chartColor: '#8fb86a' },
  frogs: { label: 'Frogs', emoji: '🐸', role: 'Prey', habitat: 'marsh', chartColor: '#5f9a8c' },
  deer: { label: 'Deer', emoji: '🦌', role: 'Prey', habitat: 'forest', chartColor: '#488247' },
  ducks: { label: 'Ducks', emoji: '🦆', role: 'Wildlife', habitat: 'water', chartColor: '#3b78b0' },
  beavers: { label: 'Beavers', emoji: '🦫', role: 'Wildlife', habitat: 'river', chartColor: '#69bce0' },
  badgers: { label: 'Badgers', emoji: '🦡', role: 'Wildlife', habitat: 'highland', chartColor: '#a8a69e' },
  herons: { label: 'Herons', emoji: '🦢', role: 'Wildlife', habitat: 'water', chartColor: '#244f7c' },
  foxes: { label: 'Foxes', emoji: '🦊', role: 'Predator', habitat: 'forest', chartColor: '#d4743b' },
  wolves: { label: 'Wolves', emoji: '🐺', role: 'Apex Predator', habitat: 'forest', chartColor: '#5d6b7a' },
  bears: { label: 'Bears', emoji: '🐻', role: 'Apex Predator', habitat: 'mountain', chartColor: '#7c5842' },
  eagles: { label: 'Eagles', emoji: '🦅', role: 'Apex Predator', habitat: 'mountain', chartColor: '#8f7d6e' },
  lynx: { label: 'Lynx', emoji: '🐆', role: 'Apex Predator', habitat: 'ancient_forest', chartColor: '#d9a432' },
  songbirds: { label: 'Songbirds', emoji: '🐦', role: 'Wildlife', habitat: 'urban', chartColor: '#d87a80' },
};

export const ALL_SPECIES: SpeciesId[] = [
  'rabbits',
  'frogs',
  'deer',
  'ducks',
  'beavers',
  'badgers',
  'herons',
  'foxes',
  'wolves',
  'bears',
  'eagles',
  'lynx',
  'songbirds',
];
