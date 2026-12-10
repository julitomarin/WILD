import { ALL_SPECIES, BIOME_META, SPECIES_META, SpeciesId, TurnHistoryPoint } from './types';

interface DiscoveryMarker {
  turnIndex: number;
  turn: number;
  speciesList: SpeciesId[];
  totalAtTurn: number;
  tierOffset: number;
}

interface LegendItemRefs {
  el: HTMLButtonElement;
  countEl: HTMLElement;
  extinctEl: HTMLElement;
}

function renderLegendSpeciesIcon(species: SpeciesId): string {
  const meta = SPECIES_META[species];
  const habitatLabel = BIOME_META[meta.habitat].label;
  return `<span class="species-icon sm habitat-${meta.habitat}" title="${habitatLabel} habitat" aria-hidden="true">${meta.emoji}</span>`;
}

export class PopulationChart {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private wrapEl: HTMLElement;
  private tooltipEl: HTMLElement;
  private legendEl: HTMLElement;
  private statusEl: HTMLElement;
  private replayBtn: HTMLButtonElement;

  private history: TurnHistoryPoint[] = [];
  private orderedSpecies: SpeciesId[] = [];
  private legendOrder: SpeciesId[] = [];
  private discoveredSpecies = new Set<SpeciesId>();
  private finalCounts: Record<SpeciesId, number> = {} as Record<SpeciesId, number>;
  private firstDiscoveryTurnIdx = new Map<SpeciesId, number>();
  private legendItems = new Map<SpeciesId, LegendItemRefs>();
  private legendFlashed = new Set<SpeciesId>();
  private lastLegendSyncKey = '';

  private discoveryMarkers: DiscoveryMarker[] = [];
  private maxTotal = 4;

  private progress = 0;
  private animating = false;
  private animStartTime = 0;
  private animDurationMs = 2200;
  private rafId: number | null = null;
  private lastNow = 0;
  private discoveryTriggerTimes = new Map<number, number>();

  private hoverIndex: number | null = null;
  private highlightSpecies: SpeciesId | null = null;

  // Layout bounds cached for pointer hit-testing
  private plotLeft = 38;
  private plotRight = 500;
  private plotTop = 36;
  private plotBottom = 160;

  private boundResize: () => void;

