import {
  ALL_SPECIES,
  ANCIENT_FOREST_TURNS,
  BIOME_META,
  Biome,
  GameMode,
  MilestoneEvent,
  POPULATION_MILESTONES,
  POPULATION_MILESTONE_REPEAT_BONUS,
  POPULATION_MILESTONE_REPEAT_STEP,
  PlaceableBiome,
  PlacementPreviewData,
  SPECIES_META,
  SpeciesId,
  TOWN_ADJACENT_BONUS,
  TOWN_MAX_CHANCE,
  TOWN_UNIQUE_NEIGHBOR_BONUS,
  TileTooltipData,
  TurnHistoryPoint,
  getPlaceableMeta,
  getTownLabel,
  isTownPlaceable,
  resolvePlaceableTile,
} from './types';
import { renderHabitatDiagramHtml } from './diagrams';
import { PopulationChart } from './summaryChart';

type GuideTab = 'transformations' | 'animals' | 'milestones';

const TOWN_UNIQUE_PCT = Math.round(TOWN_UNIQUE_NEIGHBOR_BONUS * 100);
const TOWN_ADJ_PCT = Math.round(TOWN_ADJACENT_BONUS * 100);
const TOWN_MAX_PCT = Math.round(TOWN_MAX_CHANCE * 100);

const TRANSFORMATION_CARDS = [
  {
    title: '🪨 Highland',
    tag: 'from Grassland',
    body: 'Grassland adjacent to a Mountain transforms into rocky Highland hills.',
  },
  {
    title: '🏡 Urban Settlement (Town)',
    tag: 'Any Tile · Chance',
    body: `ANY newly placed tile (Grassland, Forest, Lake, or Mountain) has a ${TOWN_UNIQUE_PCT}% chance per unique biome type among its immediate neighbors, plus +${TOWN_ADJ_PCT}% per adjacent existing Town (up to ${TOWN_MAX_PCT}%), naturally growing urban clusters at diverse crossroads. Towns still count as their underlying tile type for adjacencies.`,
  },
  {
    title: '🌾 Marsh',
    tag: 'from Grassland',
    body: 'Grassland with 0 adjacent Mountains and in direct contact with 3+ individual Lake, River, or Marsh tiles becomes a Marsh.',
  },
  {
    title: '🌊 River',
    tag: 'from Lake',
    body: 'Water tiles are Lakes by default. A Lake adjacent to >= 1 Mountain AND >= 1 other Lake/River becomes a River, and all connected Lakes downstream also become Rivers. Rivers still count as Lakes/Water for all requirements.',
  },
  {
    title: '✨ Ancient Forest',
    tag: 'from Forest',
    body: `A Forest left ${ANCIENT_FOREST_TURNS} turns without any new adjacent tile (and 0 adjacent Urban Settlements) transforms into a glowing Ancient Forest. Ancient Forests still count as Forests for all requirements.`,
  },
];

function renderSpeciesIcon(species: SpeciesId, size: 'sm' | 'md' | 'lg' = 'md'): string {
  const meta = SPECIES_META[species];
  const habitatLabel = BIOME_META[meta.habitat].label;
  const sizeClass = size === 'md' ? '' : ` ${size}`;
  return `<span class="species-icon${sizeClass} habitat-${meta.habitat}" title="${habitatLabel} habitat" aria-hidden="true">${meta.emoji}</span>`;
}

const ANIMAL_CARDS: Array<{ speciesId: SpeciesId; tag: string; tagClass: string; body: string }> = [
  {
    speciesId: 'rabbits',
    tag: 'Prey · Urban-Adapted',
    tagClass: 'prey',
    body: 'Grassland region connected to Lakes/Rivers and/or Towns. Pop = 2 per connected Lake/River + 1 per adjacent Town (each Water or Town tile\'s budget is shared across bordering Grasslands).',
  },
  {
    speciesId: 'frogs',
    tag: 'Prey · Wilderness',
    tagClass: 'prey',
    body: 'Marsh region bordering a connected Lake/River area of 2+ tiles. Pop = 2 Frogs per wild Marsh tile (tiles directly adjacent to a Town are suppressed).',
  },
  {
    speciesId: 'deer',
    tag: 'Prey · Wilderness',
    tagClass: 'prey',
    body: 'Continuous Forest area (including Ancient Forest) with 4+ wild tiles. Pop = 1 Deer per 2 wild Forest tiles (Town-adjacent tiles do not count).',
  },
  {
    speciesId: 'ducks',
    tag: 'Wildlife',
    tagClass: '',
    body: 'Continuous Lake/River area adjacent to >= 1 Grassland. Pop = 1 Duck per 2 Lake/River tiles. Tolerates nearby Towns.',
  },
  {
    speciesId: 'beavers',
    tag: 'Wildlife · Wilderness',
    tagClass: '',
    body: 'River tile adjacent to >= 1 Forest (or Ancient Forest) and >= 1 Grassland, with 0 adjacent Towns. Pop = 1 Beaver per qualifying tile.',
  },
  {
    speciesId: 'badgers',
    tag: 'Wildlife · Wilderness',
    tagClass: '',
    body: 'Continuous Highland area bordering a connected Forest area of 3+ tiles. Pop = 1 Badger per 2 wild Highland tiles (Town-adjacent tiles do not count).',
  },
  {
    speciesId: 'herons',
    tag: 'Wildlife · Wilderness',
    tagClass: '',
    body: 'Lake or River tile adjacent to a Marsh containing Frogs, with 0 adjacent Towns. Pop = 1 Heron per qualifying tile (up to 1 per shared Frog).',
  },
  {
    speciesId: 'foxes',
    tag: 'Predator · Urban-Adapted',
    tagClass: '',
    body: 'Forest region (including Ancient Forest) adjacent to Towns and/or Grasslands with Rabbits. Pop = +1 Fox per adjacent Town + 1 Fox per 2 adjacent Rabbits (both shared across bordering Forests).',
  },
  {
    speciesId: 'wolves',
    tag: 'Apex Predator',
    tagClass: 'apex',
    body: 'Forest region (including Ancient Forest) adjacent to >= 1 Lake/River AND Grassland with Rabbits. Strict ratio: 4 Rabbits per 1 Wolf (shared across bordering Forests). Blocked by Towns.',
  },
  {
    speciesId: 'bears',
    tag: 'Apex Predator',
    tagClass: 'apex',
    body: 'Mountain region adjacent to a 3+ Forest area (including Ancient Forest) AND a River. Strict ratio: 3 Deer in adj. Forest or 2 Beavers in adj. River per 1 Bear (shared across bordering Mountains). Blocked by Towns.',
  },
  {
    speciesId: 'eagles',
    tag: 'Apex Predator',
    tagClass: 'apex',
    body: 'Continuous Mountain range of 5+ tiles with no adjacent Town. Pop = 1 Eagle per 5 Mountain tiles.',
  },
  {
    speciesId: 'lynx',
    tag: 'Apex Predator',
    tagClass: 'apex',
    body: 'Continuous Ancient Forest area of 5+ tiles bordering a 2+ Mountain area (with 2+ shared Deer/Rabbits per Lynx and no adjacent Town). Pop = 1 Lynx per 5 Ancient Forest tiles.',
  },
  {
    speciesId: 'songbirds',
    tag: 'Wildlife · Urban-Adapted',
    tagClass: '',
    body: 'Every Town tile hosts 2 Songbirds, plus +1 bonus Songbird per adjacent Town tile (urban cluster hub!).',
  },
];

interface LegendEntry {
  name: string;
  badge: string;
  badgeClass?: string;
  req: string;
  biomes: Biome[];
}

const LEGEND_TRANSFORMATIONS: LegendEntry[] = [
  { name: '🪨 Highland', badge: 'Grassland', req: 'Adjacent to Mountain', biomes: ['grassland', 'mountain', 'highland'] },
  {
    name: '🏡 Town (Urban)',
    badge: 'Any Tile',
    badgeClass: 'prob',
    req: `${TOWN_UNIQUE_PCT}% per unique neighbor biome + ${TOWN_ADJ_PCT}% per adj. Town (max ${TOWN_MAX_PCT}%)`,
    biomes: ['grassland', 'forest', 'water', 'mountain', 'urban'],
  },
  { name: '🌾 Marsh', badge: 'Grassland', req: 'Direct contact with 3+ Lake, River, or Marsh tiles (no Mtn)', biomes: ['grassland', 'water', 'river', 'marsh'] },
  { name: '🌊 River', badge: 'Lake', req: 'Adj. Mountain & Lake/River; flows downstream · Counts as Lake/Water', biomes: ['water', 'mountain', 'river'] },
  { name: '✨ Ancient Forest', badge: 'Forest', req: `${ANCIENT_FOREST_TURNS} undisturbed turns (no adj. Town) · Counts as Forest`, biomes: ['forest', 'ancient_forest'] },
];

interface AnimalLegendEntry {
  speciesId: SpeciesId;
  badge: string;
  badgeClass?: string;
  biomes: Biome[];
}

