import { Component, inject, signal, computed, OnInit, OnDestroy, HostListener } from '@angular/core';
import { NeedDirective } from '../../components/shared-screens/preview';
import { EchoLoaderComponent } from '../../components/echo-mark/echo-mark.component';
import { ActivatedRoute, Router } from '@angular/router';
import { EnginePanelComponent } from '../../components/engine-panel/engine-panel.component';
import { StatusPickerComponent } from '../../components/status-picker/status-picker.component';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';
import { IconComponent } from '../../components/icon/icon.component';
import { ConfirmComponent } from '../../components/confirm/confirm.component';
import { PromptPreviewComponent } from './prompt-preview.component';
import { FieldEditModalComponent } from './field-edit-modal.component';
import { ToolModalsComponent, ToolModalMode } from './tool-modals.component';
import { GoalsModalComponent } from './goals-modal.component';
import { GoalConfig, defaultGoalConfigFromOutputs } from './goal-models';
import {
  AgentGuardrailsConfig, AgentPiiConfig, DEFAULT_GUARDRAILS, DEFAULT_PII_CATEGORIES,
  GuardrailsConfig, SafetyPrivacyModalsComponent,
} from '../../components/safety-privacy-modals/safety-privacy-modals.component';
import {
  AgentWebhookConfig, CodeToolConfig, McpServerConfig, ToolFunctionConfig,
  blankCodeTool, blankCustomFn, blankEndCallFn, blankMcp, blankWebhook,
  defaultCodeTools, defaultMcps, defaultToolFunctions,
} from './tool-models';
import { mergeFieldLines } from '../../utils/merge-fields';
import { toDoc, fromDoc } from '../../utils/prompt-doc';
import { fmtAgo } from '../../utils/format';
import { CALL_STATUSES, statusHover } from '../../utils/status';
import { copyText } from '../../utils/clipboard';

const IN_COLS = '1.4fr 130px 130px 1.4fr 90px 36px';
const OUT_COLS = '1fr 1fr 110px 1.2fr 1.4fr 50px 36px';

const blankInput = (type = 'string') => ({ key: '', sample: '', type, transform: '', share_on_call: true, allow_empty: false });
const blankOutput = (type = 'string') => ({
  key: '', label: '', description: '', type,
  options: type === 'enum' ? [''] : [],
  fields: type === 'list' ? [{ key: '', type: 'string', options: [] }] : undefined,
  required: true, save_to_contact: false,
});
const blankSection = () => ({ id: '', title: '', body: '', kind: 'text', enabled: true });
const patch = (list: any[], i: number, changes: any) => list.map((r, idx) => (idx === i ? { ...r, ...changes } : r));
const move = (list: any[], from: number, to: number) => {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
};

interface Settings { label: string; description: string; voice: string; ozonetel_campaign: string; primary_id_key: string; }
/** How rows of a file become calls (PRD-ECHO-19 section 4). */
interface SkipRule { column: string; op: string; value: string }
interface InputPlan { mode: 'row' | 'group'; group_by: string; call_columns: string[]; row_columns: string[]; order_by: string; order_dir: 'asc' | 'desc'; max_rows: number; overflow: 'split' | 'cap'; answers_key: string;
  /** How a row is said out loud, with {column} names. */ say_as?: string; max_minutes?: number; /** Columns that make a row the same row on the next upload. */ identity?: string[]; remember?: boolean;
  list_style?: 'one_by_one' | 'all_first'; check_in_after?: number; skip?: SkipRule[]; }
interface Engine {
  preset: string; mode: 's2s' | 'pipeline'; s2s: string; stt: string; llm: string; tts: string;
  fallback?: string; fallback_after_ms?: number; turn?: any;
  stt_fallback?: string; tts_fallback?: string; realtime_alt?: string; turn_detector?: string;
  voice?: string; language?: string; temperature?: number; max_tokens?: number; speed?: number;
}
/** Gemini Live / Vertex native-audio S2S only — STS mode does not offer cascade vendors. */
const STS_MODEL_RE = /gemini.*(live|native)|vertex/i;
const STS_METRICS: Record<string, { latency: string; cost: string; humanness: string; intelligence: string; accuracy: string }> = {
  'gemini-live-2.5-flash': {
    latency: 'About 0.5–0.8 s audio-to-audio (native)',
    cost: '~$0.035–0.07 / min (Vertex Live pricing varies by region)',
    humanness: 'Native audio; natural barge-in on Live',
    intelligence: 'Gemini 2.5 Flash Live reasoning',
    accuracy: 'Multilingual; follows caller language switches',
  },
  'gemini-3.8-live': {
    latency: 'About 0.4–0.7 s audio-to-audio (native)',
    cost: 'Vertex Gemini Live · see current list price',
    humanness: 'Gemini 3.8 Live native audio',
    intelligence: 'Stronger live reasoning than 2.5 Flash',
    accuracy: 'Multilingual India + global',
  },
  'gemini-3.8-live-thinking': {
    latency: 'About 0.7–1.2 s (extended thinking)',
    cost: 'Higher than Live base · thinking tokens billed',
    humanness: 'Same Live voices; longer think before speak',
    intelligence: 'Extended thinking for hard turns',
    accuracy: 'Best for disputes / multi-line calls',
  },
};
type WaitMode = 'static' | 'linear' | 'exponential';
interface WhatsappTrigger {
  id: string;
  when: 'completed' | 'callback_requested' | 'not_reached';
  label: string;
  enabled: boolean;
  template_name: string;
  body: string;
}
interface WhatsappConfig {
  enabled: boolean;
  provider: 'kaleyra';
  sid: string;
  sender_number: string;
  phone_field: string;
  delay_seconds: number;
  triggers: WhatsappTrigger[];
}
interface DataEnrichmentConfig {
  enabled: boolean;
  mode: 'single' | 'fanout';
  lookup_key: string;
  webhook_url: string;
  method: 'POST' | 'GET';
  auth_header: string;
  common_fields: string[];
  fanout_field: string;
  fanout_fields: string[];
  sample_lookup_value: string;
  setup_mode?: 'visual' | 'script';
  script_format?: 'python' | 'yaml' | 'json';
  script_code?: string;
  script_filename?: string;
}
type PostCallIntegrationKind = 'whatsapp_kaleyra' | 'email_smtp' | 'crm_webhook' | 'slack_alert' | 'system_sync';
interface PostCallIntegration {
  id: string;
  kind: PostCallIntegrationKind;
  name: string;
  enabled: boolean;
  trigger_on: 'all' | 'completed' | 'callback_requested' | 'not_reached' | 'negative_goal';
  config: Record<string, any>;
}
interface ClassifyRule {
  column: string;
  op: 'equals' | 'contains' | 'not_in' | 'lt_today' | 'within_days';
  value: string;
  set_flow: string;
}
interface OutputSheetRule {
  name: string;
  filter: string;
  columns: string;
}
interface ConverterBuilderConfig {
  skip_column: string;
  skip_values: string;
  classify_rules: ClassifyRule[];
  cardinality: '1:1' | 'N:1' | '1:N';
  group_by: string;
  sort_by: string;
  max_items_per_call: number;
  overflow: 'split' | 'bulk_flag';
  bulk_threshold: number;
  phonetic_columns: string;
  prompt_template: string;
  preserve_orig_row_idx: boolean;
  outcomes_json_field: string;
  join_precedence: string;
  unanswered_status: string;
  export_mode: 'append_to_original' | 'multi_sheet_views';
  append_columns: string;
  sheets: OutputSheetRule[];
  include_kpi_dashboard: boolean;
}
interface SheetConverterConfig {
  mode: 'none' | 'builder' | 'script' | 'builtin' | 'webhook';
  preset: string;
  webhook_url: string;
  webhook_method?: 'POST' | 'GET';
  webhook_auth?: string;
  script_format: 'python' | 'yaml' | 'json';
  script_code: string;
  script_filename: string;
  builder: ConverterBuilderConfig;
}
interface AgentConvertersConfig {
  input: SheetConverterConfig;
  output: SheetConverterConfig;
}
interface Rules {
  retry: { tries: number; retries?: number; mode?: WaitMode; gap_minutes: number; on: string[]; answer_field: string; answer_values: string[] };
  sync_target: { type: string; url: string };
  lookups: any[];
  tool_functions: ToolFunctionConfig[];
  code_tools: CodeToolConfig[];
  webhook: AgentWebhookConfig;
  mcps: McpServerConfig[];
  pii_config: AgentPiiConfig;
  guardrails: AgentGuardrailsConfig;
  goal_config: GoalConfig;
  engine: Engine;
  whatsapp: WhatsappConfig;
  post_call_integrations: PostCallIntegration[];
  data_enrichment: DataEnrichmentConfig;
  enrichment_ids: string[];
  converters: AgentConvertersConfig;
}
const blankPostIntegrations = (wa: WhatsappConfig, syncTarget: { type: string; url: string }): PostCallIntegration[] => {
  const list: PostCallIntegration[] = [
    {
      id: 'post_wa_kaleyra',
      kind: 'whatsapp_kaleyra',
      name: 'WhatsApp · Kaleyra',
      enabled: wa.enabled,
      trigger_on: 'completed',
      config: structuredClone(wa),
    },
    {
      id: 'post_system_sync',
      kind: 'system_sync',
      name: 'Destination System Sync',
      enabled: Boolean(syncTarget?.type && syncTarget.type !== 'none'),
      trigger_on: 'all',
      config: { type: syncTarget?.type || 'none', url: syncTarget?.url || '' },
    },
  ];
  return list;
};
const blankPlan = (): InputPlan => ({ mode: 'row', group_by: '', call_columns: [], row_columns: [], order_by: '', order_dir: 'asc', max_rows: 8, overflow: 'split', answers_key: '', remember: true });
const blankWhatsapp = (): WhatsappConfig => ({
  enabled: true,
  provider: 'kaleyra',
  sid: '',
  sender_number: '',
  phone_field: 'phone_number',
  delay_seconds: 0,
  triggers: [
    { id: 'wa_completed', when: 'completed', label: 'Call completed', enabled: true, template_name: 'post_call_confirmation_v1', body: 'Namaste {{supplier_name}}, thank you for speaking with our team. Call outcome: {{call_result}}. {{detailed_remarks}}' },
    { id: 'wa_callback', when: 'callback_requested', label: 'Callback requested', enabled: true, template_name: 'post_call_callback_v1', body: 'Namaste {{supplier_name}}, as requested on our call, please reply here with your convenient callback time or updated schedule.' },
    { id: 'wa_missed', when: 'not_reached', label: 'No answer / unreachable', enabled: false, template_name: 'missed_call_followup_v1', body: 'Namaste {{supplier_name}}, we tried calling you regarding your pending orders. Please reply with your update.' },
  ],
});
const blankEnrichment = (): DataEnrichmentConfig => ({
  enabled: false,
  mode: 'single',
  lookup_key: 'supplier_id',
  webhook_url: '',
  method: 'POST',
  auth_header: '',
  common_fields: ['phone_number', 'supplier_name', 'email'],
  fanout_field: 'spocs',
  fanout_fields: ['spoc_name', 'spoc_phone', 'spoc_email'],
  setup_mode: 'visual',
  script_format: 'python',
  script_code: '',
  script_filename: '',
  sample_lookup_value: 'SUP-10482',
});
const blankConverterBuilder = (side: 'input' | 'output' = 'input'): ConverterBuilderConfig => ({
  skip_column: side === 'input' ? 'status' : '',
  skip_values: side === 'input' ? 'CLOSED, CANCELLED' : '',
  classify_rules: side === 'input' ? [{ column: 'due_date', op: 'lt_today', value: '0', set_flow: 'overdue_followup' }] : [],
  cardinality: 'N:1',
  group_by: 'supplier_code',
  sort_by: 'due_date',
  max_items_per_call: 8,
  overflow: 'split',
  bulk_threshold: 10,
  phonetic_columns: 'po_number',
  prompt_template: '{{index}}. PO {{po_number}} | {{item}} | Qty {{pending_qty}}',
  preserve_orig_row_idx: true,
  outcomes_json_field: 'line_outcomes_json',
  join_precedence: '_orig_row_idx, (po_number, po_item), ALL',
  unanswered_status: 'No Response / Unreachable',
  export_mode: 'append_to_original',
  append_columns: 'AI_Call_Status, AI_Outcome, AI_Confirmed_Date, AI_Remarks, AI_Dial_Attempts',
  sheets: [
    { name: 'All Results', filter: '*', columns: 'supplier_code, supplier_name, po_number, call_status, committed_schedule' },
    { name: 'Escalations', filter: 'escalate_to != none', columns: 'supplier_code, po_number, escalate_to, agent_remarks' },
  ],
  include_kpi_dashboard: true,
});
const starterBuilderFor = (side: 'input' | 'output', kind: 'saaniya' | 'pi' | 'blank'): ConverterBuilderConfig => {
  const b = blankConverterBuilder(side);
  if (kind === 'saaniya') {
    return {
      ...b,
      skip_column: 'PO_Item_Status_Value',
      skip_values: 'PICKUP_DONE, CANCELLED, CANCELED, CLOSED, DELIVERED, SHORT_CLOSED',
      classify_rules: [
        { column: 'Supp_portal_status', op: 'equals', value: 'No Action', set_flow: 'ACCEPTANCE' },
      ],
      cardinality: 'N:1',
      group_by: 'supplier_id',
      sort_by: 'target_pickup_date',
      max_items_per_call: 20,
      overflow: 'bulk_flag',
      bulk_threshold: 10,
      phonetic_columns: 'spo_id',
      prompt_template: 'PO {{spo_id}}: {{MSN_Description}} | Target {{target_pickup_date}} | CDD {{final_cdd}}',
      outcomes_json_field: 'rows',
      join_precedence: '(spo_id, spo_item_id), spo_id',
      unanswered_status: 'No Response / Unreachable',
      export_mode: 'append_to_original',
      append_columns: 'summary, call status, status reason, outcome status, follow up required, accepted, rejected, reject reason, accept schedule',
      include_kpi_dashboard: false,
    };
  }
  if (kind === 'pi') {
    return {
      ...b,
      skip_column: 'Pending Quantity',
      skip_values: '0',
      classify_rules: [
        { column: 'Artwork Status', op: 'not_in', value: 'approved, na, blank', set_flow: 'artwork_hold' },
        { column: 'Committed Date', op: 'lt_today', value: '0', set_flow: 'dispatch_confirm' },
        { column: 'Committed Date', op: 'within_days', value: '1', set_flow: 'followup' },
      ],
      cardinality: 'N:1',
      group_by: 'supplier_code',
      sort_by: 'flow_priority, due_date',
      max_items_per_call: 8,
      overflow: 'split',
      bulk_threshold: 8,
      phonetic_columns: 'po_number',
      prompt_template: '{{index}}. PO {{po_number}} / Item {{po_item}} | {{material_description}} | Pending {{pending_qty}} {{unit}} | Flow: {{derived_flow}}',
      outcomes_json_field: 'line_outcomes_json',
      join_precedence: 'orig_row_idx, (po_number, po_item)',
      unanswered_status: 'not_covered',
      export_mode: 'multi_sheet_views',
      sheets: [
        { name: 'Summary', filter: 'kpi_rollup', columns: 'reachability, pickup_rate, schedule_confirmed' },
        { name: 'Call Report', filter: '*', columns: 'all_60_sow_columns' },
        { name: 'Escalations', filter: 'escalation_team != None', columns: 'supplier_code, po_number, po_item, escalation_team, delay_reason' },
        { name: 'Dispatch Details', filter: 'line_status in dispatched,dispatched_short', columns: 'po_number, dispatched_qty, dispatch_date, lr_invoice_no, vehicle_no' },
        { name: 'Quality Issues', filter: 'line_status in quality_hold,batch_rejected,quality_issue_no_date', columns: 'po_number, affected_qty, defect_type, batch_lot_ref, replacement_date' },
        { name: 'Not Covered', filter: 'line_status in not_discussed,not_covered', columns: 'supplier_code, po_number, call_status, status_reason' },
      ],
      include_kpi_dashboard: true,
    };
  }
  return b;
};
const toYamlStr = (v: any, indent = 0): string => {
  const pad = '  '.repeat(indent);
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (typeof v === 'string') {
    if (v === '') return '""';
    return /[:#\n\r"{}[\],&*!|>'%@`]|^\s|\s$|^(true|false|null|yes|no)$/i.test(v) ? JSON.stringify(v) : v;
  }
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    return v
      .map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const entries = Object.entries(item);
          if (!entries.length) return `${pad}- {}`;
          const [firstK, firstV] = entries[0];
          const head = `${pad}- ${firstK}: ${typeof firstV === 'object' && firstV !== null ? '\n' + toYamlStr(firstV, indent + 2) : toYamlStr(firstV, 0)}`;
          const tail = entries.slice(1).map(([k, x]) => (typeof x === 'object' && x !== null ? `${pad}  ${k}:\n${toYamlStr(x, indent + 2)}` : `${pad}  ${k}: ${toYamlStr(x, 0)}`));
          return [head, ...tail].join('\n');
        }
        return `${pad}- ${toYamlStr(item, 0)}`;
      })
      .join('\n');
  }
  const entries = Object.entries(v);
  if (!entries.length) return '{}';
  return entries
    .map(([k, x]) => {
      if (x && typeof x === 'object') {
        const empty = Array.isArray(x) ? x.length === 0 : Object.keys(x).length === 0;
        return empty ? `${pad}${k}: ${Array.isArray(x) ? '[]' : '{}'}` : `${pad}${k}:\n${toYamlStr(x, indent + 1)}`;
      }
      return `${pad}${k}: ${toYamlStr(x, 0)}`;
    })
    .join('\n');
};
const blankConverterSide = (side: 'input' | 'output'): SheetConverterConfig => ({
  mode: 'none',
  preset: '',
  webhook_url: '',
  webhook_method: 'POST',
  webhook_auth: '',
  script_format: 'python',
  script_code: '',
  script_filename: '',
  builder: blankConverterBuilder(side),
});
const blankConverters = (): AgentConvertersConfig => ({
  input: blankConverterSide('input'),
  output: blankConverterSide('output'),
});
const blankRules = (): Rules => ({
  retry: { tries: 3, retries: 2, mode: 'static', gap_minutes: 60, on: ['no_answer', 'busy', 'unreachable', 'network_error', 'call_dropped', 'no_reply', 'voicemail', 'caller_hung_up'], answer_field: '', answer_values: [] },
  sync_target: { type: 'none', url: '' },
  lookups: [],
  tool_functions: defaultToolFunctions(),
  code_tools: defaultCodeTools(),
  webhook: blankWebhook(),
  mcps: defaultMcps(),
  pii_config: { inherit: true, categories: [...DEFAULT_PII_CATEGORIES] },
  guardrails: { inherit: true, input: [...DEFAULT_GUARDRAILS.input], output: [...DEFAULT_GUARDRAILS.output] },
  goal_config: defaultGoalConfigFromOutputs([]),
  engine: { preset: 'natural', mode: 's2s', s2s: '', stt: '', llm: '', tts: '' },
  whatsapp: blankWhatsapp(),
  post_call_integrations: blankPostIntegrations(blankWhatsapp(), { type: 'none', url: '' }),
  data_enrichment: blankEnrichment(),
  enrichment_ids: [],
  converters: blankConverters(),
});
const blankLookup = () => ({
  name: '', when: 'before', url: '', send: [] as string[], returns: '',
  timeout_s: 3, retry: 1, wait_line: 'One moment while I check.',
  fallback: 'Let me check and get back to you.',
});
type AgentNode = 'dial' | 'inputs' | 'enrichment' | 'knowledge' | 'tools' | 'prompt' | 'outputs' | 'results';
type FieldKind = 'input' | 'output';
type AgentPane = 'prompt' | 'settings';
interface ToolPolicy {
  timeout_s: number;
  wait_line: string;
  retry_lookups: number;
  tools: Record<string, { timeout_s: number; wait_line: string; retry: number }>;
}
const blankToolPolicy = (): ToolPolicy => ({
  timeout_s: 6, wait_line: 'One moment.', retry_lookups: 1, tools: {},
});
const TYPE_GLYPH: Record<string, string> = {
  string: 'T', number: '#', boolean: '◐', enum: '⋮≡', list: '≡', phone: '☎', email: '@', date: 'D',
};

