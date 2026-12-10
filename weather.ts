import * as THREE from 'three';

export interface IslandBounds {
  centerX: number;
  centerZ: number;
  halfExtentX: number;
  halfExtentZ: number;
}

export interface MistAnchor {
  x: number;
  z: number;
  kind: 'water' | 'forest' | 'edge';
}

interface PollenParticle {
  x: number;
  baseY: number;
  z: number;
  age: number;
  lifetime: number;
  speed: number;
  bobAmp: number;
  bobFreq: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  baseSize: number;
  maxAlpha: number;
  colorMix: number;
}

interface MistWisp {
  x: number;
  baseY: number;
  z: number;
  age: number;
  lifetime: number;
  speed: number;
  scaleX: number;
  scaleZ: number;
  rotY: number;
  rotSpeed: number;
  bobAmp: number;
  bobFreq: number;
  phase: number;
  maxAlpha: number;
  tintMix: number;
  seed: number;
}

const POLLEN_COUNT = 84;
const MIST_COUNT = 24;

// Gentle sunlit breeze moving mostly left-to-right across the isometric view
const BREEZE_DIR_X = 0.86;
const BREEZE_DIR_Z = -0.51;
const BREEZE_PERP_X = 0.51;
const BREEZE_PERP_Z = 0.86;

const POLLEN_VERTEX_SHADER = /* glsl */ `
  attribute float aAlpha;
  attribute float aSize;
  attribute float aColorMix;

  uniform float uPixelRatio;
  uniform float uZoomScale;

  varying float vAlpha;
  varying float vColorMix;

  void main() {
    vAlpha = aAlpha;
    vColorMix = aColorMix;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = aSize * uPixelRatio * uZoomScale;
  }
`;

const POLLEN_FRAGMENT_SHADER = /* glsl */ `
  varying float vAlpha;
  varying float vColorMix;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float dist = length(uv);
    if (dist > 0.5 || vAlpha <= 0.002) discard;

    // Soft glowing pollen core + warm sunlit amber-gold halo
    float core = smoothstep(0.5, 0.08, dist);
    float halo = pow(core, 1.55);
    float alpha = halo * vAlpha;

    // Warm sunlit cream-gold core with richer honey-gold outer glow for contrast over light tabletop
    vec3 warmCream = vec3(1.0, 0.97, 0.80);
    vec3 sunlitGold = vec3(0.94, 0.71, 0.24);
    vec3 color = mix(sunlitGold, warmCream, clamp(core * 0.72 + vColorMix * 0.28, 0.0, 1.0));

    gl_FragColor = vec4(color, alpha);
  }
`;

const MIST_VERTEX_SHADER = /* glsl */ `
  attribute vec4 aWispParams; // x: alpha, y: seed, z: tintMix, w: timeOffset

  varying vec2 vUv;
  varying vec4 vParams;

  void main() {
    vUv = uv;
    vParams = aWispParams;
    vec4 worldPosition = modelMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const MIST_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;

  varying vec2 vUv;
  varying vec4 vParams;

  void main() {
    float alphaIn = vParams.x;
    if (alphaIn <= 0.002) discard;

    float seed = vParams.y;
    float tintMix = vParams.z;
    float t = uTime * 0.22 + vParams.w;

    // Centered UV in [-1, 1]
    vec2 p = vUv * 2.0 - 1.0;

    // Soft organic warp so each wisp curls gently instead of looking like a flat ellipse
    vec2 q = p;
    q.x += sin(p.y * 2.4 + t + seed * 6.2831) * 0.14;
    q.y += cos(p.x * 2.1 - t * 0.8 + seed * 4.1) * 0.16;

    // Three overlapping soft cloud lobes
    float d1 = length((q - vec2(-0.24, 0.04)) * vec2(1.15, 1.55));
    float d2 = length((q - vec2(0.22, -0.05)) * vec2(1.25, 1.65));
    float d3 = length((q - vec2(0.0, 0.12)) * vec2(1.45, 1.4));

    float lobe1 = smoothstep(0.85, 0.05, d1);
    float lobe2 = smoothstep(0.82, 0.05, d2);
    float lobe3 = smoothstep(0.76, 0.08, d3);
    float cloud = max(max(lobe1 * 0.85, lobe2 * 0.8), lobe3 * 0.7);

    // Guarantee strictly zero alpha near quad border to avoid any hard edges
    float edgeMask = smoothstep(1.0, 0.36, length(p));
    float density = pow(cloud * edgeMask, 1.18);

    float finalAlpha = density * alphaIn;
    if (finalAlpha <= 0.002) discard;

    // Luminous airy morning mist vs cool dew mist near water/marsh
    vec3 warmMist = vec3(1.0, 0.996, 0.982);
    vec3 dewMist = vec3(0.91, 0.975, 1.0);
    vec3 color = mix(warmMist, dewMist, tintMix);

    gl_FragColor = vec4(color, finalAlpha);
  }
`;

