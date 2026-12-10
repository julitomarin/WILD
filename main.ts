import * as THREE from 'three';
import { EcosystemSimulation } from './rules';
import { DioramaScene } from './scene';
import { SoundManager } from './audio';
import { UIManager } from './ui';
import {
  BIOME_META,
  Biome,
  GameMode,
  PlaceableBiome,
  PlacementResult,
  ScreenState,
  TROUBLESHOOTING_BIOMES,
  getTownLabel,
  isTownPlaceable,
} from './types';

class WildGame {
  private sim = new EcosystemSimulation('standard');
  private sound = new SoundManager();
  private ui: UIManager;
  private diorama: DioramaScene;
  private timer = new THREE.Timer();

  private screen: ScreenState = 'title';
  private paused = false;

  constructor() {
    const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;

    this.ui = new UIManager({
      onStart: (mode) => this.startGame(mode),
      onRestart: (mode) => this.restartGame(mode),
      onSelectMode: (mode) => this.switchMode(mode),
      onEndRun: () => this.endRun(),
      onSelectTile: (biome) => this.selectActiveTile(biome),
      onToggleMute: () => {
        this.sound.unlock();
        const muted = this.sound.toggleMute();
        this.updateWindowState();
        return muted;
      },
      onGuideToggle: (open) => {
        this.sound.unlock();
        if (open) this.sound.setHoverFocus(null);
      },
      onModeModalToggle: (open) => {
        this.sound.unlock();
        if (open) this.sound.setHoverFocus(null);
      },
      onGameOverModalToggle: (open) => {
        this.sound.unlock();
        if (open) this.sound.setHoverFocus(null);
        this.updateWindowState();
      },
      onZoomIn: () => this.diorama.zoomIn(),
      onZoomOut: () => this.diorama.zoomOut(),
      onZoomReset: () => this.diorama.resetZoom(),
      onRotateLeft: () => {
        this.diorama.rotateLeft();
        this.updateWindowState();
      },
      onRotateRight: () => {
        this.diorama.rotateRight();
        this.updateWindowState();
      },
      onRecenter: () => {
        this.diorama.resetPanAndRotation();
        this.updateWindowState();
      },
    });

    this.diorama = new DioramaScene(canvas, {
      onSlotClick: (cellId) => this.handlePlaceAt(cellId),
      onTileHover: (key, x, y) => {
        const canInspect = this.screen === 'playing' || this.screen === 'gameover';
        if (!key || !canInspect || this.ui.isModalOpen()) {
          this.ui.hideTooltip();
          this.ui.setLegendIdle();
          this.sound.setHoverFocus(null);
          return;
        }
        const data = this.sim.getTooltipData(key);
        if (data) {
          const tile = this.sim.tiles.get(key);
          this.ui.showTooltip(data, x, y);
          this.ui.setLegendForTile(data);
          this.sound.setHoverFocus({
            tileKey: key,
            biome: data.biome,
            species: data.animals.map((a) => a.species),
            isWater:
              data.biome === 'water' ||
              data.biome === 'river' ||
              data.biome === 'marsh' ||
              (data.biome === 'urban' &&
                (tile?.originBiome === 'water' ||
                  tile?.originBiome === 'river' ||
                  tile?.originBiome === 'marsh')),
            isUrban: data.biome === 'urban',
          });
        } else {
          this.ui.hideTooltip();
          this.ui.setLegendIdle();
          this.sound.setHoverFocus(null);
        }
      },
      onSlotHover: (cellId, x, y) => {
        if (!cellId || this.screen !== 'playing' || this.ui.isModalOpen()) {
          this.ui.hideTooltip();
          this.ui.setLegendIdle();
          return;
        }
        const preview = this.sim.previewPlacement(cellId);
        if (preview) {
          this.ui.showPlacementPreview(preview, x, y);
          this.ui.setLegendForPreview(preview);
        } else {
          this.ui.hideTooltip();
          this.ui.setLegendIdle();
        }
      },
      onSlotHoverChange: () => {
        if (this.screen === 'playing') {
          this.sound.playHover();
        }
      },
      onZoomChange: (zoom) => {
        this.ui.updateZoomLabel(zoom);
        this.sound.setZoomLevel(zoom);
        this.updateWindowState();
      },
      onPanChange: (isPanned) => {
        this.ui.updatePanState(isPanned);
        this.updateWindowState();
      },
      isInteractive: () =>
        (this.screen === 'playing' || this.screen === 'gameover') &&
        !this.paused &&
        !this.ui.isModalOpen(),
      getActiveTile: () => this.sim.activeTile,
      getPreviewTile: (cellId) => {
        const preview = this.sim.previewPlacement(cellId);
        return preview
          ? { biome: preview.resultingBiome, originBiome: preview.resultingOriginBiome }
          : null;
      },
    });

    window.addEventListener('keydown', (e) => {
      if ((this.screen !== 'playing' && this.screen !== 'gameover') || this.ui.isModalOpen()) return;
      if (e.key === '+' || e.key === '=') {
        this.diorama.zoomIn();
      } else if (e.key === '-' || e.key === '_') {
        this.diorama.zoomOut();
      } else if (e.key === '0') {
        this.diorama.resetZoom();
      } else if (e.code === 'Space') {
        e.preventDefault();
        this.diorama.resetPanAndRotation();
        this.updateWindowState();
      } else if (
        this.screen === 'playing' &&
        this.sim.mode === 'troubleshooting' &&
        e.key >= '1' &&
        e.key <= String(TROUBLESHOOTING_BIOMES.length)
      ) {
        const idx = Number(e.key) - 1;
        const biome = TROUBLESHOOTING_BIOMES[idx];
        if (biome) {
          this.selectActiveTile(biome);
        }
      }
    });

    this.syncVisualsAndHUD(new Set(), new Set());
    this.registerWindowHandle();
    this.loop(0);
  }

