export const PANEL_CSS = `
  :host { display: grid; gap: var(--ds-s-4, 14px); min-width: 0; align-content: start; }
  :host([hidden]) { display: none; }
  h3 { margin: 0; font-size: var(--ds-fs-md, 14px); }
  h4 { margin: 0; font-size: var(--ds-fs-xs, 11px); letter-spacing: .06em; text-transform: uppercase; color: var(--ds-text-muted); }
  p { margin: 0; line-height: 1.5; }
  .muted { color: var(--ds-text-muted); font-size: var(--ds-fs-sm, 12.5px); }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .grow { flex: 1 1 auto; }
  .box { display: grid; gap: 8px; min-width: 0; padding: 12px; border: 1px solid var(--ds-border); border-radius: var(--ds-r-lg); background: var(--ds-surface); }
  .warn { border-color: var(--ds-warning-border); background: var(--ds-warning-bg); color: var(--ds-warning-fg); }
  .proto { border-style: dashed; background: var(--ds-surface-sunken); }
  .choice { display: flex; gap: 8px; align-items: flex-start; cursor: pointer; }
  .choice input { margin-top: 3px; }
  .choice b { display: block; font-size: var(--ds-fs-sm, 12.5px); }
  .mono { font-family: var(--ds-font-mono, ui-monospace, monospace); font-size: 12px; }
  .val { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; }
  pre { margin: 0; padding: 10px; max-height: 220px; overflow: auto; border-radius: var(--ds-r-md); background: var(--ds-surface-sunken); border: 1px solid var(--ds-border); font-size: 11.5px; }
  .scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: var(--ds-fs-sm, 12.5px); }
  th { text-align: left; font-size: var(--ds-fs-xs, 11px); color: var(--ds-text-muted); font-weight: 600; padding: 6px 8px; white-space: nowrap; }
  td { padding: 6px 8px; border-top: 1px solid var(--ds-border); vertical-align: top; }
  td.num, th.num { text-align: right; }
  tr.click { cursor: pointer; }
  tr.click:hover td { background: var(--ds-surface-sunken); }
  .select { min-height: var(--ds-control-sm, 30px); width: auto; }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; }
  .stats b { display: block; font-size: var(--ds-fs-lg, 18px); }
`;
