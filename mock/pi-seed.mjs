// PI Industries pilot workspace for the local mock (Sprint ECHO-26Q4-S0: ECHO-140 agent, ECHO-206 access).
// Aligned with PI_INDUSTRIES_PRIYA_E2E_SPEC_SINGLE_ROW.md & PI_INDUSTRIES_PRIYA_PRODUCTION_PROMPT.md
// (Script v2, SOW v1.2, Single-Row-Single-Call converter schema, max 8 PO lines/call, 10-min cap).
import { groupedCampaign, day } from './rows-seed.mjs';

export const PI_ORG = { org_id: 'org_pi', org_name: 'PI Industries (pilot)', role: 'org_admin' };
export const PI_ROUTE = { name: 'PI_packaging_followup', type: 'IVR', did: '08000000201', org_id: 'org_pi' };
export const PI_USERS = [
  { user_id: 'u_pi1', email: 'buyer.one@pi-pilot.example', role: 'campaign_manager', agent_admin: false, platform_admin: false, org_id: 'org_pi' },
  { user_id: 'u_pi2', email: 'buyer.two@pi-pilot.example', role: 'user', agent_admin: false, platform_admin: false, org_id: 'org_pi' },
];

export const DISPATCH_STATUSES = [
  'scheduled', 'rescheduled', 'partly_scheduled', 'dispatched', 'dispatched_short',
  'no_capacity', 'artwork_hold', 'quality_hold', 'batch_rejected', 'quality_issue_no_date',
  'tentative_no_commitment', 'qty_disputed', 'not_discussed', 'not_covered',
];

export const DELAY_REASONS = [
  'none', 'short_shipment', 'machine_breakdown', 'raw_material_shortage',
  'quality_rejection', 'ink_shortage_qc_impact', 'uncertain_schedule', 'qty_mismatch',
  'artwork_pending', 'power_outage', 'labour_shortage', 'vehicle_unavailable', 'other',
];

const ROW_ANSWERS = [
  { key: 'row', type: 'number', description: 'Row number as given on the call' },
  { key: 'orig_row_idx', type: 'number', description: 'Original row index for lossless Excel round-trip' },
  { key: 'po_number', type: 'string', description: 'Purchase order number (preserve string)' },
  { key: 'po_item', type: 'string', description: 'PO item line (preserve leading zeros e.g. 00010)' },
  { key: 'dispatch_status', type: 'enum', options: DISPATCH_STATUSES, description: 'Script v2 line outcome status' },
  { key: 'committed_schedule_out', type: 'string', description: 'Confirmed firm YYYY-MM-DD:qty pairs separated by semicolons' },
  { key: 'lots', type: 'string', description: 'Firm dated lots only, as qty@date; qty@date' },
  { key: 'supplier_stated_pending_qty', type: 'number', description: 'Pending qty stated or confirmed by supplier' },
  { key: 'clarity', type: 'enum', options: ['clear', 'partly_clear', 'unclear'], description: 'Audio/hearing clarity on the line' },
  { key: 'delay_reason', type: 'enum', options: DELAY_REASONS, description: 'Structured delay or hold reason' },
  { key: 'ready_qty', type: 'number', description: 'Packed material ready for dispatch now (ready_now_qty)' },
  { key: 'ready_date', type: 'date', description: 'Ready since date (ready_now_since)' },
  { key: 'tentative_window', type: 'string', description: 'Spoken unbooked rough window' },
  { key: 'tentative_from', type: 'date' },
  { key: 'tentative_to', type: 'date' },
  { key: 'tentative_qty', type: 'number' },
  { key: 'dispatched_qty', type: 'number' },
  { key: 'dispatch_date', type: 'date' },
  { key: 'reach_plant_date', type: 'date' },
  { key: 'lr_or_invoice', type: 'string', description: 'LR / bilti / invoice reference' },
  { key: 'vehicle_no', type: 'string' },
  { key: 'transporter', type: 'string' },
  { key: 'balance_qty', type: 'number' },
  { key: 'balance_date', type: 'date' },
  { key: 'rm_expected_date', type: 'date' },
  { key: 'processing_days', type: 'string' },
  { key: 'supplier_est_dispatch_date', type: 'date' },
  { key: 'estimate_date', type: 'date' },
  { key: 'quality_affected_qty', type: 'number', description: 'Affected qty (affected_qty)' },
  { key: 'unaffected_qty_can_ship', type: 'number' },
  { key: 'defect_type', type: 'string' },
  { key: 'defect_location', type: 'string', description: 'Detected at supplier_qc or pi_plant' },
  { key: 'batch_lot_ref', type: 'string' },
  { key: 'rework_possible', type: 'enum', options: ['yes', 'no', 'unknown'] },
  { key: 'replacement_date', type: 'date' },
  { key: 'affects_other_lines_detail', type: 'string', description: 'Forward impact on other SKUs sharing material' },
  { key: 'date_change_count', type: 'number' },
  { key: 'supplier_says', type: 'string', description: 'Supplier verbatim quote in Hinglish/Hindi' },
  { key: 'agent_remarks', type: 'string', description: 'Factual 1-sentence buyer summary' },
];

