import { ALL_SPECIES, Biome, PlaceableBiome, SpeciesId, isTownPlaceable } from './types';

export interface AmbientBoardState {
  speciesCounts: Record<SpeciesId, number>;
  waterTileCount: number;
  lakeTileCount: number;
  riverTileCount: number;
  marshTileCount: number;
  urbanTileCount: number;
}

export interface AmbientHoverFocus {
  tileKey: string;
  biome: Biome;
  species: SpeciesId[];
  isWater: boolean;
  isUrban: boolean;
}

export interface AudioDebugState {
  unlocked: boolean;
  muted: boolean;
  contextState: AudioContextState | 'uninitialized';
  zoomLevel: number;
  zoomGain: number;
  waterTileCount: number;
  urbanTileCount: number;
  activeSpeciesCount: number;
  hoveredTileKey: string | null;
  hoveredBiome: Biome | null;
  hoveredSpeciesCount: number;
}

function emptySpeciesCounts(): Record<SpeciesId, number> {
  const counts = {} as Record<SpeciesId, number>;
  for (const s of ALL_SPECIES) counts[s] = 0;
  return counts;
}

/**
 * Pure Web Audio API procedural soundscape & cozy tabletop audio cues.
 * Zero constant white-noise / wind drones: all ambient audio is dynamically driven
 * by living animal species, water tiles, and urban settlements on the board,
 * with smooth hover-region focus and camera-zoom volume scaling.
 */
