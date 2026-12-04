import type { WritableSignal } from '@angular/core';
import type { Api, AssistResult } from '../core/api';
import type { Msg } from './thread';

let current: { abort: () => void } | null = null;

/**
 * يرسل رسالة العميل ويبث الرد داخل فقاعة واحدة: نقاط الكتابة فور الإشارة، ثم النص كما يصل،
 * ثم يعيد النتيجة المتحقق منها لفتح البطاقة المناسبة. رسالة جديدة تلغي الرد السابق.
 */
export async function streamInto(api: Api, msgs: WritableSignal<Msg[]>, nextId: () => number, text: string, step: string): Promise<AssistResult | null> {
  current?.abort();
  const id = nextId();
  msgs.update((m) => [...m, { id, from: 'miftah', text: '', typing: true }]);
  const patch = (p: Partial<Msg>) => msgs.update((m) => m.map((x) => (x.id === id ? { ...x, ...p } : x)));
  let result: AssistResult | null = null;
  let err = '';
  const s = api.stream(text, step, {
    delta: (t) => msgs.update((m) => m.map((x) => (x.id === id ? { ...x, text: x.text + t } : x))),
    result: (r) => { result = r; },
    error: (m) => { err = m; },
  });
  current = s;
  await s.done;
  if (current === s) current = null;
  const r = result as AssistResult | null;
  if (r) {
    patch({ typing: false, text: r.reply || msgs().find((x) => x.id === id)?.text || '', tone: r.interrupted ? 'warn' : undefined });
    if (r.interrupted) patch({ meta: 'انقطع الرد قبل اكتماله. عرضت لك البطاقة مباشرة، وتقدر تعيد السؤال.' });
  } else patch({ typing: false, text: err || 'تعذر الرد الآن. طلبك محفوظ؛ أعد المحاولة.', tone: 'err' });
  return r;
}
