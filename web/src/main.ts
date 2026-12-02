import './styles.css';
import { getCountryMeta } from './data/countries';
import { ThreatScene, type AttackKind } from './map/arcs';
import { MapControls, type MapMode } from './map/controls';
import { MapRenderer } from './map/renderer';
import { HudController } from './ui/hud';

const RED_STORAGE_KEY = 'threat-map:red-fallback';

interface StreamPayload {
  s: string;
  d: string;
  k?: string;
  f?: boolean;
}

function loadStoredRedPreference(): boolean {
  try {
    const saved = window.localStorage.getItem(RED_STORAGE_KEY);
    if (saved === '0') {
      return false;
    }
    if (saved === '1') {
      return true;
    }
  } catch {
    // Ignore storage errors in restricted kiosk environments.
  }
  return true;
}

function saveRedPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(RED_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors in restricted kiosk environments.
  }
}

function parseQueryFlags(): {
  mode: MapMode;
  ticker: boolean;
  legend: boolean;
  redFallback: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const mode: MapMode = params.get('mode')?.toLowerCase() === '3d' ? '3d' : '2d';
  const ticker = params.get('ticker') !== '0';
  const legend = params.get('key') !== '0';

  const redParam = params.get('red');
  const redFallback =
    redParam === '0' ? false : redParam === '1' ? true : loadStoredRedPreference();

  return { mode, ticker, legend, redFallback };
}

function boot(): void {
  const canvas = document.getElementById('map-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('Missing #map-canvas element');
  }

  const { mode, ticker, legend, redFallback: initialRed } = parseQueryFlags();
  let redFallback = initialRed;

  const scene = new ThreatScene();
  const controls = new MapControls(canvas, mode);
  const hud = new HudController(
    mode,
    ticker,
    legend,
    redFallback,
    (nextMode) => {
      controls.setMode(nextMode, canvas);
      hud.setMode(nextMode);
    },
    () => {
      redFallback = !redFallback;
      saveRedPreference(redFallback);
      hud.setRedFallback(redFallback);
    },
  );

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

    hud.setStatus(backoffMs > 1000 ? 'reconnecting' : 'connecting');
    eventSource = new EventSource('/api/stream');

    eventSource.onopen = () => {
      backoffMs = 1000;
      hud.setStatus('live');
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
      const colour = scene.addEvent(
        src,
        dst,
        performance.now(),
        kind,
        Boolean(parsed.f),
        redFallback,
      );
      hud.pushTicker(src.name, dst.name, colour);
    };

    eventSource.onerror = () => {
      eventSource?.close();
      eventSource = null;
      hud.setStatus('reconnecting');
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
