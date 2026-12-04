/**
 * فهم رسائل العميل الحرة إلى نوايا محددة ومسموحة فقط.
 * المسار: قواعد ثابتة للحالات المعلومة ← نموذج (OpenAI ثم Claude احتياطيًا) لفهم العامية ← تحقق الخادم.
 * أي تنفيذ يمر ببطاقة معاينة واعتماد صريح على الخادم؛ مخرجات النموذج لا تنفذ شيئًا.
 */
import { foldArabic, latinDigits } from '../util/arabic.js';
import { parsePolicyText, validatePolicy, describePolicy, type FuelCapabilities, type FuelPolicy } from '../domain/policy.js';
import { newId } from '../util/ids.js';
import type { Ctx } from './context.js';
import type { Branch, PortalUser } from '../integrations/ports.js';
import { visibleBranchIds, can } from './authz.js';
import { type Action, type IntentName, SYSTEM_PROMPT, userPrompt, type PromptContext } from '../ai/contract.js';
import { redactForProvider } from '../ai/redact.js';
import { AiRouter, type RouteResult } from '../ai/router.js';
import { AnthropicProvider, DemoProvider, OpenAIProvider, type LlmProvider } from '../ai/providers.js';

export type Intent =
  | { intent: 'policy'; policy: ReturnType<typeof parsePolicyText> }
  | { intent: 'add_vehicle' | 'import_vehicles' | 'add_driver' | 'import_drivers' | 'registration_status' | 'help' | 'classic_path' | 'support' }
  | { intent: 'phase3'; topic: 'change_limits' | 'move_vehicles' | 'refuel_failure' }
  | { intent: 'unknown' };

/** القواعد الثابتة: تُستخدم مباشرة للحالات الواضحة، وبديلًا إذا تعذر النموذجان */
export function interpret(text: string, caps: FuelCapabilities): Intent {
  const t = foldArabic(latinDigits(String(text ?? '').slice(0, 500)));
  if (/(كم باقي|وين وصل|حاله (الطلب|التسجيل)|باقي من التسجيل)/.test(t)) return { intent: 'registration_status' };
  if (/(ليش|لماذا|ليه|وش السبب).*(تعب|التعبئه|ما قدر|رفض|ما ?عب)/.test(t)) return { intent: 'phase3', topic: 'refuel_failure' };
  if (/(انقل|نقل|حول).*(فرع)/.test(t)) return { intent: 'phase3', topic: 'move_vehicles' };
  if (/(غير|عدل|تعديل|خل|ارفع|نزل).*(حد|حدود)/.test(t)) return { intent: 'phase3', topic: 'change_limits' };
  if (/(اكسل|excel|ملف|استيراد|استورد)/.test(t)) return { intent: /سايق|سائق/.test(t) ? 'import_drivers' : 'import_vehicles' };
  if (/(سايق|سائق|سواق)/.test(t)) return { intent: 'add_driver' };
  if (/(اضف|ضيف|اضافه|سجل).*(مركبه|سياره|عربيه)/.test(t)) return { intent: 'add_vehicle' };
  if (/(الطريقه المعتاده|النموذج العادي|بدون مفتاح)/.test(t)) return { intent: 'classic_path' };
  if (/(دعم|موظف|اتصل|مساعده بشريه)/.test(t)) return { intent: 'support' };
  const p = parsePolicyText(text, caps);
  if (p.fuelType || p.value !== undefined || p.unit || p.period) return { intent: 'policy', policy: p };
  if (/(مساعده|وش تقدر|كيف)/.test(t)) return { intent: 'help' };
  return { intent: 'unknown' };
}

const CANNED: Record<IntentName, string> = {
  policy: 'فهمت سياسة الوقود، راجعها قبل الحفظ.',
  add_vehicle: 'تمام، نضيف مركبة.', import_vehicles: 'تمام، ارفع ملف المركبات.', add_driver: 'تمام، نضيف سائق.', import_drivers: 'تمام، ارفع ملف السائقين.',
  registration_status: 'هذي آخر حالة لطلبك.', change_limits: 'أجهز لك معاينة تعديل الحدود.', move_vehicles: 'أجهز لك معاينة النقل.',
  refuel_failure: 'أراجع سجل التعبئة للمركبة.', classic_path: 'أحولك للطريقة المعتادة.', support: 'أجهز لك مرجعًا للدعم.',
  help: 'أقدر أساعدك في التسجيل وإضافة المركبات والسائقين وسياسات الوقود.', unknown: 'ما فهمت طلبك تمامًا، وضّح لي أكثر.',
};

