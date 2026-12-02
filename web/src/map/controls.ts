export type MapMode = '2d' | '3d';

const AUTO_SPIN_DEG_PER_SEC = 4.5;
const RESUME_IDLE_MS = 3000;

export class MapControls {
  mode: MapMode;
  rotation: [number, number, number] = [-15, -22, 0];
  isDragging = false;

  private lastPointer: { x: number; y: number } | null = null;
  private lastInteractAt = 0;
  private onModeChange?: (mode: MapMode) => void;

  constructor(canvas: HTMLCanvasElement, initialMode: MapMode, onModeChange?: (mode: MapMode) => void) {
    this.mode = initialMode;
    this.onModeChange = onModeChange;
    this.syncCanvasClass(canvas);
    this.attachEvents(canvas);
  }

  setMode(mode: MapMode, canvas: HTMLCanvasElement): void {
    if (this.mode === mode) {
      return;
    }
    this.mode = mode;
    this.isDragging = false;
    this.lastPointer = null;
    this.syncCanvasClass(canvas);
    this.onModeChange?.(mode);
  }

  tick(dtSec: number, now: number): void {
    if (this.mode !== '3d' || this.isDragging) {
      return;
    }
    if (now - this.lastInteractAt < RESUME_IDLE_MS) {
      return;
    }
    this.rotation[0] = (this.rotation[0] + AUTO_SPIN_DEG_PER_SEC * dtSec) % 360;
  }

  isRecentlyInteracted(now: number, idleMs = 5000): boolean {
    return this.isDragging || (this.lastInteractAt > 0 && now - this.lastInteractAt < idleMs);
  }

  private syncCanvasClass(canvas: HTMLCanvasElement): void {
    canvas.classList.toggle('is-3d', this.mode === '3d');
    canvas.classList.toggle('is-dragging', this.isDragging);
  }

  private attachEvents(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('pointerdown', (ev) => {
      if (this.mode !== '3d') {
        return;
      }
      this.isDragging = true;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };
      this.lastInteractAt = performance.now();
      canvas.setPointerCapture(ev.pointerId);
      this.syncCanvasClass(canvas);
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (!this.isDragging || !this.lastPointer || this.mode !== '3d') {
        return;
      }
      const dx = ev.clientX - this.lastPointer.x;
      const dy = ev.clientY - this.lastPointer.y;
      this.lastPointer = { x: ev.clientX, y: ev.clientY };
      this.lastInteractAt = performance.now();

      const sensitivity = 0.28;
      this.rotation[0] += dx * sensitivity;
      this.rotation[1] = Math.max(-65, Math.min(65, this.rotation[1] - dy * sensitivity));
    });

    const endDrag = (ev: PointerEvent) => {
      if (!this.isDragging) {
        return;
      }
      this.isDragging = false;
      this.lastPointer = null;
      this.lastInteractAt = performance.now();
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }
      this.syncCanvasClass(canvas);
    };

    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
  }
}
