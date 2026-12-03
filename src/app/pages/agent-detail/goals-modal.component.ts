import { Component, HostListener, computed, effect, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IconComponent } from '../../components/icon/icon.component';
import {
  CAMPAIGN_AGGS, CONDITION_OPERATORS, CallGoalRule, CallRollupMode,
  CampaignGoalKind, CampaignGoalRule, ConditionGroup, GoalCondition, GoalConfig,
  GoalFieldOption, NUM_COMPARE_OPS, blankCallGoal, blankCampaignGoal,
  blankCondition, buildGoalFieldOptions, defaultGoalConfigFromOutputs,
  evaluateCallGoals, evaluateCampaignGoals,
} from './goal-models';

interface DrySampleRow {
  caller_name: string;
  committed_qty: number;
  accepted_po_count: number;
  call_result: string;
  po_acceptance_intent: string;
}

/**
 * Modern, natural-language Call Outcome & Campaign Target builder.
 */
@Component({
  selector: 'app-goals-modal',
  standalone: true,
  imports: [FormsModule, IconComponent],
  template: `
    @if (open()) {
      <div class="modal-backdrop" (click)="close.emit()">
        <div
          class="modal agent-modal gm-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Goals configuration"
          (click)="$event.stopPropagation(); tplMenuOpen.set(false)"
        >
          <div class="modal-head">
            <div class="gm-head-copy">
              <div class="modal-title gm-title">
                <span class="gm-head-ico" aria-hidden="true"><app-icon name="target" [size]="15"></app-icon></span>
                <span>Goals &amp; Outcomes</span>
                @if (agentLabel()) {
                  <span class="tag">{{ agentLabel() }}</span>
                }
              </div>
              <div class="modal-sub">
                Classify calls into <b>Positive</b>, <b>Partial</b>, or <b>Negative</b> outcomes and set campaign KPI targets.
              </div>
            </div>
            <button type="button" class="btn-icon" aria-label="Close" (click)="close.emit()">
              <app-icon name="close" [size]="16"></app-icon>
            </button>
          </div>

          <div class="gm-tabs-bar">
            <div class="seg" role="tablist" aria-label="Goal scope">
              <button
                type="button"
                role="tab"
                [class.on]="tab() === 'call'"
                [attr.aria-selected]="tab() === 'call'"
                (click)="tab.set('call')"
              >
                Call outcomes ({{ draft().call_goals.length }})
              </button>
              <button
                type="button"
                role="tab"
                [class.on]="tab() === 'campaign'"
                [attr.aria-selected]="tab() === 'campaign'"
                (click)="tab.set('campaign')"
              >
                Campaign targets ({{ draft().campaign_goals.length }})
              </button>
            </div>

            <div class="gm-add-group gm-ml-auto">
              <div class="rw-add-wrap" (click)="$event.stopPropagation()">
                <button type="button" class="btn btn-sm" (click)="tplMenuOpen.set(!tplMenuOpen())" [attr.aria-expanded]="tplMenuOpen()">
                  <app-icon name="sparkles" [size]="12"></app-icon> Use template
                </button>
                @if (tplMenuOpen()) {
                  <div class="rw-type-menu ad-menu-down" role="menu">
                    @if (tab() === 'call') {
                      <button type="button" role="menuitem" (click)="addCallTemplate('confirm')">Positive confirmation goal</button>
                      <button type="button" role="menuitem" (click)="addCallTemplate('escalation')">Rejection / Escalation guard</button>
                    } @else {
                      <button type="button" role="menuitem" (click)="addCampaignGoal('target')">Cumulative KPI target</button>
                      <button type="button" role="menuitem" (click)="addCampaignGoal('extrema')">Top / Min contributor</button>
                    }
                    <button type="button" role="menuitem" (click)="resetDefaults(); tplMenuOpen.set(false)">Reset to agent defaults</button>
                  </div>
                }
              </div>

              @if (tab() === 'call') {
                <button type="button" class="btn btn-sm btn-primary" (click)="addCallGoal()">
                  <app-icon name="plus" [size]="13"></app-icon> New goal
                </button>
              } @else {
                <button type="button" class="btn btn-sm btn-primary" (click)="addCampaignGoal('target')">
                  <app-icon name="plus" [size]="13"></app-icon> New target
                </button>
              }
            </div>
          </div>

          <div class="modal-body gm-body">
            @if (tab() === 'call') {
              @if (draft().call_goals.length > 1) {
                <div class="gm-rollup-bar">
                  <div class="gm-rollup-copy">
                    <b>Multiple call goals</b>
                    <small>How individual goal results roll up into one overall call score</small>
                  </div>
                  <div class="seg" role="group" aria-label="Call goals rollup rule">
                    <button type="button" [class.on]="draft().call_rollup === 'all_positive'" (click)="setRollup('all_positive')" title="Positive only when every enabled goal is Positive">All pass</button>
                    <button type="button" [class.on]="draft().call_rollup === 'any_positive'" (click)="setRollup('any_positive')" title="Positive if any enabled goal is Positive and none are Negative">Any passes</button>
                    <button type="button" [class.on]="draft().call_rollup === 'majority'" (click)="setRollup('majority')" title="Outcome decided by majority">Majority</button>
                  </div>
                </div>
              }

              <div class="gm-list">
                @for (g of draft().call_goals; track g.id; let gi = $index) {
                  <section class="gm-row-card" [class.off]="!g.enabled" [class.open]="expandedCallId() === g.id">
                    <div class="gm-row-head" (click)="toggleExpandCall(g.id)">
                      <label class="switch" (click)="$event.stopPropagation()" title="Enable or disable goal">
                        <input
                          type="checkbox"
                          [checked]="g.enabled"
                          (change)="patchCallGoal(gi, { enabled: $any($event.target).checked })"
                          [attr.aria-label]="'Enable goal ' + g.name"
                        />
                        <i></i>
                      </label>
                      <div class="gm-row-copy">
                        <div class="gm-row-title-line">
                          <b>{{ g.name || 'Untitled goal' }}</b>
                          @if (g.conditional) { <span class="tag info" style="font-size:10.5px">Conditional</span> }
                        </div>
                        <div class="gm-summary-pills">
                          <span class="gm-pill pos">Positive: {{ summarizeGroup(g.positive) }}</span>
                          <span class="gm-pill neg">Negative: {{ summarizeGroup(g.negative) }}</span>
                          <span class="gm-pill par">Else: Partial</span>
                        </div>
                      </div>
                      <div class="gm-row-actions" (click)="$event.stopPropagation()">
                        <button type="button" class="btn-icon" aria-label="Move goal up" [disabled]="gi === 0" (click)="moveCallGoal(gi, -1)">↑</button>
                        <button type="button" class="btn-icon" aria-label="Move goal down" [disabled]="gi === draft().call_goals.length - 1" (click)="moveCallGoal(gi, 1)">↓</button>
                        <button
                          type="button"
                          class="btn btn-sm"
                          (click)="toggleExpandCall(g.id)"
                          [attr.aria-expanded]="expandedCallId() === g.id"
                        >
                          {{ expandedCallId() === g.id ? 'Done' : 'Edit' }}
                        </button>
                        <button
                          type="button"
                          class="btn-icon"
                          aria-label="Delete call goal"
                          (click)="removeCallGoal(gi)"
                        >
                          <app-icon name="trash" [size]="13"></app-icon>
                        </button>
                      </div>
                    </div>

                    @if (expandedCallId() === g.id) {
                      <div class="gm-row-body">
                        <div class="gm-edit-top">
                          <label class="field" style="flex:1; min-width:220px">
                            <span class="field-label">Goal name</span>
                            <input
                              class="input"
                              [ngModel]="g.name"
                              (ngModelChange)="patchCallGoal(gi, { name: $event })"
                              placeholder="e.g. PO acceptance &amp; dispatch date confirmed"
                            />
                          </label>
                          <label class="gm-cond-toggle">
                            <input type="checkbox" [checked]="g.conditional" (change)="toggleCallConditional(gi)" />
                            <span>Only check this goal when…</span>
                          </label>
                        </div>

                        @if (g.conditional) {
                          <div class="gm-rule-block">
                            <div class="gm-rule-head">
                              <span class="gm-badge-tag info">When</span>
                              <b>Activate this goal only if</b>
                              <div class="gm-logic-seg gm-ml-auto">
                                <button type="button" [class.on]="g.when.logic === 'all'" (click)="setCallGroupLogic(gi, 'when', 'all')">Match ALL</button>
                                <button type="button" [class.on]="g.when.logic === 'any'" (click)="setCallGroupLogic(gi, 'when', 'any')">Match ANY</button>
                              </div>
                              <button type="button" class="btn btn-sm" (click)="addCallCond(gi, 'when')">+ Condition</button>
                            </div>
                            @for (c of g.when.conditions; track $index; let ci = $index) {
                              <div class="gm-cond-wrap">
                                <div class="gm-cond-row">
                                  <select class="select" [ngModel]="c.field" (ngModelChange)="patchCallCond(gi, 'when', ci, { field: $event })" aria-label="Activation field">
                                    @for (grp of fieldGroups(); track grp.group) {
                                      <optgroup [label]="grp.group">
                                        @for (f of grp.items; track f.value) { <option [value]="f.value">{{ f.label }}</option> }
                                      </optgroup>
                                    }
                                  </select>
                                  <select class="select" [ngModel]="c.op" (ngModelChange)="patchCallCond(gi, 'when', ci, { op: $event })" aria-label="Activation operator">
                                    @for (op of operators; track op.value) { <option [value]="op.value">{{ op.label }}</option> }
                                  </select>
                                  @if (opNeedsVal(c.op)) {
                                    <input class="input" [ngModel]="c.value" (ngModelChange)="patchCallCond(gi, 'when', ci, { value: $event })" placeholder="Type or pick value below" aria-label="Activation value" />
                                  } @else {
                                    <span class="gm-no-val">No value needed</span>
                                  }
                                  <button type="button" class="btn-icon" aria-label="Remove condition" (click)="removeCallCond(gi, 'when', ci)"><app-icon name="close" [size]="12"></app-icon></button>
                                </div>
                                @if (opNeedsVal(c.op) && choicesFor(c.field).length) {
                                  <div class="gm-chip-picker">
                                    @for (opt of choicesFor(c.field); track opt) {
                                      <button type="button" class="gm-choice-chip" [class.on]="hasToken(c.value, opt)" (click)="toggleConditionChoice(gi, 'when', ci, opt, c.op)">{{ opt }}</button>
                                    }
                                  </div>
                                }
                              </div>
                            }
                          </div>
                        }

                        <div class="gm-rule-block pos">
                          <div class="gm-rule-head">
                            <span class="gm-badge-tag pos">Positive</span>
                            <b>Mark call Positive when</b>
                            <div class="gm-logic-seg gm-ml-auto">
                              <button type="button" [class.on]="g.positive.logic === 'all'" (click)="setCallGroupLogic(gi, 'positive', 'all')">Match ALL</button>
                              <button type="button" [class.on]="g.positive.logic === 'any'" (click)="setCallGroupLogic(gi, 'positive', 'any')">Match ANY</button>
                            </div>
                            <button type="button" class="btn btn-sm" (click)="addCallCond(gi, 'positive')">+ Condition</button>
                          </div>
                          @for (c of g.positive.conditions; track $index; let ci = $index) {
                            <div class="gm-cond-wrap">
                              <div class="gm-cond-row">
                                <select class="select" [ngModel]="c.field" (ngModelChange)="patchCallCond(gi, 'positive', ci, { field: $event })" aria-label="Positive field">
                                  @for (grp of fieldGroups(); track grp.group) {
                                    <optgroup [label]="grp.group">
                                      @for (f of grp.items; track f.value) { <option [value]="f.value">{{ f.label }}</option> }
                                    </optgroup>
                                  }
                                </select>
                                <select class="select" [ngModel]="c.op" (ngModelChange)="patchCallCond(gi, 'positive', ci, { op: $event })" aria-label="Positive operator">
                                  @for (op of operators; track op.value) { <option [value]="op.value">{{ op.label }}</option> }
                                </select>
                                @if (opNeedsVal(c.op)) {
                                  <input class="input" [ngModel]="c.value" (ngModelChange)="patchCallCond(gi, 'positive', ci, { value: $event })" placeholder="Type value or click option" aria-label="Positive value" />
                                } @else {
                                  <span class="gm-no-val">No value needed</span>
                                }
                                <button type="button" class="btn-icon" aria-label="Remove condition" (click)="removeCallCond(gi, 'positive', ci)"><app-icon name="close" [size]="12"></app-icon></button>
                              </div>
                              @if (opNeedsVal(c.op) && choicesFor(c.field).length) {
                                <div class="gm-chip-picker">
                                  @for (opt of choicesFor(c.field); track opt) {
                                    <button type="button" class="gm-choice-chip" [class.on]="hasToken(c.value, opt)" (click)="toggleConditionChoice(gi, 'positive', ci, opt, c.op)">{{ opt }}</button>
                                  }
                                </div>
                              }
                            </div>
                          }
                        </div>

                        <div class="gm-rule-block neg">
                          <div class="gm-rule-head">
                            <span class="gm-badge-tag neg">Negative</span>
                            <b>Mark call Negative when</b>
                            <div class="gm-logic-seg gm-ml-auto">
                              <button type="button" [class.on]="g.negative.logic === 'all'" (click)="setCallGroupLogic(gi, 'negative', 'all')">Match ALL</button>
                              <button type="button" [class.on]="g.negative.logic === 'any'" (click)="setCallGroupLogic(gi, 'negative', 'any')">Match ANY</button>
                            </div>
                            <button type="button" class="btn btn-sm" (click)="addCallCond(gi, 'negative')">+ Condition</button>
                          </div>
                          @for (c of g.negative.conditions; track $index; let ci = $index) {
                            <div class="gm-cond-wrap">
                              <div class="gm-cond-row">
                                <select class="select" [ngModel]="c.field" (ngModelChange)="patchCallCond(gi, 'negative', ci, { field: $event })" aria-label="Negative field">
                                  @for (grp of fieldGroups(); track grp.group) {
                                    <optgroup [label]="grp.group">
                                      @for (f of grp.items; track f.value) { <option [value]="f.value">{{ f.label }}</option> }
                                    </optgroup>
                                  }
                                </select>
                                <select class="select" [ngModel]="c.op" (ngModelChange)="patchCallCond(gi, 'negative', ci, { op: $event })" aria-label="Negative operator">
                                  @for (op of operators; track op.value) { <option [value]="op.value">{{ op.label }}</option> }
                                </select>
                                @if (opNeedsVal(c.op)) {
                                  <input class="input" [ngModel]="c.value" (ngModelChange)="patchCallCond(gi, 'negative', ci, { value: $event })" placeholder="Type value or click option" aria-label="Negative value" />
                                } @else {
                                  <span class="gm-no-val">No value needed</span>
                                }
                                <button type="button" class="btn-icon" aria-label="Remove condition" (click)="removeCallCond(gi, 'negative', ci)"><app-icon name="close" [size]="12"></app-icon></button>
                              </div>
                              @if (opNeedsVal(c.op) && choicesFor(c.field).length) {
                                <div class="gm-chip-picker">
                                  @for (opt of choicesFor(c.field); track opt) {
                                    <button type="button" class="gm-choice-chip" [class.on]="hasToken(c.value, opt)" (click)="toggleConditionChoice(gi, 'negative', ci, opt, c.op)">{{ opt }}</button>
                                  }
                                </div>
                              }
                            </div>
                          }
                        </div>

                        <div class="gm-else-banner">
                          <span class="gm-badge-tag par">Else · Partial</span>
                          <span>If neither Positive nor Negative conditions match, the call automatically scores <b>Partial</b>.</span>
                        </div>
                      </div>
                    }
                  </section>
                } @empty {
                  <div class="empty-sub">No call goals defined yet. Click “+ New goal” or choose a starter from “Use template”.</div>
                }
              </div>

              <!-- Interactive Sample Tester -->
              <div class="gm-sim-drawer">
                <button type="button" class="gm-sim-toggle" (click)="simDrawerOpen.set(!simDrawerOpen())" [attr.aria-expanded]="simDrawerOpen()">
                  <span>Test goal rules against a sample call</span>
                  <span class="tag" [class.ok]="simCallResult().overall === 'positive'" [class.bad]="simCallResult().overall === 'negative'" [class.warn]="simCallResult().overall === 'partial'">
                    Result: {{ simCallResult().overall ? simCallResult().overall!.toUpperCase() : 'NONE' }}
                  </span>
                  <span class="gm-sim-chevron">{{ simDrawerOpen() ? '▾' : '▸' }}</span>
                </button>
                @if (simDrawerOpen()) {
                  <div class="gm-sim-body">
                    <div class="gm-sim-head">
                      <b>Load sample outcome:</b>
                      <div class="gm-sim-presets">
                        <button type="button" class="btn btn-sm" (click)="loadSimPreset('positive')">Sample Positive</button>
                        <button type="button" class="btn btn-sm" (click)="loadSimPreset('partial')">Sample Partial</button>
                        <button type="button" class="btn btn-sm" (click)="loadSimPreset('negative')">Sample Negative</button>
                      </div>
                    </div>

                    <div class="gm-sim-inputs">
                      @for (sf of simEditableFields(); track sf.key) {
                        <label class="field">
                          <span class="field-label mono">{{ sf.key }}</span>
                          @if (sf.options?.length) {
                            <select class="select" [ngModel]="simValue(sf.key)" (ngModelChange)="setSimValue(sf.key, $event)">
                              <option value="">(empty)</option>
                              @for (opt of sf.options; track opt) { <option [value]="opt">{{ opt }}</option> }
                            </select>
                          } @else if (sf.type === 'boolean') {
                            <select class="select" [ngModel]="simValue(sf.key)" (ngModelChange)="setSimValue(sf.key, $event)">
                              <option value="true">true</option>
                              <option value="false">false</option>
                            </select>
                          } @else {
                            <input class="input mono" [type]="sf.type === 'number' ? 'number' : 'text'" [ngModel]="simValue(sf.key)" (ngModelChange)="setSimValue(sf.key, $event)" />
                          }
                        </label>
                      }
                    </div>

                    <div class="gm-sim-traces">
                      @for (item of simCallResult().goals; track item.id) {
                        <div class="gm-sim-row">
                          <span class="tag" [class.ok]="item.outcome === 'positive'" [class.bad]="item.outcome === 'negative'" [class.warn]="item.outcome === 'partial'">{{ item.outcome }}</span>
                          <b>{{ item.name }}</b>
                        </div>
                      }
                    </div>
                  </div>
                }
              </div>
            } @else {
              <div class="gm-list">
                @for (cg of draft().campaign_goals; track cg.id; let ci = $index) {
                  <section class="gm-row-card" [class.off]="!cg.enabled" [class.open]="expandedCampId() === cg.id">
                    <div class="gm-row-head" (click)="toggleExpandCamp(cg.id)">
                      <label class="switch" (click)="$event.stopPropagation()" title="Enable campaign target">
                        <input
                          type="checkbox"
                          [checked]="cg.enabled"
                          (change)="patchCampaignGoal(ci, { enabled: $any($event.target).checked })"
                          [attr.aria-label]="'Enable campaign goal ' + cg.name"
                        />
                        <i></i>
                      </label>
                      <div class="gm-row-copy">
                        <div class="gm-row-title-line">
                          <b>{{ cg.name || 'Untitled campaign target' }}</b>
                          <span class="tag info" style="font-size:10.5px">{{ cg.kind === 'extrema' ? 'Top contributor' : 'KPI Target' }}</span>
                        </div>
                        <div class="gm-summary-pills">
                          <span class="gm-pill">{{ cg.aggregation.toUpperCase() }}({{ cg.field === '__call_goal_positive__' ? 'positive_calls' : cg.field }})</span>
                          <span class="gm-pill pos">Target: {{ cg.target.toLocaleString('en-US') }} {{ cg.unit }}</span>
                        </div>
                      </div>
                      <div class="gm-row-actions" (click)="$event.stopPropagation()">
                        <button
                          type="button"
                          class="btn btn-sm"
                          (click)="toggleExpandCamp(cg.id)"
                          [attr.aria-expanded]="expandedCampId() === cg.id"
                        >
                          {{ expandedCampId() === cg.id ? 'Done' : 'Edit' }}
                        </button>
                        <button
                          type="button"
                          class="btn-icon"
                          aria-label="Delete campaign target"
                          (click)="removeCampaignGoal(ci)"
                        >
                          <app-icon name="trash" [size]="13"></app-icon>
                        </button>
                      </div>
                    </div>

                    @if (expandedCampId() === cg.id) {
                      <div class="gm-row-body">
                        <div class="gm-edit-top">
                          <label class="field" style="flex:1; min-width:220px">
                            <span class="field-label">Target name</span>
                            <input class="input" [ngModel]="cg.name" (ngModelChange)="patchCampaignGoal(ci, { name: $event })" placeholder="e.g. Packaging demand fulfilled" />
                          </label>
                          <div class="field">
                            <span class="field-label">Goal style</span>
                            <div class="seg" role="group" aria-label="Campaign goal style">
                              <button type="button" [class.on]="cg.kind === 'target'" (click)="patchCampaignGoal(ci, { kind: 'target' })">KPI Target</button>
                              <button type="button" [class.on]="cg.kind === 'extrema'" (click)="patchCampaignGoal(ci, { kind: 'extrema' })">Top contributor</button>
                            </div>
                          </div>
                        </div>

                        <div class="gm-cmp-grid">
                          <label class="field">
                            <span class="field-label">How to measure</span>
                            <select class="select" [ngModel]="cg.aggregation" (ngModelChange)="patchCampaignGoal(ci, { aggregation: $event })">
                              @for (a of aggs; track a.value) { <option [value]="a.value">{{ a.label }}</option> }
                            </select>
                          </label>
                          <label class="field">
                            <span class="field-label">Measured field</span>
                            <select class="select" [ngModel]="cg.field" (ngModelChange)="patchCampaignGoal(ci, { field: $event })">
                              <option value="__call_goal_positive__">Positive Call Goals (calls)</option>
                              @for (f of campaignFieldOptions(); track f.value) { <option [value]="f.value">{{ f.label }}</option> }
                            </select>
                          </label>
                          <label class="field">
                            <span class="field-label">Goal target</span>
                            <input class="input mono" type="number" [ngModel]="cg.target" (ngModelChange)="onTargetChange(ci, +$event || 0)" />
                          </label>
                          <label class="field">
                            <span class="field-label">Unit label</span>
                            <input class="input" [ngModel]="cg.unit" (ngModelChange)="patchCampaignGoal(ci, { unit: $event })" placeholder="calls, pcs, or %" />
                          </label>
                        </div>

                        <div class="gm-thresh-grid">
                          <div class="gm-rule-block pos">
                            <div class="gm-rule-head">
                              <span class="gm-badge-tag pos">Green · On track</span>
                            </div>
                            <div class="gm-num-pair">
                              <select class="select" [ngModel]="cg.positive_op" (ngModelChange)="patchCampaignGoal(ci, { positive_op: $event })">
                                @for (op of numOps; track op.value) { <option [value]="op.value">{{ op.label }}</option> }
                              </select>
                              <input class="input mono" type="number" [ngModel]="cg.positive_value" (ngModelChange)="patchCampaignGoal(ci, { positive_value: +$event || 0 })" />
                            </div>
                          </div>
                          <div class="gm-rule-block neg">
                            <div class="gm-rule-head">
                              <span class="gm-badge-tag neg">Red · At risk</span>
                            </div>
                            <div class="gm-num-pair">
                              <select class="select" [ngModel]="cg.negative_op" (ngModelChange)="patchCampaignGoal(ci, { negative_op: $event })">
                                @for (op of numOps; track op.value) { <option [value]="op.value">{{ op.label }}</option> }
                              </select>
                              <input class="input mono" type="number" [ngModel]="cg.negative_value" (ngModelChange)="patchCampaignGoal(ci, { negative_value: +$event || 0 })" />
                            </div>
                          </div>
                        </div>

                        <div class="gm-edit-top">
                          <label class="field" style="flex:1; min-width:180px">
                            <span class="field-label">Group leaderboard by</span>
                            <input class="input mono" [ngModel]="cg.group_by" (ngModelChange)="patchCampaignGoal(ci, { group_by: $event })" placeholder="caller_name" />
                          </label>
                          <label class="gm-cond-toggle">
                            <input type="checkbox" [checked]="cg.conditional" (change)="toggleCampaignFilter(ci)" />
                            <span>Only include matching calls…</span>
                          </label>
                        </div>

                        @if (cg.conditional) {
                          <div class="gm-rule-block">
                            <div class="gm-rule-head">
                              <span class="gm-badge-tag info">Filter</span>
                              <b>Include calls matching</b>
                              <div class="gm-logic-seg gm-ml-auto">
                                <button type="button" [class.on]="cg.filter.logic === 'all'" (click)="setCampaignFilterLogic(ci, 'all')">ALL</button>
                                <button type="button" [class.on]="cg.filter.logic === 'any'" (click)="setCampaignFilterLogic(ci, 'any')">ANY</button>
                              </div>
                              <button type="button" class="btn btn-sm" (click)="addCampaignCond(ci)">+ Rule</button>
                            </div>
                            @for (fc of cg.filter.conditions; track $index; let fi = $index) {
                              <div class="gm-cond-row">
                                <select class="select" [ngModel]="fc.field" (ngModelChange)="patchCampaignCond(ci, fi, { field: $event })" aria-label="Filter field">
                                  @for (grp of fieldGroups(); track grp.group) {
                                    <optgroup [label]="grp.group">
                                      @for (f of grp.items; track f.value) { <option [value]="f.value">{{ f.label }}</option> }
                                    </optgroup>
                                  }
                                </select>
                                <select class="select" [ngModel]="fc.op" (ngModelChange)="patchCampaignCond(ci, fi, { op: $event })" aria-label="Filter operator">
                                  @for (op of operators; track op.value) { <option [value]="op.value">{{ op.label }}</option> }
                                </select>
                                @if (opNeedsVal(fc.op)) {
                                  <input class="input" [ngModel]="fc.value" (ngModelChange)="patchCampaignCond(ci, fi, { value: $event })" placeholder="Value" aria-label="Filter value" />
                                } @else {
                                  <span class="gm-no-val">No value needed</span>
                                }
                                <button type="button" class="btn-icon" aria-label="Remove filter rule" (click)="removeCampaignCond(ci, fi)"><app-icon name="close" [size]="12"></app-icon></button>
                              </div>
                            }
                          </div>
                        }
                      </div>
                    }
                  </section>
                } @empty {
                  <div class="empty-sub">No campaign targets yet. Click “+ New target” above.</div>
                }
              </div>

              <div class="gm-sim-drawer">
                <button type="button" class="gm-sim-toggle" (click)="cmpDrawerOpen.set(!cmpDrawerOpen())" [attr.aria-expanded]="cmpDrawerOpen()">
                  <span>Preview campaign rollup across sample calls</span>
                  <span class="gm-sim-chevron">{{ cmpDrawerOpen() ? '▾' : '▸' }}</span>
                </button>
                @if (cmpDrawerOpen()) {
                  <div class="gm-sim-body">
                    <div class="gm-sim-inputs">
                      @for (s of cmpSimRows(); track s.caller_name; let si = $index) {
                        <label class="field">
                          <span class="field-label">{{ s.caller_name }}</span>
                          <input
                            class="input mono"
                            type="number"
                            min="0"
                            [ngModel]="hasRowsSchema() ? s.committed_qty : s.accepted_po_count"
                            (ngModelChange)="setCmpSimQty(si, +$event || 0)"
                          />
                        </label>
                      }
                    </div>
                    <div class="gm-sim-traces">
                      @for (res of simCampaignResult(); track res.id) {
                        <div class="gm-sim-row">
                          <span class="tag" [class.ok]="res.outcome === 'positive'" [class.bad]="res.outcome === 'negative'" [class.warn]="res.outcome === 'partial'">{{ res.outcome.toUpperCase() }}</span>
                          <b>{{ res.name }}</b>
                          <span class="mono gm-ml-auto">
                            @if (res.kind === 'extrema' && res.leader) {
                              {{ res.leader.name }} ({{ res.leader.value.toLocaleString('en-US') }} {{ res.unit }})
                            } @else {
                              {{ res.current_value.toLocaleString('en-US') }} / {{ res.target.toLocaleString('en-US') }} {{ res.unit }}
                            }
                          </span>
                        </div>
                      }
                    </div>
                  </div>
                }
              </div>
            }
          </div>

          <div class="modal-foot gm-foot">
            <span class="row-sub">
              {{ enabledCallCount() }} call goal{{ enabledCallCount() === 1 ? '' : 's' }} · {{ enabledCampaignCount() }} campaign target{{ enabledCampaignCount() === 1 ? '' : 's' }} active
            </span>
            <span class="gm-ml-auto"></span>
            <button type="button" class="btn" (click)="close.emit()">Cancel</button>
            <button type="button" class="btn btn-primary" (click)="save.emit(draft())">Save goals</button>
          </div>
        </div>
      </div>
    }
  `,
  styles: [`
    .gm-modal { width: min(820px, 94vw); max-width: none; }
    .gm-head-copy { min-width: 0; }
    .gm-title { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .gm-head-ico { width: 28px; height: 28px; border-radius: 8px; background: var(--ds-accent-soft); color: var(--ds-accent-fg); display: grid; place-items: center; }
    .gm-tabs-bar { padding: 10px 18px 12px; border-bottom: 1px solid var(--ds-border-subtle); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .gm-ml-auto { margin-left: auto; }
    .gm-add-group { display: inline-flex; gap: 8px; align-items: center; }
    .gm-body { display: grid; gap: 12px; align-content: start; min-width: 0; min-height: 240px; }
    .gm-rollup-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--ds-border); background: var(--ds-surface-sunken); }
    .gm-rollup-copy { display: grid; gap: 2px; }
    .gm-rollup-copy b { font-size: 12.5px; }
    .gm-rollup-copy small { font-size: 11.5px; color: var(--ds-text-muted); }
    .gm-list { display: grid; gap: 10px; }
    .gm-row-card { border: 1px solid var(--ds-border); border-radius: 12px; background: var(--ds-surface); overflow: hidden; transition: border-color .14s ease, box-shadow .14s ease; }
    .gm-row-card.open { border-color: var(--ds-accent); box-shadow: 0 0 0 2px var(--ds-accent-soft); }
    .gm-row-card.off { opacity: .62; }
    .gm-row-head { display: flex; align-items: flex-start; gap: 12px; padding: 12px 14px; cursor: pointer; }
    .gm-row-head:hover { background: var(--ds-hover); }
    .gm-row-copy { flex: 1; min-width: 0; display: grid; gap: 6px; }
    .gm-row-title-line { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .gm-row-title-line b { font-size: 13.5px; color: var(--ds-text); }
    .gm-summary-pills { display: flex; gap: 6px; flex-wrap: wrap; }
    .gm-pill { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--ds-surface-sunken); border: 1px solid var(--ds-border); color: var(--ds-text-muted); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .gm-pill.pos { background: var(--ds-success-bg); border-color: var(--ds-success-border); color: var(--ds-success-fg); }
    .gm-pill.neg { background: var(--ds-danger-bg); border-color: var(--ds-danger-border); color: var(--ds-danger-fg); }
    .gm-pill.par { background: var(--ds-warning-bg); border-color: var(--ds-warning-border); color: var(--ds-warning-fg); }
    .gm-row-actions { display: inline-flex; align-items: center; gap: 4px; flex: none; }
    .gm-row-body { padding: 12px 14px 14px; border-top: 1px solid var(--ds-border-subtle); display: grid; gap: 12px; background: var(--ds-surface-sunken); }
    .gm-edit-top { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .gm-cond-toggle { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 500; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--ds-border); background: var(--ds-surface); cursor: pointer; }
    .gm-cond-toggle input { accent-color: var(--ds-accent); }
    .gm-rule-block { border: 1px solid var(--ds-border); border-radius: 10px; padding: 10px 12px; background: var(--ds-surface); display: grid; gap: 8px; }
    .gm-rule-block.pos { border-left: 3px solid var(--ds-success); }
    .gm-rule-block.neg { border-left: 3px solid var(--ds-danger); }
    .gm-rule-head { display: flex; align-items: center; gap: 8px; font-size: 12.5px; flex-wrap: wrap; }
    .gm-badge-tag { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; padding: 2px 7px; border-radius: 999px; }
    .gm-badge-tag.pos { background: var(--ds-success-bg); color: var(--ds-success-fg); }
    .gm-badge-tag.neg { background: var(--ds-danger-bg); color: var(--ds-danger-fg); }
    .gm-badge-tag.par { background: var(--ds-warning-bg); color: var(--ds-warning-fg); }
    .gm-badge-tag.info { background: var(--ds-info-bg); color: var(--ds-info-fg); }
    .gm-logic-seg { display: inline-flex; border: 1px solid var(--ds-border); border-radius: 7px; overflow: hidden; background: var(--ds-surface-sunken); }
    .gm-logic-seg button { border: 0; background: transparent; color: var(--ds-text-muted); padding: 3px 8px; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; }
    .gm-logic-seg button.on { background: var(--ds-text); color: var(--ds-surface); }
    .gm-cond-wrap { display: grid; gap: 6px; padding: 8px; border-radius: 8px; background: var(--ds-surface-sunken); border: 1px solid var(--ds-border-subtle); }
    .gm-cond-row { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, .95fr) minmax(0, 1.15fr) 28px; gap: 8px; align-items: center; }
    .gm-cond-row .select, .gm-cond-row .input { min-height: 32px; font-size: 12.5px; padding: 4px 8px; min-width: 0; }
    .gm-chip-picker { display: flex; gap: 5px; flex-wrap: wrap; padding-left: 2px; }
    .gm-choice-chip { border: 1px solid var(--ds-border); background: var(--ds-surface); color: var(--ds-text-muted); border-radius: 999px; padding: 2px 9px; font-size: 11px; font-weight: 600; cursor: pointer; }
    .gm-choice-chip:hover { border-color: var(--ds-accent); color: var(--ds-text); }
    .gm-choice-chip.on { background: var(--ds-accent-soft); border-color: var(--ds-accent); color: var(--ds-accent-fg); }
    .gm-no-val { text-align: center; color: var(--ds-text-muted); font-size: 11.5px; font-style: italic; }
    .gm-else-banner { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--ds-text-muted); padding: 8px 10px; border-radius: 9px; border: 1px dashed var(--ds-border-strong); background: var(--ds-surface); }
    .gm-cmp-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .gm-thresh-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .gm-num-pair { display: grid; grid-template-columns: 74px minmax(0, 1fr); gap: 6px; }
    .gm-sim-drawer { border: 1px solid var(--ds-border); border-radius: 10px; background: var(--ds-surface-sunken); overflow: hidden; }
    .gm-sim-toggle { width: 100%; border: 0; background: transparent; color: var(--ds-text); padding: 10px 12px; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; display: flex; align-items: center; gap: 8px; text-align: left; }
    .gm-sim-toggle:hover { background: var(--ds-hover); }
    .gm-sim-chevron { margin-left: auto; color: var(--ds-text-muted); }
    .gm-sim-body { padding: 0 12px 12px; display: grid; gap: 10px; border-top: 1px solid var(--ds-border-subtle); padding-top: 10px; }
    .gm-sim-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
    .gm-sim-presets { display: inline-flex; gap: 6px; flex-wrap: wrap; }
    .gm-sim-inputs { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
    .gm-sim-traces { display: grid; gap: 6px; }
    .gm-sim-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12.5px; padding: 7px 10px; border-radius: 8px; background: var(--ds-surface); border: 1px solid var(--ds-border); }
    .gm-foot { flex-wrap: wrap; gap: 8px; }
    @media (max-width: 680px) {
      .gm-cond-row, .gm-cmp-grid, .gm-thresh-grid { grid-template-columns: 1fr; }
    }
  `],
})
export class GoalsModalComponent {
  readonly open = input<boolean>(false);
  readonly goalConfig = input<GoalConfig>({ call_rollup: 'all_positive', call_goals: [], campaign_goals: [] });
  readonly outputs = input<any[]>([]);
  readonly inputs = input<any[]>([]);
  readonly agentLabel = input<string>('');
  readonly initialTab = input<'call' | 'campaign'>('call');

