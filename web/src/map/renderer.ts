import {
  geoNaturalEarth1,
  geoOrthographic,
  geoPath,
  type GeoContext,
  type GeoPermissibleObjects,
  type GeoProjection,
} from 'd3-geo';
import { feature, merge, mesh } from 'topojson-client';
import worldAtlas from 'visionscarto-world-atlas/world/110m.json';
import { ARC_STEPS, ThreatScene, type ArcItem, type AttackKind } from './arcs';
import type { MapControls, MapMode } from './controls';
import { buildDotMatrix, type DotMatrixData } from './dotmatrix';

export type PerfMode = 'auto' | 'high' | 'low';

export interface RenderStats {
  fps: number;
  drawMs: number;
  tier: number;
  globe: 'wireframe' | 'dots';
  pixelW: number;
  pixelH: number;
  dirtyPct: number;
}

export interface RendererOptions {
  perfMode?: PerfMode;
  maxFps?: number;
  xmas?: boolean;
  onStats?: (stats: RenderStats) => void;
}

interface QualityTier {
  fps: number;
  maxPixels: number;
  maxDpr: number;
  maxArcs: number;
  maxRipples: number;
  doubleRipple: boolean;
  useDotGlobe: boolean;
}

const TIERS: readonly QualityTier[] = [
  {
    fps: 60,
    maxPixels: 3840 * 2160,
    maxDpr: 2,
    maxArcs: 36,
    maxRipples: 42,
    doubleRipple: true,
    useDotGlobe: false,
  },
  {
    fps: 30,
    maxPixels: 1920 * 1080,
    maxDpr: 1,
    maxArcs: 28,
    maxRipples: 32,
    doubleRipple: true,
    useDotGlobe: false,
  },
  {
    fps: 0, // Unlocked in low-power mode unless capped via ?fps=
    maxPixels: 1920 * 1080,
    maxDpr: 1,
    maxArcs: 20,
    maxRipples: 24,
    doubleRipple: false,
    useDotGlobe: true,
  },
];

const DEG2RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;
const MAX_VISIBLE_LABELS = 5;
const SPRITE_LOGICAL_SIZE = 18;
const BULB_SPRITE_LOGICAL_SIZE = 16;
const SLEIGH_W = 54;
const SLEIGH_H = 32;
const DOMESTIC_STEPS = 20;
const MAX_DIRTY_RECTS = 260;
const MAX_SNOW_FLAKES = 65;
const MAX_FAIRY_BULBS = 120;

interface WorldFeature {
  type: 'Feature';
  id?: string | number;
  properties?: { name?: string };
  geometry: GeoPermissibleObjects;
}

interface CachedFlash2D {
  path: Path2D;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function normCountryId(id: string | number | undefined): string {
  if (id === undefined || id === null) {
    return '';
  }
  const s = String(id).trim();
  return /^\d+$/.test(s) ? s.padStart(3, '0') : s;
}

function detectLowHardware(): boolean {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const lowCores = typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4;
  const lowMemory = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;
  return lowCores || lowMemory;
}

function buildGlowSprite(
  canvas: HTMLCanvasElement,
  rgb: string,
  scale: number,
  logicalSize = SPRITE_LOGICAL_SIZE,
): void {
  const pxSize = Math.max(logicalSize, Math.ceil(logicalSize * scale));
  if (canvas.width !== pxSize || canvas.height !== pxSize) {
    canvas.width = pxSize;
    canvas.height = pxSize;
  }
  const sctx = canvas.getContext('2d');
  if (!sctx) {
    return;
  }
  sctx.setTransform(pxSize / logicalSize, 0, 0, pxSize / logicalSize, 0, 0);
  sctx.clearRect(0, 0, logicalSize, logicalSize);

  const half = logicalSize * 0.5;
  const radius = half - 1;
  const grad = sctx.createRadialGradient(half, half, 0.5, half, half, radius);
  grad.addColorStop(0, 'rgba(236, 254, 255, 1)');
  grad.addColorStop(0.24, `rgba(${rgb}, 0.92)`);
  grad.addColorStop(0.55, `rgba(${rgb}, 0.34)`);
  grad.addColorStop(1, `rgba(${rgb}, 0)`);

  sctx.fillStyle = grad;
  sctx.beginPath();
  sctx.arc(half, half, radius, 0, TWO_PI);
  sctx.fill();
}

function buildSleighSprite(
  canvas: HTMLCanvasElement,
  sleighColor: string,
  auraRgb: string,
  scale: number,
  flipX: boolean,
): void {
  const pxW = Math.max(SLEIGH_W, Math.ceil(SLEIGH_W * scale));
  const pxH = Math.max(SLEIGH_H, Math.ceil(SLEIGH_H * scale));
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }
  const sctx = canvas.getContext('2d');
  if (!sctx) {
    return;
  }
  sctx.setTransform(pxW / SLEIGH_W, 0, 0, pxH / SLEIGH_H, 0, 0);
  sctx.clearRect(0, 0, SLEIGH_W, SLEIGH_H);
  if (flipX) {
    sctx.translate(SLEIGH_W, 0);
    sctx.scale(-1, 1);
  }

  // Subtle festive aura so L3 (red) vs L7 (green) reads clearly in flight.
  const aura = sctx.createRadialGradient(24, 18, 2, 24, 18, 18);
  aura.addColorStop(0, `rgba(${auraRgb}, 0.34)`);
  aura.addColorStop(1, `rgba(${auraRgb}, 0)`);
  sctx.fillStyle = aura;
  sctx.beginPath();
  sctx.arc(24, 18, 18, 0, TWO_PI);
  sctx.fill();

  // Gold sleigh runner & struts
  sctx.strokeStyle = '#fbbf24';
  sctx.lineWidth = 1.9;
  sctx.lineCap = 'round';
  sctx.beginPath();
  sctx.moveTo(4, 27.5);
  sctx.lineTo(28, 27);
  sctx.quadraticCurveTo(33.5, 26.5, 33, 22);
  sctx.moveTo(10, 27.3);
  sctx.lineTo(10, 23.5);
  sctx.moveTo(22, 27.1);
  sctx.lineTo(22, 23.5);
  sctx.stroke();

  // Bulging toy sack & wrapped gift at the back
  sctx.fillStyle = '#b45309';
  sctx.beginPath();
  sctx.arc(9.5, 16.5, 4.2, 0, TWO_PI);
  sctx.fill();

  sctx.fillStyle = sleighColor === '#22c55e' ? '#ef4444' : '#22c55e';
  sctx.fillRect(5.2, 11.8, 4.4, 4.4);
  sctx.strokeStyle = '#fbbf24';
  sctx.lineWidth = 0.8;
  sctx.beginPath();
  sctx.moveTo(7.4, 11.8);
  sctx.lineTo(7.4, 16.2);
  sctx.moveTo(5.2, 14.0);
  sctx.lineTo(9.6, 14.0);
  sctx.stroke();

  // Curved sleigh body + gold rim trim
  sctx.fillStyle = sleighColor;
  sctx.beginPath();
  sctx.moveTo(5.5, 18.2);
  sctx.lineTo(13, 19);
  sctx.lineTo(21, 18.8);
  sctx.lineTo(28.5, 16.5);
  sctx.quadraticCurveTo(29.5, 24, 24.5, 24.2);
  sctx.lineTo(8, 24.2);
  sctx.quadraticCurveTo(5, 23, 5.5, 18.2);
  sctx.closePath();
  sctx.fill();

  sctx.strokeStyle = '#fbbf24';
  sctx.lineWidth = 1.2;
  sctx.beginPath();
  sctx.moveTo(5.5, 18.2);
  sctx.lineTo(13, 19);
  sctx.lineTo(21, 18.8);
  sctx.lineTo(28.5, 16.5);
  sctx.stroke();

  // Prominent Santa sitting above the sleigh rim
  sctx.fillStyle = '#dc2626';
  sctx.beginPath();
  sctx.arc(17.5, 17.5, 4.4, 0, TWO_PI);
  sctx.fill();

  // Arm & white fur cuff holding the reins
  sctx.strokeStyle = '#dc2626';
  sctx.lineWidth = 2.6;
  sctx.beginPath();
  sctx.moveTo(19.5, 16.8);
  sctx.lineTo(24.3, 15.3);
  sctx.stroke();

  sctx.fillStyle = '#ffffff';
  sctx.beginPath();
  sctx.arc(24.3, 15.3, 1.35, 0, TWO_PI);
  sctx.fill();

  sctx.fillStyle = '#dc2626';
  sctx.beginPath();
  sctx.arc(25.3, 15.2, 1.15, 0, TWO_PI);
  sctx.fill();

  // Rosy Santa face, eye & cheek
  sctx.fillStyle = '#fed7aa';
  sctx.beginPath();
  sctx.arc(18, 12.2, 3.2, 0, TWO_PI);
  sctx.fill();