const LEGEND_ANIMALS: AnimalLegendEntry[] = [
  { speciesId: 'rabbits', badge: 'Prey', badgeClass: 'prey', biomes: ['grassland'] },
  { speciesId: 'frogs', badge: 'Prey', badgeClass: 'prey', biomes: ['marsh'] },
  { speciesId: 'deer', badge: 'Prey', badgeClass: 'prey', biomes: ['forest', 'ancient_forest'] },
  { speciesId: 'ducks', badge: 'Wildlife', biomes: ['water', 'river'] },
  { speciesId: 'beavers', badge: 'Wildlife', biomes: ['river'] },
  { speciesId: 'badgers', badge: 'Wildlife', biomes: ['highland'] },
  { speciesId: 'herons', badge: 'Wildlife', biomes: ['water', 'river'] },
  { speciesId: 'songbirds', badge: 'Wildlife', biomes: ['urban'] },
  { speciesId: 'foxes', badge: 'Predator', biomes: ['forest', 'ancient_forest'] },
  { speciesId: 'wolves', badge: 'Apex', badgeClass: 'apex', biomes: ['forest', 'ancient_forest'] },
  { speciesId: 'bears', badge: 'Apex', badgeClass: 'apex', biomes: ['mountain'] },
  { speciesId: 'eagles', badge: 'Apex', badgeClass: 'apex', biomes: ['mountain'] },
  { speciesId: 'lynx', badge: 'Apex', badgeClass: 'apex', biomes: ['ancient_forest'] },
];

type LegendContext =
  | { mode: 'idle'; activeTile: PlaceableBiome | null }
  | { mode: 'tile'; data: TileTooltipData }
  | { mode: 'preview'; data: PlacementPreviewData };

export class UIManager {
  private deckPillEl = document.getElementById('hud-deck-pill')!;
  private deckIconEl = document.getElementById('hud-deck-icon')!;
  private deckLabelEl = document.getElementById('hud-deck-label')!;
  private deckEl = document.getElementById('hud-deck')!;
  private scoreEl = document.getElementById('hud-score')!;
  private speciesHudCountEl = document.getElementById('hud-species-count')!;
  private speciesToggleBtn = document.getElementById('btn-species-toggle')!;
  private wildlifePanel = document.getElementById('wildlife-panel')!;
  private wildlifeBadge = document.getElementById('wildlife-panel-badge')!;
  private wildlifeBody = document.getElementById('wildlife-body')!;
  private wildlifeCollapseBtn = document.getElementById('btn-wildlife-collapse')!;
  private wildlifeExpandBtn = document.getElementById('btn-wildlife-expand')!;
  private diagramPopoverEl = document.getElementById('habitat-diagram-popover')!;
  private zoomInBtn = document.getElementById('btn-zoom-in')!;
  private zoomOutBtn = document.getElementById('btn-zoom-out')!;
  private zoomResetBtn = document.getElementById('btn-zoom-reset')!;
  private rotateLeftBtn = document.getElementById('btn-rotate-left')!;
  private rotateRightBtn = document.getElementById('btn-rotate-right')!;
  private recenterBtn = document.getElementById('btn-recenter')!;
  private activeCardEl = document.getElementById('active-tile-card')!;
  private activeSwatchEl = document.getElementById('active-tile-swatch')!;
  private activeNameEl = document.getElementById('active-tile-name')!;
  private activeHintEl = document.getElementById('active-tile-hint')!;
  private tilePickerBarEl = document.getElementById('tile-picker-bar')!;
  private tilePickerHintEl = document.getElementById('tile-picker-hint')!;
  private tilePickerBtns: HTMLButtonElement[] = [];
  private postgameBarEl = document.getElementById('postgame-bar')!;
  private toastContainer = document.getElementById('toast-container')!;
  private worldPopLayer = document.getElementById('world-pop-layer')!;
  private tooltipEl = document.getElementById('tile-tooltip')!;
  private titleOverlay = document.getElementById('title-overlay')!;
  private titleStandardBtn = document.getElementById('btn-title-standard')!;
  private titleEndlessBtn = document.getElementById('btn-title-endless')!;
  private titleTroubleshootingBtn = document.getElementById('btn-title-troubleshooting')!;
  private modeBtn = document.getElementById('btn-mode')!;
  private endRunBtn = document.getElementById('btn-end-run')!;
  private modeModal = document.getElementById('mode-modal')!;
  private modeStandardCard = document.getElementById('btn-select-standard')!;
  private modeEndlessCard = document.getElementById('btn-select-endless')!;
  private modeTroubleshootingCard = document.getElementById('btn-select-troubleshooting')!;
  private modeStandardBadge = document.getElementById('mode-badge-standard')!;
  private modeEndlessBadge = document.getElementById('mode-badge-endless')!;
  private modeTroubleshootingBadge = document.getElementById('mode-badge-troubleshooting')!;
  private guideModal = document.getElementById('guide-modal')!;
  private guideContent = document.getElementById('guide-content')!;
  private gameoverModal = document.getElementById('gameover-modal')!;
  private summaryScoreEl = document.getElementById('summary-score')!;
  private summaryTilesEl = document.getElementById('summary-tiles')!;
  private summarySpeciesEl = document.getElementById('summary-species')!;
  private summaryLivingEl = document.getElementById('summary-living')!;
  private playAltModeBtn = document.getElementById('btn-play-endless')!;
  private populationChart: PopulationChart;
  private muteBtn = document.getElementById('btn-mute')!;
  private legendPanel = document.getElementById('legend-panel')!;
  private legendBody = document.getElementById('legend-body')!;
  private legendCollapseBtn = document.getElementById('btn-legend-collapse')!;
  private legendExpandBtn = document.getElementById('btn-legend-expand')!;

  private currentMode: GameMode = 'standard';
  private selectedTitleMode: GameMode = 'standard';
  private guideOpen = false;
  private modeModalOpen = false;
  private gameOverOpen = false;
  private isPostGame = false;
  private legendCollapsed = false;
  private wildlifeCollapsed = false;
  private activeGuideTab: GuideTab = 'transformations';
  private currentActiveTile: PlaceableBiome | null = null;
  private currentSpeciesCounts: Record<SpeciesId, number> = UIManager.emptySpeciesCounts();
  private currentDiscoveredSpecies: Set<SpeciesId> = new Set();
  private currentLegendCtx: LegendContext = { mode: 'idle', activeTile: null };
  private lastLegendSignature = '';
  private lastWildlifeSignature = '';

  private static emptySpeciesCounts(): Record<SpeciesId, number> {
    const counts = {} as Record<SpeciesId, number>;
    for (const s of ALL_SPECIES) counts[s] = 0;
    return counts;
  }

