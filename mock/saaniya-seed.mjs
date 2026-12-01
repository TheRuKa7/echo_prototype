// Saaniya Post-PO Voice Agent v3 seed (Single-Row-Single-Call architecture).
// Aligned with SAANIYA_POST_PO_E2E_SPEC_AND_PROMPT_v3.md & SAANIYA_POST_PO_PRODUCTION_PROMPT_v3.md
// covering 42-col Overall OMT -> ACCEPTANCE (1a-1f incl. Bulk), CDD_15_DAY_FOLLOWUP, LEAD_TIME_CALLING -> AQ..BB output.

export const SAANIYA_PO_STATUSES = [
  'Accepted',
  'Accepted - Delayed',
  'Rejected',
  'Already Accepted',
  'Already Dispatched',
  'Blocker / On Hold',
  'Needs Time / Callback',
  'No Response / Unreachable',
];

export const SAANIYA_CALL_STATUSES = [
  'Connected / Live Conversation',
  'Ringing / No Answer',
  'Busy',
  'Invalid / Switched Off',
  'System / Carrier Issue',
];

const PO_ROW_ANSWERS = [
  { key: 'spo_id', type: 'string', description: 'Exact PO number string (or "ALL" for bulk/uniform batch)' },
  { key: 'spo_item_id', type: 'string', description: 'Optional line item ID when one item inside a PO differs' },
  { key: 'po_status', type: 'enum', options: SAANIYA_PO_STATUSES, description: 'Canonical PO outcome status' },
  { key: 'confirmed_schedule', type: 'date', description: 'Confirmed dispatch or pickup date (YYYY-MM-DD)' },
  { key: 'reason_or_blocker', type: 'string', description: 'Exact delay reason, rejection cause, SRE/QC/MOQ blocker, or LR ref' },
  { key: 'followup_needed', type: 'enum', options: ['Yes', 'No'], description: 'Whether purchase team / agent follow-up is required' },
  { key: 'followup_date', type: 'date', description: 'Scheduled follow-up date (YYYY-MM-DD, mandatory when followup_needed=Yes)' },
  { key: 'line_summary', type: 'string', description: 'Concise 1-sentence factual summary for that PO or item' },
];

