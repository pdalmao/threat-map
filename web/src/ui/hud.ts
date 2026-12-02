import type { MapMode } from '../map/controls';

export type StreamStatus = 'connecting' | 'live' | 'reconnecting';

const MAX_TICKER_ITEMS = 6;

export class HudController {
  private statusDot: HTMLElement;
  private btn2D: HTMLButtonElement;
  private btn3D: HTMLButtonElement;
  private btnRed: HTMLButtonElement;
  private tickerBox: HTMLElement;
  private tickerList: HTMLElement;
  private legendBox: HTMLElement;
  private legendFallbackItem: HTMLElement;
  private tickerEnabled: boolean;

  constructor(
    initialMode: MapMode,
    tickerEnabled: boolean,
    legendEnabled: boolean,
    initialRedFallback: boolean,
    onModeSelect: (mode: MapMode) => void,
    onRedToggle: () => void,
  ) {
    this.statusDot = mustElement('status-dot');
    this.btn2D = mustElement('btn-2d') as HTMLButtonElement;
    this.btn3D = mustElement('btn-3d') as HTMLButtonElement;
    this.btnRed = mustElement('btn-red') as HTMLButtonElement;
    this.tickerBox = mustElement('ticker');
    this.tickerList = mustElement('ticker-list');
    this.legendBox = mustElement('legend');
    this.legendFallbackItem = mustElement('legend-fallback');
    this.tickerEnabled = tickerEnabled;

    if (!this.tickerEnabled) {
      this.tickerBox.classList.add('hidden');
    }
    if (!legendEnabled) {
      this.legendBox.classList.add('hidden');
    }

    this.setMode(initialMode);
    this.setRedFallback(initialRedFallback);

    this.btn2D.addEventListener('click', () => onModeSelect('2d'));
    this.btn3D.addEventListener('click', () => onModeSelect('3d'));
    this.btnRed.addEventListener('click', () => onRedToggle());
  }

  setStatus(status: StreamStatus): void {
    this.statusDot.classList.remove('status-connecting', 'status-live', 'status-reconnecting');
    this.statusDot.classList.add(`status-${status}`);
  }

  setMode(mode: MapMode): void {
    const is2D = mode === '2d';
    this.btn2D.classList.toggle('active', is2D);
    this.btn3D.classList.toggle('active', !is2D);
    this.btn2D.setAttribute('aria-pressed', String(is2D));
    this.btn3D.setAttribute('aria-pressed', String(!is2D));
  }

  setRedFallback(enabled: boolean): void {
    this.btnRed.classList.toggle('active', enabled);
    this.btnRed.setAttribute('aria-pressed', String(enabled));
    this.legendFallbackItem.classList.toggle('hidden', !enabled);
  }

  pushTicker(srcName: string, dstName: string, color: string): void {
    if (!this.tickerEnabled) {
      return;
    }

    const li = document.createElement('li');
    li.className = 'ticker-item';

    const dot = document.createElement('span');
    dot.className = 'ticker-dot';
    dot.style.backgroundColor = color;
    dot.style.boxShadow = `0 0 6px ${color}`;

    const srcSpan = document.createElement('span');
    srcSpan.className = 'ticker-src';
    srcSpan.textContent = srcName;

    const arrow = document.createElement('span');
    arrow.className = 'ticker-arrow';
    arrow.textContent = '→';

    const dstSpan = document.createElement('span');
    dstSpan.className = 'ticker-dst';
    dstSpan.textContent = dstName;

    li.append(dot, srcSpan, arrow, dstSpan);
    this.tickerList.prepend(li);

    while (this.tickerList.children.length > MAX_TICKER_ITEMS) {
      this.tickerList.lastElementChild?.remove();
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