  readonly save = output<GoalConfig>();
  readonly close = output<void>();

  readonly operators = CONDITION_OPERATORS;
  readonly numOps = NUM_COMPARE_OPS;
  readonly aggs = CAMPAIGN_AGGS;

  tab = signal<'call' | 'campaign'>('call');
  draft = signal<GoalConfig>({ call_rollup: 'all_positive', call_goals: [], campaign_goals: [] });
  expandedCallId = signal<string | null>(null);
  expandedCampId = signal<string | null>(null);
  tplMenuOpen = signal(false);
  simDrawerOpen = signal(false);
  cmpDrawerOpen = signal(false);
  simData = signal<Record<string, any>>({});
  cmpSimRows = signal<DrySampleRow[]>([
    { caller_name: 'Supplier A Packaging', committed_qty: 4200, accepted_po_count: 2, call_result: 'completed', po_acceptance_intent: 'ACCEPTED' },
    { caller_name: 'Supplier B Polymers', committed_qty: 15000, accepted_po_count: 1, call_result: 'completed', po_acceptance_intent: 'WILL_ACCEPT' },
    { caller_name: 'Supplier D Print Pack', committed_qty: 12250, accepted_po_count: 4, call_result: 'completed', po_acceptance_intent: 'ACCEPTED' },
    { caller_name: 'Supplier G Labels', committed_qty: 20000, accepted_po_count: 3, call_result: 'completed', po_acceptance_intent: 'ACCEPTED' },
  ]);

