import './styles.css';
import { getCountryMeta } from './data/countries';
import {
  COLOR_XMAS_L3,
  COLOR_XMAS_L7,
  ThreatScene,
  type AttackKind,
} from './map/arcs';
import { MapControls, type MapMode } from './map/controls';
import { MapRenderer, type PerfMode, type RenderStats } from './map/renderer';
import { HudController } from './ui/hud';

const AUTO_CYCLE_KEY = 'threat-map:auto-cycle';
const DEFAULT_CYCLE_MS = 30_000;
const MIN_CYCLE_SEC = 5;

interface StreamPayload {
  s: string;
  d: string;
  k?: string;
}

interface StatusPayload {
  source: string;
  polled_at?: string;
}

const STATUS_POLL_MS = 60_000;

function isChristmasSeason(now = new Date()): boolean {
  return now.getMonth() === 11 && now.getDate() >= 1 && now.getDate() <= 25;
}

function loadStoredAutoCycle(): boolean {
  try {
    const saved = window.localStorage.getItem(AUTO_CYCLE_KEY);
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

function saveAutoCycle(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_CYCLE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors in restricted kiosk environments.
  }
}

function parseQueryFlags(): {
  mode: MapMode;
  ticker: boolean;
  legend: boolean;
  autoCycle: boolean;
  cycleMs: number;
  perfMode: PerfMode;
  maxFps?: number;
  stats: boolean;
  xmas: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const mode: MapMode = params.get('mode')?.toLowerCase() === '3d' ? '3d' : '2d';
  const ticker = params.get('ticker') !== '0';
  const legend = params.get('key') !== '0';
  const stats = params.get('stats') === '1';
  const xmasParam = params.get('xmas');
  const xmas = xmasParam === '1' ? true : xmasParam === '0' ? false : isChristmasSeason();

  const perfParam = params.get('perf')?.toLowerCase();
  const perfMode: PerfMode =
    perfParam === 'high' || perfParam === 'low' || perfParam === 'auto' ? perfParam : 'auto';

  let maxFps: number | undefined;
  const fpsParam = params.get('fps');
  if (fpsParam !== null) {
    const parsedFps = Number(fpsParam);
    if (Number.isFinite(parsedFps) && parsedFps > 0) {
      maxFps = Math.max(10, Math.min(60, Math.round(parsedFps)));
    }
  }

  let autoCycle = loadStoredAutoCycle();
  let cycleMs = DEFAULT_CYCLE_MS;
  const cycleParam = params.get('cycle');
  if (cycleParam !== null) {
    if (cycleParam === '0') {
      autoCycle = false;
    } else {
      const parsedSec = Number(cycleParam);
      if (Number.isFinite(parsedSec) && parsedSec > 0) {
        autoCycle = true;
        cycleMs = Math.max(MIN_CYCLE_SEC, parsedSec) * 1000;
      }
    }
  }

  return { mode, ticker, legend, autoCycle, cycleMs, perfMode, maxFps, stats, xmas };
}

function boot(): void {
  const canvas = document.getElementById('map-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('Missing #map-canvas element');
  }

  const {
    mode,
    ticker,
    legend,
    autoCycle: initialAuto,
    cycleMs,
    perfMode,
    maxFps,
    stats,
    xmas,
  } = parseQueryFlags();
  let autoCycle = initialAuto;
  let cycleTimer: number | null = null;
  let fadeTimer: number | null = null;

  if (xmas) {
    document.body.classList.add('theme-xmas');
  }

  const scene = new ThreatScene(
    xmas ? { l3: COLOR_XMAS_L3, l7: COLOR_XMAS_L7 } : undefined,
  );
  const controls = new MapControls(canvas, mode);

  const scheduleCycle = (delayMs = cycleMs) => {
    if (cycleTimer !== null) {
      window.clearTimeout(cycleTimer);
      cycleTimer = null;
    }
    if (!autoCycle) {
      return;
    }
    cycleTimer = window.setTimeout(() => {
      if (!autoCycle) {
        return;
      }
      if (document.hidden || controls.isRecentlyInteracted(performance.now())) {
        scheduleCycle(3000);
        return;
      }
      const nextMode: MapMode = controls.mode === '2d' ? '3d' : '2d';
      switchMode(nextMode, true);
      scheduleCycle(cycleMs);
    }, delayMs);
  };

  const hud = new HudController(
    mode,
    ticker,
    legend,
    autoCycle,
    (nextMode) => {
      switchMode(nextMode, false);
      scheduleCycle(cycleMs);
    },
    () => {
      autoCycle = !autoCycle;
      saveAutoCycle(autoCycle);
      hud.setAutoCycle(autoCycle);
      scheduleCycle(cycleMs);
    },
  );

  const switchMode = (nextMode: MapMode, smooth: boolean) => {
    if (fadeTimer !== null) {
      window.clearTimeout(fadeTimer);
      fadeTimer = null;
      canvas.classList.remove('is-switching');
    }
    if (!smooth) {
      controls.setMode(nextMode, canvas);
      hud.setMode(nextMode);
      return;
    }
    canvas.classList.add('is-switching');
    fadeTimer = window.setTimeout(() => {
      fadeTimer = null;
      controls.setMode(nextMode, canvas);
      hud.setMode(nextMode);
      requestAnimationFrame(() => {
        canvas.classList.remove('is-switching');
      });
    }, 160);
  };

  const statsEl = document.getElementById('stats');
  let onStats: ((s: RenderStats) => void) | undefined;
  if (stats && statsEl) {
    statsEl.classList.remove('hidden');
    onStats = (s) => {
      statsEl.textContent = `${s.fps} FPS · ${s.drawMs.toFixed(1)} ms · T${s.tier} (${s.globe}) · ${s.pixelW}×${s.pixelH} · ${s.dirtyPct}% dirty`;
    };
  }

  const renderer = new MapRenderer(canvas, scene, controls, { perfMode, maxFps, xmas, onStats });
  renderer.start();
  scheduleCycle(cycleMs);

  const fetchFeedStatus = () => {
    fetch('/api/status', { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<StatusPayload>) : null))
      .then((data) => {
        if (data && typeof data.source === 'string') {
          hud.setFeedStatus(data.source, data.polled_at);
        }
      })
      .catch(() => {
        // Ignore transient status fetch errors.
      });
  };

  fetchFeedStatus();
  const statusTimer = window.setInterval(() => {
    if (!document.hidden) {
      fetchFeedStatus();
    }
  }, STATUS_POLL_MS);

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
      fetchFeedStatus();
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
      scene.addEvent(src, dst, performance.now(), kind);
      hud.pushTicker(src.name, dst.name, kind);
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
    if (!document.hidden) {
      fetchFeedStatus();
      if (!eventSource && reconnectTimer === null) {
        connect();
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    window.clearInterval(statusTimer);
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    eventSource?.close();
    eventSource = null;
  });

  connect();
}

boot();
