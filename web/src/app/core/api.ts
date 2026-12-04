import { Injectable, signal } from '@angular/core';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) { super(message); }
}

export type FieldView = { label: string; value: string | null; source: 'document' | 'customer' | 'verified' | null; status: 'ok' | 'needs_review' | 'missing' | 'conflict' | 'invalid'; note?: string; docName?: string; page?: number; candidates?: { value: string; docName: string; page: number }[] };
export type DocView = { id: string; kind: string; name: string; status: string; error: string | null; replaced: boolean; flags: string[]; fieldsRead: string[]; pages: number | null };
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
  async req<T = any>(method: string, url: string, body?: any): Promise<T> {
    const isForm = body instanceof FormData;
    const res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: { 'x-miftah': '1', ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? 'تعذر الاتصال، حاول مجددًا', data?.error?.details);
    return data as T;
  }
  get<T = any>(u: string) { return this.req<T>('GET', u); }
  post<T = any>(u: string, b: any = {}) { return this.req<T>('POST', u, b); }
  patch<T = any>(u: string, b: any) { return this.req<T>('PATCH', u, b); }
  del<T = any>(u: string) { return this.req<T>('DELETE', u); }
  upload<T = any>(u: string, file: File) { const f = new FormData(); f.append('file', file, file.name); return this.req<T>('POST', u, f); }
  async loadConfig() { this.config.set(await this.get('/api/config/public')); return this.config(); }
}

export const AR = (n: number | string) => String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]);
export const plural = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n >= 3 && n <= 10 ? `${AR(n)} ${few}` : `${AR(n)} ${many}`);
