import type { CountdownView, SegmentKind } from '../domain/types';
import { OVERLAY_CSS } from './overlay-css';

const HOST_ID = 'crunchyroll-auto-skip-overlay';

const SEGMENT_LABEL: Record<SegmentKind, string> = {
  recap: 'Recap',
  intro: 'Intro',
  outro: 'Credits',
  preview: 'Preview',
  promo: 'Ad',
};

interface OverlayCallbacks {
  onCancel(key: string): void;
}

export interface OverlayRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function formatRemaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 100) / 10);
  return `${seconds.toFixed(1)}s`;
}

function installFonts(doc: Document): void {
  const id = 'crunchyroll-auto-skip-fonts';
  if (doc.getElementById(id)) return;
  const style = doc.createElement('style');
  style.id = id;
  style.textContent = `
@font-face{font-family:'CRAS Grotesk';src:url('https://fonts.gstatic.com/s/schibstedgrotesk/v7/Jqz55SSPQuCQF3t8uOwiUL-taUTtap9Gayo.woff2') format('woff2');font-weight:400 800;font-display:swap;}
`;
  (doc.head ?? doc.documentElement).appendChild(style);
}

export class SkipOverlay {
  private host: HTMLElement;
  private shell: HTMLElement;
  private baseLabel: HTMLElement;
  private baseReadout: HTMLElement;
  private invertLabel: HTMLElement;
  private invertReadout: HTMLElement;
  private action: HTMLButtonElement;

  private currentKey: string | null = null;
  private leaveTimer: ReturnType<typeof setTimeout> | undefined;
  private flashTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private doc: Document, private callbacks: OverlayCallbacks) {
    installFonts(doc);

    this.host = doc.createElement('div');
    this.host.id = HOST_ID;
    this.host.style.cssText = 'all:initial;position:static;';
    const shadow = this.host.attachShadow({ mode: 'open' });

    const style = doc.createElement('style');
    style.textContent = OVERLAY_CSS;
    shadow.appendChild(style);

    this.shell = doc.createElement('div');
    this.shell.className = 'shell';
    this.shell.setAttribute('role', 'group');
    this.shell.setAttribute('aria-live', 'polite');
    this.shell.hidden = true;

    this.action = doc.createElement('button');
    this.action.className = 'action';
    this.action.type = 'button';

    const fill = doc.createElement('span');
    fill.className = 'fill';
    this.action.appendChild(fill);

    const base = this.buildLayer('base');
    const invert = this.buildLayer('invert');
    this.baseLabel = base.label;
    this.baseReadout = base.readout;
    this.invertLabel = invert.label;
    this.invertReadout = invert.readout;
    this.action.append(base.layer, invert.layer);

    this.shell.appendChild(this.action);
    shadow.appendChild(this.shell);

    this.action.addEventListener('click', this.handleCancel);
    doc.addEventListener('fullscreenchange', this.reparent, true);
    doc.addEventListener('webkitfullscreenchange', this.reparent, true);
    doc.addEventListener('keydown', this.handleKeydown, true);

    this.reparent();
  }

  private buildLayer(role: 'base' | 'invert') {
    const layer = this.doc.createElement('span');
    layer.className = 'layer';
    layer.dataset.role = role;
    const label = this.doc.createElement('span');
    label.className = 'label';
    const readout = this.doc.createElement('span');
    readout.className = 'readout';
    layer.append(label, readout);
    return { layer, label, readout };
  }

  /** Moves the overlay inside the fullscreen element so Chrome paints it. */
  private reparent = (): void => {
    const doc = this.doc as Document & { webkitFullscreenElement?: Element | null };
    const parent = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? doc.body;
    if (parent && this.host.parentNode !== parent) parent.appendChild(this.host);
  };

  private handleCancel = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    if (this.currentKey) this.callbacks.onCancel(this.currentKey);
  };

  private handleKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (this.shell.hidden || !this.currentKey) return;
    if (this.shell.dataset.phase === 'firing') return;
    this.callbacks.onCancel(this.currentKey);
  };

  render(view: CountdownView, rect: OverlayRect): void {
    clearTimeout(this.flashTimer);
    this.reparent();

    const firstFrame = this.currentKey !== view.key || this.shell.hidden;
    this.currentKey = view.key;

    this.place(rect);
    this.shell.hidden = false;
    this.shell.dataset.phase = view.phase;
    this.shell.dataset.mode = 'countdown';
    delete this.shell.dataset.leaving;

    const label = view.phase === 'firing' ? 'Skipping' : 'Cancel Skip';
    const readout = view.phase === 'firing' ? '' : formatRemaining(view.remainingMs);
    this.setText(label, readout);
    this.shell.style.setProperty('--progress', String(view.progress));
    this.action.setAttribute(
      'aria-label',
      view.phase === 'firing'
        ? `Skipping ${SEGMENT_LABEL[view.kind].toLowerCase()}`
        : `Cancel skipping the ${SEGMENT_LABEL[view.kind].toLowerCase()}, ${formatRemaining(view.remainingMs)} remaining`,
    );

    if (firstFrame) {
      clearTimeout(this.leaveTimer);
      void this.shell.offsetWidth;
      this.shell.dataset.enter = 'true';
    }
  }

  flash(kind: SegmentKind, rect: OverlayRect, holdMs = 1100): void {
    clearTimeout(this.leaveTimer);
    clearTimeout(this.flashTimer);
    this.reparent();
    this.currentKey = null;
    this.place(rect);
    this.shell.hidden = false;
    this.shell.dataset.phase = 'firing';
    this.shell.dataset.mode = 'flash';
    delete this.shell.dataset.leaving;
    this.setText(`${SEGMENT_LABEL[kind]} skipped`, '');
    this.shell.style.setProperty('--progress', '1');
    void this.shell.offsetWidth;
    this.shell.dataset.enter = 'true';
    this.flashTimer = setTimeout(() => this.hide(), holdMs);
  }

  hide(): void {
    if (this.shell.hidden || this.shell.dataset.leaving === 'true') return;
    clearTimeout(this.flashTimer);
    this.currentKey = null;
    this.shell.dataset.leaving = 'true';
    delete this.shell.dataset.enter;
    clearTimeout(this.leaveTimer);
    this.leaveTimer = setTimeout(() => {
      this.shell.hidden = true;
      delete this.shell.dataset.leaving;
    }, 150);
  }

  destroy(): void {
    clearTimeout(this.leaveTimer);
    clearTimeout(this.flashTimer);
    this.doc.removeEventListener('fullscreenchange', this.reparent, true);
    this.doc.removeEventListener('webkitfullscreenchange', this.reparent, true);
    this.doc.removeEventListener('keydown', this.handleKeydown, true);
    this.host.remove();
  }

  private setText(label: string, readout: string): void {
    this.baseLabel.textContent = label;
    this.invertLabel.textContent = label;
    this.baseReadout.textContent = readout;
    this.invertReadout.textContent = readout;
  }

  private place(rect: OverlayRect): void {
    const style = this.shell.style;
    const view = this.doc.defaultView;
    style.top = `${Math.round(rect.top) - 1}px`;
    style.height = `${Math.round(rect.height) + 2}px`;
    style.width = 'auto';
    style.minWidth = `${Math.round(rect.width) + 2}px`;

    if (view) {
      style.left = 'auto';
      style.right = `${Math.round(view.innerWidth - rect.left - rect.width) - 1}px`;
    } else {
      style.left = `${Math.round(rect.left) - 1}px`;
      style.right = 'auto';
    }
  }
}
