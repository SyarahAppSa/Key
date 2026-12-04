// أدوات مشتركة للبوابتين: طلبات API مع رأس الحماية، تهريب النص، الأرقام العربية، والتنبيهات
export const $ = (s, r = document) => r.querySelector(s);
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const ar = v => String(v ?? '').replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
export const num = (v, d = 0) => ar(Number(v ?? 0).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
export const when = t => t ? new Date(t).toLocaleString('ar-SA-u-nu-arab', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
export class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
export async function api(method, url, body, opts = {}) {
  const init = { method, headers: { 'X-Miftah': '1', ...(opts.headers || {}) }, credentials: 'same-origin' };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(url, init); } catch { throw new ApiError(0, 'network', 'تعذر الاتصال. تحقق من الإنترنت وحاول مرة ثانية — بياناتك محفوظة.'); }
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) { const e = data?.error || {}; throw new ApiError(res.status, e.code || res.status, e.message || 'صار خطأ غير متوقع، حاول مرة ثانية'); }
  return data;
}
let tt;
export function toast(msg, err = false) { const t = $('#toast'); t.textContent = msg; t.className = err ? 'err' : ''; t.style.display = 'block'; clearTimeout(tt); tt = setTimeout(() => t.style.display = 'none', 5000); }
/** يشغّل إجراء الزر مع تعطيله ويعرض الخطأ برسالة مفهومة */
export async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } catch (e) { toast(e.message, true); throw e; } finally { if (btn) btn.disabled = false; }
}
export const quiet = p => p.catch(() => {});
export const FUEL = { gasoline91: 'بنزين ٩١', gasoline95: 'بنزين ٩٥', diesel: 'ديزل' };
export const PERIOD = { daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري' };
export const opts = (m, sel) => Object.entries(m).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join('');
