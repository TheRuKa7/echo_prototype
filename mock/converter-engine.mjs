// Generalized Input & Output Converter Engine for Echo (mock & production-parity runtime).
// Supports all 5 converter modes cleanly and deterministically:
//   - none: pass-through (still applies active lookup enrichment)
//   - builtin: Saaniya OMT Acceptance (42->calls->42+9) & PI Packaging (lines->8/call->7 sheets)
//   - builder: visual rules (skip filters, classify rules, grouping, overflow, multi-sheet export)
//   - script: JSON spec, YAML spec, or Python CONVERTER_SPEC / convert_input / convert_output
//   - webhook: validated external HTTP webhook transform

const COMPLETED_OMT_ITEM_STATUSES = new Set([
  'PICKUP_DONE', 'CANCELLED', 'CANCELED', 'CLOSED', 'DELIVERED', 'SHORT_CLOSED',
]);

export const SAANIYA_OMT_COLS = [
  'vertical', 'Region', 'PO_Warehouse', 'Pickup_Warehouse', 'spo_id', 'spo_item_id', 'item_ref',
  'Team_Name', 'Customer_Name', 'Plant_Name', 'MSN_Description', 'supplier_name', 'supplier_id', 'uom',
  'Customer Order Qty', 'PO_Pending_Qty', 'Supplier_PO_Date', 'Supplier_PO_YM', 'Pickup_Scheduled_Date',
  'target_pickup_date', 'First_Committed_Pickup_Date', 'No of time date changed', 'PO_Type_Value',
  'PO_Item_Status_Value', 'Brand', 'is_cpt_flag', 'QC_Hold_Remark', 'SPO_Credit_Type',
  'EMS_item_Status_Value', 'omt_status', 'omt_remark', 'omt_bucket', 'clarification_to_SRE',
  'sourcer_name', 'cdd1', 'cdd2', 'final_cdd', 'cdd2Reason', 'Customer_Order_Number',
  'customer_eta', 'Supp_portal_status', 'rejection_acception_time',
];

export const SAANIYA_EXPORT_COLS = [
  'summary', 'call status', 'status reason', 'outcome status',
  'follow up required', 'accepted', 'rejected', 'reject reason', 'accept schedule',
];

