import { HintComponent } from '../../components/hint/hint.component';
import { Component, inject, signal, computed, OnInit, OnDestroy, ViewChild, ElementRef } from '@angular/core';
import { EchoMarkComponent } from '../../components/echo-mark/echo-mark.component';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { environment } from '../../../environments/environment';
import { ApiService } from '../../services/api.service';
import { AudioService, TranscriptEntry, SessionEvent } from '../../services/audio.service';
import { IconComponent } from '../../components/icon/icon.component';
import { RecordingComponent } from './recording.component';
import { toE164, isValidE164 } from '../../utils/phone';
import { clock } from '../../utils/format';
import { EnginePanelComponent, EngineConfig, DEFAULT_ENGINE } from '../../components/engine-panel/engine-panel.component';

export interface ModelEntry {
  id: string;
  label: string;
  vendor: string;
  latency_ms?: number;
  cost_per_min?: number;
  voices?: string[];
}

const FALLBACK_VOICE_META: Record<string, { desc: string; recommended?: boolean }> = {
  'Kore': { desc: 'Warm', recommended: true },
  'Aoede': { desc: 'Clear' },
  'Leda': { desc: 'Calm' },
  'Zephyr': { desc: 'Bright' },
  'Puck': { desc: 'Lively' },
  'Charon': { desc: 'Deep' },
  'Fenrir': { desc: 'Firm' },
  'Orus': { desc: 'Steady' },
  'marin': { desc: 'Natural', recommended: true },
  'cedar': { desc: 'Warm' },
  'alloy': { desc: 'Neutral' },
  'ash': { desc: 'Crisp' },
  'ballad': { desc: 'Smooth' },
  'coral': { desc: 'Friendly' },
  'sage': { desc: 'Calm' },
  'shimmer': { desc: 'Bright' },
  'verse': { desc: 'Polished' },
  'Ara': { desc: 'Warm', recommended: true },
  'Eve': { desc: 'Crisp' },
  'Leo': { desc: 'Steady' },
  'Rex': { desc: 'Deep' },
  'Sal': { desc: 'Calm' },
  'tiffany': { desc: 'Clear', recommended: true },
  'matthew': { desc: 'Steady' },
  'amy': { desc: 'Warm' },
  'anushka': { desc: 'Warm', recommended: true },
  'anushka (female)': { desc: 'Warm', recommended: true },
  'manisha': { desc: 'Clear' },
  'manisha (female)': { desc: 'Clear' },
  'vidya': { desc: 'Calm' },
  'vidya (female)': { desc: 'Calm' },
  'arya': { desc: 'Bright' },
  'arya (female)': { desc: 'Bright' },
  'abhilash': { desc: 'Steady' },
  'abhilash (male)': { desc: 'Steady' },
  'karun': { desc: 'Deep' },
  'karun (male)': { desc: 'Deep' },
  'hitesh': { desc: 'Crisp' },
  'hitesh (male)': { desc: 'Crisp' },
  'thalia': { desc: 'Warm', recommended: true },
  'andromeda': { desc: 'Clear' },
  'helena': { desc: 'Calm' },
  'apollo': { desc: 'Deep' },
  'arcas': { desc: 'Steady' },
  'en-IN-NeerjaNeural': { desc: 'Warm', recommended: true },
  'en-IN-PrabhatNeural': { desc: 'Clear' },
  'hi-IN-SwaraNeural': { desc: 'Natural', recommended: true },
};

const STS_METRICS: Record<string, { latency: string; cost: string; latency_ms: number; cost_per_min: number }> = {
  'gemini-live-2.5-flash': { latency: 'Native ~580 ms audio-to-audio', cost: '₹4.08 / min', latency_ms: 580, cost_per_min: 0.048 },
  'gemini-3.8-live': { latency: 'Native ~490 ms audio-to-audio', cost: '₹4.42 / min', latency_ms: 490, cost_per_min: 0.052 },
  'gemini-3.8-live-thinking': { latency: 'Extended ~880 ms thinking turn', cost: '₹6.63 / min', latency_ms: 880, cost_per_min: 0.078 },
};

const ACRONYMS = new Set(['po', 'id', 'sku', 'gst', 'gstin', 'eta', 'otp', 'url', 'dnd', 'api', 'uom', 'msn', 'spo', 'rfq', 'kyc', 'cdd', 'qc', 'sr']);

