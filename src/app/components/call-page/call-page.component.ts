import { ChangeDetectionStrategy, Component, ElementRef, HostListener, OnDestroy, ViewChild, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NeedDirective } from '../shared-screens/preview';
import { HintComponent } from '../hint/hint.component';
import { AuthService } from '../../services/auth.service';
import { ActivatedRoute, Router } from '@angular/router';
import { copyText } from '../../utils/clipboard';

/**
 * Unified Call Detail view.
 * Clean 3-part layout:
 *  0. Header (agent name, campaign name, caller name, number / PII-redacted number, enrichment lookup field, date, 4 artifact downloads)
 *  1. Left column: Recording player & Transcript
 *  2. Right column: Single 4-tab card (Input | Output | Call details | Metrics)
 */

export interface CallEnrichmentMeta {
  used: boolean;
  field: string;
  value: string;
  name: string;
  mode?: 'single' | 'fanout';
  enriched_fields?: string[];
}

export interface CallFilesMeta {
  has_recording: boolean;
  has_transcript: boolean;
  input_file_name: string;
  output_file_name: string;
}

export interface CallDetail {
  id: string; call_id: string | null; campaign_id: string; agent: string; campaign: string; uploaded_by: string; caller_name: string; phone: string; email: string;
  pii_redacted?: boolean;
  display_phone?: string;
  enrichment?: CallEnrichmentMeta | null;
  files?: CallFilesMeta;
  call_date: string | null; duration_seconds: number | null; retries: number; dials_count: number; call_status: string; status_reason: string; goal_reached: string;
  callback_at: string | null; summary: string; outcome_source?: 'review' | 'person'; changed_by?: string; changed_at?: string | null; change_note?: string; review_status_reason?: string;
  answers: { key: string; label: string; value: string }[]; inputs: { key: string; value: string }[]; transcript: { who: string; text: string; at: string | null }[];
  has_audio: boolean; audio_path: string | null; dials: { n: number; at: string; ring_seconds: number | null; talk_seconds: number | null; result: string; provider: string }[];
  /** Rows that shared this call, each with its own state and the answers saved for it. */
  rows?: { n: number; row: number; say: string; state: string; state_label: string; saved_second: number | null; answer: Record<string, unknown> }[];
  goal_evaluation?: {
    overall: 'positive' | 'negative' | 'partial' | null;
    rollup: string;
    counts: { positive: number; partial: number; negative: number; skipped: number };
    goals: {
      id: string; name: string; outcome: 'positive' | 'negative' | 'partial' | 'skipped'; reason?: string;
      traces: { bucket: string; field: string; op: string; expected: string; actual: string; passed: boolean }[];
    }[];
  } | null;
  timeline: { at: string; type: string; status: string; detail: string }[]; prev_id: string | null; next_id: string | null; position: number; of: number; outcome_options: string[];
}
/** The contact memory brief the agent got before the call. */
export interface CallMemory { on: boolean; calls: number; lines: string[]; variable: string; last?: { id: string; date: string; result: string; campaign: string }[] }
/** One step (stt, llm, or tts) inside a cascaded conversation turn. */
export interface CallDiagnosticStep {
  stage: 'stt' | 'llm' | 'tts';
  vendor: string;
  model: string;
  first_output_ms: number;
  total_ms: number;
  status: 'ok' | 'empty' | 'error' | 'cancelled';
  error_kind: string | null;
  audio_ms: number;
  chars: number;
  tool_calls: string[];
}

/** Per-turn cascaded timing and step breakdown inside CallDiagnostics. */
export interface CallDiagnosticTurn {
  n: number;
  kind: 'caller' | 'system';
  outcome: 'spoken' | 'silent' | 'empty_transcript' | 'error' | 'superseded';
  text: string;
  speech_ms: number;
  vad_hangover_ms: number;
  handoff_ms: number;
  stt_ms: number;
  llm_ms: number;
  tts_first_chunk_ms: number;
  wire_ms: number;
  response_ms: number;
  orchestrator_gap_ms?: number;
  ttfa_ms: number | null;
  total_ms: number;
  interrupted: boolean;
  listen_ms: number;
  think_ms: number;
  speak_ms: number;
  steps?: CallDiagnosticStep[];
}

/** Diagnostics for one call, for the technical reader. */
export interface CallDiagnostics {
  summary: {
    p50_ms: number | null;
    p90_ms: number | null;
    ttfa_p50_ms?: number | null;
    ttfa_p95_ms?: number | null;
    greeting_ttfa_ms?: number | null;
    response_p50_ms?: number | null;
    turns: number;
    empty_transcripts?: number;
    superseded?: number;
    errors?: number;
    interruptions: number;
    slow_turns: number;
    talk_ratio?: number;
    avg_tts_chars?: number;
    packet_loss_pct?: number;
    jitter_ms?: number;
    cost_usd?: number;
    cost_inr?: number;
    stage_cost?: { stt: number; llm: number; tts: number; telephony: number };
  };
  turns: CallDiagnosticTurn[];
  tools: { name: string; at: string; args: Record<string, unknown>; status: number; ms: number; result: string }[];
  ivr: { at: string; detected: string; action: string; after_ms: number } | null;
  ended: { code: string; text: string }; guardrail: string; rerun: { at: string; by: string; result: string } | null;
  dials: { n: number; at: string; ring_seconds: number | null; talk_seconds: number | null; result: string; provider: string; sip: number }[];
  dnc: { reason: string; at: string } | null;
}
/** A message the page suggests for this call, by its status. */
export interface StepMessage { key: string; channel: 'whatsapp' | 'email'; title: string; text: string; attach_vcard?: boolean; callback_cta?: boolean }
/** What happens next for a call: when it is called again and what to send. Messages are recorded by the demo, not sent. */
export interface CallSteps {
  rule: { schedule: string; base_minutes: number; retries: number; from: string; to: string; skip_sunday: boolean; avoid_lunch: boolean; avoid_saturday?: boolean; prefer_prime_slots?: boolean; branded_name?: string };
  retry: { label: string; plan: string[]; left: number } | null;
  messages: StepMessage[];
  sent: { channel: 'whatsapp' | 'email'; key: string; text: string; at: string; by: string; to: string }[];
  caller_id: string;
  branded_caller?: { number: string; name: string; call_reason: string; providers: { key: string; label: string; badge: string }[] };
  vcard?: string;
  dnc?: { reason: string; at: string } | null;
  result_rule?: { key: string; label: string; act: 'retry' | 'stop' | 'callback'; tries: number; gap: number | null; message: 'none' | 'whatsapp' | 'both' } | null;
  voicemail_script?: string | null;
  fast_hook_script?: string | null;
  /** The number's country and its calling rules (Settings › Calling rules). */
  country?: { code: string; name: string; tz_label: string; hours_today: string; register: string; on_register: boolean; register_action: 'block' | 'warn' };
}
export interface CallPageSource {
  detail(id: string): Promise<CallDetail>;
  steps?(id: string): Promise<CallSteps>;
  openSupplier?(phone: string): void;
  diagnostics?(id: string): Promise<CallDiagnostics>;
  memory?(id: string): Promise<CallMemory>;
  sendMessage?(id: string, m: { channel: string; key: string; text: string }): Promise<CallSteps>;
  audio(path: string): Promise<Blob>;
  inputFile?(id: string): Promise<Blob>;
  outputFile?(id: string): Promise<Blob>;
  changeOutcome(id: string, statusReason: string, note: string): Promise<CallDetail>;
  home: string;
  base: string;
}

const COLORS: Record<string, string> = {
  success: 'var(--ds-success, #16a34a)',
  not_successful: 'var(--ds-danger, #dc2626)',
  no_conversation: 'var(--ds-info, #7c3aed)',
  not_picked_up: 'var(--ds-warning, #d97706)',
  in_progress: 'var(--ds-text-muted, #78716c)',
  not_planned: 'var(--ds-text-disabled, #a8a29e)',
};

type RightTab = 'input' | 'output' | 'details' | 'metrics';

