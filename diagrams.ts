import { BIOME_META, SPECIES_META, SpeciesId } from './types';

type DiagramTileKind =
  | 'grassland'
  | 'forest'
  | 'ancient_forest'
  | 'water'
  | 'river'
  | 'water_or_river'
  | 'mountain'
  | 'highland'
  | 'marsh'
  | 'urban';

interface DiagramHex {
  q: number;
  r: number;
  kind: DiagramTileKind;
  isHost?: boolean;
  label?: string; // Optional short overlay (e.g. emoji or count like "4🐇")
}

interface DiagramCluster {
  hexes: DiagramHex[];
}

export interface SpeciesDiagramSpec {
  speciesId: SpeciesId;
  clusters: DiagramCluster[]; // Multiple clusters are joined by an "OR" divider
  rateText: string;
  restriction?: string;
  restrictionKind?: 'ban' | 'penalty';
}

const HEX_STYLE: Record<
  DiagramTileKind,
  { fill: string; stroke: string; emoji: string }
> = {
  grassland: { fill: '#8bc366', stroke: '#548238', emoji: '🌿' },
  forest: { fill: '#3f7b44', stroke: '#234e27', emoji: '🌲' },
  ancient_forest: { fill: '#276652', stroke: '#e2b03a', emoji: '✨' },
  water: { fill: '#2b6ca3', stroke: '#194369', emoji: '💧' },
  river: { fill: '#68bce6', stroke: '#3584b0', emoji: '🌊' },
  water_or_river: { fill: 'url(#hex-water-river-grad)', stroke: '#235e87', emoji: '💧' },
  mountain: { fill: '#908f8d', stroke: '#5b5a58', emoji: '⛰️' },
  highland: { fill: '#9aa462', stroke: '#636c38', emoji: '🪨' },
  marsh: { fill: '#5d8a7e', stroke: '#3a5d54', emoji: '🌾' },
  urban: { fill: '#d99159', stroke: '#995929', emoji: '🏡' },
};

