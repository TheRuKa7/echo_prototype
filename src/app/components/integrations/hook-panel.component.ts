import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService } from '../../services/api.service';
import { previewCan } from '../shared-screens/preview';
import { PANEL_CSS } from './integrations.css';
import { HookLogRow, HookSchedule, HookView } from './integrations.types';

interface Ask { title: string; body: string; actions: { label: string; cls: string; run: () => void }[] }

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const clock = (h: number, m: number) => `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;

/** Campaign hook: the agent's own address that another system sends contacts to. */
@Component({
  selector: 'app-hook-panel',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [PANEL_CSS],
  template: `
    @if (error()) { <div class="note bad" role="alert">{{ error() }}</div> }
    @if (note()) { <p class="muted" role="status">{{ note() }}</p> }
    @if (view(); as v) {
      @if (!v.setup) {
        <div class="box">
          <h3>Start campaigns from your own system, without uploading a sheet.</h3>
          <p class="muted">1. Generate a hook. 2. Send a test. 3. Go live.</p>
          @if (!published()) {
            <p class="muted">Publish this agent first. The hook uses the published version.</p>
            @if (canEdit()) { <div class="row"><button type="button" class="btn btn-sm" (click)="publish.emit()">Publish</button></div> }
          } @else if (canEdit()) {
            <div class="row"><button type="button" class="btn btn-primary" [disabled]="busy()" (click)="generate()">Generate hook</button></div>
          } @else { <p class="muted">No hook yet. Someone who can edit this agent can create one.</p> }
        </div>
      } @else {
        <div class="row">
          <span class="tag" [class.ok]="v.on" [class.muted]="!v.on">{{ v.on ? 'On' : 'Off' }}</span>
          <h3>{{ v.on ? 'Receiving requests' : 'Not receiving requests' }}</h3>
          <span class="grow"></span>
          @if (canEdit()) {
            <label class="switch" title="Turn the hook on or off">
              <input type="checkbox" [checked]="v.on" (change)="toggle($event)" aria-label="Campaign hook on" /><i></i>
            </label>
          }
        </div>

        @if (v.problem; as pr) {
          <div class="box warn" role="alert">
            <p>{{ pr.text }}</p>
            @if (pr.kind === 'run') {
              <div class="row">
                <a class="btn btn-sm" routerLink="/settings" [queryParams]="{ tab: 'billing' }">Buy minutes</a>
                @if (canRun() && v.waiting.contacts) { <button type="button" class="btn btn-sm" (click)="askRun()">Run now</button> }
              </div>
            } @else {
              <div class="row"><button type="button" class="btn btn-sm" (click)="filter.set('refused')">View requests</button></div>
            }
          </div>
        }

        @if (newKey(); as key) {
          <div class="box warn">
            <p><b>Copy your key now. You won't be able to see it again.</b></p>
            <div class="row">
              <span class="mono val">{{ shown() ? key : 'echo_hk_••••••••••••••••••••' }}</span>
              <button type="button" class="btn btn-sm" (click)="shown.set(!shown())">{{ shown() ? 'Hide' : 'Show' }}</button>
              <button type="button" class="btn btn-sm" (click)="copy(key, 'Key'); copied.set(true)">Copy</button>
              <button type="button" class="btn btn-sm btn-primary" (click)="newKey.set('')">I've copied it</button>
            </div>
          </div>
        }

        <section class="box">
          <h4>When to call</h4>
          @if (canEdit()) {
            <label class="choice"><input type="radio" name="hook-mode" [checked]="v.mode === 'adhoc'" (click)="$event.preventDefault(); setMode('adhoc')" /><span><b>As requests arrive</b><span class="muted">Each request starts its own campaign.</span></span></label>
            <label class="choice"><input type="radio" name="hook-mode" [checked]="v.mode === 'scheduled'" (click)="$event.preventDefault(); setMode('scheduled')" /><span><b>On a schedule</b><span class="muted">Requests are collected into one campaign.</span></span></label>
          } @else {
            <p>{{ v.mode === 'adhoc' ? 'As requests arrive. Each request starts its own campaign.' : v.schedule_text + '. Requests are collected into one campaign.' }}</p>
          }
          @if (v.mode === 'scheduled' && canEdit()) {
            <div class="row">
              <div class="seg" role="group" aria-label="How often">
                <button type="button" [class.on]="draft().every === 'daily'" (click)="patchDraft({ every: 'daily' })">Daily</button>
                <button type="button" [class.on]="draft().every === 'weekly'" (click)="patchDraft({ every: 'weekly' })">Weekly</button>
              </div>
              @if (draft().every === 'weekly') {
                <select class="input select" aria-label="Day" (change)="patchDraft({ weekday: +$any($event.target).value })">
                  @for (d of days; track d; let i = $index) { <option [value]="i + 1" [selected]="draft().weekday === i + 1">{{ d }}</option> }
                </select>
              }
              <span class="muted">Start at</span>
              <select class="input select" aria-label="Start time, India time" (change)="setTime(+$any($event.target).value)">
                @for (t of times; track t.value) { <option [value]="t.value" [selected]="draft().hour * 60 + draft().minute === t.value">{{ t.label }}</option> }
              </select>
              <span class="muted">IST</span>
              @if (scheduleChanged()) { <button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="saveSchedule()">Save schedule</button> }
            </div>
            <p class="muted">{{ sentence() }}</p>
          }
        </section>

        @if (v.mode === 'scheduled') {
          <section class="box">
            <h4>Next run</h4>
            <p><b>{{ v.next_run }}</b></p>
            @if (v.waiting.contacts) {
              <div class="row">
                <span>{{ v.waiting.contacts }} contacts waiting from {{ v.waiting.requests }} {{ v.waiting.requests === 1 ? 'request' : 'requests' }}</span>
                <span class="grow"></span>
                <button type="button" class="btn btn-sm" (click)="showWaiting.set(!showWaiting())" [attr.aria-expanded]="showWaiting()">{{ showWaiting() ? 'Hide' : 'View' }}</button>
                @if (canRun()) {
                  <button type="button" class="btn btn-sm" (click)="askRun()">Run now</button>
                  <button type="button" class="btn btn-sm btn-stop" (click)="askDiscard()">Discard</button>
                }
              </div>
              @if (showWaiting()) {
                <div class="scroll">
                  <table>
                    <thead><tr><th>Name</th><th>Phone</th><th>Primary ID</th><th>Request</th><th>Received</th></tr></thead>
                    <tbody>
                      @for (w of v.waiting.rows; track $index) {
                        <tr><td>{{ w.name }} @if (w.replaced) { <span class="tag muted">Replaced by a later request</span> }</td><td class="mono">{{ w.phone }}</td><td>{{ w.primary_id }}</td><td>{{ w.request_id }}</td><td>{{ w.received }}</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            } @else { <p class="muted">No contacts waiting. Requests received before {{ v.next_run }} join that run.</p> }
          </section>
        }

        <section class="box">
          <h4>Connect your system</h4>
          <div class="row"><span class="muted">URL</span><span class="mono val">{{ url() }}</span><button type="button" class="btn btn-sm" (click)="copy(url(), 'URL')">Copy</button></div>
          <div class="row"><span class="muted">Key</span><span class="val muted">Ends in {{ v.key_hint }} · created {{ v.key_created }}</span>
            @if (canEdit()) { <button type="button" class="btn btn-sm" (click)="askReplace()">Replace key</button> }
          </div>
          @if (v.body_changed; as ch) {
            <div class="box warn">
              <p>The body changed: @if (ch.added.length) { added {{ ch.added.join(', ') }}. } @if (ch.removed.length) { removed {{ ch.removed.join(', ') }}. } Update your system.</p>
            </div>
          }
          <div class="row">
            <div class="seg" role="group" aria-label="Sample format">
              <button type="button" [class.on]="sample() === 'body'" (click)="sample.set('body')">Body</button>
              <button type="button" [class.on]="sample() === 'curl'" (click)="sample.set('curl')">cURL</button>
            </div>
            <span class="grow"></span>
            <button type="button" class="btn btn-sm" (click)="copy(sampleText(), 'Sample')">Copy</button>
          </div>
          <pre tabindex="0">{{ sampleText() }}</pre>
          <p class="muted">Fields: @for (f of v.fields; track f.key; let last = $last) { <span class="mono">{{ f.key }}</span>{{ f.required ? '' : ' (optional)' }}{{ last ? '.' : ', ' }} } Up to 1,000 contacts in one request. Send each request_id once.</p>
          @if (canEdit()) {
            <div class="row"><button type="button" class="btn btn-sm" [disabled]="busy()" (click)="test()">Send test</button><span class="muted">Checks your setup. No call is placed.</span></div>
          }
        </section>

        <section class="box">
          <div class="row">
            <h4>Recent requests</h4><span class="grow"></span>
            <div class="seg" role="group" aria-label="Show">
              @for (f of filters; track f.key) { <button type="button" [class.on]="filter() === f.key" (click)="filter.set(f.key)">{{ f.label }}</button> }
            </div>
          </div>
          @if (rows().length) {
            <div class="scroll">
              <table>
                <thead><tr><th>Time</th><th>Request ID</th><th class="num">Contacts</th><th>Result</th></tr></thead>
                <tbody>
                  @for (r of rows(); track r.ref) {
                    <tr class="click" tabindex="0" [attr.aria-expanded]="open() === r.ref" (click)="flip(r)" (keydown.enter)="flip(r)">
                      <td>{{ r.time }}</td><td class="mono">{{ r.request_id }}</td><td class="num">{{ r.accepted }} of {{ r.sent }}</td><td><span class="tag" [class.ok]="r.tone === 'ok'" [class.bad]="r.tone === 'bad'">{{ r.result }}</span></td>
                    </tr>
                    @if (open() === r.ref) {
                      <tr><td colspan="4">
                        <p class="muted">Reply {{ r.code }} · {{ r.accepted }} accepted, {{ r.rejected.length }} rejected</p>
                        @for (bad of r.rejected; track bad.row) { <p>Row {{ bad.row }} {{ bad.primary_id }}: {{ bad.reason }}</p> }
                        @if (r.campaign_id) { <a [routerLink]="['/campaigns', r.campaign_id]">Open campaign</a> }
                      </td></tr>
                    }
                  }
                </tbody>
              </table>
            </div>
          } @else { <p class="muted">No requests to show.</p> }
        </section>

        <section class="box proto">
          <h4>Prototype · try it without your own system</h4>
          <div class="row">
            @for (k of sims(); track k.key) { <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="simulate(k.key, k.body)">{{ k.label }}</button> }
          </div>
          <p class="muted">These send what an outside system would send. They are not part of the product.</p>
        </section>
      }
    } @else if (!error()) { <p class="muted">Loading…</p> }

    @if (ask(); as a) {
      <div class="modal-backdrop" (click)="ask.set(null); $event.stopPropagation()">
        <div class="modal" role="alertdialog" aria-modal="true" [attr.aria-label]="a.title" (click)="$event.stopPropagation()" style="max-width: 460px">
          <div class="modal-head"><div class="modal-title">{{ a.title }}</div></div>
          <div class="modal-body" style="padding: 16px 18px"><p class="muted">{{ a.body }}</p></div>
          <div class="modal-foot" style="flex-wrap: wrap">
            <button type="button" class="btn" (click)="ask.set(null)">Cancel</button>
            @for (x of a.actions; track x.label) { <button type="button" [class]="x.cls" (click)="ask.set(null); x.run()">{{ x.label }}</button> }
          </div>
        </div>
      </div>
    }
  `,
})
export class HookPanelComponent implements OnInit {
  readonly agentKey = input.required<string>();
  readonly published = input(true);
  readonly changed = output<HookView>();
  readonly publish = output<void>();
  private readonly api = inject(ApiService);

  protected readonly view = signal<HookView | null>(null);
  protected readonly error = signal('');
  protected readonly note = signal('');
  protected readonly busy = signal(false);
  protected readonly newKey = signal('');
  protected readonly shown = signal(false);
  protected readonly copied = signal(false);
  protected readonly sample = signal<'body' | 'curl'>('body');
  protected readonly filter = signal<'all' | 'accepted' | 'refused' | 'test'>('all');
  protected readonly open = signal('');
  protected readonly showWaiting = signal(false);
  protected readonly ask = signal<Ask | null>(null);
  protected readonly draft = signal<HookSchedule>({ every: 'daily', weekday: 1, hour: 10, minute: 0 });
  protected readonly days = DAYS;
  protected readonly times = Array.from({ length: 21 }, (_, i) => { const value = 8 * 60 + i * 30; return { value, label: clock(Math.floor(value / 60), value % 60) }; });
  protected readonly filters = [{ key: 'all', label: 'All' }, { key: 'accepted', label: 'Accepted' }, { key: 'refused', label: 'Refused' }, { key: 'test', label: 'Tests' }] as const;

  protected readonly canEdit = () => previewCan('agents:edit');
  protected readonly canRun = () => previewCan('campaigns:create');
  protected readonly url = computed(() => new URL(this.api.apiBase || '/', window.location.origin).href.replace(/\/$/, '') + (this.view()?.path ?? ''));
  protected readonly sampleText = computed(() => {
    const body = JSON.stringify(this.view()?.body ?? {}, null, 2);
    return this.sample() === 'body' ? body : `curl -X POST "${this.url()}" \\\n  -H "Authorization: Bearer <your key>" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
  });
  protected readonly rows = computed(() => (this.view()?.log ?? []).filter((r) => this.filter() === 'all' || r.kind === this.filter()));
  protected readonly scheduleChanged = computed(() => JSON.stringify(this.draft()) !== JSON.stringify(this.view()?.schedule));
  protected readonly sentence = computed(() => {
    const d = this.draft();
    return `Runs ${d.every === 'weekly' ? `every ${DAYS[d.weekday - 1]}` : 'Monday to Saturday'} at ${clock(d.hour, d.minute)}. Calls stop at 8:00 PM and continue the next calling day.`;
  });
  protected readonly sims = computed(() => {
    const scheduled = this.view()?.mode === 'scheduled';
    const list: { key: string; label: string; body?: unknown }[] = [
      { key: 'good', label: 'Good request' }, { key: 'bad_rows', label: 'Some bad rows' }, { key: 'none_valid', label: 'No valid rows' },
      { key: 'repeat', label: 'Same request again' }, { key: 'wrong_key', label: 'Wrong key' }, { key: 'old_key', label: 'Old key' },
      { key: 'hook_off', label: 'Hook off' }, { key: 'too_many', label: 'Over 1,000' },
    ];
    return scheduled
      ? [...list, { key: 'same_contact', label: 'Repeat a contact' }, { key: 'next_run', label: 'Skip to next run' }, { key: 'next_run', label: 'Skip, with no minutes', body: { noMinutes: true } }]
      : [...list, { key: 'no_minutes', label: 'No minutes' }, { key: 'after_hours', label: 'After 8 PM' }];
  });

  ngOnInit(): void { void this.call(); }

  /** Escape, and closing the dialog, ask here first. Returns false when the dialog must stay open. */
  escape(): boolean { if (this.ask()) { this.ask.set(null); return false; } return true; }
  mayClose(close: () => void): boolean {
    if (!this.newKey() || this.copied()) return true;
    this.ask.set({ title: 'Close without copying the key?', body: 'You can replace it later.', actions: [{ label: 'Close', cls: 'btn btn-stop', run: () => { this.newKey.set(''); close(); } }] });
    return false;
  }

  private async call(tail = '', method = 'GET', payload?: unknown): Promise<HookView | null> {
    this.busy.set(true); this.error.set(''); this.note.set('');
    try {
      const v = await this.api.campaignHook(this.agentKey(), tail, method, payload);
      this.view.set(v); this.draft.set({ ...(v.schedule ?? this.draft()) }); this.changed.emit(v);
      if (v.new_key) { this.newKey.set(v.new_key); this.shown.set(false); this.copied.set(false); }
      if (v.message) this.note.set(v.message);
      return v;
    } catch (e) { this.error.set((e as Error).message); return null; }
    finally { this.busy.set(false); }
  }

  protected generate(): void { void this.call('', 'POST'); }
  protected test(): void { void this.call('/test', 'POST'); }
  protected simulate(kind: string, extra?: unknown): void { void this.call('/simulate', 'POST', { kind, ...(extra as object ?? {}) }); }
  protected flip(r: HookLogRow): void { this.open.set(this.open() === r.ref ? '' : r.ref); }
  protected copy(text: string, what: string): void { void navigator.clipboard?.writeText(text).then(() => this.note.set(`${what} copied.`), () => this.note.set(`Could not copy. Select the ${what.toLowerCase()} and copy it.`)); }
  protected patchDraft(p: Partial<HookSchedule>): void { this.draft.set({ ...this.draft(), ...p }); }
  protected setTime(total: number): void { this.patchDraft({ hour: Math.floor(total / 60), minute: total % 60 }); }

  protected toggle(e: Event): void {
    const box = e.target as HTMLInputElement; const on = box.checked; const v = this.view()!;
    if (on) { void this.call('', 'PATCH', { on: true }); return; }
    box.checked = true; // stays on until confirmed
    const kept = v.mode === 'scheduled' && v.waiting.contacts ? ` ${v.waiting.contacts} waiting contacts are kept.` : '';
    this.ask.set({ title: 'Turn the hook off?', body: `New requests will be refused. Campaigns already running continue.${kept}`, actions: [{ label: 'Turn off', cls: 'btn btn-stop', run: () => void this.call('', 'PATCH', { on: false }) }] });
  }

  /** A change to mode or schedule with contacts waiting asks what happens to them. */
  private withWaiting(title: string, change: Record<string, unknown>, canKeep: boolean): void {
    const n = this.view()?.waiting.contacts ?? 0;
    if (!n) { void this.call('', 'PATCH', change); return; }
    const send = (waiting?: string) => () => void this.call('', 'PATCH', { ...change, ...(waiting ? { waiting } : {}) });
    this.ask.set({ title, body: `${n} contacts are waiting. What should happen to them?`, actions: [
      { label: 'Discard', cls: 'btn btn-stop', run: send('discard') },
      ...(this.canRun() ? [{ label: 'Run now', cls: 'btn', run: send('run') }] : []),
      ...(canKeep ? [{ label: 'Keep for the next run', cls: 'btn btn-primary', run: send() }] : []),
    ] });
  }
  protected setMode(mode: 'adhoc' | 'scheduled'): void {
    if (this.view()?.mode === mode) return;
    this.withWaiting(mode === 'adhoc' ? 'Start calling as requests arrive?' : 'Call on a schedule?', { mode }, mode === 'scheduled');
  }
  protected saveSchedule(): void { this.withWaiting('Change the schedule?', { schedule: this.draft() }, true); }

  protected askRun(): void {
    const n = this.view()?.waiting.contacts ?? 0;
    this.ask.set({ title: 'Run now?', body: `Start one campaign with ${n} contacts now?`, actions: [{ label: 'Run now', cls: 'btn btn-primary', run: () => void this.call('/run-now', 'POST') }] });
  }
  protected askDiscard(): void {
    const n = this.view()?.waiting.contacts ?? 0;
    this.ask.set({ title: 'Discard waiting contacts?', body: `Remove ${n} waiting contacts? They will not be called. This can't be undone.`, actions: [{ label: 'Discard', cls: 'btn btn-stop', run: () => void this.call('/discard', 'POST') }] });
  }
  protected askReplace(): void {
    this.ask.set({ title: 'Replace key?', body: "The old key stops working now. Your system can't start calls until you update it.", actions: [{ label: 'Replace key', cls: 'btn btn-stop', run: () => void this.call('/replace-key', 'POST') }] });
  }
}
