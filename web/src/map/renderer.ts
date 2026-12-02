import {
  geoDistance,
  geoGraticule10,
  geoInterpolate,
  geoNaturalEarth1,
  geoOrthographic,
  geoPath,
  geoRotation,
  type GeoPermissibleObjects,
  type GeoProjection,
} from 'd3-geo';
import { feature } from 'topojson-client';
import worldAtlas from 'visionscarto-world-atlas/world/50m.json';
import { ThreatScene, type ArcItem } from './arcs';
import type { MapControls } from './controls';

const DEG2RAD = Math.PI / 180;
const ARC_STEPS = 42;
const MAX_VISIBLE_LABELS = 5;

interface WorldFeature {
  type: 'Feature';
  id?: string | number;
  properties?: { name?: string };
  geometry: GeoPermissibleObjects;
}

interface ProjectedPoint {
  x: number;
  y: number;
  visible: boolean;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export class MapRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private scene: ThreatScene;
  private controls: MapControls;

  private width = 0;
  private height = 0;
  private dpr = 1;

  private allCollection: GeoPermissibleObjects;
  private land2DCollection: GeoPermissibleObjects;
  private graticule = geoGraticule10();
  private featureById = new Map<string, GeoPermissibleObjects>();

  private proj2D: GeoProjection = geoNaturalEarth1();
  private proj3D: GeoProjection = geoOrthographic().clipAngle(90);

  private resizeObserver: ResizeObserver;
  private rafId = 0;
  private lastFrameTime = performance.now();