  constructor(callbacks: {
    onStart: (mode: GameMode) => void;
    onRestart: (mode?: GameMode) => void;
    onSelectMode: (mode: GameMode) => void;
    onEndRun: () => void;
    onSelectTile: (biome: PlaceableBiome) => void;
    onToggleMute: () => boolean;
    onGuideToggle: (open: boolean) => void;
    onModeModalToggle: (open: boolean) => void;
    onGameOverModalToggle?: (open: boolean) => void;
    onZoomIn: () => void;
    onZoomOut: () => void;
    onZoomReset: () => void;
    onRotateLeft: () => void;
    onRotateRight: () => void;
    onRecenter: () => void;
  }) {
    this.populationChart = new PopulationChart({
      canvas: document.getElementById('summary-pop-chart') as HTMLCanvasElement,
      wrapEl: document.getElementById('summary-chart-wrap')!,
      tooltipEl: document.getElementById('summary-chart-tooltip')!,
      legendEl: document.getElementById('summary-chart-legend')!,
      statusEl: document.getElementById('summary-chart-status')!,
      replayBtn: document.getElementById('btn-chart-replay') as HTMLButtonElement,
    });

    this.titleStandardBtn.addEventListener('click', () => {
      this.setSelectedTitleMode('standard');
    });
    this.titleEndlessBtn.addEventListener('click', () => {
      this.setSelectedTitleMode('endless');
    });
    this.titleTroubleshootingBtn.addEventListener('click', () => {
      this.setSelectedTitleMode('troubleshooting');
    });

    this.tilePickerBtns = Array.from(
      this.tilePickerBarEl.querySelectorAll<HTMLButtonElement>('[data-pick-biome]')
    );
    for (const btn of this.tilePickerBtns) {
      btn.addEventListener('click', () => {
        const biome = btn.dataset.pickBiome as PlaceableBiome | undefined;
        if (biome) {
          callbacks.onSelectTile(biome);
        }
      });
    }

    document.getElementById('btn-start')!.addEventListener('click', () => {
      callbacks.onStart(this.selectedTitleMode);
    });

    document.getElementById('btn-play-again')!.addEventListener('click', () => {
      callbacks.onRestart(this.currentMode);
    });

    this.playAltModeBtn.addEventListener('click', () => {
      callbacks.onRestart(this.currentMode === 'endless' ? 'standard' : 'endless');
    });

    const handleDismissGameOver = () => {
      if (!this.gameOverOpen) return;
      this.dismissGameOver();
      callbacks.onGameOverModalToggle?.(false);
    };

    document.getElementById('btn-view-ecosystem')!.addEventListener('click', handleDismissGameOver);
    document
      .getElementById('btn-view-ecosystem-header')!
      .addEventListener('click', handleDismissGameOver);

    this.gameoverModal.addEventListener('click', (e) => {
      if (e.target === this.gameoverModal) {
        handleDismissGameOver();
      }
    });

    document.getElementById('btn-reopen-summary')!.addEventListener('click', () => {
      this.reopenGameOver();
      callbacks.onGameOverModalToggle?.(true);
    });

    document.getElementById('btn-postgame-play-again')!.addEventListener('click', () => {
      callbacks.onRestart(this.currentMode);
    });

    this.modeBtn.addEventListener('click', () => {
      this.setModeModalOpen(true);
      callbacks.onModeModalToggle(true);
    });

    this.endRunBtn.addEventListener('click', () => {
      callbacks.onEndRun();
    });

    document.getElementById('btn-close-mode')!.addEventListener('click', () => {
      this.setModeModalOpen(false);
      callbacks.onModeModalToggle(false);
    });

    this.modeModal.addEventListener('click', (e) => {
      if (e.target === this.modeModal) {
        this.setModeModalOpen(false);
        callbacks.onModeModalToggle(false);
      }
    });

    this.modeStandardCard.addEventListener('click', () => {
      this.setModeModalOpen(false);
      callbacks.onSelectMode('standard');
    });

    this.modeEndlessCard.addEventListener('click', () => {
      this.setModeModalOpen(false);
      callbacks.onSelectMode('endless');
    });

    this.modeTroubleshootingCard.addEventListener('click', () => {
      this.setModeModalOpen(false);
      callbacks.onSelectMode('troubleshooting');
    });

    this.muteBtn.addEventListener('click', () => {
      const muted = callbacks.onToggleMute();
      this.muteBtn.textContent = muted ? '🔇 Muted' : '🔊 Sound';
      this.muteBtn.classList.toggle('muted', muted);
      this.muteBtn.setAttribute('aria-pressed', String(muted));
    });

    this.zoomInBtn.addEventListener('click', () => callbacks.onZoomIn());
    this.zoomOutBtn.addEventListener('click', () => callbacks.onZoomOut());
    this.zoomResetBtn.addEventListener('click', () => callbacks.onZoomReset());
    this.rotateLeftBtn.addEventListener('click', () => callbacks.onRotateLeft());
    this.rotateRightBtn.addEventListener('click', () => callbacks.onRotateRight());
    this.recenterBtn.addEventListener('click', () => callbacks.onRecenter());

    document.getElementById('btn-guide')!.addEventListener('click', () => {
      this.setGuideOpen(true);
      callbacks.onGuideToggle(true);
    });

    document.getElementById('btn-close-guide')!.addEventListener('click', () => {
      this.setGuideOpen(false);
      callbacks.onGuideToggle(false);
    });

    this.guideModal.addEventListener('click', (e) => {
      if (e.target === this.guideModal) {
        this.setGuideOpen(false);
        callbacks.onGuideToggle(false);
      }
    });

    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.guide-tab'));
    for (const tab of tabs) {
      tab.addEventListener('click', () => {
        this.activeGuideTab = tab.dataset.tab as GuideTab;
        tabs.forEach((t) => t.classList.toggle('active', t === tab));
        this.renderGuideTab();
      });
    }

    this.legendCollapseBtn.addEventListener('click', () => {
      this.setLegendCollapsed(true);
    });
    this.legendExpandBtn.addEventListener('click', () => {
      this.setLegendCollapsed(false);
    });

    this.speciesToggleBtn.addEventListener('click', () => {
      this.setWildlifeCollapsed(!this.wildlifeCollapsed);
    });
    this.wildlifeCollapseBtn.addEventListener('click', () => {
      this.setWildlifeCollapsed(true);
    });
    this.wildlifeExpandBtn.addEventListener('click', () => {
      this.setWildlifeCollapsed(false);
    });

    // Show hexagonal habitat diagram popover ONLY while hovering (or focusing) a species row
    this.wildlifeBody.addEventListener('pointerover', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('.wildlife-species-item[data-species]');
      if (!target) {
        this.hideHabitatPopover();
        return;
      }
      const speciesId = target.dataset.species as SpeciesId | undefined;
      if (speciesId) {
        this.showHabitatPopover(speciesId, target);
      }
    });
    this.wildlifeBody.addEventListener('pointerleave', () => {
      this.hideHabitatPopover();
    });
    this.wildlifePanel.addEventListener('mouseleave', () => {
      this.hideHabitatPopover();
    });
    this.wildlifeBody.addEventListener('scroll', () => {
      this.hideHabitatPopover();
    });
    this.wildlifeBody.addEventListener('focusin', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('.wildlife-species-item[data-species]');
      const speciesId = target?.dataset.species as SpeciesId | undefined;
      if (target && speciesId) {
        this.showHabitatPopover(speciesId, target);
      }
    });
    this.wildlifeBody.addEventListener('focusout', (e) => {
      const related = e.relatedTarget as HTMLElement | null;
      if (!related || !this.wildlifeBody.contains(related)) {
        this.hideHabitatPopover();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.guideOpen) {
          this.setGuideOpen(false);
          callbacks.onGuideToggle(false);
        } else if (this.modeModalOpen) {
          this.setModeModalOpen(false);
          callbacks.onModeModalToggle(false);
        } else if (this.gameOverOpen) {
          handleDismissGameOver();
        }
      }
    });

    // Open legend & wildlife panels by default on wide desktop; collapse on narrow or short-landscape mobile viewports
    const isCompactViewport = window.innerWidth <= 960 || window.innerHeight <= 520;
    this.setLegendCollapsed(isCompactViewport);
    this.setWildlifeCollapsed(isCompactViewport);
    this.renderLegend({ mode: 'idle', activeTile: null });
    this.renderWildlifeLegend({ mode: 'idle', activeTile: null });
    this.renderGuideTab();
  }

  public getSelectedTitleMode(): GameMode {
    return this.selectedTitleMode;
  }

  private setSelectedTitleMode(mode: GameMode): void {
    this.selectedTitleMode = mode;
    this.titleStandardBtn.classList.toggle('active', mode === 'standard');
    this.titleStandardBtn.setAttribute('aria-pressed', String(mode === 'standard'));
    this.titleEndlessBtn.classList.toggle('active', mode === 'endless');
    this.titleEndlessBtn.setAttribute('aria-pressed', String(mode === 'endless'));
    this.titleTroubleshootingBtn.classList.toggle('active', mode === 'troubleshooting');
    this.titleTroubleshootingBtn.setAttribute('aria-pressed', String(mode === 'troubleshooting'));
  }

  public setLegendCollapsed(collapsed: boolean): void {
    this.legendCollapsed = collapsed;
    this.legendPanel.classList.toggle('collapsed', collapsed);
    this.legendExpandBtn.classList.toggle('visible', collapsed);
  }

  public setWildlifeCollapsed(collapsed: boolean): void {
    this.wildlifeCollapsed = collapsed;
    this.wildlifePanel.classList.toggle('collapsed', collapsed);
    this.wildlifeExpandBtn.classList.toggle('visible', collapsed);
    if (collapsed) {
      this.hideHabitatPopover();
    }
  }

  private showHabitatPopover(speciesId: SpeciesId, anchorEl: HTMLElement): void {
    if (this.wildlifeCollapsed || this.isModalOpen()) {
      this.hideHabitatPopover();
      return;
    }
    this.diagramPopoverEl.innerHTML = renderHabitatDiagramHtml(speciesId, {
      compact: false,
      includeHeader: true,
    });
    this.diagramPopoverEl.classList.add('visible');

    const panelRect = this.wildlifePanel.getBoundingClientRect();
    const rowRect = anchorEl.getBoundingClientRect();
    const popRect = this.diagramPopoverEl.getBoundingClientRect();

    const margin = 12;
    let left = panelRect.right + 10;
    if (left + popRect.width + margin > window.innerWidth) {
      left = Math.max(margin, window.innerWidth - popRect.width - margin);
    }

    let top = rowRect.top + rowRect.height * 0.5 - popRect.height * 0.5;
    top = Math.max(72, Math.min(window.innerHeight - popRect.height - 16, top));

    this.diagramPopoverEl.style.left = `${Math.round(left)}px`;
    this.diagramPopoverEl.style.top = `${Math.round(top)}px`;
  }

  public hideHabitatPopover(): void {
    this.diagramPopoverEl.classList.remove('visible');
  }

  public updateZoomLabel(zoom: number): void {
    this.zoomResetBtn.textContent = `${Math.round(zoom * 100)}%`;
  }

  public updatePanState(isPanned: boolean): void {
    this.recenterBtn.classList.toggle('panned', isPanned);
    this.recenterBtn.title = isPanned
      ? 'Reset View / Recenter Camera (Space)'
      : 'Centered on Island (Space)';
  }

  public updateSpeciesTracker(
    speciesCounts: Record<SpeciesId, number>,
    discoveredSpecies: Set<SpeciesId>
  ): void {
    this.currentSpeciesCounts = { ...speciesCounts };
    this.currentDiscoveredSpecies = new Set(discoveredSpecies);

    const discoveredCount = discoveredSpecies.size;
    const label = `${discoveredCount}/${ALL_SPECIES.length}`;
    this.speciesHudCountEl.textContent = label;
    this.wildlifeBadge.textContent = label;

    this.renderWildlifeLegend(this.currentLegendCtx);
  }

  public setLegendIdle(): void {
    const ctx: LegendContext = { mode: 'idle', activeTile: this.currentActiveTile };
    this.currentLegendCtx = ctx;
    this.renderLegend(ctx);
    this.renderWildlifeLegend(ctx);
  }

  public setLegendForTile(data: TileTooltipData): void {
    const ctx: LegendContext = { mode: 'tile', data };
    this.currentLegendCtx = ctx;
    this.renderLegend(ctx);
    this.renderWildlifeLegend(ctx);
  }

  public setLegendForPreview(data: PlacementPreviewData): void {
    const ctx: LegendContext = { mode: 'preview', data };
    this.currentLegendCtx = ctx;
    this.renderLegend(ctx);
    this.renderWildlifeLegend(ctx);
  }

  private renderWildlifeLegend(ctx: LegendContext): void {
    const countsSig = ALL_SPECIES.map(
      (s) => `${this.currentDiscoveredSpecies.has(s) ? 1 : 0}:${this.currentSpeciesCounts[s] ?? 0}`
    ).join(',');

    const ctxSig =
      ctx.mode === 'idle'
        ? `idle:${ctx.activeTile ?? 'none'}`
        : ctx.mode === 'tile'
          ? `tile:${ctx.data.key}:${ctx.data.biome}:${ctx.data.regionSize}:${ctx.data.animals.map((a) => `${a.species}${a.count}`).join(',')}:${ctx.data.missingRequirements.length}`
          : `preview:${ctx.data.cellId}:${ctx.data.baseBiome}:${ctx.data.resultingBiome}:${ctx.data.totalScoreDelta}:${ctx.data.animalChanges.map((c) => `${c.species}${c.delta}`).join(',')}`;

    const fullSig = `${ctxSig}|${countsSig}`;
    if (fullSig === this.lastWildlifeSignature) return;
    this.lastWildlifeSignature = fullSig;

    let focusCardHtml = '';
    let sectionHeading = '';
    let focusBiomes: Biome[] = [];
    const regionLivingMap = new Map<SpeciesId, number>();
    const previewDeltaMap = new Map<SpeciesId, number>();
    const previewNewSpeciesSet = new Set<SpeciesId>();

    const getDiagramsForBiome = (biome: Biome): string => {
      const matching = LEGEND_ANIMALS.filter((a) => a.biomes.includes(biome));
      if (matching.length === 0) return '';
      return `<div class="hover-diagrams-stack">${matching
        .map((m) => renderHabitatDiagramHtml(m.speciesId, { compact: true, includeHeader: true }))
        .join('')}</div>`;
    };

    if (ctx.mode === 'tile') {
      const d = ctx.data;
      const meta = BIOME_META[d.biome];
      focusBiomes = [d.biome];
      for (const a of d.animals) regionLivingMap.set(a.species, a.count);

      const animalsHtml =
        d.animals.length > 0
          ? `<div class="tooltip-animals">${d.animals
              .map(
                (a) =>
                  `<span class="animal-chip">${renderSpeciesIcon(a.species, 'sm')}<span>${a.count} ${SPECIES_META[a.species].label}</span></span>`
              )
              .join('')}</div>`
          : `<div class="tooltip-empty">No animals in this region yet</div>`;

      focusCardHtml = `
        <div class="legend-focus-card">
          <div class="legend-focus-kicker">
            <span>Region Wildlife</span>
            <span>${d.regionSize} ${d.regionSize === 1 ? 'tile' : 'tiles'} · 🐾 ${d.regionAnimalCount}/${d.regionCapacity}</span>
          </div>
          <div class="legend-focus-title">${meta.emoji} ${d.biomeLabel}</div>
          ${animalsHtml}
          ${getDiagramsForBiome(d.biome)}
        </div>
      `;
      sectionHeading = `Species for ${d.biomeLabel}`;
    } else if (ctx.mode === 'preview') {
      const p = ctx.data;
      const resMeta = BIOME_META[p.resultingBiome];
      focusBiomes = [p.resultingBiome];
      const gainedAnimals = p.animalChanges.filter((c) => c.delta > 0);
      const lostAnimals = p.animalChanges.filter((c) => c.delta < 0);
      for (const c of p.animalChanges) previewDeltaMap.set(c.species, c.delta);
      for (const s of p.newSpecies) previewNewSpeciesSet.add(s);

      const netDelta = p.totalScoreDelta;
      const scoreBadge =
        netDelta > 0
          ? `+${netDelta} Animals`
          : netDelta < 0
            ? `${netDelta} Animals`
            : gainedAnimals.length > 0 || lostAnimals.length > 0
              ? '±0 Net'
              : 'No change';

      const gainedChips = gainedAnimals.map((c) => {
        const isNew = previewNewSpeciesSet.has(c.species) || !this.currentDiscoveredSpecies.has(c.species);
        const cls = isNew ? 'delta-chip new-discovery' : 'delta-chip pos';
        return `<span class="${cls}"><span>+${c.delta}</span>${renderSpeciesIcon(c.species, 'sm')}<span>${SPECIES_META[c.species].label}</span></span>`;
      });
      const lostChips = lostAnimals.map(
        (c) =>
          `<span class="delta-chip neg"><span>${c.delta}</span>${renderSpeciesIcon(c.species, 'sm')}<span>${SPECIES_META[c.species].label}</span></span>`
      );
      const allChips = [...gainedChips, ...lostChips];

      const resLabel =
        p.resultingBiome === 'urban' ? getTownLabel(p.resultingOriginBiome) : resMeta.label;
      const changesHtml =
        allChips.length > 0
          ? `<div class="tooltip-animals">${allChips.join('')}</div>`
          : `<div class="tooltip-empty">Expands ${resLabel} (${p.resultingRegionSize} ${p.resultingRegionSize === 1 ? 'tile' : 'tiles'})</div>`;

      focusCardHtml = `
        <div class="legend-focus-card preview-mode">
          <div class="legend-focus-kicker">
            <span>Wildlife Impact</span>
            <span>${scoreBadge}</span>
          </div>
          <div class="legend-focus-title">${resMeta.emoji} ${resLabel}</div>
          ${changesHtml}
          ${getDiagramsForBiome(p.resultingBiome)}
        </div>
      `;
      sectionHeading = `Species for ${resLabel}`;
    } else {
      focusBiomes = ctx.activeTile ? [resolvePlaceableTile(ctx.activeTile).biome] : [];
      focusCardHtml = '';
      sectionHeading = '';
    }

    const isHoverMode = ctx.mode === 'tile' || ctx.mode === 'preview';
    const matchesFocus = (entry: AnimalLegendEntry) =>
      focusBiomes.length > 0 && entry.biomes.some((b) => focusBiomes.includes(b));

    const ordered = [...LEGEND_ANIMALS].sort((a, b) => {
      if (ctx.mode === 'preview') {
        const aMatch = Number(matchesFocus(a));
        const bMatch = Number(matchesFocus(b));
        if (aMatch !== bMatch) return bMatch - aMatch;
        const aChanged = Number(previewDeltaMap.has(a.speciesId));
        const bChanged = Number(previewDeltaMap.has(b.speciesId));
        if (aChanged !== bChanged) return bChanged - aChanged;
      } else if (ctx.mode === 'tile') {
        const aHere = Number(regionLivingMap.has(a.speciesId));
        const bHere = Number(regionLivingMap.has(b.speciesId));
        if (aHere !== bHere) return bHere - aHere;
        const aMatch = Number(matchesFocus(a));
        const bMatch = Number(matchesFocus(b));
        if (aMatch !== bMatch) return bMatch - aMatch;
      } else {
        // Idle mode: highlight species matching active tile first, then discovered & populated species
        const aMatch = Number(matchesFocus(a));
        const bMatch = Number(matchesFocus(b));
        if (aMatch !== bMatch) return bMatch - aMatch;
      }

      const da = this.currentDiscoveredSpecies.has(a.speciesId) ? 1 : 0;
      const db = this.currentDiscoveredSpecies.has(b.speciesId) ? 1 : 0;
      if (da !== db) return db - da;
      const ca = this.currentSpeciesCounts[a.speciesId] ?? 0;
      const cb = this.currentSpeciesCounts[b.speciesId] ?? 0;
      if (ca !== cb) return cb - ca;
      return ALL_SPECIES.indexOf(a.speciesId) - ALL_SPECIES.indexOf(b.speciesId);
    });

    const listHtml = ordered
      .map((item) => {
        const hit = matchesFocus(item);
        const discovered = this.currentDiscoveredSpecies.has(item.speciesId);
        const totalPop = this.currentSpeciesCounts[item.speciesId] ?? 0;
        const regionCount = regionLivingMap.get(item.speciesId) ?? 0;
        const previewDelta = previewDeltaMap.get(item.speciesId);

        const isHighlighted =
          ctx.mode === 'tile'
            ? regionCount > 0 || hit
            : ctx.mode === 'preview'
              ? previewDelta !== undefined || hit
              : hit;

        const classes = ['legend-item', 'wildlife-species-item'];
        if (isHoverMode) {
          classes.push(isHighlighted ? 'focused' : 'dimmed');
        } else if (isHighlighted) {
          classes.push('focused');
        }
        if (!discovered) {
          classes.push('wildlife-undiscovered');
        }

        let contextBadge = '';
        if (ctx.mode === 'tile' && regionCount > 0) {
          contextBadge = `<span class="legend-badge active-pop">Here ×${regionCount}</span>`;
        } else if (ctx.mode === 'preview' && previewDelta !== undefined) {
          if (previewDelta > 0) {
            const isNew = previewNewSpeciesSet.has(item.speciesId) || !discovered;
            contextBadge = `<span class="legend-badge ${isNew ? 'new-discovery' : 'active-pop'}">+${previewDelta}</span>`;
          } else {
            contextBadge = `<span class="legend-badge loss-pop">${previewDelta}</span>`;
          }
        }

        const popClass = !discovered ? 'undiscovered' : totalPop === 0 ? 'zero' : '';
        const popText = discovered ? String(totalPop) : '—';
        const popTitle = discovered
          ? `Total on board: ${totalPop}`
          : 'Not yet discovered';

        return `<div class="${classes.join(' ')}" data-species="${item.speciesId}" tabindex="0">
          <div class="legend-item-head">
            <span class="legend-item-name">${renderSpeciesIcon(item.speciesId, 'md')}<span>${SPECIES_META[item.speciesId].label}</span></span>
            <span class="wildlife-badges">
              ${contextBadge}
              <span class="legend-badge ${item.badgeClass ?? ''}">${item.badge}</span>
              <span class="wildlife-pop-pill ${popClass}" title="${popTitle}">${popText}</span>
            </span>
          </div>
        </div>`;
      })
      .join('');

    const headingHtml = sectionHeading
      ? `<div class="legend-section-heading">${sectionHeading}</div>`
      : '';

    this.wildlifeBody.innerHTML = `
      ${focusCardHtml}
      <div>
        ${headingHtml}
        <div class="legend-list">${listHtml}</div>
      </div>
    `;
    this.wildlifeBody.scrollTop = 0;
    this.hideHabitatPopover();
  }

  private renderLegend(ctx: LegendContext): void {
    // Avoid redundant DOM churn while pointer moves over the same tile
    const sig =
      ctx.mode === 'idle'
        ? `idle:${ctx.activeTile ?? 'none'}`
        : ctx.mode === 'tile'
          ? `tile:${ctx.data.key}:${ctx.data.biome}:${ctx.data.regionSize}`
          : `preview:${ctx.data.cellId}:${ctx.data.baseBiome}:${ctx.data.resultingBiome}:${ctx.data.neighborTransforms.length}:${ctx.data.townChancePercent}`;
    if (sig === this.lastLegendSignature) return;
    this.lastLegendSignature = sig;

    let focusBiomes: Biome[] = [];
    let focusCardHtml = '';

    if (ctx.mode === 'tile') {
      const d = ctx.data;
      const meta = BIOME_META[d.biome];
      focusBiomes = [d.biome];

      const notes: string[] = [];
      if (d.biome === 'ancient_forest') {
        notes.push('🌲 Counts as Forest for all requirements');
      } else if (d.biome === 'river') {
        notes.push('💧 Counts as Lake/Water for all requirements');
      }
      for (const r of d.missingRequirements) {
        if (r.startsWith('Transform:')) {
          notes.push(r);
        }
      }

      focusCardHtml = `
        <div class="legend-focus-card">
          <div class="legend-focus-kicker">
            <span>Inspecting Tile</span>
            <span>Region: ${d.regionSize} ${d.regionSize === 1 ? 'tile' : 'tiles'}</span>
          </div>
          <div class="legend-focus-title">${meta.emoji} ${d.biomeLabel}</div>
          ${
            notes.length > 0
              ? `<ul class="legend-focus-list">${notes.map((n) => `<li>${n}</li>`).join('')}</ul>`
              : `<div class="tooltip-empty">Hovering ${d.biomeLabel} — wildlife &amp; reqs shown on left</div>`
          }
        </div>
      `;
    } else if (ctx.mode === 'preview') {
      const p = ctx.data;
      const baseMeta = getPlaceableMeta(p.baseBiome);
      const resMeta = BIOME_META[p.resultingBiome];
      const resLabel =
        p.resultingBiome === 'urban' ? getTownLabel(p.resultingOriginBiome) : resMeta.label;
      const resolvedBase = resolvePlaceableTile(p.baseBiome);
      focusBiomes =
        p.resultingBiome === resolvedBase.biome
          ? [resolvedBase.biome]
          : [p.resultingBiome, resolvedBase.biome];

      const titleStr = p.selfTransform
        ? `${baseMeta.emoji} ${baseMeta.label} → ${resMeta.emoji} ${resLabel}`
        : `${resMeta.emoji} ${resLabel}`;

      const visibleNeighborTransforms = p.neighborTransforms.filter(
        (t) => t.to !== 'ancient_forest' && t.to !== 'urban'
      );
      const bullets: string[] = [];
      if (visibleNeighborTransforms.length > 0) {
        const grouped = this.summarizeNeighborTransforms(visibleNeighborTransforms);
        bullets.push(`Neighbors: ${grouped}`);
      }
      if (!isTownPlaceable(p.baseBiome) && p.townChancePercent > 0) {
        const parts: string[] = [];
        if (p.townUniqueNeighborTypes > 0) {
          parts.push(
            `${p.townUniqueNeighborTypes} ${p.townUniqueNeighborTypes === 1 ? 'biome' : 'biomes'}`
          );
        }
        if (p.townAdjacentCount > 0) {
          parts.push(
            `${p.townAdjacentCount} adj. ${p.townAdjacentCount === 1 ? 'Town' : 'Towns'}`
          );
        }
        const detail = parts.length > 0 ? ` (${parts.join(' + ')})` : '';
        bullets.push(`🏡 Town chance: ${p.townChancePercent}%${detail}`);
      }

      focusCardHtml = `
        <div class="legend-focus-card preview-mode">
          <div class="legend-focus-kicker">
            <span>Placement Preview</span>
            <span>${p.selfTransform ? 'Transforms' : `Region: ${p.resultingRegionSize}`}</span>
          </div>
          <div class="legend-focus-title">${titleStr}</div>
          ${
            bullets.length > 0
              ? `<ul class="legend-focus-list">${bullets.map((b) => `<li>${b}</li>`).join('')}</ul>`
              : `<div class="tooltip-empty">No tile transformation triggered</div>`
          }
        </div>
      `;
    } else {
      focusBiomes = ctx.activeTile ? [resolvePlaceableTile(ctx.activeTile).biome] : [];
      focusCardHtml = '';
    }

    const isFocusedMode = ctx.mode === 'tile' || ctx.mode === 'preview';
    const matchesFocus = (entry: LegendEntry) =>
      focusBiomes.length > 0 && entry.biomes.some((b) => focusBiomes.includes(b));

    const sortEntries = (list: LegendEntry[]) => {
      if (!isFocusedMode) return list;
      return [...list].sort((a, b) => Number(matchesFocus(b)) - Number(matchesFocus(a)));
    };

    const renderList = (list: LegendEntry[]) =>
      sortEntries(list)
        .map((item) => {
          const hit = matchesFocus(item);
          const cls = isFocusedMode ? (hit ? 'focused' : 'dimmed') : hit ? 'focused' : '';
          return `<div class="legend-item ${cls}">
            <div class="legend-item-head">
              <span class="legend-item-name">${item.name}</span>
              <span class="legend-badge ${item.badgeClass ?? ''}">${item.badge}</span>
            </div>
            <div class="legend-item-req">${item.req}</div>
          </div>`;
        })
        .join('');

    this.legendBody.innerHTML = `
      ${focusCardHtml}
      <div>
        <div class="legend-section-heading">Tile Transformations</div>
        <div class="legend-list">${renderList(LEGEND_TRANSFORMATIONS)}</div>
      </div>
    `;
    this.legendBody.scrollTop = 0;
  }

  private summarizeNeighborTransforms(
    transforms: Array<{ key: string; from: Biome; to: Biome }>
  ): string {
    const counts = new Map<string, { from: Biome; to: Biome; count: number }>();
    for (const t of transforms) {
      const k = `${t.from}->${t.to}`;
      const existing = counts.get(k);
      if (existing) existing.count++;
      else counts.set(k, { from: t.from, to: t.to, count: 1 });
    }
    return Array.from(counts.values())
      .map(
        (c) =>
          `${BIOME_META[c.from].emoji}→${BIOME_META[c.to].emoji} ${BIOME_META[c.to].label}${c.count > 1 ? ` ×${c.count}` : ''}`
      )
      .join(', ');
  }

  public isGuideOpen(): boolean {
    return this.guideOpen;
  }

  public isGameOverOpen(): boolean {
    return this.gameOverOpen;
  }

  public isModalOpen(): boolean {
    return this.guideOpen || this.modeModalOpen || this.gameOverOpen;
  }

  public setGuideOpen(open: boolean): void {
    this.guideOpen = open;
    this.guideModal.classList.toggle('open', open);
    this.guideModal.setAttribute('aria-hidden', String(!open));
    if (open) {
      this.setModeModalOpen(false);
      this.hideTooltip();
      this.hideHabitatPopover();
    }
  }

  public setModeModalOpen(open: boolean): void {
    this.modeModalOpen = open;
    this.modeModal.classList.toggle('open', open);
    this.modeModal.setAttribute('aria-hidden', String(!open));
    if (open) {
      this.guideOpen = false;
      this.guideModal.classList.remove('open');
      this.guideModal.setAttribute('aria-hidden', 'true');
      this.hideTooltip();
      this.hideHabitatPopover();
    }
  }

  public hideTitle(): void {
    this.titleOverlay.classList.add('hidden');
    document.body.classList.remove('on-title');
  }

  public showTitle(): void {
    this.titleOverlay.classList.remove('hidden');
    document.body.classList.add('on-title');
  }

  public hideGameOver(): void {
    this.populationChart.stop();
    this.isPostGame = false;
    this.gameOverOpen = false;
    this.gameoverModal.classList.remove('open');
    this.gameoverModal.setAttribute('aria-hidden', 'true');
    this.postgameBarEl.classList.remove('visible');
  }

  public dismissGameOver(): void {
    if (!this.isPostGame) return;
    this.populationChart.stop();
    this.gameOverOpen = false;
    this.gameoverModal.classList.remove('open');
    this.gameoverModal.setAttribute('aria-hidden', 'true');
    this.activeCardEl.classList.add('hidden');
    this.tilePickerBarEl.classList.remove('visible');
    this.endRunBtn.classList.remove('visible');
    this.postgameBarEl.classList.add('visible');
  }

  public reopenGameOver(): void {
    if (!this.isPostGame) return;
    this.setGuideOpen(false);
    this.setModeModalOpen(false);
    this.hideTooltip();
    this.hideHabitatPopover();
    this.gameOverOpen = true;
    this.postgameBarEl.classList.remove('visible');
    this.gameoverModal.classList.add('open');
    this.gameoverModal.setAttribute('aria-hidden', 'false');
    this.populationChart.showCompleted();
  }

  public showGameOver(
    score: number,
    tilesPlaced: number,
    speciesCounts: Record<SpeciesId, number>,
    discoveredSpecies: Set<SpeciesId>,
    history: TurnHistoryPoint[]
  ): void {
    this.setGuideOpen(false);
    this.setModeModalOpen(false);
    this.hideTooltip();
    this.hideHabitatPopover();
    this.isPostGame = true;
    this.gameOverOpen = true;
    this.activeCardEl.classList.add('hidden');
    this.tilePickerBarEl.classList.remove('visible');
    this.endRunBtn.classList.remove('visible');
    this.postgameBarEl.classList.remove('visible');

    this.playAltModeBtn.textContent =
      this.currentMode === 'endless' ? '🃏 Play Standard' : '∞ Play Creative';

    this.summaryScoreEl.textContent = String(score);
    this.summaryTilesEl.textContent = `Tiles Placed: ${tilesPlaced}`;

    const discoveredCount = discoveredSpecies.size;
    const livingSpeciesCount = ALL_SPECIES.filter((s) => (speciesCounts[s] ?? 0) > 0).length;
    this.summarySpeciesEl.textContent = `Species Discovered: ${discoveredCount} / ${ALL_SPECIES.length}`;

    if (livingSpeciesCount < discoveredCount) {
      this.summaryLivingEl.textContent = `Living at End: ${livingSpeciesCount}`;
      this.summaryLivingEl.style.display = 'inline-flex';
    } else {
      this.summaryLivingEl.style.display = 'none';
    }

    this.gameoverModal.classList.add('open');
    this.gameoverModal.setAttribute('aria-hidden', 'false');

    // Start animated stacked population graph & unified dynamic legend after modal is visible
    this.populationChart.setData(history, discoveredSpecies, speciesCounts);
  }

  public updateHUD(
    mode: GameMode,
    deckRemaining: number,
    tilesPlaced: number,
    score: number,
    activeTile: PlaceableBiome | null,
    speciesCounts: Record<SpeciesId, number>,
    discoveredSpecies: Set<SpeciesId>
  ): void {
    this.currentMode = mode;
    const isStandard = mode === 'standard';
    const isCreative = mode === 'endless';
    const isTroubleshooting = mode === 'troubleshooting';

    this.deckPillEl.classList.toggle('endless-pill', isCreative);
    this.deckPillEl.classList.toggle('troubleshooting-pill', isTroubleshooting);
    this.deckPillEl.setAttribute(
      'aria-label',
      isTroubleshooting
        ? `Troubleshooting mode, ${tilesPlaced} tiles placed`
        : isCreative
          ? `Creative mode, ${tilesPlaced} tiles placed`
          : `Remaining deck: ${deckRemaining}`
    );
    this.deckIconEl.textContent = isTroubleshooting ? '🛠️' : isCreative ? '∞' : '🃏';
    this.deckLabelEl.textContent = isTroubleshooting ? 'Sandbox' : isCreative ? 'Creative' : 'Deck';
    this.deckEl.textContent = isStandard ? String(deckRemaining) : `∞ · ${tilesPlaced}`;

    this.modeBtn.textContent = isTroubleshooting
      ? '🛠️ Troubleshooting'
      : isCreative
        ? '∞ Creative'
        : '🃏 Standard';
    this.modeBtn.classList.toggle('mode-endless', isCreative);
    this.modeBtn.classList.toggle('mode-troubleshooting', isTroubleshooting);
    this.endRunBtn.classList.toggle('visible', (isCreative || isTroubleshooting) && !this.isPostGame);

    this.modeStandardCard.classList.toggle('active', isStandard);
    this.modeEndlessCard.classList.toggle('active', isCreative);
    this.modeTroubleshootingCard.classList.toggle('active', isTroubleshooting);
    this.modeStandardBadge.textContent = isStandard ? 'Active' : '30 Tiles';
    this.modeStandardBadge.className = `guide-tag${isStandard ? ' prey' : ''}`;
    this.modeEndlessBadge.textContent = isCreative ? 'Active' : 'No Limit';
    this.modeEndlessBadge.className = `guide-tag${isCreative ? ' prey' : ''}`;
    this.modeTroubleshootingBadge.textContent = isTroubleshooting ? 'Active' : 'Pick Tiles';
    this.modeTroubleshootingBadge.className = `guide-tag${isTroubleshooting ? ' prey' : ''}`;

    this.scoreEl.textContent = String(score);
    this.currentActiveTile = activeTile;
    this.updateSpeciesTracker(speciesCounts, discoveredSpecies);

    this.activeCardEl.classList.toggle('hidden', isTroubleshooting || this.isPostGame);
    this.tilePickerBarEl.classList.toggle('visible', isTroubleshooting && !this.isPostGame);
    this.postgameBarEl.classList.toggle('visible', this.isPostGame && !this.gameOverOpen);

    if (isTroubleshooting) {
      this.syncTilePickerUI(activeTile);
    } else if (activeTile) {
      const meta = getPlaceableMeta(activeTile);
      this.activeCardEl.style.opacity = '1';
      this.activeSwatchEl.textContent = meta.emoji;
      this.activeSwatchEl.style.background = `linear-gradient(145deg, ${meta.color}, #e9dec7)`;
      this.activeNameEl.textContent = meta.label;
      this.activeHintEl.textContent = meta.hint;
      this.activeCardEl.classList.remove('pop');
      void this.activeCardEl.offsetWidth;
      this.activeCardEl.classList.add('pop');
    } else {
      this.activeCardEl.style.opacity = '0.5';
      this.activeNameEl.textContent = 'Deck Complete';
      this.activeHintEl.textContent = 'Reviewing your final ecosystem...';
    }

    this.setLegendIdle();
  }

  public updateSelectedTile(activeTile: PlaceableBiome | null): void {
    this.currentActiveTile = activeTile;
    this.syncTilePickerUI(activeTile);
    this.setLegendIdle();
  }

  private syncTilePickerUI(activeTile: PlaceableBiome | null): void {
    const normalized = activeTile === 'urban' ? 'town_grassland' : activeTile;
    for (const btn of this.tilePickerBtns) {
      const isSelected = btn.dataset.pickBiome === normalized;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-pressed', String(isSelected));
    }
    if (activeTile) {
      this.tilePickerHintEl.textContent = getPlaceableMeta(activeTile).hint;
    } else {
      this.tilePickerHintEl.textContent = 'Choose a tile type to place onto any glowing slot.';
    }
  }

  public showMilestoneToast(milestone: MilestoneEvent): void {
    const el = document.createElement('div');
    el.className = 'milestone-toast';
    const badgeText =
      milestone.bonusTiles > 0 ? `+${milestone.bonusTiles} Tiles` : '🏆 Milestone';
    el.innerHTML = `<span class="toast-badge">${badgeText}</span><span class="toast-text">${milestone.title}</span>`;
    this.toastContainer.appendChild(el);

    if (milestone.bonusTiles > 0) {
      this.deckPillEl.classList.remove('bonus-pop');
      void this.deckPillEl.offsetWidth;
      this.deckPillEl.classList.add('bonus-pop');
    }

    setTimeout(() => {
      el.classList.add('fade-out');
      setTimeout(() => el.remove(), 360);
    }, 3200);
  }

  public showTransformationToast(biome: Biome, count: number, customLabel?: string): void {
    const meta = BIOME_META[biome];
    const el = document.createElement('div');
    const specialClass =
      biome === 'ancient_forest'
        ? ' special-ancient'
        : biome === 'urban'
          ? ' special-urban'
          : '';
    el.className = `transform-toast${specialClass}`;
    const label = customLabel ?? meta.label;
    const countSuffix = count > 1 ? ` ×${count}` : '';
    el.innerHTML = `<span class="transform-toast-badge">${meta.emoji} New</span><span class="toast-text"><strong>${label}${countSuffix}</strong> formed!</span>`;
    this.toastContainer.appendChild(el);

    setTimeout(() => {
      el.classList.add('fade-out');
      setTimeout(() => el.remove(), 360);
    }, 2400);
  }

  public showWorldPop(
    screenX: number,
    screenY: number,
    text: string,
    kind: 'transform' | 'bonus',
    variant?: 'ancient' | 'urban'
  ): void {
    const el = document.createElement('div');
    const classes = ['world-pop', kind === 'bonus' ? 'bonus-pop' : 'transform-pop'];
    if (variant) classes.push(variant);
    el.className = classes.join(' ');
    el.textContent = text;

    const clampedX = Math.max(48, Math.min(window.innerWidth - 48, screenX));
    const minY = kind === 'bonus' ? 76 : 96;
    const clampedY = Math.max(minY, Math.min(window.innerHeight - 92, screenY));
    el.style.left = `${Math.round(clampedX)}px`;
    el.style.top = `${Math.round(clampedY)}px`;

    this.worldPopLayer.appendChild(el);
    setTimeout(() => el.remove(), 1450);
  }

  public showAnimalDeltaPop(screenX: number, screenY: number, delta: number): void {
    if (delta === 0) return;
    const el = document.createElement('div');
    el.className = `world-pop ${delta > 0 ? 'delta-gain-pop' : 'delta-loss-pop'}`;
    el.textContent = delta > 0 ? `+${delta}` : `${delta}`;

    const clampedX = Math.max(44, Math.min(window.innerWidth - 44, screenX));
    const clampedY = Math.max(88, Math.min(window.innerHeight - 92, screenY));
    el.style.left = `${Math.round(clampedX)}px`;
    el.style.top = `${Math.round(clampedY)}px`;

    this.worldPopLayer.appendChild(el);
    setTimeout(() => el.remove(), 1650);
  }

  public showTownEffectBadge(
    screenX: number,
    screenY: number,
    text: string,
    effectKind: 'boost' | 'suppress'
  ): void {
    const el = document.createElement('div');
    el.className = `world-pop ${effectKind === 'boost' ? 'town-boost-pop' : 'town-suppress-pop'}`;
    el.textContent = text;

    const clampedX = Math.max(44, Math.min(window.innerWidth - 44, screenX));
    const clampedY = Math.max(88, Math.min(window.innerHeight - 92, screenY));
    el.style.left = `${Math.round(clampedX)}px`;
    el.style.top = `${Math.round(clampedY)}px`;

    this.worldPopLayer.appendChild(el);
    setTimeout(() => el.remove(), 1750);
  }

  public showDeckBonusPop(bonusTiles: number, stackIndex = 0): void {
    const rect = this.deckPillEl.getBoundingClientRect();
    const x = rect.left + rect.width * 0.5 + 16;
    const y = rect.bottom + 18 + stackIndex * 22;
    this.showWorldPop(x, y, `+${bonusTiles}`, 'bonus');
  }

  public showTooltip(data: TileTooltipData, clientX: number, clientY: number): void {
    if (this.isModalOpen()) return;

    const meta = BIOME_META[data.biome];
    const sizePill =
      data.regionSize > 1
        ? `<span class="tooltip-region">${data.regionSize} tiles</span>`
        : '';

    const townBoostBadge = data.townBoosted
      ? `<span class="tooltip-town-boost" title="Town population boost (+${data.townBoostAmount} from adjacent Town)" aria-label="Receiving Town population boost (+${data.townBoostAmount})"><svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true"><path d="M9.4 3.4 L14.6 9.2 H11.4 V16.4 H7.4 V9.2 H4.2 Z" fill="currentColor"/><path d="M16 2.8 L16.7 4.6 L18.5 5.3 L16.7 6 L16 7.8 L15.3 6 L13.5 5.3 L15.3 4.6 Z" fill="currentColor"/></svg></span>`
      : '';

    const apexBanBadge = data.apexBanned
      ? `<span class="tooltip-apex-ban" title="Apex predators banned (adjacent Town)" aria-label="Apex predators banned due to adjacent Town"><svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><circle cx="10" cy="10" r="8.2" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M6.4 13.4 L7.7 7.2 L10 9.6 L12.3 7.2 L13.6 13.4 Z" fill="currentColor" opacity="0.88"/><line x1="4.4" y1="4.4" x2="15.6" y2="15.6" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg></span>`
      : '';

    const atCap = data.regionCapacity > 0 && data.regionAnimalCount >= data.regionCapacity;
    const capPill = `<span class="tooltip-cap${atCap ? ' at-cap' : ''}" title="Region population limit (${data.regionAnimalCount} of ${data.regionCapacity})" aria-label="Population ${data.regionAnimalCount} of ${data.regionCapacity}">🐾 ${data.regionAnimalCount} / ${data.regionCapacity}</span>`;

    const animalChips = data.animals
      .map(
        (a) =>
          `<span class="animal-chip icon-only" aria-label="${a.count} ${SPECIES_META[a.species].label}">${renderSpeciesIcon(a.species, 'sm')}<span>${a.count}</span></span>`
      )
      .join('');

    this.tooltipEl.innerHTML = `
      <div class="tooltip-header">
        <span class="tooltip-biome">${meta.emoji} ${data.biomeLabel}</span>
        <span class="tooltip-header-meta">${sizePill}${townBoostBadge}${apexBanBadge}</span>
      </div>
      <div class="tooltip-animals" style="margin-bottom:0;">
        ${capPill}${animalChips}
      </div>
    `;

    this.positionTooltip(clientX, clientY);
  }

  public showPlacementPreview(data: PlacementPreviewData, clientX: number, clientY: number): void {
    if (this.isModalOpen()) return;

    const gainedAnimals = data.animalChanges.filter((c) => c.delta > 0);
    const lostAnimals = data.animalChanges.filter((c) => c.delta < 0);
    if (gainedAnimals.length === 0 && lostAnimals.length === 0) {
      this.hideTooltip();
      return;
    }

    const newSpeciesSet = new Set(data.newSpecies);
    const gainedHtml = gainedAnimals
      .map((c) => {
        const isNewDiscovery =
          newSpeciesSet.has(c.species) || !this.currentDiscoveredSpecies.has(c.species);
        const cls = isNewDiscovery ? 'delta-chip new-discovery icon-only' : 'delta-chip pos icon-only';
        const label = isNewDiscovery
          ? `New species! +${c.delta} ${SPECIES_META[c.species].label}`
          : `+${c.delta} ${SPECIES_META[c.species].label}`;
        return `<span class="${cls}" aria-label="${label}"><span>+${c.delta}</span>${renderSpeciesIcon(c.species, 'sm')}</span>`;
      })
      .join('');

    const lostHtml = lostAnimals
      .map(
        (c) =>
          `<span class="delta-chip neg icon-only" aria-label="${c.delta} ${SPECIES_META[c.species].label}"><span>${c.delta}</span>${renderSpeciesIcon(c.species, 'sm')}</span>`
      )
      .join('');

    this.tooltipEl.innerHTML = `
      <div class="tooltip-animals" style="margin-bottom:0;">
        ${gainedHtml}${lostHtml}
      </div>
    `;

    this.positionTooltip(clientX, clientY);
  }

  private positionTooltip(clientX: number, clientY: number): void {
    const margin = 16;
    const leftBound = this.wildlifeCollapsed
      ? margin
      : Math.min(window.innerWidth * 0.4, (this.wildlifePanel.offsetWidth || 266) + 28);
    const rightBound = this.legendCollapsed
      ? window.innerWidth - margin
      : Math.max(leftBound + 220, window.innerWidth - this.legendPanel.offsetWidth - 28);
    const vh = window.innerHeight;
    this.tooltipEl.classList.add('visible');

    const rect = this.tooltipEl.getBoundingClientRect();
    let x = clientX + 18;
    let y = clientY - rect.height * 0.45;
    if (x + rect.width > rightBound) x = clientX - rect.width - 18;
    if (x + rect.width > rightBound) x = rightBound - rect.width;
    if (x < leftBound) x = leftBound;
    if (y + rect.height + margin > vh) y = vh - rect.height - margin;
    if (y < 76) y = 76;

    this.tooltipEl.style.left = `${Math.round(x)}px`;
    this.tooltipEl.style.top = `${Math.round(y)}px`;
  }

  public hideTooltip(): void {
    this.tooltipEl.classList.remove('visible');
  }

  private renderGuideTab(): void {
    if (this.activeGuideTab === 'transformations') {
      this.guideContent.innerHTML = `
        <div class="guide-note">
          <strong>Key Rules:</strong> Any newly placed tile has a <strong>${TOWN_UNIQUE_PCT}% chance per unique biome type among its immediate neighbors</strong> (+<strong>${TOWN_ADJ_PCT}%</strong> per adjacent Town, up to ${TOWN_MAX_PCT}%) to become an <strong>Urban Settlement</strong>. If it does not become a Town, normal transformations run: Lakes touching a Mountain &amp; Lake/River become <strong>Rivers</strong> (flowing downstream, and <strong>Rivers still count as Lakes/Water</strong> for all rules), Grasslands touching a Mountain become <strong>Highlands</strong>, Grasslands in direct contact with 3+ Lakes/Rivers/Marshes become <strong>Marshes</strong>, and undisturbed Forests grow into <strong>Ancient Forests</strong> after <strong>${ANCIENT_FOREST_TURNS} turns</strong>.
        </div>
        <div class="guide-grid">
          ${TRANSFORMATION_CARDS.map(
            (c) => `<div class="guide-card">
              <div class="guide-card-head">
                <span class="guide-card-title">${c.title}</span>
                <span class="guide-tag">${c.tag}</span>
              </div>
              <div class="guide-card-body">${c.body}</div>
            </div>`
          ).join('')}
        </div>
      `;
    } else if (this.activeGuideTab === 'animals') {
      this.guideContent.innerHTML = `
        <div class="guide-note">
          Prey are never removed by predators — all living animals count toward your score and population milestones! <strong>Shared resource &amp; prey budgets:</strong> sustaining tiles and prey are never double-counted across multiple bordering regions (e.g., 1 Lake/River supports at most 2 Rabbits total across all adjacent Grasslands, 1 Town supports at most 1 Rabbit and 1 Fox, and 4 Rabbits support at most 1 Wolf or 2 Foxes total across all adjacent Forests). Each connected biome region has a <strong>super-linear carrying capacity</strong> (~5 × N^1.31: 1 tile → 5, 3 tiles → 21, 10 tiles → 102), so larger contiguous habitats sustain more animals per tile. <strong>Towns boost urban-adapted species</strong> (Songbirds, Rabbits, Foxes) while <strong>suppressing sensitive wilderness species</strong> and <strong>Apex Predators</strong> on adjacent tiles.
        </div>
        <div class="guide-grid">
          ${ANIMAL_CARDS.map(
            (c) => `<div class="guide-card">
              <div class="guide-card-head">
                <span class="guide-card-title">${renderSpeciesIcon(c.speciesId, 'lg')}<span>${SPECIES_META[c.speciesId].label}</span></span>
                <span class="guide-tag ${c.tagClass}">${c.tag}</span>
              </div>
              <div class="guide-card-body">${c.body}</div>
            </div>`
          ).join('')}
        </div>
      `;
    } else {
      const popTwo = POPULATION_MILESTONES.filter((m) => m.bonusTiles === 2)
        .map((m) => m.threshold)
        .join(', ');
      const popThree = POPULATION_MILESTONES.filter((m) => m.bonusTiles === 3)
        .map((m) => m.threshold)
        .join(', ');
      this.guideContent.innerHTML = `
        <div class="guide-card">
          <div class="guide-card-head"><span class="guide-card-title">🏞️ Region Carrying Capacity (Super-Linear Scaling)</span></div>
          <div class="guide-card-body">
            • Every connected biome region caps its total living animals using a super-linear curve (<strong>≈ 5 × N^1.31</strong>), rewarding larger contiguous habitats with higher wildlife density per tile:<br/>
            &nbsp;&nbsp;– <strong>1 tile:</strong> 5 max (5.0/tile) · <strong>3 tiles:</strong> 21 max (7.0/tile) · <strong>5 tiles:</strong> 41 max (8.2/tile) · <strong>10 tiles:</strong> 102 max (10.2/tile).<br/>
            • Hover any placed tile to see its region's live <strong>🐾 count / capacity</strong>. Expand a capped region to immediately unlock room for more wildlife.
          </div>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span class="guide-card-title">🎁 Population &amp; Discovery Milestones</span></div>
          <div class="guide-card-body">
            • <strong>Population Milestones (Standard mode):</strong><br/>
            &nbsp;&nbsp;– Reach <strong>${popTwo}</strong> total living animals: <strong>+2 Bonus Tiles</strong> each.<br/>
            &nbsp;&nbsp;– Reach <strong>${popThree}</strong> (and every +${POPULATION_MILESTONE_REPEAT_STEP} beyond): <strong>+${POPULATION_MILESTONE_REPEAT_BONUS} Bonus Tiles</strong> each.<br/>
            • <strong>Species Discovery:</strong> <strong>+3 Bonus Tiles</strong> the first time each of the 13 unique species spawns.<br/>
            • <strong>Biome Firsts:</strong> <strong>+2 Bonus Tiles</strong> for your first Ancient Forest and first Urban Settlement.<br/>
            • In <strong>Creative</strong> &amp; <strong>Troubleshooting</strong> modes, milestones still celebrate every achievement with no tile limit.
          </div>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span class="guide-card-title">🏡 Urban Settlements: Population Hub vs. Biodiversity</span></div>
          <div class="guide-card-body">
            • <strong>Urban Clustering:</strong> Every newly placed tile has a <strong>${TOWN_UNIQUE_PCT}%</strong> chance per unique biome type among its immediate neighbors (+<strong>${TOWN_ADJ_PCT}%</strong> per adjacent Town, max ${TOWN_MAX_PCT}%) to become a Town.<br/>
            • <strong>Urban-Adapted Boosts:</strong> Each Town hosts <strong>2 Songbirds (+1 per adjacent Town)</strong>, and supports up to <strong>+1 Rabbit</strong> (shared across adjacent Grasslands) and <strong>+1 Fox</strong> (shared across adjacent Forests) — ideal for pushing population milestones.<br/>
            • <strong>Wilderness Suppression:</strong> Tiles directly adjacent to Towns cannot host <strong>Beavers</strong> or <strong>Herons</strong>, and do not count toward <strong>Deer</strong>, <strong>Frogs</strong>, or <strong>Badgers</strong>.<br/>
            • <strong>Apex &amp; Ancient Limits:</strong> Apex Predators (<strong>Wolves, Bears, Eagles, Lynx</strong>) cannot spawn adjacent to Towns, and Town-adjacent Forests freeze their Ancient Forest counter.
          </div>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span class="guide-card-title">🌿 Game Modes, Controls &amp; Scoring</span></div>
          <div class="guide-card-body">
            • <strong>Standard Mode (30 Tiles):</strong> Begin with 30 randomized base tiles (Grassland, Forest, Water, Mountain) and earn extra tiles from both total population and species discoveries before the deck runs out.<br/>
            • <strong>Creative Mode (No Limit):</strong> Draw randomized base tiles with no deck limit and click <strong>End Run</strong> anytime to view your ecosystem summary.<br/>
            • <strong>Troubleshooting Mode (Sandbox):</strong> Pick Grassland, Forest, Water, Mountain, or any of the 4 biome Towns (Grass, Mountain, Lake, Forest) freely from the bottom tile picker (or press keys <strong>1–8</strong>) with no tile limit, and click <strong>End Run</strong> anytime to inspect your summary.<br/>
            • Hover any glowing slot to preview gained, newly discovered (gold), and disappearing (red) animals plus Town spawn chance. Left-click to place, <strong>Right-drag</strong>, <strong>Alt+drag</strong>, hold <strong>Q / E</strong>, or click <strong>⟲ / ⟳</strong> to rotate, middle-drag or use <strong>WASD / Arrows</strong> to pan, scroll or <strong>− / +</strong> to zoom, and press <strong>Space</strong> or <strong>⌖</strong> to reset view.
          </div>
        </div>
      `;
    }
  }
}
