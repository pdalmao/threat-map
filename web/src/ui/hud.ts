import type { AttackKind } from '../map/arcs';
import type { MapMode } from '../map/controls';

const MAX_TICKER_ITEMS = 6;
const TICKER_THROTTLE_MS = 200;

interface TickerSlot {
  li: HTMLLIElement;
  dot: HTMLSpanElement;
  srcSpan: HTMLSpanElement;
  dstSpan: HTMLSpanElement;
}

interface TickerEntry {
  srcName: string;
  dstName: string;
  kind: AttackKind;
}

export class HudController {
  private btn2D: HTMLButtonElement;
  private btn3D: HTMLButtonElement;
  private btnAuto: HTMLButtonElement;
  private tickerBox: HTMLElement;
  private tickerList: HTMLElement;
  private legendBox: HTMLElement;
  private legendPolled: HTMLElement;
  private tickerEnabled: boolean;

  private slots: TickerSlot[] = [];
  private entries: TickerEntry[] = [];
  private lastFlushAt = 0;
  private flushTimer: number | null = null;

  constructor(
    initialMode: MapMode,
    tickerEnabled: boolean,
    legendEnabled: boolean,
    initialAutoCycle: boolean,
    onModeSelect: (mode: MapMode) => void,
    onAutoToggle: () => void,
  ) {
    this.btn2D = mustElement('btn-2d') as HTMLButtonElement;
    this.btn3D = mustElement('btn-3d') as HTMLButtonElement;
    this.btnAuto = mustElement('btn-auto') as HTMLButtonElement;
    this.tickerBox = mustElement('ticker');
    this.tickerList = mustElement('ticker-list');
    this.legendBox = mustElement('legend');
    this.legendPolled = mustElement('legend-polled');
    this.tickerEnabled = tickerEnabled;

    if (!this.tickerEnabled) {
      this.tickerBox.classList.add('hidden');
    } else {
      this.initTickerPool();
    }
    if (!legendEnabled) {
      this.legendBox.classList.add('hidden');
    }

    this.setMode(initialMode);
    this.setAutoCycle(initialAutoCycle);

    this.btn2D.addEventListener('click', () => onModeSelect('2d'));
    this.btn3D.addEventListener('click', () => onModeSelect('3d'));
    this.btnAuto.addEventListener('click', () => onAutoToggle());
  }

  setMode(mode: MapMode): void {
    const is2D = mode === '2d';
    this.btn2D.classList.toggle('active', is2D);
    this.btn3D.classList.toggle('active', !is2D);
    this.btn2D.setAttribute('aria-pressed', String(is2D));
    this.btn3D.setAttribute('aria-pressed', String(!is2D));
  }

  setAutoCycle(enabled: boolean): void {
    this.btnAuto.classList.toggle('active', enabled);
    this.btnAuto.setAttribute('aria-pressed', String(enabled));
  }

  setFeedStatus(source: string, polledAt?: string): void {
    let timeText = '';
    if (polledAt) {
      const d = new Date(polledAt);
      if (!Number.isNaN(d.getTime())) {
        timeText = d.toLocaleTimeString('en-GB', { hour12: false });
      }
    }

    if (source === 'radar' && timeText) {
      this.legendPolled.textContent = `Feed polled at ${timeText}`;
    } else if (timeText) {
      this.legendPolled.textContent = `Fallback · last polled ${timeText}`;
    } else {
      this.legendPolled.textContent = 'Using fallback pool';
    }
  }

  pushTicker(srcName: string, dstName: string, kind: AttackKind): void {
    if (!this.tickerEnabled) {
      return;
    }

    this.entries.unshift({ srcName, dstName, kind });
    if (this.entries.length > MAX_TICKER_ITEMS) {
      this.entries.length = MAX_TICKER_ITEMS;
    }

    const now = performance.now();
    const elapsed = now - this.lastFlushAt;
    if (elapsed >= TICKER_THROTTLE_MS && this.flushTimer === null) {
      this.flush();
    } else if (this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => {
        this.flushTimer = null;
        this.flush();
      }, Math.max(0, TICKER_THROTTLE_MS - elapsed));
    }
  }

  /** Pre-allocate fixed ticker slots once to avoid per-event DOM churn. */
  private initTickerPool(): void {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < MAX_TICKER_ITEMS; i++) {
      const li = document.createElement('li');
      li.className = 'ticker-item';
      li.style.display = 'none';

      const dot = document.createElement('span');
      dot.className = 'ticker-dot ticker-dot-l3';

      const srcSpan = document.createElement('span');
      srcSpan.className = 'ticker-src';

      const arrow = document.createElement('span');
      arrow.className = 'ticker-arrow';
      arrow.textContent = '→';

      const dstSpan = document.createElement('span');
      dstSpan.className = 'ticker-dst';

      li.append(dot, srcSpan, arrow, dstSpan);
      frag.appendChild(li);
      this.slots.push({ li, dot, srcSpan, dstSpan });
    }
    this.tickerList.appendChild(frag);
  }

  private flush(): void {
    this.lastFlushAt = performance.now();
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const entry = this.entries[i];
      if (!entry) {
        slot.li.style.display = 'none';
        continue;
      }
      slot.dot.className = entry.kind === 'l7' ? 'ticker-dot ticker-dot-l7' : 'ticker-dot ticker-dot-l3';
      slot.srcSpan.textContent = entry.srcName;
      slot.dstSpan.textContent = entry.dstName;
      slot.li.style.display = '';
    }
  }
}

function mustElement(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el;
}
