import { Injectable, signal } from '@angular/core';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) { super(message); }
}

export type FieldView = { label: string; value: string | null; source: 'document' | 'customer' | 'verified' | null; status: 'ok' | 'needs_review' | 'missing' | 'conflict' | 'invalid'; note?: string; docName?: string; page?: number; candidates?: { value: string; docName: string; page: number }[] };
export type DocView = { id: string; kind: string; name: string; status: string; error: string | null; replaced: boolean; flags: string[]; fieldsRead: string[]; pages: number | null; parentId?: string | null; pageFrom?: number | null; pageTo?: number | null };
export type DraftView = {
  id: string; ref: string; status: string; next: string; stage: number; progress: string[];
  documents: DocView[]; fields: Record<string, FieldView>; blocking: { key: string; label: string; status: string; note?: string }[];
  review: { hash: string; confirmed: boolean; requiresEmailVerification: boolean };
  authorization: { basis: string | null; satisfied: boolean; requirement: string | null };
  registry: { found: boolean; status?: string } | null; flags: string[];
  verification: { phone: string; email: string };
  account: { outcome: string; accountId?: string; accountStatus?: string; requestRef: string; nextStep?: string | null } | null;
  firstVehicle: any;
};
export type Option = { code: string; label: string };
export type Caps = { fuelTypes: Option[]; units: Option[]; periods: Option[]; limits: Record<string, Record<string, { min: number; max: number }>>; sharedLimitSupported: boolean; maxDriversPerVehicle: number };
export type Me = { user: { id: string; name: string; role: string; accountId: string; branches: { id: string; code: string; name: string; canWrite: boolean }[]; canWrite: boolean; canManageBranches: boolean } | null; accountStatus: string | null; miftahAvailable: boolean };

@Injectable({ providedIn: 'root' })
export class Api {
  readonly config = signal<any>(null);
  async req<T = any>(method: string, url: string, body?: any, extraHeaders: Record<string, string> = {}): Promise<T> {
    const isForm = body instanceof FormData;
    const res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: { 'x-miftah': '1', ...(body && !isForm ? { 'content-type': 'application/json' } : {}), ...extraHeaders },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? 'تعذر الاتصال، حاول مجددًا', data?.error?.details);
    return data as T;
  }
  get<T = any>(u: string) { return this.req<T>('GET', u); }
  /** للصفحات العامة: الرمز في ترويسة لا في العنوان */
  getWith<T = any>(u: string, h: Record<string, string>) { return this.req<T>('GET', u, undefined, h); }
  postWith<T = any>(u: string, b: any, h: Record<string, string>) { return this.req<T>('POST', u, b, h); }
  post<T = any>(u: string, b: any = {}) { return this.req<T>('POST', u, b); }
  patch<T = any>(u: string, b: any) { return this.req<T>('PATCH', u, b); }
  del<T = any>(u: string) { return this.req<T>('DELETE', u); }
  upload<T = any>(u: string, file: File, headers: Record<string, string> = {}) { const f = new FormData(); f.append('file', file, file.name); return this.req<T>('POST', u, f, headers); }
  /**
   * محادثة بالبث (SSE عبر fetch لأن الطلب POST): ack فوري ثم delta ثم result.
   * الإلغاء (مغادرة الصفحة أو رسالة جديدة) يقطع الاتصال فيلغي الخادم طلب المزوّد.
   */
  stream(text: string, step: string, on: { ack?: (x: any) => void; delta?: (t: string) => void; result?: (x: AssistResult) => void; error?: (m: string) => void }) {
    const ac = new AbortController();
    const t0 = performance.now();
    const done = (async () => {
      try {
        const res = await fetch('/api/assist/stream', { method: 'POST', credentials: 'same-origin', signal: ac.signal, headers: { 'x-miftah': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text, step }) });
        if (!res.ok || !res.body) { let m = 'تعذر الرد الآن، أعد المحاولة.'; try { m = (await res.json())?.error?.message ?? m; } catch {} on.error?.(m); return; }
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const blk = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(blk)?.[1];
            const data = /^data: (.*)$/m.exec(blk)?.[1];
            const d = data ? JSON.parse(data) : null;
            if (ev === 'ack') on.ack?.({ ...d, clientAckMs: Math.round(performance.now() - t0) });
            else if (ev === 'delta') on.delta?.(d.text);
            else if (ev === 'result') on.result?.({ ...d, clientTotalMs: Math.round(performance.now() - t0) });
            else if (ev === 'error') on.error?.(d.message);
          }
        }
      } catch (e: any) {
        if (e?.name !== 'AbortError') on.error?.('انقطع الاتصال. طلبك محفوظ، أعد المحاولة.');
      }
    })();
    return { abort: () => ac.abort(), done };
  }
  async loadConfig() { this.config.set(await this.get('/api/config/public')); return this.config(); }
}

export type AssistCard =
  | { card: 'policy'; policy: any; errors: string[]; questions: string[]; summary?: string }
  | { card: 'change_limits'; branchId: string | null; vehicleIds: string[]; policy: any; errors: string[] }
  | { card: 'move_vehicles'; vehicleIds: string[]; targetBranchId: string | null; errors: string[] }
  | { card: 'refuel_failure'; vehicleId: string | null; errors: string[] }
  | { card: 'open'; target: 'vehicle' | 'excel' | 'drivers' | 'status' | 'classic' | 'support' | 'help' }
  | { card: 'none' }
  | { card: 'answer' | 'figures' | 'wallet' | 'invoices' | 'stations' | 'coverage' | 'customers' | 'report_schedule' | 'report_ready'; [k: string]: any };
export type AssistResult = { ref: string; intent: string; reply: string; card: AssistCard; source: 'model' | 'rules'; servedBy: string | null; fallbackUsed: boolean; interrupted: boolean; firstUsefulMs: number | null; totalMs: number; clientTotalMs?: number };

export const AR = (n: number | string) => String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]);
export const plural = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n >= 3 && n <= 10 ? `${AR(n)} ${few}` : `${AR(n)} ${many}`);
