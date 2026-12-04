import type { CountryMeta } from '../data/countries';

export type AttackKind = 'l3' | 'l7';

export const COLOR_L3 = '#22d3ee'; // electric cyan — L3/L4 Network DDoS
export const COLOR_L7 = '#10b981'; // emerald — L7 App / HTTP
export const COLOR_XMAS_L3 = '#ef4444'; // festive red — L3/L4 Network DDoS
export const COLOR_XMAS_L7 = '#22c55e'; // festive green — L7 App / HTTP

export interface ThreatPalette {
  l3: string;
  l7: string;
}

export const ARC_STEPS = 20;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const DEFAULT_MAX_ARCS = 40;
const DEFAULT_MAX_RIPPLES = 48;
const MAX_LABELS = 10;

/** Convert [lon, lat] in degrees into a unit sphere vector (x, y, z). */
export function lonLatToUnit(coords: [number, number]): [number, number, number] {
  const lambda = coords[0] * DEG2RAD;
  const phi = coords[1] * DEG2RAD;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.sin(lambda), Math.sin(phi), cosPhi * Math.cos(lambda)];
}

export interface ArcItem {
  src: CountryMeta;
  dst: CountryMeta;
  kind: AttackKind;
  color: string;
  createdAt: number;
  flightMs: number;
  fadeMs: number;
  impacted: boolean;
  isDomestic: boolean;
  domesticDir: number;
  domesticWidth: number;
  domesticHeight: number;
  srcUnit: [number, number, number];
  arc3D: Float32Array | null;
  arcLonLat: Float32Array | null;
  points2D: Float32Array | null;
  points2DVersion: number;
}

export interface RippleItem {
  code: string;
  coords: [number, number];
  unit: [number, number, number];
  color: string;
  createdAt: number;
  durationMs: number;
  kind: 'origin' | 'impact';
}

export interface LabelItem {
  code: string;
  name: string;
  coords: [number, number];
  unit: [number, number, number];
  color: string;
  createdAt: number;
  durationMs: number;
}

export interface CountryFlash {
  color: string;
  createdAt: number;
  durationMs: number;
}

/** Precompute unit-sphere lifted 3D samples and un-lifted lon/lat samples for a great-circle arc. */
function precomputeArcGeometry(
  u0: [number, number, number],
  u1: [number, number, number],
): { arc3D: Float32Array; arcLonLat: Float32Array } {
  const sampleCount = ARC_STEPS + 1;
  const arc3D = new Float32Array(sampleCount * 3);
  const arcLonLat = new Float32Array(sampleCount * 2);

  const [u0x, u0y, u0z] = u0;
  const [u1x, u1y, u1z] = u1;

  const dot = Math.max(-1, Math.min(1, u0x * u1x + u0y * u1y + u0z * u1z));
  const omega = Math.acos(dot);
  const maxLift = Math.min(0.28, 0.05 + omega * 0.095);

  const isNearZero = omega < 1e-4;
  const isAntipodal = omega > Math.PI - 1e-3;
  const sinOmega = !isNearZero && !isAntipodal ? Math.sin(omega) : 1;

  // Choose an arbitrary orthogonal unit axis when source and destination are antipodal.
  let ox = 0;
  let oy = 0;
  let oz = 0;
  if (isAntipodal) {
    const ax = Math.abs(u0y) < 0.9 ? 0 : 1;
    const ay = Math.abs(u0y) < 0.9 ? 1 : 0;
    const az = 0;
    const cx = u0y * az - u0z * ay;
    const cy = u0z * ax - u0x * az;
    const cz = u0x * ay - u0y * ax;
    const len = Math.hypot(cx, cy, cz) || 1;
    ox = cx / len;
    oy = cy / len;
    oz = cz / len;
  }

  for (let i = 0; i <= ARC_STEPS; i++) {
    const t = i / ARC_STEPS;
    let vx: number;
    let vy: number;
    let vz: number;

    if (isNearZero) {
      const lx = u0x + (u1x - u0x) * t;
      const ly = u0y + (u1y - u0y) * t;
      const lz = u0z + (u1z - u0z) * t;
      const len = Math.hypot(lx, ly, lz) || 1;
      vx = lx / len;
      vy = ly / len;
      vz = lz / len;
    } else if (isAntipodal) {
      const angle = omega * t;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      vx = u0x * c + ox * s;
      vy = u0y * c + oy * s;
      vz = u0z * c + oz * s;
    } else {
      const s0 = Math.sin((1 - t) * omega) / sinOmega;
      const s1 = Math.sin(t * omega) / sinOmega;
      vx = s0 * u0x + s1 * u1x;
      vy = s0 * u0y + s1 * u1y;
      vz = s0 * u0z + s1 * u1z;
    }

    const altitude = 1 + Math.sin(Math.PI * t) * maxLift;
    const i3 = i * 3;
    arc3D[i3] = vx * altitude;
    arc3D[i3 + 1] = vy * altitude;
    arc3D[i3 + 2] = vz * altitude;

    const i2 = i * 2;
    arcLonLat[i2] = Math.atan2(vx, vz) * RAD2DEG;
    arcLonLat[i2 + 1] = Math.asin(Math.max(-1, Math.min(1, vy))) * RAD2DEG;
  }

  return { arc3D, arcLonLat };
}

