import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';
import { HintComponent } from '../../components/hint/hint.component';
import { IconComponent } from '../../components/icon/icon.component';
import { CallingReport, WaterfallPercentile } from '../../components/calling-report/calling-report.component';
import { CampaignLine } from '../../components/shared-screens/shared-screens';

type MetricsTab = 'business' | 'builder' | 'internal';
type Period = 'today' | '7d' | '30d' | 'all';

@Component({
  selector: 'app-metrics',
  standalone: true,
  imports: [FormsModule, RouterLink, HintComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">Metrics</h1>
          <p class="mt-sub">Trends across campaigns and agents, response speed and quality, and platform telemetry.</p>
        </div>
        <div class="page-actions mt-controls">
          <div class="seg" role="group" aria-label="Time range">
            @for (p of PERIODS; track p.key) {
              <button type="button" [class.on]="period() === p.key" (click)="period.set(p.key)">{{ p.label }}</button>
            }
          </div>
          <select class="select mt-sel" [ngModel]="agent()" (ngModelChange)="agent.set($event)" aria-label="Filter by agent">
            <option value="">All agents</option>
            @for (a of r()?.agents ?? []; track a.key) {
              <option [value]="a.key">{{ a.label }}</option>
            }
          </select>
          <label class="mt-chk">
            <input type="checkbox" [checked]="includeTests()" (change)="includeTests.set($any($event.target).checked)" />
            Include test calls
          </label>
        </div>
      </div>

      <div class="mt-tabs" role="tablist" aria-label="Metrics audience">
        <button type="button" role="tab" class="mt-tab" [class.on]="tab() === 'business'" [attr.aria-selected]="tab() === 'business'" (click)="tab.set('business')">
          <app-icon name="overview" [size]="14"></app-icon> Business
        </button>
        <button type="button" role="tab" class="mt-tab" [class.on]="tab() === 'builder'" [attr.aria-selected]="tab() === 'builder'" (click)="tab.set('builder')">
          <app-icon name="gauge" [size]="14"></app-icon> Quality &amp; speed
        </button>
        @if (isPlatformAdmin()) {
          <button type="button" role="tab" class="mt-tab" [class.on]="tab() === 'internal'" [attr.aria-selected]="tab() === 'internal'" (click)="tab.set('internal')">
            <app-icon name="server" [size]="14"></app-icon> Internal
          </button>
        }
      </div>

      @if (error()) { <div class="note bad">{{ error() }}</div> }

      @if (loading() && !r()) {
        <div class="card"><div class="card-body">Loading metrics…</div></div>
      } @else if (r(); as rep) {
        @let tm = rep.telemetry;

        <!-- ── Tab 1: Business (Tier A — Everyday only) ────────────────────── -->
        @if (tab() === 'business') {
          <div class="mt-kpis-6">
            <div class="cr-kpi">
              <div class="cr-kpi-top">
                <span><i [class]="'cr-dot ' + kpiTone(tm?.wall?.answer_rate, 0.45, 0.25)"></i> Answer rate</span>
                <app-hint text="Answered ÷ Planned contacts. If low, fix calling hours, caller ID, and sheet quality before editing prompts. Target: >= 45%."></app-hint>
              </div>
              <div class="cr-kpi-val">{{ pct(tm?.wall?.answer_rate) }}</div>
              <div class="cr-kpi-sub">{{ num(rep.headline.answered) }}/{{ num(rep.headline.planned) }} connected · Target &ge; 45%</div>
            </div>
            <div class="cr-kpi">
              <div class="cr-kpi-top">
                <span><i [class]="'cr-dot ' + kpiTone(tm?.wall?.engagement_rate, 0.75, 0.55)"></i> Engagement</span>
                <app-hint text="Answered calls that stayed in a real dialogue (>= 30s) ÷ Answered. Target: >= 75%."></app-hint>
              </div>
              <div class="cr-kpi-val">{{ pct(tm?.wall?.engagement_rate) }}</div>
              <div class="cr-kpi-sub">Short (&lt;30s): {{ pct(tm?.wall?.short_call_rate) }} · Target &ge; 75%</div>
            </div>
            <div class="cr-kpi">
              <div class="cr-kpi-top">
                <span><i [class]="'cr-dot ' + kpiTone(tm?.wall?.goal_positive_rate, 0.60, 0.40)"></i> Goal rate</span>
                <app-hint text="Positive business outcomes ÷ Answered. Separate from Success rate, which also includes Partial and Callback outcomes."></app-hint>
              </div>
              <div class="cr-kpi-val">{{ pct(tm?.wall?.goal_positive_rate) }}</div>
              <div class="cr-kpi-sub">Partial {{ pct(tm?.wall?.goal_partial_rate) }} · Callback {{ pct(tm?.wall?.goal_callback_rate) }} · Negative {{ pct(tm?.wall?.goal_negative_rate) }}</div>
            </div>
            <div class="cr-kpi">
              <div class="cr-kpi-top">
                <span><i [class]="'cr-dot ' + kpiTone(rep.headline.success_rate, 0.60, 0.40)"></i> Success rate</span>
                <app-hint text="All usable outcomes (Positive + Partial + Callback / Follow-up) ÷ Answered."></app-hint>
              </div>
              <div class="cr-kpi-val">{{ pct(rep.headline.success_rate) }}</div>
              <div class="cr-kpi-sub">{{ num(rep.headline.success) }}/{{ num(rep.headline.answered) }} usable outcomes</div>
            </div>
            <div class="cr-kpi">
              <div class="cr-kpi-top">
                <span><i [class]="'cr-dot ' + costTone(tm?.wall?.cost_per_goal_inr, 15, 25)"></i> Cost / goal</span>
                <app-hint text="Total spend ÷ Successful outcomes (Positive + Partial + Callback). Target: <= ₹15/goal."></app-hint>
              </div>
              <div class="cr-kpi-val">{{ tm?.wall?.cost_per_goal_inr != null ? ('₹' + tm?.wall?.cost_per_goal_inr) : '—' }}</div>
              <div class="cr-kpi-sub">₹{{ tm?.wall?.cost_per_min_inr ?? '—' }}/min of talk</div>
            </div>
            <div class="cr-kpi">
              <div class="cr-kpi-top">
                <span><i [class]="'cr-dot ' + kpiTone(rep.stats.avg_talk_seconds, 45, 25)"></i> Avg call length</span>
                <app-hint text="Mean talk time on answered calls, giving context for cost and engagement."></app-hint>
              </div>
              <div class="cr-kpi-val">{{ mmss(rep.stats.avg_talk_seconds) }}</div>
              <div class="cr-kpi-sub">System issues: {{ pct(tm?.wall?.tech_fail_rate) }} · {{ num(rep.stats.dials) }} dials</div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <span class="card-title">Calling funnel</span>
              <span class="mt-muted">{{ num(rep.headline.uploaded) }} uploaded · {{ num(rep.headline.campaigns) }} campaign{{ rep.headline.campaigns === 1 ? '' : 's' }}</span>
            </div>
            <div class="mt-funnel-strip">
              <div class="mt-fstep"><span>Uploaded</span><b>{{ num(rep.headline.uploaded) }}</b><small>100%</small></div>
              <span class="mt-farr" aria-hidden="true">→</span>
              <div class="mt-fstep"><span>Planned</span><b>{{ num(rep.headline.planned) }}</b><small>{{ pct(rep.headline.planned_share) }} of uploaded</small></div>
              <span class="mt-farr" aria-hidden="true">→</span>
              <div class="mt-fstep"><span>Picked up</span><b>{{ num(rep.headline.picked_up) }}</b><small>{{ pct(rep.headline.picked_up_share) }} connect</small></div>
              <span class="mt-farr" aria-hidden="true">→</span>
              <div class="mt-fstep"><span>Answered</span><b>{{ num(rep.headline.answered) }}</b><small>{{ pct(rep.headline.answered_share) }} real talk</small></div>
              <span class="mt-farr" aria-hidden="true">→</span>
              <div class="mt-fstep good"><span>Success</span><b>{{ num(rep.headline.success) }}</b><small>{{ pct(rep.headline.success_rate) }} of answered</small></div>
            </div>
          </div>

          <div class="mt-grid-2">
            <div class="card">
              <div class="card-head"><span class="card-title">By agent</span></div>
              <div class="scroll-x">
                <table class="cr-st-tbl mt-tbl">
                  <thead><tr><th>Agent</th><th class="num">Planned</th><th class="num">Picked up</th><th class="num">Answered</th><th class="num">Success</th><th class="num">Rate</th><th class="num">Avg len</th></tr></thead>
                  <tbody>
                    @for (a of rep.by_agent; track a.agent_key) {
                      <tr>
                        <td><b>{{ a.agent }}</b></td>
                        <td class="num">{{ num(a.planned) }}</td>
                        <td class="num">{{ num(a.picked_up) }}</td>
                        <td class="num">{{ num(a.answered) }}</td>
                        <td class="num">{{ num(a.success) }}</td>
                        <td class="num"><b>{{ pct(a.success_rate) }}</b></td>
                        <td class="num">{{ mmss(a.avg_talk_seconds) }}</td>
                      </tr>
                    } @empty { <tr><td colspan="7" class="mt-muted">No agent activity in this range.</td></tr> }
                  </tbody>
                </table>
              </div>
            </div>

            <div class="card">
              <div class="card-head">
                <span class="card-title">Recent campaigns</span>
                <a class="btn btn-sm btn-ghost" routerLink="/campaigns">View all</a>
              </div>
              <div class="scroll-x">
                <table class="cr-st-tbl mt-tbl">
                  <thead><tr><th>Campaign</th><th>Agent</th><th>Status</th><th class="num">Ans / Plan</th><th class="num">Success</th></tr></thead>
                  <tbody>
                    @for (c of visibleCampaigns(); track c.campaign_id) {
                      <tr>
                        <td class="mt-cut" [title]="c.campaign"><a [routerLink]="['/campaigns', c.campaign_id]" class="mt-link">{{ cleanName(c.campaign) }}</a></td>
                        <td class="mt-cut" [title]="c.agent">{{ c.agent }}</td>
                        <td>{{ c.status }}</td>
                        <td class="num">{{ c.answered }}/{{ c.planned }}</td>
                        <td class="num"><b>{{ pct(c.success_rate) }}</b></td>
                      </tr>
                    } @empty { <tr><td colspan="5" class="mt-muted">No campaigns in this scope.</td></tr> }
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        }

        <!-- ── Tab 2: Quality & speed (Tier B — Builder) ────────────────────── -->
        @if (tab() === 'builder' && tm) {
          @let wf = wfMode() === 'p50' ? tm.waterfall.p50 : tm.waterfall.p95;
          <div class="mt-grid-2">
            <div class="card mt-pad">
              <div class="cr-thead">
                <span>Reply speed <app-hint text="How fast the agent responds after the caller finishes speaking. PSTN target: typical <= 900 ms, slow (p95) <= 1400 ms."></app-hint></span>
                <span class="mt-muted">Target &le; 900 / 1400 ms (PSTN)</span>
              </div>
              <div class="mt-mini-kpis">
                <div><span>Answer time (p50 / p95)</span><b>{{ tm.wall.ttfa_p50_ms ?? '—' }} / {{ tm.wall.ttfa_p95_ms ?? '—' }} ms</b><small>How fast the agent replied</small></div>
                <div><span>Greeting time (p50)</span><b>{{ tm.wall.greeting_ttfa_p50_ms ?? '—' }} ms</b><small>Silence before hello</small></div>
                <div><span>Pipeline response ({{ wfMode() }})</span><b>{{ wf.response_ms }} ms</b><small>Listen + Think + Speak</small></div>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead">
                <span>Speed breakdown <app-hint text="Where turn wait time goes across Listen, Think, Speak, Tool wait, and when-finished silence wait."></app-hint></span>
                <div class="seg" style="padding:1px">
                  <button type="button" style="min-height:20px;padding:0 7px;font-size:11px" [class.on]="wfMode() === 'p50'" (click)="wfMode.set('p50')">p50</button>
                  <button type="button" style="min-height:20px;padding:0 7px;font-size:11px" [class.on]="wfMode() === 'p95'" (click)="wfMode.set('p95')">p95</button>
                </div>
              </div>
              <div class="cr-wf-track">
                <span [style.width.%]="wfPct(wf, wf.vad_hangover_ms)" style="background:#64748b" [title]="'When-finished wait ' + wf.vad_hangover_ms + 'ms'"></span>
                <span [style.width.%]="wfPct(wf, wf.stt_ms)" style="background:#3b82f6" [title]="'Listen ' + wf.stt_ms + 'ms'"></span>
                <span [style.width.%]="wfPct(wf, wf.llm_ms)" style="background:#f59e0b" [title]="'Think ' + wf.llm_ms + 'ms'"></span>
                <span [style.width.%]="wfPct(wf, wf.tts_first_chunk_ms)" style="background:#10b981" [title]="'Speak ' + wf.tts_first_chunk_ms + 'ms'"></span>
              </div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip"><i style="background:#3b82f6"></i>Listen <b>{{ wf.stt_ms }}ms</b></span>
                <span class="cr-wf-chip"><i style="background:#f59e0b"></i>Think <b>{{ wf.llm_ms }}ms</b></span>
                <span class="cr-wf-chip"><i style="background:#10b981"></i>Speak <b>{{ wf.tts_first_chunk_ms }}ms</b></span>
                <span class="cr-wf-chip"><i style="background:#64748b"></i>When-finished wait <b>{{ wf.vad_hangover_ms }}ms</b></span>
                <span class="cr-wf-chip">Tool wait p95 <b>{{ tm.builder?.tool_p95_ms ?? 0 }}ms</b></span>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead">
                <span>Conversation quality <app-hint text="Empty listen turns (missed speech), false/missed interruptions, agent-vs-caller talk balance, and short calls."></app-hint></span>
              </div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip">Empty listen <b>{{ pct1(tm.health.empty_transcript_rate) }}</b></span>
                <span class="cr-wf-chip">False interrupts <b>{{ pct1(tm.builder?.barge_false_rate) }}</b></span>
                <span class="cr-wf-chip">Missed interrupts <b>{{ pct1(tm.builder?.barge_missed_rate) }}</b></span>
                <span class="cr-wf-chip">Talk balance <b>{{ tm.economics.talk_ratio }}x</b></span>
                <span class="cr-wf-chip">Short calls (&lt;30s) <b>{{ pct(tm.wall.short_call_rate) }}</b></span>
                <span class="cr-wf-chip">Reply length <b>{{ tm.economics.avg_tts_chars }} ch</b></span>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead">
                <span>Capture &amp; tools <app-hint text="Structured outputs captured cleanly, external tool error rate, tool p95 latency, and phantom actions (=0)."></app-hint></span>
              </div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip">Outputs pass <b>{{ pct(tm.builder?.outputs_pass_rate) }}</b></span>
                <span class="cr-wf-chip">Tool error rate <b>{{ pct1(tm.builder?.tool_error_rate) }}</b></span>
                <span class="cr-wf-chip">Tool p95 <b>{{ tm.builder?.tool_p95_ms ?? 0 }} ms</b></span>
                <span class="cr-wf-chip">Phantom actions <b>{{ tm.builder?.phantom_actions ?? 0 }}</b></span>
                <span class="cr-wf-chip">Failover rate <b>{{ pct1(tm.health.failover_rate) }}</b></span>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead">
                <span>Cost detail <app-hint text="Spend per minute of talk and breakdown across Listen, Think, Speak, and Phone."></app-hint></span>
                <span class="mono" style="font-size:11px">₹{{ tm.economics.cost_per_min_inr }}/min</span>
              </div>
              <div class="cr-wf-track" title="Stage Cost Share">
                <span [style.width.%]="tm.economics.stage_share.stt" style="background:#3b82f6" [title]="'Listen ' + tm.economics.stage_share.stt + '%'"></span>
                <span [style.width.%]="tm.economics.stage_share.llm" style="background:#f59e0b" [title]="'Think ' + tm.economics.stage_share.llm + '%'"></span>
                <span [style.width.%]="tm.economics.stage_share.tts" style="background:#10b981" [title]="'Speak ' + tm.economics.stage_share.tts + '%'"></span>
                <span [style.width.%]="tm.economics.stage_share.telephony" style="background:#64748b" [title]="'Phone ' + tm.economics.stage_share.telephony + '%'"></span>
              </div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip"><i style="background:#3b82f6"></i>Listen <b>{{ tm.economics.stage_share.stt }}%</b></span>
                <span class="cr-wf-chip"><i style="background:#f59e0b"></i>Think <b>{{ tm.economics.stage_share.llm }}%</b></span>
                <span class="cr-wf-chip"><i style="background:#10b981"></i>Speak <b>{{ tm.economics.stage_share.tts }}%</b></span>
                <span class="cr-wf-chip"><i style="background:#64748b"></i>Phone <b>{{ tm.economics.stage_share.telephony }}%</b></span>
                <span class="cr-wf-chip">Talk min / goal <b>{{ tm.economics.talk_min_per_goal ?? '—' }}m</b></span>
                <span class="cr-wf-chip">Cost / goal <b>{{ tm.economics.cost_per_goal_inr != null ? ('₹' + tm.economics.cost_per_goal_inr) : '—' }}</b></span>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead">
                <span>Offline QA &amp; Experiments <app-hint text="Reviewed speech recognition accuracy (WER), name/ID extraction accuracy, task pass rate, and preset cost vs speed trade-offs."></app-hint></span>
              </div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip">Listen accuracy (WER) <b>{{ tm.builder?.offline_qa?.wer_pct ?? '—' }}%</b></span>
                <span class="cr-wf-chip">Name / ID accuracy <b>{{ tm.builder?.offline_qa?.entity_acc_pct ?? '—' }}%</b></span>
                <span class="cr-wf-chip">Task pass rate <b>{{ tm.builder?.offline_qa?.task_pass_pct ?? '—' }}%</b></span>
              </div>
              <div class="scroll-x">
                <table class="cr-st-tbl">
                  <thead><tr><th>Preset / version</th><th class="num">Answer time p50</th><th class="num">Goal rate</th><th class="num">₹ / goal</th></tr></thead>
                  <tbody>
                    @for (pr of tm.builder?.presets ?? []; track pr.name) {
                      <tr>
                        <td>{{ pr.name }}</td>
                        <td class="num">{{ pr.ttfa_p50_ms }} ms</td>
                        <td class="num">{{ pct(pr.goal_rate) }}</td>
                        <td class="num"><b>₹{{ pr.cost_per_goal_inr }}</b></td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        }

        <!-- ── Tab 3: Internal (Platform admin org only) ────────────────────── -->
        @if (tab() === 'internal' && isPlatformAdmin() && tm) {
          <div class="mt-grid-2">
            <div class="card mt-pad">
              <div class="cr-thead">
                <span>Cascade steps (per-step health)</span>
                <span class="mono" style="font-size:11px">Platform telemetry</span>
              </div>
              <div class="scroll-x">
                <table class="cr-st-tbl">
                  <thead><tr><th>Stage</th><th>Vendor · Model</th><th class="num">1st out</th><th class="num">Total</th><th>OK</th><th>Empty</th><th>Cancel</th><th>Err</th><th>Top err</th></tr></thead>
                  <tbody>
                    @for (st of tm.health.steps; track st.stage) {
                      <tr>
                        <td><b class="mono">{{ st.stage }}</b></td>
                        <td>{{ st.vendor }} · <code>{{ st.model }}</code></td>
                        <td class="num">{{ st.first_output_ms ?? '—' }}ms</td>
                        <td class="num">{{ st.total_ms ?? '—' }}ms</td>
                        <td>{{ pct1(st.ok_rate) }}</td>
                        <td>{{ pct1(st.empty_rate) }}</td>
                        <td>{{ pct1(st.cancelled_rate) }}</td>
                        <td>{{ pct1(st.error_rate) }}</td>
                        <td class="mono">{{ st.top_error_kind }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead">
                <span>Hidden waits &amp; turn stability</span>
                <span class="mono" style="font-size:11px">p50 / p95 ms</span>
              </div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip">vad_hangover_ms <b>{{ tm.waterfall.p50.vad_hangover_ms }} / {{ tm.waterfall.p95.vad_hangover_ms }}</b></span>
                <span class="cr-wf-chip">handoff_ms <b>{{ tm.waterfall.p50.handoff_ms }} / {{ tm.waterfall.p95.handoff_ms }}</b></span>
                <span class="cr-wf-chip">wire_ms <b>{{ tm.waterfall.p50.wire_ms }} / {{ tm.waterfall.p95.wire_ms }}</b></span>
                <span class="cr-wf-chip">orchestrator_gap_ms <b>{{ tm.waterfall.p50.orchestrator_gap_ms }} / {{ tm.waterfall.p95.orchestrator_gap_ms }}</b></span>
                <span class="cr-wf-chip">superseded_rate <b>{{ pct1(tm.health.superseded_rate) }}</b></span>
                <span class="cr-wf-chip">turn_error_rate <b>{{ pct1(tm.health.turn_error_rate) }}</b></span>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead"><span>Media &amp; carrier path</span></div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip">packet_loss_pct <b>{{ tm.internal?.media?.packet_loss_pct ?? 0 }}%</b></span>
                <span class="cr-wf-chip">jitter_ms <b>{{ tm.internal?.media?.jitter_ms ?? 0 }} ms</b></span>
                <span class="cr-wf-chip">codec <b>{{ tm.internal?.media?.codec ?? '—' }}</b></span>
                <span class="cr-wf-chip">8 kHz check <b>{{ tm.internal?.media?.khz_8_ok ? 'PASS' : 'WARN' }}</b></span>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead"><span>Dial contract &amp; control plane</span></div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip">intent_claim_miss <b>{{ tm.internal?.dial_contract?.intent_claim_miss ?? 0 }}</b></span>
                <span class="cr-wf-chip">missing_config <b>{{ tm.internal?.dial_contract?.missing_config ?? 0 }}</b></span>
                <span class="cr-wf-chip">backup_used <b>{{ tm.internal?.dial_contract?.backup_used ?? 0 }}</b></span>
                <span class="cr-wf-chip">analyze_lag_p95 <b>{{ tm.health.analyze_lag_p95_s }}s</b></span>
                <span class="cr-wf-chip">redial_lag_p95 <b>{{ tm.health.redial_lag_p95_s }}s</b></span>
                <span class="cr-wf-chip">webhook_fail <b>{{ pct1(tm.health.webhook_fail_rate) }}</b></span>
                <span class="cr-wf-chip">Echo↔Clarix delta <b>{{ tm.health.echo_clarix_delta }}</b></span>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead"><span>SRE &amp; worker runtime</span></div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip">bridge_down ∧ queue&gt;0 <b>{{ tm.internal?.sre?.bridge_down_queue ?? 0 }}</b></span>
                <span class="cr-wf-chip">loop_lag_ms <b>{{ tm.internal?.sre?.loop_lag_ms ?? 0 }} ms</b></span>
                <span class="cr-wf-chip">concurrency_saturation <b>{{ tm.internal?.sre?.concurrency_pct ?? 0 }}%</b></span>
              </div>
            </div>

            <div class="card mt-pad">
              <div class="cr-thead"><span>Playback correctness (Cascade PRD)</span></div>
              <div class="cr-wf-chips">
                <span class="cr-wf-chip">tts_cancel_ms <b>{{ tm.internal?.playback?.tts_cancel_ms ?? 0 }} ms</b></span>
                <span class="cr-wf-chip">alignment_source <b>{{ tm.internal?.playback?.alignment_source ?? '—' }}</b></span>
                <span class="cr-wf-chip">tag_leak <b>{{ tm.internal?.playback?.tag_leak ?? 0 }}</b></span>
              </div>
            </div>
          </div>
        }
      }
    </div>
  `,
  styles: [`
    .mt-sub { margin: 3px 0 0; font-size: 13px; color: var(--ds-text-muted); }
    .mt-muted { color: var(--ds-text-muted); font-size: 12px; }
    .mt-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .mt-sel { min-width: 150px; max-width: 220px; min-height: 30px; }
    .mt-chk { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--ds-text-muted); cursor: pointer; }
    .mt-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--ds-border); overflow-x: auto; }
    .mt-tab { display: inline-flex; align-items: center; gap: 6px; padding: 9px 14px; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--ds-text-muted); font: inherit; font-size: 13px; font-weight: 550; cursor: pointer; white-space: nowrap; }
    .mt-tab:hover { color: var(--ds-text); }
    .mt-tab.on { color: var(--ds-accent-fg, var(--ds-accent)); border-bottom-color: var(--ds-accent, #047857); font-weight: 650; }
    .mt-kpis-6 { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
    .mt-funnel-strip { display: flex; align-items: center; gap: 8px; padding: 12px 14px; overflow-x: auto; }
    .mt-fstep { flex: 1 1 0; min-width: 110px; border: 1px solid var(--ds-border); border-radius: 9px; padding: 8px 10px; display: grid; gap: 2px; background: var(--ds-surface-sunken); }
    .mt-fstep span { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--ds-text-muted); font-weight: 600; }
    .mt-fstep b { font-size: 18px; font-variant-numeric: tabular-nums; }
    .mt-fstep small { font-size: 11px; color: var(--ds-text-muted); }
    .mt-fstep.good { border-color: var(--ds-success-border); background: var(--ds-success-bg); }
    .mt-fstep.good b { color: var(--ds-success-fg); }
    .mt-farr { color: var(--ds-text-muted); font-size: 14px; flex: none; }
    .mt-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .mt-pad { padding: 12px 14px; display: grid; gap: 10px; align-content: start; min-width: 0; }
    .mt-mini-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .mt-mini-kpis > div { border: 1px solid var(--ds-border); border-radius: 8px; background: var(--ds-surface-sunken); padding: 8px 10px; display: grid; gap: 2px; }
    .mt-mini-kpis span { font-size: 11px; color: var(--ds-text-muted); font-weight: 600; }
    .mt-mini-kpis b { font-size: 16px; font-variant-numeric: tabular-nums; }
    .mt-mini-kpis small { font-size: 11px; color: var(--ds-text-muted); }
    .mt-tbl th, .mt-tbl td { padding: 7px 10px; }
    .mt-tbl .num { text-align: right; font-variant-numeric: tabular-nums; }
    .mt-cut { max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mt-link { color: var(--ds-accent-fg, var(--ds-accent)); text-decoration: none; font-weight: 600; }
    .mt-link:hover { text-decoration: underline; }
    @media (max-width: 1180px) { .mt-kpis-6 { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
    @media (max-width: 900px) { .mt-grid-2 { grid-template-columns: 1fr; } }
    @media (max-width: 640px) {
      .mt-kpis-6 { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .mt-mini-kpis { grid-template-columns: 1fr; }
      .mt-funnel-strip { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .mt-farr { display: none; }
    }
  `],
})
export class MetricsComponent {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  readonly PERIODS: { key: Period; label: string }[] = [
    { key: 'today', label: 'Today' },
    { key: '7d', label: '7d' },
    { key: '30d', label: '30d' },
    { key: 'all', label: 'All' },
  ];

  protected readonly period = signal<Period>('30d');
  protected readonly agent = signal('');
  protected readonly includeTests = signal(false);
  protected readonly tab = signal<MetricsTab>('business');
  protected readonly wfMode = signal<'p50' | 'p95'>('p50');
  protected readonly isPlatformAdmin = computed(() => !!this.auth.me()?.platform_admin);

  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly r = signal<CallingReport | null>(null);
  protected readonly campaigns = signal<CampaignLine[]>([]);
  protected readonly visibleCampaigns = computed(() => {
    const a = this.agent();
    const list = this.campaigns();
    return (a ? list.filter((c) => c.agent_key === a) : list).slice(0, 8);
  });

  private seq = 0;

  constructor() {
    effect(() => {
      if (!this.isPlatformAdmin() && this.tab() === 'internal') this.tab.set('business');
    });
    effect(() => {
      this.period();
      this.agent();
      this.includeTests();
      untracked(() => this.load());
    });
  }

  private range(): { from: string; to: string } {
    const p = this.period();
    if (p === 'all') return { from: '', to: '' };
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = p === 'today' ? 1 : p === '7d' ? 7 : 30;
    start.setDate(start.getDate() - (days - 1));
    return { from: start.toISOString(), to: now.toISOString() };
  }

  async load(): Promise<void> {
    const my = ++this.seq;
    const { from, to } = this.range();
    this.loading.set(true);
    this.error.set('');
    try {
      const [rep, camps] = await Promise.all([
        this.api.callingReport({ from, to, agents: this.agent() ? [this.agent()] : [], includeTests: this.includeTests() }),
        this.api.reportCampaigns({ from: from || null, to: to || null, state: 'all', q: '', skip: 0, limit: 15 }),
      ]);
      if (my !== this.seq) return;
      this.r.set(rep);
      this.campaigns.set(camps?.rows || []);
    } catch {
      if (my === this.seq) this.error.set('Could not load metrics right now.');
    } finally {
      if (my === this.seq) this.loading.set(false);
    }
  }

  protected wfPct(wf: WaterfallPercentile, v: number): number {
    return wf.total_ttfa_ms > 0 ? Math.max(2, Math.round((v / wf.total_ttfa_ms) * 100)) : 0;
  }
  protected kpiTone(v: number | null | undefined, good: number, warn: number): string {
    return v == null ? '' : v >= good ? 'good' : v >= warn ? 'warn' : 'bad';
  }
  protected costTone(v: number | null | undefined, goodMax: number, warnMax: number): string {
    return v == null ? '' : v <= goodMax ? 'good' : v <= warnMax ? 'warn' : 'bad';
  }
  protected num(n: number): string { return (n ?? 0).toLocaleString('en-IN'); }
  protected pct(x: number | null | undefined): string { return x == null ? '—' : `${Math.round(x * 100)}%`; }
  protected pct1(x: number | null | undefined): string { return x == null ? '—' : `${(x * 100).toFixed(1)}%`; }
  protected mmss(s: number | null | undefined): string { if (s == null) return '—'; const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; }
  protected cleanName(s: string): string { return String(s || '').replace(/_[0-9a-f]{20,}$/i, '').trim(); }
}
