import type { Ctx } from './context.js';

export type JourneyEvent =
  | 'journey_started' | 'document_read' | 'document_needs_correction' | 'document_rejected' | 'field_corrected'
  | 'contact_completed' | 'review_confirmed' | 'otp_sent' | 'phone_verified' | 'otp_failed'
  | 'account_submitted' | 'account_opened' | 'account_pending_review' | 'redirect_existing' | 'support_requested'
  | 'first_vehicle_preview' | 'first_vehicle_saved' | 'resumed' | 'classic_path' | 'document_pending_read' | 'staff_claimed' | 'staff_resolved';

/** أحداث القياس تحمل مرجع المسودة وتوقيتًا فقط — بلا قيم مستندات أو بيانات اتصال */
export function track(ctx: Ctx, draftId: string, event: JourneyEvent, meta?: Record<string, string | number | boolean>) {
  ctx.db.prepare('INSERT INTO journey_events(draft_id,event,at,meta) VALUES(?,?,?,?)').run(draftId, event, Date.now(), meta ? JSON.stringify(meta) : null);
}

const STEPS: [string, JourneyEvent, JourneyEvent][] = [
  ['قراءة المستندات', 'journey_started', 'document_read'],
  ['المراجعة', 'document_read', 'review_confirmed'],
  ['التحقق من الجوال', 'review_confirmed', 'phone_verified'],
  ['فتح الحساب', 'account_submitted', 'account_opened'],
  ['أول مركبة وسياستها', 'account_opened', 'first_vehicle_saved'],
];

export function journeyReport(ctx: Ctx) {
  const target = ctx.cfg.journeyTargetSeconds * 1000;
  const rows = ctx.db.prepare('SELECT d.id, d.ref, d.status FROM drafts d ORDER BY d.created_at').all() as any[];
  const events = ctx.db.prepare('SELECT draft_id, event, at, meta FROM journey_events ORDER BY at').all() as any[];
  const byDraft = new Map<string, any[]>();
  for (const e of events) (byDraft.get(e.draft_id) ?? byDraft.set(e.draft_id, []).get(e.draft_id)!).push(e);
  const journeys = rows.map((d) => {
    const ev = byDraft.get(d.id) ?? [];
    const first = (n: string) => ev.find((e) => e.event === n)?.at as number | undefined;
    const last = (n: string) => [...ev].reverse().find((e) => e.event === n)?.at as number | undefined;
    const start = first('journey_started');
    const end = first('first_vehicle_saved');
    const reviewNeeded = ev.some((e) => e.event === 'account_pending_review');
    const redirected = ev.some((e) => e.event === 'redirect_existing');
    const support = ev.some((e) => e.event === 'support_requested');
    const docsCorrected = ev.filter((e) => e.event === 'document_needs_correction').length;
    const docsRead = ev.filter((e) => e.event === 'document_read').length;
    const steps = STEPS.map(([label, a, b]) => { const s = first(a), t = last(b); return { label, ms: s && t && t >= s ? t - s : null }; });
    let dropReason: string | null = null;
    if (!end) {
      const lastEv = ev[ev.length - 1]?.event;
      dropReason = redirected ? 'حساب قائم — تحويل للمسار الآمن' : reviewNeeded ? 'الطلب قيد المراجعة' : lastEv ? `توقف بعد: ${lastEv}` : 'لم يبدأ الرفع';
    }
    return {
      ref: d.ref, status: d.status, started: !!start, totalMs: start && end ? end - start : null, steps,
      eligible: !!start && !reviewNeeded && !redirected, completed: !!end, within: !!(start && end && end - start <= target),
      support, docsRead, docsCorrected, dropReason,
    };
  });
  const started = journeys.filter((j) => j.started);
  const eligible = started.filter((j) => j.eligible);
  const completed = eligible.filter((j) => j.completed);
  const within = completed.filter((j) => j.within);
  const durations = completed.map((j) => j.totalMs!).sort((a, b) => a - b);
  const pct = (p: number) => (durations.length ? durations[Math.min(durations.length - 1, Math.floor(p * durations.length))] : null);
  const totalDocs = journeys.reduce((a, j) => a + j.docsRead, 0);
  const correctedDocs = journeys.reduce((a, j) => a + j.docsCorrected, 0);
  const reasons: Record<string, number> = {};
  for (const j of started) if (j.dropReason) reasons[j.dropReason] = (reasons[j.dropReason] ?? 0) + 1;
  return {
    targetSeconds: ctx.cfg.journeyTargetSeconds,
    started: started.length,
    eligible: eligible.length,
    completed: completed.length,
    withinTarget: within.length,
    withinTargetRate: eligible.length ? within.length / eligible.length : null,
    completedWithoutSupportRate: started.length ? started.filter((j) => j.completed && !j.support).length / started.length : null,
    documentsNeedingCorrectionRate: totalDocs ? correctedDocs / totalDocs : null,
    p50Ms: pct(0.5), p90Ms: pct(0.9),
    stepAverages: STEPS.map(([label], i) => { const v = started.map((j) => j.steps[i].ms).filter((x): x is number => x !== null); return { label, avgMs: v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null, n: v.length }; }),
    dropReasons: reasons,
    journeys: journeys.map(({ ref, status, totalMs, within, completed, eligible, dropReason, steps }) => ({ ref, status, totalMs, within, completed, eligible, dropReason, steps })),
  };
}
