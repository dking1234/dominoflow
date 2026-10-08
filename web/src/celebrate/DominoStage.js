// A small, self-contained three.js stage for the completion celebrations.
//   burst  — inside the celebration card: a short chain on a transparent background,
//            a fixed low three-quarter shot with a slow dolly-in.
//   finale — full screen when a whole plan falls: the camera tracks the wave front from the side,
//            then rises to a wide reveal of the finished pattern.
// Every tile is a real Rapier rigid body (see physics.js); rendering is one instanced draw call.
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  DynamicDrawUsage,
  Fog,
  HemisphereLight,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  Quaternion,
  Scene,
  ShadowMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { bounds, DOMINO, mulberry32 } from './layouts.js';
import { DominoWorld, initPhysics } from './physics.js';

const isDark = () => document.documentElement.dataset.theme !== 'light'; // the app's default theme is dark
const cssColor = (name, fallback) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  try {
    return v ? new Color(v) : new Color(fallback);
  } catch {
    return new Color(fallback);
  }
};

// Pips, divider and brass spinner drawn procedurally on the face that ends up facing the sky.
const VERT_HEAD = /* glsl */ `
attribute vec3 aInfo;
attribute float aGlow;
varying vec3 vLocal;
varying vec3 vObjNormal;
varying vec3 vInfo;
varying float vGlow;
`;
const FRAG_HEAD = /* glsl */ `
varying vec3 vLocal;
varying vec3 vObjNormal;
varying vec3 vInfo;
varying float vGlow;
uniform vec3 uPip;
uniform vec3 uGlowColor;
uniform float uGlowAmount;
uniform float uPipMetal;
float pips(vec2 p, float n, float aa) {
  const float d = 0.25;
  const float r = 0.082;
  float m = 0.0;
  #define PIP(c) m = max(m, 1.0 - smoothstep(r - aa, r + aa, length(p - (c))));
  if (mod(n, 2.0) > 0.5) { PIP(vec2(0.0)) }
  if (n > 1.5) { PIP(vec2(-d, d)) PIP(vec2(d, -d)) }
  if (n > 3.5) { PIP(vec2(d, d)) PIP(vec2(-d, -d)) }
  if (n > 5.5) { PIP(vec2(-d, 0.0)) PIP(vec2(d, 0.0)) }
  return m;
}
vec3 faceMarks() {
  float face = smoothstep(0.96, 0.99, -vObjNormal.x);
  if (face <= 0.0) return vec3(0.0);
  vec2 uv = vec2(vLocal.z, vLocal.y);
  float aa = fwidth(uv.y) * 2.0 + 0.002;
  float top = pips((uv - vec2(0.0, 0.25)) * 2.0, vInfo.x, aa * 2.0);
  float bot = pips((uv + vec2(0.0, 0.25)) * 2.0, vInfo.y, aa * 2.0);
  float line = (1.0 - smoothstep(0.006 - aa, 0.006 + aa, abs(uv.y))) * (1.0 - smoothstep(0.19, 0.2, abs(uv.x)));
  float spin = 1.0 - smoothstep(0.028 - aa, 0.028 + aa, length(uv));
  return vec3(max(top, bot), line * (1.0 - spin), spin) * face;
}
`;

// pipMetal 0 = painted pips; 1 = metal inlay (the dark theme's gold pips, divider and spinner).
function makeDominoMaterial(body, pip, glowColor, glowAmount, pipMetal = 0) {
  const mat = new MeshPhysicalMaterial({ color: body, roughness: 0.32, clearcoat: 0.7, clearcoatRoughness: 0.2 });
  const uniforms = {
    uPip: { value: pip },
    uGlowColor: { value: glowColor },
    uGlowAmount: { value: glowAmount },
    uPipMetal: { value: pipMetal },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = (VERT_HEAD + shader.vertexShader).replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vLocal = position; vObjNormal = normal; vInfo = aInfo; vGlow = aGlow;`,
    );
    shader.fragmentShader = (FRAG_HEAD + shader.fragmentShader)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 marks = faceMarks();
        diffuseColor.rgb *= vInfo.z;
        diffuseColor.rgb = mix(diffuseColor.rgb, uPip, max(marks.x, marks.y * 0.85));
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.78, 0.62, 0.36), uPip, uPipMetal), marks.z);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, mix(0.55, 0.28, uPipMetal), max(marks.x, marks.y * uPipMetal));
        roughnessFactor = mix(roughnessFactor, 0.25, marks.z);`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 1.0, max(marks.z, max(marks.x, marks.y) * uPipMetal));`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += uGlowColor * uGlowAmount * vGlow * (0.04 + marks.x * 1.5 + marks.z * 0.8);`,
      );
  };
  mat.customProgramCacheKey = () => 'df-domino-v2';
  return mat;
}