/** يحوّل نتيجة القواعد إلى نفس عقد النموذج */
export function rulesAction(text: string, caps: FuelCapabilities, branches: { code: string; name: string }[]): Action {
  const r = interpret(text, caps);
  const intent: IntentName = r.intent === 'phase3' ? r.topic : r.intent;
  const t = foldArabic(latinDigits(text));
  const found = branches.filter((b) => t.includes(b.code.toLowerCase()) || t.includes(b.code) || t.includes(foldArabic(b.name)) || t.includes(foldArabic(b.name.replace(/^فرع\s*/, ''))));
  const p = parsePolicyText(text, caps);
  const hasPolicy = !!(p.fuelType || p.value !== undefined || p.unit || p.period);
  return {
    reply: CANNED[intent],
    intent,
    policy: hasPolicy ? { fuelType: p.fuelType ?? null, value: p.value ?? null, unit: p.unit ?? null, period: p.period ?? null, scope: (p.scope as any) ?? null } : null,
    branch: intent === 'move_vehicles' ? null : found[0]?.code ?? null,
    targetBranch: intent === 'move_vehicles' ? found.at(-1)?.code ?? null : null,
    vehicles: [...text.matchAll(/\bP\d{1,2}\b/g)].map((m) => m[0]),
  };
}

export type AssistCard =
  | { card: 'policy'; policy: Partial<FuelPolicy>; errors: string[]; questions: string[]; summary?: string }
  | { card: 'change_limits'; branchId: string | null; vehicleIds: string[]; policy: Partial<FuelPolicy>; errors: string[] }
  | { card: 'move_vehicles'; vehicleIds: string[]; targetBranchId: string | null; errors: string[] }
  | { card: 'refuel_failure'; vehicleId: string | null; errors: string[] }
  | { card: 'open'; target: 'vehicle' | 'excel' | 'drivers' | 'status' | 'classic' | 'support' | 'help' }
  | { card: 'none' };

export type AssistEvents = {
  ack: (x: { ref: string; ackMs: number }) => void;
  delta: (text: string) => void;
  result: (x: { ref: string; intent: IntentName; reply: string; card: AssistCard; source: 'model' | 'rules'; servedBy: string | null; fallbackUsed: boolean; interrupted: boolean; firstUsefulMs: number | null; totalMs: number }) => void;
};

export class AssistService {
  router: AiRouter;
  demo: DemoProvider[] = [];
  private demoCaps = new Map<string, { caps: FuelCapabilities; branches: { code: string; name: string }[] }>();
  private rate = new Map<string, number[]>();

  constructor(private ctx: Ctx, providers?: LlmProvider[]) {
    const a = ctx.cfg.ai;
    const list: LlmProvider[] = providers ?? [];
    if (!providers) {
      for (const name of a.order) {
        if (name === 'openai' && a.openai.apiKey) list.push(new OpenAIProvider({ apiKey: a.openai.apiKey, model: a.openai.model, baseURL: a.openai.baseURL, timeoutMs: a.totalTimeoutMs }));
        if (name === 'anthropic' && a.anthropic.apiKey) list.push(new AnthropicProvider({ apiKey: a.anthropic.apiKey, model: a.anthropic.model, baseURL: a.anthropic.baseURL, timeoutMs: a.totalTimeoutMs, effort: a.anthropic.effort, serverFallbacks: a.anthropic.serverFallbacks }));
      }
      if (!list.length && ctx.cfg.demoMode && a.demoWhenNoKeys) {
        // مزوّدان محاكيان لعرض التحويل في البيئة التجريبية بلا شبكة ولا مفاتيح
        this.demo = [new DemoProvider('demo-primary', (u) => this.demoRespond(u)), new DemoProvider('demo-fallback', (u) => this.demoRespond(u), 120)];
        list.push(...this.demo);
      }
    }
    this.router = new AiRouter(list, { ...a }, () => this.spentToday());
  }