export const SPECIES_DIAGRAMS: Record<SpeciesId, SpeciesDiagramSpec> = {
  rabbits: {
    speciesId: 'rabbits',
    clusters: [
      {
        hexes: [
          { q: 0, r: 0, kind: 'grassland', isHost: true },
          { q: 1, r: 0, kind: 'water_or_river', label: '💧🌊' },
        ],
      },
      {
        hexes: [
          { q: 0, r: 0, kind: 'grassland', isHost: true },
          { q: 1, r: 0, kind: 'urban' },
        ],
      },
    ],
    rateText: '2× / 💧🌊, +1 / 🏡',
  },
  frogs: {
    speciesId: 'frogs',
    clusters: [
      {
        hexes: [
          { q: 0, r: 0, kind: 'marsh', isHost: true },
          { q: 1, r: 0, kind: 'water_or_river', label: '💧🌊' },
          { q: 1, r: -1, kind: 'water_or_river', label: '💧🌊' },
        ],
      },
    ],
    rateText: '2× per wild 🌾',
    restriction: 'No adj. 🏡',
    restrictionKind: 'penalty',
  },
  deer: {
    speciesId: 'deer',
    clusters: [
      {
        hexes: [
          { q: 0, r: 0, kind: 'forest', isHost: true },
          { q: 1, r: 0, kind: 'forest' },
          { q: 0, r: 1, kind: 'forest' },
          { q: 1, r: -1, kind: 'forest' },
        ],
      },
    ],
    rateText: '1× per 2 wild 🌲 (4+)',
    restriction: 'No adj. 🏡',
    restrictionKind: 'penalty',
  },
  ducks: {
    speciesId: 'ducks',
    clusters: [
      {
        hexes: [
          { q: 0, r: 0, kind: 'water_or_river', isHost: true },
          { q: 1, r: 0, kind: 'water_or_river', label: '💧🌊' },
          { q: 0, r: 1, kind: 'grassland' },
        ],
      },
    ],
    rateText: '1× per 2 💧/🌊',
  },
  beavers: {
    speciesId: 'beavers',
    clusters: [
      {
        hexes: [
          { q: -1, r: 0, kind: 'forest' },
          { q: 0, r: 0, kind: 'river', isHost: true },
          { q: 1, r: 0, kind: 'grassland' },
        ],
      },
    ],
    rateText: '1× per 🌊',
    restriction: 'No adj. 🏡',
    restrictionKind: 'ban',
  },
  badgers: {
    speciesId: 'badgers',
    clusters: [
      {
        hexes: [
          { q: -1, r: 0, kind: 'highland', isHost: true },
          { q: -1, r: 1, kind: 'highland' },
          { q: 0, r: 0, kind: 'forest' },
          { q: 1, r: 0, kind: 'forest' },
          { q: 0, r: 1, kind: 'forest' },
        ],
      },
    ],
    rateText: '1× per 2 wild 🪨 (3+ 🌲)',
    restriction: 'No adj. 🏡',
    restrictionKind: 'penalty',
  },
  herons: {
    speciesId: 'herons',
    clusters: [
      {
        hexes: [
          { q: 0, r: 0, kind: 'water_or_river', isHost: true },
          { q: 1, r: 0, kind: 'marsh', label: '🐸' },
        ],
      },
    ],
    rateText: '1× per 💧/🌊 · 1/🐸',
    restriction: 'No adj. 🏡',
    restrictionKind: 'ban',
  },
  songbirds: {
    speciesId: 'songbirds',
    clusters: [
      {
        hexes: [
          { q: 0, r: 0, kind: 'urban', isHost: true },
          { q: 1, r: 0, kind: 'urban', label: '+1' },
        ],
      },
    ],
    rateText: '2× / 🏡 (+1 / adj. 🏡)',
  },
  foxes: {
    speciesId: 'foxes',
    clusters: [
      {
        hexes: [
          { q: 0, r: 0, kind: 'forest', isHost: true },
          { q: 1, r: 0, kind: 'urban' },
        ],
      },
      {
        hexes: [
          { q: 0, r: 0, kind: 'forest', isHost: true },
          { q: 1, r: 0, kind: 'grassland', label: '2🐇' },
        ],
      },
    ],
    rateText: '1 / 🏡  +  1 / 2🐇',
  },
  wolves: {
    speciesId: 'wolves',
    clusters: [
      {
        hexes: [
          { q: -1, r: 0, kind: 'water_or_river', label: '💧🌊' },
          { q: 0, r: 0, kind: 'forest', isHost: true },
          { q: 1, r: 0, kind: 'grassland', label: '4🐇' },
        ],
      },
    ],
    rateText: '1× per 4🐇',
    restriction: 'No 🏡',
    restrictionKind: 'ban',
  },
  bears: {
    speciesId: 'bears',
    clusters: [
      {
        hexes: [
          { q: -1, r: 0, kind: 'river', label: '2🦫' },
          { q: 0, r: 0, kind: 'mountain', isHost: true },
          { q: 1, r: 0, kind: 'forest', label: '3🦌' },
          { q: 1, r: -1, kind: 'forest' },
          { q: 0, r: 1, kind: 'forest' },
        ],
      },
    ],
    rateText: '1 / 3🦌 or 2🦫',
    restriction: 'No 🏡',
    restrictionKind: 'ban',
  },
  eagles: {
    speciesId: 'eagles',
    clusters: [
      {
        hexes: [
          { q: -1, r: 0, kind: 'mountain' },
          { q: 0, r: 0, kind: 'mountain', isHost: true },
          { q: 1, r: 0, kind: 'mountain' },
          { q: 0, r: 1, kind: 'mountain' },
          { q: 1, r: -1, kind: 'mountain' },
        ],
      },
    ],
    rateText: '1× per 5 ⛰️',
    restriction: 'No 🏡',
    restrictionKind: 'ban',
  },
  lynx: {
    speciesId: 'lynx',
    clusters: [
      {
        hexes: [
          { q: -1, r: 0, kind: 'mountain' },
          { q: -1, r: 1, kind: 'mountain' },
          { q: 0, r: 0, kind: 'ancient_forest', isHost: true },
          { q: 1, r: 0, kind: 'ancient_forest' },
          { q: 0, r: 1, kind: 'ancient_forest' },
          { q: 1, r: -1, kind: 'ancient_forest' },
          { q: 1, r: 1, kind: 'ancient_forest' },
        ],
      },
    ],
    rateText: '1× per 5 ✨',
    restriction: 'No 🏡',
    restrictionKind: 'ban',
  },
};

