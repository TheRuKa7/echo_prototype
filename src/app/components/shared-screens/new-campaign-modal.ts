import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core';

/**
 * New campaign, as one modal in two steps: 1 Upload sheet (agent, template, check) and 2 Schedule (now or a free slot), then a summary.
 * Echo and Clarix use this same file, each with its own source. Keep the two copies identical.
 */
export interface WizardAgent { key: string; label: string; description?: string; inputs: string[] }
export interface WizardBadRow { row: number; reason: string }
export interface WizardConversionPreview {
  applied?: boolean;
  mode?: string;
  preset?: string;
  label?: string;
  summary?: string;
  source_shape?: string;
  target_shape?: string;
  stats?: { source_rows?: number; skipped?: number; active_rows?: number; calls_generated?: number };
  enrichment?: { enabled?: boolean; count?: number; lookup_key?: string; mode?: string; enriched_fields?: string[] };
  agent_input_columns?: { key: string; type: string; source: 'lookup' | 'enriched' | 'enriched_fanout' | 'sheet'; enrich_name?: string | null }[];
  agent_inputs_preview?: Record<string, any>[];
}
export interface WizardCheck {
  file: string; rows: number; will_dial: number; bad: WizardBadRow[]; tests: number; missing: string[];
  skipped?: number; skipped_rows?: any[]; conversion?: WizardConversionPreview | null;
  estimated_minutes?: number; estimated_credits?: number;
  wallet?: { balance: number; minutes_remaining: number; low: boolean; low_minutes_at?: number };
  matched?: string[]; calls?: number; columns?: { key: string; label: string }[]; sheet_rows?: { row: number; is_dummy?: boolean; cells: Record<string, string> }[]; countries?: { code: string; name: string; rows: number }[];
}
export interface WizardCountry { code: string; name: string; tz_label: string; law?: string }
export interface WizardSlot { at: string; local: string; utc: string; utc_day: number; status: 'free' | 'taken'; by: string }
export interface WizardSlots { country: string; name: string; tz_label: string; law: string; date: string; today: string; line: string; hours: { from: string; to: string } | null; closed: string; slots: WizardSlot[] }
export interface WizardEstimate { calls: number; starts_at: string; ends_at: string; check_back_at: string; duration_min: number; spans_days: boolean; country: string; tz_label: string; offset_min: number }
export type WizardStarted = WizardEstimate & { campaign_id: string | null; scheduled: boolean };
export interface CampaignWizardSource {
  agents(): Promise<WizardAgent[]>;
  template(agent: string): Promise<Blob>;
  check(agent: string, file: File): Promise<WizardCheck>;
  countries(): Promise<WizardCountry[]>;
  slots(agent: string, country: string, date: string): Promise<WizardSlots>;
  estimate(b: { calls: number; when: string; country: string }): Promise<WizardEstimate>;
  badRows(columns: string[], rows: { row: number; reason: string; cells: Record<string, string> }[]): Promise<Blob>;
  start(agent: string, file: File, o: { when: string; country: string }): Promise<WizardStarted>;
  opened(campaignId: string): void;
}
type ProblemKind = 'phone' | 'duplicate' | 'required' | 'register' | 'allowed' | 'unreadable';
interface Problem { kind: ProblemKind; column: string; fix: string }
interface BadLine { row: number; reason: string; cells: Record<string, string>; kind: ProblemKind; column: string; fix: string }
const KIND_LABEL: Record<ProblemKind, string> = {
  phone: 'Phone number not valid', duplicate: 'Duplicate row', required: 'Required value empty', register: 'On the do-not-call list',
  allowed: 'Value not in the allowed list', unreadable: 'Row could not be read',
};
const KIND_ORDER: ProblemKind[] = ['required', 'phone', 'duplicate', 'allowed', 'register', 'unreadable'];
/** Same wording in Echo and Clarix: what kind of problem a reason is, which column it is in and what to do about it. */
function classify(reason: string, cells: Record<string, string>): Problem {
  const keys = Object.keys(cells);
  const phoneCol = keys.find((c) => /phone|mobile|contact_number/i.test(c)) || 'phone';
  const named = keys.find((c) => reason.toLowerCase().includes(c.toLowerCase()));
  if (/same phone|duplicate|listed twice/i.test(reason)) return { kind: 'duplicate', column: phoneCol, fix: 'Keep one row for this contact and delete the others.' };
  if (/do-not-call|register/i.test(reason)) return { kind: 'register', column: phoneCol, fix: 'Remove this number, or ask for it to be taken off the list.' };
  if (/""/.test(reason)) return { kind: 'required', column: named || phoneCol, fix: 'Fill in the value for this row.' };
  if (/not a valid|invalid|digits|phone/i.test(reason)) return { kind: 'phone', column: named || phoneCol, fix: 'Enter a 10-digit number, with the country code if it is outside India.' };
  if (/empty|missing|blank|required/i.test(reason)) return { kind: 'required', column: named || '—', fix: 'Fill in the value for this row.' };
  if (/allowed|one of|not in/i.test(reason)) return { kind: 'allowed', column: named || '—', fix: 'Use one of the values the agent allows for this column.' };
  return { kind: 'unreadable', column: named || '—', fix: 'Retype this row in the template.' };
}

const PAGE = 8;
function download(blob: Blob, name: string): void { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
/** A moment as "Fri 13 Nov, 09:30" in a fixed offset from UTC. */
function stamp(iso: string, offsetMin: number): string {
  return new Date(Date.parse(iso) + offsetMin * 60000).toLocaleString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}
const shortTz = (label: string) => label.split(' (')[0];
const mins = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);