  status() {
    return {
      providers: this.router.providers.map((p) => ({ name: p.name, model: p.model, simulated: p.name === 'demo' })),
      breakers: this.router.breakerState(),
      fallbackEnabled: this.ctx.cfg.ai.fallbackEnabled,
      spentTodayUsd: Number(this.spentToday().toFixed(4)),
      dailyCostCapUsd: this.ctx.cfg.ai.dailyCostCapUsd,
    };
  }

  private spentToday() {
    const since = Date.now() - 86_400_000;
    return (this.ctx.db.prepare('SELECT COALESCE(SUM(cost_usd),0) c FROM ai_calls WHERE at > ?').get(since) as any).c as number;
  }

  private demoRespond(prompt: string) {
    const m = /<user_message>\n([\s\S]*?)\n<\/user_message>/.exec(prompt);
    const info = this.demoCaps.get(prompt);
    const act = rulesAction(m?.[1] ?? '', info!.caps, info!.branches);
    return JSON.stringify(act);
  }

  private allowRate(sessionId: string) {
    const now = Date.now();
    const arr = (this.rate.get(sessionId) ?? []).filter((t) => now - t < 60_000);
    if (arr.length >= this.ctx.cfg.ai.maxRequestsPerSessionPerMinute) return false;
    arr.push(now); this.rate.set(sessionId, arr);
    return true;
  }

  /**
   * يعالج رسالة واحدة: إشارة استلام فورية، ثم بث الرد، ثم بطاقة متحقق منها من الخادم.
   */
  async handle(input: { text: string; sessionId: string; user: PortalUser | null; step: string }, signal: AbortSignal, on: AssistEvents) {
    const t0 = Date.now();
    const ref = 'AST-' + newId().slice(0, 10).toUpperCase();
    on.ack({ ref, ackMs: Date.now() - t0 });
    const text = String(input.text ?? '').slice(0, 500);
    const u = input.user;
    const caps = await this.ctx.int.fleet.getCapabilities(u?.accountId ?? '');
    const allBranches = u ? await this.ctx.int.fleet.listBranches(u.accountId) : [];
    const vis = u ? visibleBranchIds(u, allBranches) : [];
    const branches = allBranches.filter((b) => vis.includes(b.id));
    const red = redactForProvider(text);
    const pc: PromptContext = {
      step: input.step,
      fuelTypes: caps.fuelTypes.map((f) => ({ code: f.code, label: f.label })),
      units: caps.units, periods: caps.periods,
      branches: branches.map((b) => ({ code: b.code, name: b.name })),
    };

    // القواعد أولًا للحالات المعلومة نتيجتها (أسرع وأرخص)، والنموذج لما يحتاج فهمًا
    const quick = interpret(text, caps);
    const known = ['registration_status', 'classic_path', 'support', 'import_vehicles', 'import_drivers', 'add_driver', 'add_vehicle'].includes(quick.intent);
    let route: RouteResult | null = null;
    let action: Action | null = null;
    let source: 'model' | 'rules' = 'rules';
    if (!known && this.router.providers.length && this.allowRate(input.sessionId)) {
      const req = { system: SYSTEM_PROMPT, user: userPrompt(red.text, pc), maxOutputTokens: this.ctx.cfg.ai.maxOutputTokens };
      this.demoCaps.set(req.user, { caps, branches: pc.branches });
      try {
        route = await this.router.run('intent', req, { signal, onDelta: on.delta });
      } finally { this.demoCaps.delete(req.user); }
      this.record(ref, route);
      if (route.action) { action = route.action; source = 'model'; }
    }
    if (signal.aborted) { this.saveRequest(ref, input.sessionId, t0, route, 'aborted'); return; }
    if (!action) action = rulesAction(red.text, caps, pc.branches);
    const card = await this.resolve(action, red.plates, u, caps, branches);
    const reply = route?.replyStreamed || action.reply;
    if (!route?.replyStreamed) on.delta(reply);
    const totalMs = Date.now() - t0;
    this.saveRequest(ref, input.sessionId, t0, route, route?.interrupted ? 'interrupted' : source === 'model' ? 'model' : 'rules');
    on.result({ ref, intent: action.intent, reply, card, source, servedBy: route?.servedBy ?? null, fallbackUsed: !!route?.fallbackUsed, interrupted: !!route?.interrupted, firstUsefulMs: route?.firstUsefulMs ?? totalMs, totalMs });
  }