  constructor(canvas: HTMLCanvasElement, scene: ThreatScene, controls: MapControls) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) {
      throw new Error('2D canvas context unavailable');
    }
    this.ctx = context;
    this.scene = scene;
    this.controls = controls;

    const topology = worldAtlas as unknown as Parameters<typeof feature>[0];
    const objects = (worldAtlas as unknown as { objects: { countries: Parameters<typeof feature>[1] } }).objects;
    const rawCountries = feature(topology, objects.countries) as unknown as {
      type: 'FeatureCollection';
      features: WorldFeature[];
    };

    const normId = (id: string | number | undefined): string => {
      if (id === undefined || id === null) {
        return '';
      }
      const s = String(id).trim();
      return /^\d+$/.test(s) ? s.padStart(3, '0') : s;
    };

    const features2D = rawCountries.features.filter((f) => normId(f.id) !== '010');
    this.allCollection = rawCountries as unknown as GeoPermissibleObjects;
    this.land2DCollection = {
      type: 'FeatureCollection',
      features: features2D,
    } as unknown as GeoPermissibleObjects;

    for (const f of rawCountries.features) {
      const id = normId(f.id);
      if (id !== '') {
        this.featureById.set(id, f as unknown as GeoPermissibleObjects);
      }
    }

    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
  }

  start(): void {
    this.lastFrameTime = performance.now();
    const loop = (now: number) => {
      const dtSec = Math.min(0.1, (now - this.lastFrameTime) / 1000);
      this.lastFrameTime = now;

      this.controls.tick(dtSec, now);
      this.scene.update(now);
      this.draw(now);

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  destroy(): void {
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);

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
    this.proj3D = geoOrthographic()
      .translate([this.width / 2, this.height / 2])
      .scale(radius)
      .clipAngle(90);
  }

  private draw(now: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Deep obsidian background
    const bgGrad = ctx.createRadialGradient(
      this.width * 0.5,
      this.height * 0.48,
      20,
      this.width * 0.5,
      this.height * 0.5,
      Math.max(this.width, this.height) * 0.72,
    );
    bgGrad.addColorStop(0, '#071422');
    bgGrad.addColorStop(1, '#03080f');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, this.width, this.height);

    if (this.controls.mode === '2d') {
      this.draw2DMap(ctx, now);
    } else {
      this.draw3DGlobe(ctx, now);
    }

    this.drawRipples(ctx, now);
    this.drawArcs(ctx, now);
    this.drawLabels(ctx, now);

    ctx.restore();
  }

  private draw2DMap(ctx: CanvasRenderingContext2D, now: number): void {
    const path = geoPath(this.proj2D, ctx);

    // Subtle graticule
    ctx.beginPath();
    path(this.graticule);
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.055)';
    ctx.lineWidth = 0.6;
    ctx.stroke();

    // Base landmasses
    ctx.beginPath();
    path(this.land2DCollection);
    ctx.fillStyle = '#0b1929';
    ctx.fill();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.22)';
    ctx.lineWidth = 0.75;
    ctx.stroke();

    this.drawFlashes(ctx, path, now);
  }

  private draw3DGlobe(ctx: CanvasRenderingContext2D, now: number): void {
    this.proj3D.rotate(this.controls.rotation);
    const path = geoPath(this.proj3D, ctx);
    const cx = this.width / 2;
    const cy = this.height / 2;
    const radius = this.proj3D.scale();

    // Outer atmospheric rim glow
    const halo = ctx.createRadialGradient(cx, cy, radius * 0.92, cx, cy, radius * 1.14);
    halo.addColorStop(0, 'rgba(34, 211, 238, 0.16)');
    halo.addColorStop(0.55, 'rgba(16, 185, 129, 0.06)');
    halo.addColorStop(1, 'rgba(3, 8, 15, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.14, 0, Math.PI * 2);
    ctx.fill();

    // Ocean sphere
    ctx.beginPath();
    path({ type: 'Sphere' });
    const oceanGrad = ctx.createRadialGradient(
      cx - radius * 0.25,
      cy - radius * 0.25,
      radius * 0.1,
      cx,
      cy,
      radius,
    );
    oceanGrad.addColorStop(0, '#091a2d');
    oceanGrad.addColorStop(1, '#040c16');
    ctx.fillStyle = oceanGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.28)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Graticule
    ctx.beginPath();
    path(this.graticule);
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.07)';
    ctx.lineWidth = 0.6;
    ctx.stroke();

    // Landmasses
    ctx.beginPath();
    path(this.allCollection);
    ctx.fillStyle = '#0c1d30';
    ctx.fill();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.25)';
    ctx.lineWidth = 0.75;
    ctx.stroke();

    this.drawFlashes(ctx, path, now);
  }

  private drawFlashes(
    ctx: CanvasRenderingContext2D,
    path: ReturnType<typeof geoPath>,
    now: number,
  ): void {
    for (const [id, flash] of this.scene.flashes.entries()) {
      if (this.controls.mode === '2d' && id === '010') {
        continue;
      }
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
      path(feat);
      ctx.fillStyle = hexToRgba(flash.color, 0.28 * intensity);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(flash.color, 0.75 * intensity);
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
  }

  private drawRipples(ctx: CanvasRenderingContext2D, now: number): void {
    for (const ripple of this.scene.ripples) {
      const pt = this.projectPoint(ripple.coords, 1);
      if (!pt.visible) {
        continue;
      }
      const p = (now - ripple.createdAt) / ripple.durationMs;
      if (p < 0 || p > 1) {
        continue;
      }

      if (ripple.kind === 'origin') {
        const radius = 2 + p * 10;
        const alpha = (1 - p) * 0.65;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(ripple.color, alpha);
        ctx.lineWidth = 1.2;
        ctx.stroke();
      } else {
        // Double concentric impact rings
        for (let ring = 0; ring < 2; ring++) {
          const rp = p - ring * 0.22;
          if (rp <= 0 || rp >= 1) {
            continue;
          }
          const radius = 3 + rp * 22;
          const alpha = (1 - rp) * (ring === 0 ? 0.85 : 0.55);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
          ctx.strokeStyle = hexToRgba(ripple.color, alpha);
          ctx.lineWidth = ring === 0 ? 1.6 : 1.1;
          ctx.stroke();
        }
      }
    }
  }

  private drawArcs(ctx: CanvasRenderingContext2D, now: number): void {
    for (const arc of this.scene.arcs) {
      if (arc.isDomestic) {
        this.drawDomesticPing(ctx, arc, now);
        continue;
      }
      if (this.controls.mode === '2d') {
        this.draw2DArc(ctx, arc, now);
      } else {
        this.draw3DArc(ctx, arc, now);
      }
    }
  }

  private drawDomesticPing(ctx: CanvasRenderingContext2D, arc: ArcItem, now: number): void {
    const center = this.projectPoint(arc.src.coords, 1);
    if (!center.visible) {
      return;
    }

    const age = now - arc.createdAt;
    const headT = Math.min(1, age / arc.flightMs);
    const fadeAlpha = age > arc.flightMs ? Math.max(0, 1 - (age - arc.flightMs) / arc.fadeMs) : 1;
    if (fadeAlpha <= 0) {
      return;
    }

    let sx: number;
    let sy: number;
    let cx: number;
    let cy: number;
    let ex: number;
    let ey: number;

    if (this.controls.mode === '2d') {
      const span = arc.domesticSpan * arc.domesticDir;
      sx = center.x - span;
      sy = center.y + 4;
      ex = center.x + span;
      ey = center.y + 4;
      cx = center.x;
      cy = center.y - arc.domesticArchHeight;
    } else {
      const lifted = this.projectPoint(arc.src.coords, 1.14);
      const nx = lifted.x - center.x;
      const ny = lifted.y - center.y;
      const nLen = Math.hypot(nx, ny);
      const span = arc.domesticSpan * 0.85 * arc.domesticDir;

      if (nLen > 4) {
        const tx = -ny / nLen;
        const ty = nx / nLen;
        sx = center.x - tx * span;
        sy = center.y - ty * span;
        ex = center.x + tx * span;
        ey = center.y + ty * span;
        cx = center.x + nx * 1.8;
        cy = center.y + ny * 1.8;
      } else {
        sx = center.x - span;
        sy = center.y;
        ex = center.x + span;
        ey = center.y;
        cx = center.x;
        cy = center.y - 34;
      }
    }

    const steps = 28;
    const points: Array<{ x: number; y: number; t: number }> = [];
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * headT;
      const u = 1 - t;
      points.push({
        x: u * u * sx + 2 * u * t * cx + t * t * ex,
        y: u * u * sy + 2 * u * t * cy + t * t * ey,
        t,
      });
    }

    const tailStart = Math.max(0, headT - 0.45);
    this.strokeSimpleTrail(ctx, points, 0, headT, hexToRgba(arc.color, 0.28 * fadeAlpha), 1.2);
    this.strokeSimpleTrail(ctx, points, tailStart, headT, hexToRgba(arc.color, 0.92 * fadeAlpha), 2.3);

    if (age <= arc.flightMs) {
      const head = points[points.length - 1];
      if (head) {
        this.drawGlowDot(ctx, head.x, head.y, arc.color, fadeAlpha);
      }
    }
  }

  private strokeSimpleTrail(
    ctx: CanvasRenderingContext2D,
    points: Array<{ x: number; y: number; t: number }>,
    minT: number,
    maxT: number,
    strokeStyle: string,
    lineWidth: number,
  ): void {
    ctx.beginPath();
    let penDown = false;
    for (const pt of points) {
      if (pt.t < minT || pt.t > maxT) {
        penDown = false;
        continue;
      }
      if (!penDown) {
        ctx.moveTo(pt.x, pt.y);
        penDown = true;
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  private draw2DArc(ctx: CanvasRenderingContext2D, arc: ArcItem, now: number): void {
    const age = now - arc.createdAt;
    const headT = Math.min(1, age / arc.flightMs);
    const fadeAlpha = age > arc.flightMs ? Math.max(0, 1 - (age - arc.flightMs) / arc.fadeMs) : 1;
    if (fadeAlpha <= 0) {
      return;
    }

    const interp = geoInterpolate(arc.src.coords, arc.dst.coords);
    const points: Array<{ x: number; y: number; t: number } | null> = [];

    for (let i = 0; i <= ARC_STEPS; i++) {
      const t = (i / ARC_STEPS) * headT;
      const coords = interp(t);
      const projected = this.proj2D(coords);
      if (!projected) {
        points.push(null);
        continue;
      }
      const lift = Math.sin(Math.PI * t) * 14;
      points.push({ x: projected[0], y: projected[1] - lift, t });
    }

    const tailStart = Math.max(0, headT - 0.36);

    // Faint full path from origin to head
    this.stroke2DSegments(ctx, points, 0, headT, hexToRgba(arc.color, 0.24 * fadeAlpha), 1.1);

    // Luminous comet trail
    this.stroke2DSegments(ctx, points, tailStart, headT, hexToRgba(arc.color, 0.88 * fadeAlpha), 2.2);

    // Glowing comet head while in flight
    if (age <= arc.flightMs) {
      const last = points[points.length - 1];
      if (last) {
        this.drawGlowDot(ctx, last.x, last.y, arc.color, fadeAlpha);
      }
    }
  }

  private stroke2DSegments(
    ctx: CanvasRenderingContext2D,
    points: Array<{ x: number; y: number; t: number } | null>,
    minT: number,
    maxT: number,
    strokeStyle: string,
    lineWidth: number,
  ): void {
    ctx.beginPath();
    let penDown = false;
    let prevX = 0;
    let prevY = 0;
    const jumpThreshold = this.width * 0.35;

    for (const pt of points) {
      if (!pt || pt.t < minT || pt.t > maxT) {
        penDown = false;
        continue;
      }
      if (!penDown || Math.hypot(pt.x - prevX, pt.y - prevY) > jumpThreshold) {
        ctx.moveTo(pt.x, pt.y);
        penDown = true;
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
      prevX = pt.x;
      prevY = pt.y;
    }

    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  private draw3DArc(ctx: CanvasRenderingContext2D, arc: ArcItem, now: number): void {
    const age = now - arc.createdAt;
    const headT = Math.min(1, age / arc.flightMs);
    const fadeAlpha = age > arc.flightMs ? Math.max(0, 1 - (age - arc.flightMs) / arc.fadeMs) : 1;
    if (fadeAlpha <= 0) {
      return;
    }

    const interp = geoInterpolate(arc.src.coords, arc.dst.coords);
    const angularDist = geoDistance(arc.src.coords, arc.dst.coords);
    const maxLift = Math.min(0.28, 0.05 + angularDist * 0.095);

    const points: Array<ProjectedPoint & { t: number }> = [];
    for (let i = 0; i <= ARC_STEPS; i++) {
      const t = (i / ARC_STEPS) * headT;
      const coords = interp(t);
      const altitude = 1 + Math.sin(Math.PI * t) * maxLift;
      const proj = this.projectPoint(coords, altitude);
      points.push({ ...proj, t });
    }

    const tailStart = Math.max(0, headT - 0.36);

    this.stroke3DSegments(ctx, points, 0, headT, hexToRgba(arc.color, 0.24 * fadeAlpha), 1.15);
    this.stroke3DSegments(ctx, points, tailStart, headT, hexToRgba(arc.color, 0.9 * fadeAlpha), 2.3);

    if (age <= arc.flightMs) {
      const head = points[points.length - 1];
      if (head && head.visible) {
        this.drawGlowDot(ctx, head.x, head.y, arc.color, fadeAlpha);
      }
    }
  }

  private stroke3DSegments(
    ctx: CanvasRenderingContext2D,
    points: Array<ProjectedPoint & { t: number }>,
    minT: number,
    maxT: number,
    strokeStyle: string,
    lineWidth: number,
  ): void {
    ctx.beginPath();
    let penDown = false;
    for (const pt of points) {
      if (!pt.visible || pt.t < minT || pt.t > maxT) {
        penDown = false;
        continue;
      }
      if (!penDown) {
        ctx.moveTo(pt.x, pt.y);
        penDown = true;
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  private drawGlowDot(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    color: string,
    alpha: number,
  ): void {
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(color, 0.25 * alpha);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(color, 0.65 * alpha);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, 1.9, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(236, 254, 255, ${alpha.toFixed(3)})`;
    ctx.fill();
  }

  private drawLabels(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.scene.labels.length === 0) {
      return;
    }

    ctx.font = '500 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';

    const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    let drawn = 0;

    // Render newest labels first so recent endpoints win screen space.
    for (let i = this.scene.labels.length - 1; i >= 0 && drawn < MAX_VISIBLE_LABELS; i--) {
      const label = this.scene.labels[i];
      const pt = this.projectPoint(label.coords, 1);
      if (!pt.visible) {
        continue;
      }

      const age = now - label.createdAt;
      const p = age / label.durationMs;
      if (p < 0 || p > 1) {
        continue;
      }
      const alpha = p < 0.15 ? p / 0.15 : p > 0.7 ? (1 - p) / 0.3 : 1;

      const text = label.name;
      const metrics = ctx.measureText(text);
      const boxW = metrics.width + 12;
      const boxH = 18;
      const x1 = pt.x + 8;
      const y1 = pt.y - boxH / 2;
      const x2 = x1 + boxW;
      const y2 = y1 + boxH;

      if (x2 > this.width - 12 || y1 < 12 || y2 > this.height - 12) {
        continue;
      }

      const collides = placedBoxes.some(
        (b) => !(x2 + 6 < b.x1 || x1 - 6 > b.x2 || y2 + 4 < b.y1 || y1 - 4 > b.y2),
      );
      if (collides) {
        continue;
      }

      placedBoxes.push({ x1, y1, x2, y2 });
      drawn += 1;

      ctx.fillStyle = `rgba(4, 12, 22, ${(0.65 * alpha).toFixed(3)})`;
      ctx.strokeStyle = hexToRgba(label.color, 0.35 * alpha);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.roundRect(x1, y1, boxW, boxH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = `rgba(226, 245, 248, ${(0.9 * alpha).toFixed(3)})`;
      ctx.fillText(text, x1 + 6, pt.y + 0.5);
    }
  }

  private projectPoint(coords: [number, number], altitude: number): ProjectedPoint {
    if (this.controls.mode === '2d') {
      const p = this.proj2D(coords);
      if (!p) {
        return { x: 0, y: 0, visible: false };
      }
      return { x: p[0], y: p[1], visible: true };
    }

    const rotated = geoRotation(this.proj3D.rotate())(coords);
    const lambda = rotated[0] * DEG2RAD;
    const phi = rotated[1] * DEG2RAD;
    const cosPhi = Math.cos(phi);
    const x3d = cosPhi * Math.sin(lambda);
    const y3d = Math.sin(phi);
    const z3d = cosPhi * Math.cos(lambda);

    const visible = z3d >= -0.02 || (altitude > 1 && Math.hypot(x3d, y3d) * altitude >= 0.995);
    const [cx, cy] = this.proj3D.translate();
    const r = this.proj3D.scale();

    return {
      x: cx + r * altitude * x3d,
      y: cy - r * altitude * y3d,
      visible,
    };
  }
}