  hasRowsSchema = computed(() => this.outputs().some((v) => v?.key === 'rows' && v?.type === 'list'));
  fieldOptions = computed<GoalFieldOption[]>(() => buildGoalFieldOptions(this.outputs(), this.inputs()));

  fieldGroups = computed(() => {
    const order: GoalFieldOption['group'][] = ['Post-call output', 'Row sub-field', 'Pre-call input'];
    return order
      .map((group) => ({ group, items: this.fieldOptions().filter((f) => f.group === group) }))
      .filter((g) => g.items.length > 0);
  });

  campaignFieldOptions = computed(() =>
    this.fieldOptions().filter((f) => f.type === 'number' || f.value.includes('committed_qty')),
  );

  enabledCallCount = computed(() => this.draft().call_goals.filter((g) => g.enabled !== false).length);
  enabledCampaignCount = computed(() => this.draft().campaign_goals.filter((g) => g.enabled !== false).length);

  simEditableFields = computed(() => {
    const referenced = new Set<string>();
    for (const g of this.draft().call_goals) {
      for (const c of [...(g.when?.conditions || []), ...(g.positive?.conditions || []), ...(g.negative?.conditions || [])]) {
        if (c?.field) referenced.add(c.field);
      }
    }
    const all: { key: string; type: string; options?: string[]; prio: number }[] = [];
    for (const v of this.outputs()) {
      if (!v?.key || v.key === 'agent_goal') continue;
      if (v.type === 'list' && Array.isArray(v.fields)) {
        const qKey = `${v.key}[].committed_qty`;
        all.push({ key: qKey, type: 'number', prio: referenced.has(qKey) ? 0 : 2 });
        const stField = v.fields.find((f: any) => f.key === 'dispatch_status' || f.type === 'enum');
        if (stField) {
          const sKey = `${v.key}[].${stField.key}`;
          all.push({ key: sKey, type: 'enum', options: stField.options || [], prio: referenced.has(sKey) ? 0 : 2 });
        }
      } else if (v.type === 'enum' || v.type === 'boolean' || v.type === 'number') {
        all.push({ key: v.key, type: v.type, options: v.options || [], prio: referenced.has(v.key) ? 0 : 1 });
      }
    }
    all.sort((a, b) => a.prio - b.prio);
    return all.slice(0, 6);
  });