  sctx.fillStyle = '#1e293b';
  sctx.beginPath();
  sctx.arc(19.4, 11.4, 0.65, 0, TWO_PI);
  sctx.fill();

  sctx.fillStyle = '#f87171';
  sctx.beginPath();
  sctx.arc(18.5, 12.5, 0.7, 0, TWO_PI);
  sctx.fill();

  // Big fluffy white Santa beard
  sctx.fillStyle = '#ffffff';
  sctx.beginPath();
  sctx.arc(18.8, 14.6, 2.8, 0, TWO_PI);
  sctx.arc(17.1, 14.4, 2.0, 0, TWO_PI);
  sctx.arc(20.3, 13.7, 1.8, 0, TWO_PI);
  sctx.arc(19.9, 12.9, 1.1, 0, TWO_PI);
  sctx.fill();

  // Wind-swept pointy red Santa hat, thick white brim & oversized pom-pom
  sctx.fillStyle = '#dc2626';
  sctx.beginPath();
  sctx.moveTo(14.4, 10.2);
  sctx.lineTo(21.1, 10.2);
  sctx.quadraticCurveTo(16.5, 6.2, 11.2, 4.2);
  sctx.closePath();
  sctx.fill();

  sctx.strokeStyle = '#ffffff';
  sctx.lineWidth = 2.3;
  sctx.beginPath();
  sctx.moveTo(14.3, 10.2);
  sctx.lineTo(21.2, 10.2);
  sctx.stroke();

  sctx.fillStyle = '#ffffff';
  sctx.beginPath();
  sctx.arc(11.2, 4.2, 2.0, 0, TWO_PI);
  sctx.fill();

  // Gold reins
  sctx.strokeStyle = 'rgba(251, 191, 36, 0.9)';
  sctx.lineWidth = 0.9;
  sctx.beginPath();
  sctx.moveTo(25.3, 15.2);
  sctx.lineTo(42.2, 15.1);
  sctx.stroke();

  // Prancing reindeer legs
  sctx.strokeStyle = '#92400e';
  sctx.lineWidth = 1.6;
  sctx.beginPath();
  sctx.moveTo(37, 19.5);
  sctx.lineTo(34, 24.8);
  sctx.moveTo(38.8, 19.5);
  sctx.lineTo(38, 25.5);
  sctx.moveTo(43.2, 18.8);
  sctx.lineTo(48.2, 21.5);
  sctx.moveTo(42.5, 19.2);
  sctx.lineTo(45.2, 24.5);
  sctx.stroke();

  // Reindeer tail, body, neck & head
  sctx.beginPath();
  sctx.moveTo(35, 17.6);
  sctx.lineTo(37, 19.0);
  sctx.lineTo(43.5, 18.3);
  sctx.lineWidth = 4.0;
  sctx.stroke();

  sctx.beginPath();
  sctx.moveTo(43.2, 18.2);
  sctx.lineTo(45.5, 13.5);
  sctx.lineTo(49.2, 13.6);
  sctx.lineWidth = 3.2;
  sctx.stroke();

  // Forked antlers
  sctx.strokeStyle = '#f59e0b';
  sctx.lineWidth = 1.2;
  sctx.beginPath();
  sctx.moveTo(44.6, 12.0);
  sctx.lineTo(43.0, 7.2);
  sctx.moveTo(43.8, 9.6);
  sctx.lineTo(46.2, 8.0);
  sctx.moveTo(43.4, 8.4);
  sctx.lineTo(41.4, 7.6);
  sctx.stroke();

  // Prominent glowing Rudolph red nose
  sctx.fillStyle = 'rgba(255, 34, 68, 0.55)';
  sctx.beginPath();
  sctx.arc(50.2, 13.5, 4.2, 0, TWO_PI);
  sctx.fill();

  sctx.fillStyle = '#ff2244';
  sctx.beginPath();
  sctx.arc(50.2, 13.5, 2.1, 0, TWO_PI);
  sctx.fill();

  sctx.fillStyle = '#ffffff';
  sctx.beginPath();
  sctx.arc(49.8, 13.0, 0.75, 0, TWO_PI);
  sctx.fill();
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

export class MapRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private scene: ThreatScene;
  private controls: MapControls;
  private perfMode: PerfMode;
  private maxFps?: number;
  private xmas: boolean;
  private onStats?: (stats: RenderStats) => void;

  private width = 0;
  private height = 0;
  private renderScale = 1;
  private tierIndex = 0;

  private backdropCanvas: HTMLCanvasElement;
  private backdropCtx: CanvasRenderingContext2D;
  private backdropMode: MapMode | null = null;
  private backdropDirty = true;

  private spriteL3: HTMLCanvasElement;
  private spriteL7: HTMLCanvasElement;
  private spriteL3Left?: HTMLCanvasElement;
  private spriteL7Left?: HTMLCanvasElement;
  private bulbSprites: HTMLCanvasElement[] = [];
  private spriteScale = 0;

  // Christmas snow and fairy-light typed buffers (populated only when ?xmas=1).
  private snowInitialised = false;
  private snowX = new Float32Array(MAX_SNOW_FLAKES);
  private snowY = new Float32Array(MAX_SNOW_FLAKES);
  private snowVy = new Float32Array(MAX_SNOW_FLAKES);
  private snowPhase = new Float32Array(MAX_SNOW_FLAKES);
  private snowSize = new Uint8Array(MAX_SNOW_FLAKES);
  private snowLayer = new Uint8Array(MAX_SNOW_FLAKES);
  private bulbCount = 0;
  private bulbX = new Float32Array(MAX_FAIRY_BULBS);
  private bulbY = new Float32Array(MAX_FAIRY_BULBS);
  private bulbColor = new Uint8Array(MAX_FAIRY_BULBS);
  private bulbPhase = new Float32Array(MAX_FAIRY_BULBS);

  private rawFeatures: WorldFeature[];
  private land2DCollection: GeoPermissibleObjects;
  private land2DMerged: GeoPermissibleObjects;
  private innerBorders2D: GeoPermissibleObjects;
  private land3DCollection: GeoPermissibleObjects;
  private innerBorders3D: GeoPermissibleObjects;
  private featureById = new Map<string, GeoPermissibleObjects>();

  // Lazily populated only when entering 3D dot-matrix mode (Tier 2).
  private dotMatrix: DotMatrixData | null = null;

  private proj2D: GeoProjection = geoNaturalEarth1();
  private proj3D: GeoProjection = geoOrthographic().clipAngle(90).precision(2);
  private path3D: ReturnType<typeof geoPath>;
  private proj2DVersion = 0;
  private proj2DCache = new Map<string, [number, number] | null>();
  private path2DCache = new Map<string, CachedFlash2D>();
  private labelWidthCache = new Map<string, number>();

  // 3x3 rotation matrix for fast per-frame 3D point projection.
  private m00 = 1;
  private m01 = 0;
  private m02 = 0;
  private m10 = 0;
  private m11 = 1;
  private m12 = 0;
  private m20 = 0;
  private m21 = 0;
  private m22 = 1;
  private globeCx = 0;
  private globeCy = 0;
  private globeR = 1;

  // Dirty-rect buffers in physical pixels for selective backdrop restoration.
  private prevDirty = new Int32Array(MAX_DIRTY_RECTS * 4);
  private currDirty = new Int32Array(MAX_DIRTY_RECTS * 4);
  private prevDirtyCount = 0;
  private currDirtyCount = 0;
  private prevFullDirty = false;
  private currFullDirty = false;

  // Reusable scratch buffers to avoid per-frame allocations.
  private scratchX = new Float32Array(ARC_STEPS + 2);
  private scratchY = new Float32Array(ARC_STEPS + 2);
  private scratchVis = new Uint8Array(ARC_STEPS + 2);
  private placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

  private resizeObserver: ResizeObserver;
  private running = false;
  private rafId = 0;
  private lastFrameTime = performance.now();
  private lastRenderTime = 0;
  private lastMode: MapMode;
  private emaDrawMs = 0;
  private warmupFrames = 20;
  private slowFrames = 0;
  private statsWindowStart = performance.now();
  private statsFrames = 0;
  private statsDrawMsSum = 0;
  private statsDirtyPctSum = 0;