  /** تحقق الخادم من مخرجات النموذج: الرموز من إمكانات النظام، الفروع من الحساب المصرّح، اللوحات من الجدول المؤقت */
  private async resolve(a: Action, plates: Map<string, string>, u: PortalUser | null, caps: FuelCapabilities, branches: Branch[]): Promise<AssistCard> {
    const pol: Partial<FuelPolicy> = {};
    if (a.policy) {
      if (a.policy.fuelType && caps.fuelTypes.some((f) => f.code === a.policy!.fuelType)) pol.fuelType = a.policy.fuelType;
      if (typeof a.policy.value === 'number' && Number.isFinite(a.policy.value) && a.policy.value > 0) pol.value = a.policy.value;
      if (a.policy.unit && caps.units.some((x) => x.code === a.policy!.unit)) pol.unit = a.policy.unit;
      if (a.policy.period && caps.periods.some((x) => x.code === a.policy!.period)) pol.period = a.policy.period;
    }
    const branchOf = (s: string | null) => {
      if (!s) return null;
      const f = foldArabic(s);
      return branches.find((b) => b.code.toLowerCase() === s.toLowerCase() || foldArabic(b.name) === f || foldArabic(b.name).includes(f.replace(/^فرع\s*/, ''))) ?? null;
    };
    const vehicleIds = async () => {
      if (!u) return [];
      const out: string[] = [];
      for (const ref of a.vehicles) {
        const key = plates.get(ref);
        if (!key) continue;
        const v = await this.ctx.int.fleet.findVehicleByPlate(u.accountId, key);
        if (v && can(u, 'fleet.view', v.branchId)) out.push(v.id);
      }
      return out;
    };
    switch (a.intent) {
      case 'policy': {
        const errors = Object.keys(pol).length === 4 ? validatePolicy(pol, caps) : [];
        const questions: string[] = [];
        if (a.policy?.scope === 'ambiguous') questions.push('هل الحد لكل مركبة أو حد مشترك لكل المركبات؟' + (caps.sharedLimitSupported ? '' : ' (الحد المشترك غير مدعوم حاليًا)'));
        if (!pol.fuelType) questions.push('وش نوع الوقود؟');
        if (!pol.value || !pol.unit) questions.push('كم الحد لكل مركبة وبأي وحدة؟');
        if (!pol.period) questions.push('الحد يومي أو أسبوعي أو شهري؟');
        return { card: 'policy', policy: pol, errors, questions, summary: errors.length || questions.length ? undefined : describePolicy(pol as FuelPolicy, caps) };
      }
      case 'change_limits': {
        if (!u) return { card: 'open', target: 'status' };
        const b = branchOf(a.branch);
        const ids = await vehicleIds();
        const errors: string[] = [];
        if (!b && !ids.length) errors.push('حدد الفرع أو المركبات التي تريد تعديل حدودها');
        if (b && !can(u, 'fleet.write', b.id)) errors.push('لا تملك صلاحية تعديل حدود هذا الفرع');
        return { card: 'change_limits', branchId: b?.id ?? null, vehicleIds: ids, policy: pol, errors };
      }
      case 'move_vehicles': {
        if (!u) return { card: 'open', target: 'status' };
        const t = branchOf(a.targetBranch);
        return { card: 'move_vehicles', vehicleIds: await vehicleIds(), targetBranchId: t?.id ?? null, errors: t ? [] : a.targetBranch ? ['الفرع المطلوب غير موجود ضمن فروعك المصرّح بها'] : [] };
      }
      case 'refuel_failure': {
        if (!u) return { card: 'open', target: 'status' };
        const ids = await vehicleIds();
        return { card: 'refuel_failure', vehicleId: ids[0] ?? null, errors: [] };
      }
      case 'add_vehicle': return { card: 'open', target: 'vehicle' };
      case 'import_vehicles': return { card: 'open', target: 'excel' };
      case 'add_driver': case 'import_drivers': return { card: 'open', target: 'drivers' };
      case 'registration_status': return { card: 'open', target: 'status' };
      case 'classic_path': return { card: 'open', target: 'classic' };
      case 'support': return { card: 'open', target: 'support' };
      case 'help': return { card: 'open', target: 'help' };
      default: return { card: 'none' };
    }
  }