@Component({
  selector: 'app-new-campaign',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'cancel()' },
  styles: [`
    :host { --m-text: var(--ds-text, var(--text, #0c0a09)); --m-muted: var(--ds-text-muted, var(--muted, #5c5752)); --m-line: var(--ds-border, var(--line, #e7e5e2)); --m-bg: var(--ds-surface, var(--card, #fff));
      --m-soft: var(--ds-surface-sunken, var(--bg-2, #f5f5f4)); --m-accent: var(--ds-accent, var(--accent, #4c4184)); --m-on: var(--ds-on-accent, #fff); --m-good: var(--ds-success-fg, #146c34); --m-bad: var(--ds-danger-fg, #b91c1c);
      --m-warn: var(--ds-warning-fg, #a16207); --m-r: var(--ds-r-md, 8px); color: var(--m-text); font-size: 13px; }
    .nm-backdrop { position: fixed; inset: 0; z-index: 1000; background: var(--ds-overlay, rgba(12, 10, 9, .48)); display: grid; place-items: center; padding: 12px; }
    .nm { width: min(520px, 100%); max-height: calc(100vh - 24px); animation: nmIn .18s ease-out both; display: flex; flex-direction: column; background: var(--m-bg); border: 1px solid var(--m-line); border-radius: 12px; box-shadow: 0 24px 60px rgba(0, 0, 0, .28); overflow: hidden; }
    .nm-head { display: flex; align-items: flex-start; gap: 12px; padding: 16px 20px 12px; border-bottom: 1px solid var(--m-line); }
    .nm-head h2 { margin: 0; font-size: 18px; font-weight: 600; letter-spacing: -.02em; }
    .nm-x { margin-left: auto; flex: none; width: 32px; height: 32px; border: 0; border-radius: 8px; background: none; color: var(--m-muted); font-size: 18px; line-height: 1; cursor: pointer; }
    .nm-x:hover { background: var(--m-soft); color: var(--m-text); }
    .nm.wide { width: min(720px, 100%); }
    .nm-body { padding: 16px 20px; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 14px; min-width: 0; min-height: 0; }
    .nm-body > * { min-width: 0; flex: none; }
    .nm-foot { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; padding: 12px 20px; border-top: 1px solid var(--m-line); background: var(--m-bg); }
    .nm-field { display: grid; gap: 6px; }
    .nm-field > label, .nm-label { font-weight: 600; font-size: 13px; }
    .nm-desc { margin: 0; color: var(--m-muted); font-size: 13px; line-height: 1.45; }
    .nm-row { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; }
    .nm-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 0 14px; border: 1px solid var(--ds-border-strong, var(--m-line)); background: var(--m-bg); color: var(--m-text);
      border-radius: var(--m-r); font: inherit; font-size: 13px; font-weight: 550; cursor: pointer; white-space: nowrap; }
    .nm-btn:hover:not(:disabled) { background: var(--m-soft); }
    .nm-btn:disabled { opacity: .5; cursor: not-allowed; }
    .nm-btn.sm { min-height: 30px; padding: 0 10px; font-size: 12px; }
    .nm-btn.primary { background: var(--m-accent); border-color: var(--m-accent); color: var(--m-on); }
    .nm-btn.primary:hover:not(:disabled) { background: var(--ds-accent-hover, var(--m-accent)); filter: brightness(1.06); }
    .nm-btn:focus-visible, .nm-slot:focus-visible, .nm-seg button:focus-visible, .nm-x:focus-visible { outline: 2px solid var(--ds-focus, var(--m-accent)); outline-offset: 2px; }
    select, input[type=date] { min-height: 36px; padding: 0 10px; border: 1px solid var(--ds-border-input, var(--m-line)); border-radius: var(--m-r); background-color: var(--ds-input-bg, var(--m-bg)); color: var(--m-text); font: inherit; font-size: 13px; max-width: 100%; }
    select { width: 100%; appearance: none; -webkit-appearance: none; padding-right: 30px; background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position: calc(100% - 14px) 50%, calc(100% - 9px) 50%; background-size: 5px 5px; background-repeat: no-repeat; }
    .nm-ico { flex: none; display: inline-grid; place-items: center; width: 38px; height: 38px; border: 1px solid var(--ds-border-strong, var(--m-line)); border-radius: var(--m-r); background: var(--m-bg); color: var(--m-text); cursor: pointer; }
    .nm-ico:hover:not(:disabled) { background: var(--m-soft); }
    .nm-ico:disabled { opacity: .45; cursor: not-allowed; }
    .nm-ico.sm { width: 30px; height: 30px; }
    .nm-ico:focus-visible { outline: 2px solid var(--ds-focus, var(--m-accent)); outline-offset: 2px; }
    .nm-agentrow { display: flex; align-items: center; gap: 8px; } .nm-agentrow select { flex: 1 1 auto; min-width: 0; }
    .nm-drop { display: grid; justify-items: center; align-content: center; gap: 6px; min-height: 104px; padding: 14px; text-align: center; border: 2px dashed var(--ds-border-strong, var(--m-line)); border-radius: 12px; background: var(--m-soft); color: var(--m-muted); cursor: pointer; transition: border-color .12s, background-color .12s; }
    .nm-drop:hover:not(.off), .nm-drop.over { border-color: var(--m-accent); background: color-mix(in srgb, var(--m-accent) 7%, var(--m-bg)); color: var(--m-text); }
    .nm-drop.has { border-style: solid; color: var(--m-text); min-height: 0; padding: 10px 14px; gap: 0 12px; grid-template-columns: auto minmax(0, 1fr); justify-items: start; text-align: left; } .nm-drop.has .nm-drop-ic { grid-row: 1 / span 2; width: 34px; height: 34px; }
    .nm-drop.off { opacity: .55; cursor: not-allowed; }
    .nm-drop:focus-visible { outline: 2px solid var(--ds-focus, var(--m-accent)); outline-offset: 2px; }
    .nm-drop-t { max-width: 100%; overflow-wrap: anywhere; font-size: 13.5px; font-weight: 550; }
    .nm-drop-s { font-size: 12px; color: var(--m-muted); }
    .nm-note { margin: 0; padding: 9px 12px; border: 1px solid var(--m-line); border-radius: 8px; background: var(--m-soft); font-size: 12.5px; line-height: 1.45; }
    .nm-note.good { border-color: color-mix(in srgb, var(--m-good) 40%, var(--m-line)); background: color-mix(in srgb, var(--m-good) 8%, var(--m-bg)); color: var(--m-good); font-weight: 550; }
    .nm-note.bad { border-color: color-mix(in srgb, var(--m-bad) 40%, var(--m-line)); background: color-mix(in srgb, var(--m-bad) 6%, var(--m-bg)); color: var(--m-bad); }
    .nm-kinds { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
    .nm-kinds li { padding: 3px 9px; border: 1px solid color-mix(in srgb, var(--m-bad) 30%, var(--m-line)); border-radius: 999px; background: color-mix(in srgb, var(--m-bad) 5%, var(--m-bg)); font-size: 11.5px; }
    .nm-kinds b { font-variant-numeric: tabular-nums; margin-right: 2px; }
    .nm-table { border: 1px solid var(--m-line); border-radius: 10px; overflow: hidden; }
    .nm-table-head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; padding: 7px 12px; background: var(--m-soft); border-bottom: 1px solid var(--m-line); font-size: 12.5px; }
    .nm-table-head b { margin-right: auto; }
    .nm-scroll { max-height: 210px; overflow: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th { text-align: left; font-size: 11.5px; color: var(--m-muted); font-weight: 600; padding: 6px 10px; border-bottom: 1px solid var(--m-line); white-space: nowrap; position: sticky; top: 0; background: var(--m-soft); z-index: 1; }
    td { padding: 6px 10px; border-top: 1px solid var(--m-line); vertical-align: top; overflow-wrap: anywhere; }
    tbody tr:first-child td { border-top: 0; }
    td.n, th.n { width: 52px; font-variant-numeric: tabular-nums; }
    td small { display: block; color: var(--m-muted); font-size: 11.5px; }
    td.why { color: var(--m-bad); min-width: 180px; }
    .nm-pager { display: flex; justify-content: flex-end; align-items: center; gap: 10px; padding: 7px 12px; border-top: 1px solid var(--m-line); color: var(--m-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .nm-seg { display: inline-flex; padding: 2px; gap: 2px; border: 1px solid var(--m-line); border-radius: var(--m-r); background: var(--m-soft); }
    .nm-seg button { min-height: 32px; border: 0; background: transparent; color: var(--m-muted); border-radius: 6px; padding: 0 12px; font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; }
    .nm-seg button.on { background: var(--m-bg); color: var(--m-text); font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, .1); }
    .nm-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
    .nm-slots { display: grid; grid-template-columns: repeat(auto-fill, minmax(92px, 1fr)); gap: 6px; }
    .nm-slot { min-height: 34px; padding: 0 6px; border: 1px solid var(--m-line); border-radius: 8px; background: var(--m-bg); color: var(--m-text); font: inherit; font-size: 13px; font-variant-numeric: tabular-nums; cursor: pointer; text-align: center; }
    .nm-slot:hover:not(:disabled) { border-color: var(--m-accent); }
    .nm-slot.on { background: var(--m-accent); border-color: var(--m-accent); color: var(--m-on); font-weight: 600; }
    .nm-slot:disabled { cursor: not-allowed; color: var(--m-muted); background: var(--m-soft); text-decoration: line-through; }
    .nm-legend { color: var(--m-muted); font-size: 12px; line-height: 1.45; }
    .nm-sum { border: 1px solid color-mix(in srgb, var(--m-accent) 35%, var(--m-line)); background: color-mix(in srgb, var(--m-accent) 5%, var(--m-bg)); border-radius: 10px; padding: 12px 14px; display: grid; gap: 8px; }
    .nm-done { display: grid; gap: 6px; justify-items: start; }
    .nm-done h3 { margin: 0; font-size: 16px; }
    @keyframes nmIn { from { opacity: 0; transform: translateY(10px) scale(.985); } to { opacity: 1; transform: none; } }
    @keyframes nmFade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes nmRise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    @keyframes nmSlide { from { transform: translateX(-100%); } to { transform: translateX(260%); } }
    @keyframes nmPop { 0% { transform: scale(.6); opacity: 0; } 70% { transform: scale(1.08); opacity: 1; } 100% { transform: none; } }
    .nm-backdrop { animation: nmFade .16s ease-out both; }
    .nm-head { position: relative; align-items: center; padding-bottom: 14px; }
    .nm-prog { position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: var(--m-line); overflow: hidden; pointer-events: none; }
    .nm-prog i { display: block; height: 100%; background: var(--m-accent); transform-origin: left; transition: transform .2s ease-out; }
    .nm-steps { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 12px; color: var(--m-muted); }
    .nm-steps li { display: inline-flex; align-items: center; gap: 6px; }
    .nm-steps li i { display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 999px; border: 1px solid var(--m-line); font-style: normal; font-size: 11px; font-variant-numeric: tabular-nums; }
    .nm-steps li.on { color: var(--m-text); font-weight: 600; }
    .nm-steps li.on i { background: var(--m-accent); border-color: var(--m-accent); color: var(--m-on); }
    .nm-steps li.done i { background: color-mix(in srgb, var(--m-good) 14%, var(--m-bg)); border-color: transparent; color: var(--m-good); }
    .nm-drop-ic { display: inline-grid; place-items: center; width: 42px; height: 42px; border-radius: 999px; background: var(--m-bg); border: 1px solid var(--m-line); color: var(--m-muted); transition: transform .16s ease-out, color .16s, border-color .16s; }
    .nm-drop:hover:not(.off) .nm-drop-ic, .nm-drop.over .nm-drop-ic { transform: translateY(-3px); color: var(--m-accent); border-color: var(--m-accent); }
    .nm-drop.over { border-style: solid; }
    .nm-drop-ic.ok { color: var(--m-good); border-color: color-mix(in srgb, var(--m-good) 45%, var(--m-line)); background: color-mix(in srgb, var(--m-good) 10%, var(--m-bg)); animation: nmPop .22s ease-out both; }
    .nm-ind { position: relative; width: 140px; height: 3px; border-radius: 3px; background: var(--m-line); overflow: hidden; }
    .nm-ind::after { content: ''; position: absolute; inset: 0 auto 0 0; width: 40%; border-radius: 3px; background: var(--m-accent); animation: nmSlide .9s ease-in-out infinite; }
    .nm-hero { display: grid; gap: 7px; padding: 11px 13px; border: 1px solid var(--m-line); border-radius: 10px; background: var(--m-soft); animation: nmRise .2s ease-out both; }
    .nm-hero-n { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .nm-hero-n b { font-size: 24px; line-height: 1; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -.02em; color: var(--m-good); }
    .nm-hero-n span { font-size: 13px; font-weight: 550; color: var(--m-text); }
    .nm-split { height: 6px; border-radius: 6px; background: var(--m-bg); border: 1px solid var(--m-line); overflow: hidden; }
    .nm-split.has-bad { background: color-mix(in srgb, var(--m-bad) 22%, var(--m-bg)); }
    .nm-split i { display: block; height: 100%; border-radius: 6px; background: var(--m-good); transform-origin: left; animation: nmGrow .35s ease-out both; }
    @keyframes nmGrow { from { transform: scaleX(0); } }
    .nm-hero-s { margin: 0; font-size: 12px; color: var(--m-muted); font-variant-numeric: tabular-nums; }
    .nm-hero-s .no { color: var(--m-bad); font-weight: 600; }
    .nm-cv { border: 1px solid var(--m-line); border-radius: 10px; padding: 10px 12px; background: var(--m-soft); display: grid; gap: 8px; animation: nmRise .2s ease-out both; }
    .nm-cv-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
    .nm-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid var(--m-line); background: var(--m-bg); color: var(--m-text); }
    .nm-pill.enr { border-color: color-mix(in srgb, var(--m-good) 40%, var(--m-line)); color: var(--m-good); background: color-mix(in srgb, var(--m-good) 10%, var(--m-bg)); }
    .nm-pill.lkp { border-color: color-mix(in srgb, var(--m-accent) 40%, var(--m-line)); color: var(--m-accent); background: color-mix(in srgb, var(--m-accent) 10%, var(--m-bg)); }
    .nm-table, .nm-note { animation: nmRise .2s ease-out both; }
    .nm-slot { transition: transform .12s ease-out, border-color .12s, background-color .12s; }
    .nm-slot:hover:not(:disabled):not(.on) { transform: translateY(-1px); }
    .nm-sum { animation: nmRise .2s ease-out both; gap: 10px; }
    .nm-sum-h { margin: 0; color: var(--m-muted); } .nm-sum-h b { font-size: 24px; font-weight: 650; color: var(--m-text); font-variant-numeric: tabular-nums; margin-right: 4px; }
    .nm-tl { list-style: none; margin: 0; padding: 0 0 0 18px; display: grid; gap: 10px; position: relative; }
    .nm-tl::before { content: ''; position: absolute; left: 4px; top: 8px; bottom: 8px; width: 1px; background: var(--m-line); }
    .nm-tl li { position: relative; display: grid; gap: 1px; }
    .nm-tl li::before { content: ''; position: absolute; left: -18px; top: 5px; width: 9px; height: 9px; border-radius: 999px; background: var(--m-bg); border: 2px solid var(--m-accent); }
    .nm-tl li:last-child::before { background: var(--m-accent); }
    .nm-tl li span { font-size: 12px; color: var(--m-muted); }
    .nm-tl li b { font-weight: 600; overflow-wrap: anywhere; }
    .nm-tl li small { color: var(--m-muted); font-size: 12px; }
    .nm-done-ic { display: inline-grid; place-items: center; width: 52px; height: 52px; border-radius: 999px; background: color-mix(in srgb, var(--m-good) 12%, var(--m-bg)); color: var(--m-good); animation: nmPop .3s ease-out both; margin-bottom: 4px; }
    @media (prefers-reduced-motion: reduce) { .nm, .nm-backdrop, .nm-hero, .nm-table, .nm-note, .nm-sum, .nm-split i, .nm-drop-ic.ok, .nm-done-ic, .nm-ind::after { animation: none !important; } .nm-prog i, .nm-slot, .nm-drop, .nm-drop-ic { transition: none !important; } }    @media (max-width: 560px) { .nm-body, .nm-head, .nm-foot { padding-left: 14px; padding-right: 14px; } .nm-sum dl { grid-template-columns: minmax(0, 1fr); gap: 0; } .nm-sum dd { margin-bottom: 6px; } .nm-foot .nm-btn { flex: 1 1 100%; } }
  `],
  template: `
    <div class="nm-backdrop" (mousedown)="backdrop($event)">
      <div class="nm" [class.wide]="wide()" role="dialog" aria-modal="true" aria-labelledby="nm-title">
        <div class="nm-head">
          <div>
            <h2 id="nm-title">{{ step() === 3 ? (result()?.scheduled ? 'Campaign scheduled' : 'Campaign started') : 'New campaign' }}</h2>
            @if (step() < 3) {
              <ol class="nm-steps" aria-label="Progress">
                <li [class.on]="step() === 1" [class.done]="step() > 1" [attr.aria-current]="step() === 1 ? 'step' : null"><i>{{ step() > 1 ? '✓' : '1' }}</i>Upload sheet</li>
                <li [class.on]="step() === 2" [attr.aria-current]="step() === 2 ? 'step' : null"><i>2</i>Schedule</li>
              </ol>
            }
          </div>
          <button type="button" class="nm-x" (click)="cancel()" aria-label="Close"><span aria-hidden="true">✕</span></button>
          <div class="nm-prog" aria-hidden="true"><i [style.transform]="'scaleX(' + progress() + ')'"></i></div>
        </div>

        <div class="nm-body">
          @if (error()) { <p class="nm-note bad" role="alert">{{ error() }}</p> }

          @if (step() === 1) {
            <div class="nm-field">
              <label for="nm-agent">Agent</label>
              <div class="nm-agentrow">
                <select id="nm-agent" [value]="agent()" (change)="pickAgent($any($event.target).value)">
                  <option value="">Choose an agent…</option>
                  @for (a of agents(); track a.key) { <option [value]="a.key" [selected]="a.key === agent()">{{ a.label }}</option> }
                </select>
                <button type="button" class="nm-btn" [disabled]="!agent()" (click)="template()" title="Download sample template (.xlsx) for this agent" aria-label="Download template">
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>
                  Template
                </button>
              </div>
              @if (agentInfo(); as a) { <p class="nm-desc">{{ a.description }}</p> }
            </div>

            <div class="nm-field">
              <span class="nm-label">Sheet</span>
              <input #fi type="file" hidden accept=".xlsx,.xls,.csv" (change)="pick($any($event.target).files?.[0]); $any($event.target).value = ''" aria-label="Filled template to upload (.xlsx or .csv)">
              <div class="nm-drop" role="button" tabindex="0" [class.over]="over()" [class.has]="!!file()" [class.off]="!agent()" [attr.aria-disabled]="!agent() || checking()"
                aria-label="Upload your filled sheet: drag and drop it here, or press to browse"
                (click)="agent() && !checking() && fi.click()" (keydown.enter)="agent() && !checking() && fi.click()" (keydown.space)="$event.preventDefault(); agent() && !checking() && fi.click()"
                (dragover)="drag($event, true)" (dragleave)="drag($event, false)" (drop)="drop($event)">
                <span class="nm-drop-ic" [class.ok]="!!file() && !checking()">
                  @if (file() && !checking()) { <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg> }
                  @else { <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V5"/><path d="m7 9 5-5 5 5"/><path d="M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"/></svg> }
                </span>                <span class="nm-drop-t" [attr.role]="checking() ? 'status' : null">{{ checking() ? 'Checking your sheet…' : file()?.name || (agent() ? 'Drag and drop your sheet here, or click to browse' : 'Choose an agent first') }}</span>
                @if (checking()) { <i class="nm-ind" aria-hidden="true"></i> }
                @else if (!file()) { <span class="nm-drop-s">.xlsx or .csv</span> }
                @else { <span class="nm-drop-s">Click or drop another file to replace it</span> }
              </div>
            </div>
            @if (checking()) {
              <div class="nm-hero" aria-live="polite" role="status">
                <div class="nm-hero-n" style="align-items:center">
                  <span>Checking &amp; preparing sheet…</span>
                  <i class="nm-ind" aria-hidden="true"></i>
                </div>
                <p class="nm-hero-s">Reading rows, applying agent rules &amp; lookups, and building outbound call inputs</p>
              </div>
            }
            @if (kept(); as p) {
              @if (!check()) { <p class="nm-note">Nothing was created. The {{ p.lines.length }} problem{{ p.lines.length === 1 ? '' : 's' }} found in {{ p.file }} are saved: <button type="button" class="nm-btn sm" (click)="downloadKept()">Download problem list</button></p> }
            }
            @if (check(); as k) {
              @if (fileWrong(); as why) { <p class="nm-note bad" role="alert">{{ why }}</p> }
              <div class="nm-hero" aria-live="polite">
                <div class="nm-hero-n"><b>{{ k.will_dial }}</b><span>row{{ k.will_dial === 1 ? '' : 's' }} correct</span></div>
                <div class="nm-split" [class.has-bad]="k.bad.length" aria-hidden="true"><i [style.transform]="'scaleX(' + (k.rows ? k.will_dial / k.rows : 0) + ')'"></i></div>
                <p class="nm-hero-s">{{ k.rows }} row{{ k.rows === 1 ? '' : 's' }} read · {{ k.will_dial }} correct@if (k.skipped) { · {{ k.skipped }} filtered out } · <b [class.no]="k.bad.length">{{ k.bad.length }} with problems</b>@if (k.calls && k.calls !== k.will_dial) { · {{ k.calls }} call{{ k.calls === 1 ? '' : 's' }} (rows for one contact share a call) }@if (k.tests) { · {{ k.tests }} test number{{ k.tests === 1 ? '' : 's' }} left out }</p>
                @if (k.wallet; as w) {
                  <p class="nm-hero-s" [style.color]="w.minutes_remaining === 0 ? 'var(--m-bad)' : (k.estimated_minutes || 0) > w.minutes_remaining ? 'var(--m-warn)' : 'var(--m-muted)'">
                    Estimated usage: <b>~{{ k.estimated_minutes || 0 }} mins</b> · Workspace balance: <b>{{ w.minutes_remaining }} mins left</b>
                    @if (w.minutes_remaining === 0) { (Out of minutes — top up in Settings → Billing &amp; minutes) }
                  </p>
                }
              </div>
              @if (k.conversion; as cv) {
                <div class="nm-cv">
                  <div class="nm-cv-top">
                    <b>Agent input preview</b>
                    <span class="nm-pill">{{ cv.label || cv.mode || 'Direct' }}</span>
                    @if (cv.enrichment?.enabled) {
                      <span class="nm-pill enr">Enriched via {{ cv.enrichment?.lookup_key }}</span>
                    }
                    @if (cv.agent_inputs_preview?.length) {
                      <button type="button" class="nm-btn sm" style="margin-left:auto" (click)="showConvPreview.set(!showConvPreview())">
                        {{ showConvPreview() ? 'Hide preview' : 'Show preview' }}
                      </button>
                    }
                  </div>
                  @if (cv.summary) { <p class="nm-hero-s" style="margin:0">{{ cv.summary }}</p> }
                  @if (enrichedTags(cv).length) {
                    <div class="nm-cv-top">
                      @for (c of enrichedTags(cv); track c.key) {
                        <span class="nm-pill" [class.lkp]="c.source === 'lookup'" [class.enr]="c.source !== 'lookup'" [title]="c.enrich_name || c.source">
                          {{ c.key }} ({{ c.source === 'lookup' ? 'Lookup' : c.source === 'enriched_fanout' ? 'Auto-filled (multiple rows)' : 'Auto-filled' }})
                        </span>
                      }
                      @if (extraEnrichedCount(cv) > 0) {
                        <span class="nm-pill">+{{ extraEnrichedCount(cv) }} more</span>
                      }
                    </div>
                  }
                  @if (showConvPreview() && cv.agent_inputs_preview?.length) {
                    <div class="nm-table" style="background:var(--m-bg)">
                      <div class="nm-scroll" style="max-height:175px">
                        <table>
                          <thead>
                            <tr>@for (col of convCols(cv); track col) { <th>{{ col }}@if (isEnrichedCol(cv, col)) { <small>Enriched</small> }</th> }</tr>
                          </thead>
                          <tbody>
                            @for (row of cv.agent_inputs_preview; track $index) {
                              <tr>@for (col of convCols(cv); track col) { <td>{{ row[col] !== '' && row[col] != null ? row[col] : '—' }}</td> }</tr>
                            }
                          </tbody>
                        </table>
                      </div>
                    </div>
                  }
                </div>
              }              @if (k.bad.length) {
                <ul class="nm-kinds" aria-label="Problems by kind">
                  @for (g of groups(); track g.kind) { <li><b>{{ g.count }}</b> {{ g.label }}</li> }
                </ul>
                <div class="nm-table">
                  <div class="nm-table-head">
                    <b>Problems to fix</b>
                    <button type="button" class="nm-ico sm" (click)="downloadBad()" [disabled]="exporting()" [title]="exporting() ? 'Preparing…' : 'Download the problem list'" aria-label="Download the problem list"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg></button>
                  </div>
                  <div class="nm-scroll">
                    <table>
                      <thead><tr><th class="n">Row</th><th>Column</th><th>What is wrong</th><th>What to do</th></tr></thead>
                      <tbody>
                        @for (b of badPage(); track b.row) {
                          <tr><td class="n">{{ b.row }}</td><td>{{ b.column }}<small>{{ nameOf(b) }}</small></td><td class="why">{{ b.reason }}</td><td>{{ b.fix }}</td></tr>
                        }
                      </tbody>
                    </table>
                  </div>
                  @if (badLines().length > PAGE) {
                    <div class="nm-pager">
                      <button type="button" class="nm-btn sm" [disabled]="page() === 0" (click)="page.set(page() - 1)">Previous</button>
                      <span>{{ page() * PAGE + 1 }}–{{ page() * PAGE + badPage().length }} of {{ badLines().length }}</span>
                      <button type="button" class="nm-btn sm" [disabled]="(page() + 1) * PAGE >= badLines().length" (click)="page.set(page() + 1)">Next</button>
                    </div>
                  }
                </div>
              } @else if (k.will_dial) {
                <p class="nm-note good">All rows look good.</p>
              }
              @if (confirming()) {
                <p class="nm-note bad" role="alert"><b>{{ k.bad.length }} invalid row{{ k.bad.length === 1 ? '' : 's' }} will be skipped.</b> {{ k.will_dial }} valid row{{ k.will_dial === 1 ? '' : 's' }} will run; skipped rows remain in results with their reason.</p>
              }
            }
          }

          @if (step() === 2) {
            <div class="nm-field">
              <span class="nm-label">When should it start?</span>
              <div class="nm-seg" role="group" aria-label="When to start">
                <button type="button" [class.on]="mode() === 'now'" [attr.aria-pressed]="mode() === 'now'" (click)="setMode('now')">Run now</button>
                <button type="button" [class.on]="mode() === 'later'" [attr.aria-pressed]="mode() === 'later'" (click)="setMode('later')">Pick a time</button>
              </div>
            </div>
            <div class="nm-two">
              <div class="nm-field">
                <label for="nm-country">Country the calls go to</label>
                <select id="nm-country" (change)="setCountry($any($event.target).value)">
                  @for (c of countries(); track c.code) { <option [value]="c.code" [selected]="c.code === country()">{{ c.name }}</option> }
                </select>
              </div>
              @if (mode() === 'later') {
                <div class="nm-field">
                  <label for="nm-date">Date</label>
                  <input id="nm-date" type="date" [min]="view()?.today || ''" [value]="date()" (change)="setDate($any($event.target).value)">
                </div>
              }
            </div>
            @if (countryInfo(); as ci) { <p class="nm-legend">{{ ci.law }}</p> }

            @if (mode() === 'later') {
              <div class="nm-field">
                <div class="nm-row">
                  <span class="nm-label">Free slots</span>
                  <div class="nm-seg" role="group" aria-label="Time zone">
                    <button type="button" [class.on]="tz() === 'local'" [attr.aria-pressed]="tz() === 'local'" (click)="tz.set('local')">{{ localTz() }}</button>
                    <button type="button" [class.on]="tz() === 'utc'" [attr.aria-pressed]="tz() === 'utc'" (click)="tz.set('utc')">UTC</button>
                  </div>
                </div>
                @if (loadingSlots()) { <span class="nm-desc" role="status">Loading slots…</span> }
                @else if (view(); as v) {
                  @if (v.closed) { <p class="nm-note">{{ v.closed }}</p> }
                  @else {
                    <div class="nm-slots" role="group" aria-label="Start time">
                      @for (s of v.slots; track s.at) {
                        <button type="button" class="nm-slot" [class.on]="slot() === s.at" [disabled]="s.status === 'taken'" [attr.aria-pressed]="slot() === s.at"
                          [title]="s.status === 'taken' ? 'In use on ' + v.line + (s.by ? ' by ' + s.by : '') : 'Start at ' + label(s)" (click)="slot.set(s.at)">{{ label(s) }}</button>
                      }
                    </div>
                    <p class="nm-legend">Open {{ v.hours?.from }}–{{ v.hours?.to }} {{ shortTz(v.tz_label) }}. Crossed-out slots are taken: another agent is calling from the same number ({{ v.line }}) then.</p>
                  }
                }
              </div>
            }

            @if (est(); as e) {
              <div class="nm-sum" aria-live="polite">
                <p class="nm-sum-h"><b>{{ e.calls }}</b> call{{ e.calls === 1 ? '' : 's' }} to place</p>
                <ol class="nm-tl">
                  <li><span>Starts</span><b>{{ startText(e) }}</b></li>
                  <li><span>Done around</span><b>{{ stampIn(e.ends_at, e) }}</b><small>about {{ minutes(e.duration_min) }}{{ e.spans_days ? ', over more than one day' : '' }}</small></li>
                  <li><span>Check back after</span><b>{{ stampIn(e.check_back_at, e) }}</b></li>
                </ol>
                <span class="nm-legend">Times in {{ tz() === 'utc' ? 'UTC' : localTz() }}. Calls only go out inside the country's calling hours.</span>
              </div>
            } @else if (mode() === 'later') { <p class="nm-desc">Pick a free slot to see when the campaign should be done.</p> }
          }

          @if (step() === 3) {
            @if (result(); as r) {
              <div class="nm-done">
                <span class="nm-done-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>
                <h3>{{ r.calls }} call{{ r.calls === 1 ? '' : 's' }} {{ r.scheduled ? 'scheduled' : 'queued' }}</h3>
                <p class="nm-desc">It starts {{ stampIn(r.starts_at, r) }} and should be done around {{ stampIn(r.ends_at, r) }}.</p>
                <p class="nm-desc"><b>Come back after {{ stampIn(r.check_back_at, r) }}</b> to see how the calls went.{{ r.scheduled ? ' It shows in Campaigns when it starts.' : '' }}</p>
              </div>
            }
          }
        </div>

        <div class="nm-foot">
          @if (step() === 1) {
            <button type="button" class="nm-btn" (click)="cancel()">Cancel</button>
            @if (check(); as k) {
              @if (confirming()) {
                <button type="button" class="nm-btn" (click)="confirming.set(false)">Back</button>
                <button type="button" class="nm-btn primary" (click)="goSchedule()">Yes, ignore {{ k.bad.length }} and continue</button>
              } @else if (k.bad.length || fileWrong()) {
                <button type="button" class="nm-btn" [class.primary]="!canContinue()" (click)="fixAndUploadAgain()">Fix and upload again</button>
                @if (canContinue()) { <button type="button" class="nm-btn primary" [disabled]="checking()" (click)="confirming.set(true)">Continue with {{ k.will_dial }} correct row{{ k.will_dial === 1 ? '' : 's' }}</button> }
              } @else {
                <button type="button" class="nm-btn primary" [disabled]="!k.will_dial || checking()" (click)="goSchedule()">Next</button>
              }
            } @else { <button type="button" class="nm-btn primary" disabled>Next</button> }
          }
          @if (step() === 2) {
            <button type="button" class="nm-btn" (click)="step.set(1)">Back</button>
            <button type="button" class="nm-btn primary" [disabled]="busy() || !est() || (mode() === 'later' && !slot())" (click)="start()">{{ busy() ? 'Starting…' : mode() === 'now' ? 'Start campaign' : 'Schedule campaign' }}</button>
          }
          @if (step() === 3) {
            @if (result()?.campaign_id) { <button type="button" class="nm-btn primary" (click)="openCampaign()">View campaign</button> }
            @else { <button type="button" class="nm-btn primary" (click)="finish()">Done</button> }
          }
        </div>
      </div>
    </div>
  `,
})
export class NewCampaignComponent {
  readonly source = input.required<CampaignWizardSource>();
  /** True when a campaign was started or scheduled, so the page behind can refresh. */
  readonly closed = output<boolean>();