@Component({
  selector: 'app-call-console',
  standalone: true,
  imports: [EchoMarkComponent, HintComponent, FormsModule, IconComponent, RecordingComponent, EnginePanelComponent],
  templateUrl: './call-console.component.html',
})
export class CallConsoleComponent implements OnInit, OnDestroy {
  /** contact_name becomes Contact name; preserves PO, ID, SKU, etc. */
  niceKey(k: string): string {
    const words = String(k || '').replace(/_/g, ' ').trim().split(/\s+/).filter(Boolean);
    return words.map((w, i) => ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w.toLowerCase())).join(' ');
  }
  showTechLatency = signal(false);
  audio = inject(AudioService);
  private api = inject(ApiService);
  private route = inject(ActivatedRoute);
  @ViewChild('scrollRef') scrollRef!: ElementRef;

  meterBars = Array.from({ length: 11 });
  clockFn = clock;
  /** Shown in the hint; a literal in the template would be read as interpolation. */
  tokenExample = '{{tokens}}';

  agents = signal<any[]>([]);
  channels = signal<any[]>([{ key: 'webrtc', label: 'Browser mic', configured: true }]);
  telephony = signal<any>({});

  /**
   * The console dials an agent directly.
   *
   * It used to pick a campaign and take the agent from it, which meant a test
   * call needed a campaign to exist first, and made the Ozonetel route a property
   * of the campaign. Both now come from the agent.
   */
  agentKey = '';
  channelKey = 'webrtc';
  voiceKey = '';
  phoneRaw = '';
  /**
   * Console-only test knobs for the native bridge — not agent config. Sent on
   * both WebRTC (start) and Ozonetel (dial) calls placed from this page; a
   * bulk campaign dial never touches this component and keeps today's exact
   * behaviour. Empty modelKey means "whatever the agent is configured for";
   * a non-empty value overrides it for this call only, so a model can be
   * tried without touching the agent's own settings.
   */
  modelKey = '';
  models = [{ key: '', label: 'Default (agent-configured)' }, { key: 'gemini-3.8-live', label: 'Gemini 3.8 Live (API key)' }];
  useSilero = true;
  // Compact console: call data and voice and model open in modals.
  dataOpen = signal(false);
  engineOpen = signal(false);
  /** On: the engine settings below override the agent's for this test call only. */
  override = signal(false);
  cascadeStage = signal<'stt' | 'llm' | 'tts'>('stt');
  engine = signal<EngineConfig>({ ...DEFAULT_ENGINE });
  catalog = signal<Record<string, any>>({});
  readonly LANGS = [
    ['en-IN', 'English (India)'], ['hi-IN', 'Hindi'], ['hinglish', 'Hinglish'],
    ['ta-IN', 'Tamil'], ['te-IN', 'Telugu'], ['mr-IN', 'Marathi'], ['bn-IN', 'Bengali'],
    ['gu-IN', 'Gujarati'], ['kn-IN', 'Kannada'], ['en-US', 'English (US)'],
  ] as const;
  presets = computed(() => ((this.catalog()['presets'] || []) as any[]).filter((p) => p.key !== 'custom'));
  cascadePresets = computed(() => this.presets().filter((p: any) => (p.engine?.mode || 'pipeline') !== 's2s'));
  stsModels = computed(() => this.modelList('s2s'));

  modelMetric(kind: 's2s' | 'stt' | 'llm' | 'tts', m?: ModelEntry | null): { latencyMs: number; costPerMin: number; latPct: number; costPct: number } {
    const fallbackLat = kind === 's2s' ? 580 : kind === 'stt' ? 160 : kind === 'llm' ? 450 : 200;
    const fallbackCost = kind === 's2s' ? 0.052 : kind === 'stt' ? 0.007 : kind === 'llm' ? 0.012 : 0.015;
    const latencyMs = m?.latency_ms ?? STS_METRICS[m?.id || '']?.latency_ms ?? fallbackLat;
    const costPerMin = m?.cost_per_min ?? STS_METRICS[m?.id || '']?.cost_per_min ?? fallbackCost;
    const latMax = kind === 's2s' ? 1100 : kind === 'llm' ? 950 : 350;
    const costMax = kind === 's2s' ? 0.13 : 0.05;
    return {
      latencyMs,
      costPerMin,
      latPct: Math.max(10, Math.min(100, Math.round((latencyMs / latMax) * 100))),
      costPct: Math.max(10, Math.min(100, Math.round((costPerMin / costMax) * 100))),
    };
  }

  stageSummary = computed(() => {
    const e = this.engine();
    const sttM = this.modelList('stt').find((x) => x.id === e.stt);
    const llmM = this.modelList('llm').find((x) => x.id === e.llm);
    const ttsM = this.modelList('tts').find((x) => x.id === e.tts);
    const stt = this.modelMetric('stt', sttM);
    const llm = this.modelMetric('llm', llmM);
    const tts = this.modelMetric('tts', ttsM);
    const s2sM = this.modelList('s2s').find((x) => x.id === e.s2s);
    const s2s = this.modelMetric('s2s', s2sM);

    if (e.mode === 's2s') {
      return {
        mode: 's2s' as const,
        totalLatency: s2s.latencyMs,
        totalCost: s2s.costPerMin,
        costPct: Math.max(8, Math.min(100, Math.round((s2s.costPerMin / 0.15) * 100))),
        latPct: Math.max(8, Math.min(100, Math.round((s2s.latencyMs / 1500) * 100))),
        stages: [] as { key: 'stt' | 'llm' | 'tts'; label: string; icon: string; model: string; vendor: string; latencyMs: number; costPerMin: number; costShare: number; latShare: number; color: string }[],
      };
    }
    const totalLatency = stt.latencyMs + llm.latencyMs + tts.latencyMs;
    const totalCost = +(stt.costPerMin + llm.costPerMin + tts.costPerMin).toFixed(3);
    const costBase = Math.max(totalCost, 0.10);
    const latBase = Math.max(totalLatency, 1500);
    return {
      mode: 'pipeline' as const,
      totalLatency,
      totalCost,
      costPct: Math.max(8, Math.min(100, Math.round((totalCost / 0.10) * 100))),
      latPct: Math.max(8, Math.min(100, Math.round((totalLatency / 1500) * 100))),
      stages: [
        { key: 'stt' as const, label: 'STT', icon: 'ear', model: sttM?.label || e.stt, vendor: sttM?.vendor || '', latencyMs: stt.latencyMs, costPerMin: stt.costPerMin, costShare: Math.round((stt.costPerMin / costBase) * 100), latShare: Math.round((stt.latencyMs / latBase) * 100), color: '#3b82f6' },
        { key: 'llm' as const, label: 'LLM', icon: 'brain', model: llmM?.label || e.llm, vendor: llmM?.vendor || '', latencyMs: llm.latencyMs, costPerMin: llm.costPerMin, costShare: Math.round((llm.costPerMin / costBase) * 100), latShare: Math.round((llm.latencyMs / latBase) * 100), color: '#f59e0b' },
        { key: 'tts' as const, label: 'TTS', icon: 'speak', model: ttsM?.label || e.tts, vendor: ttsM?.vendor || '', latencyMs: tts.latencyMs, costPerMin: tts.costPerMin, costShare: Math.round((tts.costPerMin / costBase) * 100), latShare: Math.round((tts.latencyMs / latBase) * 100), color: '#10b981' },
      ],
    };
  });

  lastTurnCascade = computed(() => {
    const sum = this.stageSummary();
    const vad = this.engine().turn?.endpoint_ms || 350;
    const handoff = 14;
    const wire = 16;
    const stt = sum.mode === 'pipeline' ? (sum.stages.find((s) => s.key === 'stt')?.latencyMs || 0) : 0;
    const llm = sum.mode === 'pipeline' ? (sum.stages.find((s) => s.key === 'llm')?.latencyMs || 0) : sum.totalLatency;
    const tts = sum.mode === 'pipeline' ? (sum.stages.find((s) => s.key === 'tts')?.latencyMs || 0) : 0;
    const response = sum.totalLatency + (sum.mode === 'pipeline' ? 12 : 0);
    const ttfa = vad + handoff + response + wire;
    return {
      mode: sum.mode,
      vad,
      handoff,
      stt,
      llm,
      tts,
      wire,
      response,
      ttfa,
      estCost: sum.totalCost,
    };
  });

  voiceInfo(v: string): { id: string; name: string; desc: string; recommended: boolean } {
    const meta = (this.catalog()['voice_meta'] || {})[v] || FALLBACK_VOICE_META[v] || {};
    const name = String(v || '').replace(/\s*\((female|male)\)/i, '').trim() || v;
    const desc = meta.desc || (v.toLowerCase().includes('library') ? 'Custom' : 'Clear');
    return { id: v, name, desc, recommended: !!meta.recommended };
  }

  selectStageModel(stage: 'stt' | 'llm' | 'tts', id: string): void {
    const patch: Partial<EngineConfig> = { [stage]: id, preset: 'custom' };
    this.patchEngine(patch);
    if (stage === 'tts') this.fixVoice();
  }

  stageSelectedId(stage: 'stt' | 'llm' | 'tts'): string {
    return this.engine()[stage];
  }

  engineVoices = computed(() => {
    const e = this.engine();
    if (e.mode === 's2s') return this.stsModels().find((x) => x.id === e.s2s)?.voices || [];
    return this.modelList('tts').find((x) => x.id === e.tts)?.voices || [];
  });
  modeLabel = computed(() => this.engine().mode === 's2s' ? 'Speech-to-Speech' : 'Cascade');
  engineLine = computed(() => {
    const e = this.engine();
    const name = (kind: string, id?: string) => (this.modelList(kind).find((x) => x.id === id)?.label || id || 'Default').split(' · ')[0].replace(/\s*\(.*?\)/g, '');
    return e.mode === 's2s' ? name('s2s', e.s2s) : [name('stt', e.stt), name('llm', e.llm), name('tts', e.tts)].join(' · ');
  });
  modelList(kind: string): ModelEntry[] { return this.catalog()[kind] || []; }
  fmtCost(n?: number): string { return `₹${((n ?? 0) * 85).toFixed(2)}/m`; }
  short(x: string): string { return String(x || '').split(/ \(|;| per call| · /)[0]; }
  perMin(cost?: string): string {
    const rs = cost?.match(/Rs\s*([\d.]+)/); if (rs) return `₹${rs[1]} / min`;
    const d = cost?.match(/\$\s*([\d.]+)/); return d ? `₹${(Number(d[1]) * 85).toFixed(2)} / min` : '';
  }
  patchEngine(c: Partial<EngineConfig>): void { this.engine.update((e) => ({ ...e, ...c })); this.override.set(true); }
  patchBehaviour(e: EngineConfig): void { this.engine.set({ ...e }); this.override.set(true); }
  setMode2(mode: 's2s' | 'pipeline'): void {
    const e = this.engine();
    if (mode === 's2s') {
      const sts = this.stsModels();
      const s2s = sts.some((m) => m.id === e.s2s) ? e.s2s : (sts[0]?.id || 'gemini-live-2.5-flash');
      this.patchEngine({ mode: 's2s', s2s, preset: 'custom' });
    } else {
      const bal = this.cascadePresets().find((p: any) => p.key === 'balanced');
      this.patchEngine({ mode: 'pipeline', ...(bal?.engine || {}), preset: bal?.key || 'balanced' });
    }
    this.fixVoice();
  }
  pickPreset(key: string): void {
    const pr = this.presets().find((x: any) => x.key === key);
    this.patchEngine({ mode: 'pipeline', ...(pr?.engine || {}), preset: key });
    this.fixVoice();
  }
  customise(): void { this.patchEngine({ preset: 'custom', mode: 'pipeline' }); }
  fixVoice(): void {
    const vs = this.engineVoices();
    if (vs.length && !vs.includes(this.engine().voice)) this.engine.update((e) => ({ ...e, voice: vs[0] }));
  }
  filledCount(): number { return this.inputVars().filter((v: any) => (this.inputValues[v.key] || '').trim()).length; }
  engineSummary(): string {
    return `${this.modeLabel()} · ${this.engineLine()}`;
  }
  resetEngine(): void {
    const a = this.currentAgent();
    this.engine.set({ ...DEFAULT_ENGINE, ...(a?.engine || {}), voice: a?.voice || a?.engine?.voice || '' });
    this.override.set(false);
  }
  /** What the override sends: the full engine, plus the older single fields the voice service already reads. */
  private applyEngine(body: any): void {
    if (!this.override()) return;
    const e = this.engine();
    body.engine_override = e;
    if (e.voice) body.voice = e.voice;
    if (e.mode === 's2s') body.model_override = e.s2s;
    body.use_silero_vad = e.turn.interruption !== 'off';
  }

  /** Operator-entered values for the agent's declared inputs, keyed by variable key. */
  inputValues: Record<string, string> = {};

  dialing = signal(false);
  dialed = signal<any>(null);
  error = signal('');
  sheetStatus = signal('');
  sheetBusy = signal(false);
  templateBusy = signal(false);
  hangingUp = signal(false);
  /** Newest server-side in-flight call, polled on phone channels (null when none). */
  liveCall = signal<any>(null);
  /**
   * The last call seen on a phone channel, kept after it ends.
   *
   * liveCall goes null the moment the call finishes, and reading the transcript
   * from it alone made the whole conversation vanish at hangup — exactly when you
   * want to read it. This holds it until the next call is started.
   */
  lastCall = signal<any>(null);
  /** What the agent reported via submit_call_outputs, once it has. */
  outputs = signal<Record<string, any> | null>(null);
  private outputsCallId = signal<string | null>(null);
  private fetchedOutputsFor: string | null = null;
  private outputTries = 0;
  private lastTurnCount = 0;
  private scrollInterval: any = null;
  private pollInterval: any = null;

  ngOnInit(): void {
    // ?agent=<key> (the "Test call" action on Agents) preselects that agent.
    const wanted = this.route.snapshot.queryParamMap.get('agent') || '';
    this.api.agents().then((a) => {
      this.agents.set(a);
      if (wanted && a.some((x: any) => x.key === wanted)) this.agentKey = wanted;
      if (a[0] && !this.agentKey) this.agentKey = a[0].key;
      if (!this.override()) this.resetEngine();
    }).catch((e) => this.error.set(`Could not load agents: ${e.message}`));
    this.api.webrtcHealth().then((h) => this.telephony.set(h.telephony || {})).catch(() => this.telephony.set({}));
    this.api.agentMeta().then((m) => { if (m.channels?.length) this.channels.set(m.channels); this.catalog.set(m.engines || {}); }).catch(() => {});
    this.scrollInterval = setInterval(() => {
      const el = this.scrollRef?.nativeElement;
      if (!el || !this.live()) return;
      const count = this.turns().length;
      const nearBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 80;
      if (nearBottom || (count > this.lastTurnCount && this.lastTurnCount === 0)) {
        el.scrollTo({ top: el.scrollHeight });
      }
      this.lastTurnCount = count;
    }, 400);
    // A phone call has no browser socket — the audio never touches this tab — so the
    // only way to watch it is to ask the server what is in flight. Runs whether or not
    // we placed the call, which also makes inbound calls visible here.
    this.pollInterval = setInterval(() => this.pollLive(), 2000);
  }

  ngOnDestroy(): void {
    this.audio.stop(true);
    if (this.scrollInterval) clearInterval(this.scrollInterval);
    if (this.pollInterval) clearInterval(this.pollInterval);
  }

  private async pollLive(): Promise<void> {
    if (!this.isPhoneCall()) { this.liveCall.set(null); await this.syncOutputs(); return; }
    try {
      const r = await this.api.liveCall(this.channelKey);
      this.liveCall.set(r.call || null);
    } catch {
      // Poll failures are transient and self-correcting; surfacing one as a page
      // error would flash a banner every 2s over a call that is running fine.
      this.liveCall.set(null);
    }
    await this.syncOutputs();
  }

  /** The agent's reported variables, pulled from the submit_call_outputs tool call. */
  private extractOutputs(events: any[]): Record<string, any> | null {
    // Last one wins: an agent that corrects itself calls the tool twice.
    const calls = (events || []).filter(
      (e: any) => e.kind === 'TOOL_CALL' && e.tool === 'submit_call_outputs',
    );
    if (!calls.length) return null;
    const { stream_sid, ...values } = calls[calls.length - 1].args || {};
    return values;
  }

  /**
   * Keep `outputs` in step with the call, on both transports.
   *
   * While a phone call runs its events are already being polled, so outputs appear
   * the moment the agent reports them. Once the call ends — or for a WebRTC call,
   * where the browser never sees tool traffic — the finished call is fetched once
   * from history, which is also where a call that ended before the page loaded
   * comes from.
   */
  private async syncOutputs(): Promise<void> {
    const running = this.liveCall();
    if (running) {
      this.dialed.set(null);
      this.lastCall.set(running);
      this.outputsCallId.set(running.call_id);
      const found = this.extractOutputs(running.events);
      if (found) this.outputs.set(found);
      return;
    }

    // Only once the call is actually over. Fetching mid-call would find no tool
    // call yet, and a single-shot guard would then never look again.
    if (this.live()) return;
    const finishedId = this.isPhoneCall() ? this.outputsCallId() : this.audio.streamSid();
    if (!finishedId || this.outputs()) return;
    if (this.lastCall()) this.dialed.set(null);

    // The call is flushed to Mongo asynchronously at hangup, so the first read can
    // land before the write. Retry a few ticks, then stop rather than poll forever
    // against a call that genuinely reported nothing.
    if (this.fetchedOutputsFor !== finishedId) {
      this.fetchedOutputsFor = finishedId;
      this.outputTries = 0;
    }
    if (this.outputTries >= 5) return;
    this.outputTries += 1;
    try {
      const doc = await this.api.call(finishedId);
      // Also the authoritative end-of-call transcript: turns spoken after the last
      // poll are in here but were never seen live.
      if (doc?.events) this.lastCall.set(doc);
      const found = this.extractOutputs(doc.events);
      if (found) this.outputs.set(found);
    } catch {
      // Not in history yet — the next tick tries again.
    }
  }

  /** True while a call is running on either transport. */
  live(): boolean { return this.isPhoneCall() ? Boolean(this.liveCall()) : this.audio.isLive(); }

  elapsedSec(): number {
    if (!this.isPhoneCall()) return this.audio.elapsed();
    const started = this.liveCall()?.started_at;
    return started ? Math.max(0, (Date.now() - new Date(started).getTime()) / 1000) : 0;
  }

  statusText(): string {
    if (!this.isPhoneCall()) return this.audio.status();
    if (this.liveCall()) return 'Live';
    if (this.dialing()) return 'Dialling…';
    // Says the transcript below belongs to a call that is over, rather than
    // leaving "Idle" above a full conversation.
    return this.lastCall() ? 'Ended' : 'Idle';
  }

  /** The call whose transcript is on screen: the running one, else the last one. */
  private shownCall(): any { return this.liveCall() || this.lastCall(); }

  /** Transcript from the browser socket (WebRTC) or the server buffer (phone). */
  turns(): TranscriptEntry[] {
    if (!this.isPhoneCall()) return this.audio.turns();
    return (this.shownCall()?.events || [])
      .filter((e: any) => e.kind === 'USER_TURN' || e.kind === 'AGENT_TURN')
      .map((e: any) => ({ role: e.kind === 'USER_TURN' ? 'user' : 'agent', text: e.text || '' }));
  }

  events(): SessionEvent[] {
    if (!this.isPhoneCall()) return this.audio.events();
    // Newest first, matching how AudioService builds its own list.
    return (this.shownCall()?.events || [])
      .filter((e: any) => e.kind !== 'USER_TURN' && e.kind !== 'AGENT_TURN')
      .slice(-40)
      .reverse()
      .map((e: any) => ({
        time: e.ts ? new Date(e.ts).toLocaleTimeString('en-GB', { hour12: false }).slice(0, 5) : '--:--',
        name: (e.kind || 'event').toLowerCase().replace(/_/g, ' '),
        detail: e.tool || e.text || e.detail || (e.total_tokens ? `${e.total_tokens} tokens` : ''),
        tone: e.kind === 'TOOL_CALL' ? 'ok' : e.kind === 'ERROR' ? 'bad' : 'info',
      }));
  }

  isPhoneCall(): boolean { return this.channelKey !== 'webrtc'; }
  e164Phone(): string { return toE164(this.phoneRaw); }
  isValidPhone(): boolean { return isValidE164(toE164(this.phoneRaw)); }
  toggleOverride(on: boolean): void { if (on) this.override.set(true); else this.resetEngine(); }
  channelReady(): boolean { return this.channelKey === 'webrtc' || this.telephony()[`${this.channelKey}_configured`] === true; }
  agent(): string { return this.agentKey; }
  /** The agent's own Ozonetel route; without it an outbound call has nowhere to go. */
  oznCampaign(): string { return this.currentAgent()?.ozonetel_campaign || ''; }
  currentAgent(): any { return this.agents().find((a: any) => a.key === this.agentKey); }
  currentProviders(): any[] { return this.currentAgent()?.providers || []; }
  currentProvider(): any { return this.currentProviders().find((p: any) => p.key === this.provider()); }
  defaultVoice(): string { return this.currentProvider()?.default_voice || ''; }
  voices(): any[] { return (this.currentProvider()?.voices || []).map((v: any) => typeof v === 'string' ? { name: v, gender: '' } : v); }
  canDial(): boolean { return this.channelKey !== 'ozonetel' || Boolean(this.oznCampaign()); }
  /**
   * The model this call runs on. Not a console choice: an agent's prompt is written
   * and tuned per provider, so the console takes what the agent supports rather than
   * risking a prompt running on a model it was never written for.
   *
   * Gemini Live is the default wherever the agent supports it — it is what these
   * prompts are written against; the agent's first provider is only the fallback.
   */
  provider(): string {
    const supported = this.currentProviders().map((p: any) => p.key);
    return supported.includes('gemini') ? 'gemini' : supported[0] || '';
  }

  /** Declared inputs of the selected agent — one form field each. */
  inputVars(): any[] { return this.currentAgent()?.input_variables || []; }

  /**
   * Reported outputs as rows, in the agent's declared order.
   *
   * Declared-but-unreported variables are shown as "—" rather than omitted: a
   * missing answer is a result too, and a list that silently shrinks hides it.
   * Anything reported but undeclared is appended, so a prompt/schema mismatch is
   * visible here instead of being quietly dropped at the storage layer.
   */
  outputRows(): { label: string; value: string; missing: boolean }[] {
    const reported = this.outputs();
    if (!reported) return [];
    const declared = this.currentAgent()?.output_variables || [];
    const seen = new Set<string>();
    const fmt = (v: any) =>
      v === null || v === undefined || v === '' ? ''
      : Array.isArray(v)
        ? (v.every((x) => x && typeof x === 'object')
            ? `${v.length} row${v.length === 1 ? '' : 's'} recorded`
            : v.join(', '))
      : typeof v === 'object' ? JSON.stringify(v) : String(v);

    const rows = declared.map((v: any) => {
      seen.add(v.key);
      const value = fmt(reported[v.key]);
      return { label: v.label || v.key, value: value || '—', missing: !value };
    });
    for (const [key, value] of Object.entries(reported)) {
      if (!seen.has(key)) rows.push({ label: key, value: fmt(value) || '—', missing: false });
    }
    return rows;
  }

  /** Non-empty values only: a blank field must not mask the agent's own sample. */
  callContext(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const v of this.inputVars()) {
      const value = (this.inputValues[v.key] || '').trim();
      if (value) out[v.key] = value;
    }
    return out;
  }

  missingRequired(): string[] {
    return this.inputVars()
      .filter((v: any) => !v.allow_empty && v.required !== false && !(this.inputValues[v.key] || '').trim())
      .map((v: any) => v.key);
  }

  private resolvePhoneFromLookup(cols?: any[]): string {
    const phoneCol = cols?.find((c) => c.type === 'phone' || /phone|mobile/i.test(String(c.key || '')));
    if (phoneCol?.sample) return String(phoneCol.sample).replace(/^\+91/, '');
    const phoneVar = this.inputVars().find((v: any) => v.type === 'phone' || /phone|mobile/i.test(String(v.key || '')));
    if (phoneVar?.sample) return String(phoneVar.sample).replace(/^\+91/, '');
    const enrich = this.currentAgent()?.data_enrichment;
    if (!enrich?.enabled) return '';
    const lk = String(enrich.lookup_key || 'supplier_id');
    const colHit = cols?.find((c) => String(c.key || '').toLowerCase() === lk.toLowerCase())?.sample;
    const raw = String(this.inputValues[lk] || colHit || enrich.sample_lookup_value || '').trim();
    if (!raw) return '';
    const digits = raw.replace(/\D/g, '');
    let tail = '';
    if (digits.length >= 5) tail = digits.slice(-5);
    else if (digits.length > 0) tail = digits.padStart(5, '0');
    else {
      let h = 0;
      for (let i = 0; i < raw.length; i += 1) h = (h * 31 + raw.charCodeAt(i)) >>> 0;
      tail = String(h % 100000).padStart(5, '0');
    }
    return `98111${tail}`;
  }

  fillSamples(): void {
    for (const v of this.inputVars()) if (v.sample) this.inputValues[v.key] = v.sample;
    if (!this.phoneRaw.trim()) {
      const enriched = this.resolvePhoneFromLookup();
      if (enriched) this.phoneRaw = enriched;
    }
  }
  clearInputs(): void { this.inputValues = {}; this.sheetStatus.set(''); }

  async downloadTemplate(): Promise<void> {
    if (!this.agentKey || this.templateBusy()) return;
    this.templateBusy.set(true);
    this.error.set('');
    try {
      const blob = await this.api.agentTemplate(this.agentKey);
      const name = `${(this.currentAgent()?.label || this.agentKey).replace(/[^A-Za-z0-9]+/g, '_')}_template.xlsx`;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e: any) {
      this.error.set(`Could not download template: ${e?.message || 'failed'}`);
    } finally {
      this.templateBusy.set(false);
    }
  }

  async loadSheetRow(ev: Event): Promise<void> {
    const el = ev.target as HTMLInputElement;
    const file = el?.files?.[0];
    if (el) el.value = '';
    if (!file || !this.agentKey || this.sheetBusy()) return;
    this.sheetBusy.set(true);
    this.error.set('');
    this.sheetStatus.set('');
    try {
      const r = await this.api.inferAgentSheet(this.agentKey, file, 'input');
      const cols: any[] = Array.isArray(r.columns) ? r.columns : [];
      const byKey = new Map(cols.map((c) => [String(c.key || '').toLowerCase(), c]));
      let filled = 0;
      for (const v of this.inputVars()) {
        const hit = byKey.get(String(v.key || '').toLowerCase()) || (v.type === 'phone' ? cols.find((c) => c.type === 'phone') : null);
        if (hit && hit.sample !== undefined && hit.sample !== '') {
          this.inputValues[v.key] = String(hit.sample);
          filled += 1;
        }
      }
      if (!this.phoneRaw.trim()) {
        const enriched = this.resolvePhoneFromLookup(cols);
        if (enriched) this.phoneRaw = enriched;
      }
      this.sheetStatus.set(`Loaded ${filled} of ${this.inputVars().length} fields from ${r.file || file.name}.`);
    } catch (e: any) {
      this.error.set(`Could not read sheet: ${e?.message || 'invalid file'}`);
    } finally {
      this.sheetBusy.set(false);
    }
  }

  onChannelChange(): void { this.error.set(''); this.dialed.set(null); }

  /**
   * A different agent declares different inputs, and voices are provider-specific.
   * Carrying any of it over would send one agent's data under another agent's keys.
   */
  onAgentChange(): void {
    this.error.set(''); this.dialed.set(null); this.sheetStatus.set('');
    this.inputValues = {};
    this.voiceKey = '';
    this.resetOutputs();
    if (!this.override()) this.resetEngine();
  }

  async dial(): Promise<void> {
    const to = toE164(this.phoneRaw);
    if (!isValidE164(to)) { this.error.set(`"${this.phoneRaw}" isn't a valid phone number.`); return; }
    this.error.set(''); this.dialed.set(null); this.dialing.set(true);
    this.resetOutputs();
    try {
      const body: any = { to, agent: this.agent(), provider: this.provider() };
      if (this.voiceKey) body.voice = this.voiceKey;
      if (this.oznCampaign()) body.ozonetel_campaign = this.oznCampaign();
      const ctx = this.callContext();
      if (Object.keys(ctx).length) body.context = ctx;
      if (this.modelKey) body.model_override = this.modelKey;
      body.use_silero_vad = this.useSilero;
      this.applyEngine(body);
      const out = await this.api.startCall(this.channelKey, body);
      this.dialed.set({ to, ref: out.custom_sid || out.call_sid || '—' });
    } catch (e: any) { this.error.set(`Could not place the call: ${e.message}`); }
    finally { this.dialing.set(false); }
  }

  async start(): Promise<void> {
    this.error.set('');
    this.resetOutputs();
    if (environment.demo) {
      await this.audio.startDemoSession({
        agentLabel: this.currentAgent()?.label?.split(' ')[0] || 'Echo',
        context: this.callContext(),
        outputVars: this.currentAgent()?.output_variables || [],
        onOutputs: (out) => this.outputs.set(out),
      });
      return;
    }
    try {
      await this.audio.start(this.api.streamUrl({
        agent: this.agent(),
        provider: this.provider(),
        voice: this.override() && this.engine().voice ? this.engine().voice : this.voiceKey,
        context: this.callContext(),
        model: this.override() && this.engine().mode === 's2s' ? this.engine().s2s : this.modelKey || undefined,
        silero: this.override() ? this.engine().turn.interruption !== 'off' : this.useSilero,
      }));
    } catch (e: any) {
      this.error.set((e as DOMException).name === 'NotAllowedError'
        ? 'Microphone access was blocked. Allow it in your browser and try again.'
        : `Could not start the call: ${e.message}`);
      this.audio.stop(false);
    }
  }

  /** Clear the previous call's result so it can't be read as this call's. */
  private resetOutputs(): void {
    this.lastCall.set(null);
    this.outputs.set(null);
    this.outputsCallId.set(null);
    this.fetchedOutputsFor = null;
    this.outputTries = 0;
  }

  hangUp(): void { this.audio.stop(true); }

  async hangUpPhone(): Promise<void> {
    if (this.hangingUp()) return;
    this.hangingUp.set(true);
    try {
      const res = await this.api.stopLiveCall();
      this.dialed.set(null);
      const stopId = res?.call_id || this.liveCall()?.call_id || this.outputsCallId();
      this.liveCall.set(null);
      if (stopId) {
        this.outputsCallId.set(stopId);
        await this.syncOutputs();
      }
    } catch (e: any) {
      this.error.set(`Could not end call: ${e?.message || 'failed'}`);
    } finally {
      this.hangingUp.set(false);
    }
  }
}