  private record(ref: string, r: RouteResult) {
    const ins = this.ctx.db.prepare('INSERT INTO ai_calls(request_ref,task,provider,model,outcome,attempt,fallback,ttft_ms,total_ms,input_tokens,output_tokens,cost_usd,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
    r.attempts.forEach((a, i) => ins.run(ref, 'intent', a.provider, a.model, a.outcome, i + 1, i > 0 ? 1 : 0, a.ttftMs, a.totalMs, a.usage.inputTokens, a.usage.outputTokens, a.costUsd, Date.now()));
  }
  private saveRequest(ref: string, sessionId: string, t0: number, r: RouteResult | null, outcome: string) {
    this.ctx.db.prepare('INSERT INTO assist_requests(ref,session_id,ack_ms,first_useful_ms,total_ms,served_by,fallback,outcome,at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(ref, sessionId, 0, r?.firstUsefulMs ?? Date.now() - t0, Date.now() - t0, r?.servedBy ?? 'rules', r?.fallbackUsed ? 1 : 0, outcome, t0);
  }
}

/** تقرير الأداء للمحادثة والمزوّدين — أرقام وتوقيتات فقط */
export function assistReport(ctx: Ctx) {
  const pct = (arr: number[], p: number) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
  const reqs = ctx.db.prepare('SELECT * FROM assist_requests').all() as any[];
  const calls = ctx.db.prepare('SELECT * FROM ai_calls').all() as any[];
  const fu = reqs.filter((r) => r.outcome !== 'aborted').map((r) => r.first_useful_ms as number);
  const tot = reqs.filter((r) => r.outcome !== 'aborted').map((r) => r.total_ms as number);
  const byProvider: Record<string, any> = {};
  for (const c of calls) {
    const k = `${c.provider}:${c.model}`;
    const b = (byProvider[k] ??= { provider: c.provider, model: c.model, requests: 0, ok: 0, timeouts: 0, rateLimited: 0, errors: 0, invalidOutput: 0, interrupted: 0, asFallback: 0, ttft: [] as number[], total: [] as number[], inputTokens: 0, outputTokens: 0, costUsd: 0 });
    b.requests++;
    if (c.outcome === 'ok') b.ok++; else if (c.outcome === 'timeout') b.timeouts++; else if (c.outcome === 'rate_limited') b.rateLimited++;
    else if (c.outcome === 'invalid_output') b.invalidOutput++; else if (c.outcome === 'interrupted') b.interrupted++; else if (c.outcome !== 'skipped_open_circuit') b.errors++;
    if (c.fallback) b.asFallback++;
    if (c.ttft_ms != null) b.ttft.push(c.ttft_ms);
    b.total.push(c.total_ms); b.inputTokens += c.input_tokens; b.outputTokens += c.output_tokens; b.costUsd += c.cost_usd;
  }
  const fallbacks = reqs.filter((r) => r.fallback);
  return {
    requests: reqs.length,
    firstUseful: { p50: pct(fu, 50), p95: pct(fu, 95), within2s: fu.filter((x) => x <= 2000).length },
    complete: { p50: pct(tot, 50), p95: pct(tot, 95), within5s: tot.filter((x) => x <= 5000).length },
    fallback: { count: fallbacks.length, succeeded: fallbacks.filter((r) => r.outcome === 'model').length, p95TotalMs: pct(fallbacks.map((r) => r.total_ms), 95) },
    bySource: { model: reqs.filter((r) => r.outcome === 'model').length, rules: reqs.filter((r) => r.outcome === 'rules').length, interrupted: reqs.filter((r) => r.outcome === 'interrupted').length },
    providers: Object.values(byProvider).map((b: any) => ({ ...b, ttftP50: pct(b.ttft, 50), ttftP95: pct(b.ttft, 95), totalP95: pct(b.total, 95), ttft: undefined, total: undefined, costUsd: Number(b.costUsd.toFixed(5)) })),
  };
}