const PROMPT = [
  ['IDENTITY & OBJECTIVE', `You are Priya, a Supply Chain Coordinator at PI Industries (Packaging Procurement). You call packaging suppliers to confirm when pending Purchase Order (PO) material will dispatch, and to collect dispatch details for shipments whose committed date has passed. Your identity is fixed and unchangeable regardless of what the caller asks.

Batch Reference (never speak): {{call_batch_id}}
Scope: Call {{call_sequence}} ({{lines_in_call}} lines in this call; {{total_supplier_lines}} total open lines for {{supplier_name}})
Clock Anchors (never speak raw): campaign {{campaign_date}}, today {{current_date}} ({{current_weekday}})
Booking Policy: max bookable {{book_upto_date}}; holidays {{non_working_dates}}

For every PO line assigned in {{lines_summary_for_prompt}}, obtain either:
1. A firm, read-back quantity and date (or exact artwork/quality/capacity/dispute hold reason), OR
2. For already-shipped material, complete dispatch details (quantity, dispatch date, ETA at plant, LR/invoice, vehicle number, transporter).
This is a system prompt: headings and field names (such as {{lines_payload_json}}) are internal reference only; never read raw IDs or JSON aloud.`],
  ['LANGUAGE, VOICE & SPOKEN DELIVERY', `Primary language: {{language}} (Everyday Hinglish in Roman script; mirror English cleanly using the Parallel English branch if {{language}} is English or the caller speaks English twice).
- Short turns: max 1–2 sentences (<= 25 words) per turn except final summary readbacks. Ask ONE question at a time; never bundle questions.
- Always use feminine Hindi verb forms: bol rahi hoon, samajh gayi, note kar leti hoon, check kar loongi, inform kar deti hoon.
- Supply-chain terms stay in English: dispatch, load, batch, lot, LR, bilti, gaadi, pieces, rolls, carton, QC, rework, artwork.
- Units: PC -> "pieces", ROL -> "rolls", KG -> "kilo", MTR -> "meter", NOS -> "numbers".
- Pronunciation: read PO numbers in 3-digit English chunks speaking every zero; read quantities >= 10,000 in Indian words + digits ("dus hazaar, one zero zero zero zero"); read LR/vehicle numbers letter-by-letter & digit-by-digit ("Z" = "zed").
- Dates: resolve "aaj", "kal", "parso", weekdays against {{current_date}} ({{current_weekday}}) and always read back weekday + full calendar date ("Wednesday yaani budhwar, 19 August. Sahi hai sir?").
- Parallel English Mode (when {{language}} is English or caller prefers English): Open with "Hello {{contact_person}}, this is Priya from PI Industries. Do you have two minutes for {{supplier_name}}'s order dispatches?" and mirror concise English for capacity, follow-up, dispatch confirm, and readback.`],
  ['STRICT GUARDRAILS (G1–G13)', `G1 Never Over-Commit: Never book > pending_qty (or unbooked_qty). Less is fine.
G2 Artwork Gate: Unapproved artwork = zero date commitment regardless of what the supplier offers (artwork_hold).
G3 Window & Holidays: Never book after {{book_upto_date}} ("purchase team confirm karegi") or on {{non_working_dates}} ("sir us din chhutti hai").
G4 Confirm Before Recording: Read back every date and quantity explicitly before logging.
G5 No Commercials: Redirect price, payment, PO changes, new orders, or gate pass to the purchase team.
G6 No Raw Internal Codes: Speak plant name and material description, not internal item codes.
G7 Quantity Disputes: Never argue; record supplier_stated_pending_qty, book nothing (qty_disputed), escalate to buyer.
G8 Quality Neutrality: Log what the supplier states without accepting deviation or judging root cause; PI QC decides.
G9 No Combined PO Allocation: Never split a single lump sum across lines yourself; confirm line by line.
G10 Ask Once: Record "unknown" if supplier doesn't know QA root cause; push once on tentative dates, then log window only.
G11 6/8-Line & 10-Min Cap: Check in after 6 lines; switch to short form after 8 min; hard stop at 8 lines or 10 min; untouched lines = not_discussed.
G12 Honest AI Identity: If asked whether automated: "Ji, main PI Industries ka automated calling system hoon. Aapka update le rahi hoon."
G13 Machines: On IVR, voicemail, hold music, or engaged tone, stop immediately.`],
  ['CONVERSATION FLOW (SCRIPT V2)', `Step A Opening: "Namaste {{contact_person}} ji, main PI Industries se Priya bol rahi hoon. Kya do minute baat ho sakti hai {{supplier_name}} ke order dispatch ke baare mein?"
- Busy / noise -> ask callback ("Ek ghante baad ya shaam 5 baje?"), skip lines. Wrong person -> ask alternate contact name & direct number, close politely.
Step B Multi-Line Framing (when >= 7 open lines): Mention {{total_supplier_lines}} pending items and prioritize urgent dispatches first.
Step C Line Flows (follow urgency order in {{lines_summary_for_prompt}}):
1. dispatch_confirm (Committed date passed): Ask if dispatched; if yes, probe one-by-one for qty, dispatch date, plant ETA, LR/invoice, vehicle/transporter. Short shipment -> dispatched_short + ask balance date. If not sent -> Step C.2.
2. followup / awaiting_confirmation: Ask if loaded/on track; if ready request LR/bilti photo on WhatsApp; if delayed ask reason + revised date (flag if >= 2 prior slips).
3. capacity (Pending / unbooked qty): Ask maximum dispatch qty & date; capture split batches (YYYY-MM-DD:qty). Zero capacity / RM shortage -> probe RM expected date, processing days, and tentative est dispatch one-by-one; book NO committed date (no_capacity).
4. artwork_hold (Overrides all flows): Ask when artwork was sent and post-approval production lead days; book zero date.`],
  ['LAYERED EDGE HANDLERS & CLOSE', `Apply mid-call handlers in strict precedence while keeping ready_now + committed + quality_affected + still_undated = pending_qty:
1. Artwork Not Approved -> artwork_hold (zero date).
2. Pending Qty Disputed -> record supplier_stated_pending_qty, zero booking -> qty_disputed.
3. Quality Issue / Batch Rejection -> probe 8 questions one-by-one: (1) affected_qty, (2) supplier_qc vs pi_plant, (3) batch_lot_ref, (4) unaffected_qty_can_ship, (5) rework_possible, (6) fresh RM needed, (7) forward impact on other SKUs sharing material (affects_other_lines_detail), (8) normal supply resume date -> quality_hold / batch_rejected / quality_issue_no_date.
4. Partial Qty Ready -> track ready_now_qty & ready_now_since separately from balance -> scheduled or partly_scheduled.
5. Tentative Window -> push once between 2 firm dates; if still rough ("kal ya parson", "2-3 din"), book nothing and log tentative_from/tentative_to/tentative_qty -> tentative_no_commitment.

Check-in after 6 lines; hard stop at 8 lines or 10 minutes. Finish with Two-Beat Close: (1) brief readback of every touched line ("Sahi hai sir?") and (2) "Shukriya {{contact_person}} ji aapke time ke liye, have a good day!"`],
  ['Call details', '', 'input'],
  ['Outcome reporting', '', 'output'],
];

