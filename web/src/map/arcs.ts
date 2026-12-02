import type { CountryMeta } from '../data/countries';

export type AttackKind = 'l3' | 'l7';

export const COLOR_L3 = '#22d3ee'; // electric cyan — L3/L4 Network DDoS
export const COLOR_L7 = '#10b981'; // emerald — L7 App / HTTP
export const COLOR_FALLBACK = '#ef4444'; // signal red — Fallback

const MAX_ARCS = 60;
const MAX_RIPPLES = 70;
const MAX_LABELS = 10;

export interface ArcItem {
  src: CountryMeta;
  dst: CountryMeta;
  kind: AttackKind;
  isFallback: boolean;
  color: string;
  createdAt: number;
  flightMs: number;
  fadeMs: number;
  impacted: boolean;
  isDomestic: boolean;
  domesticDir: number;
  domesticWidth: number;
  domesticHeight: number;
}

export interface RippleItem {
  coords: [number, number];
  color: string;
  createdAt: number;
  durationMs: number;
  kind: 'origin' | 'impact';
}

export interface LabelItem {
  code: string;
  name: string;
  coords: [number, number];
  color: string;
  createdAt: number;
  durationMs: number;
}

export interface CountryFlash {
  color: string;
  createdAt: number;
  durationMs: number;
}

export class ThreatScene {
  arcs: ArcItem[] = [];
  ripples: RippleItem[] = [];
  labels: LabelItem[] = [];
  flashes: Map<string, CountryFlash> = new Map();

  addEvent(
    src: CountryMeta,
    dst: CountryMeta,
    now: number,
    kind: AttackKind = 'l3',
    isFallback = false,
    highlightFallback = true,
  ): string {
    const color =
      isFallback && highlightFallback
        ? COLOR_FALLBACK
        : kind === 'l7'
          ? COLOR_L7
          : COLOR_L3;

    const isDomestic = src.code === dst.code;
    const flightMs = isDomestic ? 850 + Math.random() * 250 : 1150 + Math.random() * 400;

    if (this.arcs.length >= MAX_ARCS) {
      this.arcs.shift();
    }

    this.arcs.push({
      src,
      dst,
      kind,
      isFallback,
      color,
      createdAt: now,
      flightMs,
      fadeMs: 600,
      impacted: false,
      isDomestic,
      domesticDir: Math.random() < 0.5 ? -1 : 1,
      domesticWidth: 30 + Math.random() * 8,
      domesticHeight: 44 + Math.random() * 12,
    });

    this.pushRipple({
      coords: src.coords,
      color,
      createdAt: now,
      durationMs: 650,
      kind: 'origin',
    });

    this.upsertLabel(src, color, now);
    if (!isDomestic) {
      this.upsertLabel(dst, color, now);
    }

    return color;
  }

  update(now: number): void {
    for (const arc of this.arcs) {
      if (!arc.impacted && now - arc.createdAt >= arc.flightMs) {
        arc.impacted = true;
        this.pushRipple({
          coords: arc.dst.coords,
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

    this.arcs = this.arcs.filter((a) => now - a.createdAt <= a.flightMs + a.fadeMs);
    this.ripples = this.ripples.filter((r) => now - r.createdAt <= r.durationMs);
    this.labels = this.labels.filter((l) => now - l.createdAt <= l.durationMs);

    for (const [id, flash] of this.flashes.entries()) {
      if (now - flash.createdAt > flash.durationMs) {
        this.flashes.delete(id);
      }
    }
  }

  private pushRipple(r: RippleItem): void {
    if (this.ripples.length >= MAX_RIPPLES) {
      this.ripples.shift();
    }
    this.ripples.push(r);
  }

  private upsertLabel(country: CountryMeta, color: string, now: number): void {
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
      color,
      createdAt: now,
      durationMs: 2200,
    });
  }
}