  constructor(els: {
    canvas: HTMLCanvasElement;
    wrapEl: HTMLElement;
    tooltipEl: HTMLElement;
    legendEl: HTMLElement;
    statusEl: HTMLElement;
    replayBtn: HTMLButtonElement;
  }) {
    this.canvas = els.canvas;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D context for population chart');
    this.ctx = ctx;
    this.wrapEl = els.wrapEl;
    this.tooltipEl = els.tooltipEl;
    this.legendEl = els.legendEl;
    this.statusEl = els.statusEl;
    this.replayBtn = els.replayBtn;

    this.replayBtn.addEventListener('click', () => this.replay());

    this.canvas.addEventListener('pointermove', (e) => this.handlePointerMove(e));
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverIndex = null;
      this.tooltipEl.classList.remove('visible');
      this.syncLegendState(null, this.animating);
      if (!this.animating) this.draw(performance.now());
    });

    this.boundResize = () => {
      if (this.history.length > 0 && this.canvas.clientWidth > 0) {
        this.draw(performance.now());
      }
    };
    window.addEventListener('resize', this.boundResize);
  }

  public setData(
    history: TurnHistoryPoint[],
    discoveredSpecies: Set<SpeciesId>,
    finalSpeciesCounts?: Record<SpeciesId, number>
  ): void {
    this.history = history.length > 0 ? history : [];
    this.discoveredSpecies = new Set(discoveredSpecies);
    this.hoverIndex = null;
    this.highlightSpecies = null;
    this.tooltipEl.classList.remove('visible');

    const lastPt = this.history[this.history.length - 1];
    const counts = {} as Record<SpeciesId, number>;
    for (const s of ALL_SPECIES) {
      counts[s] = finalSpeciesCounts?.[s] ?? lastPt?.speciesCounts[s] ?? 0;
    }
    this.finalCounts = counts;

    // Determine species order: order by first discovery turn (earliest at bottom of stack)
    const firstTurn = new Map<SpeciesId, number>();
    for (let i = 0; i < this.history.length; i++) {
      const pt = this.history[i];
      for (const s of pt.newDiscoveries) {
        if (!firstTurn.has(s)) firstTurn.set(s, i);
      }
      for (const s of ALL_SPECIES) {
        if ((pt.speciesCounts[s] ?? 0) > 0 && !firstTurn.has(s)) {
          firstTurn.set(s, i);
        }
      }
    }
    for (const s of this.discoveredSpecies) {
      if (!firstTurn.has(s)) firstTurn.set(s, Math.max(0, this.history.length - 1));
    }
    this.firstDiscoveryTurnIdx = firstTurn;

    this.orderedSpecies = Array.from(firstTurn.keys()).sort((a, b) => {
      const ta = firstTurn.get(a) ?? 9999;
      const tb = firstTurn.get(b) ?? 9999;
      if (ta !== tb) return ta - tb;
      return ALL_SPECIES.indexOf(a) - ALL_SPECIES.indexOf(b);
    });

    // Order unified legend: living (highest final count first), then extinct, then undiscovered
    this.legendOrder = [...ALL_SPECIES].sort((a, b) => {
      const ca = this.finalCounts[a] ?? 0;
      const cb = this.finalCounts[b] ?? 0;
      const da = this.discoveredSpecies.has(a) ? 1 : 0;
      const db = this.discoveredSpecies.has(b) ? 1 : 0;
      const tierA = ca > 0 ? 2 : da ? 1 : 0;
      const tierB = cb > 0 ? 2 : db ? 1 : 0;
      if (tierA !== tierB) return tierB - tierA;
      if (ca !== cb) return cb - ca;
      if (da && db) {
        const ta = firstTurn.get(a) ?? 9999;
        const tb = firstTurn.get(b) ?? 9999;
        if (ta !== tb) return ta - tb;
      }
      return ALL_SPECIES.indexOf(a) - ALL_SPECIES.indexOf(b);
    });

    // Compute nice Y-axis maximum
    let rawMax = 0;
    for (const pt of this.history) {
      if (pt.totalAnimals > rawMax) rawMax = pt.totalAnimals;
    }
    this.maxTotal = this.computeNiceMax(rawMax);

    // Build discovery markers (grouped by turn index)
    this.discoveryMarkers = [];
    for (let i = 0; i < this.history.length; i++) {
      const pt = this.history[i];
      if (pt.newDiscoveries.length > 0) {
        this.discoveryMarkers.push({
          turnIndex: i,
          turn: pt.turn,
          speciesList: [...pt.newDiscoveries],
          totalAtTurn: pt.totalAnimals,
          tierOffset: 0,
        });
      }
    }

    // Assign stagger tiers if adjacent discovery markers are close in turn index
    const totalSpan = Math.max(1, this.history.length - 1);
    for (let m = 1; m < this.discoveryMarkers.length; m++) {
      const prev = this.discoveryMarkers[m - 1];
      const curr = this.discoveryMarkers[m];
      const normGap = (curr.turnIndex - prev.turnIndex) / totalSpan;
      if (normGap < 0.085) {
        curr.tierOffset = prev.tierOffset === 0 ? 1 : 0;
      }
    }

    this.animDurationMs = Math.max(1700, Math.min(2800, this.history.length * 62));
    this.renderLegend();
    this.replay();
  }

  public replay(): void {
    this.stop();
    this.progress = 0;
    this.animating = true;
    this.discoveryTriggerTimes.clear();
    this.legendFlashed.clear();
    this.lastLegendSyncKey = '';
    this.animStartTime = performance.now();
    this.lastNow = this.animStartTime;
    this.statusEl.textContent =
      this.discoveryMarkers.length > 0
        ? 'Tracing ecosystem growth...'
        : 'Population over time';

    const tick = (now: number) => {
      this.lastNow = now;
      const elapsed = Math.max(0, now - this.animStartTime);
      const rawT = Math.min(1, elapsed / this.animDurationMs);
      // Smooth ease-out cubic tail while keeping steady left-to-right sweep
      this.progress = rawT < 0.82 ? rawT / 0.82 * 0.9 : 0.9 + (1 - Math.pow(1 - (rawT - 0.82) / 0.18, 2)) * 0.1;

      this.draw(now);

      // Keep running briefly (~500ms) after sweep finishes so final discovery pulse completes
      const postPulseDone = elapsed >= this.animDurationMs + 550;
      if (rawT < 1 || !postPulseDone) {
        if (rawT >= 1) this.progress = 1;
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.progress = 1;
        this.animating = false;
        this.rafId = null;
        this.statusEl.textContent =
          this.orderedSpecies.length > 0
            ? 'Hover graph or legend to inspect'
            : 'No wildlife discovered this run';
        this.syncLegendState(null, false);
        this.draw(now);
      }
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.animating = false;
    this.tooltipEl.classList.remove('visible');
  }

  public showCompleted(): void {
    this.stop();
    this.progress = 1;
    this.hoverIndex = null;
    this.lastLegendSyncKey = '';
    this.statusEl.textContent =
      this.orderedSpecies.length > 0
        ? 'Hover graph or legend to inspect'
        : 'No wildlife discovered this run';
    this.syncLegendState(null, false);
    if (this.history.length > 0) {
      this.draw(performance.now());
    }
  }

  private computeNiceMax(raw: number): number {
    if (raw <= 4) return 4;
    if (raw <= 8) return 8;
    if (raw <= 12) return 12;
    if (raw <= 20) return 20;
    const step = raw <= 40 ? 5 : raw <= 100 ? 10 : 20;
    return Math.ceil(raw / step) * step;
  }

  private renderLegend(): void {
    this.legendItems.clear();
    this.lastLegendSyncKey = '';

    this.legendEl.innerHTML = this.legendOrder
      .map((s) => {
        const meta = SPECIES_META[s];
        const finalCount = this.finalCounts[s] ?? 0;
        const wasDiscovered = this.discoveredSpecies.has(s);
        const isExtinct = wasDiscovered && finalCount === 0;
        const stateCls = !wasDiscovered ? ' undiscovered' : isExtinct ? ' extinct' : ' living';
        const swatchStyle = wasDiscovered ? `background:${meta.chartColor}` : '';
        const countDisplay = wasDiscovered ? String(finalCount) : '—';
        const title = !wasDiscovered
          ? `${meta.label}: Not discovered this run`
          : isExtinct
            ? `${meta.label}: Discovered during run, extinct at end (0) — hover to highlight on graph`
            : `${meta.label}: ${finalCount} living at end — hover to highlight on graph`;

        return `<button type="button" class="chart-legend-item${stateCls}" data-species="${s}"${wasDiscovered ? '' : ' disabled'} title="${title}">
          <span class="chart-legend-left">
            <span class="chart-legend-swatch${wasDiscovered ? '' : ' empty'}" style="${swatchStyle}" aria-hidden="true"></span>
            ${renderLegendSpeciesIcon(s)}
            <span class="chart-legend-name">${meta.label}</span>
          </span>
          <span class="chart-legend-right">
            <span class="chart-legend-extinct"${isExtinct ? '' : ' hidden'}>Extinct</span>
            <span class="chart-legend-count">${countDisplay}</span>
          </span>
        </button>`;
      })
      .join('');

    const discoveredBtns: HTMLButtonElement[] = [];
    const buttons = Array.from(this.legendEl.querySelectorAll<HTMLButtonElement>('.chart-legend-item'));
    for (const btn of buttons) {
      const sp = btn.dataset.species as SpeciesId;
      const countEl = btn.querySelector<HTMLElement>('.chart-legend-count')!;
      const extinctEl = btn.querySelector<HTMLElement>('.chart-legend-extinct')!;
      this.legendItems.set(sp, { el: btn, countEl, extinctEl });

      if (this.discoveredSpecies.has(sp)) {
        discoveredBtns.push(btn);
        const activate = () => {
          this.highlightSpecies = sp;
          discoveredBtns.forEach((b) => {
            b.classList.toggle('highlighted', b === btn);
            b.classList.toggle('dimmed', b !== btn);
          });
          if (!this.animating) this.draw(performance.now());
        };
        const deactivate = () => {
          if (this.highlightSpecies !== sp) return;
          this.highlightSpecies = null;
          discoveredBtns.forEach((b) => {
            b.classList.remove('highlighted', 'dimmed');
          });
          if (!this.animating) this.draw(performance.now());
        };
        btn.addEventListener('pointerenter', activate);
        btn.addEventListener('pointerleave', deactivate);
        btn.addEventListener('focus', activate);
        btn.addEventListener('blur', deactivate);
      }
    }
  }

  private syncLegendState(turnIndex: number | null, isAnimating: boolean): void {
    const modeKey = isAnimating
      ? `anim:${turnIndex ?? -1}`
      : turnIndex !== null
        ? `hover:${turnIndex}`
        : 'final';
    if (modeKey === this.lastLegendSyncKey) return;
    this.lastLegendSyncKey = modeKey;

    const pt = turnIndex !== null ? this.history[turnIndex] : null;

    for (const s of this.legendOrder) {
      const refs = this.legendItems.get(s);
      if (!refs) continue;

      if (!this.discoveredSpecies.has(s)) {
        refs.el.classList.add('undiscovered');
        refs.el.classList.remove('living', 'extinct', 'unrevealed', 'active-turn');
        refs.extinctEl.hidden = true;
        refs.countEl.textContent = '—';
        continue;
      }

      const firstIdx = this.firstDiscoveryTurnIdx.get(s) ?? 0;

      if (isAnimating && turnIndex !== null) {
        if (turnIndex < firstIdx) {
          refs.el.classList.add('unrevealed');
          refs.el.classList.remove('living', 'extinct', 'active-turn');
          refs.extinctEl.hidden = true;
          refs.countEl.textContent = '—';
        } else {
          refs.el.classList.remove('unrevealed', 'active-turn');
          if (!this.legendFlashed.has(s)) {
            this.legendFlashed.add(s);
            refs.el.classList.remove('just-discovered');
            void refs.el.offsetWidth;
            refs.el.classList.add('just-discovered');
          }
          const count = pt?.speciesCounts[s] ?? 0;
          const isExtinctNow = count === 0;
          refs.el.classList.toggle('extinct', isExtinctNow);
          refs.el.classList.toggle('living', !isExtinctNow);
          refs.extinctEl.hidden = !isExtinctNow;
          refs.countEl.textContent = String(count);
        }
      } else if (!isAnimating && turnIndex !== null && pt) {
        refs.el.classList.remove('just-discovered');
        if (turnIndex < firstIdx) {
          refs.el.classList.add('unrevealed');
          refs.el.classList.remove('living', 'extinct', 'active-turn');
          refs.extinctEl.hidden = true;
          refs.countEl.textContent = '—';
        } else {
          refs.el.classList.remove('unrevealed');
          const count = pt.speciesCounts[s] ?? 0;
          const isExtinctNow = count === 0;
          refs.el.classList.toggle('extinct', isExtinctNow);
          refs.el.classList.toggle('living', !isExtinctNow);
          refs.el.classList.toggle('active-turn', count > 0);
          refs.extinctEl.hidden = !isExtinctNow;
          refs.countEl.textContent = String(count);
        }
      } else {
        // Resting final state
        refs.el.classList.remove('unrevealed', 'active-turn', 'just-discovered');
        const finalCount = this.finalCounts[s] ?? 0;
        const isExtinct = finalCount === 0;
        refs.el.classList.toggle('extinct', isExtinct);
        refs.el.classList.toggle('living', !isExtinct);
        refs.extinctEl.hidden = !isExtinct;
        refs.countEl.textContent = String(finalCount);
      }
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.history.length < 2) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const plotW = Math.max(1, this.plotRight - this.plotLeft);
    const clamped = Math.max(0, Math.min(1, (x - this.plotLeft) / plotW));
    const idx = Math.round(clamped * (this.history.length - 1));
    const maxVisibleIdx = Math.floor(this.progress * (this.history.length - 1));
    if (idx > maxVisibleIdx) {
      this.hoverIndex = null;
      this.tooltipEl.classList.remove('visible');
      this.syncLegendState(null, this.animating);
      return;
    }

    this.hoverIndex = idx;
    this.showTooltipForIndex(idx, rect);
    if (!this.animating) {
      this.syncLegendState(idx, false);
      this.draw(performance.now());
    }
  }

  private showTooltipForIndex(idx: number, canvasRect: DOMRect): void {
    const pt = this.history[idx];
    if (!pt) return;

    const speciesLines = this.orderedSpecies
      .filter((s) => (pt.speciesCounts[s] ?? 0) > 0)
      .reverse() // top of stack first
      .map((s) => {
        const meta = SPECIES_META[s];
        const count = pt.speciesCounts[s] ?? 0;
        const isNew = pt.newDiscoveries.includes(s);
        return `<div class="chart-tt-row${isNew ? ' is-new' : ''}">
          <span class="chart-tt-name">
            <span class="chart-legend-swatch" style="background:${meta.chartColor}"></span>
            <span>${meta.emoji} ${meta.label}</span>
            ${isNew ? '<span class="chart-tt-new-badge">★ New</span>' : ''}
          </span>
          <span class="chart-tt-val">${count}</span>
        </div>`;
      })
      .join('');

    this.tooltipEl.innerHTML = `
      <div class="chart-tt-head">
        <span>Turn ${pt.turn}</span>
        <span class="chart-tt-total">${pt.totalAnimals} ${pt.totalAnimals === 1 ? 'Animal' : 'Animals'}</span>
      </div>
      ${
        speciesLines
          ? `<div class="chart-tt-list">${speciesLines}</div>`
          : `<div class="chart-tt-empty">No living animals</div>`
      }
    `;
    this.tooltipEl.classList.add('visible');

    const wrapRect = this.wrapEl.getBoundingClientRect();
    const ttRect = this.tooltipEl.getBoundingClientRect();
    const n = Math.max(1, this.history.length - 1);
    const ptX = this.plotLeft + (idx / n) * (this.plotRight - this.plotLeft);
    const canvasOffsetX = canvasRect.left - wrapRect.left;

    let left = canvasOffsetX + ptX + 12;
    if (left + ttRect.width > wrapRect.width - 8) {
      left = canvasOffsetX + ptX - ttRect.width - 12;
    }
    left = Math.max(8, Math.min(wrapRect.width - ttRect.width - 8, left));
    this.tooltipEl.style.left = `${Math.round(left)}px`;
    this.tooltipEl.style.top = `8px`;
  }

  private draw(now: number): void {
    const cssW = Math.max(260, this.canvas.clientWidth || 540);
    const cssH = Math.max(150, this.canvas.clientHeight || 190);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (this.canvas.width !== Math.round(cssW * dpr) || this.canvas.height !== Math.round(cssH * dpr)) {
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    this.plotLeft = 36;
    this.plotRight = cssW - 18;
    this.plotTop = 34;
    this.plotBottom = cssH - 26;

    const plotW = Math.max(10, this.plotRight - this.plotLeft);
    const plotH = Math.max(10, this.plotBottom - this.plotTop);

    // Subtle warm parchment plot backdrop
    ctx.fillStyle = 'rgba(255, 253, 247, 0.72)';
    this.roundRect(ctx, this.plotLeft, this.plotTop, plotW, plotH, 8);
    ctx.fill();

    // Horizontal Y gridlines & labels
    const yTicks = 4;
    ctx.font = '11px VarelaRound, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= yTicks; t++) {
      const frac = t / yTicks;
      const val = Math.round(this.maxTotal * frac);
      const y = this.plotBottom - frac * plotH;

      ctx.strokeStyle = t === 0 ? 'rgba(99, 81, 64, 0.34)' : 'rgba(99, 81, 64, 0.13)';
      ctx.lineWidth = t === 0 ? 1.2 : 1;
      ctx.setLineDash(t === 0 ? [] : [3, 4]);
      ctx.beginPath();
      ctx.moveTo(this.plotLeft, y);
      ctx.lineTo(this.plotRight, y);
      ctx.stroke();

      ctx.fillStyle = '#6b5845';
      ctx.fillText(String(val), this.plotLeft - 7, y);
    }
    ctx.setLineDash([]);

    const count = this.history.length;
    if (count < 2) {
      ctx.fillStyle = '#7a6855';
      ctx.font = '12.5px VarelaRound, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No turns recorded yet', this.plotLeft + plotW * 0.5, this.plotTop + plotH * 0.5);
      ctx.restore();
      return;
    }

    const maxIdx = count - 1;
    const xForFloat = (idxFloat: number) => this.plotLeft + (idxFloat / maxIdx) * plotW;
    const yForVal = (val: number) => this.plotBottom - (val / this.maxTotal) * plotH;

    // X-axis turn tick labels
    const maxLabels = Math.min(6, maxIdx + 1);
    ctx.fillStyle = '#6b5845';
    ctx.font = '10.5px VarelaRound, sans-serif';
    ctx.textBaseline = 'top';
    for (let k = 0; k < maxLabels; k++) {
      const idx = Math.round((k / Math.max(1, maxLabels - 1)) * maxIdx);
      const x = xForFloat(idx);
      ctx.textAlign = k === 0 ? 'left' : k === maxLabels - 1 ? 'right' : 'center';
      const turnNum = this.history[idx]?.turn ?? idx;
      ctx.fillText(k === 0 ? 'T0' : `T${turnNum}`, x, this.plotBottom + 7);
    }

    const revealFloat = Math.max(0, Math.min(maxIdx, this.progress * maxIdx));
    const wholeIdx = Math.floor(revealFloat);
    const fracPart = revealFloat - wholeIdx;

    if (this.animating) {
      this.syncLegendState(wholeIdx, true);
    }

    // Precompute cumulative stack values for each turn index
    const numSpecies = this.orderedSpecies.length;
    if (numSpecies > 0 && revealFloat > 0) {
      // cum[sIdx][turnIdx] = cumulative sum up to & including sIdx
      const cum: number[][] = [];
      for (let sIdx = 0; sIdx < numSpecies; sIdx++) {
        const sp = this.orderedSpecies[sIdx];
        const row = new Array<number>(count);
        for (let i = 0; i < count; i++) {
          const prev = sIdx === 0 ? 0 : cum[sIdx - 1][i];
          row[i] = prev + (this.history[i].speciesCounts[sp] ?? 0);
        }
        cum.push(row);
      }

      const sampleCum = (sIdx: number, idxFloat: number): number => {
        if (sIdx < 0) return 0;
        const i0 = Math.floor(idxFloat);
        const i1 = Math.min(maxIdx, i0 + 1);
        const f = idxFloat - i0;
        return cum[sIdx][i0] + (cum[sIdx][i1] - cum[sIdx][i0]) * f;
      };

      // Draw each stacked area band
      for (let sIdx = 0; sIdx < numSpecies; sIdx++) {
        const sp = this.orderedSpecies[sIdx];
        const color = SPECIES_META[sp].chartColor;
        const isHighlighted = !this.highlightSpecies || this.highlightSpecies === sp;

        ctx.beginPath();
        // Top edge left-to-right
        for (let i = 0; i <= wholeIdx; i++) {
          const x = xForFloat(i);
          const y = yForVal(cum[sIdx][i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        if (fracPart > 0.0001 && wholeIdx < maxIdx) {
          ctx.lineTo(xForFloat(revealFloat), yForVal(sampleCum(sIdx, revealFloat)));
          ctx.lineTo(xForFloat(revealFloat), yForVal(sampleCum(sIdx - 1, revealFloat)));
        }
        // Bottom edge right-to-left
        for (let i = wholeIdx; i >= 0; i--) {
          const baseVal = sIdx === 0 ? 0 : cum[sIdx - 1][i];
          ctx.lineTo(xForFloat(i), yForVal(baseVal));
        }
        ctx.closePath();

        ctx.save();
        ctx.globalAlpha = isHighlighted ? 0.88 : 0.22;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();

        // Crisp subtle separator line along top of band
        ctx.beginPath();
        for (let i = 0; i <= wholeIdx; i++) {
          const x = xForFloat(i);
          const y = yForVal(cum[sIdx][i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        if (fracPart > 0.0001 && wholeIdx < maxIdx) {
          ctx.lineTo(xForFloat(revealFloat), yForVal(sampleCum(sIdx, revealFloat)));
        }
        ctx.save();
        ctx.globalAlpha = isHighlighted ? 0.5 : 0.14;
        ctx.strokeStyle = 'rgba(255, 252, 245, 0.85)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }

      // Top silhouette line for total population
      const topRow = numSpecies - 1;
      ctx.beginPath();
      for (let i = 0; i <= wholeIdx; i++) {
        const x = xForFloat(i);
        const y = yForVal(cum[topRow][i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      if (fracPart > 0.0001 && wholeIdx < maxIdx) {
        ctx.lineTo(xForFloat(revealFloat), yForVal(sampleCum(topRow, revealFloat)));
      }
      ctx.strokeStyle = 'rgba(59, 47, 36, 0.55)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    } else if (numSpecies === 0) {
      ctx.fillStyle = '#7a6855';
      ctx.font = '12.5px VarelaRound, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No wildlife populations recorded', this.plotLeft + plotW * 0.5, this.plotTop + plotH * 0.5);
    }

    // Active left-to-right sweep cursor during animation
    if (this.progress > 0 && this.progress < 1) {
      const sweepX = xForFloat(revealFloat);
      const grad = ctx.createLinearGradient(sweepX - 18, 0, sweepX + 2, 0);
      grad.addColorStop(0, 'rgba(218, 160, 42, 0)');
      grad.addColorStop(1, 'rgba(218, 160, 42, 0.24)');
      ctx.fillStyle = grad;
      ctx.fillRect(Math.max(this.plotLeft, sweepX - 18), this.plotTop, Math.min(18, sweepX - this.plotLeft), plotH);

      ctx.strokeStyle = 'rgba(200, 138, 46, 0.85)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sweepX, this.plotTop);
      ctx.lineTo(sweepX, this.plotBottom);
      ctx.stroke();
    }

    // Discovery markers & animated golden highlights
    let latestTriggered: DiscoveryMarker | null = null;
    for (const marker of this.discoveryMarkers) {
      if (revealFloat < marker.turnIndex) continue;

      if (!this.discoveryTriggerTimes.has(marker.turnIndex)) {
        this.discoveryTriggerTimes.set(marker.turnIndex, now);
      }
      latestTriggered = marker;

      const ageMs = Math.max(0, now - (this.discoveryTriggerTimes.get(marker.turnIndex) ?? now));
      const popT = Math.min(1, ageMs / 340);
      // Overshoot spring scale
      const scale =
        popT < 1
          ? 1 - Math.pow(1 - popT, 3) + Math.sin(popT * Math.PI) * 0.26
          : 1;

      const mx = xForFloat(marker.turnIndex);
      const my = yForVal(marker.totalAtTurn);

      // Golden vertical dashed guide line
      ctx.save();
      ctx.strokeStyle = 'rgba(200, 138, 46, 0.58)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(mx, this.plotBottom);
      ctx.lineTo(mx, my);
      ctx.stroke();
      ctx.restore();

      // Expanding golden pulse ring on discovery
      const pulseT = Math.min(1, ageMs / 650);
      if (pulseT < 1) {
        const ringR = 5 + pulseT * 18;
        ctx.save();
        ctx.strokeStyle = `rgba(216, 152, 34, ${(1 - pulseT) * 0.85})`;
        ctx.lineWidth = 2.4 * (1 - pulseT * 0.5);
        ctx.beginPath();
        ctx.arc(mx, my, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Golden discovery dot
      ctx.save();
      ctx.fillStyle = '#f2ba3d';
      ctx.strokeStyle = '#fffdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(mx, my, 4.5 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Golden badge pill with species emoji(s) perched above point
      const badgeText = marker.speciesList.map((s) => SPECIES_META[s].emoji).join('');
      const badgeW = Math.max(22, marker.speciesList.length * 14 + 10);
      const badgeH = 19;
      const tierLift = marker.tierOffset * 21;
      const bx = Math.max(
        this.plotLeft + badgeW * 0.5 + 2,
        Math.min(this.plotRight - badgeW * 0.5 - 2, mx)
      );
      const by = Math.max(badgeH * 0.5 + 3, my - 16 - tierLift);

      // Small stem connecting dot to badge if lifted
      if (my - by > 12) {
        ctx.strokeStyle = 'rgba(200, 138, 46, 0.65)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(mx, my - 4.5);
        ctx.lineTo(bx, by + badgeH * 0.5);
        ctx.stroke();
      }

      ctx.save();
      ctx.translate(bx, by);
      ctx.scale(scale, scale);
      ctx.fillStyle = '#fff7d6';
      ctx.strokeStyle = '#c88a2e';
      ctx.lineWidth = 1.4;
      this.roundRect(ctx, -badgeW * 0.5, -badgeH * 0.5, badgeW, badgeH, 9.5);
      ctx.fill();
      ctx.stroke();

      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#3b2f24';
      ctx.fillText(badgeText, 0, 0.5);
      ctx.restore();
    }

    // Update live discovery ticker while animating
    if (this.animating && latestTriggered) {
      const names = latestTriggered.speciesList
        .map((s) => `${SPECIES_META[s].emoji} ${SPECIES_META[s].label}`)
        .join(', ');
      this.statusEl.textContent = `★ Turn ${latestTriggered.turn}: Discovered ${names}!`;
    }

    // Hover crosshair & active turn dot
    if (this.hoverIndex !== null && this.hoverIndex <= Math.floor(revealFloat)) {
      const pt = this.history[this.hoverIndex];
      if (pt) {
        const hx = xForFloat(this.hoverIndex);
        const hy = yForVal(pt.totalAnimals);

        ctx.save();
        ctx.strokeStyle = 'rgba(59, 47, 36, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, this.plotTop);
        ctx.lineTo(hx, this.plotBottom);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = '#4d7c47';
        ctx.strokeStyle = '#fffdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    const radius = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
}