export class ThreatScene {
  arcs: ArcItem[] = [];
  ripples: RippleItem[] = [];
  labels: LabelItem[] = [];
  flashes: Map<string, CountryFlash> = new Map();

  private maxArcs = DEFAULT_MAX_ARCS;
  private maxRipples = DEFAULT_MAX_RIPPLES;
  private palette: ThreatPalette;

  constructor(palette: ThreatPalette = { l3: COLOR_L3, l7: COLOR_L7 }) {
    this.palette = palette;
  }

  setLimits(maxArcs: number, maxRipples: number): void {
    this.maxArcs = Math.max(1, maxArcs);
    this.maxRipples = Math.max(1, maxRipples);
    if (this.arcs.length > this.maxArcs) {
      this.arcs.splice(0, this.arcs.length - this.maxArcs);
    }
    if (this.ripples.length > this.maxRipples) {
      this.ripples.splice(0, this.ripples.length - this.maxRipples);
    }
  }

  addEvent(src: CountryMeta, dst: CountryMeta, now: number, kind: AttackKind = 'l3'): string {
    const color = kind === 'l7' ? this.palette.l7 : this.palette.l3;

    const isDomestic = src.code === dst.code;
    const flightMs = isDomestic ? 850 + Math.random() * 250 : 1150 + Math.random() * 400;

    if (this.arcs.length >= this.maxArcs) {
      this.arcs.shift();
    }

    const srcUnit = lonLatToUnit(src.coords);
    let arc3D: Float32Array | null = null;
    let arcLonLat: Float32Array | null = null;
    if (!isDomestic) {
      const dstUnit = lonLatToUnit(dst.coords);
      const geom = precomputeArcGeometry(srcUnit, dstUnit);
      arc3D = geom.arc3D;
      arcLonLat = geom.arcLonLat;
    }

    this.arcs.push({
      src,
      dst,
      kind,
      color,
      createdAt: now,
      flightMs,
      fadeMs: 600,
      impacted: false,
      isDomestic,
      domesticDir: Math.random() < 0.5 ? -1 : 1,
      domesticWidth: 30 + Math.random() * 8,
      domesticHeight: 44 + Math.random() * 12,
      srcUnit,
      arc3D,
      arcLonLat,
      points2D: null,
      points2DVersion: -1,
    });

    this.pushRipple({
      code: src.code,
      coords: src.coords,
      unit: srcUnit,
      color,
      createdAt: now,
      durationMs: 650,
      kind: 'origin',
    });

    this.upsertLabel(src, srcUnit, color, now);
    if (!isDomestic) {
      this.upsertLabel(dst, lonLatToUnit(dst.coords), color, now);
    }

    return color;
  }

  update(now: number): void {
    for (let i = 0; i < this.arcs.length; i++) {
      const arc = this.arcs[i];
      if (!arc.impacted && now - arc.createdAt >= arc.flightMs) {
        arc.impacted = true;
        this.pushRipple({
          code: arc.dst.code,
          coords: arc.dst.coords,
          unit: lonLatToUnit(arc.dst.coords),
          color: arc.color,
          createdAt: now,
          durationMs: 1100,
          kind: 'impact',
        });
        if (arc.dst.numericId) {
          this.flashes.set(arc.dst.numericId, {
            color: arc.color,
            createdAt: now,
            durationMs: 900,
          });
        }
      }
    }

    // Compact active arrays in place to avoid per-frame allocations.
    let w = 0;
    for (let i = 0; i < this.arcs.length; i++) {
      const a = this.arcs[i];
      if (now - a.createdAt <= a.flightMs + a.fadeMs) {
        this.arcs[w++] = a;
      }
    }
    this.arcs.length = w;

    w = 0;
    for (let i = 0; i < this.ripples.length; i++) {
      const r = this.ripples[i];
      if (now - r.createdAt <= r.durationMs) {
        this.ripples[w++] = r;
      }
    }
    this.ripples.length = w;

    w = 0;
    for (let i = 0; i < this.labels.length; i++) {
      const l = this.labels[i];
      if (now - l.createdAt <= l.durationMs) {
        this.labels[w++] = l;
      }
    }
    this.labels.length = w;

    for (const [id, flash] of this.flashes.entries()) {
      if (now - flash.createdAt > flash.durationMs) {
        this.flashes.delete(id);
      }
    }
  }

  private pushRipple(r: RippleItem): void {
    if (this.ripples.length >= this.maxRipples) {
      this.ripples.shift();
    }
    this.ripples.push(r);
  }

  private upsertLabel(
    country: CountryMeta,
    unit: [number, number, number],
    color: string,
    now: number,
  ): void {
    const existing = this.labels.find((l) => l.code === country.code);
    if (existing) {
      existing.createdAt = now;
      existing.color = color;
      return;
    }
    if (this.labels.length >= MAX_LABELS) {
      this.labels.shift();
    }
    this.labels.push({
      code: country.code,
      name: country.name,
      coords: country.coords,
      unit,
      color,
      createdAt: now,
      durationMs: 2200,
    });
  }
}