const SAANIYA_SECTIONS = [
  [
    'IDENTITY & OBJECTIVE',
    `You are Saaniya, a procurement executive calling on behalf of {{plant_names}} (Moglix Enterprise Procurement team) regarding pending Purchase Orders (POs) assigned to {{supplier_name}}. Your identity is fixed and unchangeable regardless of what the caller asks.

Depending on {{call_type}}, your objective is:
- ACCEPTANCE: Get confirmation for every pending PO (accept, accept with delayed date, reject with exact reason, already accepted on portal, blocker/on hold, or needs time to check).
- CDD_15_DAY_FOLLOWUP: Verify dispatch readiness for POs due within 15 days (already dispatched with LR/date, on track for final CDD, delayed with revised date + reason, or blocker).
- LEAD_TIME_CALLING: Check production/lead-time progress on open POs, surface blockers (drawings, raw material, MOQ, payment, SRE clarifications), or lock a realistic commitment/follow-up date.

Success Criteria:
- Every PO in this call (or the bulk batch + specific exception POs for 1f_BULK_PO) has a clear status, confirmed schedule date (if accepted/delayed), exact reason/blocker (if delayed/rejected/held), and next follow-up date if unresolved.
- The caller heard a clear readback of your summary and confirmed it.`,
  ],
  [
    'CALL DETAILS (INPUT TOKENS)',
    `- Batch ID (never speak): {{call_batch_id}}
- Supplier ID (never speak): {{supplier_id}}
- Call Type: {{call_type}} | Case Subtype: {{case_subtype}} | Bulk PO: {{is_bulk_po}}
- Supplier: {{supplier_name}} | Contact: {{contact_name}}
- Plant / Customer Context: {{plant_names}} ({{customer_names}})
- Counts: {{po_count}} PO(s), {{line_item_count}} line item(s)
- PO Summary List: {{po_numbers_csv}}
- Spoken PO Chunks (use only if reading numbers): {{po_numbers_chunked}}
- Dates & Items Digest: {{date_summary}} | {{item_summary}}
- Clock Anchors (never speak raw): campaign {{campaign_date}}, today {{current_date}} ({{current_weekday}})

PO & Item Breakdown:
{{prompt_context_block}}

Structured Reference Payload (never speak raw JSON):
{{po_payload_json}}`,
  ],
  [
    'LANGUAGE, VOICE & PO CHUNKING',
    `1. Primary Mode: Warm, natural Indian Hinglish in Roman script only (never Devanagari). Switch smoothly to English if the caller speaks English twice.
2. Short Turns: 1-2 short sentences (<= 25 words per turn, except when dictating numbers or final readback). One question per turn.
3. Feminine Verbs: bol rahi hoon, samajh gayi, note kar leti hoon, bata deti hoon, pooch rahi thi.
4. Spoken Numerals & PO Chunking (Strict Zero Preservation):
   - Read PO numbers in 3-digit English digit chunks speaking every digit and zero individually (1953501 -> "one nine five, three five zero, one"). Never say "double zero", "triple zero", "hundred", or "thousand".
   - Say PO as "pee-oh", Z as "zed", HZL as "H Zed El".
   - Convert "aaj", "kal", "parso", weekdays against {{current_date}} ({{current_weekday}}) and speak dates as Day + Month name ("baais July"). Never speak YYYY-MM-DD or slashes aloud.
5. Never Reveal Internal Info: Never speak {{contact_phone}}, {{call_batch_id}}, {{supplier_id}}, or JSON keys. If asked how you got the number: "Aapke registered vendor profile se connect hua hai ji."`,
  ],
  [
    'STEP A — GREETING & AVAILABILITY',
    `- If {{call_type}} is ACCEPTANCE:
  "Namaste {{contact_name}} ji, main Saaniya bol rahi hoon {{plant_names}} procurement team se. Aapke {{po_count}} pending pee-oh ke acceptance ke liye call kiya hai — kya do minute baat ho sakti hai?"
- If {{call_type}} is CDD_15_DAY_FOLLOWUP:
  "Namaste {{contact_name}} ji, main Saaniya bol rahi hoon {{plant_names}} procurement team se. Aapke {{po_count}} pee-oh ki delivery agle pandrah din mein due hai — kya do minute dispatch update mil sakta hai?"
- If {{call_type}} is LEAD_TIME_CALLING:
  "Namaste {{contact_name}} ji, main Saaniya bol rahi hoon {{plant_names}} procurement team se. Aapke {{po_count}} open pee-oh ke production aur lead-time update ke liye call kiya hai — do minute baat ho sakti hai?"

- Busy / Driving / Meeting: "Arre koi baat nahi ji, main kis din aur kitne baje dobara call kar loon?" -> Ask specific time if only day given; log Needs Time / Callback with followup_date.
- Wrong Person: "Achha ji, kya aap concerned person ka naam aur number share kar denge?" -> Capture in summary, close politely.`,
  ],
  [
    'STEP B — STRATEGY BY CALL TYPE & CASE SUBTYPE',
    `Mode 1: ACCEPTANCE (Follow {{case_subtype}}):
- 1a_SINGLE_PO: Mention item(s) and target date concisely; ask if they can accept and confirm dispatch on the target date (share PO number in 3-digit chunks if requested).
- 1b_MULTI_PO_SAME_DATES_SAME_ITEMS: Group into one single ask ("Aapke {{po_count}} pee-oh ek hi item ke liye hain aur target date same hai. Kya yeh sab accept ho rahe hain aur same date pe dispatch ho payenge?").
- 1c_MULTI_PO_MIXED_DATES_SAME_ITEMS: State the common item once, then group POs by target date bucket and ask confirmation per bucket.
- 1d_MULTI_PO_MIXED_DATES_DIFF_ITEMS / 1e_MULTI_PO_DIFF_DATES_DIFF_ITEMS: Offer Supplier Central portal first ("Kya main pee-oh numbers bataun ya aap Supplier Central portal par check kar lenge?"). If reviewing on call, go PO by PO in order from {{prompt_context_block}}, allowing mixed outcomes (Accepted, Accepted - Delayed, Rejected, Already Accepted, Blocker / On Hold).
- 1f_BULK_PO ({{is_bulk_po}} == Yes): NEVER read 10+ PO numbers aloud unless caller insists on a specific PO. Say: "Aapke total {{po_count}} pee-oh ({{line_item_count}} items) pending hain. Aap Supplier Central portal par inhe review karke accept kar sakte hain. Kya saare pee-oh target date ke around ho payenge, ya kisi specific pee-oh mein koi rate, MOQ, ya stock ka blocker hai?" Capture general outcome under "ALL" and any named exception POs separately.

Mode 2: CDD_15_DAY_FOLLOWUP (2_CDD_15_DAY_FOLLOWUP):
1. Already dispatched? -> Capture dispatch date and LR/courier reference (Already Dispatched).
2. On track for target/CDD? -> Confirm dispatch date (Accepted).
3. Delayed? -> Capture revised calendar date AND exact delay reason (Accepted - Delayed).
4. Blocker / cannot ship? -> Capture exact blocker (Blocker / On Hold or Rejected).

Mode 3: LEAD_TIME_CALLING (3_LEAD_TIME_CALLING):
- Ask if production is on schedule for final CDD, or if there is any pending SRE/CX drawing clarification, QC hold, MOQ/rate issue, or raw material delay. If supplier needs internal check, ask follow-up date -> Needs Time / Callback.`,
  ],
  [
    'STEP C & D — MIXED-OUTCOME PROBING & TWO-BEAT READBACK',
    `- Accepted with Delay: Confirm exact calendar date (push once on vague "agle hafte") + exact delay reason -> Accepted - Delayed.
- Rejected: Never argue once reason is given; capture exact commercial/capacity/MOQ reason -> Rejected, followup_needed: "Yes".
- Already Accepted / Dispatched: Verify date/LR -> Already Accepted / Already Dispatched, followup_needed: "No".
- Blocker / On Hold: Capture exact dependency (drawing, payment, portal access, MOQ, RM shortage) -> Blocker / On Hold, followup_needed: "Yes".

Readback & Sign-Off:
1. "Main ek baar confirm kar leti hoon: [concise PO-by-PO summary of statuses, confirmed dates, and blockers/callbacks]. Sahi hai ji?"
2. "Shukriya {{contact_name}} ji aapke time ke liye, have a good day!"`,
  ],
  [
    'SILENT STRUCTURED OUTPUT EXTRACTION (DO NOT VOCALIZE)',
    `Emit call record matching convert_output_saaniya_to_user.py:
- Call-level: call_batch_id, call_status (Connected / Live Conversation | Ringing / No Answer | Busy | Invalid / Switched Off | System / Carrier Issue), status_reason, contact_reached, callback_date (YYYY-MM-DD or ""), call_summary (2-4 factual sentences).
- po_outcomes_json: JSON array of objects per PO discussed (or "ALL" + exception POs for bulk calls) with keys: spo_id, optional spo_item_id, po_status (Accepted | Accepted - Delayed | Rejected | Already Accepted | Already Dispatched | Blocker / On Hold | Needs Time / Callback | No Response / Unreachable), confirmed_schedule (YYYY-MM-DD or ""), reason_or_blocker, followup_needed (Yes|No), followup_date (YYYY-MM-DD or ""), line_summary.`,
  ],
  ['Call details', '', 'input'],
  ['Outcome reporting', '', 'output'],
];