export function deriveEnrichedPhone(val) {
  const raw = String(val ?? '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  let tail = '';
  if (digits.length >= 5) tail = digits.slice(-5);
  else if (digits.length > 0) tail = digits.padStart(5, '0');
  else {
    let h = 0;
    for (const ch of raw) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    tail = String(h % 100000).padStart(5, '0');
  }
  return `98111${tail}`;
}

export function acceptanceSkipReason(row) {
  const itemStatus = String(row?.PO_Item_Status_Value || '').trim().toUpperCase();
  const portalStatus = String(row?.Supp_portal_status || '').trim().toLowerCase();
  if (COMPLETED_OMT_ITEM_STATUSES.has(itemStatus)) {
    return `Filtered out: completed/closed PO (${itemStatus})`;
  }
  const ok = portalStatus === 'no action' || portalStatus === 'pending' || portalStatus === '' || itemStatus === 'ACCEPTANCE_PENDING';
  if (!ok) {
    return `Filtered out: not an acceptance call (Supp_portal_status=${row?.Supp_portal_status || 'N/A'}, PO_Item_Status_Value=${row?.PO_Item_Status_Value || 'N/A'})`;
  }
  return null;
}

function splitCsv(v) {
  return Array.isArray(v)
    ? v.map((x) => String(x || '').trim()).filter(Boolean)
    : String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
}

function parseScriptSpec(fmt, rawCode) {
  const code = String(rawCode || '').trim();
  if (fmt === 'json') return JSON.parse(code);
  if (fmt === 'python') {
    const m = /CONVERTER_SPEC\s*=\s*(\{[\s\S]*?\})\s*(?:\r?\n\r?\ndef|\r?\nfrom|\r?\nimport|$)/.exec(code);
    if (m) {
      try {
        const jsonLike = m[1]
          .replace(/\bTrue\b/g, 'true')
          .replace(/\bFalse\b/g, 'false')
          .replace(/\bNone\b/g, 'null');
        return JSON.parse(jsonLike);
      } catch { /* fallback to regex hints */ }
    }
    const grp = /group(?:_keys|_by)\s*=\s*\[([^\]]+)\]/.exec(code);
    const exp = /export_mode["'\s:=]+([a-z_]+)/.exec(code);
    return {
      filter: {},
      grouping: { group_by: grp ? splitCsv(grp[1].replace(/["']/g, '')) : ['supplier_code'], max_items_per_call: 8 },
      export_mode: exp?.[1] || 'append_to_original',
    };
  }
  // YAML lite extractor
  const spec = { filter: {}, grouping: {}, sheets: [], classify_rules: [] };
  const lines = code.split(/\r?\n/);
  let section = '';
  let inSheets = false;
  let currentSheet = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      inSheets = false;
      currentSheet = null;
      const m = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(t);
      if (!m) continue;
      const [, k, val] = m;
      if (!val) {
        section = k;
        if (k === 'sheets') inSheets = true;
      } else {
        section = '';
        spec[k] = val.replace(/^["']|["']$/g, '');
      }
      continue;
    }
    if (inSheets) {
      if (t.startsWith('- ')) {
        currentSheet = {};
        spec.sheets.push(currentSheet);
        const rest = t.slice(2).trim();
        const m = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(rest);
        if (m) currentSheet[m[1]] = m[2].replace(/^["']|["']$/g, '');
      } else if (currentSheet) {
        const m = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(t);
        if (m) currentSheet[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
      continue;
    }
    const m = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(t);
    if (m && section) {
      const [, k, val] = m;
      const clean = val.replace(/^["']|["']$/g, '');
      if (section === 'filter' || section === 'grouping') spec[section][k] = clean;
      else spec[k] = clean;
    }
  }
  return spec;
}

export function validateConverterConfig(side, cfg = {}) {
  const mode = cfg.mode || 'none';
  if (mode === 'none' || mode === 'builder') return { ok: true, mode };
  if (mode === 'builtin') {
    const preset = String(cfg.preset || '').trim();
    const known = new Set([
      '',
      'pi_open_lines_to_single_row',
      'saaniya_omt_overall_to_single_row',
      'pi_call_results_to_7sheet',
      'saaniya_call_results_to_omt_aq_bb',
    ]);
    if (!known.has(preset)) return { ok: false, error: `Unknown built-in converter preset "${preset}".` };
    return { ok: true, mode, preset };
  }
  if (mode === 'webhook') {
    const url = String(cfg.webhook_url || '').trim();
    if (!/^https?:\/\/\S+/i.test(url)) {
      return { ok: false, error: `Enter a valid http:// or https:// webhook URL for the ${side} converter.` };
    }
    return { ok: true, mode, webhook_url: url };
  }
  if (mode === 'script') {
    const rawCode = String(cfg.script_code || '');
    const code = rawCode.trim();
    if (!code) return { ok: false, error: 'Enter or upload converter Python, YAML, or JSON before testing.' };
    const fmt = cfg.script_format === 'json' ? 'json' : cfg.script_format === 'yaml' ? 'yaml' : 'python';
    if (fmt === 'json') {
      try { JSON.parse(code); }
      catch (e) { return { ok: false, error: `Invalid JSON converter spec: ${e.message}` }; }
    } else if (fmt === 'yaml') {
      if (/^[ ]*\t/m.test(rawCode)) return { ok: false, error: 'Invalid YAML: tabs are not allowed for indentation (use spaces).' };
      const kvLines = code.split(/\r?\n/).filter((l) => /^\s*[A-Za-z0-9_.-]+\s*:/.test(l) && !/^\s*#/.test(l));
      if (!kvLines.length) return { ok: false, error: 'Invalid YAML converter spec: expected key: value fields.' };
    } else {
      const hasFn = /def\s+(convert_input|convert_output|convert)\s*\(/.test(code);
      if (!hasFn) return { ok: false, error: 'Python converter must define def convert_input(rows, ...): or def convert_output(source_rows, call_results):' };
    }
    return { ok: true, mode, script_format: fmt };
  }
  return { ok: false, error: `Unsupported converter mode "${mode}".` };
}

function evalRule(row, rule) {
  const val = String(row?.[rule.column] ?? '').trim();
  const cmp = String(rule.value ?? '').trim();
  if (!rule.column) return false;
  if (rule.op === 'equals') return val.toLowerCase() === cmp.toLowerCase();
  if (rule.op === 'contains') return val.toLowerCase().includes(cmp.toLowerCase());
  if (rule.op === 'not_in') {
    const list = splitCsv(cmp).map((x) => x.toLowerCase());
    const norm = val === '' ? 'blank' : val.toLowerCase();
    return !list.includes(norm);
  }
  if (rule.op === 'lt_today' || rule.op === 'within_days') {
    const dt = Date.parse(val);
    if (!Number.isFinite(dt)) return false;
    const diffDays = (dt - Date.now()) / 86400000;
    const limit = Number(cmp) || 0;
    return rule.op === 'lt_today' ? diffDays <= limit : diffDays >= 0 && diffDays <= limit;
  }
  return false;
}

function buildAgentInputMeta(agent, enrichments = []) {
  const active = (enrichments || []).filter((e) => e && e.enabled !== false);
  const lookupKeys = new Set(active.map((e) => String(e.lookup_key || '').trim()).filter(Boolean));
  const enrichedKeys = new Map();
  for (const e of active) {
    for (const f of e.common_fields || []) enrichedKeys.set(f, { mode: e.mode || 'single', name: e.name || e.lookup_key || 'Webhook' });
    if (e.mode === 'fanout') {
      for (const f of e.fanout_fields || []) enrichedKeys.set(f, { mode: 'fanout', name: e.name || e.lookup_key || 'Webhook' });
    }
  }
  return (agent?.input_variables || []).map((v) => {
    const enr = enrichedKeys.get(v.key);
    const source = v.source === 'enriched' || enr
      ? (enr?.mode === 'fanout' ? 'enriched_fanout' : 'enriched')
      : lookupKeys.has(v.key)
        ? 'lookup'
        : 'sheet';
    return { key: v.key, type: v.type || 'string', source, enrich_name: enr?.name || null };
  });
}

function applyEnrichmentToRows(agent, rows, enrichments = []) {
  const active = (enrichments || []).filter((e) => e && e.enabled !== false);
  if (!active.length) return rows.map((r) => ({ ...r }));
  return rows.map((r, idx) => {
    const out = { ...r };
    for (const e of active) {
      const lk = e.lookup_key || 'supplier_id';
      const val = String(out[lk] || e.sample_lookup_value || `ID-${idx + 1}`).trim();
      for (const f of e.common_fields || []) {
        if (out[f] !== undefined && String(out[f]).trim() !== '') continue;
        if (/phone|mobile|tel/i.test(f)) out[f] = `+91${deriveEnrichedPhone(val)}`;
        else if (/email/i.test(f)) out[f] = `${val.toLowerCase().replace(/[^a-z0-9]/g, '') || 'vendor'}@example.com`;
        else if (/kam/i.test(f)) out[f] = 'Priya Nair';
        else if (/plant_name/i.test(f)) out[f] = `Plant ${val}`;
        else if (/supplier_name/i.test(f)) out[f] = out.supplier_name || `Supplier ${val}`;
        else out[f] = `Enriched ${f} (${val})`;
      }
    }
    return out;
  });
}

function sampleRowsForInput(agent, mode, preset) {
  if (mode === 'builtin' && /saaniya_omt/.test(preset || '')) {
    const rows = [];
    for (let i = 1; i <= 46; i += 1) {
      const isClosed = i >= 33 && i <= 39;
      const isNonAcc = i >= 40;
      const supIdx = i <= 12 ? 6 : ((i - 1) % 5) + 1;
      rows.push({
        supplier_id: `2010${supIdx}`,
        supplier_name: i <= 12 ? 'Precision Fasteners Bulk Co' : `Vendor ${supIdx}`,
        spo_id: `1953${500 + i}`,
        spo_item_id: `1953${500 + i}-01`,
        Plant_Name: `Plant-${supIdx}`,
        MSN_Description: `Component SKU ${i}`,
        PO_Pending_Qty: '100',
        target_pickup_date: '2026-07-25',
        final_cdd: '2026-07-28',
        PO_Item_Status_Value: isClosed ? 'PICKUP_DONE' : isNonAcc ? 'OPEN' : 'ACCEPTANCE_PENDING',
        Supp_portal_status: isClosed ? '' : isNonAcc ? 'Accepted' : 'No Action',
      });
    }
    return rows;
  }
  if (mode === 'builtin' || /pi_open_lines/.test(preset || '')) {
    const rows = [];
    for (let i = 1; i <= 18; i += 1) {
      const first = i <= 6;
      rows.push({
        supplier_code: first ? 'S10042' : 'S10089',
        supplier_name: first ? 'Signode India Ltd' : 'Polyfab Containers',
        phone_number: first ? '9820411890' : '9819220410',
        contact_person: first ? 'Rajesh Kulkarni' : 'Anil Mehta',
        po_number: String(45001100 + i),
        po_item: '00010',
        item: first ? `Strapping Roll ${i}` : `HDPE Drum ${i}`,
        pending_qty: '250',
        due_date: '2026-12-10',
        artwork_status: 'approved',
      });
    }
    return rows;
  }
  return Array.from({ length: 12 }, (_, i) => {
    const row = {};
    for (const v of agent?.input_variables || []) {
      row[v.key] = v.sample || (v.type === 'number' ? '10' : v.type === 'date' ? '2026-12-15' : v.type === 'phone' ? '+91981110010' + (i % 9) : `${v.key}_${i + 1}`);
    }
    return row;
  });
}

export function runInputConverter(agent, rawRows, cfg = {}, opts = {}) {
  const mode = cfg.mode || 'none';
  const preset = cfg.preset || '';
  const enrichments = opts.enrichments || (agent?.data_enrichment?.enabled ? [agent.data_enrichment] : []);
  const usingSample = !Array.isArray(rawRows) || !rawRows.length;
  const rowsInput = usingSample ? sampleRowsForInput(agent, mode, preset) : rawRows;
  const enrichedRows = applyEnrichmentToRows(agent, rowsInput, enrichments);

  let active = [];
  let skipped = [];
  let groups = [];
  let label = 'Direct pass-through';
  let sourceShape = `Uploaded workbook (${rowsInput.length} rows)`;
  let targetShape = `Echo agent inputs (${agent?.input_variables?.length || 0} fields)`;
  let previewRows = [];

  if (mode === 'builtin' && /saaniya_omt/.test(preset)) {
    label = 'Saaniya OMT Acceptance';
    sourceShape = 'Overall OMT Sheet (42 strict OMT cols, 1 row per PO line item)';
    targetShape = 'Acceptance Calls Only (non-acceptance/closed filtered out, phone enriched by supplier_id, grouped per supplier)';
    for (let i = 0; i < enrichedRows.length; i += 1) {
      const r = enrichedRows[i];
      const why = acceptanceSkipReason(r);
      if (why) skipped.push({ row: i + 1, reason: why, row_data: r });
      else active.push({ _orig_row_idx: i + 1, ...r });
    }
    const bySup = new Map();
    for (const r of active) {
      const k = String(r.supplier_id || r.supplier_name || `row-${r._orig_row_idx}`);
      if (!bySup.has(k)) bySup.set(k, []);
      bySup.get(k).push(r);
    }
    for (const [k, items] of bySup) {
      groups.push({ key: k, flow: items.length > 10 ? '1f_BULK_PO' : 'ACCEPTANCE', items });
    }
    previewRows = groups.slice(0, 6).map((g) => ({
      supplier_id: g.key,
      supplier_name: g.items[0]?.supplier_name || '',
      spo_count: g.items.length,
      phone: deriveEnrichedPhone(g.key),
      decision: g.items.length > 10 ? 'ACCEPTANCE (Bulk Portal) -> Dial' : 'ACCEPTANCE -> Dial',
    }));
  } else if (mode === 'builtin' && /pi_open_lines/.test(preset)) {
    label = 'PI Open Lines -> Single-Row';
    sourceShape = 'PI Open PO Lines workbook (1 row per schedule line)';
    targetShape = 'Echo Campaign_Calls (Single-Row-Single-Call: max 8 lines/call, urgency sorted)';
    for (let i = 0; i < enrichedRows.length; i += 1) {
      const r = enrichedRows[i];
      if (Number(r.pending_qty ?? r.Pending_Qty ?? 1) <= 0) skipped.push({ row: i + 1, reason: 'Zero pending qty', row_data: r });
      else active.push({ _orig_row_idx: i + 1, derived_flow: r.artwork_status && r.artwork_status !== 'approved' ? 'artwork_hold' : 'dispatch_confirm', ...r });
    }
    const bySup = new Map();
    for (const r of active) {
      const k = String(r.supplier_code || r.phone_number || `row-${r._orig_row_idx}`);
      if (!bySup.has(k)) bySup.set(k, []);
      bySup.get(k).push(r);
    }
    let bIdx = 1;
    for (const [k, items] of bySup) {
      const totalParts = Math.ceil(items.length / 8);
      for (let p = 0; p < totalParts; p += 1) {
        const chunk = items.slice(p * 8, p * 8 + 8);
        groups.push({
          key: `PI_B0${bIdx++}_${k}`,
          call_sequence: `${p + 1} of ${totalParts}`,
          items: chunk,
        });
      }
    }
    previewRows = groups.slice(0, 6).map((g) => ({
      call_batch_id: g.key,
      supplier_code: g.items[0]?.supplier_code || '',
      supplier_name: g.items[0]?.supplier_name || '',
      phone_number: g.items[0]?.phone_number || '',
      lines_in_call: g.items.length,
      call_sequence: g.call_sequence,
    }));
  } else if (mode === 'builder' || mode === 'script') {
    const fmt = mode === 'script' ? (cfg.script_format === 'json' ? 'json' : cfg.script_format === 'yaml' ? 'yaml' : 'python') : 'builder';
    const spec = mode === 'script' ? parseScriptSpec(fmt, cfg.script_code) : null;
    const b = mode === 'builder'
      ? (cfg.builder || {})
      : {
          skip_column: spec?.filter?.skip_column || '',
          skip_values: splitCsv(spec?.filter?.skip_values).join(', '),
          classify_rules: spec?.classify_rules || [],
          cardinality: spec?.grouping?.cardinality || 'N:1',
          group_by: splitCsv(spec?.grouping?.group_by).join(', ') || 'supplier_code',
          max_items_per_call: Number(spec?.grouping?.max_items_per_call) || 8,
          overflow: spec?.grouping?.overflow || 'split',
          preserve_orig_row_idx: spec?.ingest?.preserve_orig_row_idx !== false,
        };
    label = mode === 'builder' ? 'Visual builder' : `${fmt.toUpperCase()} script`;
    const skipCol = String(b.skip_column || '').trim();
    const skipVals = new Set(splitCsv(b.skip_values).map((s) => s.toLowerCase()));
    const rules = Array.isArray(b.classify_rules) ? b.classify_rules : [];
    const groupKeys = splitCsv(b.group_by);
    const maxItems = Math.max(1, Number(b.max_items_per_call) || 8);
    const firstFlow = rules[0]?.set_flow || 'default_flow';

    sourceShape = mode === 'builder'
      ? `Raw workbook (${skipCol ? `skip ${skipCol} in [${b.skip_values || ''}]` : 'no skip filter'})`
      : `Uploaded workbook (${fmt.toUpperCase()} script · ${String(cfg.script_code || '').split(/\r?\n/).length} lines)`;
    targetShape = `${b.cardinality || 'N:1'} Campaign_Calls (group by [${groupKeys.join(', ') || 'row'}], max ${maxItems}/call, ${b.overflow || 'split'})`;

    for (let i = 0; i < enrichedRows.length; i += 1) {
      const r = enrichedRows[i];
      if (skipCol && skipVals.has(String(r[skipCol] ?? '').trim().toLowerCase())) {
        skipped.push({ row: i + 1, reason: `Skipped by rule: ${skipCol}=${r[skipCol]}`, row_data: r });
        continue;
      }
      if (agent?.input_plan?.acceptance_only) {
        const why = acceptanceSkipReason(r);
        if (why) { skipped.push({ row: i + 1, reason: why, row_data: r }); continue; }
      }
      let flow = firstFlow;
      for (const rl of rules) {
        if (evalRule(r, rl)) { flow = rl.set_flow || flow; break; }
      }
      active.push({ ...(b.preserve_orig_row_idx !== false ? { _orig_row_idx: i + 1 } : {}), _flow: flow, ...r });
    }
    const byKey = new Map();
    for (const r of active) {
      const k = groupKeys.length ? groupKeys.map((gk) => String(r[gk] ?? '').trim()).filter(Boolean).join('|') || `row-${r._orig_row_idx || active.indexOf(r)}` : `row-${active.indexOf(r) + 1}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(r);
    }
    let idx = 1;
    for (const [k, list] of byKey) {
      const chunks = b.overflow === 'bulk_flag' ? [list] : Array.from({ length: Math.ceil(list.length / maxItems) }, (_, p) => list.slice(p * maxItems, p * maxItems + maxItems));
      for (const ch of chunks) groups.push({ key: k, id: `${mode === 'script' ? 'BATCH' : 'BLD'}_0${idx++}`, flow: ch[0]?._flow || firstFlow, items: ch });
    }
    previewRows = groups.slice(0, 6).map((g) => (
      mode === 'builder'
        ? { call_batch_id: g.id, group_by: groupKeys.join(', ') || 'row', flow: g.flow, items_in_call: g.items.length, orig_row_lineage: b.preserve_orig_row_idx !== false ? 'preserved' : 'off' }
        : { call_batch_id: g.id, group_key: `${groupKeys[0] || 'key'}: ${g.key}`, items_count: g.items.length, flow: g.flow }
    ));
  } else if (mode === 'webhook') {
    label = 'External webhook';
    sourceShape = `Raw workbook -> ${cfg.webhook_url || 'Webhook'}`;
    targetShape = 'Normalized Echo Campaign_Calls via webhook';
    active = enrichedRows.map((r, i) => ({ _orig_row_idx: i + 1, ...r }));
    const groupKey = agent?.input_plan?.group_by || '';
    const byKey = new Map();
    for (const r of active) {
      const k = (groupKey && r[groupKey]) ? String(r[groupKey]) : `ROW_${r._orig_row_idx}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(r);
    }
    let i = 1;
    for (const [k, items] of byKey) groups.push({ key: k, id: `WH_${String(i++).padStart(2, '0')}`, items });
    previewRows = groups.slice(0, 6).map((g) => ({ call_id: g.id, group_key: g.key, items_in_call: g.items.length, mapped_fields: agent?.input_variables?.length || Object.keys(g.items[0] || {}).length }));
  } else {
    // mode === 'none'
    label = 'Direct pass-through';
    for (let i = 0; i < enrichedRows.length; i += 1) {
      const r = enrichedRows[i];
      if (agent?.input_plan?.acceptance_only) {
        const why = acceptanceSkipReason(r);
        if (why) { skipped.push({ row: i + 1, reason: why, row_data: r }); continue; }
      }
      active.push({ _orig_row_idx: i + 1, ...r });
    }
    const groupKey = agent?.input_plan?.mode === 'group' ? (agent.input_plan.group_by || 'supplier_id') : '';
    const byKey = new Map();
    for (const r of active) {
      const k = (groupKey && r[groupKey]) ? String(r[groupKey]) : `ROW_${r._orig_row_idx}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(r);
    }
    for (const [k, items] of byKey) groups.push({ key: k, items });
    previewRows = groups.slice(0, 6).map((g, idx) => ({
      call_seq: idx + 1,
      group_key: g.key,
      items_in_call: g.items.length,
    }));
  }

  const inputMeta = buildAgentInputMeta(agent, enrichments);
  const sampleCols = (agent?.input_variables || []).slice(0, 8).map((v) => v.key);
  const agentInputsPreview = groups.slice(0, 8).map((g) => {
    const first = g.items[0] || {};
    const phone = first.phone_number || first.contact_phone || (first.supplier_id ? `+91${deriveEnrichedPhone(first.supplier_id)}` : '');
    const obj = { _call_target: g.key, _rows_in_call: g.items.length, ...(phone ? { _dial_phone: phone } : {}) };
    for (const k of sampleCols) obj[k] = first[k] ?? '';
    return obj;
  });

  const stats = {
    source_rows: rowsInput.length,
    skipped: skipped.length,
    filtered_out: skipped.length,
    active_rows: active.length,
    ...(mode === 'builtin' && /saaniya_omt/.test(preset) ? { acceptance_rows: active.length } : {}),
    calls_generated: groups.length,
    max_items_per_call: agent?.input_plan?.max_rows || 8,
  };

  return {
    ok: true,
    validated: true,
    applied: mode !== 'none' || skipped.length > 0 || enrichments.some((e) => e.enabled),
    side: 'input',
    mode,
    preset,
    label,
    latency_ms: mode === 'webhook' ? 185 : 38,
    source_shape: sourceShape,
    target_shape: targetShape,
    summary: skipped.length
      ? `${label}: ${rowsInput.length} row(s) read → ${skipped.length} filtered out → ${active.length} active row(s) grouped into ${groups.length} outbound call(s).`
      : `${label}: ${rowsInput.length} row(s) grouped into ${groups.length} outbound call(s).`,
    stats,
    enrichment: enrichments.some((e) => e.enabled !== false)
      ? {
          enabled: true,
          count: enrichments.filter((e) => e.enabled !== false).length,
          lookup_key: enrichments[0]?.lookup_key || 'supplier_id',
          mode: enrichments[0]?.mode || 'single',
          enriched_fields: inputMeta.filter((c) => c.source === 'enriched' || c.source === 'enriched_fanout').map((c) => c.key),
        }
      : { enabled: false, count: 0, lookup_key: '', mode: 'single', enriched_fields: [] },
    agent_input_columns: inputMeta,
    agent_inputs_preview: agentInputsPreview,
    preview_rows: previewRows,
  };
}

function evalOutputFilter(row, expr) {
  const f = String(expr || '*').trim();
  if (!f || f === '*' || f === 'kpi_rollup') return true;
  const ne = /^([A-Za-z0-9_ ]+)\s*!=\s*(.+)$/.exec(f);
  if (ne) {
    const [, col, val] = ne;
    const actual = String(row?.[col.trim()] ?? '').trim().toLowerCase();
    const target = val.trim().toLowerCase();
    return actual !== '' && actual !== target;
  }
  const eq = /^([A-Za-z0-9_ ]+)\s*==?\s*(.+)$/.exec(f);
  if (eq) {
    const [, col, val] = eq;
    const actual = String(row?.[col.trim()] ?? '').trim().toLowerCase();
    return actual === val.trim().toLowerCase();
  }
  const inf = /^([A-Za-z0-9_ ]+)\s+in\s+(.+)$/i.exec(f);
  if (inf) {
    const [, col, list] = inf;
    const actual = String(row?.[col.trim()] ?? '').trim().toLowerCase();
    return splitCsv(list).map((x) => x.toLowerCase()).includes(actual);
  }
  return true;
}

function formatRawOutcomeArray(arr) {
  if (!Array.isArray(arr) || !arr.length) return '';
  const summary = arr.slice(0, 4).map((r, i) => {
    const id = r?.spo_id || r?.po_number || r?.po || `#${i + 1}`;
    const st = r?.outcome_status || r?.dispatch_status || r?.status || 'captured';
    return `${id}: ${st}`;
  }).join('; ');
  return arr.length > 4 ? `${summary} (+${arr.length - 4} more)` : summary;
}

function buildRawCallOutputs(agent, campaign, rawCallRows = []) {
  const outVars = agent?.output_variables || [];
  const baseCols = [...new Set(['primary_id', 'contact', 'phone', 'status', ...outVars.map((v) => v.key)])];
  const contacts = Array.isArray(campaign?.contacts) ? campaign.contacts : [];
  const rows = contacts.map((x) => {
    const outs = x.outputs || {};
    const rec = {
      primary_id: x.primary_id || '',
      contact: x.name || '',
      phone: x.phone || '',
      status: x.status || 'pending',
    };
    for (const v of outVars) {
      if (v.key === 'status' && rec.status) continue;
      const val = outs[v.key];
      if (Array.isArray(val)) {
        rec[v.key] = formatRawOutcomeArray(val);
      } else if (typeof val === 'string' && /_json$/i.test(v.key) && /^\s*[\[{]/.test(val)) {
        try {
          const parsed = JSON.parse(val);
          rec[v.key] = Array.isArray(parsed) ? `${parsed.length} item(s): ${formatRawOutcomeArray(parsed)}` : val;
        } catch {
          rec[v.key] = val;
        }
      } else if (val && typeof val === 'object') {
        rec[v.key] = JSON.stringify(val);
      } else {
        rec[v.key] = val ?? '';
      }
    }
    return rec;
  });
  return { columns: baseCols, rows: rows.length ? rows : rawCallRows, total: rows.length || rawCallRows.length };
}

export function runOutputConverter(agent, campaign, rawCallRows, fileRes, cfg = {}) {
  const mode = cfg.mode || 'none';
  const preset = cfg.preset || '';
  const hasRealRows = Array.isArray(fileRes?.rows) && fileRes.rows.length > 0;

  const raw = campaign
    ? buildRawCallOutputs(agent, campaign, rawCallRows)
    : {
        columns: ['primary_id', 'contact', 'status', ...(agent?.output_variables || []).map((v) => v.key)],
        rows: [
          { primary_id: 'SAMPLE_1', contact: 'Vendor Sample', status: 'completed', call_status: 'Connected / Live Conversation' },
        ],
        total: 1,
      };

  const baseHead = hasRealRows
    ? fileRes.head
    : mode === 'builtin' && /saaniya_call_results/.test(preset)
      ? [...SAANIYA_OMT_COLS, ...SAANIYA_EXPORT_COLS]
      : ['supplier_code', 'po_number', 'po_item', 'call_status', 'dispatch_status', 'committed_schedule_out', 'escalate_to', 'agent_remarks'];

  const baseRows = hasRealRows
    ? fileRes.rows.map((r) => {
        const obj = {};
        for (const k of baseHead) obj[k] = r[k] ?? '';
        return obj;
      })
    : mode === 'builtin' && /saaniya_call_results/.test(preset)
      ? Array.from({ length: 46 }, (_, i) => ({
          spo_id: `1953${501 + i}`,
          supplier_id: `2010${(i % 6) + 1}`,
          summary: i >= 32 ? 'Filtered out non-acceptance row' : `Confirmed PO 1953${501 + i}`,
          'call status': i >= 32 ? 'Filtered Out' : 'Connected / Live Conversation',
          'status reason': i >= 32 ? 'Supp_portal_status=Accepted' : '',
          'outcome status': i >= 32 ? 'Not In Scope' : i === 10 ? 'Rejected' : 'Accepted',
          'follow up required': i === 10 ? 'Yes' : 'No',
          accepted: i >= 32 || i === 10 ? 'No' : 'Yes',
          rejected: i === 10 ? 'Yes' : 'No',
          'reject reason': i === 10 ? 'MOQ mismatch' : '',
          'accept schedule': i >= 32 || i === 10 ? '' : '2026-07-25',
        }))
      : [
          { supplier_code: 'S10042', po_number: '45001129', po_item: '00010', call_status: 'Answered', dispatch_status: 'scheduled', committed_schedule_out: '2026-12-05:500', escalate_to: 'none', agent_remarks: 'Confirmed on schedule' },
          { supplier_code: 'S10089', po_number: '45001130', po_item: '00020', call_status: 'Answered', dispatch_status: 'rescheduled', committed_schedule_out: '2026-12-14:250', escalate_to: 'buyer', agent_remarks: 'Escalated — Delay > 7d' },
          { supplier_code: 'S10095', po_number: '45001131', po_item: '00010', call_status: 'Answered', dispatch_status: 'dispatched', committed_schedule_out: '2026-11-30:300', escalate_to: 'none', agent_remarks: 'Already dispatched via VRL' },
          { supplier_code: 'S10099', po_number: '45001132', po_item: '00010', call_status: 'Answered', dispatch_status: 'quality_hold', committed_schedule_out: '', escalate_to: 'quality', agent_remarks: 'QC colour mismatch on 200 pcs' },
          { supplier_code: 'S10101', po_number: '45001133', po_item: '00010', call_status: 'Not picked', dispatch_status: 'not_covered', committed_schedule_out: '', escalate_to: 'none', agent_remarks: 'Retry scheduled after no answer' },
        ];

  let label = 'Direct results sheet';
  let sheetViews = [];
  let sourceShape = `Echo Agent Outputs (${raw.total} call record(s))`;
  let targetShape = 'Flattened row-level spreadsheet';

  if (mode === 'builtin' && /saaniya_call_results/.test(preset)) {
    label = 'Saaniya OMT 42+9 Output';
    sourceShape = `Echo Call Outputs (${raw.total} call(s))`;
    targetShape = 'Overall OMT Output (42 OMT cols + summary, call status, status reason, outcome status, follow up required, accepted, rejected, reject reason, accept schedule)';
    sheetViews = [{
      name: 'Results (42 OMT cols + 9 Outcome cols)',
      columns: hasRealRows ? baseHead : [...SAANIYA_OMT_COLS.slice(0, 4), 'spo_id', 'supplier_id', ...SAANIYA_EXPORT_COLS],
      rows: baseRows,
    }];
  } else if (mode === 'builtin' && /pi_call_results/.test(preset)) {
    label = 'PI 7-Sheet SOW v1.2 Output';
    sourceShape = `Echo Call Outputs (${raw.total} call(s), line_outcomes_json)`;
    targetShape = '4_PI_Final_Output_Campaign_Result.xlsx (7 SOW sheets)';
    const stKey = baseHead.includes('dispatch_status') ? 'dispatch_status' : 'row_state';
    const escRows = baseRows.filter((r) => (r.escalate_to && r.escalate_to !== 'none') || /delay|hold|dispute|reject/i.test(String(r[stKey] || '')));
    const dispRows = baseRows.filter((r) => /dispatch/i.test(String(r[stKey] || '')));
    const qualRows = baseRows.filter((r) => /quality|batch_rejected/i.test(String(r[stKey] || '')));
    const missRows = baseRows.filter((r) => /not_covered|not_discussed|skipped/i.test(String(r[stKey] || '')) || /not picked|busy|invalid/i.test(String(r.call_status || '')));
    const kpiRows = [{
      total_lines: baseRows.length,
      total_calls: raw.total,
      dispatched_lines: dispRows.length,
      escalated_lines: escRows.length,
      quality_holds: qualRows.length,
      not_covered_or_unreached: missRows.length,
    }];
    sheetViews = [
      { name: 'Executive Summary', columns: Object.keys(kpiRows[0]), rows: kpiRows },
      { name: 'Campaign Summary', columns: raw.columns, rows: raw.rows },
      { name: 'Escalations & Risks', columns: baseHead, rows: escRows },
      { name: 'Call Audit Trail', columns: raw.columns, rows: raw.rows },
      { name: 'Consolidated Line Output', columns: baseHead, rows: baseRows },
      { name: 'Unanswered & Retries', columns: baseHead, rows: missRows },
      { name: 'Raw Transcripts', columns: ['primary_id', 'contact', 'phone', 'status'], rows: raw.rows.map((r) => ({ primary_id: r.primary_id, contact: r.contact, phone: r.phone, status: r.status })) },
    ];
  } else if (mode === 'builder' || mode === 'script') {
    const fmt = mode === 'script' ? (cfg.script_format === 'json' ? 'json' : cfg.script_format === 'yaml' ? 'yaml' : 'python') : 'builder';
    const spec = mode === 'script' ? parseScriptSpec(fmt, cfg.script_code) : null;
    const b = mode === 'builder'
      ? (cfg.builder || {})
      : {
          export_mode: spec?.export_mode || 'append_to_original',
          unanswered_status: spec?.unanswered_default_status || 'No Response / Unreachable',
          sheets: Array.isArray(spec?.sheets) && spec.sheets.length ? spec.sheets : [],
          include_kpi_dashboard: spec?.include_kpi_dashboard !== false,
        };
    label = mode === 'builder' ? 'Visual Output Builder' : `${fmt.toUpperCase()} Output Script`;
    const expMode = b.export_mode === 'multi_sheet_views' ? 'multi_sheet_views' : 'append_to_original';
    targetShape = expMode === 'multi_sheet_views' ? `Multi-sheet filtered views` : 'Original columns preserved + appended AI columns';

    if (expMode === 'multi_sheet_views') {
      const defs = Array.isArray(b.sheets) && b.sheets.length
        ? b.sheets
        : [{ name: 'All Results', filter: '*', columns: 'all' }];
      sheetViews = defs.filter((s) => s && s.name).map((s) => {
        const reqCols = splitCsv(s.columns);
        const cols = (!reqCols.length || reqCols[0] === '*' || reqCols[0] === 'all' || reqCols[0] === 'all_60_sow_columns')
          ? baseHead
          : reqCols.filter((c) => baseHead.includes(c) || baseRows.some((r) => c in r));
        const filtered = baseRows.filter((r) => evalOutputFilter(r, s.filter));
        return { name: s.name, columns: cols.length ? cols : baseHead, rows: filtered };
      });
      if (b.include_kpi_dashboard) {
        sheetViews.push({
          name: 'KPI_Summary_Dashboard',
          columns: ['metric', 'value'],
          rows: [
            { metric: 'Total Source Rows', value: baseRows.length },
            { metric: 'Total Calls Placed', value: raw.total },
            { metric: 'Unanswered Fallback', value: b.unanswered_status || 'No Response' },
          ],
        });
      }
    } else {
      sheetViews = [{ name: 'Original_Columns_Plus_AI', columns: baseHead, rows: baseRows }];
      if (b.include_kpi_dashboard) {
        sheetViews.push({
          name: 'KPI_Summary_Dashboard',
          columns: ['metric', 'value'],
          rows: [{ metric: 'Rows Exported', value: baseRows.length }, { metric: 'Calls Processed', value: raw.total }],
        });
      }
    }
  } else {
    label = mode === 'webhook' ? 'External Output Webhook' : 'Standard Results Export';
    targetShape = mode === 'webhook' ? `Formatted via ${cfg.webhook_url || 'Webhook'}` : 'Flattened row-level spreadsheet';
    sheetViews = [{ name: 'Results', columns: baseHead, rows: baseRows }];
  }

  const primaryView = sheetViews[0] || { columns: baseHead, rows: baseRows };
  const sheetNames = sheetViews.map((s) => s.name);
  return {
    ok: true,
    validated: true,
    side: 'output',
    mode,
    preset,
    label,
    latency_ms: mode === 'webhook' ? 210 : 42,
    source_shape: sourceShape,
    target_shape: targetShape,
    summary: `${label}: transformed ${raw.total} call(s) across ${baseRows.length} row(s) into ${sheetViews.length} output view(s).`,
    stats: {
      calls_in: raw.total,
      rows_enriched: baseRows.length,
      rows_exported: baseRows.length,
      lines_unpacked: baseRows.length,
      new_columns: agent?.key === 'saaniya3_0_post_po_acceptance' ? 9 : baseHead.length,
      sheets_generated: sheetViews.length,
      total_columns: primaryView.columns.length,
    },
    sheets: sheetNames,
    sheet_views: sheetViews,
    columns: primaryView.columns,
    rows: baseRows,
    raw,
    preview_rows: primaryView.rows.slice(0, 6),
  };
}