  public startGame(mode?: GameMode): void {
    this.sound.unlock();
    const targetMode = mode ?? this.ui.getSelectedTitleMode();
    if (targetMode !== this.sim.mode) {
      this.sim.reset(targetMode, false);
      this.syncVisualsAndHUD(new Set([this.sim.grid.centerId]), new Set());
    }
    this.screen = 'playing';
    this.ui.hideTitle();
    this.ui.hideGameOver();
    this.ui.setModeModalOpen(false);
    this.sound.playPlace(this.sim.activeTile ?? undefined);
    this.updateWindowState();
  }

  public restartGame(mode?: GameMode): void {
    this.sound.unlock();
    this.sound.setHoverFocus(null);
    this.sim.reset(mode, true);
    this.diorama.resetView();
    this.screen = 'playing';
    this.ui.hideTitle();
    this.ui.hideGameOver();
    this.ui.setModeModalOpen(false);
    this.ui.hideTooltip();
    this.syncVisualsAndHUD(new Set([this.sim.grid.centerId]), new Set(), true);
    this.sound.playPlace(this.sim.activeTile ?? undefined);
    this.updateWindowState();
  }

  public switchMode(mode: GameMode): void {
    this.restartGame(mode);
  }

  public endRun(): void {
    if (this.screen !== 'playing') return;
    if (this.sim.mode !== 'endless' && this.sim.mode !== 'troubleshooting') return;
    this.sound.unlock();
    this.sound.setHoverFocus(null);
    this.screen = 'gameover';
    this.sound.playGameOver();
    this.ui.showGameOver(
      this.sim.snapshot.totalAnimals,
      this.sim.tiles.size - 1,
      this.sim.snapshot.speciesTotals,
      this.sim.discoveredSpecies,
      this.sim.history
    );
    this.updateWindowState();
  }

  public selectActiveTile(biome: PlaceableBiome): void {
    this.sound.unlock();
    if (!this.sim.setActiveTile(biome)) return;
    this.ui.updateSelectedTile(this.sim.activeTile);
    this.diorama.updateActiveTileVisual(this.sim.activeTile);
    this.sound.playSelect();
    this.updateWindowState();
  }