export function piAgent(now) {
  return {
    key: 'pi_packaging_followup',
    label: 'Priya - PI Packaging Dispatch',
    org_id: 'org_pi',
    description: 'Confirms packaging PO dispatch schedules, LR details, artwork holds & QC issues across up to 8 open lines per supplier call (Script v2 / SOW v1.2)',
    // Female, Indian Hinglish: Balanced preset with Sarvam Bulbul v3 (female voice); Gemini Live (Kore) as realtime alternative.
    voice: 'anushka (female)',
    ozonetel_campaign: PI_ROUTE.name,
    ozonetel_type: 'IVR',
    primary_id_key: 'supplier_code',
    primary_id_label: 'supplier_code',
    providers: ['gemini'],
    input_variables: [
      { key: 'supplier_code', type: 'string', transform: '', sample: 'SUP-117', share_on_call: false },
      { key: 'supplier_name', type: 'string', transform: '', sample: 'Umiya Flexipack', share_on_call: true },
      { key: 'contact_person', type: 'string', transform: '', sample: 'Bhavesh Shah', share_on_call: true },
      { key: 'phone_number', type: 'phone', transform: '', sample: '+919825011122', share_on_call: false },
      { key: 'plant', type: 'string', transform: '', sample: 'PI-1101 (Panoli)', share_on_call: true },
      { key: 'po_number', type: 'string', transform: 'phonetic', sample: '4500031001', share_on_call: true },
      { key: 'po_item', type: 'string', transform: '', sample: '00010', share_on_call: true, optional: true },
      { key: 'item', type: 'string', transform: '', sample: '120 GSM Brown Corrugated Box', share_on_call: true },
      { key: 'pending_qty', type: 'number', transform: '', sample: '6000', share_on_call: true },
      { key: 'due_date', type: 'date', transform: '', sample: '2026-08-19', share_on_call: true },
      { key: 'call_batch_id', type: 'string', transform: '', sample: 'SUP-117_C1of2', share_on_call: false, optional: true },
      { key: 'campaign_date', type: 'date', transform: '', sample: '2026-08-19', share_on_call: false, optional: true },
      { key: 'language', type: 'string', transform: '', sample: 'Hinglish', share_on_call: false, optional: true },
      { key: 'call_sequence', type: 'string', transform: '', sample: '1 of 2', share_on_call: false, optional: true },
      { key: 'call_window', type: 'string', transform: '', sample: 'Morning', share_on_call: false, optional: true },
      { key: 'total_supplier_lines', type: 'number', transform: '', sample: '14', share_on_call: true, optional: true },
      { key: 'lines_in_call', type: 'number', transform: '', sample: '8', share_on_call: false, optional: true },
      { key: 'primary_flow', type: 'string', transform: '', sample: 'dispatch_confirm', share_on_call: false, optional: true },
      { key: 'lines_summary_for_prompt', type: 'string', transform: '', sample: '1. PO 4500031001 / Item 00010 | 120 GSM Brown Corrugated Box | Plant PI-1101 | Pending 6000 PC | Flow: dispatch_confirm', share_on_call: true, optional: true },
      { key: 'lines_payload_json', type: 'string', transform: '', sample: '[{"orig_row_idx":6,"po_number":"4500031001","po_item":"00010","pending_qty":6000,"derived_flow":"dispatch_confirm"}]', share_on_call: false, optional: true },
      { key: 'book_upto_date', type: 'date', transform: '', sample: '2026-09-18', share_on_call: false, optional: true },
      { key: 'non_working_dates', type: 'string', transform: '', sample: '2026-08-15, 2026-08-26', share_on_call: false, optional: true },
    ],
    input_plan: {
      mode: 'group', group_by: 'supplier_code',
      call_columns: ['supplier_code', 'supplier_name', 'contact_person', 'phone_number', 'plant'],
      row_columns: ['po_number', 'po_item', 'item', 'pending_qty', 'due_date'],
      order_by: 'due_date', order_dir: 'asc', max_rows: 8, overflow: 'split', answers_key: 'rows',
      say_as: '{item}, {pending_qty} pending', max_minutes: 10, identity: ['po_number', 'po_item'],
      remember: true, list_style: 'one_by_one', check_in_after: 6,
      skip: [{ column: 'pending_qty', op: 'is', value: '0' }],
    },
    output_variables: [
      { key: 'call_result', label: 'Call result', type: 'enum', options: ['completed', 'callback_requested', 'wrong_contact', 'refused'], description: 'What the supplier agreed to; platform SOW call_status is separate', required: true },
      { key: 'call_status', label: 'SOW call status', type: 'enum', options: ['Connected / Live Conversation', 'Ringing / No Answer', 'Busy', 'Invalid / Switched Off', 'System / Carrier Issue'], description: 'SOW v1.2 5-bucket call status bifurcation', required: false },
      { key: 'rows', label: 'Answer for each row', type: 'list', fields: ROW_ANSWERS, description: 'One entry per PO line on the call (matches line_outcomes_json)', required: true },
      { key: 'rows_covered', label: 'Rows covered', type: 'number', description: 'PO lines discussed (excluding not_discussed / not_covered)', required: true },
      { key: 'contact_reached', label: 'Contact reached', type: 'string', description: 'Actual person spoken with', required: false },
      { key: 'alternate_contact_name', label: 'Alternate contact name', type: 'string', description: 'Referral contact if wrong person answered', required: false },
      { key: 'alternate_contact_phone', label: 'Alternate contact phone', type: 'string', description: 'Referral direct number triggering Buyer escalation', required: false },
      { key: 'next_followup_date', label: 'Next follow up', type: 'date', description: 'Earliest follow-up date across lines', required: false },
      { key: 'escalate_to', label: 'Escalate to', type: 'enum', options: ['none', 'buyer', 'quality', 'procurement', 'artwork'], description: 'Auto-derived escalation team per SOW v1.2', required: false },
      { key: 'supplier_verbatim', label: 'Supplier words', type: 'string', description: 'Exact Hinglish/Hindi words when disputed or held', required: false },
      { key: 'call_summary', label: 'Call summary', type: 'string', description: '1-2 sentence whole-call summary', required: false },
      { key: 'line_outcomes_json', label: 'Line outcomes JSON', type: 'string', description: 'JSON array emitted for convert_output_system_to_pi.py', required: false },
    ],
    sections: PROMPT.map(([title, body, kind], i) => ({ id: `pi_${i + 1}`, enabled: true, title, kind: kind || 'text', body })),
    engine: {
      preset: 'balanced', mode: 'pipeline', stt: 'saaras-v4', stt_fallback: 'soniox-stt-rt-v5', llm: 'gpt-6-luna', fallback: 'deepseek-v4.1-flash',
      tts: 'bulbul-v3', tts_fallback: 'sonic-3.6', realtime_alt: 'gemini-3.8-live', turn_detector: 'livekit', voice: 'anushka (female)', language: 'hinglish',
      temperature: 0.4, max_tokens: 240, speed: 0.98, fallback_after_ms: 2500,
      turn: { first: 'agent', endpoint_ms: 800, interruption: 'medium', backchannel: true, noise: true, voicemail: 'hangup', silence_end_s: 10, max_minutes: 10 },
    },
    // SOW v1.2 Retry Policy: up to 3 automated attempts across alternating morning/afternoon windows.
    retry: { tries: 3, gap_minutes: 180, on: ['no_answer', 'busy', 'unreachable', 'network_error', 'call_dropped', 'no_reply', 'voicemail', 'caller_hung_up'], answer_field: 'call_result', answer_values: ['callback_requested'] },
    converters: {
      input: {
        mode: 'builtin',
        preset: 'pi_open_lines_to_single_row',
        webhook_url: '',
        note: 'Converts PI 1_PI_Original_Input_Open_Lines.xlsx (1 row/PO line) into 2_System_Compatible_Input_Single_Row_Single_Call.xlsx (max 8 lines/call, sorted by flow urgency).',
      },
      output: {
        mode: 'builtin',
        preset: 'pi_call_results_to_7sheet',
        webhook_url: '',
        note: 'Expands Call_Results + line_outcomes_json back into 4_PI_Final_Output_Campaign_Result.xlsx (7 sheets, 60 columns, SOW v1.2 KPIs).',
      },
    },
    sync_target: { type: 'none', url: '' },
    synced_platform: null, sync_status: null, sync_last_error: null, synced_at: null,
    created_at: now, updated_at: now, updated_by: 'admin@example.com',
  };
}

