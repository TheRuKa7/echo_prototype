export interface HookField { key: string; required: boolean; note: string }
export interface HookLogRow { ref: string; time: string; request_id: string; sent: number; accepted: number; rejected: { row: number; primary_id: string; reason: string }[]; code: number; result: string; tone: 'ok' | 'bad'; kind: 'accepted' | 'refused' | 'test'; campaign_id?: string }
export interface HookWaitingRow { name: string; phone: string; primary_id: string; request_id: string; received: string; replaced: boolean }
export interface HookSchedule { every: 'daily' | 'weekly'; weekday: number; hour: number; minute: number }
export interface HookProblem { kind: 'run' | 'refused'; text: string }

export interface HookView {
  setup: boolean; on: boolean; pill: string; problem: HookProblem | null;
  mode: 'adhoc' | 'scheduled'; schedule: HookSchedule; schedule_text: string;
  path: string; key_hint: string; key_created: string;
  fields: HookField[]; body: unknown; body_changed: { added: string[]; removed: string[] } | null;
  next_run: string | null; waiting: { contacts: number; requests: number; rows: HookWaitingRow[] };
  log: HookLogRow[];
  /** Only in the reply that creates or replaces a key: it is never sent again. */
  new_key?: string;
  message?: string;
}

export interface ReportTotals { contacts: number; made: number; answered: number; successful: number; not_reached: number; retrying: number; rejected: number }

export interface ReportEmailsView {
  on: boolean; emails: string[]; max: number; campaigns_today: number; next: string;
  sends: { date: string; sent: number; failed: { email: string; reason: string }[] }[];
  preview: { subject: string; total: ReportTotals; lines: (ReportTotals & { name: string })[] };
  errors?: string[];
  message?: string;
}
