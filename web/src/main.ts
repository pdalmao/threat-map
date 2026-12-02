import './styles.css';
import { getCountryMeta } from './data/countries';
import { ThreatScene, type AttackKind } from './map/arcs';
import { MapControls, type MapMode } from './map/controls';
import { MapRenderer } from './map/renderer';
import { HudController } from './ui/hud';

interface StreamPayload {
  s: string;
  d: string;
  k?: string;
}

function parseQueryFlags(): {
  mode: MapMode;
  ticker: boolean;
  legend: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const mode: MapMode = params.get('mode')?.toLowerCase() === '3d' ? '3d' : '2d';
  const ticker = params.get('ticker') !== '0';
  const legend = params.get('key') !== '0';
  return { mode, ticker, legend };
}

function boot(): void {
  const canvas = document.getElementById('map-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('Missing #map-canvas element');
  }

  const { mode, ticker, legend } = parseQueryFlags();
  const scene = new ThreatScene();
  const controls = new MapControls(canvas, mode);
  const hud = new HudController(mode, ticker, legend, (nextMode) => {
    controls.setMode(nextMode, canvas);
    hud.setMode(nextMode);
  });

  const renderer = new MapRenderer(canvas, scene, controls);
  renderer.start();

  let eventSource: EventSource | null = null;
  let reconnectTimer: number | null = null;
  let backoffMs = 1000;

  const connect = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    eventSource = new EventSource('/api/stream');

    eventSource.onopen = () => {
      backoffMs = 1000;
    };

    eventSource.onmessage = (msg) => {
      if (document.hidden) {
        return;
      }
      let parsed: StreamPayload;
      try {
        parsed = JSON.parse(msg.data) as StreamPayload;
      } catch {
        return;
      }
      if (!parsed.s || !parsed.d) {
        return;
      }
      const src = getCountryMeta(parsed.s);
      const dst = getCountryMeta(parsed.d);
      if (!src || !dst) {
        return;
      }
      const kind: AttackKind = parsed.k === 'l7' ? 'l7' : 'l3';
      const colour = scene.addEvent(src, dst, performance.now(), kind);
      hud.pushTicker(src.name, dst.name, colour);
    };

    eventSource.onerror = () => {
      eventSource?.close();
      eventSource = null;
      const delay = backoffMs;
      backoffMs = Math.min(30000, backoffMs * 2);
      reconnectTimer = window.setTimeout(connect, delay);
    };
  };

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !eventSource && reconnectTimer === null) {
      connect();
    }
  });

  connect();
}

boot();