  protected readonly PAGE = PAGE;
  protected readonly shortTz = shortTz;
  protected readonly minutes = mins;
  protected readonly step = signal(1);
  protected readonly agents = signal<WizardAgent[]>([]);
  protected readonly agent = signal('');
  protected readonly file = signal<File | null>(null);
  protected readonly check = signal<WizardCheck | null>(null);
  protected readonly checking = signal(false);
  protected readonly error = signal('');
  protected readonly page = signal(0);
  protected readonly exporting = signal(false);
  protected readonly over = signal(false);
  protected readonly countries = signal<WizardCountry[]>([]);
  protected readonly country = signal('IN');
  protected readonly mode = signal<'now' | 'later'>('now');
  protected readonly tz = signal<'local' | 'utc'>('local');
  protected readonly date = signal('');
  protected readonly slot = signal('');
  protected readonly view = signal<WizardSlots | null>(null);
  protected readonly loadingSlots = signal(false);
  protected readonly est = signal<WizardEstimate | null>(null);
  protected readonly busy = signal(false);
  protected readonly result = signal<WizardStarted | null>(null);
  protected readonly showConvPreview = signal(true);
  private slotSeq = 0;
  private estSeq = 0;
  private started = false;

  /** Starts compact; opens up when a table of rows or the grid of slots needs the room. */
  protected readonly wide = computed(() => !!this.check()?.bad.length || !!this.check()?.conversion?.agent_inputs_preview?.length || (this.step() === 2 && this.mode() === 'later'));
  protected convCols(cv: WizardConversionPreview): string[] {
    const first = cv.agent_inputs_preview?.[0];
    return first ? Object.keys(first) : [];
  }
  protected enrichedTags(cv: WizardConversionPreview) {
    return (cv.agent_input_columns || []).filter((c) => c.source !== 'sheet').slice(0, 8);
  }
  protected extraEnrichedCount(cv: WizardConversionPreview): number {
    return Math.max(0, (cv.agent_input_columns || []).filter((c) => c.source !== 'sheet').length - 8);
  }
  protected isEnrichedCol(cv: WizardConversionPreview, col: string): boolean {
    return !!(cv.agent_input_columns || []).find((c) => c.key === col && (c.source === 'enriched' || c.source === 'enriched_fanout'));
  }
  /** 0 to 1 across the whole flow; drawn as a thin bar under the title. */
  protected readonly progress = computed(() => this.step() === 3 ? 1 : this.step() === 2 ? (this.est() ? 0.92 : 0.68) : this.check() ? 0.42 : this.agent() ? 0.2 : 0.06);
  protected readonly agentInfo = computed(() => this.agents().find((a) => a.key === this.agent()) ?? null);
  protected readonly countryInfo = computed(() => this.countries().find((c) => c.code === this.country()) ?? null);
  protected readonly localTz = computed(() => shortTz(this.countryInfo()?.tz_label || this.view()?.tz_label || 'Local'));
  /** Bad rows with the cells of the sheet they came from, so a reader can tell who they are. */
  protected readonly badLines = computed<BadLine[]>(() => {
    const k = this.check(); if (!k) return [];
    const cells = new Map((k.sheet_rows || []).filter((r) => !r.is_dummy).map((r) => [r.row, r.cells]));
    return k.bad.map((b) => { const c = cells.get(b.row) || {}; return { row: b.row, reason: b.reason, cells: c, ...classify(b.reason, c) }; });
  });
  protected readonly confirming = signal(false);
  /** The problem list of a file that was sent back to be fixed, still downloadable after the panel closes. */
  protected readonly kept = signal<{ file: string; columns: string[]; lines: BadLine[] } | null>(null);
  /** Set when the file itself is wrong (template or required columns), so only Fix and upload again is offered. */
  protected readonly fileWrong = computed(() => {
    const k = this.check(); if (!k) return '';
    if (!k.rows) return 'No rows found in this file. Fill in the template and upload it again.';
    if (k.matched && !k.matched.length) return 'This is not the template for this agent: none of its columns were found. Download the template, fill it in and upload again.';
    if (k.missing.some((c) => /phone|mobile/i.test(c))) return 'The phone column is missing. Add a phone column (or enable Input Enrichment on the Agent canvas) and upload again.';
    return '';
  });
  protected readonly canContinue = computed(() => !this.fileWrong() && (this.check()?.will_dial ?? 0) > 0);
  protected readonly groups = computed(() => {
    const n = new Map<ProblemKind, number>(); for (const b of this.badLines()) n.set(b.kind, (n.get(b.kind) ?? 0) + 1);
    return KIND_ORDER.filter((k) => n.has(k)).map((k) => ({ kind: k, label: KIND_LABEL[k], count: n.get(k) ?? 0 }));
  });
  protected readonly badPage = computed(() => this.badLines().slice(this.page() * PAGE, (this.page() + 1) * PAGE));