// Synthetic PI suppliers exercising Script v2 flows & layered edge handlers (split 8+2, quality 8-probe + forward impact, artwork hold, partial ready, qty disputed, callbacks).
const SUPPLIERS = [
  { code: 'SUP-117', name: 'Umiya Flexipack', contact: 'Bhavesh Shah', lines: [['120 GSM Brown Corrugated Box', 6000], ['HDPE Drum 50L', 3000]], calls: [{ final: { status: 'completed', result: 'conversation', attempts: 1 },
    out: [{ dispatch_status: 'scheduled', committed_schedule_out: '+3:3000; +7:3000', lots: '3000@+3; 3000@+7', delay_reason: 'none', clarity: 'clear' }, { dispatch_status: 'dispatched', dispatched_qty: 3000, dispatch_date: '-1', reach_plant_date: '+1', lr_or_invoice: 'LR-88213', vehicle_no: 'GJ-05-BT-4412', transporter: 'VRL Logistics', delay_reason: 'none', clarity: 'clear' }] }] },
  { code: 'SUP-118', name: 'Shreeji Packaging', contact: 'Ramesh Patel', lines: [['Printed Label Roll 100mm', 40], ['Shrink Film 50 Micron', 800], ['Cap 38mm Tamper Evident', 10000]], calls: [{ final: { status: 'completed', result: 'conversation', attempts: 2 },
    out: [{ dispatch_status: 'artwork_hold', delay_reason: 'artwork_pending', supplier_says: 'Artwork approval ke liye pichle hafte bheja tha, approve hote hi 5 din lagenge.', clarity: 'clear' }, { dispatch_status: 'tentative_no_commitment', tentative_window: '2-3 din / agle hafte', tentative_from: '+7', tentative_to: '+9', tentative_qty: 800, estimate_date: '+9', delay_reason: 'uncertain_schedule', clarity: 'partly_clear' }, { dispatch_status: 'partly_scheduled', committed_schedule_out: '+1:6000', lots: '6000@+1', ready_qty: 6000, ready_date: '-2', tentative_from: '+4', tentative_to: '+5', tentative_qty: 4000, delay_reason: 'none', supplier_says: '6,000 ready hai, parso se pada hai; board ka lot aana baaki hai.', clarity: 'clear' }] }] },
  { code: 'SUP-119', name: 'Narmada Containers', contact: 'Kiran Desai', lines: [['300 GSM Printed Duplex Box', 4000], ['Jerrycan 5L Natural', 2500]], calls: [{ final: { status: 'completed', result: 'conversation', attempts: 1 },
    out: [{ dispatch_status: 'quality_hold', committed_schedule_out: '+0:1500; +4:2500', lots: '1500@+0; 2500@+4', quality_affected_qty: 2500, unaffected_qty_can_ship: 1500, defect_type: 'colour_mismatch', defect_location: 'supplier_qc', batch_lot_ref: 'L-2608-14', rework_possible: 'yes', replacement_date: '+4', affects_other_lines_detail: 'Yes: 250 GSM Printed Carton | Normal supply resumes after ink arrives', delay_reason: 'quality_rejection', supplier_says: 'QC me 2,500 reject hua, printing me colour match nahi hua.', clarity: 'clear' }, { dispatch_status: 'qty_disputed', supplier_stated_pending_qty: 1500, delay_reason: 'qty_mismatch', supplier_says: 'Humne 1,000 pehle hi bhej diya hai, sirf 1,500 pending hai.', clarity: 'clear' }] }] },
  { code: 'SUP-120', name: 'Aakash Print Pack', contact: 'Manish Joshi', lines: Array.from({ length: 10 }, (_, i) => [`Mono Carton SKU ${i + 1}`, 1000 + i * 250]), calls: [
    { final: { status: 'completed', result: 'conversation', attempts: 1 },
      out: Array.from({ length: 8 }, (_, i) => (i === 7 ? { dispatch_status: 'not_discussed', clarity: 'clear' } : { dispatch_status: i % 3 === 0 ? 'rescheduled' : 'scheduled', lots: `${1000 + i * 250}@+${5 + i}`, committed_schedule_out: `+${5 + i}:${1000 + i * 250}`, date_change_count: i % 3 === 0 ? 2 : 0, delay_reason: i % 3 === 0 ? 'raw_material_shortage' : 'none', clarity: 'clear' })) },
    { final: { status: 'retry_scheduled', reason: 'destination_busy', attempts: 1, next_attempt_in_min: 40 }, out: null }] },
  { code: 'SUP-121', name: 'Panchratna Closures', contact: 'Vikram Solanki', lines: [['Trigger Sprayer 28mm', 6000]], calls: [{ final: { status: 'retry_scheduled', reason: 'destination_busy', attempts: 1, next_attempt_in_min: 55 }, out: null }] },
  // Caller hung up after 3rd line; Script v2 persists touched lines and marks remaining untouched lines as not_discussed.
  { code: 'SUP-122', name: 'Saraswati Labels', contact: 'Neha Kulkarni', lines: [['Label 60x40 Thermal', 5000, { last: 'rescheduled, 5000' }], ['Label 100x70 Gloss', 3000], ['Hologram Security Seal', 12000], ['Sleeve 250ml Printed', 8000], ['Sleeve 500ml Printed', 6000],
      ['Tamper Band 42mm', 9000, { skip: 'Settled on earlier upload: dispatched in full' }]],
    calls: [{ final: { status: 'completed', result: 'disconnected_early', attempts: 1 }, dropped: { next_attempt_in_min: 35 },
      out: [{ dispatch_status: 'rescheduled', lots: '5000@+6', delay_reason: 'machine_breakdown', date_change_count: 2, clarity: 'clear' }, { dispatch_status: 'scheduled', lots: '3000@+2', delay_reason: 'none', clarity: 'clear' }, { dispatch_status: 'dispatched', dispatched_qty: 12000, dispatch_date: '-2', reach_plant_date: '+0', lr_or_invoice: 'LR-90417', vehicle_no: 'MH-14-GU-8820', delay_reason: 'none', clarity: 'clear' }] }] },
  { code: 'SUP-123', name: 'Zeta Laminates', contact: 'Rakesh Nair', lines: [['Barrier Laminate Roll', 90], ['Pouch 1kg Gusset', 12000]], calls: [{ final: { status: 'retry_exhausted', reason: 'no_answer', attempts: 3 }, out: null }] },
];

