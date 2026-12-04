/**
 * موجّه المزوّدين: مزوّد واحد في المسار المعتاد، وتحويل واحد فقط للمزوّد التالي إذا تعذر الأول
 * قبل بدء الرد، ضمن مهلة كلية تحسب من بداية الطلب. قاطع دائرة لكل مزوّد يوقف التوجيه عند تكرر الأعطال
 * ثم يسمح بطلب اختباري واحد للتعافي.
 */
import { ActionSchema, type Action } from './contract.js';
import { ProviderError, type LlmProvider, type LlmRequest, type ProviderName, type Usage } from './providers.js';
import { ReplyExtractor } from './partial.js';
import { assertClean } from './redact.js';

export type AiSettings = {
  firstTokenTimeoutMs: number;
  totalTimeoutMs: number;
  maxOutputTokens: number;
  fallbackEnabled: boolean;
  /** المهام التي تسمح سياسة البيانات بتحويلها للمزوّد الاحتياطي */
  fallbackTasks: string[];
  breaker: { failures: number; windowMs: number; cooldownMs: number };
  pricing: Record<string, { input: number; output: number }>;
  dailyCostCapUsd: number;
};

export type CallOutcome = 'ok' | 'timeout' | 'rate_limited' | 'unavailable' | 'bad_request' | 'refused' | 'invalid_output' | 'interrupted' | 'aborted' | 'skipped_open_circuit';
export type Attempt = { provider: ProviderName; model: string; outcome: CallOutcome; ttftMs: number | null; totalMs: number; usage: Usage; costUsd: number };
export type RouteResult = {
  action: Action | null;
  replyStreamed: string;
  attempts: Attempt[];
  servedBy: ProviderName | null;
  fallbackUsed: boolean;
  /** انقطع البث بعد بدء الرد: لا تحويل، والعميل يرى حالة واضحة وزر إعادة المحاولة */
  interrupted: boolean;
  firstUsefulMs: number | null;
  totalMs: number;
};

class Breaker {
  private fails: number[] = [];
  private openedAt = 0;
  private probing = false;
  constructor(private s: AiSettings['breaker']) {}
  state(now = Date.now()): 'closed' | 'open' | 'half_open' {
    if (!this.openedAt) return 'closed';
    return now - this.openedAt >= this.s.cooldownMs ? 'half_open' : 'open';
  }
  allow(now = Date.now()) {
    const st = this.state(now);
    if (st === 'closed') return true;
    if (st === 'half_open' && !this.probing) { this.probing = true; return true; }
    return false;
  }
  success() { this.fails = []; this.openedAt = 0; this.probing = false; }
  failure(now = Date.now()) {
    if (this.probing) { this.openedAt = now; this.probing = false; return; }
    this.fails = this.fails.filter((t) => now - t < this.s.windowMs);
    this.fails.push(now);
    if (this.fails.length >= this.s.failures) this.openedAt = now;
  }
}

export class AiRouter {
  private breakers = new Map<string, Breaker>();
  /** المزوّد المفضّل من لوحة الطوارئ، والمزوّدات المتوقفة (عطل محاكى أو فحص فاشل) */
  prefer: () => 'auto' | 'openai' | 'claude' = () => 'auto';
  blocked: (kind: 'openai' | 'claude') => boolean = () => false;
  constructor(public providers: LlmProvider[], public settings: AiSettings, private spentToday: () => number) {}

  /** ترتيب المحاولة: المفضّل أولًا؛ المتوقف يُتخطى ويُسجَّل */
  ordered() {
    const pref = this.prefer();
    const rank = (p: LlmProvider) => (this.blocked(providerKind(p)) ? 2 : pref !== 'auto' && providerKind(p) !== pref ? 1 : 0);
    return [...this.providers].map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
  }

  resetBreakers() { this.breakers.clear(); }
  breakerState() {
    return Object.fromEntries(this.providers.map((p) => [this.key(p), this.breaker(p).state()]));
  }
  /** المزوّدان المحاكيان يحملان الاسم نفسه، فنميّزهما بالنموذج */
  private key(p: LlmProvider) { return p.name === 'demo' ? p.model : p.name; }
  private breaker(p: LlmProvider) {
    const k = this.key(p);
    if (!this.breakers.has(k)) this.breakers.set(k, new Breaker(this.settings.breaker));
    return this.breakers.get(k)!;
  }
  cost(p: ProviderName, u: Usage) {
    const pr = this.settings.pricing[p] ?? { input: 0, output: 0 };
    return (u.inputTokens * pr.input + u.outputTokens * pr.output) / 1_000_000;
  }