export class CozyWeatherSystem {
  public readonly root = new THREE.Group();

  private bounds: IslandBounds = {
    centerX: 0,
    centerZ: 0,
    halfExtentX: 4.0,
    halfExtentZ: 4.0,
  };
  private mistAnchors: MistAnchor[] = [];
  private elapsedTime = 0;

  // Pollen motes (single THREE.Points draw call)
  private pollenData: PollenParticle[] = [];
  private pollenGeometry: THREE.BufferGeometry;
  private pollenMaterial: THREE.ShaderMaterial;
  private pollenPoints: THREE.Points;
  private pollenPositions: Float32Array;
  private pollenAlphas: Float32Array;
  private pollenSizes: Float32Array;
  private pollenColorMix: Float32Array;

  // Morning mist wisps (single THREE.InstancedMesh draw call)
  private mistData: MistWisp[] = [];
  private mistGeometry: THREE.PlaneGeometry;
  private mistMaterial: THREE.ShaderMaterial;
  private mistMesh: THREE.InstancedMesh;
  private mistParams: Float32Array;
  private mistParamsAttr: THREE.InstancedBufferAttribute;

  // Reusable transform objects to avoid per-frame allocations
  private dummyPos = new THREE.Vector3();
  private dummyQuat = new THREE.Quaternion();
  private dummyScale = new THREE.Vector3();
  private dummyMat = new THREE.Matrix4();
  private upAxis = new THREE.Vector3(0, 1, 0);