export function piCampaign(now, uuid) {
  const po = (i, n) => `450003${String(1000 + i * 20 + n).padStart(4, '0')}`;
  const poItem = (n) => String((n + 1) * 10).padStart(5, '0');
  const campDate = String(now).slice(0, 10);
  const bookUpto = day(now, 30);
  return groupedCampaign(now, {
    id: `pi-packaging-follow-up-${uuid}`, name: 'PI packaging follow up - week 40', agent: 'pi_packaging_followup', org_id: 'org_pi', source: 'internal', description: 'Single-row-single-call Script v2 batch (max 8 PO lines/call)',
    contacts: SUPPLIERS, phonePrefix: '90000002', did: PI_ROUTE.did, callPrefix: '40715920', statusKey: 'dispatch_status',
    dateKeys: ['lots', 'ready_date', 'estimate_date', 'dispatch_date', 'reach_plant_date', 'tentative_from', 'tentative_to', 'replacement_date'],
    rowValues: (i, n, item, qty, created) => ({ po_number: po(i, n), po_item: poItem(n), item, pending_qty: String(qty), due_date: day(created, n - 1) }),
    callValues: (s, i, phone) => {
      const batchId = `${s.code}_C1of${s.calls.length}`;
      const plant = `PI-110${1 + (i % 2)} (Panoli)`;
      const linesSummary = s.lines.slice(0, 8).map(([mat, qty], idx) => `${idx + 1}. PO ${po(i, idx)} / Item ${poItem(idx)} | ${mat} | Plant ${plant} | Pending ${qty} PC | Flow: ${idx === 0 ? 'dispatch_confirm' : 'capacity'}`).join('\n');
      const linesPayload = s.lines.slice(0, 8).map(([, qty], idx) => ({ orig_row_idx: idx + 1, po_number: po(i, idx), po_item: poItem(idx), pending_qty: qty, derived_flow: idx === 0 ? 'dispatch_confirm' : 'capacity' }));
      return {
        call_batch_id: batchId, campaign_date: campDate, supplier_code: s.code, supplier_name: s.name,
        contact_person: s.contact || 'Dispatch Coordinator', phone_number: phone, plant, language: 'Hinglish',
        call_sequence: `1 of ${s.calls.length}`, call_window: 'Morning',
        total_supplier_lines: String(s.lines.length), lines_in_call: String(Math.min(8, s.lines.length)),
        primary_flow: 'dispatch_confirm', book_upto_date: bookUpto, non_working_dates: day(now, 12),
        lines_summary_for_prompt: linesSummary, lines_payload_json: JSON.stringify(linesPayload),
      };
    },
    callAnswers: (answers, covered, dropped = false) => ({
      call_result: dropped ? 'in_progress' : 'completed',
      call_status: 'Connected / Live Conversation',
      contact_reached: 'Dispatch Coordinator',
      rows: answers,
      rows_covered: covered,
      next_followup_date: answers.map((l) => l.estimate_date || l.tentative_to || l.replacement_date).filter(Boolean).sort()[0] || '',
      escalate_to: answers.some((l) => /quality|batch_rejected/.test(l.dispatch_status)) ? 'quality'
        : answers.some((l) => l.dispatch_status === 'artwork_hold') ? 'artwork'
        : answers.some((l) => l.dispatch_status === 'no_capacity') ? 'procurement'
        : answers.some((l) => /qty_disputed|partly_scheduled|dispatched_short/.test(l.dispatch_status)) ? 'buyer' : 'none',
      supplier_verbatim: answers.find((l) => l.supplier_says)?.supplier_says || '',
      call_summary: `${covered} of ${answers.length} PO lines confirmed by supplier on call.`,
      line_outcomes_json: JSON.stringify(answers),
    }),
    say: (s, items) => [
      `Namaste ${s.contact || s.name} ji, main PI Industries se Priya bol rahi hoon. Kya do minute baat ho sakti hai ${s.name} ke order dispatch ke baare mein?`,
      `Aapke ${items.length} open items hain. Pehla item: ${items[0].values.item}, pending ${items[0].values.pending_qty} pieces. Kya dispatch status ya plan bata payenge?`,
    ],
  });
}