/** Critically damped spring toward `to` (per axis). */
function smoothDamp(cur, to, vel, smoothTime, dt) {
  const omega = 2 / Math.max(1e-4, smoothTime);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  for (const k of ['x', 'y', 'z']) {
    const change = cur[k] - to[k];
    const temp = (vel[k] + omega * change) * dt;
    vel[k] = (vel[k] - omega * temp) * exp;
    cur[k] = to[k] + (change + temp) * exp;
  }
}


export class DominoStage {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ layout: object[], mode: 'burst'|'finale', speed?: number, preroll?: number,
   *           onProgress?: (fallen:number, total:number) => void, onDone?: () => void }} opts
   */
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.opts = { speed: 1, preroll: 0.35, ...opts };
    this.mode = opts.mode;
    this.layout = opts.layout;
    this.b = bounds(this.layout);
    this.disposed = false;
    this.clock = 0;
  }

  async start() {
    await initPhysics();
    if (this.disposed) return;
    this.world = new DominoWorld(this.layout, 11);
    this.setupRenderer();
    this.setupScene();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.canvas);
    this.clock = 0;
    this.last = performance.now();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  setupRenderer() {
    const burst = this.mode === 'burst';
    const r = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: burst, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.outputColorSpace = SRGBColorSpace;
    r.toneMapping = NeutralToneMapping ?? ACESFilmicToneMapping;
    r.toneMappingExposure = 1;
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;
    if (burst) r.setClearColor(0x000000, 0);
    this.renderer = r;
  }

  setupScene() {
    const dark = isDark();
    const burst = this.mode === 'burst';
    const scene = new Scene();
    this.scene = scene;
    this.dark = dark;

    const pmrem = new PMREMGenerator(this.renderer);
    this.envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    scene.environment = this.envTex;
    scene.environmentIntensity = dark ? 0.22 : 0.55;

    const bg = cssColor('--bg', dark ? '#0e0f13' : '#f3f4f7'); // the stage is the app's own background
    if (!burst) {
      scene.background = bg;
      const span = Math.max(this.b.maxX - this.b.minX, this.b.maxZ - this.b.minZ);
      scene.fog = new Fog(bg, span * 0.9, span * 2.6);
    }

    // Floor: a shadow catcher on the card; a real studio floor full screen.
    const floor = new Mesh(
      new PlaneGeometry(400, 400),
      burst
        ? new ShadowMaterial({ opacity: dark ? 0.42 : 0.2 })
        : new MeshStandardMaterial({ color: dark ? '#16181d' : '#d2d5db', roughness: dark ? 0.8 : 0.72, metalness: 0.05 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    this.floor = floor;

    // Lights.
    const key = new DirectionalLight(dark ? '#ffe2bf' : '#fff6ec', dark ? 1.1 : 3.2);
    key.castShadow = true;
    key.shadow.mapSize.set(burst ? 1024 : 2048, burst ? 1024 : 2048);
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.025;
    key.shadow.radius = 2.5;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 80;
    this.keyOffset = new Vector3(-16, 15, 8);
    this.keyTarget = new Object3D();
    key.target = this.keyTarget;
    scene.add(key, this.keyTarget);
    this.key = key;

    // Dark: a warm rim, so the black lacquer catches gold-tinted edge light rather than a blue glare.
    const rim = new DirectionalLight(dark ? '#f2d9a0' : '#e6ecf8', dark ? 0.8 : 0.5);
    rim.position.set(8, 14, -22);
    scene.add(rim);
    scene.add(new HemisphereLight('#f4f7ff', '#d9d4cc', dark ? 0.08 : 0.45));

    this.glowLight = new PointLight('#ffb565', 0, 7, 2);
    scene.add(this.glowLight);

    // Dominoes.
    const n = this.world.n;
    const geo = new RoundedBoxGeometry(DOMINO.t, DOMINO.h, DOMINO.w, 3, DOMINO.radius);
    const rand = mulberry32(5);
    const info = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      info[i * 3] = Math.floor(rand() * 7);
      info[i * 3 + 1] = Math.floor(rand() * 7);
      info[i * 3 + 2] = 0.965 + rand() * 0.05;
    }
    geo.setAttribute('aInfo', new InstancedBufferAttribute(info, 3));
    this.glow = new InstancedBufferAttribute(new Float32Array(n), 1);
    this.glow.setUsage(DynamicDrawUsage);
    geo.setAttribute('aGlow', this.glow);

    // Match the app's own tile colors (the --tile / --tile-ink tokens) when the theme defines them.
    // Light: the app's ivory tiles with black pips. Dark: black lacquer tiles with gold inlay.
    const body = dark ? new Color('#0d0d0f') : cssColor('--tile', '#fbf8f0');
    const pip = dark ? new Color('#e2b450') : cssColor('--tile-ink', '#1a1b1f');
    this.material = makeDominoMaterial(body, pip, new Color('#f6c15a'), dark ? 0.55 : 0, dark ? 1 : 0);
    const mesh = new InstancedMesh(geo, this.material, n);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    scene.add(mesh);
    this.mesh = mesh;
    this.geo = geo;

    // Camera.
    this.camera = new PerspectiveCamera(burst ? 30 : 34, 1, 0.1, 400);
    const first = this.layout[0];
    this.cam = {
      first: new Vector3(first.x, 0, first.z),
      firstDir: new Vector3(Math.cos(first.yaw), 0, -Math.sin(first.yaw)),
      center: new Vector3(this.b.cx, 0, this.b.cz),
      extent: Math.max(this.b.maxX - this.b.minX, this.b.maxZ - this.b.minZ, 6),
      pos: new Vector3(),
      posVel: new Vector3(),
      look: new Vector3(),
      lookVel: new Vector3(),
      action: new Vector3(first.x, 0, first.z),
      actionVel: new Vector3(),
      travel: new Vector3(Math.cos(first.yaw), 0, -Math.sin(first.yaw)),
      spread: 0,
    };
    this.placeCamera(0, true);
  }

  resize() {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.aspect = w / h;
  }

  /** Shot design (see header). `snap` jumps straight to the shot. */
  placeCamera(dt, snap = false) {
    const c = this.cam;
    const w = this.world;
    const wantPos = new Vector3();
    const wantLook = new Vector3();
    let posTime = 1;
    let lookTime = 0.7;

    if (this.mode === 'burst') {
      // Low three-quarter view across the whole chain; a slow dolly-in while it falls.
      const aspect = this.aspect || 2.2;
      const halfW = (this.b.maxX - this.b.minX) / 2 + 0.4;
      const halfD = (this.b.maxZ - this.b.minZ) / 2 + 0.3;
      const vfov = (30 * Math.PI) / 180;
      const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
      // Fill the card: the row spans most of the width, a standing tile about half the height.
      const fit = Math.max(halfW / Math.tan(hfov / 2), (halfD + 0.75) / Math.tan(vfov / 2));
      const dolly = 1.06 - Math.min(1, this.clock / 3) * 0.08;
      const d = fit * dolly;
      // Angled ~35° off the line, from the starting end: you see the tile faces while they stand
      // and the pips as they land face-up.
      wantLook.copy(c.center).lerp(c.action, 0.2);
      wantLook.y = 0.6;
      wantPos.set(c.center.x - d * 0.42, d * 0.42, c.center.z + d * 0.8);
      posTime = 0.9;
      lookTime = 0.9;
    } else {
      const portrait = this.aspect < 0.8 ? 1.7 : 1;
      if (!w.started || w.time < 0.4) {
        // Establishing: low beside the first tile, looking down the line.
        const side = new Vector3(-c.firstDir.z, 0, c.firstDir.x);
        wantLook.copy(c.first).addScaledVector(c.firstDir, 2.4);
        wantLook.y = 0.45;
        wantPos.copy(c.first).addScaledVector(c.firstDir, -2.4 * portrait).addScaledVector(side, 5 * portrait);
        wantPos.y = 2.1 * portrait;
        posTime = 0.8;
        lookTime = 0.6;
      } else if (!this.finished) {
        // Track the wave front from the side, a little behind it; pull back as it spreads.
        const dir = c.travel.clone().normalize();
        const right = new Vector3(-dir.z, 0, dir.x);
        const d = (6.2 + c.spread * 0.85) * portrait;
        wantLook.copy(c.action).addScaledVector(dir, 1.4);
        wantLook.y = 0.35;
        wantPos.copy(c.action).addScaledVector(right, d * 0.86).addScaledVector(dir, -d * 0.42);
        wantPos.y = 1.9 + d * 0.2;
        posTime = 0.9;
        lookTime = 0.3;
      } else {
        // Reveal: rise into a wide view of the finished pattern.
        // Framed a little high so the pattern sits above the summary card.
        const r = c.extent * 1.3 * portrait;
        wantLook.copy(c.center);
        wantLook.z += c.extent * 0.14;
        wantPos.set(c.center.x + Math.sin(this.clock * 0.05) * r * 0.12, c.extent * 0.8 * portrait, c.center.z + r);
        posTime = 1.8;
        lookTime = 1.4;
      }
    }

    if (snap) {
      c.pos.copy(wantPos);
      c.look.copy(wantLook);
    } else {
      smoothDamp(c.pos, wantPos, c.posVel, posTime, dt);
      smoothDamp(c.look, wantLook, c.lookVel, lookTime, dt);
    }
    this.camera.position.copy(c.pos);
    this.camera.lookAt(c.look);

    // Shadows follow the subject; the frustum is snapped to whole texels so they never shimmer.
    const half = this.mode === 'burst' ? Math.max(6, c.extent * 0.7) : Math.min(40, Math.max(10, c.pos.distanceTo(c.look) * 0.8));
    const sc = this.key.shadow.camera;
    if (sc.right !== half) {
      sc.left = -half;
      sc.right = half;
      sc.top = half;
      sc.bottom = -half;
      sc.updateProjectionMatrix();
    }
    const texel = (2 * half) / this.key.shadow.mapSize.x;
    const fx = Math.round(c.look.x / texel) * texel;
    const fz = Math.round(c.look.z / texel) * texel;
    this.keyTarget.position.set(fx, 0, fz);
    this.keyTarget.updateMatrixWorld();
    this.key.position.set(fx, 0, fz).add(this.keyOffset);
  }

  loop(now) {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.clock += dt;
    const w = this.world;

    if (!w.started && this.clock >= this.opts.preroll) w.start();
    if (w.started) w.advance(dt * this.opts.speed);

    // Where the wave is, which way it's moving, how spread out it is.
    const f = w.front();
    const c = this.cam;
    if (f) {
      smoothDamp(c.action, new Vector3(f.x, 0, f.z), c.actionVel, 0.22, dt);
      c.travel.lerp(new Vector3(f.dx, 0, f.dz), 1 - Math.exp(-dt * 0.8));
      if (c.travel.lengthSq() < 0.01) c.travel.set(f.dx, 0, f.dz);
      let spread = 0;
      for (let i = 0; i < w.n; i++) {
        if (w.motion[i] < 0.5 || w.tilt[i] > 0.97) continue;
        spread = Math.max(spread, Math.hypot(w.positions[i * 3] - f.x, w.positions[i * 3 + 2] - f.z));
      }
      c.spread += (Math.min(spread, 10) - c.spread) * (1 - Math.exp(-dt * 1.6));
    }
    this.glowLight.position.set(c.action.x, 1.1, c.action.z);
    this.glowLight.intensity = this.dark && f ? 6 : this.glowLight.intensity * Math.exp(-dt * 3);

    this.updateInstances(dt);
    this.placeCamera(dt);
    this.renderer.render(this.scene, this.camera);

    this.opts.onProgress?.(w.fallen, w.n);
    if (w.done && this.doneAt == null) this.doneAt = this.clock;
    if (this.doneAt != null && !this.finished && this.clock - this.doneAt > 0.5) {
      this.finished = true;
      this.opts.onDone?.();
    }
  }

  updateInstances(dt) {
    const w = this.world;
    const a = w.alpha;
    const m4 = (this._m4 ??= new Matrix4());
    const p = (this._p ??= new Vector3());
    const qa = (this._qa ??= new Quaternion());
    const qb = (this._qb ??= new Quaternion());
    const one = (this._one ??= new Vector3(1, 1, 1));
    const P0 = w.prevPositions;
    const P1 = w.positions;
    const Q0 = w.prevQuaternions;
    const Q1 = w.quaternions;
    for (let i = 0; i < w.n; i++) {
      const i3 = i * 3;
      const i4 = i * 4;
      p.set(P0[i3] + (P1[i3] - P0[i3]) * a, P0[i3 + 1] + (P1[i3 + 1] - P0[i3 + 1]) * a, P0[i3 + 2] + (P1[i3 + 2] - P0[i3 + 2]) * a);
      qa.set(Q0[i4], Q0[i4 + 1], Q0[i4 + 2], Q0[i4 + 3]);
      qb.set(Q1[i4], Q1[i4 + 1], Q1[i4 + 2], Q1[i4 + 3]);
      qa.slerp(qb, a);
      m4.compose(p, qa, one);
      this.mesh.setMatrixAt(i, m4);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.dark) {
      const decay = Math.exp(-dt * this.opts.speed * 2.4);
      const g = this.glow.array;
      for (let i = 0; i < w.n; i++) {
        const active = w.motion[i] > 0.4 && w.tilt[i] < 0.93 ? Math.min(1, w.motion[i] / 6) : 0;
        g[i] = Math.max(g[i] * decay, active);
      }
      this.glow.needsUpdate = true;
    }
  }

  /** Jump the chain to the end (used by Skip). */
  finishNow() {
    if (!this.world) return;
    this.world.seek(60);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    this.world?.dispose();
    this.geo?.dispose();
    this.material?.dispose();
    this.floor?.geometry.dispose();
    this.floor?.material.dispose();
    this.envTex?.dispose();
    this.renderer?.dispose();
  }
}
