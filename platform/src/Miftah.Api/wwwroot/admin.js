import { $, esc, num, when, api, toast, busy } from './common.js';

const app = $('#app'), dlg = $('#dlg');
let me = null, timer = null;
const can = p => me?.perms.includes(p);
const STATE = { ok: ['ok', 'يعمل'], up: ['ok', 'يعمل'], paused: ['warn', 'موقوف يدويًا'], degraded: ['warn', 'متعثر'], down: ['err', 'متوقف'], off: ['warn', 'موقوف يدويًا'], not_configured: ['', 'غير مهيأ'], stale: ['warn', 'غير معروف'] };
const FEAT = { registration: 'التسجيل الجديد', uploads: 'رفع المستندات', reading: 'قراءة المستندات', sending: 'إرسال الرسائل', assist_ai: 'المساعد الذكي', reports: 'التقارير المجدولة' };

async function route() {
  clearInterval(timer);
  const [, page, id] = (location.hash || '#/board').split('/');
  try {
    if (!me) { const b = await api('GET', '/api/admin/board').catch(e => { if (e.status === 401) return null; throw e; }); if (!b) return login(); me = b.me; }
    nav(page);
    if (page === 'cases') await (id ? caseView(id) : cases());
    else if (page === 'outbox') await outbox();
    else if (page === 'staff') await staff();
    else if (page === 'audit') await audit();
    else await board();
  } catch (e) { if (e.status === 401) { me = null; return login(); } app.innerHTML = `<div class="card"><div class="note err">${esc(e.message)}</div></div>`; }
}
window.addEventListener('hashchange', route);
function nav(page = 'board') {
  const items = [['board', 'لوحة الطوارئ', 'board.view'], ['cases', 'الطلبات', 'cases.view'], ['outbox', 'الصندوق الصادر', 'board.view'], ['staff', 'الموظفون', 'staff.manage'], ['audit', 'سجل التدقيق', 'audit.view']];
  $('#nav').innerHTML = items.filter(i => can(i[2])).map(([k, t]) => `<a href="#/${k}" class="${k === page ? 'on' : ''}">${t}</a>`).join('') + `<button id="lo">${esc(me.name)} · خروج</button>`;
  $('#lo').onclick = async () => { await api('POST', '/api/admin/logout'); me = null; login(); };
}
async function login() {
  $('#nav').innerHTML = '';
  const demo = await api('GET', '/api/admin/demo-staff').catch(() => []);
  app.innerHTML = `<section class="card" style="max-width:480px;margin:auto"><h2>دخول الموظفين</h2>
    <form id="lf"><label for="sid">رقم الموظف</label><input id="sid" required autocomplete="username"><label for="key">مفتاح الدخول</label><input id="key" type="password" autocomplete="current-password"><div style="margin-top:12px"><button class="primary">دخول</button></div></form>
    ${demo.length ? `<h3>بيئة الاختبار</h3><div class="row">${demo.map(s => `<button class="small" data-s="${esc(s.id)}">${esc(s.name)} (${esc(s.role)})</button>`).join('')}</div>` : ''}</section>`;
  const go = async (staffId, key, btn) => { await busy(btn, () => api('POST', '/api/admin/login', { staffId, key: key || null })); route(); };
  $('#lf').onsubmit = e => { e.preventDefault(); go($('#sid').value, $('#key').value, e.submitter); };
  app.querySelectorAll('[data-s]').forEach(b => b.onclick = () => go(b.dataset.s, null, b));
}