  simCallResult = computed(() => {
    const flat = this.simData();
    const outputs: Record<string, any> = {};
    const listMap: Record<string, Record<string, any>> = {};
    for (const [k, val] of Object.entries(flat)) {
      const m = /^([a-zA-Z0-9_]+)\[\]\.([a-zA-Z0-9_]+)$/.exec(k);
      if (m) {
        (listMap[m[1]] ||= {})[m[2]] = m[2] === 'committed_qty' ? Number(val) || 0 : val;
      } else {
        outputs[k] = val === 'true' ? true : val === 'false' ? false : val;
      }
    }
    for (const [lk, row] of Object.entries(listMap)) outputs[lk] = [row];
    return evaluateCallGoals(this.draft(), outputs, {});
  });

  simCampaignResult = computed(() => {
    const hasRows = this.hasRowsSchema();
    const records = this.cmpSimRows().map((r) => {
      const outputs: Record<string, any> = hasRows
        ? { call_result: r.call_result, rows: [{ dispatch_status: 'scheduled', committed_qty: r.committed_qty }] }
        : {
            call_result: r.call_result,
            po_acceptance_intent: r.po_acceptance_intent,
            eta_confirmation_received: true,
            accepted_po_count: r.accepted_po_count,
          };
      const ev = evaluateCallGoals(this.draft(), outputs, {});
      return { caller_name: r.caller_name, answered: true, outputs, inputs: {}, call_goal_outcome: ev.overall };
    });
    return evaluateCampaignGoals(this.draft(), records);
  });

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => {
          const cfg = this.goalConfig();
          const cloned: GoalConfig = cfg?.call_goals?.length || cfg?.campaign_goals?.length
            ? structuredClone(cfg)
            : defaultGoalConfigFromOutputs(this.outputs());
          this.draft.set(cloned);
          this.tab.set(this.initialTab() || 'call');
          this.expandedCallId.set(null);
          this.expandedCampId.set(null);
          this.tplMenuOpen.set(false);
          this.simDrawerOpen.set(false);
          this.cmpDrawerOpen.set(false);
          this.loadSimPreset('positive');
        });
      }
    });
  }

  @HostListener('document:keydown.escape')
  onEsc(): void {
    if (this.tplMenuOpen()) { this.tplMenuOpen.set(false); return; }
    if (this.open()) this.close.emit();
  }

  summarizeGroup(grp: ConditionGroup | undefined): string {
    const conds = grp?.conditions || [];
    if (!conds.length) return 'No rules';
    const opWord: Record<string, string> = {
      equals: 'is', not_equals: 'is not', in: 'in', not_in: 'not in',
      all_in: 'all in', gt: '>', gte: '≥', lt: '<', lte: '≤',
      is_not_empty: 'has value', is_empty: 'is empty', contains: 'contains',
    };
    const joiner = grp?.logic === 'any' ? ' OR ' : ' AND ';
    const txt = conds.slice(0, 2).map((c) => {
      const f = String(c.field || '').replace(/^\w+\[\]\./, '');
      const w = opWord[c.op] || c.op;
      return this.opNeedsVal(c.op) ? `${f} ${w} ${c.value || '?'}` : `${f} ${w}`;
    }).join(joiner);
    return conds.length > 2 ? `${txt} (+${conds.length - 2})` : txt;
  }

  choicesFor(fieldVal: string): string[] {
    const opt = this.fieldOptions().find((f) => f.value === fieldVal);
    if (!opt) return [];
    if (opt.options?.length) return opt.options;
    if (opt.type === 'boolean') return ['true', 'false'];
    return [];
  }

  hasToken(val: string, choice: string): boolean {
    return String(val || '').split(',').map((s) => s.trim().toLowerCase()).includes(choice.toLowerCase());
  }

  toggleConditionChoice(gi: number, bucket: 'when' | 'positive' | 'negative', ci: number, choice: string, op: string): void {
    const g = this.draft().call_goals[gi];
    const row = g?.[bucket]?.conditions?.[ci];
    if (!row) return;
    if (op === 'in' || op === 'not_in' || op === 'all_in') {
      const list = String(row.value || '').split(',').map((s) => s.trim()).filter(Boolean);
      const exists = list.some((x) => x.toLowerCase() === choice.toLowerCase());
      const next = exists ? list.filter((x) => x.toLowerCase() !== choice.toLowerCase()) : [...list, choice];
      this.patchCallCond(gi, bucket, ci, { value: next.join(', ') });
      return;
    }
    this.patchCallCond(gi, bucket, ci, { value: choice });
  }

  addCallTemplate(kind: 'confirm' | 'escalation'): void {
    this.tplMenuOpen.set(false);
    const fields = this.fieldOptions();
    const enumField = fields.find((f) => f.options?.length) || fields[0];
    const escField = fields.find((f) => /escalat|reject|reason|status/i.test(f.value)) || enumField;
    const g = blankCallGoal(enumField?.value || '');
    if (kind === 'confirm') {
      g.name = 'Primary call confirmation';
      g.positive = { logic: 'all', conditions: [{ field: enumField?.value || 'call_result', op: 'equals', value: enumField?.options?.[0] || 'confirmed' }] };
      g.negative = { logic: 'any', conditions: [{ field: enumField?.value || 'call_result', op: 'equals', value: enumField?.options?.[enumField.options.length - 1] || 'rejected' }] };
    } else {
      g.name = 'Escalation or rejection guard';
      g.positive = { logic: 'all', conditions: [{ field: escField?.value || 'escalate_to', op: 'equals', value: 'none' }] };
      g.negative = { logic: 'any', conditions: [{ field: escField?.value || 'escalate_to', op: 'not_in', value: 'none, ' }] };
    }
    this.draft.update((d) => ({ ...d, call_goals: [...d.call_goals, g] }));
    this.expandedCallId.set(g.id);
  }

  opNeedsVal(op: string): boolean {
    return op !== 'is_empty' && op !== 'is_not_empty';
  }

  toggleExpandCall(id: string): void {
    this.expandedCallId.update((cur) => (cur === id ? null : id));
  }

  toggleExpandCamp(id: string): void {
    this.expandedCampId.update((cur) => (cur === id ? null : id));
  }

  setRollup(mode: CallRollupMode): void {
    this.draft.update((d) => ({ ...d, call_rollup: mode }));
  }

  addCallGoal(): void {
    this.tplMenuOpen.set(false);
    const firstField = this.fieldOptions()[0]?.value || '';
    const g = blankCallGoal(firstField);
    this.draft.update((d) => ({ ...d, call_goals: [...d.call_goals, g] }));
    this.expandedCallId.set(g.id);
  }

  patchCallGoal(i: number, c: Partial<CallGoalRule>): void {
    this.draft.update((d) => ({
      ...d,
      call_goals: d.call_goals.map((g, idx) => (idx === i ? { ...g, ...c } : g)),
    }));
  }

  moveCallGoal(i: number, dir: number): void {
    const to = i + dir;
    this.draft.update((d) => {
      if (to < 0 || to >= d.call_goals.length) return d;
      const list = [...d.call_goals];
      const [item] = list.splice(i, 1);
      list.splice(to, 0, item);
      return { ...d, call_goals: list };
    });
  }

  removeCallGoal(i: number): void {
    const id = this.draft().call_goals[i]?.id;
    this.draft.update((d) => ({ ...d, call_goals: d.call_goals.filter((_, idx) => idx !== i) }));
    if (id && this.expandedCallId() === id) this.expandedCallId.set(null);
  }

  toggleCallConditional(i: number): void {
    const cur = this.draft().call_goals[i];
    if (!cur) return;
    const next = !cur.conditional;
    const firstField = this.fieldOptions()[0]?.value || '';
    const when = cur.when?.conditions?.length ? cur.when : { logic: 'all' as const, conditions: [blankCondition(firstField)] };
    this.patchCallGoal(i, { conditional: next, when });
  }

  setCallGroupLogic(gi: number, bucket: 'when' | 'positive' | 'negative', logic: 'all' | 'any'): void {
    const g = this.draft().call_goals[gi];
    if (!g) return;
    this.patchCallGoal(gi, { [bucket]: { ...g[bucket], logic } });
  }

  addCallCond(gi: number, bucket: 'when' | 'positive' | 'negative'): void {
    const g = this.draft().call_goals[gi];
    if (!g) return;
    const firstField = this.fieldOptions()[0]?.value || '';
    this.patchCallGoal(gi, { [bucket]: { ...g[bucket], conditions: [...(g[bucket]?.conditions || []), blankCondition(firstField)] } });
  }

  patchCallCond(gi: number, bucket: 'when' | 'positive' | 'negative', ci: number, c: Partial<GoalCondition>): void {
    const g = this.draft().call_goals[gi];
    if (!g) return;
    const next = (g[bucket]?.conditions || []).map((row, idx) => (idx === ci ? { ...row, ...c } : row));
    this.patchCallGoal(gi, { [bucket]: { ...g[bucket], conditions: next } });
  }

  removeCallCond(gi: number, bucket: 'when' | 'positive' | 'negative', ci: number): void {
    const g = this.draft().call_goals[gi];
    if (!g) return;
    this.patchCallGoal(gi, { [bucket]: { ...g[bucket], conditions: (g[bucket]?.conditions || []).filter((_, idx) => idx !== ci) } });
  }

  addCampaignGoal(kind: CampaignGoalKind): void {
    this.tplMenuOpen.set(false);
    const metricField = this.campaignFieldOptions()[0]?.value || '__call_goal_positive__';
    const g = blankCampaignGoal(kind, metricField);
    this.draft.update((d) => ({ ...d, campaign_goals: [...d.campaign_goals, g] }));
    this.expandedCampId.set(g.id);
  }

  patchCampaignGoal(i: number, c: Partial<CampaignGoalRule>): void {
    this.draft.update((d) => ({
      ...d,
      campaign_goals: d.campaign_goals.map((g, idx) => (idx === i ? { ...g, ...c } : g)),
    }));
  }

  onTargetChange(i: number, target: number): void {
    const cur = this.draft().campaign_goals[i];
    if (!cur) return;
    const syncPos = cur.positive_value === cur.target;
    this.patchCampaignGoal(i, {
      target,
      ...(syncPos ? { positive_value: target } : {}),
    });
  }

  removeCampaignGoal(i: number): void {
    const id = this.draft().campaign_goals[i]?.id;
    this.draft.update((d) => ({ ...d, campaign_goals: d.campaign_goals.filter((_, idx) => idx !== i) }));
    if (id && this.expandedCampId() === id) this.expandedCampId.set(null);
  }

  toggleCampaignFilter(i: number): void {
    const cur = this.draft().campaign_goals[i];
    if (!cur) return;
    const firstField = this.fieldOptions()[0]?.value || '';
    const filter: ConditionGroup = cur.filter?.conditions?.length ? cur.filter : { logic: 'all', conditions: [blankCondition(firstField)] };
    this.patchCampaignGoal(i, { conditional: !cur.conditional, filter });
  }

  setCampaignFilterLogic(i: number, logic: 'all' | 'any'): void {
    const cur = this.draft().campaign_goals[i];
    if (!cur) return;
    this.patchCampaignGoal(i, { filter: { ...(cur.filter || { conditions: [] }), logic } });
  }

  addCampaignCond(i: number): void {
    const cur = this.draft().campaign_goals[i];
    if (!cur) return;
    const firstField = this.fieldOptions()[0]?.value || '';
    this.patchCampaignGoal(i, { filter: { ...(cur.filter || { logic: 'all' }), conditions: [...(cur.filter?.conditions || []), blankCondition(firstField)] } });
  }

  patchCampaignCond(i: number, fi: number, c: Partial<GoalCondition>): void {
    const cur = this.draft().campaign_goals[i];
    if (!cur) return;
    const next = (cur.filter?.conditions || []).map((r, idx) => (idx === fi ? { ...r, ...c } : r));
    this.patchCampaignGoal(i, { filter: { ...(cur.filter || { logic: 'all' }), conditions: next } });
  }

  removeCampaignCond(i: number, fi: number): void {
    const cur = this.draft().campaign_goals[i];
    if (!cur) return;
    const next = (cur.filter?.conditions || []).filter((_, idx) => idx !== fi);
    this.patchCampaignGoal(i, { filter: { ...(cur.filter || { logic: 'all' }), conditions: next } });
  }

  resetDefaults(): void {
    this.draft.set(defaultGoalConfigFromOutputs(this.outputs()));
    this.expandedCallId.set(null);
    this.expandedCampId.set(null);
  }

  loadSimPreset(kind: 'positive' | 'partial' | 'negative'): void {
    const next: Record<string, any> = {};
    for (const sf of this.simEditableFields()) {
      if (sf.key === 'call_result') {
        next[sf.key] = kind === 'negative' ? 'refused' : 'completed';
      } else if (sf.key === 'escalate_to') {
        next[sf.key] = kind === 'positive' ? 'none' : kind === 'negative' ? 'buyer' : '';
      } else if (sf.key.endsWith('committed_qty')) {
        next[sf.key] = kind === 'positive' ? 1200 : kind === 'partial' ? 600 : 0;
      } else if (sf.key.endsWith('dispatch_status')) {
        next[sf.key] = kind === 'negative' ? 'qty_disputed' : kind === 'partial' ? 'tentative_no_commitment' : 'scheduled';
      } else if (sf.key === 'po_acceptance_intent') {
        next[sf.key] = kind === 'positive' ? 'ACCEPTED' : kind === 'negative' ? 'REJECTED' : 'PENDING_QUERY';
      } else if (sf.key === 'eta_confirmation_received' || sf.type === 'boolean') {
        next[sf.key] = kind === 'positive' ? 'true' : 'false';
      } else if (sf.type === 'number') {
        next[sf.key] = kind === 'positive' ? 2 : kind === 'partial' ? 1 : 0;
      } else if (sf.options?.length) {
        next[sf.key] = kind === 'positive' ? sf.options[0] : sf.options[sf.options.length - 1];
      } else {
        next[sf.key] = kind === 'positive' ? 'confirmed' : '';
      }
    }
    this.simData.set(next);
  }

  simValue(key: string): any {
    return this.simData()[key] ?? '';
  }

  setSimValue(key: string, val: any): void {
    this.simData.update((m) => ({ ...m, [key]: val }));
  }

  setCmpSimQty(idx: number, val: number): void {
    const isRows = this.hasRowsSchema();
    this.cmpSimRows.update((rows) =>
      rows.map((r, i) => (i === idx ? (isRows ? { ...r, committed_qty: val } : { ...r, accepted_po_count: val }) : r)),
    );
  }
}
