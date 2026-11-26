import { Component, ElementRef, HostListener, Input, ViewChild, signal } from '@angular/core';

let uid = 0;

/**
 * Standard info icon with a viewport-clamped popover anchored next to the icon.
 * Opens on hover, focus, or tap and always stays inside viewport bounds.
 */
@Component({
  selector: 'app-hint',
  standalone: true,
  template: `
    <span class="h-i" #trigger tabindex="0" role="button" [attr.aria-label]="label" [attr.aria-describedby]="open() ? id : null" [attr.aria-expanded]="open()"
      (pointerenter)="enter($event)" (pointerleave)="leave()" (focus)="show($event)" (blur)="hide()" (click)="tap($event)" (keydown.enter)="tap($event)" (keydown.space)="$event.preventDefault(); tap($event)">
      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><circle cx="12" cy="12" r="9.5" /><path d="M12 11v5.5" /><circle cx="12" cy="7.6" r="0.7" class="d" /></svg>
    </span>
    @if (open()) {
      <span class="h-tip" #tip role="tooltip" [id]="id" [style.top.px]="pos().top" [style.left.px]="pos().left">
        @if (heading) { <b class="h-head">{{ heading }}</b> }
        @if (sections?.length) {
          @for (x of sections; track x.k) { <span class="h-sec"><span class="h-k">{{ x.k }}</span><span>{{ x.v }}</span></span> }
        } @else { {{ text }} }
      </span>
    }
  `,
  styles: [`
    :host { display: inline-flex; vertical-align: middle; }
    .h-i { display: inline-flex; margin: -3.5px -3.5px -3.5px -1.5px; padding: 5.5px; color: var(--ds-text-placeholder); cursor: help; border-radius: 50%; transition: color .12s ease, background-color .12s ease; }
    .h-i:hover, .h-i[aria-expanded="true"] { color: var(--ds-text); background: var(--ds-hover); }
    .h-i:focus-visible { outline: 2px solid var(--ds-focus, currentColor); outline-offset: 1px; }
    .h-i svg { fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
    .h-i .d { fill: currentColor; stroke: none; }
    .h-tip { position: fixed; z-index: 2000; max-width: min(290px, calc(100vw - 16px)); padding: 8px 10px; border-radius: var(--ds-r-md); background: var(--ds-tooltip-bg); color: var(--ds-tooltip-text);
      font-family: var(--ds-font); font-size: var(--ds-fs-sm); font-weight: 400; line-height: 1.45; text-align: left; text-transform: none; letter-spacing: 0; white-space: pre-line;
      box-shadow: var(--ds-shadow-md); pointer-events: none; animation: h-in .12s var(--ds-ease) both; }
    .h-head { display: block; font-weight: 650; margin-bottom: 4px; }
    .h-sec { display: block; margin-top: 4px; }
    .h-k { display: block; font-family: var(--ds-mono); font-size: var(--ds-fs-xs); letter-spacing: .08em; text-transform: uppercase; opacity: .72; }
    @keyframes h-in { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: none; } }
  `],
})
export class HintComponent {
  @Input() text = '';
  @Input() heading = '';
  @Input() sections: { k: string; v: string }[] | null = null;
  @Input() label = 'More information';
  @ViewChild('trigger') triggerEl?: ElementRef<HTMLElement>;
  @ViewChild('tip') tipEl?: ElementRef<HTMLElement>;
  readonly id = `hint-${++uid}`;
  open = signal(false);
  pos = signal({ top: 0, left: 0 });
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pinned = false;

  enter(e: PointerEvent): void {
    if (e.pointerType === 'touch') return;
    const el = (e.currentTarget as HTMLElement) || this.triggerEl?.nativeElement;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (el) this.place(el); }, 100);
  }
  leave(): void { clearTimeout(this.timer); if (!this.pinned) this.open.set(false); }
  show(e: Event): void { this.place((e.currentTarget as HTMLElement) || this.triggerEl?.nativeElement); }
  hide(): void { clearTimeout(this.timer); this.pinned = false; this.open.set(false); }
  tap(e: Event): void {
    e.stopPropagation(); e.preventDefault();
    this.pinned = !this.open() || !this.pinned;
    if (this.pinned) this.place((e.currentTarget as HTMLElement) || this.triggerEl?.nativeElement);
    else this.open.set(false);
  }

  private place(el?: HTMLElement): void {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;
    const estW = Math.min(290, vw - pad * 2);
    const estH = 72;
    this.pos.set({
      top: Math.max(pad, Math.min(r.bottom + 6, vh - estH - pad)),
      left: Math.max(pad, Math.min(r.right + 6 + estW <= vw - pad ? r.right + 6 : r.left, vw - estW - pad)),
    });
    this.open.set(true);
    requestAnimationFrame(() => {
      const tip = this.tipEl?.nativeElement;
      if (!tip || !this.open()) return;
      const tr = tip.getBoundingClientRect();
      const ir = el.getBoundingClientRect();
      const w = tr.width || estW;
      const h = tr.height || estH;
      // Prefer right of icon vertically centered, then below/above, strictly clamped to viewport.
      let left = ir.right + 8;
      let top = ir.top + ir.height / 2 - h / 2;
      if (left + w > window.innerWidth - pad) {
        if (ir.left - w - 8 >= pad) {
          left = ir.left - w - 8;
        } else {
          left = Math.max(pad, Math.min(ir.left, window.innerWidth - w - pad));
          top = ir.bottom + 6 + h <= window.innerHeight - pad ? ir.bottom + 6 : ir.top - h - 6;
        }
      }
      top = Math.max(pad, Math.min(top, window.innerHeight - h - pad));
      left = Math.max(pad, Math.min(left, window.innerWidth - w - pad));
      this.pos.set({ top: Math.round(top), left: Math.round(left) });
    });
  }

  @HostListener('document:keydown.escape') esc(): void { this.hide(); }
  @HostListener('window:scroll') scrolled(): void { if (this.open()) this.hide(); }
  @HostListener('document:click') outside(): void { if (this.pinned) this.hide(); }
}