  constructor() {
    effect(() => { const s = this.source(); untracked(() => {
      s.agents().then((a) => this.agents.set(a)).catch(() => this.error.set('Could not load the agents.'));
      s.countries().then((c) => this.countries.set(c)).catch(() => this.error.set('Could not load the countries.'));
    }); });
    // Free slots for the agent's line, in the picked country and on the picked date.
    effect(() => {
      const on = this.step() === 2 && this.mode() === 'later'; const agent = this.agent(); const country = this.country(); const date = this.date();
      untracked(() => { if (!on || !agent) return; const my = ++this.slotSeq; this.loadingSlots.set(true);
        this.source().slots(agent, country, date).then((v) => { if (my !== this.slotSeq) return; this.view.set(v); if (!date) this.date.set(v.date); if (!v.slots.some((s) => s.at === this.slot() && s.status === 'free')) this.slot.set(''); })
          .catch(() => { if (my === this.slotSeq) this.error.set('Could not load the slots.'); }).finally(() => { if (my === this.slotSeq) this.loadingSlots.set(false); }); });
    });
    // When the campaign should be done: from now, or from the picked slot.
    effect(() => {
      const on = this.step() === 2; const mode = this.mode(); const slot = this.slot(); const country = this.country(); const calls = this.check()?.calls ?? this.check()?.will_dial ?? 0;
      untracked(() => { if (!on || !calls) return; if (mode === 'later' && !slot) { this.est.set(null); return; }
        const my = ++this.estSeq; this.source().estimate({ calls, when: mode === 'now' ? 'now' : slot, country }).then((e) => { if (my === this.estSeq) this.est.set(e); }).catch(() => { if (my === this.estSeq) this.est.set(null); }); });
    });
  }