  constructor() {
    this.root.name = 'CozyWeatherSystem';

    // 1. Setup golden sunlit pollen motes
    this.pollenPositions = new Float32Array(POLLEN_COUNT * 3);
    this.pollenAlphas = new Float32Array(POLLEN_COUNT);
    this.pollenSizes = new Float32Array(POLLEN_COUNT);
    this.pollenColorMix = new Float32Array(POLLEN_COUNT);

    this.pollenGeometry = new THREE.BufferGeometry();
    this.pollenGeometry.setAttribute('position', new THREE.BufferAttribute(this.pollenPositions, 3));
    this.pollenGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.pollenAlphas, 1));
    this.pollenGeometry.setAttribute('aSize', new THREE.BufferAttribute(this.pollenSizes, 1));
    this.pollenGeometry.setAttribute('aColorMix', new THREE.BufferAttribute(this.pollenColorMix, 1));

    this.pollenMaterial = new THREE.ShaderMaterial({
      vertexShader: POLLEN_VERTEX_SHADER,
      fragmentShader: POLLEN_FRAGMENT_SHADER,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uZoomScale: { value: 1.0 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
    });

    this.pollenPoints = new THREE.Points(this.pollenGeometry, this.pollenMaterial);
    this.pollenPoints.frustumCulled = false;
    this.pollenPoints.renderOrder = 2;
    this.pollenPoints.raycast = () => {};
    this.root.add(this.pollenPoints);

    // 2. Setup soft low-lying morning mist wisps
    this.mistGeometry = new THREE.PlaneGeometry(1, 1);
    this.mistGeometry.rotateX(-Math.PI * 0.5);

    this.mistParams = new Float32Array(MIST_COUNT * 4);
    this.mistParamsAttr = new THREE.InstancedBufferAttribute(this.mistParams, 4);
    this.mistGeometry.setAttribute('aWispParams', this.mistParamsAttr);

    this.mistMaterial = new THREE.ShaderMaterial({
      vertexShader: MIST_VERTEX_SHADER,
      fragmentShader: MIST_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });

    this.mistMesh = new THREE.InstancedMesh(this.mistGeometry, this.mistMaterial, MIST_COUNT);
    this.mistMesh.frustumCulled = false;
    this.mistMesh.renderOrder = 1;
    this.mistMesh.raycast = () => {};
    this.root.add(this.mistMesh);

    this.initializeParticles();
  }

  private initializeParticles(): void {
    this.pollenData = [];
    for (let i = 0; i < POLLEN_COUNT; i++) {
      const p = this.createPollenParticle(true);
      this.pollenData.push(p);
      this.pollenSizes[i] = p.baseSize;
      this.pollenColorMix[i] = p.colorMix;
    }
    (this.pollenGeometry.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (this.pollenGeometry.attributes.aColorMix as THREE.BufferAttribute).needsUpdate = true;

    this.mistData = [];
    for (let i = 0; i < MIST_COUNT; i++) {
      this.mistData.push(this.createMistWisp(true));
    }

    this.step(0, 4.6);
  }

  private createPollenParticle(randomInitialAge: boolean): PollenParticle {
    const padX = Math.max(3.6, this.bounds.halfExtentX + 1.8);
    const padZ = Math.max(3.6, this.bounds.halfExtentZ + 1.8);

    // Spawn slightly upwind when cycling, or across the whole field on initial seed
    const u = randomInitialAge ? Math.random() * 2 - 1 : -1.05 + Math.random() * 1.45;
    const v = Math.random() * 2 - 1;
    const x = this.bounds.centerX + (u * BREEZE_DIR_X + v * BREEZE_PERP_X) * padX * 0.85;
    const z = this.bounds.centerZ + (u * BREEZE_DIR_Z + v * BREEZE_PERP_Z) * padZ * 0.85;

    const lifetime = 7.5 + Math.random() * 6.5;
    return {
      x,
      baseY: 0.45 + Math.random() * 1.85,
      z,
      age: randomInitialAge ? Math.random() * lifetime : 0,
      lifetime,
      speed: 0.20 + Math.random() * 0.26,
      bobAmp: 0.07 + Math.random() * 0.11,
      bobFreq: 0.7 + Math.random() * 0.85,
      swayAmp: 0.08 + Math.random() * 0.14,
      swayFreq: 0.45 + Math.random() * 0.55,
      phase: Math.random() * Math.PI * 2,
      baseSize: 6.0 + Math.random() * 5.2,
      maxAlpha: 0.62 + Math.random() * 0.30,
      colorMix: Math.random(),
    };
  }

  private createMistWisp(randomInitialAge: boolean): MistWisp {
    const padX = Math.max(3.2, this.bounds.halfExtentX + 1.2);
    const padZ = Math.max(3.2, this.bounds.halfExtentZ + 1.2);
    const boardScale = Math.min(1.55, Math.max(0.92, Math.max(padX, padZ) / 5.2));

    let x: number;
    let z: number;
    let baseY: number;
    let tintMix: number;
    let maxAlpha: number;

    const useAnchor = this.mistAnchors.length > 0 && Math.random() < 0.72;
    if (useAnchor) {
      const anchor = this.mistAnchors[Math.floor(Math.random() * this.mistAnchors.length)];
      const jitterAngle = Math.random() * Math.PI * 2;
      const jitterDist = 0.25 + Math.random() * 0.85;
      x = anchor.x + Math.cos(jitterAngle) * jitterDist - BREEZE_DIR_X * 0.45;
      z = anchor.z + Math.sin(jitterAngle) * jitterDist - BREEZE_DIR_Z * 0.45;

      if (anchor.kind === 'water') {
        baseY = 0.38 + Math.random() * 0.16;
        tintMix = 0.55 + Math.random() * 0.4;
        maxAlpha = 0.24 + Math.random() * 0.10;
      } else if (anchor.kind === 'forest') {
        baseY = 0.44 + Math.random() * 0.20;
        tintMix = 0.18 + Math.random() * 0.35;
        maxAlpha = 0.21 + Math.random() * 0.09;
      } else {
        // Outer diorama edge hugging the tabletop
        baseY = 0.14 + Math.random() * 0.16;
        tintMix = 0.12 + Math.random() * 0.28;
        maxAlpha = 0.22 + Math.random() * 0.09;
      }
    } else {
      // Gentle perimeter wisp around the diorama base
      const angle = Math.random() * Math.PI * 2;
      const radiusFactor = 0.72 + Math.random() * 0.42;
      x = this.bounds.centerX + Math.cos(angle) * padX * radiusFactor;
      z = this.bounds.centerZ + Math.sin(angle) * padZ * radiusFactor;
      baseY = 0.14 + Math.random() * 0.18;
      tintMix = 0.18 + Math.random() * 0.35;
      maxAlpha = 0.20 + Math.random() * 0.08;
    }

    const lifetime = 10.0 + Math.random() * 7.5;
    const width = (1.55 + Math.random() * 1.15) * boardScale;
    const depth = width * (0.58 + Math.random() * 0.24);

    return {
      x,
      baseY,
      z,
      age: randomInitialAge ? Math.random() * lifetime : 0,
      lifetime,
      speed: 0.09 + Math.random() * 0.11,
      scaleX: width,
      scaleZ: depth,
      rotY: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.04,
      bobAmp: 0.02 + Math.random() * 0.025,
      bobFreq: 0.35 + Math.random() * 0.35,
      phase: Math.random() * Math.PI * 2,
      maxAlpha,
      tintMix,
      seed: Math.random(),
    };
  }

  public updateBounds(bounds: IslandBounds, mistAnchors: MistAnchor[], resetPositions = false): void {
    this.bounds = {
      centerX: bounds.centerX,
      centerZ: bounds.centerZ,
      halfExtentX: Math.max(2.6, bounds.halfExtentX),
      halfExtentZ: Math.max(2.6, bounds.halfExtentZ),
    };
    this.mistAnchors = mistAnchors;

    if (resetPositions) {
      this.initializeParticles();
    }
  }

  public updatePixelRatio(pixelRatio: number): void {
    this.pollenMaterial.uniforms.uPixelRatio.value = Math.min(pixelRatio || 1, 2);
  }

  public step(dt: number, currentFrustumHalf: number): void {
    this.elapsedTime += dt;

    // Gently adapt pollen point size to orthographic zoom so motes look balanced at any zoom
    const zoomScale = Math.max(0.68, Math.min(1.55, Math.sqrt(4.6 / Math.max(2.0, currentFrustumHalf))));
    this.pollenMaterial.uniforms.uZoomScale.value = zoomScale;
    this.mistMaterial.uniforms.uTime.value = this.elapsedTime;

    const fieldHalfX = Math.max(3.8, this.bounds.halfExtentX + 2.2);
    const fieldHalfZ = Math.max(3.8, this.bounds.halfExtentZ + 2.2);

    // 1. Update golden pollen motes
    for (let i = 0; i < POLLEN_COUNT; i++) {
      let p = this.pollenData[i];
      p.age += dt;
      if (p.age >= p.lifetime) {
        p = this.createPollenParticle(false);
        this.pollenData[i] = p;
        this.pollenSizes[i] = p.baseSize;
        this.pollenColorMix[i] = p.colorMix;
      }

      p.x += BREEZE_DIR_X * p.speed * dt;
      p.z += BREEZE_DIR_Z * p.speed * dt;

      const t = this.elapsedTime;
      const sway = Math.sin(t * p.swayFreq + p.phase) * p.swayAmp;
      const px = p.x + BREEZE_PERP_X * sway;
      const pz = p.z + BREEZE_PERP_Z * sway;
      const py = p.baseY + Math.sin(t * p.bobFreq + p.phase) * p.bobAmp;

      // Smooth lifecycle fade-in and fade-out
      const lifeNorm = p.age / p.lifetime;
      const fadeIn = Math.min(1, lifeNorm / 0.22);
      const fadeOut = lifeNorm > 0.74 ? Math.max(0, (1 - lifeNorm) / 0.26) : 1;
      const smoothFade = fadeIn * fadeIn * (3 - 2 * fadeIn) * fadeOut * fadeOut * (3 - 2 * fadeOut);

      // Soft spatial edge fade so motes dissolve gracefully at the edge of the active island
      const normDist = Math.max(
        Math.abs(px - this.bounds.centerX) / fieldHalfX,
        Math.abs(pz - this.bounds.centerZ) / fieldHalfZ
      );
      const edgeFade = normDist <= 0.72 ? 1 : Math.max(0, 1 - (normDist - 0.72) / 0.35);

      // Subtle sunlit shimmer
      const twinkle = 0.8 + 0.2 * Math.sin(t * 2.1 + p.phase * 2.3);

      const i3 = i * 3;
      this.pollenPositions[i3] = px;
      this.pollenPositions[i3 + 1] = py;
      this.pollenPositions[i3 + 2] = pz;
      this.pollenAlphas[i] = p.maxAlpha * smoothFade * edgeFade * twinkle;
    }

    (this.pollenGeometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.pollenGeometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    (this.pollenGeometry.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (this.pollenGeometry.attributes.aColorMix as THREE.BufferAttribute).needsUpdate = true;

    // 2. Update soft morning mist wisps
    for (let i = 0; i < MIST_COUNT; i++) {
      let w = this.mistData[i];
      w.age += dt;
      if (w.age >= w.lifetime) {
        w = this.createMistWisp(false);
        this.mistData[i] = w;
      }

      w.x += BREEZE_DIR_X * w.speed * dt;
      w.z += BREEZE_DIR_Z * w.speed * dt;
      w.rotY += w.rotSpeed * dt;

      const wy = w.baseY + Math.sin(this.elapsedTime * w.bobFreq + w.phase) * w.bobAmp;

      // Smooth fade-in and fade-out over the wisp lifecycle
      const lifeNorm = w.age / w.lifetime;
      const fadeIn = Math.min(1, lifeNorm / 0.26);
      const fadeOut = lifeNorm > 0.68 ? Math.max(0, (1 - lifeNorm) / 0.32) : 1;
      const smoothFade = fadeIn * fadeIn * (3 - 2 * fadeIn) * fadeOut * fadeOut * (3 - 2 * fadeOut);

      // Gentle scale swell over life
      const breath = 0.92 + 0.16 * Math.sin(lifeNorm * Math.PI);

      this.dummyPos.set(w.x, wy, w.z);
      this.dummyQuat.setFromAxisAngle(this.upAxis, w.rotY);
      this.dummyScale.set(w.scaleX * breath, 1, w.scaleZ * breath);
      this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.mistMesh.setMatrixAt(i, this.dummyMat);

      const i4 = i * 4;
      this.mistParams[i4] = w.maxAlpha * smoothFade;
      this.mistParams[i4 + 1] = w.seed;
      this.mistParams[i4 + 2] = w.tintMix;
      this.mistParams[i4 + 3] = w.phase;
    }

    this.mistMesh.instanceMatrix.needsUpdate = true;
    this.mistParamsAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.pollenGeometry.dispose();
    this.pollenMaterial.dispose();
    this.mistGeometry.dispose();
    this.mistMaterial.dispose();
  }
}