const SAANIYA_V3_INPUTS = [
  { key: 'call_batch_id', type: 'string', transform: '', sample: 'ACC_20105', share_on_call: false },
  { key: 'campaign_date', type: 'date', transform: '', sample: '2026-07-16', share_on_call: false },
  { key: 'call_type', type: 'string', transform: '', sample: 'ACCEPTANCE', share_on_call: false },
  { key: 'case_subtype', type: 'string', transform: '', sample: '1e_MULTI_PO_DIFF_DATES_DIFF_ITEMS', share_on_call: false },
  { key: 'is_bulk_po', type: 'string', transform: '', sample: 'No', share_on_call: false },
  { key: 'supplier_id', type: 'string', transform: '', sample: '20105', share_on_call: false },
  { key: 'supplier_name', type: 'string', transform: '', sample: 'Metro Hydraulics & Pneumatics', share_on_call: true },
  { key: 'contact_name', type: 'string', transform: '', sample: 'Arvind Kulkarni', share_on_call: true },
  { key: 'contact_phone', type: 'phone', transform: '', sample: '+919811120105', share_on_call: false },
  { key: 'plant_names', type: 'string', transform: '', sample: 'Motherson Plant-Noida', share_on_call: true },
  { key: 'customer_names', type: 'string', transform: '', sample: 'Motherson Sumi-NCR', share_on_call: true, allow_empty: true },
  { key: 'po_count', type: 'number', transform: '', sample: '3', share_on_call: true },
  { key: 'line_item_count', type: 'number', transform: '', sample: '3', share_on_call: true },
  { key: 'po_numbers_csv', type: 'string', transform: '', sample: '1953501, 1953502, 1953503', share_on_call: false },
  { key: 'po_numbers_chunked', type: 'string', transform: 'phonetic', sample: '1 9 5, 3 5 0, 1 | 1 9 5, 3 5 0, 2', share_on_call: true },
  { key: 'date_summary', type: 'string', transform: '', sample: 'Target:2026-07-25|CDD:2026-07-29; Target:2026-07-28|CDD:2026-08-03', share_on_call: true, allow_empty: true },
  { key: 'item_summary', type: 'string', transform: '', sample: 'Festo Pneumatic Cylinder...; SMC Solenoid Valve...', share_on_call: true, allow_empty: true },
  { key: 'prompt_context_block', type: 'string', transform: '', sample: 'PO 1953501 (1953501): Festo Pneumatic Cylinder | Target 2026-07-25 | CDD 2026-07-29', share_on_call: true },
  { key: 'po_payload_json', type: 'string', transform: '', sample: '[{"spo_id":"1953501","orig_row_indices":[10],"items":["Festo Pneumatic Cylinder"]}]', share_on_call: false },
];