  protected backdrop(e: MouseEvent): void { if (e.target === e.currentTarget) this.cancel(); }
  protected cancel(): void { this.closed.emit(this.started); }
  protected finish(): void { this.closed.emit(true); }
  protected openCampaign(): void { const id = this.result()?.campaign_id; if (id) { this.closed.emit(true); this.source().opened(id); } }

  protected pickAgent(key: string): void {
    this.agent.set(key); this.file.set(null); this.check.set(null); this.page.set(0); this.error.set('');
  }
  protected drag(e: DragEvent, on: boolean): void { e.preventDefault(); if (this.agent()) this.over.set(on); }
  protected drop(e: DragEvent): void { e.preventDefault(); this.over.set(false); if (!this.agent() || this.checking()) return; const f = e.dataTransfer?.files?.[0]; if (f) void this.pick(f); }
  protected async template(): Promise<void> {
    try { download(await this.source().template(this.agent()), `${(this.agentInfo()?.label || 'agent').replace(/[^A-Za-z0-9]+/g, '_')}_template.xlsx`); } catch { this.error.set('Could not download the template.'); }
  }
  protected async pick(f: File | undefined): Promise<void> {
    this.file.set(f ?? null); this.check.set(null); this.page.set(0); this.error.set(''); this.confirming.set(false); if (!f) return;
    this.checking.set(true);
    try {
      const k = await this.source().check(this.agent(), f); this.check.set(k);
      const main = k.countries?.[0]?.code; if (main && this.countries().some((c) => c.code === main)) this.country.set(main);
    } catch (e) { this.error.set(e instanceof Error ? e.message : 'Could not read that file.'); } finally { this.checking.set(false); }
  }
  protected nameOf(b: BadLine): string { const k = Object.keys(b.cells).find((c) => /name/i.test(c)); return (k && b.cells[k]) || '—'; }
  protected phoneOf(b: BadLine): string { const k = Object.keys(b.cells).find((c) => /phone|mobile/i.test(c)); return (k && b.cells[k]) || ''; }
  protected fixAndUploadAgain(): void {
    const k = this.check();
    if (k?.bad.length) this.kept.set({ file: k.file, columns: (k.columns || []).map((c) => c.key), lines: this.badLines() });
    this.file.set(null); this.check.set(null); this.page.set(0); this.confirming.set(false); this.error.set('');
  }
  protected async downloadKept(): Promise<void> {
    const p = this.kept(); if (!p) return;
    try { download(await this.source().badRows(p.columns, p.lines), 'problem_list.xlsx'); } catch { this.error.set('Could not prepare the problem list.'); }
  }
  protected async downloadBad(): Promise<void> {
    const k = this.check(); if (!k) return; this.exporting.set(true);
    try { download(await this.source().badRows((k.columns || []).map((c) => c.key), this.badLines()), 'problem_list.xlsx'); } catch { this.error.set('Could not prepare the Excel file.'); } finally { this.exporting.set(false); }
  }