  async run(task: string, req: LlmRequest, opts: { signal: AbortSignal; onDelta: (t: string) => void }): Promise<RouteResult> {
    const t0 = Date.now();
    const deadline = t0 + this.settings.totalTimeoutMs;
    assertClean(req.user);
    const res: RouteResult = { action: null, replyStreamed: '', attempts: [], servedBy: null, fallbackUsed: false, interrupted: false, firstUsefulMs: null, totalMs: 0 };
    if (this.spentToday() >= this.settings.dailyCostCapUsd) { res.totalMs = Date.now() - t0; return res; }

    const canFallback = this.settings.fallbackEnabled && this.settings.fallbackTasks.includes(task);
    let tried = 0;
    for (const p of this.ordered()) {
      if (opts.signal.aborted) break;
      if (this.blocked(providerKind(p))) {
        res.attempts.push({ provider: p.name, model: p.model, outcome: 'skipped_open_circuit', ttftMs: null, totalMs: 0, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0 });
        continue;
      }
      if (tried >= (canFallback ? 2 : 1)) break;
      const br = this.breaker(p);
      if (!br.allow()) {
        res.attempts.push({ provider: p.name, model: p.model, outcome: 'skipped_open_circuit', ttftMs: null, totalMs: 0, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0 });
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 200) break;
      tried++;
      if (tried === 2) res.fallbackUsed = true;
      const a = await this.attempt(p, req, opts, Math.min(this.settings.firstTokenTimeoutMs, remaining), remaining, t0, res);
      res.attempts.push(a);
      if (a.outcome === 'ok' || a.outcome === 'invalid_output') { br.success(); if (a.outcome === 'ok') res.servedBy = p.name; break; }
      if (a.outcome === 'aborted') break;
      br.failure();
      if (a.outcome === 'interrupted') { res.interrupted = true; break; }
    }
    if (res.servedBy && res.attempts.some((x) => x.outcome === 'skipped_open_circuit')) res.fallbackUsed = true;
    res.totalMs = Date.now() - t0;
    return res;
  }

  private async attempt(p: LlmProvider, req: LlmRequest, opts: { signal: AbortSignal; onDelta: (t: string) => void }, firstTokenMs: number, totalMs: number, t0: number, res: RouteResult): Promise<Attempt> {
    const start = Date.now();
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    opts.signal.addEventListener('abort', onAbort, { once: true });
    let started = false;
    let reason: CallOutcome | null = null;
    const ftTimer = setTimeout(() => { if (!started) { reason = 'timeout'; ac.abort(); } }, firstTokenMs);
    const totalTimer = setTimeout(() => { reason = started ? 'interrupted' : 'timeout'; ac.abort(); }, totalMs);
    const ex = new ReplyExtractor();
    let usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let ttft: number | null = null;
    const done = (outcome: CallOutcome): Attempt => {
      clearTimeout(ftTimer); clearTimeout(totalTimer); opts.signal.removeEventListener('abort', onAbort);
      return { provider: p.name, model: p.model, outcome, ttftMs: ttft, totalMs: Date.now() - start, usage, costUsd: this.cost(p.name, usage) };
    };
    try {
      for await (const ev of p.stream(req, ac.signal)) {
        if (ev.type === 'delta') {
          const piece = ex.push(ev.text);
          if (piece) {
            if (!started) { started = true; ttft = Date.now() - start; res.firstUsefulMs ??= Date.now() - t0; }
            res.replyStreamed += piece;
            opts.onDelta(piece);
          }
        } else usage = ev.usage;
      }
    } catch (e: any) {
      if (opts.signal.aborted) return done('aborted');
      if (reason) return done(reason);
      const kind = e instanceof ProviderError ? e.kind : 'unavailable';
      if (started) return done('interrupted');
      return done(kind === 'aborted' ? 'timeout' : kind);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(ex.text); } catch { return done('invalid_output'); }
    const v = ActionSchema.safeParse(parsed);
    if (!v.success) return done('invalid_output');
    res.action = v.data;
    return done('ok');
  }
}

/** نوع المزوّد في لوحة الطوارئ: المحاكي الأساسي يمثل OpenAI والاحتياطي يمثل Claude */
export function providerKind(p: { name: string; model: string }): 'openai' | 'claude' {
  if (p.name === 'openai' || p.model === 'demo-primary') return 'openai';
  return 'claude';
}