@Component({
  selector: 'app-call-page',
  standalone: true,
  imports: [NeedDirective, HintComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cp" [class.cp-busy]="loading()">
      <!-- Top Bar: Dynamic Back (Campaign / Call logs) + Compact < 1 / 24 > Pager -->
      <div class="cp-bar">
        <button type="button" class="cp-btn cp-back" (click)="back()">
          <span aria-hidden="true">←</span>
          <span>{{ backLabel() }}</span>
        </button>

        <span class="cp-grow"></span>

        @if (d(); as c) {
          @if (c.of > 1) {
            <div class="cp-pager" role="navigation" aria-label="Call navigation">
              <button type="button" class="cp-arrow" [disabled]="!c.prev_id" (click)="go(c.prev_id)" aria-label="Previous call" title="Previous call (← or k)">‹</button>
              <span class="cp-pos">{{ c.position }} / {{ c.of }}</span>
              <button type="button" class="cp-arrow" [disabled]="!c.next_id" (click)="go(c.next_id)" aria-label="Next call" title="Next call (→ or j)">›</button>
            </div>
          }
        }
      </div>

      @if (error()) { <p class="cp-note bad" role="alert">{{ error() }}</p> }

      @if (d(); as c) {
        <!-- 0. Header: Agent, Campaign, Name, Number (PII-redacted if enabled), Enrichment Lookup, Date, & 4 Artifacts -->
        <header class="cp-header-card">
          <div class="cp-header-top">
            <div class="cp-context-line">
              <span class="cp-agent-tag">{{ c.agent }}</span>
              <span class="cp-sep" aria-hidden="true">·</span>
              <span class="cp-campaign-name">{{ c.campaign || 'Call Console' }}</span>
            </div>
            <div class="cp-chips">
              <span class="cp-chip cp-chip-strong"><i [style.background]="color()"></i>{{ c.call_status }}</span>
              <span class="cp-chip" [class]="'cp-chip cp-out-' + outcomeTone()">{{ outcomeLabel() }}</span>
            </div>
          </div>

          <div class="cp-identity-row">
            <div class="cp-avatar" aria-hidden="true">{{ initials(c.caller_name || displayPhone(c)) }}</div>
            <div class="cp-identity-copy">
              <h1 class="cp-title">{{ c.caller_name || displayPhone(c) || 'Unknown caller' }}</h1>
              <div class="cp-meta-row">
                @if (c.caller_name) { <span class="cp-phone mono">{{ displayPhone(c) || '—' }}</span> }
                @if (c.pii_redacted) {
                  <span class="cp-pill-pii" title="Number masked by workspace PII policy">PII redacted</span>
                }
                @if (c.enrichment; as enr) {
                  @if (enr.used) {
                    <span class="cp-sep" aria-hidden="true">·</span>
                    <span class="cp-pill-enrich" [title]="'Enriched via ' + enr.name">
                      <span class="mono">{{ enr.field }}</span>: <b>{{ enr.value || '—' }}</b>
                    </span>
                  }
                }
                @if (c.call_date) {
                  <span class="cp-sep" aria-hidden="true">·</span>
                  <span class="cp-date">{{ when(c.call_date) }}</span>
                }
              </div>
            </div>
          </div>

          <!-- 1c. 4 Artifact Downloads: Recording, Transcript, Input (before conversion), Output (after conversion) -->
          <div class="cp-artifacts" role="group" aria-label="Call files">
            <span class="cp-artifacts-label">Call files</span>
            <button type="button" class="cp-file-btn" [disabled]="!c.has_audio || !audioUrl()" (click)="downloadRecording(c)" title="Download call audio recording (.wav)">
              Recording (.wav)
            </button>
            <button type="button" class="cp-file-btn" [disabled]="!c.transcript.length" (click)="downloadTranscript()" title="Download call transcript (.txt)">
              Transcript (.txt)
            </button>
            <button need="calls:export" type="button" class="cp-file-btn" [disabled]="fileBusy() === 'input'" (click)="downloadInputFile(c)" title="Download original uploaded row (.xlsx)">
              {{ fileBusy() === 'input' ? 'Downloading…' : 'Input file (.xlsx)' }}
            </button>
            <button need="calls:export" type="button" class="cp-file-btn" [disabled]="fileBusy() === 'output'" (click)="downloadOutputFile(c)" title="Download final call results (.xlsx)">
              {{ fileBusy() === 'output' ? 'Downloading…' : 'Output file (.xlsx)' }}
            </button>
          </div>
        </header>

        <!-- Main Workspace Grid: Left (1. Recording + 2. Transcript) | Right (3. 4-Tab Card) -->
        <div class="cp-clean-grid">
          <!-- Left Column: 1. Recording & 2. Transcript -->
          <div class="cp-col">
            <!-- 1. Recording -->
            <section class="cp-card" aria-label="Recording">
              <div class="cp-card-head">
                <h2>Recording</h2>
                @if (c.has_audio) {
                  <span class="cp-badge-count">{{ mmss(c.duration_seconds) }}</span>
                }
                <span class="cp-grow"></span>
                @if (audioUrl()) {
                  <button type="button" class="cp-link" (click)="downloadRecording(c)">Download .wav</button>
                }
              </div>
              @if (c.has_audio) {
                @if (audioUrl()) {
                  <audio #audioEl controls [src]="audioUrl()" preload="metadata"></audio>
                } @else if (audioError()) {
                  <p class="cp-muted">Recording unavailable for this call.</p>
                } @else {
                  <p class="cp-muted">Loading recording…</p>
                }
              } @else {
                <p class="cp-muted">No recording captured ({{ c.call_status }}).</p>
              }
            </section>

            <!-- 2. Transcript -->
            <section class="cp-card" aria-label="Transcript">
              <div class="cp-card-head">
                <h2>Transcript</h2>
                <span class="cp-badge-count">{{ c.transcript.length }} turns</span>
                <span class="cp-grow"></span>
                @if (c.transcript.length) {
                  <button type="button" class="cp-link" (click)="copyTranscript()">{{ copied() ? 'Copied' : 'Copy' }}</button>
                  <button type="button" class="cp-link" (click)="downloadTranscript()">Download .txt</button>
                }
              </div>
              @if (c.transcript.length) {
                <div class="cp-turns">
                  @for (t of c.transcript; track $index) {
                    <div class="cp-turn" [class.agent]="t.who === 'Agent'">
                      <div class="cp-turn-head">
                        <b>{{ t.who }}</b>
                        @if (t.at) { <small class="mono">{{ shortTime(t.at) }}</small> }
                      </div>
                      <span>{{ t.text }}</span>
                    </div>
                  }
                </div>
              } @else {
                <p class="cp-muted">No conversation transcript recorded for this call.</p>
              }
            </section>
          </div>

          <!-- Right Column: 3. 4-Tab Card (Input, Output, Call details, Metrics) -->
          <section class="cp-card cp-right-card" aria-label="Call inspector">
            <div class="cp-tablist" role="tablist" aria-label="Call data tabs">
              <button type="button" role="tab" [class.on]="rightTab() === 'input'" [attr.aria-selected]="rightTab() === 'input'" (click)="setRightTab('input', c.id)">
                Input <span class="cp-tab-n">{{ c.inputs.length }}</span>
              </button>
              <button type="button" role="tab" [class.on]="rightTab() === 'output'" [attr.aria-selected]="rightTab() === 'output'" (click)="setRightTab('output', c.id)">
                Output <span class="cp-tab-n">{{ c.answers.length }}</span>
              </button>
              <button type="button" role="tab" [class.on]="rightTab() === 'details'" [attr.aria-selected]="rightTab() === 'details'" (click)="setRightTab('details', c.id)">
                Call details <span class="cp-tab-n">{{ c.dials_count || c.dials.length || 0 }}</span>
              </button>
              <button type="button" role="tab" [class.on]="rightTab() === 'metrics'" [attr.aria-selected]="rightTab() === 'metrics'" (click)="setRightTab('metrics', c.id)">
                Metrics
              </button>
            </div>

            <!-- Tab 1: Input -->
            @if (rightTab() === 'input') {
              <div class="cp-tab-panel" role="tabpanel">
                <div class="cp-panel-bar">
                  <div>
                    <b class="cp-panel-title">Pre-call input</b>
                    @if (c.enrichment; as enr) {
                      @if (enr.used) {
                        <div class="cp-muted">Lookup key <span class="mono">{{ enr.field }}={{ enr.value || '—' }}</span> via {{ enr.name }}</div>
                      }
                    }
                  </div>
                  <button need="calls:export" type="button" class="cp-btn cp-btn-sm" [disabled]="fileBusy() === 'input'" (click)="downloadInputFile(c)">
                    {{ fileBusy() === 'input' ? 'Downloading…' : 'Input file (.xlsx)' }}
                  </button>
                </div>

                @if (c.inputs.length) {
                  <div class="cp-kv-cards">
                    @for (i of c.inputs; track i.key) {
                      <div class="cp-kv-item" [class.cp-kv-wide]="(i.value || '').length > 36">
                        <div class="cp-kv-top">
                          <span class="cp-kv-k">{{ i.key.replaceAll('_', ' ') }}</span>
                          @if (isLookupField(i.key, c)) {
                            <span class="cp-tag-lookup">Lookup ID</span>
                          } @else if (isEnrichedField(i.key, c)) {
                            <span class="cp-tag-enriched">Enriched</span>
                          }
                        </div>
                        <b class="cp-kv-v">{{ i.value }}</b>
                      </div>
                    }
                  </div>
                } @else {
                  <p class="cp-muted">No input variables recorded for this call.</p>
                }
              </div>
            }

            <!-- Tab 2: Output -->
            @if (rightTab() === 'output') {
              <div class="cp-tab-panel" role="tabpanel">
                <div class="cp-panel-bar">
                  <div>
                    <b class="cp-panel-title">Post-call output</b>
                    <div class="cp-muted">{{ c.answers.length }} captured field{{ c.answers.length === 1 ? '' : 's' }}</div>
                  </div>
                  <div class="cp-chips">
                    @if (answered() && hasTalked() && !editing()) {
                      <button need="calls:edit" type="button" class="cp-btn cp-btn-sm" (click)="startEdit()">Change outcome</button>
                    }
                    <button need="calls:export" type="button" class="cp-btn cp-btn-sm" [disabled]="fileBusy() === 'output'" (click)="downloadOutputFile(c)">
                      {{ fileBusy() === 'output' ? 'Downloading…' : 'Output file (.xlsx)' }}
                    </button>
                  </div>
                </div>

                @if (answered() && editing()) {
                  <div class="cp-edit-bar">
                    <b>Change outcome</b>
                    <select [value]="pick()" (change)="pick.set($any($event.target).value)" aria-label="Outcome">
                      @for (o of c.outcome_options; track o) { <option [value]="o" [selected]="o === pick()">{{ formatOutcomeOption(o) }}</option> }
                    </select>
                    <input type="text" placeholder="Reason or note…" [value]="note()" (input)="note.set($any($event.target).value)" aria-label="Note">
                    <button type="button" class="cp-btn cp-btn-sm" (click)="editing.set(false)">Cancel</button>
                    <button type="button" class="cp-btn cp-btn-sm cp-primary" (click)="saveOutcome()">Save</button>
                  </div>
                }

                @if (hasTalked()) {
                  <div class="cp-summary-box">
                    <span class="cp-summary-k">Summary</span>
                    <p>{{ c.summary || reasonText() }}</p>
                  </div>
                } @else {
                  <div class="cp-note">
                    No conversation occurred on this call (<b>{{ c.call_status }}</b> · {{ c.status_reason || 'No answer' }}).
                  </div>
                }

                @if (c.goal_evaluation; as ge) {
                  @if (ge.goals.length) {
                    <div class="cge-box">
                      <div class="cge-summary">
                        <span class="cp-chip" [class.good]="c.goal_reached === 'Yes'">Goal: {{ c.goal_reached }}</span>
                        @for (g of ge.goals; track g.id) {
                          <span class="cg-pill" [class.pos]="g.outcome === 'positive'" [class.par]="g.outcome === 'partial'" [class.neg]="g.outcome === 'negative'" [title]="g.reason || g.outcome">
                            {{ g.name }}: {{ g.outcome === 'positive' ? 'Positive' : g.outcome === 'negative' ? 'Negative' : g.outcome === 'skipped' ? 'Skipped' : 'Partial' }}
                          </span>
                        }
                      </div>
                    </div>
                  }
                }

                @if (c.answers.length) {
                  <div class="cp-kv-cards">
                    @for (a of c.answers; track a.key) {
                      <div class="cp-kv-item out" [class.cp-kv-wide]="formatAnswer(a, c).length > 36">
                        <span class="cp-kv-k">{{ a.label }}</span>
                        <b class="cp-kv-v">{{ formatAnswer(a, c) }}</b>
                      </div>
                    }
                  </div>
                } @else {
                  <p class="cp-muted">No structured answers extracted for this call.</p>
                }

                @if (c.rows?.length) {
                  <div class="cp-subblock">
                    <h3>Per-row extraction ({{ c.rows!.length }} rows)</h3>
                    <div class="cp-scroll">
                      <table class="cp-tbl">
                        <thead><tr><th>Row</th><th>About</th><th>State</th><th>Saved at</th><th>Answer</th></tr></thead>
                        <tbody>
                          @for (r of c.rows; track r.row) {
                            <tr>
                              <td>{{ r.row }}</td>
                              <td class="cp-cut" [title]="r.say || '—'">{{ r.say || '—' }}</td>
                              <td><span class="cp-pill">{{ r.state_label }}</span></td>
                              <td>{{ r.saved_second != null ? r.saved_second + 's' : '—' }}</td>
                              <td>{{ rowAnswer(r.answer) }}</td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  </div>
                }
              </div>
            }

            <!-- Tab 3: Call details -->
            @if (rightTab() === 'details') {
              <div class="cp-tab-panel" role="tabpanel">
                @if (inRetryOrCallback()) {
                  <div class="cp-prog-banner" role="status">
                    <span class="cp-prog-dot" aria-hidden="true"></span>
                    <div class="cp-prog-copy">
                      <b>{{ c.callback_at ? 'Scheduled callback: ' + c.callback_at : c.call_status === 'In progress' ? 'Retry queue active' : 'Callback / retry scheduled' }}</b>
                      <span>
                        @if (steps()?.retry?.plan?.length) {
                          Next dial: {{ when(steps()!.retry!.plan[0]) }} ({{ steps()!.retry!.left }} attempt{{ steps()!.retry!.left === 1 ? '' : 's' }} left)
                        } @else {
                          {{ c.status_reason || 'Waiting for next dial window' }}
                        }
                      </span>
                    </div>
                  </div>
                }

                @if (c.outcome_source === 'person') {
                  <p class="cp-note">Outcome updated by {{ c.changed_by }}@if (c.changed_at) { on {{ when(c.changed_at) }} }: "{{ c.review_status_reason }}" → "{{ c.status_reason }}"@if (c.change_note) { · {{ c.change_note }} }</p>
                }

                <div class="cp-kv">
                  <span>Status</span><b>{{ c.call_status }} · {{ c.status_reason || '—' }}</b>
                  <span>Outcome</span><b>{{ outcomeLabel() }} (Goal: {{ c.goal_reached || '—' }})</b>
                  <span>Caller</span><b>{{ c.caller_name || '—' }} ({{ displayPhone(c) || '—' }})</b>
                  @if (c.email) { <span>Email</span><b>{{ c.email }}</b> }
                  @if (c.enrichment; as enr) {
                    @if (enr.used) {
                      <span>Enrichment</span><b>{{ enr.field }} = {{ enr.value || '—' }} ({{ enr.name }})</b>
                    }
                  }
                  @if (c.uploaded_by) { <span>Uploaded by</span><b>{{ c.uploaded_by }}</b> }
                  @if (source().openSupplier && c.phone) {
                    <span>History</span>
                    <b><button type="button" class="cp-linkbtn" (click)="source().openSupplier!(c.phone)">Open Supplier 360 ↗</button></b>
                  }
                </div>

                <div class="cp-subblock">
                  <h3>Dial attempts ({{ c.dials.length }})</h3>
                  @if (c.dials.length) {
                    <div class="cp-scroll">
                      <table class="cp-tbl">
                        <thead><tr><th>#</th><th>Time</th><th>Ring</th><th>Talk</th><th>Result</th><th>Provider</th></tr></thead>
                        <tbody>
                          @for (x of c.dials; track x.n) {
                            <tr><td><b>#{{ x.n }}</b></td><td>{{ when(x.at) }}</td><td>{{ x.ring_seconds ?? '—' }}s</td><td>{{ x.talk_seconds ?? 0 }}s</td><td>{{ x.result || '—' }}</td><td class="cp-muted">{{ x.provider || '—' }}</td></tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  } @else {
                    <p class="cp-muted">No dial attempts recorded.</p>
                  }
                </div>

                @if (memory(); as mem) {
                  @if (mem.on && (mem.lines.length || mem.last?.length)) {
                    <div class="cp-subblock">
                      <h3>Prior contact memory ({{ mem.calls }} call{{ mem.calls === 1 ? '' : 's' }})</h3>
                      @if (mem.lines.length) {
                        <ul class="cp-mem">@for (l of mem.lines; track $index) { <li>{{ l }}</li> }</ul>
                      }
                      @if (mem.last?.length) {
                        <div class="cp-rows">@for (x of mem.last!; track x.id) { <div class="cp-row"><span class="cp-muted">{{ when(x.date) }}</span><button type="button" class="cp-linkbtn" (click)="go(x.id)">{{ x.result }}</button><span class="cp-muted">{{ x.campaign }}</span></div> }</div>
                      }
                    </div>
                  }
                }

                @if (steps(); as st) {
                  <div class="cp-subblock">
                    <h3>Follow-up &amp; retry plan</h3>
                    @if (st.dnc; as dn) { <p class="cp-note bad">On do-not-call list: {{ dn.reason }}.</p> }
                    @if (st.result_rule; as rr) { <p class="cp-muted">Rule "{{ rr.label }}": {{ rr.act === 'stop' ? 'stops calling' : rr.act === 'callback' ? 'schedules callback' : 'retries ' + rr.tries + ' more time(s)' }}.</p> }
                    @if (st.messages.length) {
                      <div class="cp-seg" role="group" aria-label="Channel">
                        @for (ch of channels(st); track ch) { <button type="button" [class.on]="channel() === ch" [attr.aria-pressed]="channel() === ch" (click)="channel.set(ch)">{{ ch === 'whatsapp' ? 'WhatsApp' : 'Email' }}</button> }
                      </div>
                      @for (m of shown(st); track m.key + m.channel) {
                        <div class="cp-msg">
                          <div class="cp-msg-head"><b>{{ m.title }}</b><span class="cp-muted">to {{ m.channel === 'email' ? (c.email || 'no email') : (displayPhone(c) || '—') }}</span></div>
                          <textarea [rows]="m.channel === 'email' ? 4 : 3" [value]="draft(m)" (input)="setDraft(m, $any($event.target).value)" [attr.aria-label]="m.title"></textarea>
                          <div class="cp-msg-foot"><span class="cp-muted">From {{ m.channel === 'email' ? 'workspace notifications' : st.caller_id }}</span><span class="cp-grow"></span>
                            <button type="button" class="cp-btn cp-btn-sm cp-primary" [disabled]="sending() || (m.channel === 'email' && !c.email)" (click)="send(m)">{{ m.channel === 'email' ? 'Send email' : 'Send on WhatsApp' }}</button></div>
                        </div>
                      }
                    }
                    @if (st.sent.length) {
                      <div class="cp-rows">@for (x of st.sent; track $index) { <div class="cp-row"><span class="cp-muted">{{ when(x.at) }}</span><span>{{ x.channel === 'email' ? 'Email' : 'WhatsApp' }} to {{ x.to }}</span><span class="cp-muted">by {{ x.by }}</span></div> }</div>
                    }
                  </div>
                }
              </div>
            }

            <!-- Tab 4: Metrics -->
            @if (rightTab() === 'metrics') {
              <div class="cp-tab-panel" role="tabpanel">
                <div class="cp-metrics-grid">
                  <div class="cp-stat"><span>Talk duration</span><b>{{ mmss(c.duration_seconds) }}</b></div>
                  <div class="cp-stat"><span>Dials attempted</span><b>{{ c.dials_count || c.dials.length || 0 }}</b></div>
                  <div class="cp-stat"><span>Total ring time</span><b>{{ totalRingSeconds() }}s</b></div>
                  <div class="cp-stat"><span>Transcript turns</span><b>{{ c.transcript.length }}</b></div>
                </div>

                @if (diag(); as dg) {
                  <div class="cp-subblock">
                    <div class="cp-panel-bar">
                      <h3>Speed &amp; conversation quality</h3>
                      <button type="button" class="cp-btn cp-btn-sm" (click)="showTechDiag.set(!showTechDiag())">
                        {{ showTechDiag() ? 'Hide technical diagnostics' : 'Technical diagnostics' }}
                      </button>
                    </div>
                    <div class="cp-kv">
                      <span>Ended</span><b>{{ dg.ended.text }}</b>
                      <span>Guardrail</span><b>{{ dg.guardrail }}</b>
                      @if (dg.dnc) { <span>Do-not-call</span><b>{{ dg.dnc.reason }}</b> }
                    </div>
                    @if (dg.ivr; as iv) { <p class="cp-note">Phone menu at {{ iv.at }}: {{ iv.detected }}. {{ iv.action }} after {{ (iv.after_ms / 1000).toFixed(1) }} s.</p> }
                    @if (dg.turns.length && showTechDiag()) {
                      <div class="cp-diag-strip">
                        <div class="cp-diag-pill">
                          <span>Answer time <app-hint text="Median response time (p50) and p95, plus greeting speed."></app-hint></span>
                          <b>{{ dg.summary.ttfa_p50_ms ?? dg.summary.p50_ms ?? '—' }} ms</b>
                          <small class="cp-muted">p95 {{ dg.summary.ttfa_p95_ms ?? dg.summary.p90_ms ?? '—' }} ms · greet {{ dg.summary.greeting_ttfa_ms ?? '—' }} ms</small>
                        </div>
                        <div class="cp-diag-pill">
                          <span>Where time went <app-hint text="Median stage time across Listen, Think, and Speak."></app-hint></span>
                          <b>{{ dg.summary.response_p50_ms ?? '—' }} ms</b>
                          <small class="cp-muted">{{ stageSummaryLine(dg) }}</small>
                        </div>
                        <div class="cp-diag-pill">
                          <span>Quality &amp; turns <app-hint text="Caller turns, interruptions, missed listen turns, and errors."></app-hint></span>
                          <b>{{ dg.summary.turns }} turns · {{ dg.summary.slow_turns }} slow</b>
                          <small [class.cp-warn]="(dg.summary.errors || 0) > 0">{{ dg.summary.interruptions }} intr · {{ dg.summary.errors ?? 0 }} err</small>
                        </div>
                        <div class="cp-diag-pill">
                          <span>Cost &amp; talk <app-hint text="Estimated call spend and talk ratio."></app-hint></span>
                          <b>{{ dg.summary.cost_inr != null ? ('₹' + dg.summary.cost_inr.toFixed(2)) : '—' }}</b>
                          <small class="cp-muted">Balance {{ dg.summary.talk_ratio ?? '—' }}x</small>
                        </div>
                      </div>
                      <div class="cp-scroll">
                        <table class="cp-tbl">
                          <thead><tr><th>#</th><th>Turn</th><th>Listen</th><th>Think</th><th>Speak</th><th>Total</th><th>Result</th></tr></thead>
                          <tbody>
                            @for (t of dg.turns; track t.n) {
                              <tr class="cp-turn-row" [class.cp-slow]="(t.ttfa_ms || 0) > 1400" (click)="toggleTurn(t.n)">
                                <td>{{ expandedTurn() === t.n ? '▾' : '▸' }} <b>{{ t.n }}</b></td>
                                <td>
                                  <div class="cp-wf-bar" [title]="turnBuilderTitle(t)">
                                    <span [style.width.%]="stagePct(t, t.stt_ms)" style="background:#0284c7"></span>
                                    <span [style.width.%]="stagePct(t, t.llm_ms)" style="background:#7c3aed"></span>
                                    <span [style.width.%]="stagePct(t, t.tts_first_chunk_ms)" style="background:#059669"></span>
                                  </div>
                                  <small class="cp-muted cp-cut">{{ t.text || '—' }}</small>
                                </td>
                                <td>{{ t.stt_ms ? (t.stt_ms + ' ms') : '—' }}</td>
                                <td>{{ t.llm_ms ? (t.llm_ms + ' ms') : '—' }}</td>
                                <td>{{ t.tts_first_chunk_ms ? (t.tts_first_chunk_ms + ' ms') : '—' }}</td>
                                <td><b>{{ t.ttfa_ms != null ? (t.ttfa_ms + ' ms') : '—' }}</b></td>
                                <td><span [class.cp-ok]="t.outcome === 'spoken'" [class.cp-warn]="t.outcome !== 'spoken'">{{ turnOutcomeLabel(t.outcome) }}</span></td>
                              </tr>
                              @if (expandedTurn() === t.n) {
                                <tr><td colspan="7" class="cp-step-box">
                                  <div class="cp-cut" style="max-width:none; white-space:normal; margin-bottom:6px"><b>Agent said:</b> {{ t.text || '—' }}</div>
                                  @if (t.steps?.length) {
                                    <table class="cp-tbl">
                                      <thead><tr><th>Stage</th><th>Vendor &amp; Model</th><th>First sound</th><th>Total</th><th>Status</th><th>Tools</th></tr></thead>
                                      <tbody>
                                        @for (st of t.steps ?? []; track st.stage + st.model) {
                                          <tr>
                                            <td><b>{{ stageLabel(st.stage) }}</b></td>
                                            <td>{{ st.vendor }} · <code>{{ st.model }}</code></td>
                                            <td>{{ st.first_output_ms }} ms</td>
                                            <td>{{ st.total_ms }} ms</td>
                                            <td><span [class.cp-ok]="st.status === 'ok'" [class.cp-warn]="st.status !== 'ok'">{{ st.status }}</span></td>
                                            <td>{{ st.tool_calls.length ? st.tool_calls.join(', ') : '—' }}</td>
                                          </tr>
                                        }
                                      </tbody>
                                    </table>
                                  }
                                </td></tr>
                              }
                            }
                          </tbody>
                        </table>
                      </div>
                    }
                    @if (dg.tools.length && showTechDiag()) {
                      <h3>Tool calls ({{ dg.tools.length }})</h3>
                      @for (tc of dg.tools; track tc.name + tc.at) {
                        <div class="cp-tool">
                          <code>{{ tc.name }}({{ args(tc.args) }})</code>
                          <span [class.cp-ok]="tc.status < 300" [class.cp-warn]="tc.status >= 300">{{ tc.status }}</span>
                          <span class="cp-muted">{{ tc.ms }} ms</span>
                          <span>{{ tc.result }}</span>
                        </div>
                      }
                    }
                  </div>
                } @else if (diagLoading()) {
                  <p class="cp-muted">Loading call metrics…</p>
                } @else if (source().diagnostics) {
                  <p class="cp-muted">No per-turn timing diagnostics captured for this call.</p>
                }
              </div>
            }
          </section>
        </div>
      } @else if (!error()) {
        <p class="cp-muted" role="status">Loading call…</p>
      }
    </div>
  `,
  styles: [`
    :host {
      display: block;
      --cp-text: var(--ds-text, #0c0a09);
      --cp-muted: var(--ds-text-muted, #5c5752);
      --cp-line: var(--ds-border, #e7e5e2);
      --cp-bg: var(--ds-surface, #ffffff);
      --cp-soft: var(--ds-surface-sunken, #f5f5f4);
      --cp-good: var(--ds-success-fg, #146c34);
      --cp-accent: var(--ds-accent-fg, var(--ds-accent, #047857));
    }
    .cp { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; color: var(--cp-text); }
    .cp-busy { opacity: .72; }
    .cp-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .cp-grow { flex: 1; }
    .cp-muted { color: var(--cp-muted); font-size: 12.5px; }
    .cp-btn { border: 1px solid var(--cp-line); background: var(--cp-bg); color: var(--cp-text); border-radius: 8px; padding: 6px 12px; min-height: 32px; font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
    .cp-btn:hover:not(:disabled) { background: var(--cp-soft); }
    .cp-btn-sm { padding: 4px 10px; min-height: 28px; font-size: 12px; }
    .cp-btn:disabled { opacity: .45; cursor: default; }
    .cp-primary { background: var(--ds-accent, #047857); color: var(--ds-on-accent, #fff); border-color: var(--ds-accent, #047857); }
    .cp-primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--ds-accent, #047857); }
    .cp-pager { display: inline-flex; align-items: center; gap: 2px; border: 1px solid var(--cp-line); border-radius: 9px; background: var(--cp-bg); padding: 2px; }
    .cp-arrow { width: 28px; height: 28px; border: 0; border-radius: 7px; background: transparent; color: var(--cp-text); font-size: 16px; line-height: 1; cursor: pointer; display: grid; place-items: center; }
    .cp-arrow:hover:not(:disabled) { background: var(--cp-soft); }
    .cp-arrow:disabled { opacity: .35; cursor: default; }
    .cp-pos { padding: 0 8px; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--cp-text); white-space: nowrap; }

    .cp-header-card { border: 1px solid var(--cp-line); border-radius: 14px; background: var(--cp-bg); padding: 14px 16px; display: grid; gap: 10px; box-shadow: var(--ds-shadow-sm, 0 1px 3px rgba(0,0,0,.04)); }
    .cp-header-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    .cp-context-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12.5px; }
    .cp-agent-tag { font-weight: 650; color: var(--cp-accent); background: color-mix(in srgb, var(--cp-accent) 10%, var(--cp-soft)); padding: 2px 8px; border-radius: 999px; }
    .cp-campaign-name { font-weight: 600; color: var(--cp-text); }
    .cp-sep { color: var(--cp-muted); }

    .cp-identity-row { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .cp-avatar { width: 42px; height: 42px; border-radius: 11px; background: color-mix(in srgb, var(--ds-accent, #047857) 14%, var(--cp-soft)); color: var(--cp-accent); font-weight: 700; font-size: 14px; display: grid; place-items: center; flex: none; }
    .cp-identity-copy { min-width: 0; display: grid; gap: 3px; }
    .cp-title { margin: 0; font-size: 20px; line-height: 1.25; font-weight: 700; letter-spacing: -0.015em; overflow-wrap: anywhere; }
    .cp-meta-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12.5px; color: var(--cp-muted); }
    .cp-phone { font-weight: 600; color: var(--cp-text); }
    .cp-pill-pii { font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px; background: var(--ds-warning-bg, #fff8eb); color: var(--ds-warning-fg, #a14d07); border: 1px solid var(--ds-warning-border, #fcd9a4); }
    .cp-pill-enrich { font-size: 11.5px; padding: 1px 8px; border-radius: 999px; background: var(--ds-info-bg, #eef2ff); color: var(--ds-info-fg, #3730a3); border: 1px solid var(--ds-info-border, #c7d2fe); }
    .cp-date { color: var(--cp-muted); }

    .cp-chips { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .cp-chip { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--cp-line); border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 600; background: var(--cp-soft); }
    .cp-chip-strong { background: var(--cp-bg); }
    .cp-chip i { width: 8px; height: 8px; border-radius: 50%; }
    .cp-chip.good, .cp-out-good { color: var(--ds-success-fg, #146c34); border-color: var(--ds-success-border, #bbf7d0); background: var(--ds-success-bg, #f0fdf4); }
    .cp-out-warn { color: var(--ds-warning-fg, #a14d07); border-color: var(--ds-warning-border, #fcd9a4); background: var(--ds-warning-bg, #fff8eb); }
    .cp-out-info, .cp-out-accent { color: var(--ds-info-fg, #3d33a0); border-color: var(--ds-info-border, #d4d1f6); background: var(--ds-info-bg, #f2f1fd); }
    .cp-out-bad { color: var(--ds-danger-fg, #b91c1c); border-color: var(--ds-danger-border, #fecaca); background: var(--ds-danger-bg, #fef2f2); }

    .cp-artifacts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 8px; border-top: 1px solid var(--cp-line); }
    .cp-artifacts-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--cp-muted); margin-right: 4px; }
    .cp-file-btn { border: 1px solid var(--cp-line); background: var(--cp-soft); color: var(--cp-text); border-radius: 7px; padding: 4px 10px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
    .cp-file-btn:hover:not(:disabled) { border-color: var(--cp-accent); color: var(--cp-accent); background: var(--cp-bg); }
    .cp-file-btn:disabled { opacity: .42; cursor: default; }

    .cp-clean-grid { display: grid; grid-template-columns: minmax(0, .92fr) minmax(0, 1.08fr); gap: 12px; align-items: start; }
    .cp-col { display: grid; gap: 12px; min-width: 0; }
    .cp-card { border: 1px solid var(--cp-line); border-radius: 12px; background: var(--cp-bg); padding: 12px 14px; display: grid; gap: 10px; min-width: 0; }
    .cp-card h2 { margin: 0; font-size: 12px; letter-spacing: .05em; text-transform: uppercase; color: var(--cp-muted); font-weight: 700; }
    .cp-card-head { display: flex; align-items: center; gap: 8px; }
    .cp-badge-count { font-size: 11px; font-weight: 650; padding: 2px 8px; border-radius: 999px; background: var(--cp-soft); color: var(--cp-muted); }
    .cp-link { border: 0; background: none; text-decoration: underline; color: var(--cp-muted); cursor: pointer; font: inherit; font-size: 12.5px; padding: 2px 4px; }
    .cp-linkbtn { border: 0; background: none; padding: 0; color: var(--cp-accent); text-decoration: underline; font: inherit; cursor: pointer; text-align: left; }
    audio { width: 100%; height: 38px; }

    .cp-turns { display: grid; gap: 8px; max-height: 460px; overflow: auto; }
    .cp-turn { display: grid; gap: 3px; padding: 8px 11px; border-radius: 10px; background: var(--cp-soft); border: 1px solid var(--cp-line); font-size: 13px; max-width: 90%; line-height: 1.45; }
    .cp-turn.agent { background: var(--ds-info-bg, #eef2ff); justify-self: end; border: 1px solid color-mix(in srgb, var(--cp-accent) 18%, transparent); }
    .cp-turn-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .cp-turn b { font-size: 10.5px; text-transform: uppercase; letter-spacing: .04em; color: var(--cp-muted); font-weight: 700; }
    .cp-turn small { font-size: 10.5px; color: var(--cp-muted); }

    .cp-right-card { padding: 0; overflow: hidden; }
    .cp-tablist { display: flex; border-bottom: 1px solid var(--cp-line); background: var(--cp-soft); padding: 6px 8px 0; gap: 4px; overflow-x: auto; }
    .cp-tablist button { border: 1px solid transparent; border-bottom: 0; border-radius: 8px 8px 0 0; background: transparent; color: var(--cp-muted); padding: 8px 12px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
    .cp-tablist button:hover { color: var(--cp-text); }
    .cp-tablist button.on { background: var(--cp-bg); color: var(--cp-text); border-color: var(--cp-line); margin-bottom: -1px; padding-bottom: 9px; }
    .cp-tab-n { font-size: 11px; font-weight: 650; padding: 1px 6px; border-radius: 999px; background: var(--cp-soft); color: var(--cp-muted); }
    .cp-tab-panel { padding: 14px; display: grid; gap: 12px; min-width: 0; }
    .cp-panel-bar { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    .cp-panel-title { font-size: 13.5px; font-weight: 650; }

    .cp-kv-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 8px; }
    .cp-kv-item { border: 1px solid var(--cp-line); border-radius: 8px; padding: 8px 10px; background: var(--cp-soft); display: grid; gap: 3px; }
    .cp-kv-item.cp-kv-wide { grid-column: 1 / -1; }
    .cp-kv-item.out { background: color-mix(in srgb, var(--cp-good) 5%, var(--cp-bg)); border-color: color-mix(in srgb, var(--cp-good) 28%, var(--cp-line)); }
    .cp-kv-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .cp-kv-k { font-size: 10.5px; text-transform: uppercase; letter-spacing: .04em; color: var(--cp-muted); font-weight: 600; }
    .cp-kv-v { font-size: 13px; font-weight: 600; word-break: break-word; }
    .cp-tag-lookup { font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; background: var(--ds-info-bg, #eef2ff); color: var(--ds-info-fg, #3730a3); }
    .cp-tag-enriched { font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; background: var(--ds-success-bg, #f0fdf4); color: var(--cp-good); }

    .cp-summary-box { padding: 10px 12px; border-radius: 9px; background: var(--cp-soft); border-left: 3px solid var(--cp-accent); display: grid; gap: 4px; }
    .cp-summary-k { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--cp-muted); }
    .cp-summary-box p { margin: 0; font-size: 13.5px; line-height: 1.5; }
    .cp-edit-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 10px; border-radius: 8px; background: var(--cp-soft); border: 1px solid var(--cp-line); }
    .cp-edit-bar select, .cp-edit-bar input { border: 1px solid var(--cp-line); border-radius: 6px; padding: 5px 8px; font: inherit; font-size: 13px; background: var(--cp-bg); color: var(--cp-text); }
    .cp-edit-bar input { flex: 1 1 180px; }

    .cge-box { display: grid; gap: 6px; }
    .cge-summary { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .cg-pill { font-size: 11.5px; font-weight: 600; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--cp-line); background: var(--cp-soft); color: var(--cp-text); }
    .cg-pill.pos { background: var(--ds-success-bg, #f0fdf4); border-color: var(--ds-success-border, #bbf7d0); color: var(--ds-success-fg, #146c34); }
    .cg-pill.par { background: var(--ds-warning-bg, #fff8eb); border-color: var(--ds-warning-border, #fcd9a4); color: var(--ds-warning-fg, #a14d07); }
    .cg-pill.neg { background: var(--ds-danger-bg, #fef2f2); border-color: var(--ds-danger-border, #fecaca); color: var(--ds-danger-fg, #b91c1c); }

    .cp-prog-banner { display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 9px; background: var(--ds-warning-bg, #fff8eb); border: 1px solid var(--ds-warning-border, #fcd9a4); color: var(--ds-warning-fg, #a14d07); }
    .cp-prog-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--ds-warning, #e28a0b); flex: none; }
    .cp-prog-copy { display: grid; gap: 2px; font-size: 12.5px; }
    .cp-note { margin: 0; padding: 8px 12px; border-radius: 8px; background: var(--cp-soft); font-size: 13px; }
    .cp-note.bad { color: var(--ds-danger-fg, #b91c1c); background: var(--ds-danger-bg, #fef2f2); }

    .cp-subblock { border-top: 1px solid var(--cp-line); padding-top: 10px; display: grid; gap: 8px; }
    .cp-subblock h3 { margin: 0; font-size: 11.5px; text-transform: uppercase; letter-spacing: .04em; color: var(--cp-muted); font-weight: 700; }
    .cp-scroll { overflow-x: auto; }
    .cp-tbl { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
    .cp-tbl th { text-align: left; font-weight: 600; color: var(--cp-muted); padding: 5px 6px; border-bottom: 1px solid var(--cp-line); white-space: nowrap; }
    .cp-tbl td { padding: 5px 6px; border-bottom: 1px solid var(--cp-line); }
    .cp-tbl tr.cp-slow td { background: color-mix(in srgb, var(--ds-warning, #e28a0b) 10%, transparent); }
    .cp-turn-row { cursor: pointer; }
    .cp-step-box { background: var(--cp-soft); padding: 8px 10px; }
    .cp-wf-bar { display: flex; height: 5px; width: 120px; border-radius: 3px; overflow: hidden; background: var(--cp-soft); margin-bottom: 2px; }
    .cp-cut { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cp-pill { font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 999px; background: var(--cp-soft); border: 1px solid var(--cp-line); }
    .cp-kv { display: grid; grid-template-columns: minmax(105px, auto) 1fr; gap: 6px 12px; font-size: 13px; }
    .cp-kv span { color: var(--cp-muted); }
    .cp-kv b { font-weight: 550; word-break: break-word; }
    .cp-mem { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 13px; }
    .cp-rows { display: grid; gap: 6px; font-size: 12.5px; }
    .cp-row { display: grid; grid-template-columns: 1.2fr 1fr 1.6fr; gap: 8px; padding-bottom: 6px; border-bottom: 1px solid var(--cp-line); }
    .cp-seg { display: inline-flex; border: 1px solid var(--cp-line); border-radius: 8px; overflow: hidden; justify-self: start; }
    .cp-seg button { border: 0; background: var(--cp-bg); color: var(--cp-text); padding: 5px 12px; font: inherit; font-size: 12.5px; cursor: pointer; }
    .cp-seg button.on { background: var(--cp-text); color: var(--cp-bg); }
    .cp-msg { display: grid; gap: 6px; border: 1px solid var(--cp-line); border-radius: 9px; padding: 10px; }
    .cp-msg-head { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; font-size: 12.5px; }
    .cp-msg textarea { width: 100%; box-sizing: border-box; border: 1px solid var(--cp-line); border-radius: 7px; padding: 8px; font: inherit; font-size: 13px; background: var(--cp-bg); color: var(--cp-text); resize: vertical; }
    .cp-msg-foot { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12px; }

    .cp-metrics-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
    .cp-stat { border: 1px solid var(--cp-line); border-radius: 9px; background: var(--cp-soft); padding: 9px 11px; display: grid; gap: 2px; }
    .cp-stat span { font-size: 10.5px; text-transform: uppercase; letter-spacing: .04em; color: var(--cp-muted); font-weight: 600; }
    .cp-stat b { font-size: 17px; font-variant-numeric: tabular-nums; }
    .cp-diag-strip { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .cp-diag-pill { border: 1px solid var(--cp-line); border-radius: 9px; padding: 8px 10px; background: var(--cp-soft); display: grid; gap: 2px; }
    .cp-diag-pill span { font-size: 11px; color: var(--cp-muted); font-weight: 600; }
    .cp-diag-pill b { font-size: 14px; }
    .cp-tool { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; font-size: 12.5px; border-bottom: 1px solid var(--cp-line); padding: 4px 0; }
    .cp-tool code, .cp-kv code { font-size: 11.5px; background: var(--cp-soft); padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; }
    .cp-warn { color: var(--ds-warning-fg, #a14d07); font-weight: 600; }
    .cp-ok { color: var(--cp-good); font-weight: 600; }

    @media (max-width: 960px) {
      .cp-clean-grid { grid-template-columns: minmax(0, 1fr); }
      .cp-metrics-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 640px) {
      .cp-diag-strip { grid-template-columns: minmax(0, 1fr); }
      .cp-row { grid-template-columns: 1fr; }
    }
  `],
})
export class CallPageComponent implements OnDestroy {
  readonly source = input.required<CallPageSource>();
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  protected readonly isMoglix = computed(() => this.auth.currentOrgId() === 'org_moglix');

  protected readonly id = signal('');
  protected readonly fromParam = signal('');
  protected readonly cidParam = signal('');
  protected readonly rightTab = signal<RightTab>('output');
  protected readonly d = signal<CallDetail | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly audioUrl = signal<string | null>(null);
  protected readonly editing = signal(false);
  protected readonly pick = signal('');
  protected readonly note = signal('');
  protected readonly copied = signal(false);
  protected readonly audioError = signal(false);
  protected readonly fileBusy = signal<'' | 'input' | 'output'>('');
  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  protected readonly steps = signal<CallSteps | null>(null);
  protected readonly expandedTurn = signal<number | null>(null);
  protected readonly memory = signal<CallMemory | null>(null);
  protected readonly diag = signal<CallDiagnostics | null>(null);
  protected readonly diagLoading = signal(false);
  protected readonly showTechDiag = signal(false);

  protected formatOutcomeOption(r: string): string {
    if (r === 'Success: Accepted') return 'Positive (Accepted)';
    if (r === 'Success: Partial') return 'Partial';
    if (r === 'Success: Follow-up required') return 'Follow-up required';
    if (r === 'Success: Callback requested') return 'Callback requested';
    if (r === 'Success: Negative') return 'Negative';
    if (r === 'Agent not given time to speak') return 'Short call (<15 s)';
    return r;
  }

  protected readonly backLabel = computed(() => {
    if (this.fromParam() === 'campaign') return 'Campaign';
    if (this.fromParam() === 'calls') return 'Call logs';
    const ref = typeof document !== 'undefined' ? document.referrer || '' : '';
    return /\/campaigns\//.test(ref) ? 'Campaign' : 'Call logs';
  });

  protected setRightTab(tab: RightTab, callId: string): void {
    this.rightTab.set(tab);
    if (tab === 'metrics' && !this.diag() && !this.diagLoading() && this.source().diagnostics) {
      this.fetchDiagnostics(callId);
    }
  }
  private fetchDiagnostics(callId: string): void {
    const fn = this.source().diagnostics;
    if (!fn) return;
    const seq = this.seq;
    this.diagLoading.set(true);
    fn(callId)
      .then((dg) => { if (seq === this.seq) this.diag.set(dg); })
      .catch(() => {})
      .finally(() => { if (seq === this.seq) this.diagLoading.set(false); });
  }

  protected displayPhone(c: CallDetail): string {
    return (c.pii_redacted && c.display_phone) ? c.display_phone : (c.display_phone || c.phone || '');
  }
  protected isLookupField(key: string, c: CallDetail): boolean {
    return !!c.enrichment?.used && c.enrichment.field === key;
  }
  protected isEnrichedField(key: string, c: CallDetail): boolean {
    return !!c.enrichment?.used && Array.isArray(c.enrichment.enriched_fields) && c.enrichment.enriched_fields.includes(key);
  }

  protected toggleTurn(n: number): void { this.expandedTurn.set(this.expandedTurn() === n ? null : n); }
  protected stagePct(t: CallDiagnosticTurn, partMs: number): number {
    if (!partMs || partMs <= 0) return 0;
    const denom = Math.max(1, t.stt_ms + t.llm_ms + t.tts_first_chunk_ms);
    return Math.round((partMs / denom) * 1000) / 10;
  }
  protected turnOutcomeLabel(outcome: string): string {
    if (outcome === 'spoken') return 'Replied';
    if (outcome === 'empty_transcript') return 'Missed listen';
    if (outcome === 'superseded') return 'Interrupted';
    if (outcome === 'silent') return 'Silent';
    return 'Error';
  }
  protected stageLabel(stage: string): string {
    if (stage === 'stt') return 'Listen (STT)';
    if (stage === 'llm') return 'Think (LLM)';
    if (stage === 'tts') return 'Speak (TTS)';
    return stage ? stage.toUpperCase() : '—';
  }
  protected turnBuilderTitle(t: CallDiagnosticTurn): string {
    return `Listen ${t.stt_ms}ms · Think ${t.llm_ms}ms · Speak ${t.tts_first_chunk_ms}ms`;
  }
  protected stageSummaryLine(dg: CallDiagnostics): string {
    const caller = dg.turns.filter((t) => t.kind === 'caller' && t.outcome === 'spoken');
    const src = caller.length ? caller : dg.turns;
    const avg = (fn: (t: CallDiagnosticTurn) => number) => (src.length ? Math.round(src.reduce((s, x) => s + fn(x), 0) / src.length) : 0);
    return `Listen ${avg((x) => x.stt_ms)} · Think ${avg((x) => x.llm_ms)} · Speak ${avg((x) => x.tts_first_chunk_ms)} ms`;
  }
  protected args(a: Record<string, unknown>): string { return Object.entries(a).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', '); }
  protected readonly channel = signal<'whatsapp' | 'email'>('whatsapp');
  protected readonly sending = signal(false);
  private readonly drafts = signal<Record<string, string>>({});
  private seq = 0;

  protected readonly answered = computed(() => { const c = this.d(); return !!c && c.call_status === 'Answered'; });
  protected readonly hasTalked = computed(() => {
    const c = this.d();
    return !!c && c.call_status === 'Answered' && c.status_reason !== 'Agent not given time to speak' && (c.duration_seconds ?? 0) > 0;
  });
  protected readonly inRetryOrCallback = computed(() => {
    const c = this.d();
    const st = this.steps();
    return !!c && (c.call_status === 'In progress' || !!c.callback_at || /callback/i.test(c.status_reason || '') || !!(st?.retry && st.retry.left > 0 && c.call_status !== 'Answered'));
  });
  protected readonly totalRingSeconds = computed(() => (this.d()?.dials || []).reduce((s, d) => s + (Number(d.ring_seconds) || 0), 0));
  protected readonly outcomeLabel = computed(() => {
    const r = this.d()?.status_reason || '';
    if (r === 'Success: Accepted') return 'Positive';
    if (r === 'Success: Partial') return 'Partial';
    if (r === 'Success: Follow-up required') return 'Follow-up required';
    if (r === 'Success: Callback requested') return 'Callback requested';
    if (r === 'Success: Negative') return 'Negative';
    if (r === 'Agent not given time to speak') return 'Short call (<15 s)';
    if (r === 'Wrong number' || r === 'Left before answering') return r;
    if (this.d()?.call_status === 'Answered') return 'Not successful';
    return r || this.d()?.call_status || '—';
  });
  protected readonly outcomeTone = computed(() => {
    const r = this.d()?.status_reason || '';
    if (r === 'Success: Accepted') return 'good';
    if (r === 'Success: Partial') return 'warn';
    if (r === 'Success: Follow-up required') return 'info';
    if (r === 'Success: Callback requested') return 'accent';
    return 'bad';
  });
  protected initials(s: string): string {
    return String(s || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || '?';
  }
  protected readonly color = computed(() => {
    const c = this.d(); if (!c) return COLORS['not_planned']; const s = c.call_status;
    if (s === 'Answered') return c.status_reason.startsWith('Success') && c.status_reason !== 'Success: Negative' ? COLORS['success'] : COLORS['not_successful'];
    if (s === 'No reply' || s === 'System issue') return COLORS['no_conversation'];
    if (s === 'Not picked' || s === 'DND' || s === 'Voicemail') return COLORS['not_picked_up'];
    return s === 'In progress' ? COLORS['in_progress'] : COLORS['not_planned'];
  });
  protected readonly reasonText = computed(() => { const c = this.d(); return c ? `${c.call_status}: ${c.status_reason}` : ''; });

  @ViewChild('audioEl') private audioEl?: ElementRef<HTMLAudioElement>;
  @HostListener('window:keydown', ['$event'])
  onShortcut(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement | null)?.tagName || '';
    if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(tag) || (e.target as HTMLElement | null)?.isContentEditable) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === 'j' || k === 'ArrowRight') { const next = this.d()?.next_id; if (next) { e.preventDefault(); this.go(next); } }
    else if (k === 'k' || k === 'ArrowLeft') { const prev = this.d()?.prev_id; if (prev) { e.preventDefault(); this.go(prev); } }
    else if (k === ' ') {
      const el = this.audioEl?.nativeElement;
      if (el) { e.preventDefault(); if (el.paused) el.play().catch(() => {}); else el.pause(); }
    }
  }

  constructor() {
    this.route.paramMap.subscribe((p) => this.id.set(p.get('id') || ''));
    this.route.queryParamMap.subscribe((q) => {
      this.fromParam.set(q.get('from') || '');
      this.cidParam.set(q.get('cid') || '');
    });
    effect(() => { const id = this.id(); if (id) untracked(() => this.load(id)); });
  }
  ngOnDestroy(): void { this.revoke(); if (this.copyTimer) clearTimeout(this.copyTimer); }

  private async load(id: string): Promise<void> {
    const my = ++this.seq; this.loading.set(true); this.error.set(''); this.editing.set(false); this.revoke();
    try {
      const c = await this.source().detail(id); if (my !== this.seq) return; this.d.set(c);
      this.steps.set(null); this.drafts.set({});
      this.diag.set(null); this.diagLoading.set(false); this.expandedTurn.set(null); this.memory.set(null);
      if (this.rightTab() === 'metrics') this.fetchDiagnostics(id);
      this.source().memory?.(id).then((m) => { if (my === this.seq) this.memory.set(m); }).catch(() => {});
      this.source().steps?.(id).then((st) => {
        if (my !== this.seq) return;
        const isPi = /pi[\s_-]*packaging|pi industries/i.test(`${c.agent || ''} ${c.campaign || ''}`);
        const norm = structuredClone(st);
        if (isPi) {
          if (norm.branded_caller?.name === 'Moglix Procurement') {
            norm.branded_caller.name = 'PI Industries Packaging Desk';
            norm.branded_caller.number = '+91 80 0000 0201';
            norm.caller_id = '+91 80 0000 0201';
          }
          for (const m of norm.messages || []) {
            m.text = m.text.replace(/\bMoglix Procurement\b/g, 'PI Industries Packaging Desk');
          }
        }
        for (const m of norm.messages || []) {
          m.text = m.text.replace(/\bfollow up by in the next\b/g, 'follow up in the next');
        }
        this.steps.set(norm);
        if (!norm.messages.some((m) => m.channel === this.channel())) this.channel.set(norm.messages[0]?.channel ?? 'whatsapp');
      }).catch(() => {});
      if (c.has_audio && c.audio_path) {
        this.audioError.set(false);
        this.source().audio(c.audio_path).then((b) => { if (my === this.seq) this.audioUrl.set(URL.createObjectURL(b)); }).catch(() => { if (my === this.seq) this.audioError.set(true); });
      }
    } catch { if (my === this.seq) this.error.set('Could not load this call.'); }
    finally { if (my === this.seq) this.loading.set(false); }
  }
  private revoke(): void { const u = this.audioUrl(); if (u) URL.revokeObjectURL(u); this.audioUrl.set(null); }

  protected back(): void {
    const from = this.fromParam();
    if (from === 'campaign') {
      const cid = this.cidParam() || this.d()?.campaign_id;
      if (cid) { this.router.navigate(['/campaigns', cid]); return; }
      this.router.navigate(['/campaigns']);
      return;
    }
    if (from === 'calls') {
      const n: any = (this.router as any).lastSuccessfulNavigation; const nav = typeof n === 'function' ? n() : n;
      if (nav?.previousNavigation) { history.back(); return; }
      this.router.navigate(['/calls']);
      return;
    }
    const n: any = (this.router as any).lastSuccessfulNavigation; const nav = typeof n === 'function' ? n() : n;
    if (nav?.previousNavigation) history.back(); else this.router.navigate([this.source().home]);
  }
  protected go(id: string | null): void {
    if (id) this.router.navigate([this.source().base, id], { replaceUrl: true, queryParamsHandling: 'preserve' });
  }

  protected channels(st: CallSteps): ('whatsapp' | 'email')[] { return (['whatsapp', 'email'] as const).filter((ch) => st.messages.some((m) => m.channel === ch)); }
  protected shown(st: CallSteps): StepMessage[] { return st.messages.filter((m) => m.channel === this.channel()); }
  protected draft(m: StepMessage): string { return this.drafts()[`${m.key}:${m.channel}`] ?? m.text; }
  protected setDraft(m: StepMessage, v: string): void { this.drafts.set({ ...this.drafts(), [`${m.key}:${m.channel}`]: v }); }
  protected async send(m: StepMessage): Promise<void> {
    const c = this.d(); if (!c || !this.source().sendMessage) return; this.sending.set(true);
    try { this.steps.set(await this.source().sendMessage!(c.id, { channel: m.channel, key: m.key, text: this.draft(m) })); } catch { this.error.set('Could not record the message.'); } finally { this.sending.set(false); }
  }

  protected startEdit(): void { const c = this.d(); if (!c) return; this.pick.set(c.status_reason); this.note.set(''); this.editing.set(true); }
  protected async saveOutcome(): Promise<void> {
    const c = this.d(); if (!c) return;
    try { this.d.set(await this.source().changeOutcome(c.id, this.pick(), this.note())); this.editing.set(false); } catch { this.error.set('Could not change the outcome.'); }
  }

  protected async downloadRecording(c: CallDetail): Promise<void> {
    if (!c.has_audio || !c.audio_path) return;
    try {
      const blob = await this.source().audio(c.audio_path);
      this.save(blob, `recording-${c.call_id || c.id}.wav`);
    } catch { this.error.set('Could not download the recording.'); }
  }
  protected async copyTranscript(): Promise<void> { if (!(await copyText(this.transcriptText()))) return; this.copied.set(true); if (this.copyTimer) clearTimeout(this.copyTimer); this.copyTimer = setTimeout(() => this.copied.set(false), 1500); }
  protected downloadTranscript(): void { this.save(new Blob([this.transcriptText()], { type: 'text/plain;charset=utf-8' }), `transcript-${this.d()?.id}.txt`); }
  protected async downloadInputFile(c: CallDetail): Promise<void> {
    const fn = this.source().inputFile;
    if (!fn) { this.save(new Blob([JSON.stringify(c.inputs, null, 2)], { type: 'application/json' }), `input-${c.id}.json`); return; }
    this.fileBusy.set('input');
    try {
      const blob = await fn(c.id);
      this.save(blob, c.files?.input_file_name || `call_${c.id}_input_before_conversion.xlsx`);
    } catch { this.error.set('Could not download the input file.'); }
    finally { this.fileBusy.set(''); }
  }
  protected async downloadOutputFile(c: CallDetail): Promise<void> {
    const fn = this.source().outputFile;
    if (!fn) { this.save(new Blob([JSON.stringify(c.answers, null, 2)], { type: 'application/json' }), `output-${c.id}.json`); return; }
    this.fileBusy.set('output');
    try {
      const blob = await fn(c.id);
      this.save(blob, c.files?.output_file_name || `call_${c.id}_output_after_conversion.xlsx`);
    } catch { this.error.set('Could not download the output file.'); }
    finally { this.fileBusy.set(''); }
  }

  private transcriptText(): string { return (this.d()?.transcript ?? []).map((t) => `${t.who}: ${t.text}`).join('\n'); }
  private save(blob: Blob, name: string): void { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }

  protected mmss(s: number | null | undefined): string { if (s == null) return '—'; const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; }
  protected formatAnswer(a: { key: string; label: string; value: unknown }, c: CallDetail): string {
    const raw = a?.value;
    if (Array.isArray(raw)) {
      if (raw.every((x) => x && typeof x === 'object')) {
        return `${raw.length} row${raw.length === 1 ? '' : 's'} recorded`;
      }
      return raw.join(', ');
    }
    const str = typeof raw === 'object' && raw !== null ? JSON.stringify(raw) : String(raw ?? '');
    if (str.includes('[object Object]')) {
      if (c.rows?.length) {
        return `${c.rows.length} row${c.rows.length === 1 ? '' : 's'} recorded (${c.rows.map((r) => `Row ${r.row}: ${this.rowAnswer(r.answer)}`).join(' · ')})`;
      }
      return 'Recorded per row (see per-row extraction)';
    }
    return str;
  }
  protected rowAnswer(a: Record<string, unknown>): string { return Object.entries(a || {}).filter(([k, v]) => k !== 'row' && v !== '' && v != null).slice(0, 3).map(([, v]) => String(v).replace(/_/g, ' ')).join(' · ') || 'no answer saved'; }
  protected when(iso: string | null): string { return iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'; }
  protected shortTime(iso: string | null): string {
    if (!iso) return '';
    const d = Date.parse(iso);
    if (!Number.isFinite(d)) return String(iso);
    return new Date(d).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }
}