function hexPolygonPoints(cx: number, cy: number, radius: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    // Pointy-top hexagon: vertices at -90°, -30°, 30°, 90°, 150°, 210°
    const angle = (Math.PI / 180) * (60 * i - 90);
    const x = cx + radius * Math.cos(angle);
    const y = cy + radius * Math.sin(angle);
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

function renderClusterSvg(
  cluster: DiagramCluster,
  speciesEmoji: string,
  hexRadius: number
): string {
  const sqrt3 = Math.sqrt(3);
  const coords = cluster.hexes.map((h) => ({
    ...h,
    cx: hexRadius * sqrt3 * (h.q + h.r * 0.5),
    cy: hexRadius * 1.5 * h.r,
  }));

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const c of coords) {
    const hw = hexRadius * (sqrt3 * 0.5);
    if (c.cx - hw < minX) minX = c.cx - hw;
    if (c.cx + hw > maxX) maxX = c.cx + hw;
    if (c.cy - hexRadius < minY) minY = c.cy - hexRadius;
    if (c.cy + hexRadius > maxY) maxY = c.cy + hexRadius;
  }

  const pad = 5;
  const vbX = minX - pad;
  const vbY = minY - pad;
  const vbW = maxX - minX + pad * 2;
  const vbH = maxY - minY + pad * 2;

  const needsSplitGrad = coords.some((c) => c.kind === 'water_or_river');
  const defs = needsSplitGrad
    ? `<defs><linearGradient id="hex-water-river-grad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="48%" stop-color="#2b6ca3"/><stop offset="52%" stop-color="#68bce6"/></linearGradient></defs>`
    : '';

  // Render non-host hexes first so the host highlight ring sits crisply on top
  const sorted = [...coords].sort((a, b) => Number(Boolean(a.isHost)) - Number(Boolean(b.isHost)));

  const shapes = sorted
    .map((h) => {
      const style = HEX_STYLE[h.kind];
      const outerPts = hexPolygonPoints(h.cx, h.cy, hexRadius - 0.6);
      const innerPts = hexPolygonPoints(h.cx, h.cy, hexRadius - 3.0);

      const hostRing = h.isHost
        ? `<polygon points="${outerPts}" fill="none" stroke="#fffdf7" stroke-width="2.6" stroke-linejoin="round"/>
           <polygon points="${innerPts}" fill="none" stroke="#f5d27a" stroke-width="1.3" stroke-linejoin="round" opacity="0.9"/>`
        : '';

      const centerText = h.isHost
        ? speciesEmoji
        : h.label ?? style.emoji;

      const isMultiChar = !h.isHost && Boolean(h.label && h.label.length > 2);
      const fontSize = h.isHost
        ? Math.round(hexRadius * 0.88)
        : isMultiChar
          ? Math.round(hexRadius * 0.56)
          : Math.round(hexRadius * 0.72);

      const badgePill =
        !h.isHost && h.label
          ? `<rect x="${(h.cx - hexRadius * 0.66).toFixed(1)}" y="${(h.cy - hexRadius * 0.36).toFixed(1)}" width="${(hexRadius * 1.32).toFixed(1)}" height="${(hexRadius * 0.72).toFixed(1)}" rx="${(hexRadius * 0.34).toFixed(1)}" fill="rgba(255, 252, 244, 0.9)" stroke="rgba(59, 47, 36, 0.25)" stroke-width="0.9"/>`
          : '';

      const textFill = !h.isHost && h.label ? '#3b2f24' : '#ffffff';

      return `<g>
        <polygon points="${outerPts}" fill="${style.fill}" stroke="${style.stroke}" stroke-width="${h.kind === 'ancient_forest' ? '2' : '1.4'}" stroke-linejoin="round"/>
        ${hostRing}
        ${badgePill}
        <text x="${h.cx.toFixed(1)}" y="${(h.cy + 0.8).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${fontSize}" font-weight="700" fill="${textFill}" font-family="'VarelaRound', sans-serif">${centerText}</text>
      </g>`;
    })
    .join('');

  return `<svg class="hex-diagram-svg" viewBox="${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}" width="${Math.round(vbW)}" height="${Math.round(vbH)}" role="img" aria-hidden="true">${defs}${shapes}</svg>`;
}

export function renderHabitatDiagramHtml(
  speciesId: SpeciesId,
  options?: { compact?: boolean; includeHeader?: boolean }
): string {
  const spec = SPECIES_DIAGRAMS[speciesId];
  const meta = SPECIES_META[speciesId];
  const habitatLabel = BIOME_META[meta.habitat].label;
  const compact = Boolean(options?.compact);
  const hexRadius = compact ? 15 : 19;

  const clustersHtml = spec.clusters
    .map((cluster) => renderClusterSvg(cluster, meta.emoji, hexRadius))
    .join('<span class="hex-diagram-or">OR</span>');

  const restrictionHtml = spec.restriction
    ? `<span class="hex-diagram-pill ${spec.restrictionKind === 'ban' ? 'ban' : 'penalty'}">${spec.restriction}</span>`
    : '';

  const headerHtml = options?.includeHeader
    ? `<div class="hex-diagram-head">
        <span class="hex-diagram-species">
          <span class="species-icon habitat-${meta.habitat}" title="${habitatLabel} habitat" aria-hidden="true">${meta.emoji}</span>
          <span>${meta.label}</span>
        </span>
        <span class="legend-badge ${meta.role === 'Prey' ? 'prey' : meta.role === 'Apex Predator' ? 'apex' : ''}">${meta.role === 'Apex Predator' ? 'Apex' : meta.role}</span>
      </div>`
    : '';

  return `<div class="hex-diagram-card${compact ? ' compact' : ''}">
    ${headerHtml}
    <div class="hex-diagram-stage">${clustersHtml}</div>
    <div class="hex-diagram-meta">
      <span class="hex-diagram-pill rate">${spec.rateText}</span>
      ${restrictionHtml}
    </div>
  </div>`;
}