  public handlePlaceAt(cellId: string): PlacementResult | null {
    if (this.screen !== 'playing') return null;
    this.sound.unlock();
    const placedBiome = this.sim.activeTile ?? undefined;
    const res = this.sim.placeActiveTile(cellId);
    if (!res) return null;

    this.ui.hideTooltip();

    const popKeys = new Set<string>([res.placedKey]);
    const transformKeys = new Set<string>(res.transformedKeys.map((t) => t.key));
    this.syncVisualsAndHUD(popKeys, transformKeys);

    if (res.regionPopulationDeltas.length > 0) {
      this.diorama.spawnRegionPopulationPulses(res.regionPopulationDeltas);
      res.regionPopulationDeltas.forEach((rd, idx) => {
        const delay = 110 + Math.min(260, idx * 65);
        setTimeout(() => {
          if (this.screen !== 'playing') return;
          const pt = this.diorama.projectRegionToScreen(rd.tileKeys, 0.58);
          this.ui.showAnimalDeltaPop(pt.x, pt.y, rd.delta);
        }, delay);
      });
    }

    // Layered audio & compact on-map symbol feedback + top-of-screen text banners
    this.sound.playPlace(placedBiome);

    if (isTownPlaceable(placedBiome)) {
      setTimeout(() => this.sound.playTransform('urban'), 90);
      this.triggerTownSpawnEffect(res.placedKey);
    }

    if (res.transformedKeys.length > 0) {
      const firstTransformBiome = res.transformedKeys[0]?.to;
      setTimeout(() => this.sound.playTransform(firstTransformBiome), 110);

      const milestoneIds = new Set(res.milestones.map((m) => m.id));
      const groupedTransforms = new Map<Biome, { count: number; customLabel?: string }>();
      res.transformedKeys.forEach((tr, idx) => {
        const existing = groupedTransforms.get(tr.to);
        const tile = this.sim.tiles.get(tr.key);
        const townLabel = tr.to === 'urban' ? getTownLabel(tile?.originBiome) : undefined;
        if (existing) {
          existing.count++;
          existing.customLabel = undefined;
        } else {
          groupedTransforms.set(tr.to, { count: 1, customLabel: townLabel });
        }
        const screenPt = this.diorama.projectCellToScreen(tr.key, 0.78);
        const meta = BIOME_META[tr.to];
        const variant =
          tr.to === 'ancient_forest' ? 'ancient' : tr.to === 'urban' ? 'urban' : undefined;
        setTimeout(() => {
          if (this.screen !== 'playing') return;
          this.ui.showWorldPop(screenPt.x, screenPt.y, meta.emoji, 'transform', variant);
        }, 80 + idx * 110);
        if (tr.to === 'urban') {
          this.triggerTownSpawnEffect(tr.key);
        }
      });

      let toastIdx = 0;
      for (const [biome, info] of groupedTransforms.entries()) {
        if (biome === 'ancient_forest' && milestoneIds.has('first_ancient_forest')) continue;
        if (biome === 'urban' && milestoneIds.has('first_urban')) continue;
        const delay = 140 + toastIdx * 280;
        setTimeout(() => this.ui.showTransformationToast(biome, info.count, info.customLabel), delay);
        toastIdx++;
      }
    }
    if (res.newAnimals.length > 0) {
      setTimeout(() => this.sound.playAnimalSpawn(), 190);
    }
    if (res.milestones.length > 0) {
      setTimeout(() => this.sound.playMilestone(), 260);
      res.milestones.forEach((m, idx) => {
        setTimeout(() => {
          this.ui.showMilestoneToast(m);
          if (m.bonusTiles > 0) {
            this.ui.showDeckBonusPop(m.bonusTiles, idx);
          }
        }, 220 + idx * 350);
      });
    }

    if (res.gameOver) {
      this.screen = 'gameover';
      setTimeout(() => {
        if (this.screen !== 'gameover') return;
        this.sound.playGameOver();
        this.ui.showGameOver(
          this.sim.snapshot.totalAnimals,
          this.sim.tiles.size - 1,
          this.sim.snapshot.speciesTotals,
          this.sim.discoveredSpecies,
          this.sim.history
        );
        this.updateWindowState();
      }, 450);
    }

    this.updateWindowState();
    return res;
  }

  private triggerTownSpawnEffect(townCellId: string): void {
    const neighborIds = this.sim.grid.getNeighborIds(townCellId);
    const affectedNeighbors: Array<{ key: string; kind: 'boost' | 'suppress' | 'mixed' }> = [];
    const badgeJobs: Array<{
      cellId: string;
      text: string;
      kind: 'boost' | 'suppress';
      yOffset: number;
      delayMs: number;
    }> = [];

    let neighborIdx = 0;
    for (const nk of neighborIds) {
      const nt = this.sim.tiles.get(nk);
      if (!nt) continue;
      const baseDelay = 240 + neighborIdx * 65;
      neighborIdx++;

      if (nt.biome === 'urban') {
        affectedNeighbors.push({ key: nk, kind: 'boost' });
        badgeJobs.push({
          cellId: nk,
          text: '🐦+',
          kind: 'boost',
          yOffset: 0.72,
          delayMs: baseDelay,
        });
      } else if (nt.biome === 'grassland') {
        affectedNeighbors.push({ key: nk, kind: 'boost' });
        badgeJobs.push({
          cellId: nk,
          text: '🐇+',
          kind: 'boost',
          yOffset: 0.72,
          delayMs: baseDelay,
        });
      } else if (nt.biome === 'forest' || nt.biome === 'ancient_forest') {
        affectedNeighbors.push({ key: nk, kind: 'mixed' });
        badgeJobs.push({
          cellId: nk,
          text: '🦊+',
          kind: 'boost',
          yOffset: 0.82,
          delayMs: baseDelay,
        });
        badgeJobs.push({
          cellId: nk,
          text: '🚫',
          kind: 'suppress',
          yOffset: 0.34,
          delayMs: baseDelay + 160,
        });
      } else if (nt.biome === 'mountain') {
        affectedNeighbors.push({ key: nk, kind: 'suppress' });
        badgeJobs.push({
          cellId: nk,
          text: '🚫',
          kind: 'suppress',
          yOffset: 0.74,
          delayMs: baseDelay,
        });
      } else {
        // marsh, highland, water, river — wilderness species suppressed
        affectedNeighbors.push({ key: nk, kind: 'suppress' });
        badgeJobs.push({
          cellId: nk,
          text: '🚫',
          kind: 'suppress',
          yOffset: 0.68,
          delayMs: baseDelay,
        });
      }
    }

    this.diorama.spawnTownAura(townCellId, affectedNeighbors);

    for (const job of badgeJobs) {
      setTimeout(() => {
        if (this.screen !== 'playing') return;
        const pt = this.diorama.projectCellToScreen(job.cellId, job.yOffset);
        this.ui.showTownEffectBadge(pt.x, pt.y, job.text, job.kind);
      }, job.delayMs);
    }
  }