/**
 * Agent editor.
 *
 * Full-width workflow canvas opens focused edit modals for each node,
 * individual input/output extraction fields, and tool integrations
 * (Functions, Code Tools, Webhooks, and MCP servers).
 */
import { IntegrationsDialogComponent, IntegrationTab } from '../../components/integrations/integrations-dialog.component';
import { HookView } from '../../components/integrations/integrations.types';

@Component({
  selector: 'app-agent-detail',
  standalone: true,
  imports: [NeedDirective, EchoLoaderComponent, FormsModule, EnginePanelComponent, StatusPickerComponent, IconComponent, PromptPreviewComponent, ConfirmComponent, IntegrationsDialogComponent, FieldEditModalComponent, ToolModalsComponent, SafetyPrivacyModalsComponent, GoalsModalComponent],
  templateUrl: './agent-detail.component.html',
})
export class AgentDetailComponent implements OnInit, OnDestroy {
  private api = inject(ApiService);
  private auth = inject(AuthService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  key = '';
  IN_COLS = IN_COLS;
  OUT_COLS = OUT_COLS;
  /** Matches VOICE_AGENT_VOICE in the backend: what an empty selection resolves to. */
  DEFAULT_VOICE = 'Aoede';
  ago = fmtAgo;

  agent = signal<any>(null);
  meta = signal<any>(null);
  /** Workflow canvas highlight. */
  selectedNode = signal<AgentNode>('prompt');
  /** Active node editor modal (null by default — canvas stays clean). */
  activeModal = signal<AgentNode | null>(null);
  /** Individual field edit modal (Pre-call input or Post-call extraction). */
  editingField = signal<{ kind: FieldKind; index: number; field: any; isNew: boolean } | null>(null);
  /** Active tool integration modal (Built-in / Custom Function / Code / Webhook / MCP). */
  toolModal = signal<{ mode: Exclude<ToolModalMode, null>; index: number; value: any; isNew: boolean } | null>(null);
  toolAddMenu = signal(false);
  /** @deprecated kept as alias during template transition */
  tab = this.selectedNode;
  mode = signal<'blocks' | 'full'>(this.savedMode());
  /** Agent modal tab: Prompt | Settings. */
  agentPane = signal<AgentPane>('prompt');
  /** Accordion section open inside Agent → Settings. */
  accordion = signal<string>('goals');
  addMenu = signal<'input' | 'output' | null>(null);
  error = signal('');
  toast = signal('');
  busy = signal(false);
  /** What the agent is trying to achieve; reported on agent_goal after calls. */
  goals = signal<string[]>([]);
  /** Optional in-call tools (checkbox catalogue). */
  optionalTools = signal<string[]>([]);
  /** Timeouts, spoken wait line, lookup retries (ECH-149). */
  toolPolicy = signal<ToolPolicy>(blankToolPolicy());
  /** Draft vs published versions from /api/report/versions. */
  versions = signal<any>(null);
  /** Integrations dialog (campaign hook, report emails). Saved on its own, never with the agent. */
  integrations = signal<IntegrationTab | null>(null);
  hook = signal<HookView | null>(null);
  openIntegrations(tab: IntegrationTab): void { this.closeNodeModal(); this.integrations.set(tab); }
  closeIntegrations(): void {
    this.integrations.set(null);
    // Drop ?integration= so a reload does not open the dialog again.
    if (this.route.snapshot.queryParamMap.has('integration')) void this.router.navigate([], { relativeTo: this.route, queryParams: { integration: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }
  private loadHook(): void {
    this.api.campaignHook(this.key).then((h) => this.hook.set(h)).catch(() => this.hook.set(null));
  }
  publishing = signal(false);
  /** Persona / schema simulations (ECH-150/157). */
  simOpen = signal(false);
  simBusy = signal(false);
  simView = signal<any>(null);
  simRun = signal<any>(null);
  readonly TOOL_CATALOGUE = [
    { key: 'get_current_datetime', label: 'Current date and time', description: "Lets the agent check today's date, the day of the week and the time in India (IST) during a call." },
  ];
  readonly INPUT_TYPES = [
    { key: 'string', label: 'Text', glyph: 'T' },
    { key: 'number', label: 'Number', glyph: '#' },
    { key: 'phone', label: 'Phone', glyph: '☎' },
    { key: 'email', label: 'Email', glyph: '@' },
    { key: 'boolean', label: 'Yes/No', glyph: '◐' },
    { key: 'date', label: 'Date', glyph: 'D' },
  ];
  readonly OUTPUT_TYPES = [
    { key: 'string', label: 'Text', glyph: 'T' },
    { key: 'enum', label: 'Selector', glyph: '⋮≡' },
    { key: 'boolean', label: 'Yes/No', glyph: '◐' },
    { key: 'number', label: 'Number', glyph: '#' },
    { key: 'date', label: 'Date', glyph: 'D' },
    { key: 'list', label: 'List', glyph: '≡' },
  ];
  readonly GRAPH_NODES: { key: AgentNode; label: string; sub: string }[] = [
    { key: 'dial', label: 'Dial', sub: 'Calling flow and retries' },
    { key: 'inputs', label: 'Pre-call inputs', sub: 'Sheet columns for the call' },
    { key: 'enrichment', label: 'Input Enrichment', sub: 'Lookup & expand contact data before calls' },
    { key: 'knowledge', label: 'Knowledge', sub: 'Reference files for the agent' },
    { key: 'tools', label: 'Tools', sub: 'Internal tools, Custom Functions and webhooks' },
    { key: 'prompt', label: 'Agent', sub: 'Prompt and behaviour' },
    { key: 'outputs', label: 'Post-call extraction', sub: 'Answers saved after the call' },
    { key: 'results', label: 'Post-call actions', sub: 'Extensible post-call integrations' },
  ];
  sections = signal<any[]>([]);
  doc = signal('');
  generated = signal<any>({});
  generatedError = signal('');
  preview = signal<any>(null);
  copied = signal<number | null>(null);
  private copiedTimer: any = null;
  private toastTimer: any = null;
  private kbIndexTimer: any = null;
  private kbCopyTimer: any = null;

  safetyModal = signal<'pii' | 'guardrails' | null>(null);
  goalsOpen = signal(false);
  goalsTab = signal<'call' | 'campaign'>('call');
  callGoalsCount = computed(() => (this.rules().goal_config?.call_goals || []).filter((g) => g.enabled !== false).length);
  campaignGoalsCount = computed(() => (this.rules().goal_config?.campaign_goals || []).filter((g) => g.enabled !== false).length);
  kb = signal<{ id: string; name: string; status: string; usage_30d: { files: number; texts: number; urls: number } }>({
    id: 'know_00000000',
    name: 'Knowledge base',
    status: 'ready',
    usage_30d: { files: 0, texts: 0, urls: 0 },
  });
  kbIndexing = signal(false);
  kbLimitsOpen = signal(false);
  kbCopied = signal(false);
  kbAddMode = signal<'text' | 'url' | null>(null);
  kbEditingId = signal<string | null>(null);
  kbBusy = signal(false);
  kbTextName = signal('');
  kbTextContent = signal('');
  kbUrlValue = signal('');
  kbUrlName = signal('');
  kbUrlRefresh = signal(true);
  kbShortId = computed(() => {
    const id = this.kb().id || '';
    return id.length > 10 ? `${id.slice(0, 4)}…${id.slice(-3)}` : id;
  });
  kbUsage = computed(() => this.kb().usage_30d || { files: 0, texts: 0, urls: 0 });

  inputs = signal<any[]>([]);
  outputs = signal<any[]>([]);
  settings = signal<Settings>({ label: '', description: '', voice: '', ozonetel_campaign: '', primary_id_key: '' });
  oznCampaigns = signal<any[]>([]);
  /** Org agents — used to count who shares a dial line. */
  peerAgents = signal<{ key: string; label: string; ozonetel_campaign?: string }[]>([]);
  /** Enabled flows, grouped by provider for the dropdown. */
  flowGroups = computed(() => {
    const m = new Map<string, any[]>();
    for (const c of this.oznCampaigns()) { const k = c.provider_label || 'Telephony'; m.set(k, [...(m.get(k) || []), c]); }
    return [...m].map(([label, flows]) => ({ label, flows }));
  });
  /** The picked line with its owner and caller number, shown on the agent. */
  flowInfo = computed(() => this.oznCampaigns().find((c) => c.name === this.settings().ozonetel_campaign) ?? null);
  flowOn = computed(() => !this.settings().ozonetel_campaign || this.oznCampaigns().some((c) => c.name === this.settings().ozonetel_campaign));
  /** How many agents use the selected dial line (including this one). */
  flowUsedBy = computed(() => {
    const name = this.settings().ozonetel_campaign;
    if (!name) return { count: 0, labels: [] as string[] };
    const fromPeers = this.peerAgents().filter((a) => a.ozonetel_campaign === name);
    if (fromPeers.length) {
      return { count: fromPeers.length, labels: fromPeers.map((a) => a.label || a.key) };
    }
    const f = this.flowInfo();
    const labels: string[] = Array.isArray(f?.used_by) ? f.used_by : [];
    return { count: f?.used_count ?? labels.length, labels };
  });
  syncPlatforms = signal<{ platform_key: string; label: string; connected?: boolean; needs_url?: boolean }[]>([]);
  plan = signal<InputPlan>(blankPlan());
  rules = signal<Rules>(blankRules());
  references = signal<any[]>([]);
  fileCheck = signal<any>(null);
  fileChecking = signal(false);
  refScope = signal<'campaign' | 'agent'>('campaign');
  /** Outcomes a user may choose to retry; Completed, Wrong number and Blocked are never retried. */
  /** Any final call status can be chosen; the defaults are the ones marked to retry. */
  readonly RETRYABLE = CALL_STATUSES.filter((s) => s.group !== 'in_progress' && s.group !== 'not_dialled').map((s) => ({ key: s.key, label: s.label, hover: statusHover(s.key) }));
  grouped = computed(() => this.plan().mode === 'group');
  inputKeys = computed(() => this.inputs().map((v) => v.key).filter(Boolean));
  onceCols = computed(() => this.inputKeys().filter((k) => this.roleOf(k) === 'call'));
  rowCols = computed(() => this.inputKeys().filter((k) => this.roleOf(k) === 'row'));
  phoneKey = computed(() => this.inputs().find((v) => v.type === 'phone')?.key || '');
  listOutputs = computed(() => this.outputs().filter((v) => v.type === 'list'));
  /** A row as the agent will say it, from the sample values of its columns. */
  sayPreview = computed(() => {
    const p = this.plan(); const sample = (k: string) => String(this.inputs().find((v: any) => v.key === k)?.sample ?? k);
    const cols = (p.row_columns || []).filter((k) => k !== p.group_by);
    return p.say_as ? p.say_as.replace(/\{(\w+)\}/g, (_: string, k: string) => sample(k)) : cols.slice(0, 2).map(sample).join(', ');
  });
  toggleIdentity(k: string): void { const cur = this.plan().identity || []; this.patchPlan({ identity: cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k] }); }
  addSkip(): void { this.patchPlan({ skip: [...(this.plan().skip || []), { column: this.rowCols()[0] || '', op: 'is', value: '' }] }); }
  setSkip(i: number, c: Partial<SkipRule>): void { this.patchPlan({ skip: (this.plan().skip || []).map((r, n) => (n === i ? { ...r, ...c } : r)) }); }
  dropSkip(i: number): void { this.patchPlan({ skip: (this.plan().skip || []).filter((_, n) => n !== i) }); }
  rowAnswers = computed(() => this.outputs().find((v) => v.key === this.plan().answers_key && v.type === 'list') || this.listOutputs()[0] || null);
  answerOptions = computed(() => this.outputs().find((v) => v.key === this.rules().retry.answer_field)?.options || []);
  /** Where each column goes on a grouped call: once for the whole call, or read out per row. */
  roleOf(k: string): 'call' | 'row' {
    const p = this.plan();
    if (k === p.group_by || k === this.phoneKey()) return 'call';
    return p.row_columns.includes(k) ? 'row' : 'call';
  }

  confirmDelete = signal(false);
  cloneConfirm = signal(false);
  cloneName = signal('');
  listSubOpen = signal<Record<number, boolean>>({});
  isListSubOpen(i: number, v: any): boolean {
    const m = this.listSubOpen();
    return i in m ? m[i] : (v?.fields?.length || 0) > 0;
  }
  toggleListSub(i: number, v: any): void {
    const cur = this.isListSubOpen(i, v);
    this.listSubOpen.update((m) => ({ ...m, [i]: !cur }));
  }
  startClonePrompt(): void {
    this.cloneName.set(`${this.agent()?.label || this.key} (copy)`);
    this.cloneConfirm.set(true);
  }
  leaveAsk = signal(false);
  private leaveResolve: ((ok: boolean) => void) | null = null;

  /** The last saved state, normalized the same way as the draft for comparison. */
  private saved = signal<string>('');

  voiceOptions = computed(() => {
    const all = (this.meta()?.voices || []).filter((v: any) => v.provider === 'gemini');
    return [...all].sort((a: any, b: any) =>
      a.name === this.DEFAULT_VOICE ? -1 : b.name === this.DEFAULT_VOICE ? 1 : a.name.localeCompare(b.name),
    );
  });

  genderOf(name: string): string {
    return (this.meta()?.voices || []).find((v: any) => v.name === name)?.gender || '';
  }

  tokens = computed(() => {
    const s = this.sections().filter(x => x.kind === 'text' && x.enabled !== false);
    const matches = s.flatMap(x => (x.body || '').match(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g) || []);
    return [...new Set(matches.map(t => t.replace(/[{}\s]/g, '')))];
  });

  undeclared = computed(() => {
    const declared = new Set(this.inputs().map(v => v.key));
    const reserved = new Set((this.meta()?.placeholders || []).map((x: any) => x.name));
    const derived = new Set(this.generated().derived || []);
    return this.tokens().filter(t => !declared.has(t) && !reserved.has(t) && !derived.has(t));
  });

  /** Which parts differ from what is saved. */
  changes = computed(() => {
    if (!this.saved()) return [] as string[];
    const was = JSON.parse(this.saved());
    const now = this.draft();
    const parts: string[] = [];
    if (JSON.stringify(now.sections) !== JSON.stringify(was.sections)) parts.push('prompt');
    if (JSON.stringify(now.inputs) !== JSON.stringify(was.inputs)) parts.push('call data');
    if (JSON.stringify(now.outputs) !== JSON.stringify(was.outputs)) parts.push('answers');
    if (JSON.stringify(now.settings) !== JSON.stringify(was.settings)) parts.push('settings');
    if (JSON.stringify(now.goals) !== JSON.stringify(was.goals)) parts.push('goals');
    if (JSON.stringify(now.optionalTools) !== JSON.stringify(was.optionalTools)) parts.push('tools');
    if (JSON.stringify(now.toolPolicy) !== JSON.stringify(was.toolPolicy)) parts.push('tools');
    if (JSON.stringify(now.plan) !== JSON.stringify(was.plan)) parts.push('input file');
    if (now.kbName !== was.kbName) parts.push('knowledge');
    if (JSON.stringify(now.rules) !== JSON.stringify(was.rules) && !parts.includes('settings') && !parts.includes('tools')) parts.push('settings');
    return parts;
  });
  dirty = computed(() => this.changes().length > 0);
  toolCount = computed(() => (this.rules().tool_functions || []).filter((f) => f.enabled !== false).length);
  webhookEventsCount = computed(() => (this.rules().webhook?.events || []).length);
  agentPiiSummary = computed(() => {
    const p = this.rules().pii_config;
    if (p?.inherit !== false) return 'Workspace default';
    return p.categories?.length ? `${p.categories.length} categories` : 'Off';
  });
  agentGuardrailsSummary = computed(() => {
    const g = this.rules().guardrails;
    if (g?.inherit !== false) return 'Workspace default';
    const n = (g.input?.length || 0) + (g.output?.length || 0);
    return n ? `${n} active` : 'Off';
  });
  allVarKeys = computed(() => [...new Set([...this.inputKeys(), ...this.outputs().map((o) => o.key).filter(Boolean)])]);
  preCallLookupsCount = computed(() => (this.rules().lookups || []).filter((l: any) => (l.when || 'before') === 'before').length);
  duringCallLookupsCount = computed(() => (this.rules().lookups || []).filter((l: any) => l.when === 'during').length);
  extractionModelLabel = computed(() => {
    const e = this.engine();
    const id = e.mode === 's2s' ? e.s2s : e.llm;
    return id ? id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 22) : 'Default LLM';
  });
  readonly POST_CALL_CATALOG: Array<{ kind: PostCallIntegrationKind; label: string; desc: string; icon: string }> = [
    { kind: 'whatsapp_kaleyra', label: 'WhatsApp · Kaleyra', desc: 'Send post-call template messages via Kaleyra WABA', icon: 'whatsapp' },
    { kind: 'email_smtp', label: 'Email notification', desc: 'Email call summary or confirmation to contact or owner', icon: 'mail' },
    { kind: 'crm_webhook', label: 'CRM / ERP Webhook', desc: 'POST extracted answers & recording link to an external URL', icon: 'webhook' },
    { kind: 'slack_alert', label: 'Slack / Teams alert', desc: 'Post real-time escalation alerts to a team channel', icon: 'message' },
    { kind: 'system_sync', label: 'Destination system sync', desc: 'Sync published results to Clarix or external workbook', icon: 'refresh' },
  ];
  postPane = signal<'whatsapp' | 'sync'>('whatsapp');
  selectedPostId = signal<string>('');
  postAddMenu = signal<boolean>(false);
  activeWaTrigger = signal<number>(0);
  waTestTo = signal<string>('+91 98200 11223');
  waTestBusy = signal<boolean>(false);
  waTestResult = signal<any>(null);
  postIntegrations = computed(() => this.rules().post_call_integrations || []);
  enabledPostIntegrationsCount = computed(() => this.postIntegrations().filter((x) => x.enabled).length);
  selectedPostIntegration = computed(() => {
    const list = this.postIntegrations();
    const id = this.selectedPostId();
    return list.find((x) => x.id === id) || list[0] || null;
  });
  postIconFor(kind: PostCallIntegrationKind): string {
    return ({ whatsapp_kaleyra: 'whatsapp', email_smtp: 'mail', crm_webhook: 'webhook', slack_alert: 'message', system_sync: 'refresh' } as Record<string, string>)[kind] || 'plug';
  }
  postKindLabel(kind: PostCallIntegrationKind): string {
    return this.POST_CALL_CATALOG.find((c) => c.kind === kind)?.label || kind;
  }
  hasPostKind(kind: PostCallIntegrationKind): boolean {
    return this.postIntegrations().some((x) => x.kind === kind);
  }
  openPostIntegration(id: string): void {
    this.selectedPostId.set(id);
    this.openNodeModal('results');
  }
  addPostIntegration(kind: PostCallIntegrationKind): void {
    this.postAddMenu.set(false);
    if ((kind === 'whatsapp_kaleyra' || kind === 'system_sync') && this.hasPostKind(kind)) {
      const existing = this.postIntegrations().find((x) => x.kind === kind);
      if (existing) this.selectedPostId.set(existing.id);
      this.say(`${this.postKindLabel(kind)} is already added — configure it here.`);
      return;
    }
    const meta = this.POST_CALL_CATALOG.find((c) => c.kind === kind);
    const id = `post_${kind}_${Math.random().toString(36).slice(2, 7)}`;
    const phoneCol = this.phoneKey() || 'phone_number';
    const emailCol = this.inputs().find((v: any) => v.type === 'email')?.key || 'email';
    const defaultCfg: Record<string, any> =
      kind === 'whatsapp_kaleyra'
        ? { ...blankWhatsapp(), phone_field: phoneCol }
        : kind === 'email_smtp'
          ? { to_field: emailCol, cc: '', subject: 'Call update for {{supplier_name}}', body: 'Hello {{supplier_name}},\n\nThank you for your time. Outcome: {{call_status}}.' }
          : kind === 'crm_webhook'
            ? { url: '', method: 'POST', auth_header: '', include_transcript: false }
            : kind === 'slack_alert'
              ? { channel: '#procurement-escalations', webhook_url: '', template: ':bell: Escalation for {{supplier_name}} ({{call_status}})' }
              : { type: this.rules().sync_target?.type || 'none', url: this.rules().sync_target?.url || '' };
    const item: PostCallIntegration = {
      id,
      kind,
      name: meta?.label || 'Integration',
      enabled: true,
      trigger_on: kind === 'slack_alert' ? 'negative_goal' : kind === 'system_sync' ? 'all' : 'completed',
      config: defaultCfg,
    };
    this.rules.update((r) => {
      const next = [...(r.post_call_integrations || []), item];
      return this.syncLegacyFromPost(r, next);
    });
    this.selectedPostId.set(id);
    this.say(`Added ${item.name}`);
  }
  togglePostIntegration(id: string, enabled: boolean): void {
    this.patchPostIntegration(id, { enabled });
  }
  patchPostIntegration(id: string, changes: Partial<PostCallIntegration>): void {
    this.rules.update((r) => {
      const next = (r.post_call_integrations || []).map((x) => (x.id === id ? { ...x, ...changes } : x));
      return this.syncLegacyFromPost(r, next);
    });
  }
  patchPostIntegrationConfig(id: string, cfgPatch: Record<string, any>): void {
    this.rules.update((r) => {
      const next = (r.post_call_integrations || []).map((x) => (x.id === id ? { ...x, config: { ...(x.config || {}), ...cfgPatch } } : x));
      return this.syncLegacyFromPost(r, next);
    });
  }
  removePostIntegration(id: string): void {
    this.rules.update((r) => {
      const next = (r.post_call_integrations || []).filter((x) => x.id !== id);
      if (this.selectedPostId() === id) this.selectedPostId.set(next[0]?.id || '');
      return this.syncLegacyFromPost(r, next);
    });
    this.say('Removed post-call integration');
  }
  private syncLegacyFromPost(r: Rules, next: PostCallIntegration[]): Rules {
    const waItem = next.find((x) => x.kind === 'whatsapp_kaleyra');
    const syncItem = next.find((x) => x.kind === 'system_sync');
    const whatsapp = waItem
      ? { ...r.whatsapp, ...(waItem.config || {}), enabled: waItem.enabled }
      : { ...r.whatsapp, enabled: false };
    const sync_target = syncItem
      ? { type: syncItem.enabled ? (syncItem.config?.['type'] || 'none') : 'none', url: syncItem.config?.['url'] || '' }
      : { type: 'none', url: '' };
    return { ...r, post_call_integrations: next, whatsapp, sync_target };
  }
  enabledWhatsappCount = computed(() => {
    const w = this.rules().whatsapp;
    return w?.enabled ? (w.triggers || []).filter((t) => t.enabled).length : 0;
  });
  waActiveTriggerObj = computed(() => {
    const list = this.rules().whatsapp?.triggers || [];
    const i = Math.min(Math.max(0, this.activeWaTrigger()), Math.max(0, list.length - 1));
    return list[i] || null;
  });
  waTokenChoices = computed(() => {
    const ins = this.inputs().map((v: any) => v.key).filter(Boolean);
    const outs = this.outputs().map((v: any) => v.key).filter((k: string) => k && k !== 'rows' && k !== 'agent_goal');
    return [...new Set([...ins.slice(0, 3), ...outs.slice(0, 3), 'detailed_remarks'])];
  });
  waPreviewText = computed(() => {
    const trig = this.waActiveTriggerObj();
    if (!trig) return '';
    const sampleMap: Record<string, string> = {};
    for (const v of this.inputs()) if (v.key) sampleMap[v.key] = String(v.sample || v.key);
    for (const o of this.outputs()) if (o.key) sampleMap[o.key] = o.options?.[0] || (o.type === 'number' ? '6' : o.type === 'date' ? '12 Nov 2026' : 'confirmed');
    sampleMap['detailed_remarks'] ||= '600 pcs scheduled for 12 Nov, balance on 18 Nov.';
    sampleMap['overall_dispatch_status'] ||= 'scheduled';
    return String(trig.body || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_: string, k: string) => sampleMap[k] || `[${k}]`);
  });
  /** Pass/fail criteria reused from the answer schema (ECH-150). */
  outputCriteria = computed(() => this.outputs().filter((o) => o.key && o.key !== 'agent_goal').map((o) => ({
    key: o.key,
    label: o.label || o.key,
    required: o.required !== false,
    type: o.type || 'string',
    options: o.options || [],
  })));
  versionLabel = computed(() => {
    const v = this.versions();
    if (!v) return null;
    if (v.published != null && v.draft != null && v.draft !== v.published) {
      return { text: `Draft v${v.draft} · live dials use published v${v.published}`, cls: 'warn' };
    }
    if (v.published != null) return { text: `Published v${v.published}`, cls: 'ok' };
    if (v.draft != null) return { text: `Draft v${v.draft} (not published)`, cls: 'warn' };
    return { text: 'No published version yet', cls: 'muted' };
  });
  canPublish = computed(() => {
    const v = this.versions();
    return !!(v?.draft != null && v.draft !== v.published);
  });

  /** Arrow keys move across selectable graph nodes. */
  nodeKeys(e: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const keys = this.GRAPH_NODES.map((n) => n.key);
    const i = keys.indexOf(this.selectedNode());
    if (i < 0) return;
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length;
    e.preventDefault();
    this.selectNode(keys[n]);
  }
  toggleAccordion(id: string): void {
    this.accordion.update((cur) => (cur === id ? '' : id));
  }
  setAgentPane(pane: AgentPane): void {
    this.agentPane.set(pane);
  }
  selectKnowledge(): void {
    this.openNodeModal('knowledge');
  }
  selectMemoryCard(): void {
    this.openNodeModal('inputs');
  }
  toggleMemoryCard(ev: Event): void {
    ev.stopPropagation();
    this.patchPlan({ remember: this.plan().remember === false });
  }
  selectNode(key: AgentNode): void {
    this.selectedNode.set(key);
    this.persistNode(key);
    this.addMenu.set(null);
    this.toolAddMenu.set(false);
    this.postAddMenu.set(false);
  }
  openNodeModal(key: AgentNode): void {
    this.selectNode(key);
    this.error.set('');
    this.sheetInferMsg.set('');
    this.convTestResult.set(null);
    this.enrichTestResult.set(null);
    this.waTestResult.set(null);
    this.activeModal.set(key);
    if (key === 'prompt') this.agentPane.set('prompt');
    if (key === 'results' && !this.selectedPostId()) {
      this.selectedPostId.set(this.postIntegrations()[0]?.id || '');
    }
    if (key === 'enrichment') {
      const active = this.activeEnrichments()[0];
      this.enrichSetupTab.set(active?.setup_mode === 'script' ? 'script' : 'visual');
    }
  }
  closeNodeModal(): void {
    this.activeModal.set(null);
    this.kbLimitsOpen.set(false);
    this.addMenu.set(null);
    this.postAddMenu.set(false);
    this.error.set('');
    this.sheetInferMsg.set('');
    this.inputSearch.set('');
    this.convTestResult.set(null);
    this.enrichTestResult.set(null);
    this.enrichEditor.set(null);
    this.confirmDeleteEnrich.set(null);
    this.pendingScriptFormat.set(null);
    this.waTestResult.set(null);
  }
  openFieldModal(kind: FieldKind, index: number): void {
    const list = kind === 'input' ? this.inputs() : this.outputs();
    const row = list[index];
    if (!row) return;
    this.selectNode(kind === 'input' ? 'inputs' : 'outputs');
    this.addMenu.set(null);
    this.editingField.set({ kind, index, field: row, isNew: false });
  }
  saveFieldModal(updated: any): void {
    const ef = this.editingField();
    if (!ef) return;
    if (ef.kind === 'input') {
      if (ef.isNew || ef.index < 0) this.inputs.update((v) => [...v, updated]);
      else this.inputs.update((v) => v.map((r, i) => (i === ef.index ? updated : r)));
    } else {
      if (ef.isNew || ef.index < 0) this.outputs.update((v) => [...v, updated]);
      else this.outputs.update((v) => v.map((r, i) => (i === ef.index ? updated : r)));
    }
    this.editingField.set(null);
  }
  removeFieldModal(): void {
    const ef = this.editingField();
    if (!ef || ef.isNew || ef.index < 0) { this.editingField.set(null); return; }
    if (ef.kind === 'input') this.deleteInput(ef.index);
    else this.deleteOutput(ef.index);
    this.editingField.set(null);
  }
  openToolModal(mode: 'builtin' | 'custom' | 'code' | 'mcp', index: number): void {
    const r = this.rules();
    const list = mode === 'code' ? r.code_tools : mode === 'mcp' ? r.mcps : r.tool_functions;
    const item = list[index];
    if (!item) return;
    this.toolAddMenu.set(false);
    this.toolModal.set({ mode, index, value: item, isNew: false });
  }
  openNewToolModal(mode: 'builtin' | 'custom' | 'code' | 'mcp'): void {
    this.toolAddMenu.set(false);
    this.toolsTab.set('functions');
    const val = mode === 'builtin' ? blankEndCallFn() : mode === 'custom' ? blankCustomFn() : mode === 'code' ? blankCodeTool() : blankMcp();
    this.toolModal.set({ mode, index: -1, value: val, isNew: true });
  }
  openWebhookModal(): void {
    this.selectNode('tools');
    this.toolAddMenu.set(false);
    this.toolsTab.set('webhook');
    this.toolModal.set({ mode: 'webhook', index: 0, value: this.rules().webhook || blankWebhook(), isNew: false });
  }
  saveToolModal(updated: any): void {
    const tm = this.toolModal();
    if (!tm) return;
    if (tm.mode === 'webhook') {
      this.patchRules({ webhook: updated });
    } else if (tm.mode === 'code') {
      const list = [...(this.rules().code_tools || [])];
      if (tm.isNew || tm.index < 0) list.push(updated);
      else list[tm.index] = updated;
      this.patchRules({ code_tools: list });
    } else if (tm.mode === 'mcp') {
      const list = [...(this.rules().mcps || [])];
      if (tm.isNew || tm.index < 0) list.push(updated);
      else list[tm.index] = updated;
      this.patchRules({ mcps: list });
    } else {
      const list = [...(this.rules().tool_functions || [])];
      if (tm.isNew || tm.index < 0) list.push(updated);
      else list[tm.index] = updated;
      this.patchRules({ tool_functions: list });
    }
    this.toolModal.set(null);
  }
  removeToolModal(): void {
    const tm = this.toolModal();
    if (!tm || tm.isNew || tm.index < 0 || tm.mode === 'webhook' || tm.mode === 'builtin') { this.toolModal.set(null); return; }
    if (tm.mode === 'code') this.deleteCodeTool(tm.index);
    else if (tm.mode === 'mcp') this.deleteMcp(tm.index);
    else this.deleteToolFunction(tm.index);
    this.toolModal.set(null);
  }
  toggleToolFunctionEnabled(i: number, enabled: boolean): void {
    const list = (this.rules().tool_functions || []).map((fn, idx) =>
      idx === i && fn.kind !== 'builtin' ? { ...fn, enabled } : fn,
    );
    this.patchRules({ tool_functions: list });
  }
  deleteToolFunction(i: number): void {
    const fn = this.rules().tool_functions?.[i];
    if (!fn || fn.kind === 'builtin') return;
    this.patchRules({ tool_functions: (this.rules().tool_functions || []).filter((_, idx) => idx !== i) });
  }
  deleteCodeTool(i: number): void {
    this.patchRules({ code_tools: (this.rules().code_tools || []).filter((_, idx) => idx !== i) });
  }
  deleteMcp(i: number): void {
    this.patchRules({ mcps: (this.rules().mcps || []).filter((_, idx) => idx !== i) });
  }
  moveInput(i: number, dir: number): void {
    this.inputs.update((v) => move(v, i, i + dir));
  }
  moveOutput(i: number, dir: number): void {
    this.outputs.update((v) => move(v, i, i + dir));
  }
  isPhonetic(v: any): boolean { return v?.transform === 'phonetic'; }
  setPhonetic(i: number, on: boolean): void { this.patchInput(i, { transform: on ? 'phonetic' : '' }); }
  /** Visible field rows on compact canvas cards (rest: “+N more”). */
  canvasFields(kind: 'input' | 'output', limit = 3): any[] {
    const list = kind === 'input' ? this.inputs() : this.outputs();
    return list.slice(0, limit);
  }
  canvasFieldMore(kind: 'input' | 'output', limit = 3): number {
    const n = (kind === 'input' ? this.inputs() : this.outputs()).length - limit;
    return n > 0 ? n : 0;
  }
  /** Dial label for the compact canvas card — show both flow name and phone number. */
  dialCanvasLabel(): string {
    const name = this.settings().ozonetel_campaign || '';
    const did = this.flowInfo()?.did || '';
    if (!name && !did) return 'Pick a line';
    if (name && did) return `${name} · ${did}`;
    return String(did || name);
  }
  typeGlyph(type: string): string { return TYPE_GLYPH[type] || 'T'; }
  addInputOfType(type: string): void {
    this.addMenu.set(null);
    this.selectNode('inputs');
    this.editingField.set({ kind: 'input', index: -1, field: blankInput(type), isNew: true });
  }
  addOutputOfType(type: string): void {
    this.addMenu.set(null);
    this.selectNode('outputs');
    this.editingField.set({ kind: 'output', index: -1, field: blankOutput(type), isNew: true });
  }

  // ── Sheet auto-detection, pre-call webhook enrichment & I/O converters ─────
  inputsTab = signal<'fields' | 'converter'>('fields');
  outputsTab = signal<'fields' | 'converter'>('fields');
  toolsTab = signal<'functions' | 'webhook'>('functions');
  enrichSetupTab = signal<'visual' | 'script'>('visual');
  enrichScriptFormat = signal<'python' | 'yaml' | 'json'>('python');
  enrichScriptCode = signal<string>('');
  enrichScriptFilename = signal<string>('enrichment_lookup.py');
  inputSearch = signal('');
  confirmDeleteEnrich = signal<any>(null);
  pendingScriptFormat = signal<{ side: 'input' | 'output'; fmt: 'python' | 'yaml' | 'json' } | null>(null);
  sheetInferBusy = signal(false);
  sheetInferMsg = signal('');
  enrichTestBusy = signal(false);
  enrichTestResult = signal<any>(null);
  convTestBusy = signal(false);
  convTestResult = signal<any>(null);
  workspaceEnrichments = signal<any[]>([]);
  enrichSaveBusy = signal(false);
  readonly ENRICHMENT_PRESETS: Array<{
    key: 'supplier' | 'plant' | 'po';
    label: string;
    shortDesc: string;
    name: string;
    description: string;
    mode: 'single' | 'fanout';
    lookup_key: string;
    webhook_url: string;
    method: 'POST' | 'GET';
    common_fields: string;
    fanout_field: string;
    fanout_fields: string;
    sample_lookup_value: string;
  }> = [
    {
      key: 'supplier',
      label: 'Supplier ID (1:1)',
      shortDesc: 'One sheet ID adds contact phone, name & email',
      name: 'Supplier Contact Lookup (1:1)',
      description: 'Look up contact phone, contact name, and email from supplier_id.',
      mode: 'single',
      lookup_key: 'supplier_id',
      webhook_url: 'https://erp.example.com/api/echo/enrich-supplier',
      method: 'POST',
      common_fields: 'contact_phone, contact_name, email',
      fanout_field: 'spocs',
      fanout_fields: '',
      sample_lookup_value: '20105',
    },
    {
      key: 'plant',
      label: 'Plant ID → SPOCs (1:N)',
      shortDesc: 'One ID adds shared fields + splits into multiple calls',
      name: 'Plant KAM + 4 SPOCs Fan-out (1:N)',
      description: 'Resolve common KAM & plant metadata plus 4 SPOC calls per uploaded plant_id.',
      mode: 'fanout',
      lookup_key: 'plant_id',
      webhook_url: 'https://erp.example.com/api/echo/enrich-plant',
      method: 'POST',
      common_fields: 'kam_name, plant_name',
      fanout_field: 'spocs',
      fanout_fields: 'spoc_name, spoc_phone, spoc_email',
      sample_lookup_value: 'PLT-GUJ-04',
    },
    {
      key: 'po',
      label: 'Order / ERP Lookup (1:1)',
      shortDesc: 'One PO or order ID fetches buyer & payment terms',
      name: 'ERP PO & Buyer Details (1:1)',
      description: 'Fetch buyer name, receiving plant, and credit terms from po_number.',
      mode: 'single',
      lookup_key: 'po_number',
      webhook_url: 'https://erp.example.com/api/echo/enrich-po',
      method: 'POST',
      common_fields: 'buyer_name, plant_name, payment_terms',
      fanout_field: 'spocs',
      fanout_fields: '',
      sample_lookup_value: '4500031001',
    },
  ];
  enrichmentCanvasSummary = computed(() => {
    const active = this.activeEnrichments();
    if (!active.length) return 'Off';
    const first = active[0];
    const modeTag = first.mode === 'fanout' ? '1:N' : '1:1';
    const extra = active.length > 1 ? ` +${active.length - 1}` : '';
    return `${first.lookup_key || 'lookup'} · ${modeTag}${extra}`;
  });
  enrichEditor = signal<{
    isNew: boolean;
    id: string;
    name: string;
    description: string;
    mode: 'single' | 'fanout';
    lookup_key: string;
    webhook_url: string;
    method: 'POST' | 'GET';
    auth_header: string;
    common_fields: string;
    fanout_field: string;
    fanout_fields: string;
    sample_lookup_value: string;
    setup_mode?: 'visual' | 'script';
    script_format?: 'python' | 'yaml' | 'json';
    script_code?: string;
    script_filename?: string;
  } | null>(null);

  readonly INPUT_CONVERTER_PRESETS = [
    { key: 'pi_open_lines_to_single_row', label: 'PI Industries: Open PO Lines -> Single-Row-Single-Call (8 lines/call)' },
    { key: 'saaniya_omt_overall_to_single_row', label: 'Saaniya OMT Acceptance: 42-Col Sheet (Filter Non-Acceptance & Enrich supplier_id)' },
  ];
  readonly OUTPUT_CONVERTER_PRESETS = [
    { key: 'pi_call_results_to_7sheet', label: 'PI Industries: Call Results -> 7-Sheet 60-Col Report' },
    { key: 'saaniya_call_results_to_omt_aq_bb', label: 'Saaniya OMT Acceptance: 42 OMT Cols + 9 Outcome Columns' },
  ];
  isPiOrg = computed(() => this.auth.currentOrgId() === 'org_pi' || /^pi_/i.test(this.key));
  isMoglixOrg = computed(() => !this.auth.currentOrgId() || this.auth.currentOrgId() === 'org_moglix' || /saaniya|saniya/i.test(this.key));
  availableInputPresets = computed(() => {
    const cur = this.converters().input?.preset || '';
    return this.INPUT_CONVERTER_PRESETS.filter((p) =>
      p.key === cur || (p.key.startsWith('pi_') ? this.isPiOrg() : p.key.startsWith('saaniya_') ? this.isMoglixOrg() : true),
    );
  });
  availableOutputPresets = computed(() => {
    const cur = this.converters().output?.preset || '';
    return this.OUTPUT_CONVERTER_PRESETS.filter((p) =>
      p.key === cur || (p.key.startsWith('pi_') ? this.isPiOrg() : p.key.startsWith('saaniya_') ? this.isMoglixOrg() : true),
    );
  });
  availableStarters = computed(() => {
    const out: Array<{ key: 'pi' | 'saaniya'; inputLabel: string; outputLabel: string; shortLabel: string }> = [];
    if (this.isPiOrg()) out.push({ key: 'pi', inputLabel: 'Starter: Open PO Lines', outputLabel: 'Starter: 7-Sheet Report', shortLabel: 'Open Lines' });
    if (this.isMoglixOrg()) out.push({ key: 'saaniya', inputLabel: 'Starter: OMT Acceptance', outputLabel: 'Starter: OMT + 9 Outcomes', shortLabel: 'OMT Acceptance' });
    return out;
  });

  setInputsTab(t: 'fields' | 'converter'): void {
    this.inputsTab.set(t);
    this.sheetInferMsg.set('');
    if (t !== 'converter') this.convTestResult.set(null);
  }
  setOutputsTab(t: 'fields' | 'converter'): void {
    this.outputsTab.set(t);
    this.sheetInferMsg.set('');
    if (t !== 'converter') this.convTestResult.set(null);
  }
  async onInputSheetPicked(ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const file = el?.files?.[0];
    if (el) el.value = '';
    if (!file || this.sheetInferBusy()) return;
    this.sheetInferBusy.set(true); this.sheetInferMsg.set(''); this.error.set('');
    try {
      const r = await this.api.inferAgentSheet(this.key, file, 'input');
      const cols: any[] = Array.isArray(r.columns) ? r.columns : [];
      const cur = [...this.inputs()];
      const existing = new Set(cur.map((v) => v.key));
      let added = 0; let updated = 0;
      for (const c of cols) {
        if (!c.key) continue;
        if (existing.has(c.key)) {
          const idx = cur.findIndex((v) => v.key === c.key);
          if (idx >= 0 && !cur[idx].sample && c.sample) {
            cur[idx] = { ...cur[idx], sample: c.sample };
            updated += 1;
          }
        } else {
          cur.push({
            key: c.key,
            sample: c.sample || '',
            type: c.type || 'string',
            transform: c.transform || '',
            share_on_call: true,
            allow_empty: !!c.allow_empty,
          });
          existing.add(c.key);
          added += 1;
        }
      }
      this.inputs.set(cur);
      if (!this.settings().primary_id_key && cols.length) {
        const idCol = cols.find((c) => /supplier_code|vendor_code|plant_id|batch_id|primary|_id$|^id$/.test(c.key)) || cols.find((c) => c.type !== 'phone');
        if (idCol) this.patchSettings({ primary_id_key: idCol.key });
      }
      const msg = `Picked up ${cols.length} column${cols.length === 1 ? '' : 's'} from ${r.file} (${added} added${updated ? `, ${updated} updated` : ''}) across ${r.row_count ?? 0} row(s).`;
      this.sheetInferMsg.set(msg);
      this.say(`Imported ${cols.length} columns from ${r.file}`);
    } catch (e: any) {
      this.error.set(e.message || 'Could not read uploaded sheet');
    } finally {
      this.sheetInferBusy.set(false);
    }
  }
  async onOutputSheetPicked(ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const file = el?.files?.[0];
    if (el) el.value = '';
    if (!file || this.sheetInferBusy()) return;
    this.sheetInferBusy.set(true); this.sheetInferMsg.set(''); this.error.set('');
    try {
      const r = await this.api.inferAgentSheet(this.key, file, 'output');
      const cols: any[] = Array.isArray(r.columns) ? r.columns : [];
      const cur = [...this.outputs()];
      const existing = new Set(cur.map((v) => v.key));
      let added = 0;
      for (const c of cols) {
        if (!c.key || c.key === 'agent_goal' || existing.has(c.key)) continue;
        cur.push({
          key: c.key,
          label: c.label || c.header || c.key,
          description: `Captured from call${c.sample ? ` (e.g. ${c.sample})` : ''}`,
          type: c.type || 'string',
          options: c.type === 'enum' && Array.isArray(c.options) ? c.options : [],
          fields: undefined,
          required: true,
          save_to_contact: false,
        });
        existing.add(c.key);
        added += 1;
      }
      this.outputs.set(cur);
      const msg = `Picked up ${cols.length} column${cols.length === 1 ? '' : 's'} from ${r.file} (${added} new output field${added === 1 ? '' : 's'} added).`;
      this.sheetInferMsg.set(msg);
      this.say(`Imported ${added} output field${added === 1 ? '' : 's'} from ${r.file}`);
    } catch (e: any) {
      this.error.set(e.message || 'Could not read uploaded sheet');
    } finally {
      this.sheetInferBusy.set(false);
    }
  }

  enrichment = computed(() => this.rules().data_enrichment || blankEnrichment());
  selectedEnrichmentIds = computed(() => this.rules().enrichment_ids || []);
  activeEnrichments = computed(() => {
    const lib = this.workspaceEnrichments();
    const ids = this.selectedEnrichmentIds();
    const attached = ids.map((id) => lib.find((e) => e.id === id)).filter(Boolean);
    if (attached.length) return attached;
    const inline = this.enrichment();
    return inline?.enabled ? [inline] : [];
  });
  enrichmentBadgeFor(key: string): { kind: 'lookup' | 'enriched' | 'enriched_fanout' | 'sheet'; label: string; title: string; via: string } | null {
    const k = String(key || '').trim();
    if (!k) return null;
    const varObj = this.inputs().find((v: any) => v.key === k);
    const active = this.activeEnrichments();
    if (!active.length) return null;
    for (const enr of active) {
      if (enr.mode === 'fanout' && (enr.fanout_fields || []).includes(k)) {
        const name = enr.name || enr.lookup_key || 'Webhook';
        return { kind: 'enriched_fanout', label: 'Enriched 1:N', via: name, title: `Enriched per spawned call via "${name}" (${enr.lookup_key})` };
      }
      if ((enr.common_fields || []).includes(k)) {
        const name = enr.name || enr.lookup_key || 'Webhook';
        return { kind: 'enriched', label: 'Enriched', via: name, title: `Enriched from "${name}" via lookup key "${enr.lookup_key}"` };
      }
      if (enr.lookup_key === k) {
        const name = enr.name || enr.lookup_key || 'Webhook';
        return { kind: 'lookup', label: 'Lookup ID', via: name, title: `Sent to "${name}" to enrich supplier/plant fields` };
      }
    }
    if (varObj?.source === 'enriched') {
      return { kind: 'enriched', label: 'Enriched', via: 'Webhook', title: 'Marked as enriched via webhook' };
    }
    if (varObj?.source === 'lookup') {
      return { kind: 'lookup', label: 'Lookup ID', via: 'Webhook', title: 'Marked as enrichment lookup ID' };
    }
    return { kind: 'sheet', label: 'Sheet', via: 'Upload', title: 'Read directly from uploaded campaign spreadsheet' };
  }
  private inferFieldType(key: string): 'phone' | 'email' | 'date' | 'string' {
    const k = String(key || '').toLowerCase();
    if (/phone|mobile|tel/.test(k)) return 'phone';
    if (/email|mail/.test(k)) return 'email';
    if (/date|eta|cdd|schedule/.test(k)) return 'date';
    return 'string';
  }
  enrichingInputs = computed(() => {
    const active = this.activeEnrichments();
    if (!active.length) return [] as Array<{ index: number; field: any; via: string }>;
    const lookupVia = new Map<string, string>();
    for (const enr of active) {
      const lk = String(enr.lookup_key || '').trim();
      if (lk && !lookupVia.has(lk)) lookupVia.set(lk, enr.name || lk);
    }
    const out: Array<{ index: number; field: any; via: string }> = [];
    this.inputs().forEach((field: any, index: number) => {
      const via = lookupVia.get(String(field.key || '').trim());
      if (via || field.source === 'lookup') {
        out.push({ index, field, via: via || active[0]?.name || 'Input Enrichment' });
      }
    });
    return out;
  });
  disabledEnrichedFields = computed(() => {
    const active = this.activeEnrichments();
    if (!active.length) return [] as Array<{ key: string; type: string; mode: 'single' | 'fanout'; via: string; title: string }>;
    const lookupKeys = new Set(active.map((e: any) => String(e.lookup_key || '').trim()).filter(Boolean));
    const map = new Map<string, { key: string; type: string; mode: 'single' | 'fanout'; via: string; title: string }>();
    for (const enr of active) {
      const via = enr.name || enr.lookup_key || 'Webhook';
      for (const k of enr.common_fields || []) {
        const key = String(k || '').trim();
        if (!key || lookupKeys.has(key) || map.has(key)) continue;
        map.set(key, {
          key,
          type: this.inferFieldType(key),
          mode: 'single',
          via,
          title: `Auto-fetched via "${via}" (${enr.lookup_key})`,
        });
      }
      if (enr.mode === 'fanout') {
        for (const k of enr.fanout_fields || []) {
          const key = String(k || '').trim();
          if (!key || lookupKeys.has(key) || map.has(key)) continue;
          map.set(key, {
            key,
            type: this.inferFieldType(key),
            mode: 'fanout',
            via,
            title: `Auto-fetched 1:N fan-out via "${via}" (${enr.lookup_key})`,
          });
        }
      }
    }
    for (const v of this.inputs()) {
      const key = String(v.key || '').trim();
      if (v.source === 'enriched' && key && !lookupKeys.has(key) && !map.has(key)) {
        map.set(key, {
          key,
          type: v.type || this.inferFieldType(key),
          mode: 'single',
          via: active[0]?.name || 'Webhook',
          title: 'Auto-fetched enriched field (read-only)',
        });
      }
    }
    return Array.from(map.values());
  });
  sheetInputs = computed(() => {
    const all = this.inputs().map((field: any, index: number) => ({ index, field }));
    if (!this.activeEnrichments().length) return all;
    const lookupIndices = new Set(this.enrichingInputs().map((r) => r.index));
    const enrichedKeys = new Set(this.disabledEnrichedFields().map((f) => f.key));
    return all.filter((r) => !lookupIndices.has(r.index) && !enrichedKeys.has(String(r.field.key || '').trim()));
  });
  filteredSheetInputs = computed(() => {
    const q = this.inputSearch().trim().toLowerCase();
    const list = this.sheetInputs();
    if (!q) return list;
    return list.filter((r) =>
      String(r.field.key || '').toLowerCase().includes(q) || String(r.field.sample || '').toLowerCase().includes(q),
    );
  });
  moveSheetInput(origIndex: number, dir: -1 | 1): void {
    const list = this.sheetInputs();
    const pos = list.findIndex((r) => r.index === origIndex);
    const target = list[pos + dir];
    if (pos < 0 || !target) return;
    this.inputs.update((v) => {
      const next = [...v];
      [next[origIndex], next[target.index]] = [next[target.index], next[origIndex]];
      return next;
    });
  }
  addLookupKeyToInputs(rawKey?: string): void {
    const key = String(rawKey || this.activeEnrichments()[0]?.lookup_key || '').trim();
    if (!key) return;
    const cur = [...this.inputs()];
    const existing = cur.findIndex((v) => v.key === key);
    if (existing >= 0) {
      cur[existing] = { ...cur[existing], source: 'lookup' };
    } else {
      cur.unshift({
        key,
        sample: this.activeEnrichments()[0]?.sample_lookup_value || '',
        type: 'string',
        transform: '',
        share_on_call: false,
        allow_empty: false,
        source: 'lookup',
      });
    }
    this.inputs.set(cur);
    if (!this.settings().primary_id_key) this.patchSettings({ primary_id_key: key });
    this.say(`Added lookup key "${key}" to Pre-call inputs`);
  }
  enrichedInputsCount = computed(() => this.disabledEnrichedFields().length);
  isEnrichmentSelected(id: string): boolean {
    return this.selectedEnrichmentIds().includes(id);
  }
  toggleSelectEnrichment(item: any): void {
    const id = String(item?.id || '');
    if (!id) return;
    const cur = this.selectedEnrichmentIds();
    const exists = cur.includes(id);
    const nextIds = exists ? cur.filter((x) => x !== id) : [...cur, id];
    const primary = nextIds.length
      ? this.workspaceEnrichments().find((e) => e.id === nextIds[0]) || item
      : null;
    this.rules.update((r) => ({
      ...r,
      enrichment_ids: nextIds,
      data_enrichment: primary
        ? {
            ...(r.data_enrichment || blankEnrichment()),
            enabled: true,
            mode: primary.mode === 'fanout' ? 'fanout' : 'single',
            lookup_key: primary.lookup_key || 'supplier_id',
            webhook_url: primary.webhook_url || '',
            method: primary.method === 'GET' ? 'GET' : 'POST',
            auth_header: primary.auth_header || '',
            common_fields: [...(primary.common_fields || [])],
            fanout_field: primary.fanout_field || 'spocs',
            fanout_fields: [...(primary.fanout_fields || [])],
            sample_lookup_value: primary.sample_lookup_value || '',
          }
        : { ...(r.data_enrichment || blankEnrichment()), enabled: false },
    }));
    this.say(exists ? `Detached ${item.name}` : `Attached ${item.name}`);
  }
  private lastEnrichIds: string[] = [];
  toggleEnrichmentEnabled(on: boolean): void {
    if (!on) {
      const cur = this.selectedEnrichmentIds();
      if (cur.length) this.lastEnrichIds = [...cur];
      this.rules.update((r) => ({
        ...r,
        enrichment_ids: [],
        data_enrichment: { ...(r.data_enrichment || blankEnrichment()), enabled: false },
      }));
      this.say('Input Enrichment disabled');
      return;
    }
    const candidateId = this.lastEnrichIds[0] || this.workspaceEnrichments()[0]?.id || '';
    const item = this.workspaceEnrichments().find((e) => e.id === candidateId);
    if (item) {
      this.toggleSelectEnrichment(item);
      this.syncEnrichScriptFromItem(item);
    } else {
      this.openCreateEnrichment();
    }
  }
  syncEnrichScriptFromItem(item: any): void {
    if (!item) return;
    const fmt: 'python' | 'yaml' | 'json' = item.script_format === 'yaml' || item.script_format === 'json' ? item.script_format : 'python';
    this.enrichScriptFormat.set(fmt);
    this.enrichScriptCode.set(item.script_code || this.buildEnrichmentScript(item, fmt));
    const ext = fmt === 'python' ? 'py' : fmt;
    this.enrichScriptFilename.set(item.script_filename || `${item.lookup_key || 'lookup'}_enrichment.${ext}`);
  }
  openCreateEnrichment(): void {
    this.toolAddMenu.set(false);
    this.enrichSetupTab.set('visual');
    this.activeModal.set('enrichment');
    const lk = this.inputKeys()[0] || 'supplier_id';
    const ed = {
      isNew: true,
      id: '',
      name: '',
      description: '',
      mode: 'single' as const,
      lookup_key: lk,
      webhook_url: 'https://erp.example.com/api/echo/enrich-custom',
      method: 'POST' as const,
      auth_header: '',
      common_fields: 'contact_phone, contact_name, email',
      fanout_field: 'spocs',
      fanout_fields: 'spoc_name, spoc_phone, spoc_email',
      sample_lookup_value: '20105',
      setup_mode: 'visual' as const,
      script_format: 'python' as const,
      script_code: '',
      script_filename: '',
    };
    this.enrichEditor.set(ed);
    this.enrichScriptCode.set(this.buildEnrichmentScript(ed, this.enrichScriptFormat()));
  }
  fillEnrichEditorPreset(kind: 'supplier' | 'plant' | 'po'): void {
    this.applyUnifiedEnrichPreset(kind);
  }
  applyUnifiedEnrichPreset(kind: 'supplier' | 'plant' | 'po'): void {
    const p = this.ENRICHMENT_PRESETS.find((x) => x.key === kind) || this.ENRICHMENT_PRESETS[0];
    if (!this.enrichEditor()) this.openCreateEnrichment();
    this.patchEnrichEditor({
      name: p.name,
      description: p.description,
      mode: p.mode,
      lookup_key: p.lookup_key,
      webhook_url: p.webhook_url,
      method: p.method,
      common_fields: p.common_fields,
      fanout_field: p.fanout_field,
      fanout_fields: p.fanout_fields,
      sample_lookup_value: p.sample_lookup_value,
    });
    const ed = this.enrichEditor();
    if (ed) this.enrichScriptCode.set(this.buildEnrichmentScript(ed, this.enrichScriptFormat()));
    this.enrichTestResult.set(null);
    this.say(`Loaded preset: ${p.label}`);
  }
  openEditEnrichment(item: any): void {
    this.activeModal.set('enrichment');
    const fmt: 'python' | 'yaml' | 'json' = item.script_format === 'yaml' || item.script_format === 'json' ? item.script_format : 'python';
    const ed = {
      isNew: false,
      id: item.id,
      name: item.name || '',
      description: item.description || '',
      mode: (item.mode === 'fanout' ? 'fanout' : 'single') as 'single' | 'fanout',
      lookup_key: item.lookup_key || 'supplier_id',
      webhook_url: item.webhook_url || '',
      method: (item.method === 'GET' ? 'GET' : 'POST') as 'POST' | 'GET',
      auth_header: item.auth_header || '',
      common_fields: (item.common_fields || []).join(', '),
      fanout_field: item.fanout_field || 'spocs',
      fanout_fields: (item.fanout_fields || []).join(', '),
      sample_lookup_value: item.sample_lookup_value || '',
      setup_mode: (item.setup_mode === 'script' ? 'script' : 'visual') as 'visual' | 'script',
      script_format: fmt,
      script_code: item.script_code || this.buildEnrichmentScript(item, fmt),
      script_filename: item.script_filename || `${item.lookup_key || 'enrichment'}.${fmt === 'python' ? 'py' : fmt}`,
    };
    this.enrichEditor.set(ed);
    this.enrichScriptFormat.set(fmt);
    this.enrichScriptCode.set(ed.script_code || '');
    this.enrichScriptFilename.set(ed.script_filename || 'enrichment_lookup.py');
    this.enrichSetupTab.set(ed.setup_mode === 'script' ? 'script' : 'visual');
  }
  buildEnrichmentScript(src: any, fmt: 'python' | 'yaml' | 'json'): string {
    const splitCsv = (v: any) => Array.isArray(v) ? v : String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cfg = src || this.enrichEditor() || this.activeEnrichments()[0] || this.enrichment();
    const spec = {
      version: 'enrichment_spec_v1',
      name: cfg.name || 'Input Enrichment',
      lookup_key: cfg.lookup_key || 'supplier_id',
      method: cfg.method || 'POST',
      webhook_url: cfg.webhook_url || 'https://erp.example.com/api/echo/enrich',
      common_fields: splitCsv(cfg.common_fields),
      fanout_enabled: cfg.mode === 'fanout',
      fanout_array_key: cfg.mode === 'fanout' ? (cfg.fanout_field || 'spocs') : null,
      fanout_fields: cfg.mode === 'fanout' ? splitCsv(cfg.fanout_fields) : [],
      sample_lookup_value: cfg.sample_lookup_value || '',
    };
    if (fmt === 'json') return JSON.stringify(spec, null, 2);
    if (fmt === 'yaml') return toYamlStr(spec);
    const pySpec = JSON.stringify(spec, null, 2).replace(
      /"(?:\\.|[^"\\])*"|\b(true|false|null)\b/g,
      (m, lit) => (lit === 'true' ? 'True' : lit === 'false' ? 'False' : lit === 'null' ? 'None' : m),
    );
    return [
      '# Echo Pre-Call Input Enrichment (Python 3)',
      `ENRICHMENT_SPEC = ${pySpec}`,
      '',
      'def enrich_row(row, fetch_json):',
      '    lookup_key = ENRICHMENT_SPEC["lookup_key"]',
      '    lookup_val = str(row.get(lookup_key, "")).strip()',
      '    if not lookup_val:',
      '        return [row]',
      '    data = fetch_json(ENRICHMENT_SPEC["method"], ENRICHMENT_SPEC["webhook_url"], {lookup_key: lookup_val})',
      '    base = dict(row)',
      '    for f in ENRICHMENT_SPEC["common_fields"]:',
      '        if f in data:',
      '            base[f] = data[f]',
      '    if not ENRICHMENT_SPEC["fanout_enabled"]:',
      '        return [base]',
      '    items = data.get(ENRICHMENT_SPEC["fanout_array_key"] or "spocs") or []',
      '    return [{**base, **{f: it.get(f) for f in ENRICHMENT_SPEC["fanout_fields"]}} for it in items] or [base]',
    ].join('\n');
  }
  setEnrichScriptFormat(fmt: 'python' | 'yaml' | 'json'): void {
    this.enrichScriptFormat.set(fmt);
    const src = this.enrichEditor() || this.activeEnrichments()[0] || this.enrichment();
    const code = this.buildEnrichmentScript(src, fmt);
    this.enrichScriptCode.set(code);
    const ext = fmt === 'python' ? 'py' : fmt;
    this.enrichScriptFilename.set(`${src?.lookup_key || 'enrichment'}_lookup.${ext}`);
    if (this.enrichEditor()) this.patchEnrichEditor({ script_format: fmt, script_code: code, script_filename: `${src?.lookup_key || 'enrichment'}_lookup.${ext}` });
  }
  generateEnrichmentScript(fmt?: 'python' | 'yaml' | 'json'): void {
    const f = fmt || this.enrichScriptFormat();
    this.setEnrichScriptFormat(f);
    if (this.enrichEditor()) this.patchEnrichEditor({ setup_mode: 'script' });
    this.enrichSetupTab.set('script');
    this.say(`Generated ${f.toUpperCase()} enrichment script`);
  }
  async onEnrichmentScriptUploaded(ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const file = el?.files?.[0];
    if (el) el.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const lower = file.name.toLowerCase();
      const fmt: 'python' | 'yaml' | 'json' = lower.endsWith('.py') ? 'python' : lower.endsWith('.json') ? 'json' : 'yaml';
      this.enrichScriptFormat.set(fmt);
      this.enrichScriptCode.set(text);
      this.enrichScriptFilename.set(file.name);
      if (this.enrichEditor()) this.patchEnrichEditor({ setup_mode: 'script', script_format: fmt, script_code: text, script_filename: file.name });
      this.enrichSetupTab.set('script');
      this.say(`Loaded ${file.name}`);
    } catch (e: any) { this.error.set(e?.message || 'Could not read file'); }
  }
  copyEnrichmentScript(): void {
    const code = this.enrichScriptCode();
    if (!code) return;
    copyText(code);
    this.say('Copied enrichment script');
  }
  downloadEnrichmentScript(): void {
    const code = this.enrichScriptCode();
    if (!code) return;
    const name = this.enrichScriptFilename() || 'enrichment_lookup.py';
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  }
  closeEnrichEditor(): void { this.enrichEditor.set(null); }
  patchEnrichEditor(part: Record<string, any>): void {
    this.enrichEditor.update((d) => (d ? { ...d, ...part } : d));
  }
  async loadEnrichments(): Promise<void> {
    try {
      const r = await this.api.enrichments();
      this.workspaceEnrichments.set(Array.isArray(r.enrichments) ? r.enrichments : []);
    } catch { /* ignore if offline */ }
  }
  async saveEnrichEditor(andAttach = false): Promise<void> {
    const ed = this.enrichEditor();
    if (!ed || this.enrichSaveBusy()) return;
    this.enrichSaveBusy.set(true);
    this.error.set('');
    const splitCsv = (s: string) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
    const payload = {
      name: ed.name.trim(),
      description: ed.description.trim(),
      mode: ed.mode,
      lookup_key: ed.lookup_key.trim(),
      webhook_url: ed.webhook_url.trim(),
      method: ed.method,
      auth_header: ed.auth_header.trim(),
      common_fields: splitCsv(ed.common_fields),
      fanout_field: ed.fanout_field.trim() || 'spocs',
      fanout_fields: ed.mode === 'fanout' ? splitCsv(ed.fanout_fields) : [],
      sample_lookup_value: ed.sample_lookup_value.trim(),
      setup_mode: this.enrichSetupTab(),
      script_format: this.enrichScriptFormat(),
      script_code: this.enrichScriptCode(),
      script_filename: this.enrichScriptFilename(),
    };
    try {
      const res = ed.isNew
        ? await this.api.createEnrichment(payload)
        : await this.api.updateEnrichment(ed.id, payload);
      const savedItem = res.enrichment;
      await this.loadEnrichments();
      if (savedItem && (andAttach || !ed.isNew)) {
        const cur = this.selectedEnrichmentIds();
        if (andAttach && !cur.includes(savedItem.id)) {
          this.toggleSelectEnrichment(savedItem);
        } else if (cur[0] === savedItem.id) {
          this.rules.update((r) => ({
            ...r,
            data_enrichment: {
              ...(r.data_enrichment || blankEnrichment()),
              enabled: true,
              mode: savedItem.mode,
              lookup_key: savedItem.lookup_key,
              webhook_url: savedItem.webhook_url,
              method: savedItem.method,
              auth_header: savedItem.auth_header || '',
              common_fields: [...(savedItem.common_fields || [])],
              fanout_field: savedItem.fanout_field || 'spocs',
              fanout_fields: [...(savedItem.fanout_fields || [])],
              sample_lookup_value: savedItem.sample_lookup_value || '',
              setup_mode: savedItem.setup_mode || 'visual',
              script_format: savedItem.script_format || 'python',
              script_code: savedItem.script_code || '',
              script_filename: savedItem.script_filename || '',
            },
          }));
        }
      }
      this.enrichEditor.set(null);
      this.say(ed.isNew ? `Created enrichment "${savedItem?.name || payload.name}"` : `Updated enrichment "${savedItem?.name || payload.name}"`);
    } catch (e: any) {
      this.error.set(e?.message || 'Could not save enrichment');
    } finally {
      this.enrichSaveBusy.set(false);
    }
  }
  askDeleteEnrichment(item: any): void {
    if (!item?.id || item.builtin) return;
    this.confirmDeleteEnrich.set(item);
  }
  async confirmDeleteEnrichNow(): Promise<void> {
    const item = this.confirmDeleteEnrich();
    this.confirmDeleteEnrich.set(null);
    if (item) await this.deleteEnrichmentItem(item);
  }
  async deleteEnrichmentItem(item: any): Promise<void> {
    if (!item?.id || item.builtin) return;
    try {
      await this.api.deleteEnrichment(item.id);
      if (this.isEnrichmentSelected(item.id)) this.toggleSelectEnrichment(item);
      await this.loadEnrichments();
      if (this.enrichEditor()?.id === item.id) this.enrichEditor.set(null);
      this.say(`Deleted enrichment "${item.name}"`);
    } catch (e: any) {
      this.error.set(e?.message || 'Could not delete enrichment');
    }
  }
  converters = computed(() => this.rules().converters || blankConverters());
  enrichCommonText(): string { return (this.enrichment().common_fields || []).join(', '); }
  setEnrichCommonText(v: string): void {
    const list = String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
    this.patchEnrichment({ common_fields: list });
  }
  enrichFanoutText(): string { return (this.enrichment().fanout_fields || []).join(', '); }
  setEnrichFanoutText(v: string): void {
    const list = String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
    this.patchEnrichment({ fanout_fields: list });
  }
  patchEnrichment(c: Partial<DataEnrichmentConfig>): void {
    this.rules.update((r) => ({ ...r, data_enrichment: { ...(r.data_enrichment || blankEnrichment()), ...c } }));
  }
  applyEnrichPreset(kind: 'supplier' | 'plant'): void {
    this.enrichTestResult.set(null);
    if (kind === 'plant') {
      this.patchEnrichment({
        enabled: true,
        mode: 'fanout',
        lookup_key: 'plant_id',
        webhook_url: 'https://erp.example.com/api/echo/enrich-plant',
        method: 'POST',
        common_fields: ['kam_name', 'plant_name'],
        fanout_field: 'spocs',
        fanout_fields: ['spoc_name', 'spoc_phone', 'spoc_email'],
        sample_lookup_value: 'PLT-GUJ-04',
      });
      this.say('Loaded Plant ID -> KAM + 4 SPOCs fan-out preset');
      return;
    }
    this.patchEnrichment({
      enabled: true,
      mode: 'single',
      lookup_key: 'supplier_id',
      webhook_url: 'https://erp.example.com/api/echo/enrich-supplier',
      method: 'POST',
      common_fields: ['phone_number', 'supplier_name', 'email'],
      fanout_field: 'spocs',
      fanout_fields: [],
      sample_lookup_value: 'SUP-10482',
    });
    this.say('Loaded Supplier ID -> Phone, Name, Email preset');
  }
  async runEnrichmentTest(overrideItem?: any): Promise<void> {
    if (this.enrichTestBusy()) return;
    this.enrichTestBusy.set(true); this.error.set('');
    const splitCsv = (s: any) => Array.isArray(s) ? s : String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
    const payload = overrideItem
      ? {
          enabled: true,
          mode: overrideItem.mode === 'fanout' ? 'fanout' : 'single',
          lookup_key: overrideItem.lookup_key || 'supplier_id',
          webhook_url: overrideItem.webhook_url || '',
          method: overrideItem.method || 'POST',
          auth_header: overrideItem.auth_header || '',
          common_fields: splitCsv(overrideItem.common_fields),
          fanout_field: overrideItem.fanout_field || 'spocs',
          fanout_fields: splitCsv(overrideItem.fanout_fields),
          sample_lookup_value: overrideItem.sample_lookup_value || '',
        }
      : this.enrichment();
    try {
      const r = await this.api.testAgentEnrichment(this.key, payload);
      this.enrichTestResult.set(r);
    } catch (e: any) {
      this.error.set(e.message || 'Could not test enrichment webhook');
    } finally {
      this.enrichTestBusy.set(false);
    }
  }
  addFetchedEnrichFields(overrideCfg?: any): void {
    const splitCsv = (s: any) => Array.isArray(s) ? s : String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
    const rawCfg = overrideCfg || this.activeEnrichments()[0] || this.enrichment();
    const cfg = {
      ...rawCfg,
      common_fields: splitCsv(rawCfg.common_fields),
      fanout_fields: splitCsv(rawCfg.fanout_fields),
    };
    const res = this.enrichTestResult();
    const cur = [...this.inputs()];
    const existingIdx = new Map(cur.map((v, idx) => [v.key, idx]));
    const guess = (k: string, _s = '') => /phone|mobile|tel/.test(k) ? 'phone' : /email/.test(k) ? 'email' : /date|eta/.test(k) ? 'date' : 'string';
    const candidates: any[] = [];
    if (cfg.lookup_key) candidates.push({ key: cfg.lookup_key, type: 'string', sample: cfg.sample_lookup_value || '', share_on_call: false, allow_empty: false, source: 'lookup' });
    if (!overrideCfg && Array.isArray(res?.fields_to_add) && res.fields_to_add.length) {
      for (const f of res.fields_to_add) candidates.push({ ...f, source: 'enriched' });
    } else {
      for (const k of cfg.common_fields || []) candidates.push({ key: k, type: guess(k), sample: '', share_on_call: true, allow_empty: false, source: 'enriched' });
      if (cfg.mode === 'fanout') {
        for (const k of cfg.fanout_fields || []) candidates.push({ key: k, type: guess(k), sample: '', share_on_call: true, allow_empty: false, source: 'enriched' });
      }
    }
    let added = 0;
    let tagged = 0;
    for (const c of candidates) {
      if (!c.key) continue;
      if (existingIdx.has(c.key)) {
        const i = existingIdx.get(c.key)!;
        if (!cur[i].source || cur[i].source !== c.source) {
          cur[i] = { ...cur[i], source: c.source };
          tagged += 1;
        }
        continue;
      }
      cur.push({ key: c.key, sample: c.sample || '', type: c.type || 'string', transform: '', share_on_call: c.share_on_call !== false, allow_empty: !!c.allow_empty, source: c.source || 'enriched' });
      existingIdx.set(c.key, cur.length - 1);
      added += 1;
    }
    this.inputs.set(cur);
    if (!this.settings().primary_id_key && cfg.lookup_key) this.patchSettings({ primary_id_key: cfg.lookup_key });
    this.say(added || tagged ? `Synced ${added} new + ${tagged} tagged input field(s)` : 'All enriched fields are already synced in Inputs');
  }
  patchConverter(side: 'input' | 'output', c: Partial<SheetConverterConfig>): void {
    if ('mode' in c || 'preset' in c) this.convTestResult.set(null);
    this.rules.update((r) => {
      const prev = r.converters || blankConverters();
      const base = { ...blankConverterSide(side), ...(prev[side] || {}) };
      const merged: SheetConverterConfig = { ...base, ...c };
      if (merged.mode === 'builtin') {
        const list = side === 'input' ? this.availableInputPresets() : this.availableOutputPresets();
        if (!list.some((p) => p.key === merged.preset)) {
          merged.preset = list[0]?.key || '';
        }
      }
      if (c.mode === 'script' && !('script_code' in c) && !String(merged.script_code || '').trim()) {
        merged.script_code = this.buildScriptFromConfig(side, merged.script_format || 'python', merged.builder || blankConverterBuilder(side));
      }
      return { ...r, converters: { ...prev, [side]: merged } };
    });
  }
  inputConvTab = signal<'builder' | 'script'>('builder');
  outputConvTab = signal<'builder' | 'script'>('builder');
  inputGenFmt = signal<'python' | 'yaml' | 'json'>('python');
  outputGenFmt = signal<'python' | 'yaml' | 'json'>('python');
  private lastConvMode: Record<'input' | 'output', 'builder' | 'script' | 'builtin' | 'webhook'> = { input: 'builder', output: 'builder' };

  isConverterEnabled(side: 'input' | 'output'): boolean {
    const m = this.converters()[side]?.mode || 'none';
    return m !== 'none';
  }
  convTabOf(side: 'input' | 'output'): 'builder' | 'script' {
    return side === 'input' ? this.inputConvTab() : this.outputConvTab();
  }
  convGenFmtOf(side: 'input' | 'output'): 'python' | 'yaml' | 'json' {
    return side === 'input' ? this.inputGenFmt() : this.outputGenFmt();
  }
  setConvGenFmt(side: 'input' | 'output', fmt: 'python' | 'yaml' | 'json'): void {
    if (side === 'input') this.inputGenFmt.set(fmt);
    else this.outputGenFmt.set(fmt);
  }
  toggleConverterEnabled(side: 'input' | 'output', on: boolean): void {
    const cur = this.converters()[side] || blankConverterSide(side);
    if (!on) {
      if (cur.mode && cur.mode !== 'none') this.lastConvMode[side] = cur.mode;
      this.patchConverter(side, { mode: 'none' });
      this.say(`${side === 'input' ? 'Input' : 'Output'} converter disabled`);
      return;
    }
    const restored = this.lastConvMode[side] || (cur.preset ? 'builtin' : 'builder');
    this.patchConverter(side, { mode: restored });
    const tab: 'builder' | 'script' = restored === 'script' || restored === 'webhook' ? 'script' : 'builder';
    if (side === 'input') this.inputConvTab.set(tab);
    else this.outputConvTab.set(tab);
    this.say(`${side === 'input' ? 'Input' : 'Output'} converter enabled`);
  }
  setConverterTab(side: 'input' | 'output', tab: 'builder' | 'script'): void {
    if (side === 'input') this.inputConvTab.set(tab);
    else this.outputConvTab.set(tab);
    const cur = this.converters()[side] || blankConverterSide(side);
    if (tab === 'builder') {
      if (cur.mode === 'script' || cur.mode === 'webhook' || cur.mode === 'none') {
        const presetKind: 'saaniya' | 'pi' | 'blank' = /saaniya/.test(cur.preset || '') ? 'saaniya' : /pi_/.test(cur.preset || '') ? 'pi' : 'blank';
        this.patchConverter(side, {
          mode: 'builder',
          builder: cur.preset && presetKind !== 'blank' ? starterBuilderFor(side, presetKind) : cur.builder,
        });
      }
      return;
    }
    if (cur.mode !== 'script' && cur.mode !== 'webhook') {
      const fmt = cur.script_format || 'python';
      const code = String(cur.script_code || '').trim() || this.buildScriptFromConfig(side, fmt, cur.builder || blankConverterBuilder(side));
      const ext = fmt === 'python' ? 'py' : fmt;
      this.patchConverter(side, {
        mode: 'script',
        script_format: fmt,
        script_code: code,
        script_filename: cur.script_filename || `${this.key || 'agent'}_${side}_converter.${ext}`,
      });
    }
  }
  setScriptOption(side: 'input' | 'output', opt: 'python' | 'yaml' | 'json' | 'webhook'): void {
    if (opt === 'webhook') {
      this.patchConverter(side, { mode: 'webhook' });
      return;
    }
    const cur = this.converters()[side] || blankConverterSide(side);
    if (cur.mode !== 'script') {
      const ext = opt === 'python' ? 'py' : opt;
      const code = String(cur.script_code || '').trim() || this.buildScriptFromConfig(side, opt, cur.builder || blankConverterBuilder(side));
      this.patchConverter(side, {
        mode: 'script',
        script_format: opt,
        script_code: code,
        script_filename: cur.script_filename || `${this.key || 'agent'}_${side}_converter.${ext}`,
      });
      return;
    }
    this.setScriptFormat(side, opt);
  }
  generateAndSaveScript(side: 'input' | 'output'): void {
    const fmt = this.convGenFmtOf(side);
    this.exportBuilderToScript(side, fmt);
    if (side === 'input') this.inputConvTab.set('script');
    else this.outputConvTab.set('script');
  }
  setScriptFormat(side: 'input' | 'output', fmt: 'python' | 'yaml' | 'json'): void {
    const cur = this.converters()[side] || blankConverterSide(side);
    const curFmt = cur.script_format || 'python';
    if (curFmt === fmt) return;
    const expectedPrev = this.buildScriptFromConfig(side, curFmt, cur.builder || blankConverterBuilder(side)).trim();
    const curCode = String(cur.script_code || '').trim();
    if (curCode && curCode !== expectedPrev) {
      this.pendingScriptFormat.set({ side, fmt });
      return;
    }
    this.applyScriptFormat(side, fmt);
  }
  confirmSetScriptFormat(): void {
    const pending = this.pendingScriptFormat();
    this.pendingScriptFormat.set(null);
    if (pending) this.applyScriptFormat(pending.side, pending.fmt);
  }
  private applyScriptFormat(side: 'input' | 'output', fmt: 'python' | 'yaml' | 'json'): void {
    const cur = this.converters()[side] || blankConverterSide(side);
    const ext = fmt === 'python' ? 'py' : fmt;
    const baseName = (cur.script_filename || `${this.key || 'agent'}_${side}_converter.${ext}`).replace(/\.(py|ya?ml|json|txt)$/i, '');
    const code = this.buildScriptFromConfig(side, fmt, cur.builder || blankConverterBuilder(side));
    this.convTestResult.set(null);
    this.error.set('');
    this.patchConverter(side, {
      mode: 'script',
      script_format: fmt,
      script_filename: `${baseName}.${ext}`,
      script_code: code,
    });
  }
  patchConverterBuilder(side: 'input' | 'output', patchCfg: Partial<ConverterBuilderConfig>): void {
    const curSide = this.converters()[side] || blankConverterSide(side);
    const cur = curSide.builder || blankConverterBuilder(side);
    this.patchConverter(side, {
      ...(curSide.mode === 'builtin' ? { mode: 'builder' as const } : {}),
      builder: { ...cur, ...patchCfg },
    });
  }
  classifyRules(): ClassifyRule[] {
    return this.converters().input.builder?.classify_rules || [];
  }
  addClassifyRule(): void {
    this.patchConverterBuilder('input', {
      classify_rules: [...this.classifyRules(), { column: '', op: 'equals', value: '', set_flow: 'followup' }],
    });
  }
  patchClassifyRule(i: number, c: Partial<ClassifyRule>): void {
    this.patchConverterBuilder('input', {
      classify_rules: this.classifyRules().map((r, idx) => (idx === i ? { ...r, ...c } : r)),
    });
  }
  removeClassifyRule(i: number): void {
    this.patchConverterBuilder('input', {
      classify_rules: this.classifyRules().filter((_, idx) => idx !== i),
    });
  }
  outputSheets(): OutputSheetRule[] {
    return this.converters().output.builder?.sheets || [];
  }
  addOutputSheetRule(): void {
    this.patchConverterBuilder('output', {
      sheets: [...this.outputSheets(), { name: 'Custom Sheet', filter: '*', columns: 'supplier_code, po_number, status' }],
    });
  }
  patchOutputSheetRule(i: number, c: Partial<OutputSheetRule>): void {
    this.patchConverterBuilder('output', {
      sheets: this.outputSheets().map((s, idx) => (idx === i ? { ...s, ...c } : s)),
    });
  }
  removeOutputSheetRule(i: number): void {
    this.patchConverterBuilder('output', {
      sheets: this.outputSheets().filter((_, idx) => idx !== i),
    });
  }
  applyBuilderStarter(side: 'input' | 'output', kind: 'saaniya' | 'pi' | 'blank'): void {
    this.convTestResult.set(null);
    this.patchConverter(side, { mode: 'builder', builder: starterBuilderFor(side, kind) });
    this.say(kind === 'blank' ? 'Reset converter builder' : `Loaded ${kind === 'saaniya' ? 'Saaniya OMT' : 'PI Industries'} ${side} converter rules`);
  }
  customizePresetInBuilder(side: 'input' | 'output'): void {
    const preset = this.converters()[side]?.preset || '';
    const kind: 'saaniya' | 'pi' | 'blank' = /saaniya/.test(preset) ? 'saaniya' : /pi_/.test(preset) ? 'pi' : 'blank';
    this.applyBuilderStarter(side, kind);
  }
  private converterSpecObj(side: 'input' | 'output', b: ConverterBuilderConfig): Record<string, any> {
    const splitCsv = (s: string) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (side === 'input') {
      return {
        version: 'converter_spec_v1',
        side: 'input',
        agent_key: this.key,
        ingest: { preserve_orig_row_idx: !!b.preserve_orig_row_idx },
        filter: { skip_column: b.skip_column, skip_values: splitCsv(b.skip_values) },
        classify_rules: b.classify_rules || [],
        grouping: {
          cardinality: b.cardinality,
          group_by: splitCsv(b.group_by),
          sort_by: splitCsv(b.sort_by),
          max_items_per_call: Number(b.max_items_per_call) || 8,
          overflow: b.overflow,
          bulk_threshold: Number(b.bulk_threshold) || 10,
        },
        prompt: {
          phonetic_columns: splitCsv(b.phonetic_columns),
          line_template: b.prompt_template,
        },
      };
    }
    return {
      version: 'converter_spec_v1',
      side: 'output',
      agent_key: this.key,
      outcomes_json_field: b.outcomes_json_field,
      join_precedence: splitCsv(b.join_precedence),
      unanswered_default_status: b.unanswered_status,
      export_mode: b.export_mode,
      append_columns: b.export_mode === 'append_to_original' ? splitCsv(b.append_columns) : [],
      sheets: b.export_mode === 'multi_sheet_views' ? (b.sheets || []).map((s) => ({ ...s, columns: splitCsv(s.columns) })) : [],
      include_kpi_dashboard: !!b.include_kpi_dashboard,
    };
  }
  private buildScriptFromConfig(side: 'input' | 'output', format: 'python' | 'yaml' | 'json', b: ConverterBuilderConfig): string {
    const spec = this.converterSpecObj(side, b);
    if (format === 'json') return JSON.stringify(spec, null, 2);
    if (format === 'yaml') return toYamlStr(spec);
    const specJson = JSON.stringify(spec, null, 2).replace(
      /"(?:\\.|[^"\\])*"|\b(true|false|null)\b/g,
      (m, lit) => (lit === 'true' ? 'True' : lit === 'false' ? 'False' : lit === 'null' ? 'None' : m),
    );
    if (side === 'input') {
      return [
        '# Echo Input Converter (Python 3)',
        'from collections import OrderedDict',
        '',
        `CONVERTER_SPEC = ${specJson}`,
        '',
        'def convert_input(rows, campaign_date=None):',
        '    skip_col = CONVERTER_SPEC["filter"]["skip_column"]',
        '    skip_vals = {v.lower() for v in CONVERTER_SPEC["filter"]["skip_values"]}',
        '    group_keys = CONVERTER_SPEC["grouping"]["group_by"] or ["supplier_code"]',
        '    max_items = CONVERTER_SPEC["grouping"]["max_items_per_call"] or 8',
        '    overflow = CONVERTER_SPEC["grouping"]["overflow"]',
        '    buckets = OrderedDict()',
        '    for idx, row in enumerate(rows, start=1):',
        '        row = dict(row)',
        '        row["_orig_row_idx"] = idx',
        '        if skip_col and str(row.get(skip_col, "")).strip().lower() in skip_vals:',
        '            continue',
        '        gkey = tuple(str(row.get(k, "")).strip() for k in group_keys)',
        '        buckets.setdefault(gkey, []).append(row)',
        '    calls = []',
        '    for gkey, items in buckets.items():',
        '        chunks = [items] if overflow == "bulk_flag" else [items[i:i+max_items] for i in range(0, len(items), max_items)]',
        '        for seq, chunk in enumerate(chunks, start=1):',
        '            calls.append({',
        '                "call_batch_id": f"{"_".join(gkey)}_{seq}",',
        '                "items_count": len(chunk),',
        '                "is_bulk": len(chunk) > CONVERTER_SPEC["grouping"]["bulk_threshold"],',
        '                "orig_row_indices": [r["_orig_row_idx"] for r in chunk],',
        '            })',
        '    return calls',
      ].join('\n');
    }
    return [
      '# Echo Output Converter (Python 3)',
      'import json',
      '',
      `CONVERTER_SPEC = ${specJson}`,
      '',
      'def convert_output(source_rows, call_results):',
      '    out_field = CONVERTER_SPEC["outcomes_json_field"]',
      '    by_row = {}',
      '    for call in call_results:',
      '        items = call.get(out_field) or []',
      '        if isinstance(items, str):',
      '            try:',
      '                items = json.loads(items)',
      '            except Exception:',
      '                items = []',
      '        for entry in items:',
      '            if "orig_row_idx" in entry:',
      '                by_row[entry["orig_row_idx"]] = entry',
      '    enriched = []',
      '    for idx, src in enumerate(source_rows, start=1):',
      '        row = dict(src)',
      '        hit = by_row.get(idx, {})',
      '        row["AI_Call_Status"] = hit.get("po_status") or hit.get("dispatch_status") or CONVERTER_SPEC["unanswered_default_status"]',
      '        enriched.append(row)',
      '    return {"rows": enriched, "include_kpi_dashboard": CONVERTER_SPEC["include_kpi_dashboard"]}',
    ].join('\n');
  }
  exportBuilderToScript(side: 'input' | 'output', format: 'python' | 'yaml' | 'json'): void {
    const ext = format === 'python' ? 'py' : format;
    const b = (this.converters()[side] || blankConverterSide(side)).builder || blankConverterBuilder(side);
    const code = this.buildScriptFromConfig(side, format, b);
    this.convTestResult.set(null);
    this.patchConverter(side, { mode: 'script', script_format: format, script_code: code, script_filename: `${this.key || 'agent'}_${side}_converter.${ext}` });
    this.say(`Generated ${format.toUpperCase()} converter from visual builder`);
  }
  loadScriptStarter(side: 'input' | 'output', format: 'python' | 'yaml' | 'json', kind: 'blank' | 'pi' | 'saaniya' = 'blank'): void {
    const ext = format === 'python' ? 'py' : format;
    const code = this.buildScriptFromConfig(side, format, starterBuilderFor(side, kind));
    this.convTestResult.set(null);
    this.patchConverter(side, { mode: 'script', script_format: format, script_code: code, script_filename: `${side}_converter_${kind}.${ext}` });
  }
  async onConverterScriptUploaded(side: 'input' | 'output', ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const file = el?.files?.[0];
    if (el) el.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const lower = file.name.toLowerCase();
      const fmt: 'python' | 'yaml' | 'json' = lower.endsWith('.py') ? 'python' : lower.endsWith('.json') ? 'json' : 'yaml';
      this.convTestResult.set(null);
      this.patchConverter(side, { mode: 'script', script_format: fmt, script_code: text, script_filename: file.name });
      this.say(`Loaded ${file.name} (${fmt.toUpperCase()})`);
    } catch (e: any) {
      this.error.set(e.message || 'Could not read converter file');
    }
  }
  copyConverterScript(side: 'input' | 'output'): void {
    const code = this.converters()[side]?.script_code || '';
    if (!code) return;
    copyText(code);
    this.say('Copied converter script to clipboard');
  }
  downloadConverterScript(side: 'input' | 'output'): void {
    const cfg = this.converters()[side] || blankConverterSide(side);
    const fmt = cfg.script_format || 'python';
    const ext = fmt === 'python' ? 'py' : fmt;
    const name = cfg.script_filename || `${this.key || 'agent'}_${side}_converter.${ext}`;
    const blob = new Blob([cfg.script_code || ''], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  }
  scriptLineCount(side: 'input' | 'output'): number {
    const s = this.converters()[side]?.script_code || '';
    return s ? s.split(/\r?\n/).length : 0;
  }
  converterModeLabel(side: 'input' | 'output'): string {
    const cfg = this.converters()[side];
    if (!cfg || cfg.mode === 'none') return '';
    if (cfg.mode === 'builder') return 'Visual';
    if (cfg.mode === 'script') return (cfg.script_format || 'python').toUpperCase();
    if (cfg.mode === 'builtin') return 'Preset';
    return 'Webhook';
  }
  async runConverterTest(side: 'input' | 'output'): Promise<void> {
    if (this.convTestBusy()) return;
    this.convTestBusy.set(true); this.error.set('');
    try {
      const cfg = (this.converters() as any)[side] || {};
      const r = await this.api.testAgentConverter(this.key, side, cfg);
      this.convTestResult.set(r);
    } catch (e: any) {
      this.error.set(e.message || 'Could not test converter');
    } finally {
      this.convTestBusy.set(false);
    }
  }
  prettyJson(v: any): string {
    try { return JSON.stringify(v, null, 2); } catch { return String(v ?? ''); }
  }
  previewCols(rows: any[]): string[] {
    if (!Array.isArray(rows) || !rows.length) return [];
    const seen = new Set<string>();
    for (const r of rows) {
      for (const k of Object.keys(r || {})) seen.add(k);
    }
    return [...seen];
  }
  private nodeStorageKey(): string { return `echo.agentNode.${this.key || '_'}`; }
  private persistNode(key: string): void {
    try {
      sessionStorage.setItem(this.nodeStorageKey(), key);
      localStorage.setItem(this.nodeStorageKey(), key);
    } catch { /* private mode */ }
  }
  private restoreNode(): void {
    try {
      const raw = sessionStorage.getItem(this.nodeStorageKey()) || localStorage.getItem(this.nodeStorageKey());
      if (raw === 'dial' || raw === 'inputs' || raw === 'enrichment' || raw === 'knowledge' || raw === 'tools' || raw === 'prompt' || raw === 'outputs' || raw === 'results') this.selectedNode.set(raw);
    } catch { /* private mode */ }
  }
  /** @deprecated */
  tabKeys(e: KeyboardEvent): void { this.nodeKeys(e); }

  syncLabel = computed(() => {
    const a = this.agent();
    if (!a || !this.syncPlatforms().length) return null;
    const platform = this.syncPlatforms().find((p) => p.platform_key === a.synced_platform)?.label || '';
    if (!a.synced_platform) return { text: 'Results stay in Echo', cls: 'muted' };
    if (a.sync_status === 'failed') return { text: `${platform}: sync failed`, cls: 'bad' };
    if (a.sync_status === 'pending') return { text: `${platform}: syncing`, cls: 'info' };
    if (a.synced_at && a.updated_at && a.updated_at > a.synced_at) return { text: `${platform}: changes waiting`, cls: 'warn' };
    return { text: `In sync with ${platform}`, cls: 'ok' };
  });

  ngOnInit(): void {
    this.route.paramMap.subscribe(params => {
      this.key = params.get('key') || '';
      this.closeNodeModal();
      const link = this.route.snapshot.queryParamMap.get('integration');
      this.integrations.set(link === 'hook' || link === 'emails' ? link : null);
      this.hook.set(null);
      if (this.key) {
        this.loadHook();
        this.restoreNode();
        this.load();
        this.loadGenerated();
      }
    });
    this.api.ozonetelCampaigns(true).then(r => this.oznCampaigns.set(r.campaigns || [])).catch(() => this.oznCampaigns.set([]));
    this.loadEnrichments();
    this.api.agentList(false).then((r) => this.peerAgents.set((r.agents || []).map((a: any) => ({
      key: a.key, label: a.label || a.key, ozonetel_campaign: a.ozonetel_campaign || '',
    })))).catch(() => this.peerAgents.set([]));
    const orgId = this.auth.currentOrgId();
    if (orgId) this.api.orgSyncPlatforms(orgId).then(p => this.syncPlatforms.set(p || [])).catch(() => this.syncPlatforms.set([]));
  }

  ngOnDestroy(): void {
    clearTimeout(this.toastTimer);
    clearTimeout(this.copiedTimer);
    clearTimeout(this.kbIndexTimer);
    clearTimeout(this.kbCopyTimer);
  }

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(e: BeforeUnloadEvent): void {
    if (this.dirty()) { e.preventDefault(); e.returnValue = ''; }
  }

  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (this.dirty()) this.save(); }
    if (e.key === 'Escape') {
      if (this.integrations()) return; // the dialog handles it
      if (this.postAddMenu()) { this.postAddMenu.set(false); return; }
      if (this.toolAddMenu()) { this.toolAddMenu.set(false); return; }
      if (this.addMenu()) { this.addMenu.set(null); return; }
      if (this.toolModal() || this.editingField() || this.safetyModal() || this.goalsOpen() || this.confirmDeleteEnrich() || this.pendingScriptFormat()) return; // handled by child modals
      if (this.kbLimitsOpen()) { this.kbLimitsOpen.set(false); return; }
      if (this.kbAddMode()) { this.closeKbForm(); return; }
      if (this.voiceOpen() || this.simOpen()) {
        this.voiceOpen.set(false); this.simOpen.set(false); return;
      }
      if (this.activeModal()) { this.closeNodeModal(); }
    }
  }

  /** Router guard hook (see app.routes.ts). Asks in-app before dropping changes. */
  canLeave(): boolean | Promise<boolean> {
    if (!this.dirty()) return true;
    this.leaveAsk.set(true);
    return new Promise<boolean>(resolve => { this.leaveResolve = resolve; });
  }
  answerLeave(ok: boolean): void {
    this.leaveAsk.set(false);
    this.leaveResolve?.(ok);
    this.leaveResolve = null;
  }

  async load(): Promise<void> {
    try {
      const [d, m] = await Promise.all([this.api.agentDetail(this.key), this.api.agentMeta()]);
      const a = d.agent;
      this.agent.set(a);
      this.meta.set(m);
      this.inputs.set(structuredClone(a.input_variables || []));
      this.outputs.set(structuredClone(a.output_variables || []));
      this.sections.set(structuredClone(a.sections || []));
      this.settings.set({
        label: a.label || '', description: a.description || '', voice: a.voice || '',
        ozonetel_campaign: a.ozonetel_campaign || '', primary_id_key: a.primary_id_key || '',
      });
      this.plan.set({ ...blankPlan(), ...structuredClone(a.input_plan || {}) });
      const savedRetry = a.retry || {};
      const migrated = { ...savedRetry, mode: savedRetry.mode || 'static', retries: savedRetry.retries ?? Math.min(5, Math.max(0, (savedRetry.tries ?? 3) - 1)) };
      const phoneKey = (a.input_variables || []).find((v: any) => v.type === 'phone')?.key || 'phone_number';
      const savedWa = a.whatsapp
        ? { ...blankWhatsapp(), ...structuredClone(a.whatsapp), triggers: Array.isArray(a.whatsapp.triggers) ? structuredClone(a.whatsapp.triggers) : blankWhatsapp().triggers }
        : { ...blankWhatsapp(), phone_field: phoneKey };
      const syncTarget = { type: 'none', url: '', ...(a.sync_target || {}) };
      const postList: PostCallIntegration[] = Array.isArray(a.post_call_integrations) && a.post_call_integrations.length
        ? structuredClone(a.post_call_integrations)
        : blankPostIntegrations(savedWa, syncTarget);
      const br = blankRules();
      const hydrateConvSide = (side: 'input' | 'output', rawSide: any): SheetConverterConfig => {
        const merged = { ...br.converters[side], ...(structuredClone(rawSide) || {}) };
        const hasCustomBuilder = !!rawSide?.builder && Object.keys(rawSide.builder).length > 0;
        const presetKind: 'saaniya' | 'pi' | 'blank' = /saaniya/.test(merged.preset || '') ? 'saaniya' : /pi_/.test(merged.preset || '') ? 'pi' : 'blank';
        const builder = hasCustomBuilder
          ? { ...blankConverterBuilder(side), ...structuredClone(rawSide.builder) }
          : (merged.mode === 'builtin' && presetKind !== 'blank' ? starterBuilderFor(side, presetKind) : blankConverterBuilder(side));
        return { ...merged, builder };
      };
      const convIn = hydrateConvSide('input', a.converters?.input);
      const convOut = hydrateConvSide('output', a.converters?.output);
      this.inputConvTab.set(convIn.mode === 'script' || convIn.mode === 'webhook' ? 'script' : 'builder');
      this.outputConvTab.set(convOut.mode === 'script' || convOut.mode === 'webhook' ? 'script' : 'builder');
      if (convIn.mode !== 'none') this.lastConvMode.input = convIn.mode;
      if (convOut.mode !== 'none') this.lastConvMode.output = convOut.mode;
      this.rules.set({
        ...br,
        retry: { ...br.retry, ...migrated },
        sync_target: syncTarget,
        lookups: structuredClone(a.lookups || []),
        tool_functions: Array.isArray(a.tool_functions) ? structuredClone(a.tool_functions) : br.tool_functions,
        code_tools: Array.isArray(a.code_tools) ? structuredClone(a.code_tools) : br.code_tools,
        webhook: a.webhook ? { ...br.webhook, ...structuredClone(a.webhook) } : br.webhook,
        mcps: Array.isArray(a.mcps) ? structuredClone(a.mcps) : br.mcps,
        pii_config: a.pii_config ? { ...br.pii_config, ...structuredClone(a.pii_config) } : br.pii_config,
        guardrails: a.guardrails ? { ...br.guardrails, ...structuredClone(a.guardrails) } : br.guardrails,
        goal_config: a.goal_config ? structuredClone(a.goal_config) : defaultGoalConfigFromOutputs(a.output_variables || []),
        engine: { ...br.engine, ...(a.engine || {}) },
        whatsapp: savedWa,
        post_call_integrations: postList,
        data_enrichment: a.data_enrichment ? { ...br.data_enrichment, ...structuredClone(a.data_enrichment) } : br.data_enrichment,
        enrichment_ids: Array.isArray(a.enrichment_ids) ? [...a.enrichment_ids] : [],
        converters: { input: convIn, output: convOut },
      });
      if (!this.selectedPostId() || !postList.some((x) => x.id === this.selectedPostId())) {
        this.selectedPostId.set(postList[0]?.id || '');
      }
      this.references.set(a.references || []);
      this.syncKbFromAgent(a);
      this.goals.set(Array.isArray(a.goals) ? structuredClone(a.goals) : []);
      this.optionalTools.set(Array.isArray(a.optional_tools) ? structuredClone(a.optional_tools) : []);
      this.toolPolicy.set({ ...blankToolPolicy(), ...(a.tool_policy || {}), tools: { ...blankToolPolicy().tools, ...((a.tool_policy || {}).tools || {}) } });
      this.outputs.set(this.withAgentGoalOutput(this.outputs(), this.goals()));
      this.doc.set(toDoc(this.sections()));
      this.saved.set(JSON.stringify(this.draft()));
      this.error.set('');
      this.loadVersions();
    } catch (e: any) { this.error.set(e.message); }
  }

  async loadVersions(): Promise<void> {
    try { this.versions.set(await this.api.agentVersions(this.key)); }
    catch { this.versions.set(null); }
  }

  async loadGenerated(): Promise<any> {
    try {
      const fresh = await this.api.agentGenerated(this.key);
      this.generated.set(fresh);
      this.generatedError.set('');
      return fresh;
    } catch (e: any) {
      this.generated.set({});
      this.generatedError.set(e.message);
      return null;
    }
  }

  /** The draft in saved form: generated blocks left exactly as generated count as empty. */
  private draft() {
    const sections = this.sections().map(sec => {
      if (!this.isGenerated(sec)) return { ...sec };
      const body = (sec.body || '').trim();
      const asGenerated = (this.generated()[sec.kind] || '').trim();
      return body && body === asGenerated ? { ...sec, body: '' } : { ...sec };
    });
    return {
      sections, inputs: this.inputs(), outputs: this.outputs(), settings: this.settings(),
      plan: this.plan(), kbName: this.kb().name, rules: this.rules(), goals: this.goals(), optionalTools: this.optionalTools(),
      toolPolicy: this.toolPolicy(),
    };
  }

  async save(): Promise<void> {
    if (this.busy()) return;
    const parts = this.changes();
    if (!parts.length) return;
    if (!this.flowOn()) { this.error.set("This agent is set to a line that is not this workspace's own. Pick one of this workspace's lines before saving."); return; }
    const d = this.draft();
    this.busy.set(true); this.error.set('');
    try {
      // Variables first, so the prompt's generated blocks are built from the new ones.
      if (parts.includes('call data')) await this.api.saveAgentInputs(this.key, d.inputs);
      const was = JSON.parse(this.saved());
      if (parts.includes('input file') || parts.includes('tools') || parts.includes('knowledge') || JSON.stringify(d.rules) !== JSON.stringify(was.rules)) {
        await this.api.updateAgent(this.key, {
          input_plan: d.plan,
          kb: { ...this.kb(), name: d.kbName },
          retry: { ...d.rules.retry, tries: (d.rules.retry.retries ?? 0) + 1 },
          sync_target: d.rules.sync_target,
          lookups: d.rules.lookups,
          tool_functions: d.rules.tool_functions,
          code_tools: d.rules.code_tools,
          webhook: d.rules.webhook,
          mcps: d.rules.mcps,
          pii_config: d.rules.pii_config,
          guardrails: d.rules.guardrails,
          goal_config: d.rules.goal_config,
          engine: d.rules.engine,
          optional_tools: d.optionalTools,
          tool_policy: d.toolPolicy,
          whatsapp: d.rules.whatsapp,
          post_call_integrations: d.rules.post_call_integrations,
          data_enrichment: d.rules.data_enrichment,
          enrichment_ids: d.rules.enrichment_ids,
          converters: d.rules.converters,
        });
      }
      if (parts.includes('answers') || parts.includes('goals')) {
        const outs = this.withAgentGoalOutput(d.outputs, d.goals);
        await this.api.saveAgentOutputs(this.key, outs);
      }
      if (parts.includes('prompt')) await this.api.saveAgentSections(this.key, d.sections);
      if (parts.includes('settings') || parts.includes('goals')) {
        const s = d.settings;
        await this.api.updateAgent(this.key, {
          label: s.label.trim() || this.agent().label, description: s.description, voice: s.voice,
          ozonetel_campaign: s.ozonetel_campaign,
          ozonetel_type: this.oznCampaigns().find(c => c.name === s.ozonetel_campaign)?.type || '',
          primary_id_key: s.primary_id_key, primary_id_label: s.primary_id_key,
          goals: d.goals,
        });
      }
      await Promise.all([this.load(), this.loadGenerated()]);
      this.say(`Draft saved (${parts.join(', ')}). Click Publish when ready to go live.`);
    } catch (e: any) {
      this.error.set(`Not saved: ${e.message}. Your changes are still here.`);
    } finally {
      this.busy.set(false);
    }
  }

  discard(): void {
    const was = JSON.parse(this.saved());
    this.sections.set(was.sections);
    this.inputs.set(was.inputs);
    this.outputs.set(was.outputs);
    this.settings.set(was.settings);
    this.plan.set(was.plan);
    if (was.kbName !== undefined) this.kb.update((k) => ({ ...k, name: was.kbName }));
    this.rules.set(was.rules);
    this.goals.set(was.goals || []);
    this.optionalTools.set(was.optionalTools || []);
    this.toolPolicy.set(was.toolPolicy || blankToolPolicy());
    this.doc.set(toDoc(was.sections));
    this.say('Changes discarded.');
  }

  // ── Agent goals ───────────────────────────────────────────────────────────
  addGoal(): void { this.goals.update((g) => [...g, '']); this.syncGoalOutput(); }
  patchGoal(i: number, text: string): void { this.goals.update((g) => g.map((x, n) => (n === i ? text : x))); this.syncGoalOutput(); }
  moveGoal(i: number, dir: number): void { this.goals.update((g) => move(g, i, i + dir)); this.syncGoalOutput(); }
  deleteGoal(i: number): void { this.goals.update((g) => g.filter((_, n) => n !== i)); this.syncGoalOutput(); }
  /** Keep a locked agent_goal enum on outputs when goals exist. */
  private withAgentGoalOutput(outputs: any[], goals: string[]): any[] {
    const cleaned = outputs.filter((o) => o.key !== 'agent_goal');
    const filled = goals.map((g) => g.trim()).filter(Boolean);
    if (!filled.length || !cleaned.length) return cleaned;
    return [...cleaned, {
      key: 'agent_goal', label: 'Agent goals', type: 'enum', required: false,
      options: filled, description: 'Whether each goal was achieved on the call (locked)',
      locked: true,
    }];
  }
  private syncGoalOutput(): void {
    this.outputs.set(this.withAgentGoalOutput(this.outputs(), this.goals()));
  }

  // ── Optional tools ────────────────────────────────────────────────────────
  toolOn(key: string): boolean { return this.optionalTools().includes(key); }
  toggleTool(key: string, on: boolean): void {
    this.optionalTools.update((list) => on ? [...new Set([...list, key])] : list.filter((k) => k !== key));
  }
  patchToolPolicy(c: Partial<ToolPolicy>): void {
    this.toolPolicy.update((p) => ({ ...p, ...c, tools: c.tools ? { ...p.tools, ...c.tools } : p.tools }));
  }
  toolPolicyOf(key: string): { timeout_s: number; wait_line: string; retry: number } {
    const p = this.toolPolicy();
    const t = p.tools[key] || {};
    return {
      timeout_s: t.timeout_s ?? p.timeout_s,
      wait_line: t.wait_line ?? p.wait_line,
      retry: t.retry ?? 0,
    };
  }
  patchToolPolicyFor(key: string, c: Partial<{ timeout_s: number; wait_line: string; retry: number }>): void {
    const cur = this.toolPolicyOf(key);
    this.toolPolicy.update((p) => ({ ...p, tools: { ...p.tools, [key]: { ...cur, ...c } } }));
  }

  /** Publish live version, then push to Clarix/destination when configured. */
  async publishAndSync(): Promise<void> {
    if (this.publishing() || this.busy()) return;
    this.publishing.set(true); this.error.set('');
    try {
      if (this.dirty()) {
        await this.save();
        if (this.error() || this.dirty()) return;
      }
      this.versions.set(await this.api.publishAgentDraft(this.key));
      const ver = this.versions()?.published;
      const dest = this.rules().sync_target?.type;
      const platformKey = dest && dest !== 'none' ? dest : (this.agent()?.synced_platform || null);
      if (platformKey) {
        await this.api.syncAgent(this.key, platformKey);
        this.agent.update((a) => ({ ...a, synced_platform: platformKey, sync_status: 'pending' }));
        const label = this.syncPlatforms().find((p) => p.platform_key === platformKey)?.label || platformKey;
        this.say(`Published v${ver}. Sending to ${label}…`);
        setTimeout(() => this.refreshAgentHeader(), 2500);
      } else {
        this.say(`Published v${ver}. Results stay in Echo — configure a destination under Post-call functions if you want external sync.`);
      }
    } catch (e: any) { this.error.set(e.message); }
    finally { this.publishing.set(false); }
  }
  /** @deprecated use publishAndSync */
  async publishDraft(): Promise<void> { return this.publishAndSync(); }

  // Prompt modes
  setMode(m: 'blocks' | 'full'): void {
    if (m === this.mode()) return;
    if (m === 'full') this.doc.set(toDoc(this.sections()));
    this.mode.set(m);
    try { localStorage.setItem('echo.promptMode', m); } catch { /* private mode */ }
  }
  private savedMode(): 'blocks' | 'full' {
    try { return localStorage.getItem('echo.promptMode') === 'full' ? 'full' : 'blocks'; } catch { return 'blocks'; }
  }
  onDocInput(text: string): void {
    this.doc.set(text);
    this.sections.set(fromDoc(text, this.sections()));
  }

  async showPreview(): Promise<void> {
    this.error.set('');
    this.selectNode('prompt');
    this.activeModal.set('prompt');
    this.setAgentPane('prompt');
    try { this.preview.set(await this.api.previewAgentPrompt(this.key, { sections: this.sections() })); }
    catch (e: any) { this.error.set(e.message); this.preview.set(null); }
  }

  async remove(): Promise<void> {
    this.busy.set(true);
    try {
      await this.api.deleteAgent(this.key);
      this.saved.set(JSON.stringify(this.draft())); // nothing left to protect
      this.router.navigate(['/agents']);
    } catch (e: any) { this.error.set(e.message); }
    finally { this.busy.set(false); this.confirmDelete.set(false); }
  }

  async clone(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const a = this.agent();
      const label = this.cloneName().trim() || `${a.label} (copy)`;
      const out = await this.api.createAgent({
        label, description: a.description || '', copy_from: this.key,
        ozonetel_campaign: a.ozonetel_campaign || '', ozonetel_type: a.ozonetel_type || '',
      });
      this.cloneConfirm.set(false);
      this.router.navigate(['/agents', out.agent.key]);
    } catch (e: any) { this.error.set(e.message); }
    finally { this.busy.set(false); }
  }

  async syncNow(): Promise<void> {
    const p = this.syncPlatforms().find((x) => x.platform_key === this.agent()?.synced_platform);
    if (!p) return;
    try {
      await this.api.syncAgent(this.key, p.platform_key);
      this.agent.update(a => ({ ...a, synced_platform: p.platform_key, sync_status: 'pending' }));
      this.say(`Sending to ${p.label}…`);
      setTimeout(() => this.refreshAgentHeader(), 2500);
    } catch (e: any) {
      this.say(/409|already/i.test(e.message) ? `Already in sync with ${p.label}.` : `Sync failed: ${e.message}`);
    }
  }
  private async refreshAgentHeader(): Promise<void> {
    try { const d = await this.api.agentDetail(this.key); this.agent.update(a => ({ ...a, ...pickSync(d.agent) })); } catch { /* keep */ }
  }

  api_templateUrl(): string { return this.api.agentTemplateUrl(this.key); }
  testCall(): void { this.router.navigate(['/console'], { queryParams: { agent: this.key } }); }
  goBack(): void { this.router.navigate(['/agents']); }

  // Section tools
  patchSection(i: number, changes: any): void { this.sections.update(s => patch(s, i, changes)); }
  moveSection(i: number, dir: number): void { this.sections.update(s => move(s, i, i + dir)); }
  deleteSection(i: number): void { this.sections.update(s => s.filter((_, idx) => idx !== i)); }
  addSection(kind: string, title: string): void {
    this.sections.update(s => [...s, { ...blankSection(), kind, title: title || '' }]);
  }
  sectionText(sec: any): string {
    const body = (sec.body || '').trim();
    if (body) return body;
    return (sec.kind === 'input' || sec.kind === 'output') ? (this.generated()[sec.kind] || '') : '';
  }

  async copySection(i: number, sec: any): Promise<void> {
    const text = this.sectionText(sec);
    if (!text) return;
    if (!(await copyText(text))) return;
    this.copied.set(i);
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(null), 1400);
  }

  async refreshSection(i: number, sec: any, overridden: boolean): Promise<void> {
    const fresh = await this.loadGenerated();
    if (!overridden || !fresh?.[sec.kind]) return;
    this.patchSection(i, { body: mergeFieldLines(sec.body || '', fresh[sec.kind]) });
  }

  // Call data and answers
  patchInput(i: number, changes: any): void { this.inputs.update(v => patch(v, i, changes)); }
  deleteInput(i: number): void { this.inputs.update(v => v.filter((_, idx) => idx !== i)); }
  addInput(): void { this.inputs.update(v => [...v, blankInput()]); }
  patchOutput(i: number, changes: any): void { this.outputs.update(v => patch(v, i, changes)); }
  setOutputKey(i: number, key: string): void { this.patchOutput(i, { key, label: key }); }
  deleteOutput(i: number): void {
    const row = this.outputs()[i];
    if (row?.locked || row?.key === 'agent_goal') return;
    this.outputs.update(v => v.filter((_, idx) => idx !== i));
  }
  addOutput(): void { this.outputs.update(v => [...v, blankOutput()]); }
  readonly SUB_TYPES = ['string', 'number', 'date', 'boolean', 'enum'];
  readonly SUB_COLS = '180px 140px 1fr 40px';
  patchSub(i: number, j: number, changes: any): void {
    this.outputs.update(v => patch(v, i, { fields: patch(v[i].fields || [], j, changes) }));
  }
  addSub(i: number): void { this.outputs.update(v => patch(v, i, { fields: [...(v[i].fields || []), { key: '', type: 'string', options: [] }] })); }
  deleteSub(i: number, j: number): void { this.outputs.update(v => patch(v, i, { fields: (v[i].fields || []).filter((_: any, k: number) => k !== j) })); }
  setSubOptions(i: number, j: number, val: string): void { this.patchSub(i, j, { options: val.split(',').map(s => s.trim()).filter(Boolean) }); }
  setOptions(i: number, val: string): void {
    this.patchOutput(i, { options: val.split(',').map(s => s.trim()).filter(Boolean) });
  }
  patchSettings(changes: Partial<Settings>): void { this.settings.update(s => ({ ...s, ...changes })); }

  isGenerated(sec: any): boolean { return sec.kind === 'input' || sec.kind === 'output'; }
  sectionValue(sec: any): string {
    return sec.body || (this.isGenerated(sec) ? (this.generated()[sec.kind] || '') : '');
  }

  // ── Input file (how rows become calls) ────────────────────────────────────
  patchPlan(c: Partial<InputPlan>): void {
    this.plan.update((p) => {
      const next = { ...p, ...c };
      if (c.mode === 'group' && !next.group_by) next.group_by = this.phoneKey();
      if (c.mode === 'group' && !next.answers_key) next.answers_key = this.listOutputs()[0]?.key || '';
      return next;
    });
    this.fileCheck.set(null);
  }
  setRole(k: string, role: 'call' | 'row'): void {
    this.plan.update((p) => {
      const rows = p.row_columns.filter((x) => x !== k);
      const calls = p.call_columns.filter((x) => x !== k);
      return role === 'row' ? { ...p, row_columns: [...rows, k], call_columns: calls } : { ...p, row_columns: rows, call_columns: [...calls, k] };
    });
  }
  /** Adds the list answer the agent fills once per row, starting with the row number. */
  addRowAnswers(): void {
    const key = this.outputs().some((v) => v.key === 'rows') ? `rows_${this.outputs().length}` : 'rows';
    this.outputs.update((v) => [...v, { key, label: 'Answer for each row', type: 'list', required: true, description: 'One entry per row on the call, covered or not',
      fields: [{ key: 'row', type: 'number', options: [] }, { key: 'status', type: 'enum', options: ['done', 'not_covered'] }] }]);
    this.patchPlan({ answers_key: key });
    this.selectNode('outputs');
  }
  async checkFile(file?: File): Promise<void> {
    if (!file) return;
    this.fileChecking.set(true); this.error.set('');
    try { this.fileCheck.set(await this.api.checkAgentFile(this.key, file, this.plan())); }
    catch (e: any) { this.error.set(e.message); }
    finally { this.fileChecking.set(false); }
  }

  // ── Calling rules, results destination, lookups ───────────────────────────
  patchRules(c: Partial<Rules>): void { this.rules.update((r) => ({ ...r, ...c })); }
  patchRetry(c: any): void { this.rules.update((r) => ({ ...r, retry: { ...r.retry, ...c } })); }
  protected readonly Math = Math;
  readonly waitModes: { key: WaitMode; label: string; hint: string }[] = [
    { key: 'static', label: 'Fixed', hint: 'Same gap before every retry' },
    { key: 'linear', label: 'Step up', hint: 'Adds one step on each retry' },
    { key: 'exponential', label: 'Doubling', hint: 'Doubles on each retry' },
  ];
  retryMode = computed<WaitMode>(() => this.rules().retry.mode || 'static');
  retryCount = computed(() => this.rules().retry.retries ?? 0);
  retryEnabled = computed(() => this.retryCount() > 0);
  lastNonZeroRetries = signal(3);
  retryError = signal('');
  /** Minutes before each retry: static 30,30,30; linear 30,60,90; exponential 30,60,120. */
  retryWaits = computed(() => {
    const r = this.rules().retry; const start = Math.max(1, r.gap_minutes || 1); const mode = r.mode || 'static';
    return Array.from({ length: Math.min(5, r.retries ?? 0) }, (_, i) => mode === 'linear' ? start * (i + 1) : mode === 'exponential' ? start * 2 ** i : start);
  });
  retryTotal = computed(() => this.retryWaits().reduce((a, b) => a + b, 0));
  fmtWait(mins: number): string {
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60), m = mins % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  retryOneLine = computed(() => {
    const waits = this.retryWaits();
    if (!waits.length) return 'Dial 1 (retries off)';
    const parts = ['Dial 1', ...waits.map((w) => `+${this.fmtWait(w)}`)];
    return `${parts.join(' → ')} (${waits.length} retr${waits.length === 1 ? 'y' : 'ies'})`;
  });
  waitModeHint = computed(() => this.waitModes.find((m) => m.key === this.retryMode())?.hint || '');
  retrySummary = computed(() => this.retryCount() ? `${this.retryCount()} retr${this.retryCount() === 1 ? 'y' : 'ies'} · ${this.waitModes.find((m) => m.key === this.retryMode())?.label.toLowerCase()}` : 'Retries off');
  retryWaitsLine = computed(() => this.retryWaits().length ? `${this.retryWaits().join(', ')} minutes · ${this.retryTotal()} in total` : 'A contact is called once.');
  toggleRetries(on: boolean): void {
    if (!on) {
      if (this.retryCount() > 0) this.lastNonZeroRetries.set(this.retryCount());
      this.setRetries(0);
    } else {
      this.setRetries(Math.max(1, this.lastNonZeroRetries() || 3));
    }
  }
  setRetries(n: number): void {
    if (n > 5) { this.retryError.set('At most 5 retries after the first call. Lower the number to save.'); this.lastNonZeroRetries.set(5); this.patchRetry({ retries: 5 }); return; }
    const val = Math.max(0, Math.floor(n || 0));
    if (val > 0) this.lastNonZeroRetries.set(val);
    this.retryError.set(''); this.patchRetry({ retries: val });
  }
  patchTarget(c: any): void {
    this.rules.update((r) => {
      const nextTarget = { ...r.sync_target, ...c };
      const nextList = (r.post_call_integrations || []).map((x) =>
        x.kind === 'system_sync' ? { ...x, enabled: Boolean(nextTarget.type && nextTarget.type !== 'none'), config: nextTarget } : x,
      );
      return { ...r, sync_target: nextTarget, post_call_integrations: nextList };
    });
  }
  patchWhatsapp(c: Partial<WhatsappConfig>): void {
    this.rules.update((r) => {
      const nextWa = { ...r.whatsapp, ...c };
      const nextList = (r.post_call_integrations || []).map((x) =>
        x.kind === 'whatsapp_kaleyra' ? { ...x, enabled: nextWa.enabled, config: nextWa } : x,
      );
      return { ...r, whatsapp: nextWa, post_call_integrations: nextList };
    });
  }
  patchWaTrigger(i: number, c: Partial<WhatsappTrigger>): void {
    this.rules.update((r) => {
      const nextWa = { ...r.whatsapp, triggers: r.whatsapp.triggers.map((t, idx) => (idx === i ? { ...t, ...c } : t)) };
      const nextList = (r.post_call_integrations || []).map((x) =>
        x.kind === 'whatsapp_kaleyra' ? { ...x, config: nextWa } : x,
      );
      return { ...r, whatsapp: nextWa, post_call_integrations: nextList };
    });
  }
  insertWaToken(token: string): void {
    const idx = this.activeWaTrigger();
    const trig = this.waActiveTriggerObj();
    if (!trig) return;
    const sep = trig.body && !/\s$/.test(trig.body) ? ' ' : '';
    this.patchWaTrigger(idx, { body: `${trig.body || ''}${sep}{{${token}}}` });
  }
  async sendWaTest(): Promise<void> {
    if (this.waTestBusy()) return;
    const trig = this.waActiveTriggerObj();
    const wa = this.rules().whatsapp;
    this.waTestBusy.set(true);
    this.waTestResult.set(null);
    try {
      const r = await this.api.testAgentWhatsapp(this.key, {
        to: this.waTestTo(),
        template_name: trig?.template_name || 'pi_dispatch_confirmation_v2',
        sid: wa.sid,
        sender_number: wa.sender_number,
        body: this.waPreviewText(),
      });
      this.waTestResult.set(r);
      this.say(`Test WhatsApp sent via Kaleyra (${r.message_id})`);
    } catch (e: any) {
      this.error.set(e.message || 'Could not send test WhatsApp');
    } finally {
      this.waTestBusy.set(false);
    }
  }
  fieldList(v: any): string { return (v?.fields || []).map((f: any) => f.key).join(', ') || 'no fields yet'; }
  // ── Voice and brain presets ───────────────────────────────────────────────
  engine = computed(() => this.rules().engine);
  readonly LANGS = [
    ['en-IN', 'English (India)'], ['hi-IN', 'Hindi'], ['hinglish', 'Hinglish'],
    ['ta-IN', 'Tamil'], ['te-IN', 'Telugu'], ['mr-IN', 'Marathi'], ['bn-IN', 'Bengali'],
    ['gu-IN', 'Gujarati'], ['kn-IN', 'Kannada'], ['en-US', 'English (US)'],
  ] as const;
  /** Cascade presets only (Balanced / Fast / …). Custom opens model pickers. */
  presets = computed(() => ((this.meta()?.engines?.presets || []) as any[]).filter((p) => p.key !== 'custom'));
  cascadePresets = computed(() => this.presets().filter((p: any) => (p.engine?.mode || 'pipeline') !== 's2s'));
  presetMetrics = computed(() => {
    const e = this.engine();
    if (e.mode === 's2s') return STS_METRICS[e.s2s] || STS_METRICS['gemini-3.8-live'];
    return this.presets().find((p: any) => p.key === e.preset)?.metrics || null;
  });
  /** Compact chips for the modal metrics strip. */
  metricsChips = computed(() => {
    const m = this.presetMetrics();
    if (!m) return [] as { key: string; value: string }[];
    return [
      { key: 'Latency', value: this.short(m.latency) },
      { key: 'Cost', value: this.perMin(m.cost) || this.short(m.cost) },
      { key: 'Voice', value: this.short(m.humanness) },
      { key: 'Intelligence', value: this.short((m as any).intelligence || '') },
      { key: 'Accuracy', value: this.short(m.accuracy) },
    ].filter((x) => x.value);
  });
  /** Visual 5-bar metrics with concise tag and tooltip explanation. */
  visualMetrics = computed(() => {
    const m = this.presetMetrics();
    if (!m) return [] as { key: string; tag: string; bars: number; tip: string }[];
    const score = (text: string, kind: string): number => {
      const s = String(text || '').toLowerCase();
      if (kind === 'speed') return /0\.[3-6]|fast|very low|sub/.test(s) ? 5 : /0\.[7-9]|low|balanced/.test(s) ? 4 : /1\.|moderate/.test(s) ? 3 : 3;
      if (kind === 'cost') return /0\.0[1-3]|low|rs\s*1|cheapest/.test(s) ? 5 : /0\.0[4-6]|rs\s*[2-3]|moderate/.test(s) ? 4 : /high|thinking/.test(s) ? 2 : 3;
      if (kind === 'voice') return /native|natural|3\.8|expressive/.test(s) ? 5 : /good|clear/.test(s) ? 4 : 3;
      if (kind === 'iq') return /thinking|stronger|frontier|high|best/.test(s) ? 5 : /flash|balanced|good/.test(s) ? 4 : 3;
      return /best|multi|high|india/.test(s) ? 5 : 4;
    };
    const latTag = String(m.latency || '').match(/[\d.–-]+\s*s/)?.[0] || this.short(m.latency).slice(0, 10);
    const costTag = this.perMin(m.cost) || (String(m.cost || '').toLowerCase().includes('high') ? '$$$' : '$$');
    return [
      { key: 'Speed', tag: latTag, bars: score(m.latency, 'speed'), tip: m.latency || 'Audio-to-audio response latency' },
      { key: 'Cost', tag: costTag, bars: score(m.cost, 'cost'), tip: m.cost || 'Estimated per-minute cost' },
      { key: 'Voice', tag: `${score(m.humanness, 'voice')}/5`, bars: score(m.humanness, 'voice'), tip: m.humanness || 'Voice naturalness & barge-in handling' },
      { key: 'IQ', tag: `${score((m as any).intelligence || '', 'iq')}/5`, bars: score((m as any).intelligence || '', 'iq'), tip: (m as any).intelligence || 'Reasoning & multi-step instruction following' },
      { key: 'Accuracy', tag: `${score(m.accuracy, 'acc')}/5`, bars: score(m.accuracy, 'acc'), tip: m.accuracy || 'Multilingual transcription & field accuracy' },
    ];
  });
  turnLabel = computed(() => (this.meta()?.engines?.turn_detectors || []).find((t: any) => t.id === this.engine().turn_detector)?.label || 'Model default');
  short(x: string): string { return String(x || '').split(/ \(|;| per call| · /)[0]; }
  perMin(cost?: string): string {
    const rs = cost?.match(/Rs\s*([\d.]+)/); if (rs) return `₹${rs[1]} / min`;
    const d = cost?.match(/\$\s*([\d.]+)/); return d ? `$${d[1]} / min` : '';
  }
  engineLine = computed(() => {
    const e = this.engine();
    const name = (kind: string, id?: string) => this.modelLabel(kind, id).split(' · ')[0].replace(/\s*\(.*?\)/g, '');
    return e.mode === 's2s' ? name('s2s', e.s2s) : [name('stt', e.stt), name('llm', e.llm), name('tts', e.tts)].join(' · ');
  });
  modeLabel = computed(() => this.engine().mode === 's2s' ? 'Speech-to-Speech' : 'Cascade');
  /** Gemini Live / Vertex S2S catalogue only. */
  stsModels = computed(() => this.models('s2s').filter((m) => STS_MODEL_RE.test(m.id) || STS_MODEL_RE.test(m.label) || /google/i.test(m.vendor)));
  pickPreset(key: string): void {
    const pr = this.presets().find((x: any) => x.key === key) || (this.meta()?.engines?.presets || []).find((x: any) => x.key === key);
    this.patchEngine({ ...(key === 'custom' ? { mode: 'pipeline' as const } : { mode: 'pipeline' as const, ...(pr?.engine || {}) }), preset: key });
    this.fixVoice();
  }
  customise(): void { this.patchEngine({ preset: 'custom', mode: 'pipeline' }); }
  setMode2(mode: 's2s' | 'pipeline'): void {
    const e = this.engine();
    if (mode === 's2s') {
      const sts = this.stsModels();
      const s2s = sts.some((m) => m.id === e.s2s) ? e.s2s : (sts[0]?.id || 'gemini-3.8-live');
      this.patchEngine({
        mode: 's2s', s2s, preset: 'custom',
        language: e.language || 'en-IN', temperature: e.temperature ?? 0.4,
      });
    } else {
      const first = (k: string) => this.models(k)[0]?.id || '';
      const bal = this.cascadePresets().find((p: any) => p.key === 'balanced');
      this.patchEngine({
        mode: 'pipeline',
        ...(bal?.engine || { stt: e.stt || first('stt'), llm: e.llm || first('llm'), tts: e.tts || first('tts') }),
        preset: bal?.key || e.preset || 'balanced',
      });
    }
    this.fixVoice();
  }
  models(kind: string): { id: string; label: string; vendor: string; voices?: string[] }[] { return this.meta()?.engines?.[kind] || []; }
  modelLabel(kind: string, id: string | undefined): string { const m = this.models(kind).find((x) => x.id === id); return m ? `${m.label} · ${m.vendor}` : id || 'Not set'; }
  engineVoices = computed(() => {
    const e = this.engine();
    if (e.mode === 's2s') return this.stsModels().find((x) => x.id === e.s2s)?.voices || [];
    return this.models('tts').find((x) => x.id === e.tts)?.voices || [];
  });
  fixVoice(): void {
    const vs = this.engineVoices();
    const cur = this.settings().voice || this.engine().voice || '';
    if (vs.length && !vs.includes(cur)) {
      this.patchSettings({ voice: vs[0] });
      this.patchEngine({ voice: vs[0] });
    }
  }
  patchBehaviour(e: any): void {
    this.patchEngine({
      fallback: e.fallback, fallback_after_ms: e.fallback_after_ms, turn: e.turn,
      stt_fallback: e.stt_fallback, tts_fallback: e.tts_fallback, turn_detector: e.turn_detector,
      temperature: e.temperature, max_tokens: e.max_tokens, speed: e.speed, language: e.language,
    });
  }
  patchEngine(c: Partial<Engine>): void { this.rules.update((r) => ({ ...r, engine: { ...r.engine, ...c } })); }

  // ── More actions menu (placed on the page so it is never cut off) ────────
  /** The two settings pop-ups: voice and model, and the rarely used advanced rules. */
  voiceOpen = signal(false);
  advOpen = signal(false);
  presetLabel = computed(() => {
    const e = this.engine();
    if (e.mode === 's2s') return 'Speech-to-Speech';
    return this.presets().find((p: any) => p.key === e.preset)?.label || (e.preset === 'custom' ? 'Custom cascade' : 'Cascade');
  });
  menuOpen = signal(false);
  menuPos = signal({ top: 0, left: 0 });
  toggleMenu(e: Event): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.menuPos.set({ top: r.bottom + 4, left: Math.max(8, Math.min(r.right - 220, window.innerWidth - 228)) });
    this.menuOpen.set(!this.menuOpen());
  }
  @HostListener('document:click') closeMenu(): void { this.menuOpen.set(false); }
  @HostListener('window:resize') onResize(): void { this.menuOpen.set(false); }
  // Do not close the more-menu on wheel: nested editors and the sidebar need to scroll.

  syncLabelName(): string { return this.syncPlatforms().find((p) => p.platform_key === this.agent()?.synced_platform)?.label || 'the destination'; }
  targetInfo = computed(() => this.syncPlatforms().find((p) => p.platform_key === this.rules().sync_target.type) || null);
  toggleRetry(k: string, on: boolean): void {
    this.rules.update((r) => ({ ...r, retry: { ...r.retry, on: on ? [...new Set([...r.retry.on, k])] : r.retry.on.filter((x) => x !== k) } }));
  }
  toggleAnswerValue(v: string, on: boolean): void {
    const cur = this.rules().retry.answer_values;
    this.patchRetry({ answer_values: on ? [...new Set([...cur, v])] : cur.filter((x) => x !== v) });
  }
  splitList(v: string): string[] { return String(v || '').split(',').map((x) => x.trim()).filter(Boolean); }
  addLookup(): void { this.rules.update((r) => ({ ...r, lookups: [...r.lookups, blankLookup()] })); }
  patchLookup(i: number, c: any): void { this.rules.update((r) => ({ ...r, lookups: patch(r.lookups, i, c) })); }
  deleteLookup(i: number): void { this.rules.update((r) => ({ ...r, lookups: r.lookups.filter((_, k) => k !== i) })); }
  toggleLookupSend(i: number, k: string, on: boolean): void {
    const cur: string[] = this.rules().lookups[i].send || [];
    this.patchLookup(i, { send: on ? [...new Set([...cur, k])] : cur.filter((x) => x !== k) });
  }
  private syncKbFromAgent(a: any): void {
    const refs = a?.references || [];
    const fallbackUsage = {
      files: refs.filter((r: any) => (r.kind || 'file') === 'file').length,
      texts: refs.filter((r: any) => r.kind === 'text').length,
      urls: refs.filter((r: any) => r.kind === 'url').length,
    };
    const nextKb = a?.kb || {
      id: `know_${String(a?.key || 'agent').slice(0, 8)}a3a`,
      name: String(a?.label || a?.key || 'Knowledge base').replace(/\s*-\s*/, ' · ').slice(0, 44),
      status: 'ready',
      usage_30d: fallbackUsage,
    };
    this.kb.set({
      id: nextKb.id || `know_${String(this.key || 'agent').slice(0, 8)}a3a`,
      name: nextKb.name || 'Knowledge base',
      status: nextKb.status || 'ready',
      usage_30d: { ...fallbackUsage, ...(nextKb.usage_30d || {}) },
    });
  }
  patchKbName(name: string): void {
    this.kb.update((k) => ({ ...k, name }));
  }
  async copyKbId(): Promise<void> {
    const id = this.kb().id;
    if (!id) return;
    if (!(await copyText(id))) return;
    this.kbCopied.set(true);
    clearTimeout(this.kbCopyTimer);
    this.kbCopyTimer = setTimeout(() => this.kbCopied.set(false), 1500);
    this.say('Knowledge base ID copied.');
  }
  triggerKbIndexing(): void {
    this.kbIndexing.set(true);
    clearTimeout(this.kbIndexTimer);
    this.kbIndexTimer = setTimeout(() => this.kbIndexing.set(false), 1400);
  }
  openKbAdd(mode: 'text' | 'url'): void {
    this.kbEditingId.set(null);
    this.kbAddMode.set(mode);
    if (mode === 'text') {
      this.kbTextName.set('');
      this.kbTextContent.set('');
    } else {
      this.kbUrlValue.set('');
      this.kbUrlName.set('');
      this.kbUrlRefresh.set(true);
    }
  }
  closeKbForm(): void {
    this.kbAddMode.set(null);
    this.kbEditingId.set(null);
  }
  startEditKbItem(r: any): void {
    if (!r?.id) return;
    this.kbEditingId.set(r.id);
    if (r.kind === 'url') {
      this.kbAddMode.set('url');
      this.kbUrlValue.set(r.url || '');
      this.kbUrlName.set(r.name || '');
      this.kbUrlRefresh.set(!!r.auto_refresh);
    } else {
      this.kbAddMode.set('text');
      this.kbTextName.set(r.name || '');
      this.kbTextContent.set(r.content || '');
    }
  }
  async saveKbText(): Promise<void> {
    const name = this.kbTextName().trim();
    const content = this.kbTextContent().trim();
    if (!name || !content) { this.error.set('Enter both a title and text content for the snippet.'); return; }
    this.kbBusy.set(true); this.error.set('');
    try {
      const editId = this.kbEditingId();
      const res = editId
        ? await this.api.updateAgentReference(this.key, editId, { name, content })
        : await this.api.addAgentReferenceSource(this.key, { kind: 'text', name, content, scope: this.refScope() });
      this.references.set(res.agent.references || []);
      this.syncKbFromAgent(res.agent);
      this.closeKbForm();
      this.triggerKbIndexing();
      this.say(editId ? `Updated snippet "${name}".` : `Added snippet "${name}".`);
    } catch (e: any) { this.error.set(e.message || 'Could not save snippet'); }
    finally { this.kbBusy.set(false); }
  }
  async saveKbUrl(): Promise<void> {
    const url = this.kbUrlValue().trim();
    const name = this.kbUrlName().trim() || url;
    if (!/^https?:\/\/\S+/i.test(url)) { this.error.set('Enter a valid http:// or https:// URL.'); return; }
    this.kbBusy.set(true); this.error.set('');
    try {
      const editId = this.kbEditingId();
      const res = editId
        ? await this.api.updateAgentReference(this.key, editId, { url, name, auto_refresh: this.kbUrlRefresh() })
        : await this.api.addAgentReferenceSource(this.key, { kind: 'url', url, name, auto_refresh: this.kbUrlRefresh(), scope: this.refScope() });
      this.references.set(res.agent.references || []);
      this.syncKbFromAgent(res.agent);
      this.closeKbForm();
      this.triggerKbIndexing();
      this.say(editId ? `Updated URL source.` : `Crawling URL source.`);
    } catch (e: any) { this.error.set(e.message || 'Could not save URL source'); }
    finally { this.kbBusy.set(false); }
  }
  async refreshKbUrl(r: any): Promise<void> {
    if (!r?.id) return;
    this.error.set('');
    try {
      const res = await this.api.updateAgentReference(this.key, r.id, { auto_refresh: r.auto_refresh });
      this.references.set(res.agent.references || []);
      this.syncKbFromAgent(res.agent);
      this.triggerKbIndexing();
      this.say(`Re-crawling ${r.name || r.url}…`);
    } catch (e: any) { this.error.set(e.message || 'Could not refresh URL'); }
  }
  async addReference(file?: File): Promise<void> {
    if (!file) return;
    try {
      const r = await this.api.addAgentReference(this.key, file, this.refScope());
      this.references.set(r.agent.references || []);
      this.syncKbFromAgent(r.agent);
      this.triggerKbIndexing();
      this.say(`${file.name} added. The agent can search it on calls.`);
    }
    catch (e: any) { this.error.set(e.message); }
  }
  async removeReference(id: string): Promise<void> {
    try {
      const r = await this.api.removeAgentReference(this.key, id);
      this.references.set(r.agent.references || []);
      this.syncKbFromAgent(r.agent);
    }
    catch (e: any) { this.error.set(e.message); }
  }
  saveAgentPii(categories: string[]): void {
    this.patchRules({ pii_config: { inherit: false, categories } });
    this.safetyModal.set(null);
  }
  resetAgentPii(): void {
    this.patchRules({ pii_config: { inherit: true, categories: [...DEFAULT_PII_CATEGORIES] } });
  }
  saveAgentGuardrails(cfg: GuardrailsConfig): void {
    this.patchRules({ guardrails: { inherit: false, input: cfg.input, output: cfg.output } });
    this.safetyModal.set(null);
  }
  resetAgentGuardrails(): void {
    this.patchRules({ guardrails: { inherit: true, input: [...DEFAULT_GUARDRAILS.input], output: [...DEFAULT_GUARDRAILS.output] } });
  }
  saveGoalConfig(cfg: GoalConfig): void {
    this.patchRules({ goal_config: structuredClone(cfg) });
    this.goalsOpen.set(false);
    this.say('Goal rules updated — click Save to apply live.');
  }


  private say(msg: string): void {
    this.toast.set(msg);
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast.set(''), 3200);
  }
}

function pickSync(a: any) {
  return { synced_platform: a.synced_platform, sync_status: a.sync_status, sync_last_error: a.sync_last_error, synced_at: a.synced_at, updated_at: a.updated_at };
}
