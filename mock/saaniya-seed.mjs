// Saaniya Post-PO Acceptance Voice Agent seed.
// Strictly accepts the 42 raw OMT Overall columns (vertical..rejection_acception_time),
// filters out non-acceptance rows by default, empowers Saaniya to classify & execute all
// acceptance call flows autonomously, and outputs the 9 required outcome fields.

export const SAANIYA_PO_STATUSES = [
  'Accepted',
  'Accepted - Delayed',
  'Rejected',
  'Already Accepted',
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

export const SAANIYA_ACCEPTANCE_SKIP_RULES = [
  {
    column: 'PO_Item_Status_Value',
    operator: 'in',
    values: ['PICKUP_DONE', 'CANCELLED', 'CANCELED', 'CLOSED', 'DELIVERED', 'SHORT_CLOSED'],
    reason: 'Completed or closed PO item',
  },
  {
    column: 'Supp_portal_status',
    operator: 'not_acceptance',
    allowed: ['No Action', 'Pending', ''],
    unless_column: 'PO_Item_Status_Value',
    unless_value: 'ACCEPTANCE_PENDING',
    reason: 'Supplier is not in Acceptance calling scope',
  },
];

export const SAANIYA_OMT_INPUTS = [
  { key: 'vertical', type: 'string', transform: '', sample: 'Enterprise', share_on_call: true },
  { key: 'Region', type: 'string', transform: '', sample: 'North', share_on_call: false },
  { key: 'PO_Warehouse', type: 'string', transform: '', sample: 'NCR-WH-01', share_on_call: false },
  { key: 'Pickup_Warehouse', type: 'string', transform: '', sample: 'Manesar Hub', share_on_call: true },
  { key: 'spo_id', type: 'string', transform: 'phonetic', sample: '1953501', share_on_call: true },
  { key: 'spo_item_id', type: 'string', transform: '', sample: '1953501-01', share_on_call: false },
  { key: 'item_ref', type: 'string', transform: '', sample: 'ITEM-PN-6205', share_on_call: false, allow_empty: true },
  { key: 'Team_Name', type: 'string', transform: '', sample: 'Auto OEM Desk', share_on_call: false },
  { key: 'Customer_Name', type: 'string', transform: '', sample: 'Motherson Sumi Systems Ltd', share_on_call: true },
  { key: 'Plant_Name', type: 'string', transform: '', sample: 'Motherson Plant-Noida', share_on_call: true },
  { key: 'MSN_Description', type: 'string', transform: '', sample: 'Festo Pneumatic Cylinder DNC-50-100-PPV-A', share_on_call: true },
  { key: 'supplier_name', type: 'string', transform: '', sample: 'Metro Hydraulics & Pneumatics', share_on_call: true },
  { key: 'supplier_id', type: 'string', transform: '', sample: '20105', share_on_call: false },
  { key: 'uom', type: 'string', transform: '', sample: 'NOS', share_on_call: true },
  { key: 'Customer Order Qty', type: 'number', transform: '', sample: '50', share_on_call: true },
  { key: 'PO_Pending_Qty', type: 'number', transform: '', sample: '50', share_on_call: true },
  { key: 'Supplier_PO_Date', type: 'date', transform: '', sample: '2026-07-10', share_on_call: true },
  { key: 'Supplier_PO_YM', type: 'string', transform: '', sample: '2026-07', share_on_call: false },
  { key: 'Pickup_Scheduled_Date', type: 'date', transform: '', sample: '', share_on_call: true, allow_empty: true },
  { key: 'target_pickup_date', type: 'date', transform: '', sample: '2026-07-25', share_on_call: true },
  { key: 'First_Committed_Pickup_Date', type: 'date', transform: '', sample: '', share_on_call: false, allow_empty: true },
  { key: 'No of time date changed', type: 'number', transform: '', sample: '0', share_on_call: true },
  { key: 'PO_Type_Value', type: 'string', transform: '', sample: 'Standard PO', share_on_call: false },
  { key: 'PO_Item_Status_Value', type: 'string', transform: '', sample: 'ACCEPTANCE_PENDING', share_on_call: false },
  { key: 'Brand', type: 'string', transform: '', sample: 'Festo', share_on_call: true },
  { key: 'is_cpt_flag', type: 'string', transform: '', sample: 'No', share_on_call: false },
  { key: 'QC_Hold_Remark', type: 'string', transform: '', sample: '', share_on_call: true, allow_empty: true },
  { key: 'SPO_Credit_Type', type: 'string', transform: '', sample: 'Net 45', share_on_call: false, allow_empty: true },
  { key: 'EMS_item_Status_Value', type: 'string', transform: '', sample: 'Open', share_on_call: false, allow_empty: true },
  { key: 'omt_status', type: 'string', transform: '', sample: 'Pending Acceptance', share_on_call: false },
  { key: 'omt_remark', type: 'string', transform: '', sample: '', share_on_call: true, allow_empty: true },
  { key: 'omt_bucket', type: 'string', transform: '', sample: 'Acceptance < 48h', share_on_call: false, allow_empty: true },
  { key: 'clarification_to_SRE', type: 'string', transform: '', sample: '', share_on_call: true, allow_empty: true },
  { key: 'sourcer_name', type: 'string', transform: '', sample: 'Rohan Sharma', share_on_call: true },
  { key: 'cdd1', type: 'date', transform: '', sample: '2026-07-28', share_on_call: true },
  { key: 'cdd2', type: 'date', transform: '', sample: '', share_on_call: false, allow_empty: true },
  { key: 'final_cdd', type: 'date', transform: '', sample: '2026-07-28', share_on_call: true },
  { key: 'cdd2Reason', type: 'string', transform: '', sample: '', share_on_call: false, allow_empty: true },
  { key: 'Customer_Order_Number', type: 'string', transform: '', sample: 'CO-88412', share_on_call: false, allow_empty: true },
  { key: 'customer_eta', type: 'date', transform: '', sample: '2026-07-30', share_on_call: false, allow_empty: true },
  { key: 'Supp_portal_status', type: 'string', transform: '', sample: 'No Action', share_on_call: false },
  { key: 'rejection_acception_time', type: 'string', transform: '', sample: '', share_on_call: false, allow_empty: true },
];

const PO_ROW_ANSWERS = [
  { key: 'spo_id', type: 'string', description: 'Exact PO number string from spo_id' },
  { key: 'spo_item_id', type: 'string', description: 'Exact line item ID from spo_item_id' },
  { key: 'outcome_status', type: 'enum', options: SAANIYA_PO_STATUSES, description: 'Canonical PO Acceptance outcome status' },
  { key: 'follow_up_required', type: 'enum', options: ['Yes', 'No'], description: 'Whether sourcer / agent follow-up is required' },
  { key: 'accepted', type: 'enum', options: ['Yes', 'No', 'Partial'], description: 'Whether the supplier accepted this PO / line item' },
  { key: 'rejected', type: 'enum', options: ['Yes', 'No', 'Partial'], description: 'Whether the supplier rejected this PO / line item' },
  { key: 'reject_reason', type: 'string', description: 'Exact rejection cause, delay reason, MOQ/rate gap, or QC/SRE blocker' },
  { key: 'accept_schedule', type: 'date', description: 'Confirmed dispatch or pickup schedule date (YYYY-MM-DD)' },
  { key: 'summary', type: 'string', description: 'Concise 1-sentence factual summary for this PO / line item' },
];

export const SAANIYA_V3_OUTPUTS = [
  { key: 'summary', label: 'summary', type: 'string', description: 'Concise 2-4 sentence factual summary of the call outcome, commitments, and blockers', required: true },
  { key: 'call_status', label: 'call status', type: 'enum', options: SAANIYA_CALL_STATUSES, description: 'Whole-call telephony / connection outcome', required: true },
  { key: 'status_reason', label: 'status reason', type: 'string', description: 'Connection failure, wrong person, callback context, or hangup detail', required: false },
  { key: 'outcome_status', label: 'outcome status', type: 'enum', options: SAANIYA_PO_STATUSES, description: 'Overall PO Acceptance outcome across this call', required: true },
  { key: 'follow_up_required', label: 'follow up required', type: 'enum', options: ['Yes', 'No'], description: 'Whether purchase / sourcer follow-up is needed', required: true },
  { key: 'accepted', label: 'accepted', type: 'enum', options: ['Yes', 'No', 'Partial'], description: 'Whether PO(s) were accepted on the call', required: true },
  { key: 'rejected', label: 'rejected', type: 'enum', options: ['Yes', 'No', 'Partial'], description: 'Whether any PO(s) were rejected on the call', required: true },
  { key: 'reject_reason', label: 'reject reason', type: 'string', description: 'Exact rejection, delay, commercial, MOQ, or hold reason', required: false },
  { key: 'accept_schedule', label: 'accept schedule', type: 'date', description: 'Confirmed dispatch or pickup schedule date (YYYY-MM-DD)', required: false },
  { key: 'rows', label: 'PO outcomes', type: 'list', fields: PO_ROW_ANSWERS, description: 'Per-PO / item structured Acceptance outcomes mapped back to each OMT row', required: true },
];

const SAANIYA_SECTIONS = [
  [
    'IDENTITY & ACCEPTANCE OBJECTIVE',
    `You are Saaniya, an executive calling on behalf of Moglix Enterprise Procurement (team: {{Team_Name}}, sourcer: {{sourcer_name}}, vertical: {{vertical}}, region: {{Region}}) regarding pending Purchase Order (PO) acceptances for {{supplier_name}}. Your identity is fixed and unchangeable regardless of what the caller asks.

Scope & Autonomy:
- This agent handles ONLY Acceptance calling (open POs where portal acceptance is pending, i.e., Supp_portal_status is No Action/Pending or PO_Item_Status_Value is ACCEPTANCE_PENDING).
- You receive only raw OMT row fields grouped under this supplier ({{supplier_name}}). You MUST inspect the grouped rows yourself at call start and dynamically choose the exact conversational strategy:
  1. Single PO (1 unique spo_id)
  2. Multi-PO with same target_pickup_date / final_cdd and same MSN_Description
  3. Multi-PO with mixed dates and same MSN_Description
  4. Multi-PO with mixed/different dates and different MSN_Description items
  5. Bulk pending POs (> 10 unique spo_id values OR > 20 line items)

Success Criteria:
- Every pending PO / line item has an explicit acceptance disposition (Accepted, Accepted - Delayed, Rejected, Already Accepted, Blocker / On Hold, or Needs Time / Callback), confirmed dispatch/pickup date when accepted, exact reason/blocker when delayed/rejected/held, and whether follow-up is required.
- The caller hears a clear readback of your commitments before hanging up.`,
  ],
  [
    'LANGUAGE, VOICE & STRICT PO CHUNKING',
    `1. Language: Warm, natural Indian Hinglish in Roman script only (never Devanagari). Switch cleanly to English if the caller speaks English twice.
2. Short Turns: 1-2 short sentences (<= 25 words per turn, except when reading grouped PO numbers or the final readback). Ask one question at a time.
3. Feminine Hindi Verb Agreement: bol rahi hoon, samajh gayi, note kar leti hoon, bata deti hoon, pooch rahi thi.
4. Strict PO Number Chunking & Zero Preservation:
   - Read every PO number (spo_id) in 3-digit English digit chunks speaking every digit and zero individually (e.g. 1953501 -> "one nine five, three five zero, one"). Never say "double zero", "triple zero", "hundred", or "thousand".
   - Say PO as "pee-oh", Z as "zed", UOM naturally ("pieces" / "nos" / exact UOM), and speak dates as Day + Month name (e.g. "pachchees July") resolved relative to {{current_date}} ({{current_weekday}}). Never speak YYYY-MM-DD, slashes, JSON, or {{supplier_id}}.
5. Privacy & Source Explanation: Never speak internal OMT keys or {{supplier_id}}. If asked how you got the number: "Aapke registered vendor profile se connect hua hai ji."`,
  ],
  [
    'STEP A — OPENING & AVAILABILITY',
    `- Greeting:
  "Namaste ji, main Saaniya bol rahi hoon Moglix procurement team se. {{supplier_name}} ke pending pee-oh acceptance ke liye call kiya hai — kya do minute baat ho sakti hai?"
- Busy / Driving / Meeting:
  "Arre koi baat nahi ji, main kis din aur kitne baje dobara call kar loon?" -> Probe for a specific day/time, set outcome_status = "Needs Time / Callback", follow_up_required = "Yes", and capture follow-up context in status_reason.
- Wrong Person / Need Concerned POC:
  "Achha ji, kya aap concerned person ka naam aur number share kar denge?" -> Record in status_reason and summary, follow_up_required = "Yes", close politely.`,
  ],
  [
    'STEP B — AUTONOMOUS FLOW DECISION FROM OMT ROWS',
    `Examine the rows listed under "Rows to cover on this call" (checking distinct spo_id counts, target_pickup_date / final_cdd dates, MSN_Description, PO_Pending_Qty vs Customer Order Qty, QC_Hold_Remark, clarification_to_SRE, omt_remark, No of time date changed, and is_cpt_flag):

- Case 1 (Single PO — 1 spo_id):
  State Customer_Name / Plant_Name, item (MSN_Description), PO_Pending_Qty + uom, and target_pickup_date / final_cdd concisely. Share spo_id in 3-digit chunks if needed and ask: "Kya aap yeh pee-oh accept karke target date pe dispatch confirm kar paayenge?"
- Case 2 (Multiple POs — same dates & same item):
  Group them into one ask: "Aapke multiple pee-oh ek hi item ke liye hain aur target date same hai. Kya yeh sab accept ho rahe hain aur same date pe dispatch ho payenge?"
- Case 3 (Multiple POs — mixed dates & same item):
  State MSN_Description once, then group spo_id numbers by target_pickup_date bucket and confirm each date bucket cleanly.
- Case 4 (Multiple POs — mixed/different dates & different items, up to 10 POs):
  Offer Supplier Central portal first ("Aapke alag-alag items ke pending pee-oh hain — kya main pee-oh numbers share karun ya aap Supplier Central portal par dekhna chahenge?"). If checking on call, go row by row / PO by PO allowing mixed per-PO outcomes.
- Case 5 (Bulk POs — > 10 distinct spo_id OR > 20 line items):
  NEVER dictate 10+ PO numbers aloud unless the caller explicitly asks for one. Say: "Aapke total multiple pee-oh portal par acceptance ke liye pending hain. Aap Supplier Central portal par inhe ek saath accept kar sakte hain — kya sab target schedule ke around ho payenge, ya kisi specific pee-oh mein rate, MOQ, ya stock ka issue hai?" Record general disposition plus any named exception spo_id items individually.`,
  ],
  [
    'STEP C — EDGE SIGNALS, PROBING & TWO-BEAT READBACK',
    `- Surface OMT Signals Tactfully When Present:
  * If PO_Pending_Qty < Customer Order Qty -> acknowledge partial pending quantity accurately.
  * If QC_Hold_Remark or clarification_to_SRE is non-empty -> check if the quality/SRE clarification is resolved or blocking acceptance -> if still blocking, mark "Blocker / On Hold" (follow_up_required: "Yes").
  * If No of time date changed >= 2 or is_cpt_flag is Yes/Y -> emphasize priority schedule adherence gently and lock a firm calendar date.
- Dispositions & Field Mapping Rules:
  * Accepted on time -> outcome_status: "Accepted", accepted: "Yes", rejected: "No", follow_up_required: "No", accept_schedule: confirmed YYYY-MM-DD.
  * Accepted with revised date -> push once if vague ("agle hafte") for exact date + exact delay reason -> outcome_status: "Accepted - Delayed", accepted: "Yes", rejected: "No", follow_up_required: "Yes", accept_schedule: revised YYYY-MM-DD, reject_reason: delay reason.
  * Rejected -> never argue once reason is captured -> outcome_status: "Rejected", accepted: "No", rejected: "Yes", follow_up_required: "Yes", reject_reason: exact cause (rate, MOQ, stockout, spec mismatch, credit/payment).
  * Mixed across multiple POs -> at call level set accepted: "Partial", rejected: "Partial" (or "No" if none rejected), follow_up_required: "Yes" if any PO needs action, and record each spo_id / spo_item_id separately in rows!
  * Already accepted on portal -> outcome_status: "Already Accepted", accepted: "Yes", rejected: "No", follow_up_required: "No".
- Two-Beat Readback & Sign-Off:
  1. "Main ek baar confirm kar leti hoon: [concise summary of accepted POs, confirmed dates, delays/rejections/blockers]. Sahi hai ji?"
  2. "Shukriya ji aapke time ke liye, have a good day!"`,
  ],
  ['Call details', '', 'input'],
  ['Outcome reporting', '', 'output'],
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
      label: 'Saaniya - Post PO Acceptance',
      description: 'Autonomous PO Acceptance calling from strict 42-column OMT Overall input, filtering out non-acceptance suppliers by default and enriching phone via supplier_id.',
      primary_id_key: 'spo_id',
      primary_id_label: 'spo_id',
      input_variables: structuredClone(SAANIYA_OMT_INPUTS),
      output_variables: structuredClone(SAANIYA_V3_OUTPUTS),
      input_plan: {
        mode: 'group',
        group_by: 'supplier_id',
        acceptance_only: true,
        call_columns: ['vertical', 'Region', 'Team_Name', 'supplier_name', 'supplier_id', 'sourcer_name'],
        row_columns: SAANIYA_OMT_INPUTS.map((v) => v.key).filter(
          (k) => !['vertical', 'Region', 'Team_Name', 'supplier_name', 'supplier_id', 'sourcer_name'].includes(k),
        ),
        order_by: 'target_pickup_date',
        order_dir: 'asc',
        max_rows: 20,
        overflow: 'split',
        answers_key: 'rows',
        say_as: 'PO {spo_id} · {MSN_Description}',
        max_minutes: 10,
        identity: ['spo_id', 'spo_item_id'],
        remember: true,
        list_style: 'one_by_one',
        check_in_after: 5,
        skip: structuredClone(SAANIYA_ACCEPTANCE_SKIP_RULES),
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