  private syncAudioBoardState(): void {
    let waterTileCount = 0;
    let lakeTileCount = 0;
    let riverTileCount = 0;
    let marshTileCount = 0;
    let urbanTileCount = 0;

    for (const tile of this.sim.tiles.values()) {
      if (tile.biome === 'water') {
        waterTileCount++;
        lakeTileCount++;
      } else if (tile.biome === 'river') {
        waterTileCount++;
        riverTileCount++;
      } else if (tile.biome === 'marsh') {
        waterTileCount++;
        marshTileCount++;
      } else if (tile.biome === 'urban') {
        urbanTileCount++;
        if (tile.originBiome === 'water' || tile.originBiome === 'river') {
          waterTileCount++;
          lakeTileCount++;
        } else if (tile.originBiome === 'marsh') {
          waterTileCount++;
          marshTileCount++;
        }
      }
    }

    this.sound.updateBoardState({
      speciesCounts: this.sim.snapshot.speciesTotals,
      waterTileCount,
      lakeTileCount,
      riverTileCount,
      marshTileCount,
      urbanTileCount,
    });
  }

  private syncVisualsAndHUD(
    popKeys: Set<string>,
    transformKeys: Set<string>,
    forceRebuildAll = false
  ): void {
    const validSlots = this.sim.getValidSlots();
    this.diorama.syncBoard(
      this.sim.grid,
      this.sim.tiles,
      validSlots,
      this.sim.activeTile,
      this.sim.snapshot,
      popKeys,
      transformKeys,
      forceRebuildAll
    );
    this.ui.updateHUD(
      this.sim.mode,
      this.sim.getRemainingDeckCount(),
      this.sim.tiles.size - 1,
      this.sim.snapshot.totalAnimals,
      this.sim.activeTile,
      this.sim.snapshot.speciesTotals,
      this.sim.discoveredSpecies
    );
    this.syncAudioBoardState();
  }

  private updateWindowState(): void {
    if (!window.game) return;
    const audioDbg = this.sound.getDebugState();
    window.game.state = {
      screen: this.screen,
      mode: this.sim.mode,
      score: this.sim.snapshot.totalAnimals,
      deckRemaining: this.sim.getRemainingDeckCount(),
      activeTile: this.sim.activeTile,
      tilesPlaced: this.sim.tiles.size,
      turn: this.sim.turn,
      speciesCounts: { ...this.sim.snapshot.speciesTotals },
      discoveredSpecies: Array.from(this.sim.discoveredSpecies),
      historyLength: this.sim.history.length,
      validSlotsCount: this.sim.getValidSlots().length,
      zoom: Math.round(this.diorama.getZoom() * 100) / 100,
      panOffset: this.diorama.getPanOffset(),
      isPanned: this.diorama.isViewModified(),
      cameraYaw: this.diorama.getYawDegrees(),
      gameOverModalOpen: this.ui.isGameOverOpen(),
      season: this.diorama.getSeasonName(),
      seasonPhase: Math.round(this.diorama.getSeasonPhase() * 100) / 100,
      audio: {
        muted: audioDbg.muted,
        zoomGain: audioDbg.zoomGain,
        waterTileCount: audioDbg.waterTileCount,
        urbanTileCount: audioDbg.urbanTileCount,
        activeSpeciesCount: audioDbg.activeSpeciesCount,
        hoveredTileKey: audioDbg.hoveredTileKey,
      },
    };
  }

