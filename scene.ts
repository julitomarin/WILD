import * as THREE from 'three';
import {
  Biome,
  EcosystemSnapshot,
  PlaceableBiome,
  PlacedTile,
  RegionPopulationDelta,
  SpeciesId,
  resolvePlaceableTile,
} from './types';
import { GridCell, ProceduralGrid, hashCellId, pointInCellAlongAngle, seededRandom } from './grid';
import {
  AnimalVisual,
  BuiltTileVisual,
  TILE_BASE_HEIGHT,
  applySeasonToBuiltTile,
  buildAnimalVisual,
  buildTileVisual,
  createGhostPolygonGeometry,
} from './models';
import {
  INITIAL_SEASON_PHASE,
  SEASON_CYCLE_SECONDS,
  SeasonName,
  getSeasonName,
  normalizeSeasonPhase,
} from './seasons';
import { CozyWeatherSystem, MistAnchor } from './weather';

interface AnimatedTileEntry {
  key: string;
  phaseOffset: number;
  biome: Biome;
  originBiome?: Biome;
  built: BuiltTileVisual;
  popTime: number;
  popDuration: number;
}

interface BurstParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
}

interface RadialPulseEffect {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  delay: number;
  duration: number;
  startScale: number;
  endScale: number;
  maxOpacity: number;
  sustain?: boolean;
  pulseFreq?: number;
}

const GHOST_BIOME_COLORS: Record<PlaceableBiome, number> = {
  grassland: 0x8bc366,
  forest: 0x4b8749,
  water: 0x52b2cf,
  mountain: 0x9c9a96,
  urban: 0xe6a15c,
  town_grassland: 0xd9a85b,
  town_mountain: 0xa69b8d,
  town_water: 0x58a7c4,
  town_forest: 0x628c56,
};

const SUN_LIGHT_OFFSET = new THREE.Vector3(14, 22, 9);
const DEFAULT_CAMERA_YAW = Math.PI * 0.25;
const ISO_BASE_LEN = Math.sqrt(1 + 1.08 * 1.08 + 1);
const ISO_Y = 1.08 / ISO_BASE_LEN;
const ISO_HORIZ = Math.SQRT2 / ISO_BASE_LEN;
const ROTATE_KEY_SPEED = 1.65;
const ROTATE_STEP_RAD = Math.PI / 4;

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      if (mesh.geometry) mesh.geometry.dispose();
    }
  });
}

export class DioramaScene {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.OrthographicCamera;

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;
  private tabletopMesh: THREE.Mesh;
  private tabletopMat: THREE.MeshStandardMaterial;

  private tileRoot = new THREE.Group();
  private ghostRoot = new THREE.Group();
  private animalRoot = new THREE.Group();
  private particleRoot = new THREE.Group();
  private weather = new CozyWeatherSystem();

  private grid: ProceduralGrid | null = null;
  private currentTiles = new Map<string, PlacedTile>();
  private tileEntries = new Map<string, AnimatedTileEntry>();
  private ghostMeshes = new Map<string, THREE.Mesh>();
  private hoveredPreviewGroup: THREE.Group | null = null;
  private hoveredPreviewSignature: string | null = null;
  private hoveredGhostKey: string | null = null;
  private hoveredTileKey: string | null = null;
  private animals: AnimalVisual[] = [];
  private particles: BurstParticle[] = [];
  private radialPulses: RadialPulseEffect[] = [];

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2(-10, -10);
  private lastClientX = 0;
  private lastClientY = 0;

  // Auto-framing, panning, rotation & user zoom camera state
  private autoCenter = new THREE.Vector3(0, 0.25, 0);
  private targetPanOffset = new THREE.Vector3(0, 0, 0);
  private currentLookAt = new THREE.Vector3(0, 0.25, 0);
  private targetLookAt = new THREE.Vector3(0, 0.25, 0);
  private baseFrustumHalf = 4.6;
  private userZoom = 1.0;
  private currentFrustumHalf = 4.6;
  private targetFrustumHalf = 4.6;
  private currentYaw = DEFAULT_CAMERA_YAW;
  private targetYaw = DEFAULT_CAMERA_YAW;
  private isoDir = new THREE.Vector3(1, 1.08, 1).normalize();
  private camDistance = 32;

  // Isometric ground-plane basis vectors for panning (dynamically aligned to currentYaw)
  private groundRight = new THREE.Vector3(1, 0, -1).normalize();
  private groundForward = new THREE.Vector3(-1, 0, -1).normalize();

  // Panning & rotation input state
  private isPanning = false;
  private panPointerId: number | null = null;
  private panLastX = 0;
  private panLastY = 0;
  private isRotating = false;
  private rotatePointerId: number | null = null;
  private rotateLastX = 0;
  private pressedPanKeys = new Set<string>();
  private pressedRotateKeys = new Set<'left' | 'right'>();
  private lastReportedPanned = false;

  private elapsedTime = 0;
  private seasonPhase = INITIAL_SEASON_PHASE;
  private lastAppliedSeasonPhase = INITIAL_SEASON_PHASE;

  // Callbacks
  private onSlotClick: (cellId: string) => void;
  private onTileHover: (key: string | null, clientX: number, clientY: number) => void;
  private onSlotHover: (cellId: string | null, clientX: number, clientY: number) => void;
  private onSlotHoverChange: () => void;
  private onZoomChange: (zoom: number) => void;
  private onPanChange: (isPanned: boolean) => void;
  private isInteractive: () => boolean;
  private getActiveTile: () => PlaceableBiome | null;
  private getPreviewTile: (cellId: string) => { biome: Biome; originBiome?: Biome } | null;

  // Shared particle geometry
  private particleGeo = new THREE.OctahedronGeometry(0.055, 0);

  constructor(
    canvas: HTMLCanvasElement,
    callbacks: {
      onSlotClick: (cellId: string) => void;
      onTileHover: (key: string | null, clientX: number, clientY: number) => void;
      onSlotHover: (cellId: string | null, clientX: number, clientY: number) => void;
      onSlotHoverChange: () => void;
      onZoomChange: (zoom: number) => void;
      onPanChange: (isPanned: boolean) => void;
      isInteractive: () => boolean;
      getActiveTile: () => PlaceableBiome | null;
      getPreviewTile: (cellId: string) => { biome: Biome; originBiome?: Biome } | null;
    }
  ) {
    this.canvas = canvas;
    this.onSlotClick = callbacks.onSlotClick;
    this.onTileHover = callbacks.onTileHover;
    this.onSlotHover = callbacks.onSlotHover;
    this.onSlotHoverChange = callbacks.onSlotHoverChange;
    this.onZoomChange = callbacks.onZoomChange;
    this.onPanChange = callbacks.onPanChange;
    this.isInteractive = callbacks.isInteractive;
    this.getActiveTile = callbacks.getActiveTile;
    this.getPreviewTile = callbacks.getPreviewTile;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf4ecd6);
    this.scene.fog = new THREE.Fog(0xf4ecd6, 42, 84);

