import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { ApiService } from '../../services/api.service';
import { previewCan } from '../shared-screens/preview';
import { PANEL_CSS } from './integrations.css';
import { ReportEmailsView } from './integrations.types';

/** Who gets yesterday's results by email, and what that email looks like. */
@Component({
  selector: 'app-report-emails-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [PANEL_CSS + `
    .head { display: flex; align-items: center; gap: 14px; }
    .chips { max-height: 132px; overflow-y: auto; align-content: flex-start; }
    :host { padding-bottom: 16px; }
    .chip { display: inline-flex; align-items: center; gap: 4px; }
    .chip button { border: 0; background: transparent; color: inherit; cursor: pointer; font: inherit; padding: 0 2px; }
  `],
  template: `
    @if (view(); as v) {
      <div class="box head">
        @if (canEdit()) { <label class="switch" title="Turn report emails on or off"><input type="checkbox" [checked]="v.on" (change)="save({ on: $any($event.target).checked })" aria-label="Report emails on" /><i></i></label> }
        @else { <span class="tag" [class.ok]="v.on" [class.muted]="!v.on">{{ v.on ? 'On' : 'Off' }}</span> }
        <div><h3>{{ v.on ? 'Report emails are on' : 'Report emails are off' }}</h3><p class="muted">Yesterday's results, every morning after a campaign runs.</p></div>
      </div>

      <section class="box">
        <div class="row"><h4>Send to</h4><span class="grow"></span><span class="muted">{{ v.emails.length }} of {{ v.max }}</span></div>
        @if (v.emails.length) {
          <div class="row chips">
            @for (e of v.emails; track e) {
              <span class="tag chip">{{ e }} @if (canEdit()) { <button type="button" [attr.aria-label]="'Remove ' + e" (click)="save({ remove: e })">×</button> }</span>
            }
          </div>
        } @else { <p class="muted">No one gets this report yet.{{ canEdit() ? ' Add an email to start.' : '' }}</p> }
        @if (canEdit()) {
          <form class="row" (submit)="add($event, box)">
            <input #box class="input val" type="text" placeholder="Add emails, separated by commas" aria-label="Add emails, separated by commas" />
            <button type="submit" class="btn btn-sm">Add</button>
          </form>
        }
        @for (e of v.errors ?? []; track e) { <p class="note bad" role="alert">Not added: {{ e }}.</p> }
        <p class="muted">Sends at 9:00 AM IST the day after a run. One email covers all campaigns from that day.</p>
        <p class="muted">
          @if (v.campaigns_today) { Next email: {{ v.next }} · {{ v.campaigns_today }} {{ v.campaigns_today === 1 ? 'campaign' : 'campaigns' }} so far today }
          @else { No email will be sent unless a campaign runs today. }
        </p>
        <div class="row">
          <button type="button" class="btn btn-sm" [attr.aria-expanded]="preview()" (click)="preview.set(!preview())">{{ preview() ? 'Hide preview' : 'Preview email' }}</button>
          @if (canEdit()) { <button type="button" class="btn btn-sm" (click)="test()">Send test</button> }
        </div>
      </section>

      @if (preview()) {
        <section class="box">
          <h4>Preview with today's numbers</h4>
          <p><b>{{ v.preview.subject }}</b></p>
          <p class="muted">{{ v.preview.lines.length }} {{ v.preview.lines.length === 1 ? 'campaign' : 'campaigns' }} · {{ v.preview.total.contacts }} contacts</p>
          <div class="stats">
            <span><b>{{ v.preview.total.made }}</b><span class="muted">Calls made</span></span>
            <span><b>{{ v.preview.total.answered }}</b><span class="muted">Answered</span></span>
            <span><b>{{ v.preview.total.successful }}</b><span class="muted">Successful</span></span>
            <span><b>{{ v.preview.total.not_reached }}</b><span class="muted">Not reached</span></span>
            <span><b>{{ v.preview.total.retrying }}</b><span class="muted">Still retrying</span></span>
            <span><b>{{ v.preview.total.rejected }}</b><span class="muted">Rows rejected</span></span>
          </div>
          <div class="scroll">
            <table>
              <thead><tr><th>Campaign</th><th class="num">Contacts</th><th class="num">Answered</th><th class="num">Successful</th><th class="num">Still retrying</th></tr></thead>
              <tbody>
                @for (l of v.preview.lines; track l.name) { <tr><td>{{ l.name }}</td><td class="num">{{ l.contacts }}</td><td class="num">{{ l.answered }}</td><td class="num">{{ l.successful }}</td><td class="num">{{ l.retrying }}</td></tr> }
              </tbody>
            </table>
          </div>
          <p class="muted">The email ends with an "Open full report" button, which needs a sign-in. It carries no names or phone numbers.</p>
        </section>
      }

      @if (v.sends.length) {
        <section class="box">
          <h4>Last sent</h4>
          @for (s of v.sends; track s.date) {
            <div class="row">
              <span><b>{{ s.date }}</b> · {{ s.sent }} sent</span>
              @for (f of s.failed; track f.email) {
                <span class="tag bad">1 failed: {{ f.email }} ({{ f.reason }})</span>
                @if (canEdit()) { <button type="button" class="btn btn-sm" (click)="resend(s.date)">Send again</button> }
              }
            </div>
          }
        </section>
      }
    } @else if (!error()) { <p class="muted">Loading…</p> }
  `,
})
export class ReportEmailsPanelComponent implements OnInit {
  readonly agentKey = input.required<string>();
  private readonly api = inject(ApiService);
  protected readonly view = signal<ReportEmailsView | null>(null);
  readonly error = signal('');
  readonly note = signal('');
  protected readonly preview = signal(false);
  protected readonly canEdit = () => previewCan('agents:edit');

  ngOnInit(): void { void this.call(); }

  private async call(tail = '', method = 'GET', payload?: unknown): Promise<ReportEmailsView | null> {
    this.error.set(''); this.note.set('');
    try {
      const v = await this.api.reportEmails(this.agentKey(), tail, method, payload);
      this.view.set(v); if (v.message) this.note.set(v.message);
      return v;
    } catch (e) { this.error.set((e as Error).message); return null; }
  }
  protected save(change: object): void { void this.call('', 'PUT', change); }
  protected async add(e: Event, box: HTMLInputElement): Promise<void> {
    e.preventDefault(); if (!box.value.trim()) return;
    const v = await this.call('', 'PUT', { add: box.value });
    if (v && !v.errors?.length) box.value = '';
  }
  protected test(): void { void this.call('/test', 'POST'); }
  protected resend(date: string): void { void this.call('/resend', 'POST', { date }); }
}