  private registerWindowHandle(): void {
    const audioDbg = this.sound.getDebugState();
    window.game = {
      state: {
        screen: this.screen,
        mode: this.sim.mode,
        score: this.sim.snapshot.totalAnimals,
        deckRemaining: this.sim.getRemainingDeckCount(),
        activeTile: this.sim.activeTile,
        tilesPlaced: this.sim.tiles.size,
        turn: this.sim.turn,
        speciesCounts: { ...this.sim.snapshot.speciesTotals },
        discoveredSpecies: Array.from(this.sim.discoveredSpecies),
        historyLength: this.sim.history.length,
        validSlotsCount: this.sim.getValidSlots().length,
        zoom: Math.round(this.diorama.getZoom() * 100) / 100,
        panOffset: this.diorama.getPanOffset(),
        isPanned: this.diorama.isViewModified(),
        cameraYaw: this.diorama.getYawDegrees(),
        gameOverModalOpen: this.ui.isGameOverOpen(),
        season: this.diorama.getSeasonName(),
        seasonPhase: Math.round(this.diorama.getSeasonPhase() * 100) / 100,
        audio: {
          muted: audioDbg.muted,
          zoomGain: audioDbg.zoomGain,
          waterTileCount: audioDbg.waterTileCount,
          urbanTileCount: audioDbg.urbanTileCount,
          activeSpeciesCount: audioDbg.activeSpeciesCount,
          hoveredTileKey: audioDbg.hoveredTileKey,
        },
      },
      sim: (seconds: number) => {
        const steps = Math.max(1, Math.round(seconds * 60));
        const stepDt = seconds / steps;
        for (let i = 0; i < steps; i++) {
          this.diorama.step(stepDt);
        }
        this.diorama.render();
        this.updateWindowState();
      },
      pause: () => {
        this.paused = true;
      },
      resume: () => {
        this.paused = false;
      },
      start: (mode?: GameMode) => this.startGame(mode),
      restart: (mode?: GameMode) => this.restartGame(mode),
      setMode: (mode: GameMode) => this.switchMode(mode),
      endRun: () => this.endRun(),
      setActiveTile: (biome: PlaceableBiome) => this.selectActiveTile(biome),
      placeAt: (cellId: string) => this.handlePlaceAt(cellId),
      previewAt: (cellId: string) => this.sim.previewPlacement(cellId),
      getValidSlots: () => this.sim.getValidSlots(),
      setZoom: (zoom: number) => {
        this.diorama.setZoom(zoom);
        this.diorama.step(0.5);
        this.diorama.render();
        this.updateWindowState();
      },
      panBy: (dx: number, dz: number) => {
        this.diorama.panByWorld(dx, dz);
        this.diorama.step(0.5);
        this.diorama.render();
        this.updateWindowState();
      },
      rotateBy: (radians: number) => {
        this.diorama.rotateBy(radians);
        this.diorama.step(0.5);
        this.diorama.render();
        this.updateWindowState();
      },
      setYaw: (radians: number) => {
        this.diorama.setYaw(radians);
        this.diorama.step(0.5);
        this.diorama.render();
        this.updateWindowState();
      },
      resetView: () => {
        this.diorama.resetPanAndRotation();
        this.diorama.step(0.5);
        this.diorama.render();
        this.updateWindowState();
      },
      setSeasonPhase: (phase: number) => {
        this.diorama.setSeasonPhase(phase);
        this.diorama.render();
        this.updateWindowState();
      },
      debugSetTile: (cellId: string, biome: Biome, originBiome?: Biome) => {
        if (!this.sim.grid.cells.has(cellId)) return;
        this.sim.tiles.set(cellId, {
          key: cellId,
          biome,
          originBiome,
          undisturbedTurns: 0,
          frozenUndisturbed: false,
          placedTurn: this.sim.turn,
        });
        this.sim.snapshot = this.sim.evaluateEcosystem();
        this.syncVisualsAndHUD(new Set(), new Set([cellId]));
        if (biome === 'urban' && this.screen === 'playing') {
          this.triggerTownSpawnEffect(cellId);
          this.diorama.step(0.45);
        } else {
          this.diorama.step(1.0);
        }
        this.diorama.render();
        this.updateWindowState();
      },
    };
  }

  private loop = (time: number): void => {
    requestAnimationFrame(this.loop);
    this.timer.update(time);
    const dt = Math.min(this.timer.getDelta(), 0.05);
    if (!this.paused) {
      this.diorama.step(dt);
      this.updateWindowState();
    }
    this.diorama.render();
  };
}

document.fonts.ready.finally(() => {
  new WildGame();
});