    this.camera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.5, 120);
    this.updateCameraProjection();

    // Soft, sunlit daytime lighting
    this.hemiLight = new THREE.HemisphereLight(0xdcf0ff, 0xd4ba92, 1.55);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff6e2, 2.75);
    this.sunLight.position.copy(SUN_LIGHT_OFFSET);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 65;
    const d = 16;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.fillLight = new THREE.DirectionalLight(0xaed4ff, 0.62);
    this.fillLight.position.set(-10, 12, -10);
    this.scene.add(this.fillLight);

    // Sunlit birch-wood tabletop surface
    const texLoader = new THREE.TextureLoader();
    const woodTex = texLoader.load('assets/textures/tabletop_wood.png');
    woodTex.colorSpace = THREE.SRGBColorSpace;
    woodTex.wrapS = THREE.RepeatWrapping;
    woodTex.wrapT = THREE.RepeatWrapping;
    woodTex.repeat.set(16, 16);

    this.tabletopMat = new THREE.MeshStandardMaterial({
      map: woodTex,
      color: 0xfff6e5,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.tabletopMesh = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), this.tabletopMat);
    this.tabletopMesh.rotation.x = -Math.PI * 0.5;
    this.tabletopMesh.position.y = -0.005;
    this.tabletopMesh.receiveShadow = true;
    this.scene.add(this.tabletopMesh);

    this.scene.add(this.tileRoot);
    this.scene.add(this.ghostRoot);
    this.scene.add(this.animalRoot);
    this.scene.add(this.particleRoot);
    this.scene.add(this.weather.root);

    this.bindEvents();
    this.resize();
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerUp);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.isPanning && !this.isRotating) {
        this.clearHover();
      }
    });
  }

  private normalizePanKey(key: string): string | null {
    switch (key) {
      case 'w':
      case 'W':
      case 'ArrowUp':
        return 'up';
      case 's':
      case 'S':
      case 'ArrowDown':
        return 'down';
      case 'a':
      case 'A':
      case 'ArrowLeft':
        return 'left';
      case 'd':
      case 'D':
      case 'ArrowRight':
        return 'right';
      default:
        return null;
    }
  }

  private normalizeRotateKey(key: string): 'left' | 'right' | null {
    switch (key) {
      case 'q':
      case 'Q':
        return 'left';
      case 'e':
      case 'E':
        return 'right';
      default:
        return null;
    }
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    const rot = this.normalizeRotateKey(e.key);
    if (rot) {
      if (!this.isInteractive()) return;
      this.pressedRotateKeys.add(rot);
      return;
    }
    const dir = this.normalizePanKey(e.key);
    if (!dir) return;
    if (!this.isInteractive()) return;
    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
    }
    this.pressedPanKeys.add(dir);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    const rot = this.normalizeRotateKey(e.key);
    if (rot) {
      this.pressedRotateKeys.delete(rot);
      return;
    }
    const dir = this.normalizePanKey(e.key);
    if (dir) {
      this.pressedPanKeys.delete(dir);
    }
  };

  private handleWindowBlur = (): void => {
    this.pressedPanKeys.clear();
    this.pressedRotateKeys.clear();
    if (this.isPanning) {
      this.isPanning = false;
      this.panPointerId = null;
      this.canvas.style.cursor = 'default';
    }
    if (this.isRotating) {
      this.isRotating = false;
      this.rotatePointerId = null;
      this.canvas.style.cursor = 'default';
    }
  };

  private updateIsoBasisFromYaw(): void {
    const sinY = Math.sin(this.currentYaw);
    const cosY = Math.cos(this.currentYaw);
    this.isoDir.set(ISO_HORIZ * sinY, ISO_Y, ISO_HORIZ * cosY);
    this.groundRight.set(cosY, 0, -sinY);
    this.groundForward.set(-sinY, 0, -cosY);
  }

  private clampPanOffset(): void {
    const maxPan = Math.max(12, this.baseFrustumHalf * 2.4);
    this.targetPanOffset.x = Math.max(-maxPan, Math.min(maxPan, this.targetPanOffset.x));
    this.targetPanOffset.z = Math.max(-maxPan, Math.min(maxPan, this.targetPanOffset.z));
    this.targetPanOffset.y = 0;
    this.syncTargetLookAt();
    this.notifyPanState();
  }

  private syncTargetLookAt(): void {
    this.targetLookAt.copy(this.autoCenter).add(this.targetPanOffset);
  }

  private notifyPanState(): void {
    const modified = this.isViewModified();
    if (modified !== this.lastReportedPanned) {
      this.lastReportedPanned = modified;
      this.onPanChange(modified);
    }
  }

  public isPanned(): boolean {
    return this.targetPanOffset.x * this.targetPanOffset.x + this.targetPanOffset.z * this.targetPanOffset.z > 0.04;
  }

  public isRotated(): boolean {
    const tau = Math.PI * 2;
    const diff = (((this.targetYaw - DEFAULT_CAMERA_YAW + Math.PI) % tau) + tau) % tau - Math.PI;
    return Math.abs(diff) > 0.015;
  }

  public isViewModified(): boolean {
    return this.isPanned() || this.isRotated();
  }

  public getYaw(): number {
    return this.targetYaw;
  }

  public getYawDegrees(): number {
    const tau = Math.PI * 2;
    const diff = (((this.targetYaw - DEFAULT_CAMERA_YAW + Math.PI) % tau) + tau) % tau - Math.PI;
    return Math.round((diff * 180) / Math.PI);
  }

  public rotateBy(deltaRadians: number): void {
    this.targetYaw += deltaRadians;
    this.notifyPanState();
  }

  public rotateLeft(): void {
    this.rotateBy(-ROTATE_STEP_RAD);
  }

  public rotateRight(): void {
    this.rotateBy(ROTATE_STEP_RAD);
  }

  public setYaw(yawRadians: number): void {
    this.targetYaw = yawRadians;
    this.notifyPanState();
  }

  public resetRotation(): void {
    const tau = Math.PI * 2;
    const diff = (((this.currentYaw - DEFAULT_CAMERA_YAW + Math.PI) % tau) + tau) % tau - Math.PI;
    this.currentYaw = DEFAULT_CAMERA_YAW + diff;
    this.targetYaw = DEFAULT_CAMERA_YAW;
    this.notifyPanState();
  }

  public getPanOffset(): { x: number; z: number } {
    return {
      x: Math.round(this.targetPanOffset.x * 100) / 100,
      z: Math.round(this.targetPanOffset.z * 100) / 100,
    };
  }

  public panByWorld(dx: number, dz: number): void {
    this.targetPanOffset.x += dx;
    this.targetPanOffset.z += dz;
    this.clampPanOffset();
  }

  public resetPan(): void {
    this.targetPanOffset.set(0, 0, 0);
    this.syncTargetLookAt();
    this.notifyPanState();
  }

  public resetPanAndRotation(): void {
    this.resetPan();
    this.resetRotation();
  }

  public resetView(): void {
    this.resetPan();
    this.resetRotation();
    this.resetZoom();
  }

  private handleWheel = (e: WheelEvent): void => {
    if (!this.isInteractive()) return;
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0014);
    this.setZoom(this.userZoom * factor);
  };

  public getZoom(): number {
    return this.userZoom;
  }

  public setZoom(z: number): void {
    this.userZoom = Math.max(0.45, Math.min(2.6, z));
    this.targetFrustumHalf = Math.max(2.0, Math.min(28, this.baseFrustumHalf / this.userZoom));
    this.onZoomChange(this.userZoom);
  }

  public zoomIn(): void {
    this.setZoom(this.userZoom * 1.2);
  }

  public zoomOut(): void {
    this.setZoom(this.userZoom / 1.2);
  }

  public resetZoom(): void {
    this.setZoom(1.0);
  }

  private handleResize = (): void => {
    this.resize();
  };

  public resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.weather.updatePixelRatio(this.renderer.getPixelRatio());
    this.updateCameraProjection();
  }

  private updateCameraProjection(): void {
    const aspect = Math.max(0.4, window.innerWidth / Math.max(1, window.innerHeight));
    const halfH = this.currentFrustumHalf;
    const halfW = halfH * aspect;
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();

    this.camera.position
      .copy(this.currentLookAt)
      .addScaledVector(this.isoDir, this.camDistance);
    this.camera.lookAt(this.currentLookAt);
  }

  private updatePointerCoords(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;
  }

  private handlePointerMove = (e: PointerEvent): void => {
    this.updatePointerCoords(e);
    if (this.isRotating && e.pointerId === this.rotatePointerId) {
      const dx = e.clientX - this.rotateLastX;
      this.rotateLastX = e.clientX;
      this.targetYaw -= dx * 0.0075;
      this.notifyPanState();
      this.canvas.style.cursor = 'ew-resize';
      return;
    }
    if (this.isPanning && e.pointerId === this.panPointerId) {
      const dx = e.clientX - this.panLastX;
      const dy = e.clientY - this.panLastY;
      this.panLastX = e.clientX;
      this.panLastY = e.clientY;

      const viewH = Math.max(1, this.canvas.clientHeight || window.innerHeight);
      const worldPerPx = (2 * this.currentFrustumHalf) / viewH;
      const vertScale = worldPerPx / Math.max(0.35, this.isoDir.y);

      // Grab-and-drag feel: dragging right moves lookAt left; dragging down moves lookAt forward (screen up)
      this.targetPanOffset.addScaledVector(this.groundRight, -dx * worldPerPx);
      this.targetPanOffset.addScaledVector(this.groundForward, dy * vertScale);
      this.clampPanOffset();
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (!this.isInteractive()) {
      this.clearHover();
      return;
    }
    this.performHoverRaycast();
  };

  private handlePointerDown = (e: PointerEvent): void => {
    // Right-click (2) or Alt + drag initiates smooth camera rotation around the island
    if (
      e.pointerType === 'mouse' &&
      (e.button === 2 || (e.altKey && (e.button === 0 || e.button === 1)))
    ) {
      if (!this.isInteractive()) return;
      e.preventDefault();
      this.isRotating = true;
      this.rotatePointerId = e.pointerId;
      this.rotateLastX = e.clientX;
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable in synthetic events
      }
      this.clearHover();
      this.canvas.style.cursor = 'ew-resize';
      return;
    }

    // Middle-click (1) initiates camera panning
    if (e.pointerType === 'mouse' && e.button === 1) {
      if (!this.isInteractive()) return;
      e.preventDefault();
      this.isPanning = true;
      this.panPointerId = e.pointerId;
      this.panLastX = e.clientX;
      this.panLastY = e.clientY;
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable in synthetic events
      }
      this.clearHover();
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (e.button !== 0 && e.pointerType === 'mouse') return;
    this.updatePointerCoords(e);
    if (!this.isInteractive()) return;

    this.performHoverRaycast();
    if (this.hoveredGhostKey) {
      this.onSlotClick(this.hoveredGhostKey);
    }
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (this.isRotating && e.pointerId === this.rotatePointerId) {
      this.isRotating = false;
      this.rotatePointerId = null;
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
      this.canvas.style.cursor = 'default';
      this.updatePointerCoords(e);
      if (this.isInteractive()) {
        this.performHoverRaycast();
      }
      return;
    }
    if (!this.isPanning || e.pointerId !== this.panPointerId) return;
    this.isPanning = false;
    this.panPointerId = null;
    try {
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
    this.canvas.style.cursor = 'default';
    this.updatePointerCoords(e);
    if (this.isInteractive()) {
      this.performHoverRaycast();
    }
  };

  private clearHover(): void {
    if (this.hoveredGhostKey) {
      this.setGhostHighlight(this.hoveredGhostKey, false);
      this.hoveredGhostKey = null;
      this.onSlotHover(null, 0, 0);
    }
    if (this.hoveredPreviewGroup) {
      this.hoveredPreviewGroup.visible = false;
    }
    if (this.hoveredTileKey) {
      this.hoveredTileKey = null;
      this.onTileHover(null, 0, 0);
    }
    this.canvas.style.cursor = 'default';
  }

  private setGhostHighlight(key: string, highlighted: boolean): void {
    const mesh = this.ghostMeshes.get(key);
    if (!mesh) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    mat.opacity = highlighted ? 0.65 : 0.28;
    mesh.position.y = highlighted ? 0.05 : 0.0;
  }

  private disposeHoveredPreview(): void {
    if (!this.hoveredPreviewGroup) return;
    this.ghostRoot.remove(this.hoveredPreviewGroup);
    this.hoveredPreviewGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
          else mesh.material.dispose();
        }
      }
    });
    this.hoveredPreviewGroup = null;
    this.hoveredPreviewSignature = null;
  }

  private ensureHoveredPreview(cell: GridCell, biome: Biome, originBiome?: Biome): void {
    const sig = `${cell.id}:${biome}:${originBiome ?? ''}`;
    if (this.hoveredPreviewGroup && this.hoveredPreviewSignature === sig) return;
    this.disposeHoveredPreview();

    const built = buildTileVisual(cell, biome, this.currentTiles, originBiome, this.seasonPhase);
    built.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        const orig = mesh.material as THREE.MeshStandardMaterial;
        const clone = orig.clone();
        clone.transparent = true;
        clone.opacity = 0.62;
        mesh.material = clone;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
      }
    });
    built.group.visible = false;
    this.hoveredPreviewGroup = built.group;
    this.hoveredPreviewSignature = sig;
    this.ghostRoot.add(built.group);
  }

  private performHoverRaycast(): void {
    this.raycaster.setFromCamera(this.pointer, this.camera);

    // 1. Check ghost slots first
    const ghostList = Array.from(this.ghostMeshes.values());
    const ghostHits = this.raycaster.intersectObjects(ghostList, false);
    if (ghostHits.length > 0) {
      const hitKey = ghostHits[0].object.userData.cellId as string;
      if (this.hoveredTileKey) {
        this.hoveredTileKey = null;
        this.onTileHover(null, 0, 0);
      }
      if (this.hoveredGhostKey !== hitKey) {
        if (this.hoveredGhostKey) this.setGhostHighlight(this.hoveredGhostKey, false);
        this.hoveredGhostKey = hitKey;
        this.setGhostHighlight(hitKey, true);
        this.onSlotHoverChange();
      }
      this.onSlotHover(hitKey, this.lastClientX, this.lastClientY);

      const active = this.getActiveTile();
      const cell = this.grid?.getCell(hitKey);
      if (active && cell) {
        const preview = this.getPreviewTile(hitKey);
        const fallback = resolvePlaceableTile(active);
        const previewBiome = preview?.biome ?? fallback.biome;
        const previewOrigin = preview ? preview.originBiome : fallback.originBiome;
        this.ensureHoveredPreview(cell, previewBiome, previewOrigin);
        if (this.hoveredPreviewGroup) {
          this.hoveredPreviewGroup.position.set(cell.center.x, 0.04, cell.center.z);
          this.hoveredPreviewGroup.visible = true;
        }
      }
      this.canvas.style.cursor = 'pointer';
      return;
    }

    if (this.hoveredGhostKey) {
      this.setGhostHighlight(this.hoveredGhostKey, false);
      this.hoveredGhostKey = null;
      this.onSlotHover(null, 0, 0);
    }
    if (this.hoveredPreviewGroup) {
      this.hoveredPreviewGroup.visible = false;
    }

    // 2. Check placed tiles for hover tooltip
    const tileHits = this.raycaster.intersectObjects(this.tileRoot.children, true);
    if (tileHits.length > 0) {
      let obj: THREE.Object3D | null = tileHits[0].object;
      let foundKey: string | null = null;
      while (obj && obj !== this.tileRoot) {
        if (obj.userData && typeof obj.userData.cellId === 'string') {
          foundKey = obj.userData.cellId;
          break;
        }
        obj = obj.parent;
      }
      if (foundKey) {
        this.hoveredTileKey = foundKey;
        this.onTileHover(foundKey, this.lastClientX, this.lastClientY);
        this.canvas.style.cursor = 'default';
        return;
      }
    }

    if (this.hoveredTileKey) {
      this.hoveredTileKey = null;
      this.onTileHover(null, 0, 0);
    }
    this.canvas.style.cursor = 'default';
  }

  public syncBoard(
    grid: ProceduralGrid,
    tiles: Map<string, PlacedTile>,
    validSlots: string[],
    activeTile: PlaceableBiome | null,
    snapshot: EcosystemSnapshot,
    popKeys: Set<string>,
    transformKeys: Set<string>,
    forceRebuildAll = false
  ): void {
    this.grid = grid;
    this.currentTiles = tiles;

    // Remove deleted tiles (e.g. on reset or grid regeneration)
    if (forceRebuildAll && this.radialPulses.length > 0) {
      for (const rp of this.radialPulses) {
        this.particleRoot.remove(rp.mesh);
        rp.mesh.geometry.dispose();
        rp.material.dispose();
      }
      this.radialPulses = [];
    }
    for (const [k, entry] of this.tileEntries.entries()) {
      if (forceRebuildAll || !tiles.has(k)) {
        this.tileRoot.remove(entry.built.group);
        disposeObjectTree(entry.built.group);
        this.tileEntries.delete(k);
      }
    }

    // Rebuild or add tiles (rebuild edge-sharing neighbors too so same-biome bridges, ridges & river arms update seamlessly)
    const rebuildKeys = new Set<string>(popKeys);
    for (const tk of transformKeys) rebuildKeys.add(tk);
    for (const k of Array.from(rebuildKeys)) {
      for (const nk of grid.getNeighborIds(k)) {
        if (tiles.has(nk)) rebuildKeys.add(nk);
      }
    }

    for (const tile of tiles.values()) {
      const cell = grid.getCell(tile.key);
      if (!cell) continue;
      const existing = this.tileEntries.get(tile.key);
      if (
        !existing ||
        existing.biome !== tile.biome ||
        existing.originBiome !== tile.originBiome ||
        rebuildKeys.has(tile.key)
      ) {
        if (existing) {
          this.tileRoot.remove(existing.built.group);
          disposeObjectTree(existing.built.group);
        }
        const built = buildTileVisual(cell, tile.biome, tiles, tile.originBiome, this.seasonPhase);
        built.group.position.set(cell.center.x, 0, cell.center.z);
        built.group.userData.cellId = tile.key;

        const shouldPop = popKeys.has(tile.key) || transformKeys.has(tile.key);
        if (shouldPop) {
          built.group.scale.setScalar(0.05);
        }
        this.tileRoot.add(built.group);

        this.tileEntries.set(tile.key, {
          key: tile.key,
          phaseOffset: (hashCellId(tile.key, 7) & 0xff) * 0.05,
          biome: tile.biome,
          originBiome: tile.originBiome,
          built,
          popTime: shouldPop ? 0 : 1,
          popDuration: transformKeys.has(tile.key) ? 0.42 : 0.3,
        });

        if (transformKeys.has(tile.key)) {
          const burstColor =
            tile.biome === 'ancient_forest'
              ? 0x7ef2c2
              : tile.biome === 'urban'
                ? 0xffcf6e
                : tile.biome === 'river'
                  ? 0x7ad9ff
                  : 0xffdf7a;
          this.spawnBurst(cell.center.x, TILE_BASE_HEIGHT + 0.32, cell.center.z, burstColor, 18);
        } else if (popKeys.has(tile.key)) {
          this.spawnBurst(cell.center.x, TILE_BASE_HEIGHT + 0.12, cell.center.z, 0xffffff, 7);
        }
      }
    }

    // Rebuild valid ghost irregular polygon slots
    for (const mesh of this.ghostMeshes.values()) {
      this.ghostRoot.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.ghostMeshes.clear();
    if (this.hoveredGhostKey) {
      this.hoveredGhostKey = null;
      this.onSlotHover(null, 0, 0);
    }
    this.disposeHoveredPreview();

    const ghostColor = activeTile ? GHOST_BIOME_COLORS[activeTile] : 0xffffff;
    if (activeTile) {
      for (const slotId of validSlots) {
        const cell = grid.getCell(slotId);
        if (!cell) continue;
        const geo = createGhostPolygonGeometry(cell);
        const mat = new THREE.MeshStandardMaterial({
          color: ghostColor,
          emissive: ghostColor,
          emissiveIntensity: 0.22,
          roughness: 0.5,
          transparent: true,
          opacity: 0.28,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(cell.center.x, 0, cell.center.z);
        mesh.userData.cellId = slotId;
        this.ghostRoot.add(mesh);
        this.ghostMeshes.set(slotId, mesh);
      }
    }

    // Rebuild 3D roaming animals across unified regions
    this.syncAnimals(grid, snapshot);

    // Recompute smooth auto-framing target for camera & weather particle field
    this.computeAutoFrame(grid, tiles, validSlots, forceRebuildAll);
  }

  /**
   * Immediately updates ghost slot colors & any currently hovered 3D preview
   * when the player selects a different base tile in Troubleshooting mode.
   */
  public updateActiveTileVisual(activeTile: PlaceableBiome | null): void {
    const ghostColor = activeTile ? GHOST_BIOME_COLORS[activeTile] : 0xffffff;
    for (const mesh of this.ghostMeshes.values()) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.color.setHex(ghostColor);
      mat.emissive.setHex(ghostColor);
    }
    this.disposeHoveredPreview();
    if (this.hoveredGhostKey) {
      this.performHoverRaycast();
    }
  }

  private syncAnimals(grid: ProceduralGrid, snapshot: EcosystemSnapshot): void {
    while (this.animalRoot.children.length > 0) {
      this.animalRoot.remove(this.animalRoot.children[0]);
    }
    this.animals = [];

    for (const [tileKey, speciesMap] of snapshot.tileAnimals.entries()) {
      const cell = grid.getCell(tileKey);
      if (!cell) continue;
      let idx = 0;

      for (const [spKey, count] of Object.entries(speciesMap)) {
        const species = spKey as SpeciesId;
        const n = count ?? 0;
        const visualCount = Math.min(n, 5);
        for (let i = 0; i < visualCount; i++) {
          const seed = hashCellId(tileKey, idx * 97 + species.length * 13);
          const rand = seededRandom(seed);
          const { group, motion, baseY } = buildAnimalVisual(species, seed);

          const angle = rand() * Math.PI * 2;
          const pt = pointInCellAlongAngle(cell, angle, 0.14 + rand() * 0.4);
          group.position.set(cell.center.x + pt.x, baseY, cell.center.z + pt.z);
          this.animalRoot.add(group);

          this.animals.push({
            group,
            species,
            motion,
            baseY,
            homeX: cell.center.x,
            homeZ: cell.center.z,
            wanderRadius: motion === 'soar' ? 0.72 : Math.min(0.42, cell.inradius * 0.55),
            phase: rand() * Math.PI * 2,
            speed: motion === 'soar' ? 0.9 : motion === 'flutter' ? 1.8 : 0.65 + rand() * 0.55,
          });
          idx++;
        }
      }
    }
  }

  private computeAutoFrame(
    grid: ProceduralGrid,
    tiles: Map<string, PlacedTile>,
    validSlots: string[],
    resetWeather = false
  ): void {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    const include = (cellId: string) => {
      const cell = grid.getCell(cellId);
      if (!cell) return;
      const r = cell.circumradius;
      if (cell.center.x - r < minX) minX = cell.center.x - r;
      if (cell.center.x + r > maxX) maxX = cell.center.x + r;
      if (cell.center.z - r < minZ) minZ = cell.center.z - r;
      if (cell.center.z + r > maxZ) maxZ = cell.center.z + r;
    };

    const mistAnchors: MistAnchor[] = [];
    for (const t of tiles.values()) {
      include(t.key);
      const cell = grid.getCell(t.key);
      if (!cell) continue;
      if (t.biome === 'water' || t.biome === 'river' || t.biome === 'marsh') {
        mistAnchors.push({ x: cell.center.x, z: cell.center.z, kind: 'water' });
      } else if (t.biome === 'forest' || t.biome === 'ancient_forest') {
        mistAnchors.push({ x: cell.center.x, z: cell.center.z, kind: 'forest' });
      }
    }

    const edgeSampleStep = Math.max(1, Math.floor(validSlots.length / 8));
    for (let i = 0; i < validSlots.length; i++) {
      const s = validSlots[i];
      include(s);
      if (i % edgeSampleStep === 0) {
        const cell = grid.getCell(s);
        if (cell) {
          mistAnchors.push({ x: cell.center.x, z: cell.center.z, kind: 'edge' });
        }
      }
    }

    if (!isFinite(minX)) {
      minX = -2;
      maxX = 2;
      minZ = -2;
      maxZ = 2;
    }

    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    this.autoCenter.set(cx, 0.25, cz);
    this.clampPanOffset();

    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;

    this.weather.updateBounds(
      {
        centerX: cx,
        centerZ: cz,
        halfExtentX: Math.max(2.6, spanX * 0.5),
        halfExtentZ: Math.max(2.6, spanZ * 0.5),
      },
      mistAnchors,
      resetWeather
    );

    const isoW = (spanX + spanZ) * 0.72;
    const isoH = (spanX + spanZ) * 0.45 + 1.8;

    const aspect = Math.max(0.55, window.innerWidth / Math.max(1, window.innerHeight));
    const neededHalfHForHeight = (isoH * 0.5) * 1.34;
    const neededHalfHForWidth = ((isoW * 0.5) / aspect) * 1.16;

    this.baseFrustumHalf = Math.max(3.4, Math.min(20, Math.max(neededHalfHForHeight, neededHalfHForWidth)));
    this.targetFrustumHalf = Math.max(2.0, Math.min(28, this.baseFrustumHalf / this.userZoom));
  }

  public projectCellToScreen(cellId: string, yOffset = 0.65): { x: number; y: number } {
    const cell = this.grid?.getCell(cellId);
    const x = cell ? cell.center.x : 0;
    const z = cell ? cell.center.z : 0;
    const vec = new THREE.Vector3(x, TILE_BASE_HEIGHT + yOffset, z);
    vec.project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: rect.left + ((vec.x + 1) * 0.5) * rect.width,
      y: rect.top + ((-vec.y + 1) * 0.5) * rect.height,
    };
  }

  public projectRegionToScreen(tileKeys: string[], yOffset = 0.62): { x: number; y: number } {
    if (!this.grid || tileKeys.length === 0) {
      return this.projectCellToScreen('', yOffset);
    }
    let sx = 0;
    let sz = 0;
    let count = 0;
    for (const tk of tileKeys) {
      const cell = this.grid.getCell(tk);
      if (!cell) continue;
      sx += cell.center.x;
      sz += cell.center.z;
      count++;
    }
    const cx = count > 0 ? sx / count : 0;
    const cz = count > 0 ? sz / count : 0;
    const vec = new THREE.Vector3(cx, TILE_BASE_HEIGHT + yOffset, cz);
    vec.project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: rect.left + ((vec.x + 1) * 0.5) * rect.width,
      y: rect.top + ((-vec.y + 1) * 0.5) * rect.height,
    };
  }

  private isInternalRegionEdge(
    cell: GridCell,
    edgeIndex: number,
    regionKeySet: Set<string>
  ): boolean {
    const wv = cell.worldVertices;
    const a = wv[edgeIndex];
    const b = wv[(edgeIndex + 1) % wv.length];
    const midX = (a.x + b.x) * 0.5;
    const midZ = (a.z + b.z) * 0.5;
    for (const edge of cell.edges) {
      if (!regionKeySet.has(edge.neighborId)) continue;
      const dx = edge.mid.x - midX;
      const dz = edge.mid.z - midZ;
      if (dx * dx + dz * dz < 1e-4) {
        return true;
      }
    }
    return false;
  }

  /**
   * Builds a flat exact-polygon fill geometry in local XZ coordinates at height `y`.
   */
  private createTileFillGeometry(cell: GridCell, scale: number, y: number): THREE.BufferGeometry {
    const verts = cell.vertices;
    const n = verts.length;
    const positions: number[] = [];
    for (let i = 0; i < n; i++) {
      const v0 = verts[i];
      const v1 = verts[(i + 1) % n];
      positions.push(
        0, y, 0,
        v0.x * scale, y, v0.z * scale,
        v1.x * scale, y, v1.z * scale
      );
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return geo;
  }

  /**
   * Builds a crisp glowing horizontal border ribbon hugging the exact tile polygon
   * between `innerScale` and `outerScale` at height `y`. When `regionKeySet` is provided,
   * internal edges shared with another tile in the same region are skipped so the region
   * outlines cleanly as one unified area.
   */
  private createTileOutlineRibbonGeometry(
    cell: GridCell,
    innerScale: number,
    outerScale: number,
    y: number,
    regionKeySet?: Set<string>
  ): THREE.BufferGeometry | null {
    const verts = cell.vertices;
    const n = verts.length;
    const positions: number[] = [];
    for (let i = 0; i < n; i++) {
      if (regionKeySet && this.isInternalRegionEdge(cell, i, regionKeySet)) continue;
      const a = verts[i];
      const b = verts[(i + 1) % n];
      const axIn = a.x * innerScale;
      const azIn = a.z * innerScale;
      const bxIn = b.x * innerScale;
      const bzIn = b.z * innerScale;
      const axOut = a.x * outerScale;
      const azOut = a.z * outerScale;
      const bxOut = b.x * outerScale;
      const bzOut = b.z * outerScale;

      positions.push(
        axIn, y, azIn,
        axOut, y, azOut,
        bxOut, y, bzOut,
        axIn, y, azIn,
        bxOut, y, bzOut,
        bxIn, y, bzIn
      );
    }
    if (positions.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return geo;
  }

  /**
   * Builds a 3D glowing vertical perimeter collar around the exact tile polygon
   * from `yBottom` to `yTop`, making the highlight unmistakably visible even on tall Mountain/Forest tiles.
   * When `regionKeySet` is provided, internal edges shared within the region are skipped.
   */
  private createTileCollarGeometry(
    cell: GridCell,
    scale: number,
    yBottom: number,
    yTop: number,
    regionKeySet?: Set<string>
  ): THREE.BufferGeometry | null {
    const verts = cell.vertices;
    const n = verts.length;
    const positions: number[] = [];
    for (let i = 0; i < n; i++) {
      if (regionKeySet && this.isInternalRegionEdge(cell, i, regionKeySet)) continue;
      const a = verts[i];
      const b = verts[(i + 1) % n];
      const ax = a.x * scale;
      const az = a.z * scale;
      const bx = b.x * scale;
      const bz = b.z * scale;

      positions.push(
        ax, yBottom, az,
        bx, yBottom, bz,
        bx, yTop, bz,
        ax, yBottom, az,
        bx, yTop, bz,
        ax, yTop, az
      );
    }
    if (positions.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return geo;
  }

  private addTileHighlightLayer(
    cell: GridCell,
    geo: THREE.BufferGeometry | null,
    color: number,
    maxOpacity: number,
    duration: number,
    delay: number,
    renderOrder: number,
    pulseFreq = 2.6
  ): void {
    if (!geo) return;
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cell.center.x, 0, cell.center.z);
    mesh.renderOrder = renderOrder;
    this.particleRoot.add(mesh);
    this.radialPulses.push({
      mesh,
      material: mat,
      age: 0,
      delay,
      duration,
      startScale: 1.0,
      endScale: 1.0,
      maxOpacity,
      sustain: true,
      pulseFreq,
    });
  }

  /**
   * Prominent exact-tile highlights (~2.0s) when a Town spawns:
   * highlights the Town hub itself in radiant gold and each exact affected neighbor tile
   * in distinct colors for urban boost (emerald-gold), suppression (vivid coral-red),
   * or mixed boost + apex suppression (dual amber-gold inner + crimson-coral outer).
   */
  public spawnTownAura(
    cellId: string,
    affectedNeighbors: Array<{ key: string; kind: 'boost' | 'suppress' | 'mixed' }>
  ): void {
    const cell = this.grid?.getCell(cellId);
    if (!cell) return;

    const fillY = TILE_BASE_HEIGHT + 0.088;
    const ribbonY = TILE_BASE_HEIGHT + 0.108;
    const collarBottom = TILE_BASE_HEIGHT + 0.04;
    const collarTop = TILE_BASE_HEIGHT + 0.36;

    // 1. Highlight the Town tile itself (radiant warm gold)
    this.addTileHighlightLayer(
      cell,
      this.createTileFillGeometry(cell, 0.96, fillY),
      0xffd24c,
      0.42,
      2.1,
      0,
      6,
      3.0
    );
    this.addTileHighlightLayer(
      cell,
      this.createTileOutlineRibbonGeometry(cell, 0.78, 1.01, ribbonY),
      0xffea78,
      0.96,
      2.1,
      0,
      7,
      3.0
    );
    this.addTileHighlightLayer(
      cell,
      this.createTileCollarGeometry(cell, 0.99, collarBottom, collarTop + 0.06),
      0xffc636,
      0.56,
      2.1,
      0,
      7,
      3.0
    );

    // 2. Highlight each exact affected immediate neighbor tile
    for (let i = 0; i < affectedNeighbors.length; i++) {
      const n = affectedNeighbors[i];
      const nCell = this.grid?.getCell(n.key);
      if (!nCell) continue;
      const delay = 0.06 + i * 0.03;

      if (n.kind === 'boost') {
        // Urban-boosted tile: bright emerald-gold fill + outline + 3D collar
        this.addTileHighlightLayer(
          nCell,
          this.createTileFillGeometry(nCell, 0.96, fillY),
          0x5ef07e,
          0.42,
          2.05,
          delay,
          6,
          2.8
        );
        this.addTileHighlightLayer(
          nCell,
          this.createTileOutlineRibbonGeometry(nCell, 0.8, 1.01, ribbonY),
          0xffe169,
          0.95,
          2.05,
          delay,
          7,
          2.8
        );
        this.addTileHighlightLayer(
          nCell,
          this.createTileCollarGeometry(nCell, 0.99, collarBottom, collarTop),
          0x6cf288,
          0.54,
          2.05,
          delay,
          7,
          2.8
        );
      } else if (n.kind === 'suppress') {
        // Suppressed wilderness / apex tile: vivid crimson-coral fill + outline + 3D collar
        this.addTileHighlightLayer(
          nCell,
          this.createTileFillGeometry(nCell, 0.96, fillY),
          0xf04d43,
          0.44,
          2.05,
          delay,
          6,
          2.8
        );
        this.addTileHighlightLayer(
          nCell,
          this.createTileOutlineRibbonGeometry(nCell, 0.8, 1.01, ribbonY),
          0xff7a6b,
          0.95,
          2.05,
          delay,
          7,
          2.8
        );
        this.addTileHighlightLayer(
          nCell,
          this.createTileCollarGeometry(nCell, 0.99, collarBottom, collarTop),
          0xf04d43,
          0.56,
          2.05,
          delay,
          7,
          2.8
        );
      } else {
        // Mixed tile (e.g. Forest: Fox boost + Apex/Deer suppression):
        // warm amber-gold inner fill & inner ribbon + vivid coral-red outer outline & 3D collar
        this.addTileHighlightLayer(
          nCell,
          this.createTileFillGeometry(nCell, 0.94, fillY),
          0xffb83d,
          0.38,
          2.05,
          delay,
          6,
          2.8
        );
        this.addTileHighlightLayer(
          nCell,
          this.createTileOutlineRibbonGeometry(nCell, 0.68, 0.84, ribbonY),
          0xffd859,
          0.92,
          2.05,
          delay,
          7,
          2.8
        );
        this.addTileHighlightLayer(
          nCell,
          this.createTileOutlineRibbonGeometry(nCell, 0.85, 1.01, ribbonY + 0.005),
          0xf55347,
          0.95,
          2.05,
          delay,
          8,
          2.8
        );
        this.addTileHighlightLayer(
          nCell,
          this.createTileCollarGeometry(nCell, 0.99, collarBottom, collarTop),
          0xf55347,
          0.52,
          2.05,
          delay,
          7,
          2.8
        );
      }
    }
  }

  /**
   * Prominent region-wide glow, outer-perimeter outline ribbon, and 3D perimeter collar (~2.0s)
   * across every tile in each connected region whose total animal population increased
   * (emerald-gold) or decreased (crimson-coral).
   */
  public spawnRegionPopulationPulses(changes: RegionPopulationDelta[]): void {
    if (!this.grid || changes.length === 0) return;

    const fillY = TILE_BASE_HEIGHT + 0.08;
    const ribbonY = TILE_BASE_HEIGHT + 0.1;
    const collarBottom = TILE_BASE_HEIGHT + 0.035;
    const collarTop = TILE_BASE_HEIGHT + 0.34;

    changes.forEach((ch, regionIdx) => {
      if (ch.delta === 0 || ch.tileKeys.length === 0) return;

      const isGain = ch.delta > 0;
      const fillColor = isGain ? 0x4af27b : 0xf24e44;
      const outlineColor = isGain ? 0xa8ff85 : 0xff8070;
      const collarColor = isGain ? 0x52eb7c : 0xf24e44;
      const stagger = Math.min(0.18, regionIdx * 0.035);
      const regionKeySet = new Set<string>(ch.tileKeys);

      for (const tk of ch.tileKeys) {
        const cell = this.grid?.getCell(tk);
        if (!cell) continue;

        // 1. Vibrant exact-polygon surface glow fill across every tile in the region
        this.addTileHighlightLayer(
          cell,
          this.createTileFillGeometry(cell, 0.99, fillY),
          fillColor,
          isGain ? 0.42 : 0.44,
          2.05,
          stagger,
          5,
          2.6
        );

        // 2. Crisp glowing outer-perimeter outline ribbon (internal shared edges skipped)
        this.addTileHighlightLayer(
          cell,
          this.createTileOutlineRibbonGeometry(cell, 0.81, 1.01, ribbonY, regionKeySet),
          outlineColor,
          0.95,
          2.05,
          stagger,
          6,
          2.6
        );

        // 3. 3D glowing vertical outer-perimeter collar (internal shared edges skipped)
        this.addTileHighlightLayer(
          cell,
          this.createTileCollarGeometry(cell, 0.99, collarBottom, collarTop, regionKeySet),
          collarColor,
          0.54,
          2.05,
          stagger,
          6,
          2.6
        );
      }
    });
  }

  public spawnBurst(x: number, y: number, z: number, color: number, count: number): void {
    const mat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.5,
      roughness: 0.4,
    });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(this.particleGeo, mat);
      m.position.set(x, y, z);
      const a = Math.random() * Math.PI * 2;
      const spd = 0.6 + Math.random() * 1.4;
      this.particleRoot.add(m);
      this.particles.push({
        mesh: m,
        vx: Math.cos(a) * spd,
        vy: 1.4 + Math.random() * 1.6,
        vz: Math.sin(a) * spd,
        age: 0,
        maxAge: 0.55 + Math.random() * 0.35,
      });
    }
  }

  public getSeasonPhase(): number {
    return this.seasonPhase;
  }

  public getSeasonName(): SeasonName {
    return getSeasonName(this.seasonPhase);
  }

  public setSeasonPhase(phase: number): void {
    this.seasonPhase = normalizeSeasonPhase(phase);
    this.applySeasonalFoliage(true);
  }

  private applySeasonalFoliage(force = false): void {
    const rawDiff = Math.abs(this.seasonPhase - this.lastAppliedSeasonPhase);
    const wrappedDiff = Math.min(rawDiff, 4 - rawDiff);
    if (!force && wrappedDiff < 0.0025) return;
    this.lastAppliedSeasonPhase = this.seasonPhase;
    for (const entry of this.tileEntries.values()) {
      applySeasonToBuiltTile(entry.built, this.seasonPhase);
    }
  }

  public step(dt: number): void {
    this.elapsedTime += dt;
    this.seasonPhase = normalizeSeasonPhase(this.seasonPhase + (dt / SEASON_CYCLE_SECONDS) * 4);
    this.applySeasonalFoliage(false);

    // Keyboard rotation (Q / E)
    if (this.pressedRotateKeys.size > 0 && this.isInteractive()) {
      let rotDir = 0;
      if (this.pressedRotateKeys.has('left')) rotDir -= 1;
      if (this.pressedRotateKeys.has('right')) rotDir += 1;
      if (rotDir !== 0) {
        this.targetYaw += rotDir * ROTATE_KEY_SPEED * dt;
        this.notifyPanState();
      }
    }

    // Smooth camera rotation around island (preserves isometric tilt)
    const rotLerpRate = this.isRotating ? 18 : 9.5;
    const rotAlpha = 1 - Math.exp(-dt * rotLerpRate);
    this.currentYaw += (this.targetYaw - this.currentYaw) * rotAlpha;
    this.updateIsoBasisFromYaw();

    // Keyboard panning (WASD / Arrow keys — aligned to current rotated camera view)
    if (this.pressedPanKeys.size > 0 && this.isInteractive()) {
      let moveRight = 0;
      let moveUp = 0;
      if (this.pressedPanKeys.has('right')) moveRight += 1;
      if (this.pressedPanKeys.has('left')) moveRight -= 1;
      if (this.pressedPanKeys.has('up')) moveUp += 1;
      if (this.pressedPanKeys.has('down')) moveUp -= 1;

      if (moveRight !== 0 || moveUp !== 0) {
        const len = Math.hypot(moveRight, moveUp);
        moveRight /= len;
        moveUp /= len;
        const panSpeed = Math.max(4.5, this.currentFrustumHalf * 1.45);
        this.targetPanOffset.addScaledVector(this.groundRight, moveRight * panSpeed * dt);
        this.targetPanOffset.addScaledVector(this.groundForward, moveUp * panSpeed * dt);
        this.clampPanOffset();
      }
    }

    // Smooth camera auto-framing & panning
    const panLerpRate = this.isPanning ? 18 : 6.5;
    const lookAlpha = 1 - Math.exp(-dt * panLerpRate);
    const zoomAlpha = 1 - Math.exp(-dt * 4.5);
    this.currentLookAt.lerp(this.targetLookAt, lookAlpha);
    this.currentFrustumHalf += (this.targetFrustumHalf - this.currentFrustumHalf) * zoomAlpha;
    this.updateCameraProjection();

    // Keep sunlit shadows centered on the active diorama
    this.sunLight.position.copy(this.currentLookAt).add(SUN_LIGHT_OFFSET);
    this.sunLight.target.position.copy(this.currentLookAt);

    // Tile pop-in spring animations & gentle foliage/firefly motion
    for (const entry of this.tileEntries.values()) {
      if (entry.popTime < entry.popDuration) {
        entry.popTime = Math.min(entry.popDuration, entry.popTime + dt);
        const t = entry.popTime / entry.popDuration;
        const s = t < 0.7
          ? (t / 0.7) * 1.12
          : 1.12 - ((t - 0.7) / 0.3) * 0.12;
        entry.built.group.scale.setScalar(Math.max(0.05, s));
      } else if (entry.built.group.scale.x !== 1) {
        entry.built.group.scale.setScalar(1);
      }

      // Gentle breeze sway
      for (let i = 0; i < entry.built.swayParts.length; i++) {
        const p = entry.built.swayParts[i];
        p.rotation.z = Math.sin(this.elapsedTime * 1.6 + entry.phaseOffset + i) * 0.04;
      }

      // Drifting Ancient Forest fireflies
      for (const ff of entry.built.fireflies) {
        const ud = ff.userData as { baseY: number; phase: number; radius: number };
        ff.position.y = ud.baseY + Math.sin(this.elapsedTime * 2.1 + ud.phase) * 0.12;
      }
    }

    // Ghost slot gentle breathing pulse
    const pulse = 0.25 + Math.sin(this.elapsedTime * 2.8) * 0.07;
    for (const [k, mesh] of this.ghostMeshes.entries()) {
      if (k !== this.hoveredGhostKey) {
        (mesh.material as THREE.MeshStandardMaterial).opacity = pulse;
      }
    }

    // Roaming 3D animals
    for (const a of this.animals) {
      const t = this.elapsedTime * a.speed + a.phase;
      const nx = a.homeX + Math.cos(t) * a.wanderRadius;
      const nz = a.homeZ + Math.sin(t * 0.85) * a.wanderRadius;
      const dx = nx - a.group.position.x;
      const dz = nz - a.group.position.z;
      a.group.position.x = nx;
      a.group.position.z = nz;
      if (dx * dx + dz * dz > 1e-8) {
        a.group.rotation.y = Math.atan2(dx, dz);
      }

      if (a.motion === 'hop') {
        a.group.position.y = a.baseY + Math.abs(Math.sin(t * 4.2)) * 0.11;
      } else if (a.motion === 'swim') {
        a.group.position.y = a.baseY + Math.sin(t * 2.4) * 0.015;
      } else if (a.motion === 'soar') {
        a.group.position.y = a.baseY + Math.sin(t * 1.5) * 0.14;
      } else if (a.motion === 'flutter') {
        a.group.position.y = a.baseY + Math.sin(t * 5.0) * 0.08;
      } else {
        a.group.position.y = a.baseY + Math.abs(Math.sin(t * 3.0)) * 0.02;
      }
    }

    // Pop burst particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        this.particleRoot.remove(p.mesh);
        this.particles.splice(i, 1);
        continue;
      }
      p.vy -= 4.8 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      const s = 1 - p.age / p.maxAge;
      p.mesh.scale.setScalar(Math.max(0.01, s));
    }

    // Exact-tile highlights & radial pulse rings
    for (let i = this.radialPulses.length - 1; i >= 0; i--) {
      const rp = this.radialPulses[i];
      rp.age += dt;
      const activeAge = rp.age - rp.delay;
      if (activeAge < 0) {
        rp.material.opacity = 0;
        continue;
      }
      if (activeAge >= rp.duration) {
        this.particleRoot.remove(rp.mesh);
        rp.mesh.geometry.dispose();
        rp.material.dispose();
        this.radialPulses.splice(i, 1);
        continue;
      }
      const u = activeAge / rp.duration;
      if (rp.sustain) {
        // Punchy fade-in, prominent breathing sustain, then smooth fade-out (~2.0s total)
        const fadeIn = Math.min(1, u / 0.09);
        const fadeOut = u < 0.74 ? 1 : Math.pow(Math.max(0, (1 - u) / 0.26), 1.35);
        const shimmer = 0.8 + 0.2 * Math.sin(activeAge * Math.PI * (rp.pulseFreq ?? 2.6));
        rp.material.opacity = rp.maxOpacity * fadeIn * fadeOut * shimmer;
      } else {
        const eased = 1 - Math.pow(1 - u, 3);
        const scale = rp.startScale + (rp.endScale - rp.startScale) * eased;
        rp.mesh.scale.setScalar(scale);

        const fadeIn = Math.min(1, u / 0.16);
        const fadeOut = Math.pow(1 - u, 1.45);
        rp.material.opacity = rp.maxOpacity * fadeIn * fadeOut;
      }
    }

    // Gentle sunlit pollen motes and morning mist wisps
    this.weather.step(dt, this.currentFrustumHalf);
  }

  public render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