  protected goSchedule(): void { this.error.set(''); this.step.set(2); }
  protected setMode(m: 'now' | 'later'): void { this.mode.set(m); if (m === 'now') this.slot.set(''); }
  protected setCountry(c: string): void { this.country.set(c); this.slot.set(''); this.date.set(''); }
  protected setDate(d: string): void { this.date.set(d); this.slot.set(''); }
  protected label(s: WizardSlot): string { return this.tz() === 'utc' ? `${s.utc}${s.utc_day ? ` ${s.utc_day > 0 ? '+' : '−'}${Math.abs(s.utc_day)}d` : ''}` : s.local; }
  protected stampIn(iso: string, e: { offset_min: number }): string { return stamp(iso, this.tz() === 'utc' ? 0 : e.offset_min); }
  protected startText(e: WizardEstimate): string {
    const wait = Date.parse(e.starts_at) - Date.now();
    return this.mode() === 'now' && wait < 120000 ? 'Right away' : `${this.stampIn(e.starts_at, e)}${this.mode() === 'now' ? ' (when calling hours open)' : ''}`;
  }

  protected async start(): Promise<void> {
    const f = this.file(); if (!f || !this.agent()) return; this.busy.set(true); this.error.set('');
    try {
      const r = await this.source().start(this.agent(), f, { when: this.mode() === 'now' ? 'now' : this.slot(), country: this.country() });
      this.result.set(r); this.started = true; this.step.set(3);
    } catch (e) { this.error.set(e instanceof Error ? e.message : 'Could not start the campaign.'); } finally { this.busy.set(false); }
  }
}