// أمر حساس: معاينة الأثر أولًا، ثم سبب إلزامي وتأكيد
async function command(action, value) {
  const p = await api('POST', '/api/admin/command', { action, value, confirm: false });
  dlg.innerHTML = `<form method="dialog" id="cf"><h2 style="margin-top:0">تأكيد الأمر</h2><div class="note warn">${esc(p.impact.text)}${p.impact.affected ? `<br>المتأثرون الآن: <b>${num(p.impact.affected)}</b>` : ''}</div>
    <label for="rsn">السبب (يُسجَّل في التدقيق)</label><textarea id="rsn" rows="2" required minlength="5"></textarea>
    <div class="row" style="margin-top:12px"><button class="danger" value="ok">تنفيذ</button><button value="cancel" formnovalidate>إلغاء</button></div></form>`;
  dlg.showModal();
  return new Promise(res => dlg.onclose = async () => {
    if (dlg.returnValue !== 'ok') return res(false);
    try { await api('POST', '/api/admin/command', { action, value, confirm: true, reason: $('#rsn').value }); toast('تم التنفيذ وسُجّل في التدقيق'); res(true); }
    catch (e) { toast(e.message, true); res(false); }
  });
}
function askReason(title) {
  dlg.innerHTML = `<form method="dialog"><h2 style="margin-top:0">${esc(title)}</h2><label for="r2">السبب</label><textarea id="r2" rows="2" required minlength="5"></textarea><div class="row" style="margin-top:12px"><button class="primary" value="ok">تنفيذ</button><button value="cancel" formnovalidate>إلغاء</button></div></form>`;
  dlg.showModal();
  return new Promise(res => dlg.onclose = () => res(dlg.returnValue === 'ok' ? $('#r2').value : null));
}

async function board() {
  const b = await api('GET', '/api/admin/board'); me = b.me;
  const ctl = can('controls.change');
  const t = b.timing;
  app.innerHTML = `
  ${b.controls.maintenance ? `<div class="note err"><b>وضع الصيانة مفعّل:</b> ${esc(b.controls.maintenance)}</div>` : ''}
  <div class="grid">
    <div class="stat"><b>${t.p50 != null ? num(t.p50, 1) + ' ث' : '—'}</b><span>الوسيط: من أول رفع إلى أول مركبة (الهدف ${num(t.targetSeconds)} ث)</span></div>
    <div class="stat"><b>${t.p90 != null ? num(t.p90, 1) + ' ث' : '—'}</b><span>p90 · ${num(t.underTarget)} من ${num(t.completed)} تحت الهدف</span></div>
    <div class="stat"><b>${num(b.outbox.pending)} / ${num(b.outbox.failed)}</b><span>رسائل معلقة / فاشلة</span></div>
    <div class="stat"><b>${num(b.inquiries.system)} / ${num(b.inquiries.ai)}</b><span>أسئلة اليوم: من النظام / ذكاء${b.inquiries.failed ? ` · ${num(b.inquiries.failed)} فشل` : ''}</span></div>
    <div class="stat"><b>${num(b.security.deniedToday)}</b><span>محاولات وصول مرفوضة · ${num(b.security.failedLogins)} دخول فاشل</span></div>
  </div>
  <div class="grid" style="margin-top:14px">
    <section class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">حالة الخدمات</h2><button class="small" id="hc">افحص الآن</button></div>
      ${b.services.map(s => `<div class="svc"><div><b>${esc(s.name)}</b><div class="muted">${esc(s.detail || '')}${s.ms != null ? ` · ${num(s.ms)}ms` : ''}</div></div><span class="pill ${(STATE[s.state] || [''])[0]}">${(STATE[s.state] || ['', esc(s.state)])[1]}</span></div>`).join('')}</section>
    <section class="card"><h2>أوامر الطوارئ</h2>
      ${Object.entries(FEAT).map(([k, l]) => { const on = b.controls.features[k]; return `<div class="svc"><div>${l}</div><div class="row"><span class="pill ${on ? 'ok' : 'err'}">${on ? 'يعمل' : 'موقوف'}</span>${ctl ? `<button class="small" data-cmd="feature.${k}" data-v="${on ? 'off' : 'on'}">${on ? 'إيقاف' : 'تشغيل'}</button>` : ''}</div></div>`; }).join('')}
      <div class="svc"><div>وضع الصيانة</div>${ctl ? (b.controls.maintenance ? `<button class="small" data-cmd="maintenance" data-v="off">إنهاء الصيانة</button>` : `<button class="small danger" id="mnt">تفعيل</button>`) : ''}</div>
      <div class="svc"><div>مزود الذكاء المفضل</div><div class="row"><span class="pill brand">${b.controls.aiPreferred === 'claude' ? 'Claude' : 'OpenAI'}</span>${ctl ? `<button class="small" data-cmd="ai.preferred" data-v="${b.controls.aiPreferred === 'claude' ? 'openai' : 'claude'}">تبديل</button>` : ''}</div></div>
      ${ctl ? '' : '<p class="muted">صلاحيتك عرض فقط.</p>'}</section>
  </div>
  <div class="grid">
    <section class="card"><h2>مسار التسجيل الآن</h2>${b.funnel.map(f => `<div class="svc"><span>${esc(f.label)}</span><b>${num(f.count)}</b></div>`).join('') || '<p class="muted">لا طلبات</p>'}</section>
    <section class="card"><h2>طلبات متوقفة</h2>${b.stuck.length ? b.stuck.map(s => `<div class="svc"><a href="#/cases/${s.id}">${esc(s.ref)} — ${esc(s.step)}</a><span class="muted">${when(s.since)}</span></div>`).join('') : '<p class="muted">لا يوجد</p>'}
      <h3>خطوات فشلت مع سيارة آب</h3>${[...b.failedSteps].length ? [...b.failedSteps].map(f => `<div class="svc"><a href="#/cases/${f.registrationId}">${esc(f.ref)} · ${esc(f.step)}</a><span class="muted">${esc(f.error || '')} (${num(f.attempts)})</span></div>`).join('') : '<p class="muted">لا يوجد</p>'}</section>
  </div>`;
  $('#hc').onclick = async e => { await busy(e.currentTarget, () => api('POST', '/api/admin/health/check')); board(); };
  app.querySelectorAll('[data-cmd]').forEach(x => x.onclick = async () => { if (await command(x.dataset.cmd, x.dataset.v)) board(); });
  $('#mnt') && ($('#mnt').onclick = async () => { const msg = prompt('رسالة الصيانة التي تظهر للعملاء', 'صيانة قصيرة، نرجع خلال ١٠ دقائق. طلبك محفوظ.'); if (msg && await command('maintenance', msg)) board(); });
  timer = setInterval(() => { if (!dlg.open && (location.hash.startsWith('#/board') || !location.hash)) board().catch(() => {}); }, 15000);
}