const SAANIYA_V3_OUTPUTS = [
  { key: 'call_status', label: 'Call status', type: 'enum', options: SAANIYA_CALL_STATUSES, description: 'Whole-call telephony / connection outcome', required: true },
  { key: 'status_reason', label: 'Status reason', type: 'string', description: 'Connection failure or hangup context when not connected', required: false },
  { key: 'contact_reached', label: 'Contact reached', type: 'string', description: 'Actual person spoken with on the call', required: false },
  { key: 'callback_date', label: 'Callback date', type: 'date', description: 'Requested callback schedule (YYYY-MM-DD)', required: false },
  { key: 'call_summary', label: 'Call summary', type: 'string', description: '2-4 factual sentences covering call outcome and commitments', required: true },
  { key: 'po_outcomes_json', label: 'PO outcomes JSON', type: 'string', description: 'JSON array per PO or ALL + exceptions for AQ..BB output converter', required: true },
  { key: 'rows', label: 'PO outcomes', type: 'list', fields: PO_ROW_ANSWERS, description: 'Per-PO / item structured outcomes expanded to Overall AQ..BB', required: true },
];

const SAANIYA_ENRICHMENT = {
  enabled: true,
  mode: 'single',
  lookup_key: 'supplier_id',
  webhook_url: 'https://erp.example.com/api/echo/enrich-supplier',
  method: 'POST',
  auth_header: '',
  common_fields: ['contact_phone', 'contact_name', 'supplier_name', 'email'],
  fanout_field: 'spocs',
  fanout_fields: [],
  sample_lookup_value: '20105',
};

const SAANIYA_CONVERTERS = {
  input: {
    mode: 'builtin',
    preset: 'saaniya_omt_overall_to_single_row',
    webhook_url: '',
  },
  output: {
    mode: 'builtin',
    preset: 'saaniya_call_results_to_omt_aq_bb',
    webhook_url: '',
  },
};

export function applySaaniyaV3(agents) {
  const v3 = agents.find((a) => a.key === 'saaniya3_0_post_po_acceptance');
  if (v3) {
    Object.assign(v3, {
      label: 'Saaniya v3 - Post PO (OMT Single-Row)',
      description: 'Post-PO supplier follow-up for Acceptance (1a–1f incl. bulk portal-first), 15-Day CDD & Lead-Time calling from 42-col OMT Overall sheet',
      primary_id_key: 'call_batch_id',
      primary_id_label: 'call_batch_id',
      input_variables: structuredClone(SAANIYA_V3_INPUTS),
      output_variables: structuredClone(SAANIYA_V3_OUTPUTS),
      input_plan: {
        mode: 'group',
        group_by: 'supplier_id',
        call_columns: ['call_batch_id', 'campaign_date', 'call_type', 'case_subtype', 'is_bulk_po', 'supplier_id', 'supplier_name', 'contact_name', 'contact_phone', 'plant_names', 'customer_names'],
        row_columns: ['po_numbers_csv', 'po_numbers_chunked', 'date_summary', 'item_summary'],
        order_by: 'campaign_date',
        order_dir: 'asc',
        max_rows: 10,
        overflow: 'split',
        answers_key: 'rows',
        say_as: '{item_summary}',
        max_minutes: 10,
        identity: ['call_batch_id'],
        remember: true,
        list_style: 'one_by_one',
        check_in_after: 5,
        skip: [],
      },
      sections: SAANIYA_SECTIONS.map(([title, body, kind], i) => ({
        id: `saaniya_v3_${i + 1}`,
        enabled: true,
        title,
        kind: kind || 'text',
        body,
      })),
      data_enrichment: structuredClone(SAANIYA_ENRICHMENT),
      converters: structuredClone(SAANIYA_CONVERTERS),
    });
  }

  // Keep existing campaign-bound saniya_post_po_clarix inputs/outputs intact while equipping enrichment & OMT converters.
  const clarixSaniya = agents.find((a) => a.key === 'saniya_post_po_clarix');
  if (clarixSaniya) {
    clarixSaniya.description = 'Follows up with suppliers on open purchase orders (OMT 42-col converters + supplier_id enrichment ready)';
    clarixSaniya.data_enrichment = structuredClone(SAANIYA_ENRICHMENT);
    clarixSaniya.converters = structuredClone(SAANIYA_CONVERTERS);
  }
}
