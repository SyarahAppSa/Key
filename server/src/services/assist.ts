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
import { AppError } from './context.js';
import type { ReportsService } from './reports.js';
import { fmtSar, fmtL, fmtN, WEEKDAYS } from './reports.js';
import { NetworkService } from './network.js';
import {
  isOutOfScope, OUT_OF_SCOPE_REPLY, matchHelp, parseAccountQuestion, isReportRequest, parseReportRequest, parsePeriod,
  parseStationsQuery, parseCoverageQuery, parseCustomersQuery, matchPlace, norm, type PeriodKey,
} from './answers.js';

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
  help: 'أقدر أساعدك في التسجيل، المركبات والسائقين، حدود الوقود، تقارير الصرف، المحطات، والمحفظة والفواتير.',
  unknown: 'ما فهمت طلبك تمامًا. تقدر تسألني عن الصرف والتقارير، المركبات والسائقين، حدود الوقود، المحطات، أو المحفظة والفواتير.',
  reports: 'جهزت لك إعدادات التقرير، راجعها قبل التفعيل.', account_question: 'هذي أرقام حسابك من النظام.', stations: 'هذي المحطات المطابقة.',
  coverage: 'هذا انتشار الشبكة حسب دليل المحطات.', customers: 'هذي من قائمة العملاء المعتمدة للنشر.', faq: 'هذا الجواب من مركز المساعدة.', out_of_scope: OUT_OF_SCOPE_REPLY,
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
  | { card: 'refuel_failure'; vehicleId: string | null; errors: string[]; suggested?: boolean }
  | { card: 'answer'; title: string; action: { label: string; target: string } | null; source: 'help_center' }
  | { card: 'figures'; reportId: string | null; periodLabel: string; lines: string[] }
  | { card: 'wallet'; balanceSar: number; updatedAt: number }
  | { card: 'invoices'; invoices: { id: string; period: string; amountSar: number; status: string; dueAt: number }[] }
  | { card: 'stations'; fuel: string | null; place: string | null; askLocation: boolean; results: any[]; total: number; updatedAt: number; sortedByDistance: boolean }
  | { card: 'coverage'; place: string | null; count: number; breakdown: Record<string, number>; updatedAt: number }
  | { card: 'customers'; wording: string; customers: { name: string; sector?: string; story?: string }[]; rankingApproved: boolean; updatedAt: number }
  | { card: 'report_schedule'; drafts: any[]; errors: string[] }
  | { card: 'report_ready'; reportId: string; periodLabel: string; lines: string[] }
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

  private network: NetworkService;
  /** ردود النماذج مفعّلة (لوحة الطوارئ)؛ عند الإيقاف تُجاب الأسئلة من الأنظمة والقواعد */
  modelGate: () => boolean = () => true;
  constructor(private ctx: Ctx, providers?: LlmProvider[], private reports?: ReportsService) {
    this.network = new NetworkService(ctx);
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

    // إجابات مباشرة بلا نموذج: خارج النطاق، مركز المساعدة، أرقام الحساب، التقارير، المحطات، التغطية، العملاء
    const dir = await this.direct(text, u, branches, null).catch((e) => (e instanceof AppError ? { intent: 'account_question' as IntentName, reply: e.message, card: { card: 'none' } as AssistCard, resolution: 'account_data' } : Promise.reject(e)));
    if (dir) {
      on.delta(dir.reply);
      const totalMs = Date.now() - t0;
      this.saveRequest(ref, input.sessionId, t0, null, 'rules', dir.resolution);
      on.result({ ref, intent: dir.intent, reply: dir.reply, card: dir.card, source: 'rules', servedBy: null, fallbackUsed: false, interrupted: false, firstUsefulMs: totalMs, totalMs });
      return;
    }
    // القواعد أولًا للحالات المعلومة نتيجتها (أسرع وأرخص)، والنموذج لما يحتاج فهمًا
    const quick = interpret(text, caps);
    const known = ['registration_status', 'classic_path', 'support', 'import_vehicles', 'import_drivers', 'add_driver', 'add_vehicle'].includes(quick.intent);
    let route: RouteResult | null = null;
    let action: Action | null = null;
    let source: 'model' | 'rules' = 'rules';
    if (!known && this.modelGate() && this.router.providers.length && this.allowRate(input.sessionId)) {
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
    // نية من النموذج ضمن الموضوعات الجديدة: الأرقام والقوائم من الأنظمة مباشرة
    const viaModel = source === 'model' ? await this.direct(text, u, branches, action).catch(() => null) : null;
    let card = viaModel ? viaModel.card : await this.resolve(action, red.plates, u, caps, branches);
    let reply = viaModel ? viaModel.reply : (route?.replyStreamed || action.reply);
    if (!viaModel && card.card === 'refuel_failure' && !card.vehicleId && u) {
      const last = await this.lastDeclined(u, branches);
      if (last) { card = { ...card, vehicleId: last.vehicleId, suggested: true }; reply = `ما ذكرت المركبة. هذي آخر عملية متعذرة في حسابك (${last.plate}). إذا تقصد مركبة ثانية اكتب رقم لوحتها.`; }
      else reply = 'وش رقم لوحة المركبة؟ ما لقيت عمليات متعذرة حديثة في حسابك.';
    }
    if (!route?.replyStreamed || viaModel || reply !== route.replyStreamed) on.delta(route?.replyStreamed ? '\n' + reply : reply);
    const totalMs = Date.now() - t0;
    const resolution = viaModel?.resolution ?? (action.intent === 'unknown' ? 'clarify' : source === 'model' ? 'model' : 'rules');
    this.saveRequest(ref, input.sessionId, t0, route, route?.interrupted ? 'interrupted' : source === 'model' ? 'model' : 'rules', resolution);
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
  private saveRequest(ref: string, sessionId: string, t0: number, r: RouteResult | null, outcome: string, resolution = outcome) {
    const cost = r ? r.attempts.reduce((a, x) => a + (x.costUsd ?? 0), 0) : 0;
    this.ctx.db.prepare('INSERT INTO assist_requests(ref,session_id,ack_ms,first_useful_ms,total_ms,served_by,fallback,outcome,at,resolution,used_ai,cost_usd) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(ref, sessionId, 0, r?.firstUsefulMs ?? Date.now() - t0, Date.now() - t0, r?.servedBy ?? 'rules', r?.fallbackUsed ? 1 : 0, outcome, t0, resolution, r && r.attempts.length ? 1 : 0, cost);
  }

  private async lastDeclined(u: PortalUser, branches: Branch[]) {
    const vs = (await this.ctx.int.fleet.listVehicles(u.accountId)).filter((v) => branches.some((b) => b.id === v.branchId));
    let best: { vehicleId: string; plate: string; at: number } | null = null;
    for (const v of vs) {
      const t = (await this.ctx.int.fleet.listFuelTransactions(u.accountId, v.id, 5)).find((x) => x.status === 'declined');
      if (t && (!best || t.at > best.at)) best = { vehicleId: v.id, plate: v.plateDisplay, at: t.at };
    }
    return best;
  }

  /**
   * يجيب مباشرة من الأنظمة أو بنص جاهز. forced = نية جاءت من النموذج لنص لم تلتقطه القواعد.
   * يعيد null إذا احتاج السؤال فهمًا أعمق (يذهب للنموذج).
   */
  private async direct(text: string, u: PortalUser | null, branches: Branch[], forced: Action | null): Promise<{ intent: IntentName; reply: string; card: AssistCard; resolution: string } | null> {
    const f = forced?.intent;
    if (forced && !['reports', 'account_question', 'stations', 'coverage', 'customers', 'faq', 'out_of_scope'].includes(f!)) return null;
    const t = norm(text) + (forced?.branch ? ' ' + norm(forced.branch) : '');
    if (f === 'out_of_scope' || (!f && isOutOfScope(text))) return { intent: 'out_of_scope', reply: OUT_OF_SCOPE_REPLY, card: { card: 'none' }, resolution: 'out_of_scope' };
    const articles = await this.ctx.int.content.helpArticles();
    const help = matchHelp(text, articles) ?? (f === 'faq' ? matchHelp('كيف ' + text, articles) : null);
    if (help && (!f || f === 'faq')) return { intent: 'faq', reply: help.answer, card: { card: 'answer', title: help.title, action: help.action ?? null, source: 'help_center' }, resolution: 'faq' };
    if (f === 'faq') return { intent: 'faq', reply: 'ما لقيت جوابًا معتمدًا لهذا السؤال في مركز المساعدة. أقدر أوصلك بالدعم مع مرجع لطلبك.', card: { card: 'open', target: 'support' }, resolution: 'faq_missing' };

    const aq = parseAccountQuestion(text) ?? (f === 'account_question' ? { kind: 'spend' as const, metric: 'total' as const, period: parsePeriod(t) } : null);
    if (aq) {
      if (!u) return { intent: 'account_question', reply: 'سجّل دخولك للبوابة عشان أعرض لك أرقام حسابك.', card: { card: 'none' }, resolution: 'account_data' };
      return { intent: 'account_question', ...(await this.accountAnswer(u, aq)), resolution: 'account_data' };
    }
    if ((!f && isReportRequest(text)) || f === 'reports') {
      if (!u) return { intent: 'reports', reply: 'التقارير من داخل حسابك في البوابة. سجّل دخولك وأجهزها لك.', card: { card: 'none' }, resolution: 'reports' };
      return { intent: 'reports', ...(await this.reportsAnswer(u, text, branches)), resolution: 'reports' };
    }
    const { stations, updatedAt } = await this.network.directory();
    const upd = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-arab', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'long', year: 'numeric' }).format(updatedAt);
    const cq = parseCustomersQuery(text) ?? (f === 'customers' ? { askedLargest: /اكبر/.test(t) } : null);
    if (cq) {
      const pc = await this.ctx.int.content.publishedCustomers();
      const largest = cq.askedLargest && pc.rankingApproved;
      const wording = largest ? 'أكبر عملائنا' : 'أبرز عملائنا';
      const note = cq.askedLargest && !pc.rankingApproved ? ' (ما عندنا ترتيب حسب الحجم معتمد للنشر، فهذي أسماء من قائمة العملاء المعتمدة)' : '';
      return { intent: 'customers', reply: `${wording}${note}: ${pc.customers.map((c) => c.name).join('، ')}.`, card: { card: 'customers', wording, customers: pc.customers, rankingApproved: pc.rankingApproved, updatedAt: pc.updatedAt }, resolution: 'customers' };
    }
    const cov = parseCoverageQuery(t, stations) ?? (f === 'coverage' ? { place: matchPlace(t, stations), unknownCity: null } : null);
    if (cov) {
      if (!cov.place && cov.unknownCity) return { intent: 'coverage', reply: `ما فيه محطات فعّالة لسيارة آب في هذي المدينة حاليًا حسب دليل الشبكة (آخر تحديث ${upd}).`, card: { card: 'coverage', place: cov.unknownCity, count: 0, breakdown: {}, updatedAt }, resolution: 'coverage' };
      const c = await this.network.coverage(cov.place);
      const where = cov.place ? (cov.place.kind === 'region' ? `منطقة ${cov.place.name}` : cov.place.kind === 'district' ? `حي ${cov.place.name}` : cov.place.name) : 'المملكة';
      const reply = c.count ? `عندنا ${fmtN(c.count)} محطة فعّالة في ${where}${cov.place ? '' : ` في ${fmtN((c as any).cities)} مدينة`}. آخر تحديث للدليل ${upd}.` : `ما فيه محطات فعّالة لسيارة آب في ${where} حاليًا. آخر تحديث للدليل ${upd}.`;
      return { intent: 'coverage', reply, card: { card: 'coverage', place: cov.place?.name ?? null, count: c.count, breakdown: (c as any).byCity ?? (c as any).byRegion ?? {}, updatedAt }, resolution: 'coverage' };
    }
    const sq = parseStationsQuery(t, stations) ?? (f === 'stations' ? { fuel: null, place: matchPlace(t, stations), nearest: true } : null);
    if (sq) {
      const fuelTxt = sq.fuel ? { diesel: ' فيها ديزل', '91': ' فيها بنزين ٩١', '95': ' فيها بنزين ٩٥' }[sq.fuel] : '';
      if (!sq.place) return { intent: 'stations', reply: `شارك موقعك أو اكتب المدينة والحي، وأعرض لك المحطات${fuelTxt} مرتبة حسب الأقرب.`, card: { card: 'stations', fuel: sq.fuel, place: null, askLocation: true, results: [], total: 0, updatedAt, sortedByDistance: false }, resolution: 'stations' };
      const r = await this.network.search({ fuel: sq.fuel, place: sq.place });
      const where = sq.place.kind === 'district' ? `حي ${sq.place.name}` : sq.place.name;
      const reply = r.total ? `لقيت ${fmtN(r.total)} محطة${fuelTxt} في ${where}. شارك موقعك إذا تبيها مرتبة حسب الأقرب.` : `ما لقيت محطة${fuelTxt} في ${where} حسب الدليل. شارك موقعك وأعرض لك الأقرب.`;
      return { intent: 'stations', reply, card: { card: 'stations', fuel: sq.fuel, place: where, askLocation: !r.total, results: r.results, total: r.total, updatedAt, sortedByDistance: false }, resolution: 'stations' };
    }
    return null;
  }

  private async accountAnswer(u: PortalUser, q: NonNullable<ReturnType<typeof parseAccountQuestion>>): Promise<{ reply: string; card: AssistCard }> {
    if (q.kind === 'wallet' || q.kind === 'invoices') {
      if (!(u.role === 'owner' || u.role === 'admin')) return { reply: 'المحفظة والفواتير يطّلع عليها مالك الحساب أو مديره.', card: { card: 'none' } };
      if (q.kind === 'wallet') {
        const w = await this.ctx.int.billing.getWallet(u.accountId);
        return { reply: `رصيد المحفظة ${fmtSar(w.balanceSar)}.`, card: { card: 'wallet', balanceSar: w.balanceSar, updatedAt: w.updatedAt } };
      }
      const inv = await this.ctx.int.billing.listInvoices(u.accountId, 3);
      const due = inv.find((i) => i.status === 'due');
      return { reply: inv.length ? `آخر فاتورة: ${inv[0].period} بمبلغ ${fmtSar(inv[0].amountSar)} (${inv[0].status === 'paid' ? 'مدفوعة' : 'مستحقة'}).${due && due !== inv[0] ? ` وفيه فاتورة مستحقة: ${due.period}.` : ''}` : 'ما فيه فواتير بعد.', card: { card: 'invoices', invoices: inv } };
    }
    if (!this.reports) return { reply: 'التقارير غير مفعّلة.', card: { card: 'none' } };
    const map: Record<PeriodKey, any> = { today: 'today', yesterday: 'yesterday', this_week: 'this_week', last_week: 'last_week', this_month: 'this_month', last_month: 'last_month' };
    const pk = q.period ?? 'this_month';
    const r = await this.reports.reportNow(u, { period: map[pk], scope: { type: 'account' } });
    const name: Record<PeriodKey, string> = { today: 'اليوم', yesterday: 'أمس', this_week: 'هذا الأسبوع', last_week: 'الأسبوع اللي راح', this_month: 'هذا الشهر', last_month: 'الشهر اللي راح' };
    const d = r.data, when = name[pk];
    const scopeNote = u.branchIds === 'all' ? '' : ` (حسب صلاحيتك: ${d.scopeLabel})`;
    let reply: string;
    if (!d.totals.transactions) reply = `ما فيه عمليات تعبئة مكتملة ${when}${scopeNote}.`;
    else if (q.metric === 'top_branch') reply = d.byBranch.length > 1 ? `أعلى فرع ${when}: ${d.topBranch!.name} بـ${fmtSar(d.topBranch!.amountSar)} و${fmtL(d.topBranch!.liters)}.` : `صلاحيتك على ${d.scopeLabel} فقط، وصرف ${when} ${fmtSar(d.totals.amountSar)}.`;
    else if (q.metric === 'top_vehicle') reply = `أعلى مركبة ${when}: ${d.topVehicle!.plate} (${d.topVehicle!.branchName}) بـ${fmtSar(d.topVehicle!.amountSar)} و${fmtL(d.topVehicle!.liters)}${scopeNote}.`;
    else if (q.metric === 'liters') reply = `عبّيتوا ${when} ${fmtL(d.totals.liters)} في ${fmtN(d.totals.transactions)} عملية${scopeNote}.`;
    else reply = `صرفتوا ${when} ${fmtSar(d.totals.amountSar)}: ${fmtL(d.totals.liters)} في ${fmtN(d.totals.transactions)} عملية${scopeNote}.`;
    return { reply, card: { card: 'figures', reportId: r.id, periodLabel: d.period.label, lines: r.summary } };
  }

  private async reportsAnswer(u: PortalUser, text: string, visible: Branch[]): Promise<{ reply: string; card: AssistCard }> {
    if (!this.reports) return { reply: 'التقارير غير مفعّلة.', card: { card: 'none' } };
    const all = await this.ctx.int.fleet.listBranches(u.accountId);
    const users = await this.ctx.int.identity.listAccountUsers(u.accountId);
    const drafts = parseReportRequest(text, { me: u, users, branches: all });
    const errors: string[] = [];
    if (drafts[0].frequency === 'now') {
      const pk = parsePeriod(norm(text)) ?? 'last_week';
      const sc = drafts[0].scope;
      if (sc.type === 'branches' && !sc.branchIds.every((b) => visible.some((v) => v.id === b))) return { reply: 'ما عندك صلاحية اطلاع على الفرع المطلوب.', card: { card: 'none' } };
      const r = await this.reports.reportNow(u, { period: pk === 'today' ? 'this_week' : (pk as any), scope: sc });
      return { reply: `جاهز: تقرير ${r.data.scopeLabel} (${r.data.period.label}). ${r.summary[0]}.`, card: { card: 'report_ready', reportId: r.id, periodLabel: r.data.period.label, lines: r.summary } };
    }
    const out = [];
    for (const d of drafts) {
      if (d.scope.type === 'branches') {
        const bad = d.scope.branchIds.filter((b) => !visible.some((v) => v.id === b));
        if (bad.length) { errors.push(`ما عندك صلاحية على ${all.filter((b) => bad.includes(b.id)).map((b) => b.name).join('، ')}`); continue; }
      }
      const opts = await this.reports.recipientOptions(u, d.scope).catch(() => []);
      const recips = d.recipients.map((r) => {
        const o = opts.find((x) => x.userId === r.userId);
        const ru = users.find((x) => x.id === r.userId);
        return { userId: r.userId, name: ru?.name ?? '—', self: r.userId === u.id, channel: r.channel, address: o ? (r.channel === 'email' ? o.email : r.channel === 'whatsapp' ? o.whatsapp : null) : null, allowed: !!o };
      });
      for (const r of recips) if (!r.allowed) errors.push(`${r.name.split(' (')[0]} ما عنده صلاحية اطلاع على نطاق هذا التقرير`);
      if (d.recipients.length === 0 || (d.scope.type === 'branches' && /(مدير|مديره)\s*(ال)?فرع/.test(norm(text)) && !d.recipients.some((r) => r.userId !== u.id))) errors.push('ما لقيت مدير فرع مسجّل لهذا الفرع، اختر المستلم');
      const scopeLabel = d.scope.type === 'account' ? 'كل الفروع' : all.filter((b) => (d.scope as any).branchIds.includes(b.id)).map((b) => b.name).join('، ');
      out.push({ ...d, recipients: recips.filter((r) => r.allowed), scopeLabel, weekdayLabel: d.weekday !== null ? WEEKDAYS[d.weekday] : null });
    }
    const missing = [...new Set(out.flatMap((d) => d.missing))];
    const ask = missing.includes('frequency') ? ' تبيه يومي أو أسبوعي أو شهري؟' : missing.includes('time') ? ' وش الوقت المناسب؟' : missing.includes('channel') ? ' يوصلك بالواتساب أو الإيميل؟' : '';
    return { reply: `جهزت لك إعدادات الإرسال${out.length > 1 ? ` (${fmtN(out.length)} تقارير)` : ''}، راجعها وأكّد قبل التفعيل.${ask}`, card: { card: 'report_schedule', drafts: out, errors } };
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
  // كيف حُلّت الأسئلة، والتكلفة لكل محادثة مكتملة (المحادثة = جلسة؛ مكتملة إذا انتهى آخر طلب فيها بجواب لا بسؤال توضيح أو انقطاع)
  const byResolution: Record<string, number> = {};
  for (const r of reqs) byResolution[r.resolution ?? r.outcome] = (byResolution[r.resolution ?? r.outcome] ?? 0) + 1;
  const sessions = new Map<string, any[]>();
  for (const r of reqs) { const k = r.session_id ?? r.ref; (sessions.get(k) ?? sessions.set(k, []).get(k)!).push(r); }
  const convCosts: number[] = [];
  for (const rs of sessions.values()) {
    rs.sort((a, b) => a.at - b.at);
    const last = rs[rs.length - 1];
    if (['clarify', 'aborted', 'interrupted', 'faq_missing'].includes(last.resolution ?? last.outcome)) continue;
    convCosts.push(rs.reduce((a, x) => a + (x.cost_usd ?? 0), 0));
  }
  const answered = reqs.filter((r) => r.outcome !== 'aborted');
  const noAi = answered.filter((r) => !r.used_ai).length;
  return {
    withoutAi: { count: noAi, of: answered.length, rate: answered.length ? Math.round((noAi / answered.length) * 1000) / 10 : null },
    byResolution,
    conversations: {
      total: sessions.size, completed: convCosts.length,
      costPerCompletedUsd: { avg: convCosts.length ? Number((convCosts.reduce((a, b) => a + b, 0) / convCosts.length).toFixed(5)) : null, p95: convCosts.length ? Number(pct(convCosts, 95)!.toFixed(5)) : null, max: convCosts.length ? Number(Math.max(...convCosts).toFixed(5)) : null },
    },
    requests: reqs.length,
    firstUseful: { p50: pct(fu, 50), p95: pct(fu, 95), within2s: fu.filter((x) => x <= 2000).length },
    complete: { p50: pct(tot, 50), p95: pct(tot, 95), within5s: tot.filter((x) => x <= 5000).length },
    fallback: { count: fallbacks.length, succeeded: fallbacks.filter((r) => r.outcome === 'model').length, p95TotalMs: pct(fallbacks.map((r) => r.total_ms), 95) },
    bySource: { model: reqs.filter((r) => r.outcome === 'model').length, rules: reqs.filter((r) => r.outcome === 'rules').length, interrupted: reqs.filter((r) => r.outcome === 'interrupted').length },
    providers: Object.values(byProvider).map((b: any) => ({ ...b, ttftP50: pct(b.ttft, 50), ttftP95: pct(b.ttft, 95), totalP95: pct(b.total, 95), ttft: undefined, total: undefined, costUsd: Number(b.costUsd.toFixed(5)) })),
  };
}