async function cases() {
  const f = new URLSearchParams(location.hash.split('?')[1] || '').get('f') || '';
  const list = await api('GET', '/api/admin/registrations' + (f ? `?filter=${f}` : ''));
  app.innerHTML = `<nav class="tabs">${[['', 'الكل'], ['stuck', 'متوقفة'], ['failed', 'بها خطأ']].map(([k, t]) => `<a href="#/cases?f=${k}" class="${k === f ? 'on' : ''}">${t}</a>`).join('')}</nav>
  <section class="card"><div class="tablewrap"><table class="stack"><thead><tr><th>الطلب</th><th>المنشأة</th><th>الخطوة</th><th>الحساب</th><th>الزمن</th><th>المسؤول</th><th>آخر تحديث</th></tr></thead><tbody>
  ${list.map(r => `<tr><td data-l="الطلب"><a href="#/cases/${r.id}">${esc(r.ref)}</a></td><td data-l="المنشأة">${esc(r.company || '—')}</td><td data-l="الخطوة">${esc(r.step)}${r.lastError ? `<div class="muted">${esc(r.lastError)}</div>` : ''}</td>
    <td data-l="الحساب">${esc(r.account || '—')}</td><td data-l="الزمن">${r.seconds != null ? num(r.seconds, 1) + ' ث' : '—'}</td><td data-l="المسؤول">${esc(r.staff || '—')}</td><td data-l="آخر تحديث">${when(r.updatedAt)}</td></tr>`).join('')}
  </tbody></table></div></section>`;
}
async function caseView(id) {
  const c = await api('GET', `/api/admin/registrations/${id}`);
  const act = can('cases.act');
  app.innerHTML = `<section class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(c.ref)} — ${esc(c.stepLabel)}</h2><a href="#/cases">رجوع</a></div>
    ${c.lastError ? `<div class="note warn">${esc(c.lastError)}</div>` : ''}
    <div class="muted">المسؤول: ${esc(c.staff || 'غير مستلم')}${c.account ? ` · الحساب ${esc(c.account.accountId)}` : ''}${c.timing?.seconds != null ? ` · ${num(c.timing.seconds, 1)} ث حتى أول مركبة` : ''}</div>
    ${act ? `<div class="row" style="margin-top:10px">${c.staff === me.id ? '<button class="small" data-a="release">تخلٍّ</button>' : '<button class="small" data-a="claim">استلام</button>'}<button class="small primary" data-a="retry">إعادة المحاولة من آخر خطوة</button><button class="small" data-a="reread">إعادة القراءة</button><button class="small" data-a="remind">تذكير العميل</button></div><div id="ar"></div>` : ''}</section>
    <div class="grid"><section class="card"><h2>البيانات</h2><table><tbody>${c.fields.filter(f => f.value).map(f => `<tr><td class="muted">${esc(f.label)}</td><td dir="auto">${esc(f.value)}</td></tr>`).join('')}</tbody></table>
      ${c.missing.length ? `<div class="note warn">ناقص: ${c.missing.map(m => esc(m.label)).join('، ')}</div>` : ''}</section>
    <section class="card"><h2>خطوات سيارة آب</h2>${c.steps.map(s => `<div class="svc"><span>${esc(s.step)}</span><span><span class="pill ${s.status === 'done' ? 'ok' : s.status === 'failed' ? 'err' : 'warn'}">${esc(s.status)}</span> <span class="muted">${num(s.attempts)} محاولة</span>${s.error ? `<div class="muted">${esc(s.error)}</div>` : ''}</span></div>`).join('') || '<p class="muted">لم تبدأ</p>'}
      <h3>المستندات</h3>${c.documents.map(d => `<div class="svc"><span>${esc(d.kindLabel)}${d.replaced ? ' (مستبدل)' : ''}</span><span class="pill">${esc(d.status)}</span></div>`).join('')}
      <p class="muted">المستندات محفوظة مشفّرة ولا تُعرض في اللوحة؛ الجوال والبريد مقنّعان.</p></section></div>`;
  app.querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
    let reason = null;
    if (b.dataset.a === 'retry') { reason = await askReason('سبب إعادة المحاولة'); if (!reason) return; }
    const r = await busy(b, () => api('POST', `/api/admin/registrations/${id}/act`, { action: b.dataset.a, reason }));
    toast(`النتيجة: ${r.result}`); caseView(id);
  });
}
async function outbox() {
  const list = await api('GET', '/api/admin/outbox');
  const kinds = { otp: 'رمز تحقق', report: 'تقرير', remind: 'تذكير' };
  app.innerHTML = `<section class="card"><h2>الصندوق الصادر</h2><p class="muted">كل رسالة لها مفتاح منع تكرار؛ الرسالة المرسلة لا تُرسل مرة ثانية.</p><div class="tablewrap"><table class="stack"><thead><tr><th>#</th><th>النوع</th><th>إلى</th><th>الحالة</th><th>المحاولات</th><th>الوقت</th><th></th></tr></thead><tbody>
  ${list.map(m => `<tr><td data-l="#">${num(m.id)}</td><td data-l="النوع">${esc(kinds[m.kind] || m.kind)} · ${esc(m.channel)}</td><td data-l="إلى" dir="ltr">${esc(m.to)}</td><td data-l="الحالة"><span class="pill ${m.status === 'sent' ? 'ok' : m.status === 'failed' ? 'err' : 'warn'}">${esc(m.status)}</span>${m.error ? `<div class="muted">${esc(m.error)}</div>` : ''}</td><td data-l="المحاولات">${num(m.attempts)}</td><td data-l="الوقت">${when(m.createdAt)}</td>
    <td>${m.status === 'failed' && can('outbox.retry') ? `<button class="small" data-r="${m.id}">إعادة الإرسال</button>` : ''}</td></tr>`).join('')}</tbody></table></div></section>`;
  app.querySelectorAll('[data-r]').forEach(b => b.onclick = async () => { const reason = await askReason('سبب إعادة الإرسال'); if (!reason) return; const r = await busy(b, () => api('POST', `/api/admin/outbox/${b.dataset.r}/retry`, { reason })); toast(r.result === 'queued' ? 'أعيدت للإرسال' : 'أُرسلت سابقًا — لا تكرار'); outbox(); });
}
async function staff() {
  const list = await api('GET', '/api/admin/staff');
  const roles = { admin: 'مدير', ops: 'عمليات', support: 'دعم', monitor: 'مراقب' };
  app.innerHTML = `<section class="card"><h2>الموظفون والصلاحيات</h2><table class="stack"><thead><tr><th>الموظف</th><th>الدور</th><th>الحالة</th><th></th></tr></thead><tbody>
  ${list.map(s => `<tr><td data-l="الموظف">${esc(s.name)}<div class="muted">${esc(s.id)}</div></td><td data-l="الدور"><select data-role="${esc(s.id)}" ${s.id === me.id ? 'disabled' : ''} aria-label="الدور">${Object.entries(roles).map(([k, v]) => `<option value="${k}" ${k === s.role ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
    <td data-l="الحالة">${s.active ? '<span class="pill ok">نشط</span>' : '<span class="pill err">موقوف</span>'}</td><td>${s.id === me.id ? '' : `<button class="small" data-act="${esc(s.id)}" data-v="${!s.active}">${s.active ? 'إيقاف' : 'تفعيل'}</button>`}</td></tr>`).join('')}</tbody></table>
  <p class="muted">الصلاحيات تُتحقق في الخادم مع كل طلب؛ تغيير الدور يسري فورًا.</p></section>`;
  const patch = async (id, body, el) => { const reason = await askReason('سبب التعديل'); if (!reason) return staff(); await busy(el, () => api('PATCH', `/api/admin/staff/${id}`, { ...body, reason })); toast('تم التعديل'); staff(); };
  app.querySelectorAll('[data-role]').forEach(s => s.onchange = () => patch(s.dataset.role, { role: s.value }, s));
  app.querySelectorAll('[data-act]').forEach(b => b.onclick = () => patch(b.dataset.act, { active: b.dataset.v === 'true' }, b));
}
async function audit() {
  const list = await api('GET', '/api/admin/audit');
  app.innerHTML = `<section class="card"><h2>سجل التدقيق</h2><div class="tablewrap"><table class="stack"><thead><tr><th>الوقت</th><th>المنفّذ</th><th>الإجراء</th><th>الهدف</th><th>السبب</th><th>النتيجة</th></tr></thead><tbody>
  ${list.map(a => `<tr><td data-l="الوقت">${when(a.at)}</td><td data-l="المنفّذ">${esc(a.actor)}<div class="muted">${esc(a.role || '')}</div></td><td data-l="الإجراء">${esc(a.action)}</td><td data-l="الهدف">${esc(a.target || '')}</td><td data-l="السبب">${esc(a.reason || '')}</td><td data-l="النتيجة"><span class="pill ${a.result === 'ok' ? 'ok' : 'err'}">${esc(a.result)}</span></td></tr>`).join('')}</tbody></table></div></section>`;
}
route();