  constructor(
    canvas: HTMLCanvasElement,
    scene: ThreatScene,
    controls: MapControls,
    options: RendererOptions = {},
  ) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) {
      throw new Error('2D canvas context unavailable');
    }
    this.ctx = context;
    this.scene = scene;
    this.controls = controls;
    this.lastMode = controls.mode;
    this.perfMode = options.perfMode ?? 'auto';
    this.maxFps = options.maxFps;
    this.xmas = options.xmas ?? false;
    this.onStats = options.onStats;

    if (this.perfMode === 'high') {
      this.tierIndex = 0;
    } else if (this.perfMode === 'low') {
      this.tierIndex = 2;
    } else {
      this.tierIndex = detectLowHardware() ? 1 : 0;
    }

    const initialTier = TIERS[this.tierIndex];
    this.scene.setLimits(initialTier.maxArcs, initialTier.maxRipples);

    this.backdropCanvas = document.createElement('canvas');
    const bctx = this.backdropCanvas.getContext('2d', { alpha: false });
    if (!bctx) {
      throw new Error('Offscreen 2D canvas context unavailable');
    }
    this.backdropCtx = bctx;

    this.spriteL3 = document.createElement('canvas');
    this.spriteL7 = document.createElement('canvas');
    if (this.xmas) {
      this.spriteL3Left = document.createElement('canvas');
      this.spriteL7Left = document.createElement('canvas');
      for (let i = 0; i < 4; i++) {
        this.bulbSprites.push(document.createElement('canvas'));
      }
    }

    const topology = worldAtlas as unknown as Parameters<typeof feature>[0];
    const objects = (
      worldAtlas as unknown as {
        objects: {
          land: Parameters<typeof feature>[1];
          countries: Parameters<typeof feature>[1] &
            Parameters<typeof mesh>[1] & { geometries: Array<{ id?: string | number }> };
        };
      }
    ).objects;

    const rawCountries = feature(topology, objects.countries) as unknown as {
      type: 'FeatureCollection';
      features: WorldFeature[];
    };
    this.rawFeatures = rawCountries.features;

    const features2D = rawCountries.features.filter((f) => normCountryId(f.id) !== '010');
    const geoms2D = objects.countries.geometries.filter((g) => normCountryId(g.id) !== '010');

    this.land2DCollection = {
      type: 'FeatureCollection',
      features: features2D,
    } as unknown as GeoPermissibleObjects;
    this.land2DMerged = merge(
      topology as unknown as Parameters<typeof merge>[0],
      geoms2D as unknown as Parameters<typeof merge>[1],
    ) as unknown as GeoPermissibleObjects;
    this.innerBorders2D = mesh(
      topology,
      { type: 'GeometryCollection', geometries: geoms2D } as unknown as Parameters<typeof mesh>[1],
      (a, b) => a !== b,
    ) as unknown as GeoPermissibleObjects;
    this.land3DCollection = feature(topology, objects.land) as unknown as GeoPermissibleObjects;
    this.innerBorders3D = mesh(
      topology,
      objects.countries,
      (a, b) => a !== b,
    ) as unknown as GeoPermissibleObjects;

    for (const f of rawCountries.features) {
      const id = normCountryId(f.id);
      if (id !== '') {
        this.featureById.set(id, f as unknown as GeoPermissibleObjects);
      }
    }

    this.path3D = geoPath(this.proj3D, this.ctx);

    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  start(): void {
    this.running = true;
    this.lastFrameTime = performance.now();
    this.lastRenderTime = 0;
    this.statsWindowStart = this.lastFrameTime;
    this.statsFrames = 0;
    this.statsDrawMsSum = 0;
    this.statsDirtyPctSum = 0;
    if (!document.hidden && !this.rafId) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  destroy(): void {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private handleVisibilityChange = (): void => {
    if (document.hidden) {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
      return;
    }
    this.lastFrameTime = performance.now();
    this.lastRenderTime = 0;
    this.statsWindowStart = this.lastFrameTime;
    this.statsFrames = 0;
    this.statsDrawMsSum = 0;
    this.statsDirtyPctSum = 0;
    if (this.running && !this.rafId) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  private tick = (now: number): void => {
    this.rafId = 0;
    if (!this.running || document.hidden) {
      return;
    }

    if (this.controls.mode !== this.lastMode) {
      this.lastMode = this.controls.mode;
      this.warmupFrames = 20;
      this.slowFrames = 0;
      this.emaDrawMs = 0;
    }

    const tier = TIERS[this.tierIndex];
    const effectiveFps =
      this.maxFps !== undefined
        ? tier.fps > 0
          ? Math.min(tier.fps, this.maxFps)
          : this.maxFps
        : tier.fps;
    const minIntervalMs = effectiveFps > 0 ? 1000 / effectiveFps - 1 : 0;

    if (effectiveFps === 0 || this.lastRenderTime === 0 || now - this.lastRenderTime >= minIntervalMs) {
      const dtSec = Math.min(0.1, (now - this.lastFrameTime) / 1000);
      this.lastFrameTime = now;
      this.lastRenderTime = now;

      this.controls.tick(dtSec, now);
      this.scene.update(now);
      if (this.xmas) {
        this.updateSnow(dtSec, now, this.tierIndex === 2 ? 40 : MAX_SNOW_FLAKES);
      }

      const t0 = performance.now();
      this.draw(now, tier);
      const drawMs = performance.now() - t0;

      this.updateGovernor(drawMs);
      if (this.onStats) {
        this.recordStats(now, drawMs, tier);
      }
    }

    if (this.running && !document.hidden) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  private updateGovernor(drawMs: number): void {
    if (this.perfMode !== 'auto' || this.tierIndex >= TIERS.length - 1) {
      return;
    }
    if (this.warmupFrames > 0) {
      this.warmupFrames--;
      return;
    }

    this.emaDrawMs = this.emaDrawMs === 0 ? drawMs : this.emaDrawMs * 0.85 + drawMs * 0.15;
    const thresholdMs = this.tierIndex === 0 ? 14 : 22;
    if (this.emaDrawMs > thresholdMs) {
      this.slowFrames++;
      if (this.slowFrames >= 30) {
        this.stepDownTier();
      }
    } else {
      this.slowFrames = Math.max(0, this.slowFrames - 1);
    }
  }

  private stepDownTier(): void {
    if (this.tierIndex >= TIERS.length - 1) {
      return;
    }
    const prevTier = TIERS[this.tierIndex];
    this.tierIndex++;
    const nextTier = TIERS[this.tierIndex];

    this.scene.setLimits(nextTier.maxArcs, nextTier.maxRipples);
    this.emaDrawMs = 0;
    this.slowFrames = 0;
    this.warmupFrames = 15;

    if (nextTier.maxPixels !== prevTier.maxPixels || nextTier.maxDpr !== prevTier.maxDpr) {
      this.resize();
    }
  }

  private ensureDotMatrix(): DotMatrixData {
    if (this.dotMatrix) {
      return this.dotMatrix;
    }
    const dm = buildDotMatrix(this.rawFeatures, normCountryId);
    this.dotMatrix = dm;
    return dm;
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);

    const tier = TIERS[this.tierIndex];
    let scale = Math.min(tier.maxDpr, window.devicePixelRatio || 1);
    const totalPixels = this.width * scale * (this.height * scale);
    if (totalPixels > tier.maxPixels) {
      scale = Math.sqrt(tier.maxPixels / (this.width * this.height));
    }
    this.renderScale = Math.max(0.5, scale);

    const pixelW = Math.max(1, Math.round(this.width * this.renderScale));
    const pixelH = Math.max(1, Math.round(this.height * this.renderScale));
    this.canvas.width = pixelW;
    this.canvas.height = pixelH;
    this.backdropCanvas.width = pixelW;
    this.backdropCanvas.height = pixelH;

    if (Math.abs(this.spriteScale - this.renderScale) > 0.01) {
      this.spriteScale = this.renderScale;
      if (this.xmas) {
        buildSleighSprite(this.spriteL3, '#ef4444', '239, 68, 68', this.renderScale, false);
        buildSleighSprite(this.spriteL7, '#22c55e', '34, 197, 94', this.renderScale, false);
        if (this.spriteL3Left) {
          buildSleighSprite(this.spriteL3Left, '#ef4444', '239, 68, 68', this.renderScale, true);
        }
        if (this.spriteL7Left) {
          buildSleighSprite(this.spriteL7Left, '#22c55e', '34, 197, 94', this.renderScale, true);
        }
        const bulbRgbs = ['239, 68, 68', '34, 197, 94', '251, 191, 36', '186, 230, 253'];
        for (let i = 0; i < this.bulbSprites.length; i++) {
          buildGlowSprite(
            this.bulbSprites[i],
            bulbRgbs[i],
            this.renderScale,
            BULB_SPRITE_LOGICAL_SIZE,
          );
        }
      } else {
        buildGlowSprite(this.spriteL3, '34, 211, 238', this.renderScale);
        buildGlowSprite(this.spriteL7, '16, 185, 129', this.renderScale);
      }
    }

    if (this.xmas) {
      this.initSnow();
    }

    const padX = Math.max(16, this.width * 0.025);
    const padY = Math.max(18, this.height * 0.04);
    this.proj2D = geoNaturalEarth1().fitExtent(
      [
        [padX, padY],
        [this.width - padX, this.height - padY],
      ],
      this.land2DCollection,
    );

    const radius = Math.min(this.width, this.height) * 0.42;
    this.globeCx = this.width / 2;
    this.globeCy = this.height / 2;
    this.globeR = radius;
    this.proj3D = geoOrthographic()
      .translate([this.globeCx, this.globeCy])
      .scale(radius)
      .clipAngle(90)
      .precision(2);
    this.path3D = geoPath(this.proj3D, this.ctx);

    this.proj2DVersion++;
    this.proj2DCache.clear();
    this.path2DCache.clear();
    this.backdropDirty = true;
    this.prevDirtyCount = 0;
    this.currDirtyCount = 0;
    this.prevFullDirty = false;
    this.currFullDirty = false;
    this.warmupFrames = 10;
    this.slowFrames = 0;
  }

  /**
   * Ensure the static backdrop canvas is up to date for the current mode, and
   * restore either the full backdrop or only the previous frame's dirty rects.
   */
  private restoreBackdrop(ctx: CanvasRenderingContext2D, mode: MapMode): void {
    if (this.backdropDirty || this.backdropMode !== mode) {
      this.renderStaticBackdrop(mode);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(this.backdropCanvas, 0, 0);
      this.prevDirtyCount = 0;
      this.prevFullDirty = false;
      this.currDirtyCount = 0;
      this.currFullDirty = false;
      return;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    if (this.prevFullDirty) {
      ctx.drawImage(this.backdropCanvas, 0, 0);
    } else {
      for (let i = 0; i < this.prevDirtyCount; i++) {
        const off = i * 4;
        const rx = this.prevDirty[off];
        const ry = this.prevDirty[off + 1];
        const rw = this.prevDirty[off + 2];
        const rh = this.prevDirty[off + 3];
        ctx.drawImage(this.backdropCanvas, rx, ry, rw, rh, rx, ry, rw, rh);
      }
    }
    this.currDirtyCount = 0;
    this.currFullDirty = false;
  }

  private renderStaticBackdrop(mode: MapMode): void {
    const bctx = this.backdropCtx;
    bctx.setTransform(this.renderScale, 0, 0, this.renderScale, 0, 0);
    bctx.globalAlpha = 1;

    // Deep matte obsidian background (slightly pine-tinted in Christmas mode)
    bctx.fillStyle = this.xmas ? '#04080a' : '#02070d';
    bctx.fillRect(0, 0, this.width, this.height);

    if (mode === '2d') {
      // Minimal tactical grid
      bctx.strokeStyle = this.xmas ? 'rgba(34, 197, 94, 0.05)' : 'rgba(34, 211, 238, 0.045)';
      bctx.lineWidth = 0.75;
      bctx.beginPath();
      for (let r = 1; r <= 4; r++) {
        const y = Math.round((this.height * r) / 5) + 0.5;
        bctx.moveTo(0, y);
        bctx.lineTo(this.width, y);
      }
      for (let c = 1; c <= 6; c++) {
        const x = Math.round((this.width * c) / 7) + 0.5;
        bctx.moveTo(x, 0);
        bctx.lineTo(x, this.height);
      }
      bctx.stroke();

      // 2D wireframe coastlines and faint interior borders
      const path = geoPath(this.proj2D, bctx);
      bctx.beginPath();
      path(this.land2DMerged);
      bctx.strokeStyle = this.xmas ? 'rgba(34, 197, 94, 0.56)' : 'rgba(34, 211, 238, 0.56)';
      bctx.lineWidth = 1.1;
      bctx.stroke();

      bctx.beginPath();
      path(this.innerBorders2D);
      bctx.strokeStyle = this.xmas ? 'rgba(34, 197, 94, 0.16)' : 'rgba(34, 211, 238, 0.15)';
      bctx.lineWidth = 0.6;
      bctx.stroke();
    } else {
      const cx = this.globeCx;
      const cy = this.globeCy;
      const r = this.globeR;

      // Subtle outer orbital ring
      bctx.beginPath();
      bctx.arc(cx, cy, r * 1.035, 0, TWO_PI);
      bctx.strokeStyle = this.xmas ? 'rgba(239, 68, 68, 0.18)' : 'rgba(34, 211, 238, 0.1)';
      bctx.lineWidth = 0.8;
      bctx.stroke();

      // Dark matte sphere disc
      bctx.beginPath();
      bctx.arc(cx, cy, r, 0, TWO_PI);
      bctx.fillStyle = this.xmas ? '#050c09' : '#030a14';
      bctx.fill();
      bctx.strokeStyle = this.xmas ? 'rgba(34, 197, 94, 0.36)' : 'rgba(34, 211, 238, 0.34)';
      bctx.lineWidth = 1.1;
      bctx.stroke();
    }

    if (this.xmas) {
      this.bakeFairyGarland(bctx);
    }

    this.backdropMode = mode;
    this.backdropDirty = false;
  }

  private bakeFairyGarland(bctx: CanvasRenderingContext2D): void {
    const spanCount = Math.max(3, Math.round(this.width / 140));
    const dx = this.width / spanCount;
    const yEnd = 5;
    const yCtrl = 30;

    bctx.strokeStyle = '#143322';
    bctx.lineWidth = 1.5;
    bctx.beginPath();
    bctx.moveTo(0, yEnd);
    for (let s = 0; s < spanCount; s++) {
      const x0 = s * dx;
      const x2 = (s + 1) * dx;
      const cx = (x0 + x2) * 0.5;
      bctx.quadraticCurveTo(cx, yCtrl, x2, yEnd);
    }
    bctx.stroke();

    // Precompute bulb coordinates along the scalloped cable and draw dark sockets.
    let count = 0;
    const offsets = [0.16, 0.33, 0.5, 0.67, 0.84];
    bctx.fillStyle = '#0b1c12';
    for (let s = 0; s < spanCount && count < MAX_FAIRY_BULBS; s++) {
      const x0 = s * dx;
      const x2 = (s + 1) * dx;
      const cx = (x0 + x2) * 0.5;
      for (let k = 0; k < offsets.length && count < MAX_FAIRY_BULBS; k++) {
        const t = offsets[k];
        const u = 1 - t;
        const bx = u * u * x0 + 2 * u * t * cx + t * t * x2;
        const by = u * u * yEnd + 2 * u * t * yCtrl + t * t * yEnd + 3;
        this.bulbX[count] = bx;
        this.bulbY[count] = by;
        this.bulbColor[count] = count & 3;
        this.bulbPhase[count] = (count * 1.37) % TWO_PI;
        bctx.fillRect(Math.round(bx - 1.5), Math.round(by - 4), 3, 3);
        count++;
      }
    }
    this.bulbCount = count;
  }

  private initSnow(): void {
    if (!this.snowInitialised) {
      for (let i = 0; i < MAX_SNOW_FLAKES; i++) {
        const isFront = (i & 2) === 0;
        this.snowX[i] = Math.random() * this.width;
        this.snowY[i] = Math.random() * this.height;
        this.snowLayer[i] = isFront ? 1 : 0;
        this.snowSize[i] = isFront ? 3 : 2;
        this.snowVy[i] = isFront ? 28 + Math.random() * 20 : 16 + Math.random() * 14;
        this.snowPhase[i] = Math.random() * TWO_PI;
      }
      this.snowInitialised = true;
      return;
    }

    for (let i = 0; i < MAX_SNOW_FLAKES; i++) {
      if (this.snowX[i] > this.width) {
        this.snowX[i] = Math.random() * this.width;
      }
      if (this.snowY[i] > this.height) {
        this.snowY[i] = Math.random() * this.height;
      }
    }
  }

  private updateSnow(dtSec: number, now: number, activeCount: number): void {
    const t = now * 0.0011;
    for (let i = 0; i < activeCount; i++) {
      const swayAmp = this.snowLayer[i] === 1 ? 14 : 8;
      let x = this.snowX[i] + Math.sin(t + this.snowPhase[i]) * swayAmp * dtSec;
      let y = this.snowY[i] + this.snowVy[i] * dtSec;

      if (y > this.height + 4) {
        y = -4;
        x = Math.random() * this.width;
      } else if (x < -4) {
        x = this.width + 2;
      } else if (x > this.width + 4) {
        x = -2;
      }

      this.snowX[i] = x;
      this.snowY[i] = y;
    }
  }

  private drawSnow(ctx: CanvasRenderingContext2D, activeCount: number): void {
    ctx.fillStyle = 'rgba(203, 213, 225, 0.42)';
    for (let i = 0; i < activeCount; i++) {
      if (this.snowLayer[i] !== 0) {
        continue;
      }
      const rx = Math.round(this.snowX[i]);
      const ry = Math.round(this.snowY[i]);
      const s = this.snowSize[i];
      ctx.fillRect(rx, ry, s, s);
      this.markDirty(rx, ry, rx + s, ry + s, 2);
    }

    ctx.fillStyle = 'rgba(248, 250, 252, 0.78)';
    for (let i = 0; i < activeCount; i++) {
      if (this.snowLayer[i] !== 1) {
        continue;
      }
      const rx = Math.round(this.snowX[i]);
      const ry = Math.round(this.snowY[i]);
      const s = this.snowSize[i];
      ctx.fillRect(rx, ry, s, s);
      this.markDirty(rx, ry, rx + s, ry + s, 2);
    }
  }

  private drawFairyLights(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.bulbCount === 0 || this.bulbSprites.length < 4) {
      return;
    }
    const half = BULB_SPRITE_LOGICAL_SIZE * 0.5;
    const t = now * 0.0028;

    for (let i = 0; i < this.bulbCount; i++) {
      const sprite = this.bulbSprites[this.bulbColor[i]];
      ctx.globalAlpha = 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(t + this.bulbPhase[i]));
      ctx.drawImage(
        sprite,
        this.bulbX[i] - half,
        this.bulbY[i] - half,
        BULB_SPRITE_LOGICAL_SIZE,
        BULB_SPRITE_LOGICAL_SIZE,
      );
    }
    ctx.globalAlpha = 1;
    this.markDirty(0, 0, this.width, 36, 4);
  }

  private markDirty(x1: number, y1: number, x2: number, y2: number, pad = 12): void {
    if (this.currFullDirty) {
      return;
    }
    const scale = this.renderScale;
    const maxW = this.canvas.width;
    const maxH = this.canvas.height;

    const px1 = Math.max(0, Math.floor((x1 - pad) * scale));
    const py1 = Math.max(0, Math.floor((y1 - pad) * scale));
    const px2 = Math.min(maxW, Math.ceil((x2 + pad) * scale));
    const py2 = Math.min(maxH, Math.ceil((y2 + pad) * scale));

    const w = px2 - px1;
    const h = py2 - py1;
    if (w <= 0 || h <= 0) {
      return;
    }
    if (this.currDirtyCount >= MAX_DIRTY_RECTS) {
      this.currFullDirty = true;
      return;
    }

    const off = this.currDirtyCount * 4;
    this.currDirty[off] = px1;
    this.currDirty[off + 1] = py1;
    this.currDirty[off + 2] = w;
    this.currDirty[off + 3] = h;
    this.currDirtyCount++;
  }

  private recordStats(now: number, drawMs: number, tier: QualityTier): void {
    const totalPixels = this.canvas.width * this.canvas.height;
    let dirtyArea = 0;
    if (this.prevFullDirty) {
      dirtyArea = totalPixels;
    } else {
      for (let i = 0; i < this.prevDirtyCount; i++) {
        dirtyArea += this.prevDirty[i * 4 + 2] * this.prevDirty[i * 4 + 3];
      }
    }
    const dirtyPct = totalPixels > 0 ? Math.min(100, Math.round((dirtyArea / totalPixels) * 100)) : 0;

    this.statsFrames++;
    this.statsDrawMsSum += drawMs;
    this.statsDirtyPctSum += dirtyPct;

    const elapsedMs = now - this.statsWindowStart;
    if (elapsedMs >= 500 && this.statsFrames > 0) {
      this.onStats?.({
        fps: Math.round((this.statsFrames * 1000) / elapsedMs),
        drawMs: this.statsDrawMsSum / this.statsFrames,
        tier: this.tierIndex,
        globe: tier.useDotGlobe ? 'dots' : 'wireframe',
        pixelW: this.canvas.width,
        pixelH: this.canvas.height,
        dirtyPct: Math.round(this.statsDirtyPctSum / this.statsFrames),
      });
      this.statsWindowStart = now;
      this.statsFrames = 0;
      this.statsDrawMsSum = 0;
      this.statsDirtyPctSum = 0;
    }
  }

  private draw(now: number, tier: QualityTier): void {
    const mode = this.controls.mode;
    const ctx = this.ctx;

    this.restoreBackdrop(ctx, mode);
    ctx.setTransform(this.renderScale, 0, 0, this.renderScale, 0, 0);

    if (mode === '2d') {
      this.draw2DFlashes(ctx, now);
    } else if (tier.useDotGlobe) {
      this.draw3DDotMatrix(ctx, now);
    } else {
      this.draw3DWireframe(ctx, now);
    }

    this.drawRipples(ctx, now, mode, tier.doubleRipple);
    this.drawArcs(ctx, now, mode);
    this.drawLabels(ctx, now, mode);
    if (this.xmas) {
      this.drawSnow(ctx, this.tierIndex === 2 ? 40 : MAX_SNOW_FLAKES);
      this.drawFairyLights(ctx, now);
    }
    ctx.globalAlpha = 1;

    const tmp = this.prevDirty;
    this.prevDirty = this.currDirty;
    this.currDirty = tmp;
    this.prevDirtyCount = this.currDirtyCount;
    this.prevFullDirty = this.currFullDirty;
  }

  private draw3DWireframe(ctx: CanvasRenderingContext2D, now: number): void {
    this.updateRotationMatrix(this.controls.rotation);
    this.proj3D.rotate(this.controls.rotation);

    const dirtySpan = this.globeR * 1.32;
    this.markDirty(
      this.globeCx - dirtySpan,
      this.globeCy - dirtySpan,
      this.globeCx + dirtySpan,
      this.globeCy + dirtySpan,
    );

    ctx.beginPath();
    this.path3D(this.land3DCollection);
    ctx.strokeStyle = this.xmas ? 'rgba(34, 197, 94, 0.52)' : 'rgba(34, 211, 238, 0.52)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    this.path3D(this.innerBorders3D);
    ctx.strokeStyle = this.xmas ? 'rgba(34, 197, 94, 0.16)' : 'rgba(34, 211, 238, 0.16)';
    ctx.lineWidth = 0.6;
    ctx.stroke();

    if (this.scene.flashes.size > 0) {
      ctx.lineWidth = 1.1;
      for (const [id, flash] of this.scene.flashes.entries()) {
        const feat = this.featureById.get(id);
        if (!feat) {
          continue;
        }
        const p = (now - flash.createdAt) / flash.durationMs;
        if (p < 0 || p > 1) {
          continue;
        }
        const intensity = Math.sin(Math.PI * Math.min(1, p * 1.2)) * (1 - p * 0.5);
        ctx.beginPath();
        this.path3D(feat);
        ctx.fillStyle = flash.color;
        ctx.globalAlpha = 0.28 * intensity;
        ctx.fill();
        ctx.strokeStyle = flash.color;
        ctx.globalAlpha = 0.85 * intensity;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }

  private draw2DFlashes(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.scene.flashes.size === 0) {
      return;
    }
    const pathGen = geoPath(this.proj2D);
    ctx.lineWidth = 1.1;

    for (const [id, flash] of this.scene.flashes.entries()) {
      if (id === '010') {
        continue;
      }
      const p = (now - flash.createdAt) / flash.durationMs;
      if (p < 0 || p > 1) {
        continue;
      }

      let cached = this.path2DCache.get(id);
      if (!cached) {
        const feat = this.featureById.get(id);
        if (!feat) {
          continue;
        }
        const path2d = new Path2D();
        pathGen.context(path2d as unknown as GeoContext)(feat);
        const [[bx1, by1], [bx2, by2]] = pathGen.bounds(feat);
        if (!Number.isFinite(bx1) || !Number.isFinite(by1) || !Number.isFinite(bx2) || !Number.isFinite(by2)) {
          continue;
        }
        cached = { path: path2d, x1: bx1, y1: by1, x2: bx2, y2: by2 };
        this.path2DCache.set(id, cached);
      }

      const intensity = Math.sin(Math.PI * Math.min(1, p * 1.2)) * (1 - p * 0.5);
      ctx.fillStyle = flash.color;
      ctx.globalAlpha = 0.28 * intensity;
      ctx.fill(cached.path);

      ctx.strokeStyle = flash.color;
      ctx.globalAlpha = 0.85 * intensity;
      ctx.stroke(cached.path);

      this.markDirty(cached.x1, cached.y1, cached.x2, cached.y2);
    }
    ctx.globalAlpha = 1;
  }

  private draw3DDotMatrix(ctx: CanvasRenderingContext2D, now: number): void {
    const dm = this.ensureDotMatrix();
    this.updateRotationMatrix(this.controls.rotation);

    const cx = this.globeCx;
    const cy = this.globeCy;
    const r = this.globeR;
    const dirtySpan = r * 1.32;
    this.markDirty(cx - dirtySpan, cy - dirtySpan, cx + dirtySpan, cy + dirtySpan);

    const m00 = this.m00;
    const m01 = this.m01;
    const m02 = this.m02;
    const m10 = this.m10;
    const m11 = this.m11;
    const m12 = this.m12;
    const m20 = this.m20;
    const m21 = this.m21;
    const m22 = this.m22;

    const u = dm.unit3D;
    const baseDot = Math.max(2, Math.round(r * 0.0095));
    const half = baseDot * 0.5;
    ctx.fillStyle = this.xmas ? 'rgba(34, 197, 94, 0.50)' : 'rgba(34, 211, 238, 0.48)';

    for (let i = 0; i < dm.count; i++) {
      const i3 = i * 3;
      const ux = u[i3];
      const uy = u[i3 + 1];
      const uz = u[i3 + 2];

      const rz = m20 * ux + m21 * uy + m22 * uz;
      if (rz < -0.02) {
        continue;
      }

      const sx = cx + r * (m00 * ux + m01 * uy + m02 * uz);
      const sy = cy - r * (m10 * ux + m11 * uy + m12 * uz);
      ctx.fillRect(Math.round(sx - half), Math.round(sy - half), baseDot, baseDot);
    }

    if (this.scene.flashes.size > 0) {
      const flashSize = baseDot + 2;
      const flashHalf = flashSize * 0.5;
      for (const [id, flash] of this.scene.flashes.entries()) {
        const indices = dm.dotsByCountry.get(id);
        if (!indices) {
          continue;
        }
        const p = (now - flash.createdAt) / flash.durationMs;
        if (p < 0 || p > 1) {
          continue;
        }
        const intensity = Math.sin(Math.PI * Math.min(1, p * 1.2)) * (1 - p * 0.5);
        ctx.fillStyle = flash.color;
        ctx.globalAlpha = 0.95 * intensity;

        for (let j = 0; j < indices.length; j++) {
          const i3 = indices[j] * 3;
          const ux = u[i3];
          const uy = u[i3 + 1];
          const uz = u[i3 + 2];
          const rz = m20 * ux + m21 * uy + m22 * uz;
          if (rz < -0.02) {
            continue;
          }
          const sx = cx + r * (m00 * ux + m01 * uy + m02 * uz);
          const sy = cy - r * (m10 * ux + m11 * uy + m12 * uz);
          ctx.fillRect(Math.round(sx - flashHalf), Math.round(sy - flashHalf), flashSize, flashSize);
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  private drawRipples(
    ctx: CanvasRenderingContext2D,
    now: number,
    mode: MapMode,
    doubleRipple: boolean,
  ): void {
    const needDirty = mode === '2d' || 28 > this.globeR * 0.32;

    for (let i = 0; i < this.scene.ripples.length; i++) {
      const ripple = this.scene.ripples[i];
      const p = (now - ripple.createdAt) / ripple.durationMs;
      if (p < 0 || p > 1) {
        continue;
      }

      let px = 0;
      let py = 0;
      if (mode === '2d') {
        const pt = this.get2DCountryPoint(ripple.code, ripple.coords);
        if (!pt) {
          continue;
        }
        px = pt[0];
        py = pt[1];
      } else {
        const [ux, uy, uz] = ripple.unit;
        const rz = this.m20 * ux + this.m21 * uy + this.m22 * uz;
        if (rz < -0.02) {
          continue;
        }
        const rx = this.m00 * ux + this.m01 * uy + this.m02 * uz;
        const ry = this.m10 * ux + this.m11 * uy + this.m12 * uz;
        px = this.globeCx + this.globeR * rx;
        py = this.globeCy - this.globeR * ry;
      }

      ctx.strokeStyle = ripple.color;
      let maxRadius = 0;

      if (ripple.kind === 'origin') {
        const radius = 2 + p * 10;
        maxRadius = radius;
        ctx.globalAlpha = (1 - p) * 0.65;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, TWO_PI);
        ctx.stroke();
      } else {
        const rings = doubleRipple ? 2 : 1;
        for (let ring = 0; ring < rings; ring++) {
          const rp = p - ring * 0.22;
          if (rp <= 0 || rp >= 1) {
            continue;
          }
          const radius = 3 + rp * 22;
          if (radius > maxRadius) {
            maxRadius = radius;
          }
          ctx.globalAlpha = (1 - rp) * (ring === 0 ? 0.85 : 0.55);
          ctx.lineWidth = ring === 0 ? 1.6 : 1.1;
          ctx.beginPath();
          ctx.arc(px, py, radius, 0, TWO_PI);
          ctx.stroke();
        }
      }

      if (needDirty && maxRadius > 0) {
        this.markDirty(px - maxRadius, py - maxRadius, px + maxRadius, py + maxRadius);
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawArcs(ctx: CanvasRenderingContext2D, now: number, mode: MapMode): void {
    ctx.lineCap = 'round';
    for (let i = 0; i < this.scene.arcs.length; i++) {
      const arc = this.scene.arcs[i];
      if (arc.isDomestic) {
        this.drawDomesticPing(ctx, arc, now, mode);
      } else if (mode === '2d') {
        this.draw2DArc(ctx, arc, now);
      } else {
        this.draw3DArc(ctx, arc, now);
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawDomesticPing(
    ctx: CanvasRenderingContext2D,
    arc: ArcItem,
    now: number,
    mode: MapMode,
  ): void {
    const age = now - arc.createdAt;
    const headT = Math.min(1, age / arc.flightMs);
    if (headT <= 0) {
      return;
    }
    const fadeAlpha = age > arc.flightMs ? Math.max(0, 1 - (age - arc.flightMs) / arc.fadeMs) : 1;
    if (fadeAlpha <= 0) {
      return;
    }

    let cx = 0;
    let cy = 0;
    let upX = 0;
    let upY = -1;
    let rightX = 1;
    let rightY = 0;

    if (mode === '2d') {
      const pt = this.get2DCountryPoint(arc.src.code, arc.src.coords);
      if (!pt) {
        return;
      }
      cx = pt[0];
      cy = pt[1];
    } else {
      const [ux, uy, uz] = arc.srcUnit;
      const rz = this.m20 * ux + this.m21 * uy + this.m22 * uz;
      if (rz < -0.02) {
        return;
      }
      const rx = this.m00 * ux + this.m01 * uy + this.m02 * uz;
      const ry = this.m10 * ux + this.m11 * uy + this.m12 * uz;
      cx = this.globeCx + this.globeR * rx;
      cy = this.globeCy - this.globeR * ry;

      const radialLen = Math.hypot(rx, ry);
      if (0.14 * this.globeR * radialLen > 4 && radialLen > 1e-6) {
        upX = rx / radialLen;
        upY = -ry / radialLen;
        rightX = -upY;
        rightY = upX;
      }
    }

    const scale = mode === '3d' ? 0.85 : 1;
    const w = arc.domesticWidth * scale * arc.domesticDir;
    const h = arc.domesticHeight * scale;

    const p0x = cx;
    const p0y = cy;
    const p1x = cx + rightX * w + upX * h;
    const p1y = cy + rightY * w + upY * h;
    const p2x = cx - rightX * w + upX * h;
    const p2y = cy - rightY * w + upY * h;
    const p3x = cx;
    const p3y = cy;

    const sx = this.scratchX;
    const sy = this.scratchY;
    let minX = p0x;
    let maxX = p0x;
    let minY = p0y;
    let maxY = p0y;

    for (let i = 0; i <= DOMESTIC_STEPS; i++) {
      const t = (i / DOMESTIC_STEPS) * headT;
      const u = 1 - t;
      const u2 = u * u;
      const t2 = t * t;
      const b0 = u2 * u;
      const b1 = 3 * u2 * t;
      const b2 = 3 * u * t2;
      const b3 = t2 * t;

      const px = b0 * p0x + b1 * p1x + b2 * p2x + b3 * p3x;
      const py = b0 * p0y + b1 * p1y + b2 * p2y + b3 * p3y;
      sx[i] = px;
      sy[i] = py;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }

    ctx.strokeStyle = arc.color;
    ctx.globalAlpha = 0.28 * fadeAlpha;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(sx[0], sy[0]);
    for (let i = 1; i <= DOMESTIC_STEPS; i++) {
      ctx.lineTo(sx[i], sy[i]);
    }
    ctx.stroke();

    const tailStart = Math.max(0, headT - 0.42);
    const tailPos = (tailStart / headT) * DOMESTIC_STEPS;
    const tailIdx = Math.min(DOMESTIC_STEPS - 1, Math.floor(tailPos));
    const tailFrac = tailPos - tailIdx;
    const tx = sx[tailIdx] + (sx[tailIdx + 1] - sx[tailIdx]) * tailFrac;
    const ty = sy[tailIdx] + (sy[tailIdx + 1] - sy[tailIdx]) * tailFrac;

    ctx.globalAlpha = 0.94 * fadeAlpha;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    for (let i = tailIdx + 1; i <= DOMESTIC_STEPS; i++) {
      ctx.lineTo(sx[i], sy[i]);
    }
    ctx.stroke();

    if (age <= arc.flightMs) {
      const facingLeft = sx[DOMESTIC_STEPS] < sx[DOMESTIC_STEPS - 1];
      this.drawGlowSprite(
        ctx,
        sx[DOMESTIC_STEPS],
        sy[DOMESTIC_STEPS],
        arc.kind,
        fadeAlpha,
        facingLeft,
      );
    }

    this.markDirty(minX, minY, maxX, maxY);
  }

  private ensure2DArcPoints(arc: ArcItem): Float32Array | null {
    if (!arc.arcLonLat) {
      return null;
    }
    if (arc.points2D && arc.points2DVersion === this.proj2DVersion) {
      return arc.points2D;
    }
    const pts = arc.points2D ?? new Float32Array((ARC_STEPS + 1) * 2);
    const ll = arc.arcLonLat;
    for (let i = 0; i <= ARC_STEPS; i++) {
      const t = i / ARC_STEPS;
      const projected = this.proj2D([ll[i * 2], ll[i * 2 + 1]]);
      const i2 = i * 2;
      if (!projected) {
        pts[i2] = NaN;
        pts[i2 + 1] = NaN;
      } else {
        pts[i2] = projected[0];
        pts[i2 + 1] = projected[1] - Math.sin(Math.PI * t) * 14;
      }
    }
    arc.points2D = pts;
    arc.points2DVersion = this.proj2DVersion;
    return pts;
  }

  private draw2DArc(ctx: CanvasRenderingContext2D, arc: ArcItem, now: number): void {
    const age = now - arc.createdAt;
    const headT = Math.min(1, age / arc.flightMs);
    if (headT <= 0) {
      return;
    }
    const fadeAlpha = age > arc.flightMs ? Math.max(0, 1 - (age - arc.flightMs) / arc.fadeMs) : 1;
    if (fadeAlpha <= 0) {
      return;
    }

    const pts = this.ensure2DArcPoints(arc);
    if (!pts) {
      return;
    }

    const jumpThreshold = this.width * 0.35;
    const jumpThresholdSq = jumpThreshold * jumpThreshold;

    const headPos = headT * ARC_STEPS;
    const headIdx = Math.min(ARC_STEPS - 1, Math.floor(headPos));
    const headFrac = headPos - headIdx;
    const hx0 = pts[headIdx * 2];
    const hy0 = pts[headIdx * 2 + 1];
    const hx1 = pts[(headIdx + 1) * 2];
    const hy1 = pts[(headIdx + 1) * 2 + 1];

    let headX = NaN;
    let headY = NaN;
    if (!Number.isNaN(hx0) && !Number.isNaN(hx1)) {
      const dx = hx1 - hx0;
      const dy = hy1 - hy0;
      if (dx * dx + dy * dy <= jumpThresholdSq) {
        headX = hx0 + dx * headFrac;
        headY = hy0 + dy * headFrac;
      } else {
        headX = hx1;
        headY = hy1;
      }
    } else if (!Number.isNaN(hx0)) {
      headX = hx0;
      headY = hy0;
    }

    ctx.strokeStyle = arc.color;

    // Faint full path from origin to head (also records tight dirty rects per continuous run)
    ctx.globalAlpha = 0.24 * fadeAlpha;
    ctx.lineWidth = 1.1;
    this.stroke2DSlice(ctx, pts, 0, headIdx, NaN, NaN, headX, headY, jumpThresholdSq, true);

    // Luminous comet trail
    const tailStart = Math.max(0, headT - 0.36);
    const tailPos = tailStart * ARC_STEPS;
    const tailIdx = Math.min(ARC_STEPS - 1, Math.floor(tailPos));
    const tailFrac = tailPos - tailIdx;
    const tx0 = pts[tailIdx * 2];
    const ty0 = pts[tailIdx * 2 + 1];
    const tx1 = pts[(tailIdx + 1) * 2];
    const ty1 = pts[(tailIdx + 1) * 2 + 1];

    let tailX = NaN;
    let tailY = NaN;
    if (!Number.isNaN(tx0) && !Number.isNaN(tx1)) {
      const dx = tx1 - tx0;
      const dy = ty1 - ty0;
      if (dx * dx + dy * dy <= jumpThresholdSq) {
        tailX = tx0 + dx * tailFrac;
        tailY = ty0 + dy * tailFrac;
      } else {
        tailX = tx1;
        tailY = ty1;
      }
    }

    ctx.globalAlpha = 0.88 * fadeAlpha;
    ctx.lineWidth = 2.2;
    this.stroke2DSlice(ctx, pts, tailIdx + 1, headIdx, tailX, tailY, headX, headY, jumpThresholdSq, false);

    if (age <= arc.flightMs && !Number.isNaN(headX)) {
      let facingLeft = false;
      const dx = hx1 - hx0;
      const dy = hy1 - hy0;
      if (!Number.isNaN(hx0) && !Number.isNaN(hx1) && dx * dx + dy * dy <= jumpThresholdSq) {
        facingLeft = hx1 < hx0;
      } else if (headIdx > 0 && !Number.isNaN(pts[(headIdx - 1) * 2])) {
        facingLeft = headX < pts[(headIdx - 1) * 2];
      }
      this.drawGlowSprite(ctx, headX, headY, arc.kind, fadeAlpha, facingLeft);
    }
  }

  private stroke2DSlice(
    ctx: CanvasRenderingContext2D,
    pts: Float32Array,
    firstSampleIdx: number,
    lastSampleIdx: number,
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    jumpThresholdSq: number,
    recordDirty: boolean,
  ): void {
    ctx.beginPath();
    let penDown = false;
    let prevX = 0;
    let prevY = 0;
    let segMinX = 0;
    let segMinY = 0;
    let segMaxX = 0;
    let segMaxY = 0;

    const beginSegment = (x: number, y: number) => {
      if (penDown && recordDirty) {
        this.markDirty(segMinX, segMinY, segMaxX, segMaxY);
      }
      ctx.moveTo(x, y);
      penDown = true;
      segMinX = x;
      segMaxX = x;
      segMinY = y;
      segMaxY = y;
    };

    const extendSegment = (x: number, y: number) => {
      ctx.lineTo(x, y);
      if (x < segMinX) segMinX = x;
      if (x > segMaxX) segMaxX = x;
      if (y < segMinY) segMinY = y;
      if (y > segMaxY) segMaxY = y;
    };

    if (!Number.isNaN(startX)) {
      beginSegment(startX, startY);
      prevX = startX;
      prevY = startY;
    }

    for (let i = firstSampleIdx; i <= lastSampleIdx; i++) {
      const x = pts[i * 2];
      const y = pts[i * 2 + 1];
      if (Number.isNaN(x)) {
        if (penDown && recordDirty) {
          this.markDirty(segMinX, segMinY, segMaxX, segMaxY);
        }
        penDown = false;
        continue;
      }
      if (!penDown) {
        beginSegment(x, y);
      } else {
        const dx = x - prevX;
        const dy = y - prevY;
        if (dx * dx + dy * dy > jumpThresholdSq) {
          beginSegment(x, y);
        } else {
          extendSegment(x, y);
        }
      }
      prevX = x;
      prevY = y;
    }

    if (!Number.isNaN(endX)) {
      if (!penDown) {
        beginSegment(endX, endY);
      } else {
        const dx = endX - prevX;
        const dy = endY - prevY;
        if (dx * dx + dy * dy > jumpThresholdSq) {
          beginSegment(endX, endY);
        } else {
          extendSegment(endX, endY);
        }
      }
    }

    if (penDown && recordDirty) {
      this.markDirty(segMinX, segMinY, segMaxX, segMaxY);
    }

    ctx.stroke();
  }

  private draw3DArc(ctx: CanvasRenderingContext2D, arc: ArcItem, now: number): void {
    const arc3D = arc.arc3D;
    if (!arc3D) {
      return;
    }

    const age = now - arc.createdAt;
    const headT = Math.min(1, age / arc.flightMs);
    if (headT <= 0) {
      return;
    }
    const fadeAlpha = age > arc.flightMs ? Math.max(0, 1 - (age - arc.flightMs) / arc.fadeMs) : 1;
    if (fadeAlpha <= 0) {
      return;
    }

    const headPos = headT * ARC_STEPS;
    const headIdx = Math.min(ARC_STEPS - 1, Math.floor(headPos));
    const headFrac = headPos - headIdx;
    const maxSample = Math.min(ARC_STEPS, headIdx + 1);

    const sx = this.scratchX;
    const sy = this.scratchY;
    const svis = this.scratchVis;

    const m00 = this.m00;
    const m01 = this.m01;
    const m02 = this.m02;
    const m10 = this.m10;
    const m11 = this.m11;
    const m12 = this.m12;
    const m20 = this.m20;
    const m21 = this.m21;
    const m22 = this.m22;
    const cx = this.globeCx;
    const cy = this.globeCy;
    const r = this.globeR;

    for (let i = 0; i <= maxSample; i++) {
      const i3 = i * 3;
      const px = arc3D[i3];
      const py = arc3D[i3 + 1];
      const pz = arc3D[i3 + 2];

      const rx = m00 * px + m01 * py + m02 * pz;
      const ry = m10 * px + m11 * py + m12 * pz;
      const rz = m20 * px + m21 * py + m22 * pz;

      sx[i] = cx + r * rx;
      sy[i] = cy - r * ry;
      svis[i] = rz >= -0.02 || rx * rx + ry * ry >= 0.990025 ? 1 : 0;
    }

    const headVis = svis[headIdx] && svis[headIdx + 1];
    const headX = headVis ? sx[headIdx] + (sx[headIdx + 1] - sx[headIdx]) * headFrac : 0;
    const headY = headVis ? sy[headIdx] + (sy[headIdx + 1] - sy[headIdx]) * headFrac : 0;

    ctx.strokeStyle = arc.color;

    ctx.globalAlpha = 0.24 * fadeAlpha;
    ctx.lineWidth = 1.15;
    this.stroke3DSlice(ctx, sx, sy, svis, 0, headIdx, false, 0, 0, headVis === 1, headX, headY);

    const tailStart = Math.max(0, headT - 0.36);
    const tailPos = tailStart * ARC_STEPS;
    const tailIdx = Math.min(ARC_STEPS - 1, Math.floor(tailPos));
    const tailFrac = tailPos - tailIdx;
    const tailVis = svis[tailIdx] && svis[tailIdx + 1];
    const tailX = tailVis ? sx[tailIdx] + (sx[tailIdx + 1] - sx[tailIdx]) * tailFrac : 0;
    const tailY = tailVis ? sy[tailIdx] + (sy[tailIdx + 1] - sy[tailIdx]) * tailFrac : 0;

    ctx.globalAlpha = 0.9 * fadeAlpha;
    ctx.lineWidth = 2.3;
    this.stroke3DSlice(
      ctx,
      sx,
      sy,
      svis,
      tailIdx + 1,
      headIdx,
      tailVis === 1,
      tailX,
      tailY,
      headVis === 1,
      headX,
      headY,
    );

    if (age <= arc.flightMs && headVis) {
      const facingLeft = sx[headIdx + 1] < sx[headIdx];
      this.drawGlowSprite(ctx, headX, headY, arc.kind, fadeAlpha, facingLeft);
    }
  }

  private stroke3DSlice(
    ctx: CanvasRenderingContext2D,
    sx: Float32Array,
    sy: Float32Array,
    svis: Uint8Array,
    firstSampleIdx: number,
    lastSampleIdx: number,
    hasStart: boolean,
    startX: number,
    startY: number,
    hasEnd: boolean,
    endX: number,
    endY: number,
  ): void {
    ctx.beginPath();
    let penDown = false;

    if (hasStart) {
      ctx.moveTo(startX, startY);
      penDown = true;
    }

    for (let i = firstSampleIdx; i <= lastSampleIdx; i++) {
      if (!svis[i]) {
        penDown = false;
        continue;
      }
      if (!penDown) {
        ctx.moveTo(sx[i], sy[i]);
        penDown = true;
      } else {
        ctx.lineTo(sx[i], sy[i]);
      }
    }

    if (hasEnd) {
      if (!penDown) {
        ctx.moveTo(endX, endY);
      } else {
        ctx.lineTo(endX, endY);
      }
    }

    ctx.stroke();
  }

  private drawGlowSprite(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    kind: AttackKind,
    alpha: number,
    facingLeft = false,
  ): void {
    if (this.xmas) {
      const sprite =
        kind === 'l7'
          ? facingLeft && this.spriteL7Left
            ? this.spriteL7Left
            : this.spriteL7
          : facingLeft && this.spriteL3Left
            ? this.spriteL3Left
            : this.spriteL3;
      const hw = SLEIGH_W * 0.5;
      const hh = SLEIGH_H * 0.5;
      ctx.globalAlpha = alpha;
      ctx.drawImage(sprite, x - hw, y - hh, SLEIGH_W, SLEIGH_H);
      this.markDirty(x - hw, y - hh, x + hw, y + hh, 4);
      return;
    }

    const sprite = kind === 'l7' ? this.spriteL7 : this.spriteL3;
    const half = SPRITE_LOGICAL_SIZE * 0.5;
    ctx.globalAlpha = alpha;
    ctx.drawImage(sprite, x - half, y - half, SPRITE_LOGICAL_SIZE, SPRITE_LOGICAL_SIZE);
  }

  private drawLabels(ctx: CanvasRenderingContext2D, now: number, mode: MapMode): void {
    if (this.scene.labels.length === 0) {
      return;
    }

    ctx.font = '500 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 0.8;

    this.placedBoxes.length = 0;
    let drawn = 0;

    // Render newest labels first so recent endpoints win screen space.
    for (let i = this.scene.labels.length - 1; i >= 0 && drawn < MAX_VISIBLE_LABELS; i--) {
      const label = this.scene.labels[i];
      const age = now - label.createdAt;
      const p = age / label.durationMs;
      if (p < 0 || p > 1) {
        continue;
      }

      let px = 0;
      let py = 0;
      if (mode === '2d') {
        const pt = this.get2DCountryPoint(label.code, label.coords);
        if (!pt) {
          continue;
        }
        px = pt[0];
        py = pt[1];
      } else {
        const [ux, uy, uz] = label.unit;
        const rz = this.m20 * ux + this.m21 * uy + this.m22 * uz;
        if (rz < -0.02) {
          continue;
        }
        const rx = this.m00 * ux + this.m01 * uy + this.m02 * uz;
        const ry = this.m10 * ux + this.m11 * uy + this.m12 * uz;
        px = this.globeCx + this.globeR * rx;
        py = this.globeCy - this.globeR * ry;
      }

      let textW = this.labelWidthCache.get(label.name);
      if (textW === undefined) {
        textW = ctx.measureText(label.name).width;
        this.labelWidthCache.set(label.name, textW);
      }

      const boxW = textW + 12;
      const boxH = 18;
      const x1 = px + 8;
      const y1 = py - boxH / 2;
      const x2 = x1 + boxW;
      const y2 = y1 + boxH;

      if (x2 > this.width - 12 || y1 < 12 || y2 > this.height - 12) {
        continue;
      }

      let collides = false;
      for (let j = 0; j < this.placedBoxes.length; j++) {
        const b = this.placedBoxes[j];
        if (!(x2 + 6 < b.x1 || x1 - 6 > b.x2 || y2 + 4 < b.y1 || y1 - 4 > b.y2)) {
          collides = true;
          break;
        }
      }
      if (collides) {
        continue;
      }

      this.placedBoxes.push({ x1, y1, x2, y2 });
      drawn++;

      const alpha = p < 0.15 ? p / 0.15 : p > 0.7 ? (1 - p) / 0.3 : 1;

      roundedRectPath(ctx, x1, y1, boxW, boxH, 4);
      ctx.fillStyle = 'rgba(4, 12, 22, 0.76)';
      ctx.globalAlpha = alpha;
      ctx.fill();

      ctx.strokeStyle = label.color;
      ctx.globalAlpha = 0.35 * alpha;
      ctx.stroke();

      ctx.fillStyle = '#e2f5f8';
      ctx.globalAlpha = 0.9 * alpha;
      ctx.fillText(label.name, x1 + 6, py + 0.5);

      this.markDirty(x1, y1, x2, y2);
    }
    ctx.globalAlpha = 1;
  }

  private get2DCountryPoint(code: string, coords: [number, number]): [number, number] | null {
    let pt = this.proj2DCache.get(code);
    if (pt === undefined) {
      pt = this.proj2D(coords);
      this.proj2DCache.set(code, pt);
    }
    return pt;
  }

  private updateRotationMatrix(rot: [number, number, number]): void {
    const l = rot[0] * DEG2RAD;
    const p = rot[1] * DEG2RAD;
    const g = (rot[2] || 0) * DEG2RAD;
    const cl = Math.cos(l);
    const sl = Math.sin(l);
    const cp = Math.cos(p);
    const sp = Math.sin(p);
    const cg = Math.cos(g);
    const sg = Math.sin(g);

    this.m00 = cl * cg + sl * sp * sg;
    this.m01 = -cp * sg;
    this.m02 = sl * cg - cl * sp * sg;

    this.m10 = cl * sg - sl * sp * cg;
    this.m11 = cp * cg;
    this.m12 = sl * sg + cl * sp * cg;

    this.m20 = -sl * cp;
    this.m21 = -sp;
    this.m22 = cl * cp;
  }
}
