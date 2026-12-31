import { ChangeDetectionStrategy, Component, HostListener, input, model, output, viewChild } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { HookPanelComponent } from './hook-panel.component';
import { HookView } from './integrations.types';
import { ReportEmailsPanelComponent } from './report-emails-panel.component';

export type IntegrationTab = 'hook' | 'emails';

/**
 * Agent integrations: things that bring work in and send results out. Changes apply without a publish.
 * The frame keeps one size; messages show in the footer and confirmations above the whole dialog.
 */
@Component({
  selector: 'app-integrations-dialog',
  standalone: true,
  imports: [IconComponent, HookPanelComponent, ReportEmailsPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .modal.int { display: flex; flex-direction: column; width: min(760px, calc(100vw - 32px)); max-width: none; height: min(760px, calc(100dvh - 48px)); max-height: none; padding: 0; overflow: hidden; }
    .int .modal-head { flex: none; flex-direction: row; flex-wrap: nowrap; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .tabs { flex: none; display: flex; gap: 4px; padding: 0 18px; border-bottom: 1px solid var(--ds-border); }
    .tabs button { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding: 0 10px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--ds-text-muted); font: inherit; font-weight: 600; font-size: var(--ds-fs-sm, 13px); cursor: pointer; }
    .tabs button.on { color: var(--ds-text); border-bottom-color: var(--ds-accent); }
    .int .modal-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 16px 18px 0; }
    .int .modal-foot { flex: none; justify-content: flex-start; min-height: 44px; padding: 8px 18px; }
    .foot { margin: 0; font-size: var(--ds-fs-sm, 12.5px); color: var(--ds-text-muted); }
    .foot.said { color: var(--ds-text); font-weight: 600; }
    .foot.bad { color: var(--ds-danger-fg); font-weight: 600; }
    @media (max-width: 640px) { .modal.int { width: 100vw; height: 92dvh; } }
  `],
  template: `
    <div class="modal-backdrop" (click)="close()">
      <div class="modal int" role="dialog" aria-modal="true" aria-label="Integrations" (click)="$event.stopPropagation()">
        <div class="modal-head">
          <div><div class="modal-title">Integrations</div><div class="modal-sub">Start calls from your system and get results by email.</div></div>
          <button type="button" class="btn-icon" aria-label="Close" (click)="close()"><app-icon name="close" [size]="16"></app-icon></button>
        </div>
        <div class="tabs" role="tablist">
          <button type="button" role="tab" [class.on]="tab() === 'hook'" [attr.aria-selected]="tab() === 'hook'" (click)="tab.set('hook')"><app-icon name="webhook" [size]="14"></app-icon> Campaign hook</button>
          <button type="button" role="tab" [class.on]="tab() === 'emails'" [attr.aria-selected]="tab() === 'emails'" (click)="tab.set('emails')"><app-icon name="send" [size]="14"></app-icon> Report emails</button>
        </div>
        <div class="modal-body">
          <app-hook-panel [hidden]="tab() !== 'hook'" [agentKey]="agentKey()" [published]="published()" (changed)="hookChanged.emit($event)" (publish)="publish.emit()"></app-hook-panel>
          @if (tab() === 'emails') { <app-report-emails-panel [agentKey]="agentKey()"></app-report-emails-panel> }
        </div>
        <div class="modal-foot">
          @if (error(); as e) { <p class="foot bad" role="alert">{{ e }}</p> }
          @else if (said(); as s) { <p class="foot said" role="status">{{ s }}</p> }
          @else { <p class="foot">Changes here apply immediately. No publish needed.</p> }
        </div>
      </div>
    </div>

    @if (hook()?.ask(); as a) {
      <div class="modal-backdrop" (click)="hook()!.ask.set(null)">
        <div class="modal" role="alertdialog" aria-modal="true" [attr.aria-label]="a.title" (click)="$event.stopPropagation()" style="max-width: 460px">
          <div class="modal-head"><div class="modal-title">{{ a.title }}</div></div>
          <div class="modal-body" style="padding: 16px 18px"><p style="margin: 0; line-height: 1.55; color: var(--ds-text-muted)">{{ a.body }}</p></div>
          <div class="modal-foot" style="flex-wrap: wrap">
            <button type="button" class="btn" (click)="hook()!.ask.set(null)">Cancel</button>
            @for (x of a.actions; track x.label) { <button type="button" [class]="x.cls" (click)="hook()!.ask.set(null); x.run()">{{ x.label }}</button> }
          </div>
        </div>
      </div>
    }
  `,
})
export class IntegrationsDialogComponent {
  readonly agentKey = input.required<string>();
  readonly published = input(true);
  readonly tab = model<IntegrationTab>('hook');
  readonly hookChanged = output<HookView>();
  readonly publish = output<void>();
  readonly closed = output<void>();
  protected readonly hook = viewChild(HookPanelComponent);
  private readonly emails = viewChild(ReportEmailsPanelComponent);

  private panel() { return this.tab() === 'hook' ? this.hook() : this.emails(); }
  protected error(): string { return this.panel()?.error() ?? ''; }
  protected said(): string { return this.panel()?.note() ?? ''; }

  protected close(): void { if (this.hook()?.mayClose(() => this.closed.emit()) === false) { this.tab.set('hook'); return; } this.closed.emit(); }
  @HostListener('document:keydown.escape') onEsc(): void { if (this.hook()?.escape() !== false) this.close(); }
}
