import { ChangeDetectionStrategy, Component, HostListener, input, model, output, viewChild } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { HookPanelComponent } from './hook-panel.component';
import { HookView } from './integrations.types';
import { ReportEmailsPanelComponent } from './report-emails-panel.component';

export type IntegrationTab = 'hook' | 'emails';

/** Agent integrations: things that bring work in and send results out. Changes apply without a publish. */
@Component({
  selector: 'app-integrations-dialog',
  standalone: true,
  imports: [IconComponent, HookPanelComponent, ReportEmailsPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .post-hub-item { width: 100%; text-align: left; font: inherit; color: inherit; }
    .pane { min-width: 0; }
    .foot { margin: 0; color: var(--ds-text-muted); font-size: var(--ds-fs-sm, 12.5px); }
  `],
  template: `
    <div class="modal-backdrop" (click)="close()">
      <div class="modal agent-modal ad-modal-lg" role="dialog" aria-modal="true" aria-label="Integrations" (click)="$event.stopPropagation()">
        <div class="modal-head">
          <div><div class="modal-title">Integrations</div><div class="modal-sub">Start calls from your system and get results by email.</div></div>
          <button type="button" class="btn-icon" aria-label="Close" (click)="close()"><app-icon name="close" [size]="16"></app-icon></button>
        </div>
        <div class="modal-body ad-modal-body">
          <div class="post-hub-grid">
            <nav class="post-hub-list" aria-label="Integrations">
              <button type="button" class="post-hub-item" [class.on]="tab() === 'hook'" [attr.aria-current]="tab() === 'hook'" (click)="tab.set('hook')">
                <span class="post-hub-main"><span class="rw-glyph"><app-icon name="webhook" [size]="12"></app-icon></span><span class="post-hub-copy"><b>Campaign hook</b><small>Your system starts calls in Echo</small></span></span>
              </button>
              <button type="button" class="post-hub-item" [class.on]="tab() === 'emails'" [attr.aria-current]="tab() === 'emails'" (click)="tab.set('emails')">
                <span class="post-hub-main"><span class="rw-glyph"><app-icon name="send" [size]="12"></app-icon></span><span class="post-hub-copy"><b>Report emails</b><small>Yesterday's results by email</small></span></span>
              </button>
              <p class="foot">Changes here apply immediately. No publish needed.</p>
            </nav>
            <div class="pane">
              <app-hook-panel [hidden]="tab() !== 'hook'" [agentKey]="agentKey()" [published]="published()" (changed)="hookChanged.emit($event)" (publish)="publish.emit()"></app-hook-panel>
              @if (tab() === 'emails') { <app-report-emails-panel [agentKey]="agentKey()"></app-report-emails-panel> }
            </div>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class IntegrationsDialogComponent {
  readonly agentKey = input.required<string>();
  readonly published = input(true);
  readonly tab = model<IntegrationTab>('hook');
  readonly hookChanged = output<HookView>();
  readonly publish = output<void>();
  readonly closed = output<void>();
  private readonly hook = viewChild(HookPanelComponent);

  protected close(): void { if (this.hook()?.mayClose(() => this.closed.emit()) === false) { this.tab.set('hook'); return; } this.closed.emit(); }
  @HostListener('document:keydown.escape') onEsc(): void { if (this.hook()?.escape() !== false) this.close(); }
}