export class SoundManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private animalBus: GainNode | null = null;
  private waterBus: GainNode | null = null;
  private urbanBus: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private sharedNoiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private unlocked = false;
  private ambientStarted = false;
  private disposed = false;

  private animalTimer: number | null = null;
  private waterTimer: number | null = null;
  private urbanTimer: number | null = null;
  private hoverCueTimer: number | null = null;
  private muteSuspendTimer: number | null = null;

  private zoomLevel = 1.0;
  private lastSpeciesCalled: SpeciesId | null = null;
  private lastHoverCueAt = 0;
  private lastWaterCueAt = 0;
  private lastUrbanCueAt = 0;

  private boardState: AmbientBoardState = {
    speciesCounts: emptySpeciesCounts(),
    waterTileCount: 0,
    lakeTileCount: 0,
    riverTileCount: 0,
    marshTileCount: 0,
    urbanTileCount: 0,
  };

  private hoverFocus: AmbientHoverFocus | null = null;

  private handleVisibilityChange = (): void => {
    if (!this.ctx || this.disposed) return;
    if (document.hidden) {
      this.clearAmbientTimers();
      if (this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    } else if (!this.muted) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.ambientStarted) {
        this.startSchedulers();
      }
    }
  };

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  public unlock(): void {
    if (this.disposed) return;
    if (this.unlocked) {
      if (this.ctx && !this.muted && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    this.unlocked = true;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      const now = this.ctx.currentTime;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.muted ? 0 : 1, now);
      this.masterGain.connect(this.ctx.destination);

      this.ambientGain = this.ctx.createGain();
      this.ambientGain.gain.setValueAtTime(0.0001, now);
      this.ambientGain.connect(this.masterGain);

      this.animalBus = this.ctx.createGain();
      this.animalBus.gain.setValueAtTime(1.0, now);
      this.animalBus.connect(this.ambientGain);

      this.waterBus = this.ctx.createGain();
      this.waterBus.gain.setValueAtTime(1.0, now);
      this.waterBus.connect(this.ambientGain);

      this.urbanBus = this.ctx.createGain();
      this.urbanBus.gain.setValueAtTime(1.0, now);
      this.urbanBus.connect(this.ambientGain);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.setValueAtTime(1.0, now);
      this.sfxGain.connect(this.masterGain);

      this.sharedNoiseBuffer = this.createShortNoiseBuffer(this.ctx);

      if (this.muted) {
        this.ctx.suspend().catch(() => {});
      } else if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }

      this.startAmbientSoundscape();
      this.applyFocusGains();
    } catch {
      this.ctx = null;
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.muteSuspendTimer !== null) {
      window.clearTimeout(this.muteSuspendTimer);
      this.muteSuspendTimer = null;
    }

    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, now, 0.03);

      if (this.muted) {
        this.clearAmbientTimers();
        this.muteSuspendTimer = window.setTimeout(() => {
          this.muteSuspendTimer = null;
          if (this.muted && this.ctx && this.ctx.state === 'running') {
            this.ctx.suspend().catch(() => {});
          }
        }, 140);
      } else {
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        if (this.ambientStarted && !document.hidden) {
          this.startSchedulers();
        }
      }
    }
    return this.muted;
  }

  public updateBoardState(next: AmbientBoardState): void {
    this.boardState = {
      speciesCounts: { ...next.speciesCounts },
      waterTileCount: next.waterTileCount,
      lakeTileCount: next.lakeTileCount,
      riverTileCount: next.riverTileCount,
      marshTileCount: next.marshTileCount,
      urbanTileCount: next.urbanTileCount,
    };
    this.applyFocusGains();
  }

  public setZoomLevel(zoom: number): void {
    this.zoomLevel = Math.max(0.45, Math.min(2.6, zoom));
    this.applyFocusGains();
  }

  public setHoverFocus(focus: AmbientHoverFocus | null): void {
    const prevKey = this.hoverFocus?.tileKey ?? null;
    const nextKey = focus?.tileKey ?? null;
    const prevSpeciesSig = this.hoverFocus ? this.hoverFocus.species.join(',') : '';
    const nextSpeciesSig = focus ? focus.species.join(',') : '';

    if (prevKey === nextKey && prevSpeciesSig === nextSpeciesSig) {
      return;
    }

    this.hoverFocus = focus
      ? {
          tileKey: focus.tileKey,
          biome: focus.biome,
          species: [...focus.species],
          isWater: focus.isWater,
          isUrban: focus.isUrban,
        }
      : null;

    this.applyFocusGains();

    if (this.hoverCueTimer !== null) {
      window.clearTimeout(this.hoverCueTimer);
      this.hoverCueTimer = null;
    }

    if (!focus || this.muted || document.hidden || !this.ctx || this.ctx.state !== 'running') {
      return;
    }

    // Gently nudge a focused vocalization / water / urban cue when hovering onto a new tile
    const nowMs = performance.now();
    if (nextKey !== prevKey && nowMs - this.lastHoverCueAt > 1400) {
      this.hoverCueTimer = window.setTimeout(() => {
        this.hoverCueTimer = null;
        if (!this.hoverFocus || this.hoverFocus.tileKey !== nextKey) return;
        if (this.muted || document.hidden || !this.ctx || this.ctx.state !== 'running') return;

        const hoveredLiving = this.hoverFocus.species.filter(
          (sp) => (this.boardState.speciesCounts[sp] ?? 0) > 0
        );
        if (hoveredLiving.length > 0) {
          const picked = hoveredLiving[Math.floor(Math.random() * hoveredLiving.length)];
          this.lastHoverCueAt = performance.now();
          this.lastSpeciesCalled = picked;
          this.playSpeciesCall(picked, 1.32);
        } else if (this.hoverFocus.isWater && performance.now() - this.lastWaterCueAt > 1300) {
          this.lastHoverCueAt = performance.now();
          this.lastWaterCueAt = performance.now();
          this.playWaterAccent(this.hoverFocus.biome);
        } else if (this.hoverFocus.isUrban && performance.now() - this.lastUrbanCueAt > 1600) {
          this.lastHoverCueAt = performance.now();
          this.lastUrbanCueAt = performance.now();
          this.playUrbanAccent();
        }
      }, 220);
    }
  }

  public getDebugState(): AudioDebugState {
    let activeSpeciesCount = 0;
    for (const s of ALL_SPECIES) {
      if ((this.boardState.speciesCounts[s] ?? 0) > 0) activeSpeciesCount++;
    }
    return {
      unlocked: this.unlocked,
      muted: this.muted,
      contextState: this.ctx ? this.ctx.state : 'uninitialized',
      zoomLevel: Math.round(this.zoomLevel * 100) / 100,
      zoomGain: Math.round(this.computeZoomGain() * 100) / 100,
      waterTileCount: this.boardState.waterTileCount,
      urbanTileCount: this.boardState.urbanTileCount,
      activeSpeciesCount,
      hoveredTileKey: this.hoverFocus?.tileKey ?? null,
      hoveredBiome: this.hoverFocus?.biome ?? null,
      hoveredSpeciesCount: this.hoverFocus?.species.length ?? 0,
    };
  }

  public stopAmbient(): void {
    this.clearAmbientTimers();
    this.ambientStarted = false;
    if (this.ctx && this.ambientGain) {
      const now = this.ctx.currentTime;
      this.ambientGain.gain.cancelScheduledValues(now);
      this.ambientGain.gain.setTargetAtTime(0.0001, now, 0.05);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.clearAmbientTimers();
    if (this.muteSuspendTimer !== null) {
      window.clearTimeout(this.muteSuspendTimer);
      this.muteSuspendTimer = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    try {
      this.animalBus?.disconnect();
      this.waterBus?.disconnect();
      this.urbanBus?.disconnect();
      this.ambientGain?.disconnect();
      this.sfxGain?.disconnect();
      this.masterGain?.disconnect();
    } catch {
      // Ignore disconnect errors on teardown
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.sharedNoiseBuffer = null;
  }

  private clearAmbientTimers(): void {
    if (this.animalTimer !== null) {
      window.clearTimeout(this.animalTimer);
      this.animalTimer = null;
    }
    if (this.waterTimer !== null) {
      window.clearTimeout(this.waterTimer);
      this.waterTimer = null;
    }
    if (this.urbanTimer !== null) {
      window.clearTimeout(this.urbanTimer);
      this.urbanTimer = null;
    }
    if (this.hoverCueTimer !== null) {
      window.clearTimeout(this.hoverCueTimer);
      this.hoverCueTimer = null;
    }
  }

  private computeZoomGain(): number {
    // 0.78x when zoomed far out (0.45), 1.0x at default (1.0), up to 1.45x when zoomed in (2.6)
    if (this.zoomLevel <= 1.0) {
      const t = Math.max(0, (this.zoomLevel - 0.45) / 0.55);
      return 0.78 + t * 0.22;
    }
    const t = Math.min(1, (this.zoomLevel - 1.0) / 1.6);
    return 1.0 + t * 0.45;
  }

  private applyFocusGains(): void {
    if (!this.ctx || !this.ambientGain || !this.animalBus || !this.waterBus || !this.urbanBus) {
      return;
    }
    const now = this.ctx.currentTime;
    const zoomScale = this.computeZoomGain();
    const ambientTarget = this.ambientStarted ? 0.9 * zoomScale : 0.0001;
    this.ambientGain.gain.setTargetAtTime(ambientTarget, now, 0.14);

    const hoveringAnimals = (this.hoverFocus?.species.length ?? 0) > 0;
    const hoveringWater = Boolean(this.hoverFocus?.isWater);
    const hoveringUrban = Boolean(this.hoverFocus?.isUrban);

    const animalFocusGain = hoveringAnimals ? 1.18 : 1.0;
    const waterBase =
      this.boardState.waterTileCount > 0
        ? Math.min(1.25, 0.72 + this.boardState.waterTileCount * 0.07)
        : 0.0001;
    const waterFocusGain = hoveringWater ? waterBase * 1.42 : waterBase;

    const urbanBase =
      this.boardState.urbanTileCount > 0
        ? Math.min(1.28, 0.75 + this.boardState.urbanTileCount * 0.09)
        : 0.0001;
    const urbanFocusGain = hoveringUrban ? urbanBase * 1.42 : urbanBase;

    this.animalBus.gain.setTargetAtTime(animalFocusGain, now, 0.12);
    this.waterBus.gain.setTargetAtTime(waterFocusGain, now, 0.12);
    this.urbanBus.gain.setTargetAtTime(urbanFocusGain, now, 0.12);
  }

  private ensureReady(): AudioContext | null {
    if (this.disposed || this.muted || !this.ctx || !this.sfxGain) return null;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private createShortNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = sampleRate; // 1.0s buffer, used only for brief enveloped transients
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private startAmbientSoundscape(): void {
    if (this.ambientStarted || !this.ctx || !this.ambientGain) return;
    this.ambientStarted = true;
    this.applyFocusGains();
    if (!this.muted && !document.hidden) {
      this.startSchedulers();
    }
  }

  private startSchedulers(): void {
    if (this.animalTimer === null) this.scheduleNextAnimalCall(1400);
    if (this.waterTimer === null) this.scheduleNextWaterSound(1800);
    if (this.urbanTimer === null) this.scheduleNextUrbanSound(2400);
  }

  // ---------------------------------------------------------------------------
  // Dynamic board-driven schedulers (animals, water, urban)
  // ---------------------------------------------------------------------------

  private scheduleNextAnimalCall(overrideDelayMs?: number): void {
    if (this.disposed || this.muted) return;
    const totalAnimals = this.getTotalLivingAnimals();
    let delayMs: number;
    if (overrideDelayMs !== undefined) {
      delayMs = overrideDelayMs;
    } else if (totalAnimals <= 0) {
      delayMs = 2400;
    } else if (totalAnimals <= 5) {
      delayMs = 4200 + Math.random() * 3200;
    } else if (totalAnimals <= 25) {
      delayMs = 2700 + Math.random() * 2500;
    } else {
      delayMs = 1850 + Math.random() * 1950;
    }

    this.animalTimer = window.setTimeout(() => {
      this.animalTimer = null;
      if (this.disposed || this.muted) return;
      if (!document.hidden && this.ctx && this.ctx.state === 'running') {
        const picked = this.pickWeightedSpecies();
        if (picked) {
          this.lastSpeciesCalled = picked;
          const isHovered = this.hoverFocus?.species.includes(picked) ?? false;
          this.playSpeciesCall(picked, isHovered ? 1.35 : 1.0);
        }
      }
      this.scheduleNextAnimalCall();
    }, delayMs);
  }

  private scheduleNextWaterSound(overrideDelayMs?: number): void {
    if (this.disposed || this.muted) return;
    const count = this.boardState.waterTileCount;
    let delayMs: number;
    if (overrideDelayMs !== undefined) {
      delayMs = overrideDelayMs;
    } else if (count <= 0) {
      delayMs = 2500;
    } else if (count <= 2) {
      delayMs = 2600 + Math.random() * 2000;
    } else if (count <= 8) {
      delayMs = 1650 + Math.random() * 1550;
    } else {
      delayMs = 1150 + Math.random() * 1150;
    }
    if (this.hoverFocus?.isWater && count > 0) {
      delayMs *= 0.78;
    }

    this.waterTimer = window.setTimeout(() => {
      this.waterTimer = null;
      if (this.disposed || this.muted) return;
      if (
        !document.hidden &&
        this.ctx &&
        this.ctx.state === 'running' &&
        this.boardState.waterTileCount > 0
      ) {
        this.lastWaterCueAt = performance.now();
        this.playWaterAccent(this.hoverFocus?.isWater ? this.hoverFocus.biome : undefined);
      }
      this.scheduleNextWaterSound();
    }, delayMs);
  }

  private scheduleNextUrbanSound(overrideDelayMs?: number): void {
    if (this.disposed || this.muted) return;
    const count = this.boardState.urbanTileCount;
    let delayMs: number;
    if (overrideDelayMs !== undefined) {
      delayMs = overrideDelayMs;
    } else if (count <= 0) {
      delayMs = 2600;
    } else if (count <= 2) {
      delayMs = 3400 + Math.random() * 2800;
    } else if (count <= 6) {
      delayMs = 2400 + Math.random() * 2000;
    } else {
      delayMs = 1800 + Math.random() * 1600;
    }
    if (this.hoverFocus?.isUrban && count > 0) {
      delayMs *= 0.78;
    }

    this.urbanTimer = window.setTimeout(() => {
      this.urbanTimer = null;
      if (this.disposed || this.muted) return;
      if (
        !document.hidden &&
        this.ctx &&
        this.ctx.state === 'running' &&
        this.boardState.urbanTileCount > 0
      ) {
        this.lastUrbanCueAt = performance.now();
        this.playUrbanAccent();
      }
      this.scheduleNextUrbanSound();
    }, delayMs);
  }

  private getTotalLivingAnimals(): number {
    let total = 0;
    for (const s of ALL_SPECIES) {
      total += this.boardState.speciesCounts[s] ?? 0;
    }
    return total;
  }

  private pickWeightedSpecies(): SpeciesId | null {
    const candidates: Array<{ species: SpeciesId; weight: number }> = [];
    let totalWeight = 0;
    const hoveredSet = new Set(this.hoverFocus?.species ?? []);

    for (const s of ALL_SPECIES) {
      const count = this.boardState.speciesCounts[s] ?? 0;
      if (count <= 0) continue;
      let weight = Math.sqrt(count);
      if (hoveredSet.has(s)) {
        weight *= 3.5;
      }
      if (s === this.lastSpeciesCalled) {
        weight *= 0.35;
      }
      candidates.push({ species: s, weight });
      totalWeight += weight;
    }

    if (candidates.length === 0 || totalWeight <= 0) return null;
    let r = Math.random() * totalWeight;
    for (const c of candidates) {
      r -= c.weight;
      if (r <= 0) return c.species;
    }
    return candidates[candidates.length - 1].species;
  }

  // ---------------------------------------------------------------------------
  // Low-level self-cleaning Web Audio synthesis helpers
  // ---------------------------------------------------------------------------

  private spawnNoiseBurst(
    dest: AudioNode,
    startTime: number,
    duration: number,
    peakGain: number,
    filterType: BiquadFilterType,
    startFreq: number,
    endFreq: number,
    q = 1.2,
    attackFrac = 0.25
  ): void {
    if (!this.ctx || !this.sharedNoiseBuffer) return;
    const ctx = this.ctx;

    const src = ctx.createBufferSource();
    src.buffer = this.sharedNoiseBuffer;
    const maxOffset = Math.max(0, this.sharedNoiseBuffer.duration - duration - 0.05);
    const offset = maxOffset > 0 ? Math.random() * maxOffset : 0;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, startTime);
    filter.frequency.setValueAtTime(Math.max(40, startFreq), startTime);
    if (endFreq !== startFreq) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), startTime + duration);
    }

    const gain = ctx.createGain();
    const attackEnd = startTime + Math.max(0.008, duration * attackFrac);
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, attackEnd);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    };

    src.start(startTime, offset, duration + 0.02);
  }

  private spawnAmbientTone(
    dest: AudioNode,
    opts: {
      startTime: number;
      duration: number;
      startFreq: number;
      midFreq?: number;
      endFreq?: number;
      peakGain: number;
      type?: OscillatorType;
      filterType?: BiquadFilterType;
      filterFreq?: number;
      filterQ?: number;
      attackFrac?: number;
      vibratoHz?: number;
      vibratoDepth?: number;
    }
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const {
      startTime,
      duration,
      startFreq,
      midFreq,
      endFreq,
      peakGain,
      type = 'sine',
      filterType,
      filterFreq,
      filterQ = 1.5,
      attackFrac = 0.2,
      vibratoHz,
      vibratoDepth,
    } = opts;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(30, startFreq), startTime);
    if (midFreq !== undefined && endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, midFreq), startTime + duration * 0.45);
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), startTime + duration);
    } else if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), startTime + duration);
    }

    let lfo: OscillatorNode | null = null;
    let lfoGain: GainNode | null = null;
    if (vibratoHz && vibratoDepth) {
      lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(vibratoHz, startTime);
      lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(vibratoDepth, startTime);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      lfo.start(startTime);
      lfo.stop(startTime + duration + 0.03);
    }

    const gain = ctx.createGain();
    const attackTime = startTime + Math.max(0.01, duration * attackFrac);
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, attackTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    let filter: BiquadFilterNode | null = null;
    if (filterType && filterFreq) {
      filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(filterFreq, startTime);
      filter.Q.setValueAtTime(filterQ, startTime);
      osc.connect(filter);
      filter.connect(gain);
    } else {
      osc.connect(gain);
    }
    gain.connect(dest);

    osc.onended = () => {
      try {
        osc.disconnect();
        filter?.disconnect();
        gain.disconnect();
        lfo?.disconnect();
        lfoGain?.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    };

    osc.start(startTime);
    osc.stop(startTime + duration + 0.03);
  }

  // ---------------------------------------------------------------------------
  // Species-specific procedural vocalizations (all 13 WILD species)
  // ---------------------------------------------------------------------------

  private playSpeciesCall(species: SpeciesId, gainScale = 1.0): void {
    if (!this.ctx || !this.animalBus) return;
    const now = this.ctx.currentTime;
    const bus = this.animalBus;
    const g = gainScale;

    switch (species) {
      case 'songbirds': {
        // Bright melodic chirps/trills (2-4 crisp notes)
        const base = 1950 + Math.random() * 950;
        const notes = 2 + Math.floor(Math.random() * 3);
        for (let i = 0; i < notes; i++) {
          const t = now + i * (0.095 + Math.random() * 0.045);
          const dur = 0.065 + Math.random() * 0.04;
          const f0 = base * (1 + (i % 2) * 0.16);
          const fMid = f0 * (1.12 + Math.random() * 0.14);
          const fEnd = f0 * (0.88 + Math.random() * 0.26);
          this.spawnAmbientTone(bus, {
            startTime: t,
            duration: dur,
            startFreq: f0,
            midFreq: fMid,
            endFreq: fEnd,
            peakGain: 0.022 * g,
            type: 'sine',
            attackFrac: 0.2,
          });
        }
        break;
      }

      case 'ducks': {
        // Nasal playful quacks (2-3 formant-filtered downward quacks)
        const quacks = 2 + (Math.random() < 0.45 ? 1 : 0);
        const base = 265 + Math.random() * 55;
        for (let i = 0; i < quacks; i++) {
          const t = now + i * (0.16 + Math.random() * 0.05);
          const dur = 0.095 + Math.random() * 0.035;
          this.spawnAmbientTone(bus, {
            startTime: t,
            duration: dur,
            startFreq: base * (1.06 - i * 0.04),
            endFreq: base * 0.78,
            peakGain: 0.032 * g,
            type: 'sawtooth',
            filterType: 'bandpass',
            filterFreq: 980 + Math.random() * 180,
            filterQ: 4.5,
            attackFrac: 0.14,
          });
        }
        break;
      }

      case 'herons': {
        // Low resonant reedy wetland squawk / croon
        const notes = Math.random() < 0.4 ? 2 : 1;
        for (let i = 0; i < notes; i++) {
          const t = now + i * 0.34;
          const dur = 0.24 + Math.random() * 0.09;
          this.spawnAmbientTone(bus, {
            startTime: t,
            duration: dur,
            startFreq: 255 + Math.random() * 35,
            midFreq: 220,
            endFreq: 185,
            peakGain: 0.028 * g,
            type: 'sawtooth',
            filterType: 'bandpass',
            filterFreq: 640,
            filterQ: 3.6,
            attackFrac: 0.18,
          });
        }
        break;
      }

      case 'eagles': {
        // Distant high soaring mountain cry
        const dur = 0.56 + Math.random() * 0.22;
        const fStart = 2450 + Math.random() * 350;
        this.spawnAmbientTone(bus, {
          startTime: now,
          duration: dur,
          startFreq: fStart,
          midFreq: fStart * 1.18,
          endFreq: fStart * 0.72,
          peakGain: 0.018 * g,
          type: 'sine',
          attackFrac: 0.15,
          vibratoHz: 18,
          vibratoDepth: 32,
        });
        this.spawnAmbientTone(bus, {
          startTime: now + 0.02,
          duration: dur * 0.85,
          startFreq: fStart * 0.5,
          endFreq: fStart * 0.36,
          peakGain: 0.008 * g,
          type: 'triangle',
          attackFrac: 0.2,
        });
        break;
      }

      case 'frogs': {
        // Rhythmic wetland croaks ("rib-bit")
        const croaks = 2 + (Math.random() < 0.4 ? 1 : 0);
        const base = 115 + Math.random() * 35;
        for (let i = 0; i < croaks; i++) {
          const t = now + i * (0.21 + Math.random() * 0.06);
          const dur = 0.12 + Math.random() * 0.04;
          this.spawnAmbientTone(bus, {
            startTime: t,
            duration: dur,
            startFreq: base,
            midFreq: base * 1.48,
            endFreq: base * 1.15,
            peakGain: 0.036 * g,
            type: 'sawtooth',
            filterType: 'bandpass',
            filterFreq: 480 + i * 70,
            filterQ: 5.2,
            attackFrac: 0.15,
            vibratoHz: 32,
            vibratoDepth: 14,
          });
        }
        break;
      }

      case 'rabbits': {
        // Gentle grass rustle + soft tiny squeak
        this.spawnNoiseBurst(bus, now, 0.14, 0.018 * g, 'bandpass', 2600, 1800, 1.8, 0.3);
        const squeaks = Math.random() < 0.5 ? 2 : 1;
        for (let i = 0; i < squeaks; i++) {
          const t = now + 0.08 + i * 0.11;
          this.spawnAmbientTone(bus, {
            startTime: t,
            duration: 0.055,
            startFreq: 2750 + Math.random() * 350,
            midFreq: 3350,
            endFreq: 2550,
            peakGain: 0.014 * g,
            type: 'sine',
            attackFrac: 0.22,
          });
        }
        break;
      }

      case 'badgers': {
        // Soft earthy double-snuffle + low woody grunt
        this.spawnNoiseBurst(bus, now, 0.065, 0.024 * g, 'bandpass', 480, 320, 2.2, 0.25);
        this.spawnNoiseBurst(bus, now + 0.11, 0.075, 0.022 * g, 'bandpass', 440, 290, 2.2, 0.25);
        this.spawnAmbientTone(bus, {
          startTime: now + 0.2,
          duration: 0.14,
          startFreq: 142,
          endFreq: 96,
          peakGain: 0.03 * g,
          type: 'triangle',
          filterType: 'lowpass',
          filterFreq: 340,
          attackFrac: 0.2,
        });
        break;
      }

      case 'beavers': {
        // Gentle woody gnaw taps OR soft tail-slap water plop
        if (Math.random() < 0.55) {
          const taps = 3 + Math.floor(Math.random() * 2);
          for (let i = 0; i < taps; i++) {
            const t = now + i * (0.085 + Math.random() * 0.03);
            this.spawnNoiseBurst(bus, t, 0.028, 0.026 * g, 'bandpass', 1150, 750, 3.2, 0.12);
          }
        } else {
          this.spawnAmbientTone(bus, {
            startTime: now,
            duration: 0.11,
            startFreq: 165,
            endFreq: 68,
            peakGain: 0.034 * g,
            type: 'sine',
            attackFrac: 0.1,
          });
          this.spawnNoiseBurst(bus, now + 0.02, 0.22, 0.024 * g, 'bandpass', 900, 380, 1.4, 0.15);
        }
        break;
      }

      case 'deer': {
        // Soft mellow woodland bleat / warm call + gentle leaf step
        this.spawnNoiseBurst(bus, now, 0.1, 0.014 * g, 'bandpass', 1900, 1300, 1.5, 0.3);
        const dur = 0.28 + Math.random() * 0.1;
        this.spawnAmbientTone(bus, {
          startTime: now + 0.06,
          duration: dur,
          startFreq: 410 + Math.random() * 45,
          midFreq: 505,
          endFreq: 375,
          peakGain: 0.024 * g,
          type: 'triangle',
          filterType: 'lowpass',
          filterFreq: 1050,
          attackFrac: 0.22,
          vibratoHz: 7,
          vibratoDepth: 8,
        });
        break;
      }

      case 'foxes': {
        // Crisp distant yip-barks (2-3 bright playful yips)
        const yips = 2 + (Math.random() < 0.45 ? 1 : 0);
        for (let i = 0; i < yips; i++) {
          const t = now + i * (0.18 + Math.random() * 0.05);
          const dur = 0.11 + Math.random() * 0.03;
          this.spawnAmbientTone(bus, {
            startTime: t,
            duration: dur,
            startFreq: 740 + Math.random() * 90,
            midFreq: 1260 + Math.random() * 140,
            endFreq: 620,
            peakGain: 0.024 * g,
            type: 'triangle',
            filterType: 'bandpass',
            filterFreq: 1150,
            filterQ: 2.4,
            attackFrac: 0.16,
          });
        }
        break;
      }

      case 'wolves': {
        // Distant atmospheric haunting howl
        const dur = 1.25 + Math.random() * 0.45;
        const base = 255 + Math.random() * 35;
        this.spawnAmbientTone(bus, {
          startTime: now,
          duration: dur,
          startFreq: base,
          midFreq: base * 1.62,
          endFreq: base * 1.12,
          peakGain: 0.026 * g,
          type: 'sine',
          filterType: 'lowpass',
          filterFreq: 880,
          attackFrac: 0.28,
          vibratoHz: 5.2,
          vibratoDepth: 5.5,
        });
        this.spawnAmbientTone(bus, {
          startTime: now + 0.06,
          duration: dur * 0.88,
          startFreq: base * 2.0,
          midFreq: base * 3.24,
          endFreq: base * 2.24,
          peakGain: 0.008 * g,
          type: 'triangle',
          filterType: 'lowpass',
          filterFreq: 950,
          attackFrac: 0.3,
        });
        break;
      }

      case 'bears': {
        // Deep warm distant rumble / low growl
        const dur = 0.48 + Math.random() * 0.2;
        this.spawnAmbientTone(bus, {
          startTime: now,
          duration: dur,
          startFreq: 84 + Math.random() * 12,
          midFreq: 72,
          endFreq: 58,
          peakGain: 0.042 * g,
          type: 'sawtooth',
          filterType: 'lowpass',
          filterFreq: 230,
          attackFrac: 0.26,
          vibratoHz: 15,
          vibratoDepth: 6,
        });
        break;
      }

      case 'lynx': {
        // Mysterious distant mountain feline trill-yowl
        const dur = 0.36 + Math.random() * 0.14;
        this.spawnAmbientTone(bus, {
          startTime: now,
          duration: dur,
          startFreq: 660 + Math.random() * 70,
          midFreq: 940 + Math.random() * 80,
          endFreq: 520,
          peakGain: 0.022 * g,
          type: 'triangle',
          filterType: 'bandpass',
          filterFreq: 980,
          filterQ: 2.8,
          attackFrac: 0.2,
          vibratoHz: 21,
          vibratoDepth: 16,
        });
        break;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Gentle water sounds (lapping / babbling / marsh plops — zero white noise drone)
  // ---------------------------------------------------------------------------

  private playWaterAccent(preferredBiome?: Biome): void {
    if (!this.ctx || !this.waterBus) return;
    const now = this.ctx.currentTime;
    const bus = this.waterBus;

    let style: 'river' | 'marsh' | 'lake';
    if (preferredBiome === 'river') {
      style = 'river';
    } else if (preferredBiome === 'marsh') {
      style = 'marsh';
    } else if (preferredBiome === 'water') {
      style = 'lake';
    } else {
      const r = Math.random();
      if (this.boardState.riverTileCount > 0 && r < 0.45) {
        style = 'river';
      } else if (this.boardState.marshTileCount > 0 && r < 0.72) {
        style = 'marsh';
      } else {
        style = 'lake';
      }
    }

    if (style === 'river') {
      // Soft babbling brook droplets + gentle ripple
      const drops = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < drops; i++) {
        const t = now + i * (0.085 + Math.random() * 0.075);
        const f0 = 460 + Math.random() * 320;
        this.spawnAmbientTone(bus, {
          startTime: t,
          duration: 0.048 + Math.random() * 0.022,
          startFreq: f0,
          endFreq: f0 * (1.7 + Math.random() * 0.35),
          peakGain: 0.015,
          type: 'sine',
          attackFrac: 0.15,
        });
      }
      this.spawnNoiseBurst(bus, now + 0.03, 0.34, 0.016, 'bandpass', 780, 460, 2.0, 0.35);
    } else if (style === 'marsh') {
      // Hollow reed-water plops
      const plops = Math.random() < 0.5 ? 2 : 1;
      for (let i = 0; i < plops; i++) {
        const t = now + i * 0.19;
        const f0 = 310 + Math.random() * 110;
        this.spawnAmbientTone(bus, {
          startTime: t,
          duration: 0.068,
          startFreq: f0,
          endFreq: f0 * 1.95,
          peakGain: 0.018,
          type: 'sine',
          attackFrac: 0.12,
        });
      }
    } else {
      // Soft rhythmic lake lapping wavelet + tiny shimmer droplet
      this.spawnNoiseBurst(bus, now, 0.58 + Math.random() * 0.25, 0.018, 'bandpass', 520, 270, 1.8, 0.42);
      if (Math.random() < 0.65) {
        const f0 = 420 + Math.random() * 200;
        this.spawnAmbientTone(bus, {
          startTime: now + 0.14 + Math.random() * 0.16,
          duration: 0.055,
          startFreq: f0,
          endFreq: f0 * 1.75,
          peakGain: 0.013,
          type: 'sine',
          attackFrac: 0.15,
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Cozy urban / town sounds (distant village bell, hearth crackle, soft chatter)
  // ---------------------------------------------------------------------------

  private playUrbanAccent(): void {
    if (!this.ctx || !this.urbanBus) return;
    const now = this.ctx.currentTime;
    const bus = this.urbanBus;
    const roll = Math.random();

    if (roll < 0.26) {
      // Soft distant village bell / chime
      const bellNotes = [440.0, 493.88, 523.25, 587.33];
      const f = bellNotes[Math.floor(Math.random() * bellNotes.length)];
      const count = Math.random() < 0.45 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        const t = now + i * 0.46;
        this.spawnAmbientTone(bus, {
          startTime: t,
          duration: 1.5,
          startFreq: f,
          peakGain: 0.016,
          type: 'sine',
          attackFrac: 0.02,
        });
        this.spawnAmbientTone(bus, {
          startTime: t,
          duration: 0.72,
          startFreq: f * 2.0,
          peakGain: 0.006,
          type: 'sine',
          attackFrac: 0.02,
        });
        this.spawnAmbientTone(bus, {
          startTime: t,
          duration: 0.42,
          startFreq: f * 2.756,
          peakGain: 0.0035,
          type: 'sine',
          attackFrac: 0.02,
        });
      }
    } else if (roll < 0.62) {
      // Cozy hearth / chimney crackle warmth (brief gentle pops + warm ember tone)
      const pops = 3 + Math.floor(Math.random() * 3);
      for (let i = 0; i < pops; i++) {
        const t = now + i * (0.06 + Math.random() * 0.14);
        this.spawnNoiseBurst(
          bus,
          t,
          0.016 + Math.random() * 0.012,
          0.017,
          'bandpass',
          2200 + Math.random() * 1400,
          1400,
          3.4,
          0.12
        );
      }
      this.spawnAmbientTone(bus, {
        startTime: now,
        duration: 0.36,
        startFreq: 118,
        endFreq: 108,
        peakGain: 0.012,
        type: 'triangle',
        filterType: 'lowpass',
        filterFreq: 240,
        attackFrac: 0.3,
      });
    } else {
      // Soft distant cozy village murmur / chatter (warm muted syllabic hums)
      const syllables = 3 + Math.floor(Math.random() * 3);
      const voiceBase = 175 + Math.random() * 95;
      for (let i = 0; i < syllables; i++) {
        const t = now + i * (0.13 + Math.random() * 0.07);
        const dur = 0.095 + Math.random() * 0.055;
        const pitch = voiceBase * (0.9 + Math.random() * 0.24);
        this.spawnAmbientTone(bus, {
          startTime: t,
          duration: dur,
          startFreq: pitch,
          endFreq: pitch * (0.92 + Math.random() * 0.16),
          peakGain: 0.016,
          type: 'triangle',
          filterType: 'bandpass',
          filterFreq: 520 + Math.random() * 380,
          filterQ: 3.0,
          attackFrac: 0.25,
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Foreground gameplay SFX (placements, transforms, milestones, UI)
  // ---------------------------------------------------------------------------

  private playTone(
    freq: number,
    startOffset: number,
    duration: number,
    gainPeak: number,
    type: OscillatorType = 'sine',
    endFreq?: number
  ): void {
    const ctx = this.ensureReady();
    if (!ctx || !this.sfxGain) return;

    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    };
    osc.start(now);
    osc.stop(now + duration + 0.025);
  }

  /** Soft wooden tabletop tap + biome-flavored kalimba pluck */
  public playPlace(biome?: PlaceableBiome): void {
    const scale = [392.0, 440.0, 493.88, 587.33, 659.25];
    const note = scale[Math.floor(Math.random() * scale.length)];

    // Subtle wooden thud body
    this.playTone(145, 0, 0.075, 0.065, 'triangle', 92);

    if (biome === 'water') {
      // Soft water droplet chirp
      this.playTone(360, 0.01, 0.16, 0.065, 'sine', 640);
      this.playTone(note, 0.025, 0.24, 0.055, 'sine');
    } else if (biome === 'mountain') {
      // Crisp stone & soft bell overtone
      this.playTone(220, 0, 0.1, 0.05, 'triangle', 175);
      this.playTone(note * 1.25, 0.012, 0.26, 0.06, 'sine');
    } else if (biome === 'forest') {
      // Warm woody marimba double-knock
      this.playTone(note * 0.75, 0.008, 0.24, 0.075, 'triangle');
      this.playTone(note * 1.5, 0.014, 0.14, 0.024, 'sine');
    } else if (isTownPlaceable(biome)) {
      // Warm village chime
      this.playTone(392.0, 0.01, 0.22, 0.065, 'triangle');
      this.playTone(587.33, 0.045, 0.28, 0.055, 'sine');
    } else {
      // Warm grassland kalimba pluck
      this.playTone(note, 0.01, 0.26, 0.075, 'sine');
      this.playTone(note * 2, 0.01, 0.13, 0.022, 'sine');
    }
  }

  /** Shimmering nature harp arpeggio when a tile transforms */
  public playTransform(biome?: Biome): void {
    let notes = [523.25, 659.25, 783.99, 1046.5];
    let oscType: OscillatorType = 'triangle';

    if (biome === 'river') {
      notes = [440.0, 587.33, 659.25, 880.0, 1174.66];
      oscType = 'sine';
    } else if (biome === 'ancient_forest') {
      notes = [392.0, 587.33, 739.99, 987.77, 1174.66];
      oscType = 'sine';
    } else if (biome === 'urban') {
      notes = [392.0, 493.88, 587.33, 783.99];
      oscType = 'triangle';
    } else if (biome === 'marsh') {
      notes = [329.63, 440.0, 523.25, 659.25];
      oscType = 'sine';
    }

    notes.forEach((f, idx) => {
      this.playTone(f, idx * 0.06, 0.44, 0.055, oscType);
    });
  }

  /** Gentle warm bell when animals spawn */
  public playAnimalSpawn(): void {
    this.playTone(587.33, 0.03, 0.34, 0.052, 'sine');
    this.playTone(880.0, 0.1, 0.42, 0.044, 'sine');
    this.playTone(1174.66, 0.16, 0.32, 0.022, 'sine');
  }

  /** Celebratory wind-chime cascade for milestone bonus tiles */
  public playMilestone(): void {
    const notes = [523.25, 659.25, 783.99, 987.77, 1174.66, 1318.51];
    notes.forEach((f, idx) => {
      this.playTone(f, idx * 0.055, 0.56, 0.058, 'sine');
    });
  }

  /** Subtle hover tick */
  public playHover(): void {
    this.playTone(660, 0, 0.04, 0.015, 'sine');
  }

  /** Soft wooden click when switching active tile in Troubleshooting mode */
  public playSelect(): void {
    this.playTone(523.25, 0, 0.065, 0.035, 'triangle');
    this.playTone(783.99, 0.018, 0.09, 0.025, 'sine');
  }

  /** Peaceful closing chord */
  public playGameOver(): void {
    const chord = [261.63, 329.63, 392.0, 493.88, 587.33];
    chord.forEach((f, idx) => {
      this.playTone(f, idx * 0.085, 1.15, 0.05, 'sine');
    });
  }
}
