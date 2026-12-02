import type { MapMode } from '../map/controls';

const MAX_TICKER_ITEMS = 6;

export class HudController {
  private btn2D: HTMLButtonElement;
  private btn3D: HTMLButtonElement;
  private btnAuto: HTMLButtonElement;
  private tickerBox: HTMLElement;
  private tickerList: HTMLElement;
  private legendBox: HTMLElement;
  private tickerEnabled: boolean;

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
    this.tickerEnabled = tickerEnabled;

    if (!this.tickerEnabled) {
      this.tickerBox.classList.add('hidden');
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
