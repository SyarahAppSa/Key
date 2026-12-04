import { $, esc, ar, num, when, api, toast, busy, quiet, FUEL, PERIOD, opts } from './common.js';

const S = { cfg: null, me: null, reg: null, poll: null };
const app = $('#app');
const steps = n => `<div class="steps" aria-label="المرحلة ${ar(n)} من 4">${[1, 2, 3, 4].map(i => `<div class="${i <= n ? 'on' : ''}"></div>`).join('')}</div>`;

async function boot() {
  S.cfg = await api('GET', '/api/config');
  window.addEventListener('hashchange', route);
  await route();
}
async function refreshMe() { S.me = (await api('GET', '/api/session/me')).user; }
function chrome() {
  const h = location.hash || '#/';
  const link = (href, t) => `<a href="${href}" class="${h.startsWith(href) && (href !== '#/' || h === '#/') ? 'on' : ''}">${t}</a>`;
  $('#nav').innerHTML = link('#/', 'الرئيسية') + link('#/register', 'التسجيل') + (S.me ? link('#/portal', 'حسابي') + `<button id="out">خروج</button>` : link('#/login', 'دخول'));
  $('#out')?.addEventListener('click', async () => { await api('POST', '/api/session/logout'); S.me = null; location.hash = '#/'; });
  $('#banner').innerHTML = (S.cfg.maintenance ? `<div class="banner">${esc(S.cfg.maintenance)}</div>` : '') +
    (S.cfg.testEnvironment ? `<div class="banner test">بيئة اختبار — بيانات تجريبية وحساب سيارة آب تجريبي</div>` : '');
}
async function route() {
  clearInterval(S.poll);
  await quiet(refreshMe());
  chrome();
  const [, page, sub] = (location.hash || '#/').split('/');
  try {
    if (page === 'register') await registerPage();
    else if (page === 'portal') await portalPage(sub || 'vehicles');
    else if (page === 'login') await loginPage();
    else await homePage();
  } catch (e) { app.innerHTML = `<div class="card"><div class="note err">${esc(e.message)}</div><button id="rl">إعادة المحاولة</button></div>`; $('#rl').onclick = () => location.reload(); }
  app.focus({ preventScroll: true });
}

// ---------------- الرئيسية: اسأل مفتاح ----------------
async function homePage() {
  const cur = (await api('GET', '/api/reg/current')).registration;
  app.innerHTML = `
  <section class="hero">
    <h1>افتح حساب أسطولك في سيارة آب خلال دقيقة</h1>
    <p>ارفع السجل التجاري وشهادة الضريبة والعنوان الوطني (PDF أو صورة من الكاميرا)، ونقرأها لك ونسألك فقط عن الناقص.</p>
    <div class="row">
      <a class="btn primary" href="#/register">${cur && cur.next !== 'upload' ? `كمّل طلبك (${esc(cur.stepLabel)})` : 'ابدأ التسجيل'}</a>
      ${S.me ? `<a class="btn" href="#/portal">حساب ${esc(S.me.accountName)}</a>` : `<a class="btn" href="#/login">عندي حساب</a>`}
    </div>
  </section>
  <section class="card">
    <h2>اسأل مفتاح</h2>
    <form class="ask" id="askf"><input id="q" placeholder="مثال: ليش مركبة ما عبّت؟ كم صرفنا هذا الأسبوع؟" aria-label="سؤالك" maxlength="500"><button class="primary">اسأل</button></form>
    <div id="ans" aria-live="polite"></div>
    <div class="chips">${(S.me ? ['ليش مركبة ما عبّت؟', 'كم صرفنا هذا الأسبوع؟', 'كم رصيد المحفظة؟', 'المركبات بدون حد'] : ['وين وصل طلبي؟', 'وش المستندات المطلوبة؟', 'كيف أسجل؟']).map(s => `<button type="button" data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div>
  </section>
  <section class="card"><h2>عندك رقم طلب من جهاز ثاني؟</h2>
    <form id="resf" class="row"><input id="ref" placeholder="رقم الطلب مثل MF-XXXX" style="max-width:260px" aria-label="رقم الطلب"><button>استئناف</button></form>
    <div id="resv"></div></section>`;
  const ask = async q => {
    if (!q.trim()) return;
    $('#ans').innerHTML = '<p class="muted">لحظة…</p>';
    const a = await api('POST', '/api/ask', { question: q }).catch(e => ({ text: e.message, source: 'error', suggestions: [] }));
    $('#ans').innerHTML = `<div class="note ${a.source === 'error' ? 'err' : 'info'} answer">${esc(a.text)}</div>
      <div class="muted">${a.source === 'system' ? 'من بيانات النظام مباشرة' : a.source === 'ai' ? 'إجابة مساعدة' : ''}</div>
      <div class="chips">${(a.suggestions || []).map(s => `<button type="button" data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div>`;
  };
  $('#askf').onsubmit = e => { e.preventDefault(); ask($('#q').value); };
  app.addEventListener('click', e => { const b = e.target.closest('[data-q]'); if (b) { $('#q').value = b.dataset.q; ask(b.dataset.q); } });
  $('#resf').onsubmit = async e => {
    e.preventDefault();
    const r = await busy(e.submitter, () => api('POST', '/api/reg/resume', { ref: $('#ref').value.trim() }));
    $('#resv').innerHTML = `<p class="muted">أرسلنا رمزًا إلى ${esc(r.sentTo)}</p>
      <form id="resc" class="row"><input id="rc" inputmode="numeric" autocomplete="one-time-code" placeholder="الرمز" style="max-width:160px" aria-label="رمز التحقق"><button class="primary">تأكيد</button></form>`;
    $('#resc').onsubmit = async ev => { ev.preventDefault(); await busy(ev.submitter, () => api('POST', '/api/reg/resume/confirm', { challengeId: r.challengeId, code: $('#rc').value })); location.hash = '#/register'; };
  };
}

// ---------------- الدخول ----------------
async function loginPage() {
  const demo = S.cfg.testEnvironment ? await api('GET', '/api/session/demo-users').catch(() => []) : [];
  app.innerHTML = `<section class="card"><h2>الدخول لحساب منشأتك</h2>
    <form id="lf" class="row"><input id="ph" inputmode="tel" placeholder="05xxxxxxxx" style="max-width:220px" aria-label="رقم الجوال"><button class="primary">أرسل الرمز</button></form><div id="lv"></div>
    <p class="muted">في الإنتاج: الدخول الموحد لسيارة آب (مطلوب من فريق سيارة آب).</p></section>
    ${demo.length ? `<section class="card"><h2>مستخدمو بيئة الاختبار</h2><div class="row">${demo.map(u => `<button data-u="${esc(u.id)}">${esc(u.name)} — ${u.role === 'owner' ? 'مالك' : 'مشاهد'}<span class="muted">${esc(u.accountName)}</span></button>`).join('')}</div></section>` : ''}`;
  app.querySelectorAll('[data-u]').forEach(b => b.onclick = async () => { await busy(b, () => api('POST', '/api/session/demo-login', { userId: b.dataset.u })); location.hash = '#/portal'; });
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const r = await busy(e.submitter, () => api('POST', '/api/session/login', { phone: $('#ph').value }));
    $('#lv').innerHTML = `<p class="muted">إذا كان الرقم مسجلًا وصلك رمز على ${esc(r.sentTo)}</p><form id="lc" class="row"><input id="lcode" inputmode="numeric" autocomplete="one-time-code" style="max-width:160px" aria-label="الرمز"><button class="primary">دخول</button></form>${testInbox($('#ph').value)}`;
    bindInbox();
    $('#lc').onsubmit = async ev => { ev.preventDefault(); await busy(ev.submitter, () => api('POST', '/api/session/login/verify', { challengeId: r.challengeId, code: $('#lcode').value })); location.hash = '#/portal'; };
  };
}
// بيئة الاختبار فقط: صندوق الرسائل التجريبي بدل الجوال الحقيقي
const testInbox = phone => S.cfg.testEnvironment ? `<details class="muted" data-inbox="${esc(normPhone(phone))}"><summary>صندوق رسائل بيئة الاختبار</summary><div></div></details>` : '';
const normPhone = p => { const d = String(p || '').replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, ''); return d.startsWith('05') ? '+966' + d.slice(1) : d.startsWith('9665') ? '+' + d : d.startsWith('5') ? '+966' + d : p; };
function bindInbox() {
  app.querySelectorAll('[data-inbox]').forEach(d => d.ontoggle = async () => {
    if (!d.open) return;
    const m = await api('GET', '/api/test/inbox?to=' + encodeURIComponent(d.dataset.inbox));
    d.querySelector('div').innerHTML = m.length ? m.slice(0, 3).map(x => `<div class="note info">${esc(x.body)}</div>`).join('') : 'لا رسائل بعد';
  });
}

// ---------------- رحلة التسجيل ----------------
async function registerPage() {
  let v = (await api('GET', '/api/reg/current')).registration;
  if (!v) {
    if (!S.cfg.features.registration) { app.innerHTML = `<div class="card"><div class="note warn">التسجيل متوقف مؤقتًا. جرّب بعد قليل.</div></div>`; return; }
    v = await api('POST', '/api/reg');
  }
  renderReg(v);
}
const set = v => { S.reg = v; renderReg(v); };
const call = (btn, m, path, body) => busy(btn, async () => set(await api(m, `/api/reg/${S.reg.id}${path}`, body)));

function docsList(v) {
  const st = { read: ['ok', 'تمت القراءة'], pending_read: ['warn', 'بانتظار القراءة'], failed: ['err', 'تعذرت القراءة'], unreadable: ['err', 'غير واضح'] };
  const active = v.documents.filter(d => !d.replaced);
  return active.length ? `<table class="stack"><tbody>${active.map(d => `<tr><td data-l="المستند">${esc(d.kindLabel)}<div class="muted" dir="ltr" style="text-align:start">${esc(d.name)}</div></td><td data-l="الحالة"><span class="pill ${(st[d.status] || ['brand'])[0]}">${(st[d.status] || ['', esc(d.status)])[1]}</span>${d.error ? `<div class="muted">${esc(d.error)}</div>` : ''}</td></tr>`).join('')}</tbody></table>` : '';
}
function uploader(label = 'أضف مستندًا') {
  return `<div class="row" style="margin-top:10px">
    <label class="btn primary" style="margin:0">${label}<input type="file" id="f" accept="application/pdf,image/*" multiple hidden></label>
    <label class="btn" style="margin:0">📷 صوّر بالكاميرا<input type="file" id="cam" accept="image/*" capture="environment" hidden></label></div>
    <p class="muted">PDF أو صورة واضحة، حتى 10 ميجابايت. الملفات تُحفظ مشفّرة ولا تُعرض لأي جهة.</p>`;
}
function bindUploader() {
  const go = async input => {
    for (const f of input.files) {
      const fd = new FormData(); fd.append('file', f);
      toast(`جاري رفع ${f.name}…`);
      try { set(await api('POST', `/api/reg/${S.reg.id}/documents`, fd)); } catch (e) { toast(e.message, true); }
    }
    input.value = '';
    if (!$('#toast').classList.contains('err')) $('#toast').style.display = 'none';
  };
  $('#f') && ($('#f').onchange = e => go(e.target));
  $('#cam') && ($('#cam').onchange = e => go(e.target));
}

function renderReg(v) {
  S.reg = v; clearInterval(S.poll);
  const head = `<div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(v.stepLabel)}</h2><span class="pill">طلب ${esc(v.ref)}</span></div>${steps(v.stage)}${v.lastError ? `<div class="note warn">${esc(v.lastError)}</div>` : ''}`;
  let body = '';
  switch (v.next) {
    case 'upload':
      body = `<p>ارفع مستندات منشأتك ونقرأها لك تلقائيًا: <b>السجل التجاري</b>، <b>شهادة الضريبة</b>، <b>العنوان الوطني</b>.</p>${docsList(v)}${uploader('ارفع المستندات')}`; break;
    case 'processing':
      body = `<div class="note info">استلمنا ملفاتك وهي بانتظار القراءة. ما تحتاج ترفعها مرة ثانية — نكمل تلقائيًا.</div>${docsList(v)}`;
      S.poll = setInterval(async () => { const n = await api('GET', `/api/reg/${v.id}`).catch(() => null); if (n && n.next !== 'processing') set(n); }, 4000); break;
    case 'review': body = reviewForm(v); break;
    case 'verify_phone':
      body = `<p>نرسل رمز تحقق إلى جوال المنشأة <b dir="ltr">${esc(v.maskedPhone)}</b>.</p><div class="row"><button class="primary" id="send">أرسل الرمز</button></div><div id="otp"></div>`; break;
    case 'create_account':
      body = `<p>بياناتك مكتملة ومؤكدة. نفتح حساب منشأتك في سيارة آب الآن.</p><button class="primary" id="open">افتح الحساب</button>`; break;
    case 'link_account':
      body = `<div class="note info">منشأتك عندها حساب قائم في سيارة آب (${esc(v.existing.accountId)}). ما نفتح حسابًا ثانيًا — نربطك بالحساب نفسه بعد التحقق من الجوال المسجل ${esc(v.existing.maskedPhone || '')}.</div>
        <button class="primary" id="link">أرسل رمز الربط</button><div id="lk"></div>`; break;
    case 'pending_review':
      body = `<div class="note warn">فتحنا الحساب <b>${esc(v.account.accountId)}</b> وهو قيد مراجعة سيارة آب. نكمل تلقائيًا بعد الاعتماد.</div><button id="cont">تحقق الآن</button>`; break;
    case 'first_vehicle': body = vehicleForm(v); break;
    case 'readiness': body = readinessView(v); break;
    case 'done': body = doneView(v); break;
    case 'blocked': body = `<div class="note err">السجل التجاري غير نشط (موقوف أو منتهي). جدّده ثم ارفع النسخة المحدثة.</div>${docsList(v)}${uploader('ارفع السجل المحدّث')}`; break;
  }
  app.innerHTML = `<section class="card">${head}${body}</section>${v.account && v.next !== 'done' ? `<section class="card"><div class="muted">رقم حسابك في سيارة آب</div><div class="big" dir="ltr">${esc(v.account.accountId)}</div></section>` : ''}`;
  bindUploader(); bindInbox();
  $('#send') && ($('#send').onclick = async e => {
    const r = await busy(e.currentTarget, () => api('POST', `/api/reg/${v.id}/otp`));
    $('#otp').innerHTML = `<p class="muted">أرسلنا الرمز إلى ${esc(r.sentTo)}</p><form id="of" class="row"><input id="oc" inputmode="numeric" autocomplete="one-time-code" maxlength="6" style="max-width:160px" aria-label="رمز التحقق"><button class="primary">تحقق</button></form>${testInbox(v.fields.find(f => f.key === 'phone')?.value)}`;
    bindInbox();
    $('#of').onsubmit = ev => { ev.preventDefault(); call(ev.submitter, 'POST', '/otp/verify', { challengeId: r.challengeId, code: $('#oc').value }); };
  });
  $('#open') && ($('#open').onclick = e => call(e.currentTarget, 'POST', '/account').then(refreshMe).then(chrome));
  $('#cont') && ($('#cont').onclick = e => call(e.currentTarget, 'POST', '/continue'));
  $('#link') && ($('#link').onclick = async e => {
    const r = await busy(e.currentTarget, () => api('POST', `/api/reg/${v.id}/link`));
    $('#lk').innerHTML = `<p class="muted">أرسلنا الرمز إلى ${esc(r.sentTo.sentTo || r.sentTo)}</p><form id="lf2" class="row"><input id="lc2" inputmode="numeric" maxlength="6" style="max-width:160px" aria-label="رمز الربط"><button class="primary">اربط الحساب</button></form>
      ${S.cfg.testEnvironment ? '<p class="muted">بيئة الاختبار: رمز الربط في صندوق رسائل سيارة آب التجريبية (/sandbox/outbox).</p>' : ''}`;
    $('#lf2').onsubmit = ev => { ev.preventDefault(); call(ev.submitter, 'POST', '/link/confirm', { code: $('#lc2').value }).then(refreshMe).then(chrome); };
  });
  bindReview(v); bindVehicle(v); bindReadiness(v);
}

function reviewForm(v) {
  const src = f => f.source ? `<span class="muted"> — من ${esc(f.docName || 'المستند')}${f.page ? ` ص${ar(f.page)}` : ''}</span>` : '';
  const missing = v.missing.map(f => f.key);
  const ask = v.fields.filter(f => f.status === 'missing' || f.status === 'conflict');
  const known = v.fields.filter(f => f.value && !missing.includes(f.key));
  return `${docsList(v)}
    ${ask.length ? `<div class="note warn">نحتاج منك ${ar(ask.length)} ${ask.length === 1 ? 'معلومة' : 'معلومات'} فقط:</div>
    <form id="mf" class="form2">${ask.map(f => `<div><label for="m_${f.key}">${esc(f.label)}</label>
      ${f.status === 'conflict' && f.candidates ? `<select id="m_${f.key}" name="${f.key}">${f.candidates.map(c => `<option>${esc(c.value)}</option>`).join('')}</select><div class="muted">قيم مختلفة في المستندات — اختر الصحيحة</div>`
        : `<input id="m_${f.key}" name="${f.key}" class="need" ${f.key === 'phone' ? 'inputmode="tel" placeholder="05xxxxxxxx"' : f.key === 'email' ? 'type="email" inputmode="email"' : ''} required>`}</div>`).join('')}
      <div style="align-self:end"><button class="primary">حفظ</button></div></form>` : ''}
    <h3>البيانات المقروءة من مستنداتك</h3>
    <table class="stack"><tbody>${known.map(f => `<tr><td data-l="">${esc(f.label)}</td><td data-l="" dir="auto"><b>${esc(f.value)}</b>${src(f)}${f.status === 'confirm' ? ' <span class="pill warn">تأكد منها</span>' : ''}</td></tr>`).join('')}</tbody></table>
    <details><summary>تعديل بيانات مقروءة</summary><form id="ef" class="form2">${known.map(f => `<div><label for="e_${f.key}">${esc(f.label)}</label><input id="e_${f.key}" name="${f.key}" value="${esc(f.value)}"></div>`).join('')}<div style="align-self:end"><button>حفظ التعديل</button></div></form></details>
    ${uploader('أضف أو استبدل مستندًا')}
    ${!ask.length ? `<div class="note info">راجع البيانات أعلاه. بالتأكيد تقرّ بصحتها وأنك مفوّض عن المنشأة.</div><button class="primary" id="confirm">البيانات صحيحة، كمّل</button>` : ''}`;
}
function bindReview(v) {
  const vals = form => Object.fromEntries([...new FormData(form)].map(([k, x]) => [k, String(x).trim()]));
  $('#mf') && ($('#mf').onsubmit = e => { e.preventDefault(); call(e.submitter, 'PATCH', '/fields', { values: vals(e.target) }); });
  $('#ef') && ($('#ef').onsubmit = e => { e.preventDefault(); call(e.submitter, 'PATCH', '/fields', { values: vals(e.target) }); });
  $('#confirm') && ($('#confirm').onclick = e => call(e.currentTarget, 'POST', '/review', { hash: v.reviewHash }));
}
function vehicleForm(v) {
  const needDriver = v.account?.requireDriver;
  return `<p>أضف أول مركبة وحدد نوع الوقود والحد المسموح. ${needDriver ? 'حسابك يتطلب سائقًا لكل مركبة.' : ''}</p>
  <form id="vf" class="form2">
    <div><label for="pl">رقم اللوحة</label><input id="pl" name="plate" required placeholder="أ ب ج 1234" autocomplete="off"></div>
    <div><label for="fu">نوع الوقود</label><select id="fu" name="fuelType">${opts(FUEL, 'gasoline91')}</select></div>
    <div><label for="pe">الفترة</label><select id="pe" name="period">${opts(PERIOD, 'weekly')}</select></div>
    <div><label for="li">الحد باللتر</label><input id="li" name="liters" type="number" inputmode="decimal" min="1" max="10000" value="200" required></div>
    <div><label for="dn">اسم السائق ${needDriver ? '' : '(اختياري)'}</label><input id="dn" name="driverName" ${needDriver ? 'required' : ''}></div>
    <div><label for="dp">جوال السائق ${needDriver ? '' : '(اختياري)'}</label><input id="dp" name="driverPhone" inputmode="tel" placeholder="05xxxxxxxx" ${needDriver ? 'required' : ''}></div>
    <div style="align-self:end"><button class="primary">احفظ المركبة</button></div>
  </form>`;
}
function bindVehicle(v) {
  $('#vf') && ($('#vf').onsubmit = e => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target)); b.liters = Number(String(b.liters).replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)));
    if (!b.driverPhone) { delete b.driverPhone; delete b.driverName; }
    call(e.submitter, 'POST', '/vehicle', b);
  });
}
const conds = r => r ? r.conditions.map(c => `<div class="cond"><span class="ic ${c.ok ? 'ok' : 'no'}" aria-hidden="true">${c.ok ? '✓' : '!'}</span><div>${esc(c.message)}</div>
  ${!c.ok && (c.code === 'NFC_TAG' || c.code === 'DRIVER') ? `<button class="small" data-fix="${c.code}">${c.code === 'NFC_TAG' ? 'اطلب الشريحة' : 'أضف السائق'}</button>` : ''}
  ${!c.ok && c.code === 'BALANCE' && S.cfg.testEnvironment ? `<button class="small" id="topup">شحن تجريبي 1000 ريال</button>` : ''}</div>`).join('') : '';
function readinessView(v) {
  const miss = v.readiness?.conditions.filter(c => !c.ok) || [];
  return `${vehicleSummary(v)}<div class="note err"><b>غير جاهز للتعبئة بعد.</b> ${miss.length === 1 ? 'الشرط الناقص:' : 'الشروط الناقصة:'} ${miss.map(c => esc(c.message)).join('، ')}</div>
    ${conds(v.readiness)}<div id="drv"></div><div class="row" style="margin-top:10px"><button class="primary" id="recheck">أعد الفحص</button></div>`;
}
const vehicleSummary = v => v.vehicle ? `<div class="row muted">المركبة <b dir="auto">${esc(v.vehicle.plate)}</b> · ${esc(FUEL[v.vehicle.fuelType] || v.vehicle.fuelType)} · ${esc(PERIOD[v.vehicle.period] || '')} ${num(v.vehicle.liters)} لتر</div>` : '';
function bindReadiness(v) {
  $('#recheck') && ($('#recheck').onclick = e => call(e.currentTarget, 'POST', '/readiness'));
  $('#topup') && ($('#topup').onclick = async e => { await busy(e.currentTarget, () => api('POST', '/api/portal/wallet/test-topup')); await call(null, 'POST', '/readiness'); });
  app.querySelectorAll('[data-fix]').forEach(b => b.onclick = () => {
    if (b.dataset.fix === 'NFC_TAG') return call(b, 'POST', '/fix', { code: 'NFC_TAG' });
    $('#drv').innerHTML = `<form id="df" class="form2"><div><label for="dn2">اسم السائق</label><input id="dn2" required></div><div><label for="dp2">جوال السائق</label><input id="dp2" inputmode="tel" required></div><div style="align-self:end"><button class="primary">احفظ السائق</button></div></form>`;
    $('#df').onsubmit = e => { e.preventDefault(); call(e.submitter, 'POST', '/fix', { code: 'DRIVER', driverName: $('#dn2').value, driverPhone: $('#dp2').value }); };
  });
  $('#tr') && ($('#tr').onclick = async e => {
    const r = await busy(e.currentTarget, () => api('POST', `/api/portal/vehicles/${v.vehicle.id}/test-refuel`, { liters: 20 }));
    $('#trr').innerHTML = `<div class="note ${r.status === 'approved' ? 'ok' : 'err'}">${r.status === 'approved' ? `تعبئة تجريبية ناجحة: ${num(r.liters, 2)} لتر بمبلغ ${num(r.amountSar, 2)} ريال — رقم العملية ${esc(r.transactionId)}` : esc(r.message)}</div>`;
  });
}
function doneView(v) {
  const t = v.timing?.seconds;
  return `<div class="ready"><div style="font-size:15px">رقم حسابك في سيارة آب</div><div class="big" dir="ltr">${esc(v.account?.accountId)}</div><div class="big">جاهز للتعبئة ✓</div></div>
    ${vehicleSummary(v)}${conds(v.readiness)}
    ${t != null ? `<p class="muted">من أول رفع إلى حفظ أول مركبة بحدّها: <b>${num(t, 1)} ثانية</b></p>` : ''}
    <div class="row">${S.cfg.testEnvironment ? `<button class="primary" id="tr">جرّب تعبئة تجريبية 20 لتر</button>` : ''}<a class="btn" href="#/portal">إدارة الأسطول</a></div><div id="trr"></div>`;
}

// ---------------- بوابة العميل ----------------
async function portalPage(tab) {
  if (!S.me) { location.hash = '#/login'; return; }
  const ov = await api('GET', '/api/portal/overview');
  const owner = S.me.role !== 'viewer';
  const tabs = [['vehicles', 'المركبات'], ['drivers', 'السائقون'], ['import', 'استيراد Excel'], ['reports', 'التقارير'], ['tx', 'العمليات']];
  app.innerHTML = `<section class="card"><div class="row" style="justify-content:space-between"><div><h2 style="margin:0">${esc(ov.account.name)}</h2><div class="muted">حساب ${esc(ov.account.accountId)} · ${esc(S.me.name)} (${owner ? 'مالك' : 'مشاهد'})</div></div>
    ${S.cfg.testEnvironment && owner ? `<button class="small" id="tp">شحن تجريبي</button>` : ''}</div>
    <div class="grid" style="margin-top:10px">
      <div class="stat"><b>${num(ov.counts.vehicles)}</b><span>مركبة · ${num(ov.counts.noPolicy)} بدون حد</span></div>
      <div class="stat"><b>${num(ov.week.liters)}</b><span>لتر هذا الأسبوع · ${num(ov.week.sar)} ريال</span></div>
      <div class="stat"><b>${num(ov.account.balanceSar)}</b><span>رصيد المحفظة (ريال)${ov.account.creditLimitSar ? ` · ائتمان ${num(ov.account.creditLimitSar)}` : ''}</span></div>
      <div class="stat"><b>${num(ov.week.declined)}</b><span>عملية مرفوضة هذا الأسبوع</span></div>
    </div></section>
    <nav class="tabs" aria-label="أقسام الحساب">${tabs.map(([k, t]) => `<a href="#/portal/${k}" class="${k === tab ? 'on' : ''}">${t}</a>`).join('')}</nav><div id="pt"></div>`;
  $('#tp') && ($('#tp').onclick = async e => { await busy(e.currentTarget, () => api('POST', '/api/portal/wallet/test-topup')); route(); });
  const box = $('#pt');
  ({ vehicles, drivers, import: importTab, reports, tx }[tab] || vehicles)(box, owner);
}
async function vehicles(box, owner) {
  const list = await api('GET', '/api/portal/vehicles');
  box.innerHTML = `${owner ? `<details class="card"><summary><b>إضافة مركبة</b></summary>${vehicleForm({ account: {} }).replace('id="vf"', 'id="pvf"')}</details>` : ''}
    <section class="card"><div class="tablewrap"><table class="stack"><thead><tr><th>اللوحة</th><th>الوقود</th><th>الحد</th><th>السائق</th><th>الشريحة</th><th></th></tr></thead><tbody>
    ${list.map(x => `<tr><td data-l="اللوحة" dir="auto"><b>${esc(x.plate)}</b>${x.label ? `<div class="muted">${esc(x.label)}</div>` : ''}</td><td data-l="الوقود">${esc(x.fuel)}</td>
      <td data-l="الحد">${x.policy ? esc(ar(x.policy.text)) : '<span class="pill warn">بدون حد</span>'}</td><td data-l="السائق">${esc(x.driver || '—')}</td><td data-l="الشريحة">${x.nfc ? '<span class="pill ok">مفعلة</span>' : '<span class="pill">لا</span>'}</td>
      <td><div class="row"><button class="small" data-el="${esc(x.id)}">الأهلية</button>${owner ? `<button class="small" data-pol="${esc(x.id)}" data-p="${esc(x.policy?.period || 'weekly')}" data-l="${x.policy?.liters || 200}">تعديل الحد</button>` : ''}${owner && S.cfg.testEnvironment ? `<button class="small" data-ref="${esc(x.id)}">تعبئة تجريبية</button>` : ''}</div><div data-out="${esc(x.id)}"></div></td></tr>`).join('')}
    </tbody></table></div></section>`;
  const out = id => box.querySelector(`[data-out="${CSS.escape(id)}"]`);
  box.querySelectorAll('[data-el]').forEach(b => b.onclick = async () => { const r = await busy(b, () => api('GET', `/api/portal/vehicles/${b.dataset.el}/eligibility`)); out(b.dataset.el).innerHTML = `<div class="note ${r.eligible ? 'ok' : 'err'}">${r.eligible ? `جاهزة للتعبئة · المتبقي ${num(r.remainingLiters)} لتر` : r.conditions.filter(c => !c.ok).map(c => esc(c.message)).join('<br>')}</div>`; });
  box.querySelectorAll('[data-ref]').forEach(b => b.onclick = async () => { const r = await busy(b, () => api('POST', `/api/portal/vehicles/${b.dataset.ref}/test-refuel`, { liters: 20 })); out(b.dataset.ref).innerHTML = `<div class="note ${r.status === 'approved' ? 'ok' : 'err'}">${r.status === 'approved' ? `مقبولة: ${num(r.liters)} لتر · ${num(r.amountSar, 2)} ريال` : esc(r.message)}</div>`; });
  box.querySelectorAll('[data-pol]').forEach(b => b.onclick = () => {
    out(b.dataset.pol).innerHTML = `<form class="row" data-pf><select name="period" style="max-width:120px">${opts(PERIOD, b.dataset.p)}</select><input name="liters" type="number" min="1" value="${esc(b.dataset.l)}" style="max-width:110px" aria-label="الحد باللتر"><button class="small primary">حفظ</button></form>`;
    out(b.dataset.pol).querySelector('form').onsubmit = async e => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); await busy(e.submitter, () => api('PUT', `/api/portal/vehicles/${b.dataset.pol}/policy`, { period: f.period, liters: Number(f.liters) })); toast('تم تحديث الحد'); vehicles(box, owner); };
  });
  const f = $('#pvf');
  f && (f.onsubmit = async e => {
    e.preventDefault(); const b = Object.fromEntries(new FormData(f)); b.liters = Number(b.liters); if (!b.driverPhone) { delete b.driverPhone; delete b.driverName; }
    await busy(e.submitter, () => api('POST', '/api/portal/vehicles', b, { headers: { 'Idempotency-Key': f.dataset.k ||= crypto.randomUUID() } }));
    toast('تمت إضافة المركبة'); vehicles(box, owner);
  });
}
async function drivers(box, owner) {
  const [list, veh] = await Promise.all([api('GET', '/api/portal/drivers'), api('GET', '/api/portal/vehicles')]);
  box.innerHTML = `${owner ? `<section class="card"><h3 style="margin-top:0">إضافة سائق</h3><form id="adf" class="form2"><div><label for="an">الاسم</label><input id="an" name="name" required></div><div><label for="ap">الجوال</label><input id="ap" name="phone" inputmode="tel" required></div>
    <div><label for="av">ربطه بمركبة (اختياري)</label><select id="av" name="vehicleId"><option value="">—</option>${veh.map(v => `<option value="${esc(v.id)}">${esc(v.plate)}</option>`).join('')}</select></div><div style="align-self:end"><button class="primary">حفظ</button></div></form></section>` : ''}
    <section class="card"><table class="stack"><thead><tr><th>السائق</th><th>الجوال</th><th>الحالة</th></tr></thead><tbody>${list.map(d => `<tr><td data-l="السائق">${esc(d.name)}</td><td data-l="الجوال" dir="ltr">${esc(d.phone)}</td><td data-l="الحالة">${d.status === 'active' ? '<span class="pill ok">نشط</span>' : esc(d.status)}</td></tr>`).join('')}</tbody></table></section>`;
  $('#adf') && ($('#adf').onsubmit = async e => { e.preventDefault(); const b = Object.fromEntries(new FormData(e.target)); if (!b.vehicleId) delete b.vehicleId; await busy(e.submitter, () => api('POST', '/api/portal/drivers', b)); toast('تمت إضافة السائق'); drivers(box, owner); });
}
async function importTab(box, owner) {
  box.innerHTML = `<section class="card"><h3 style="margin-top:0">استيراد مركبات الأسطول من Excel</h3>
    <p class="muted">الأعمدة: اللوحة، نوع الوقود، الفترة، الحد باللتر، اسم السائق، جوال السائق، الوصف. نراجع كل صف قبل الحفظ، ونحفظ الصحيح فقط.</p>
    <div class="row"><a class="btn" href="/api/portal/import/template" download>تحميل القالب</a>${owner ? `<label class="btn primary" style="margin:0">ارفع الملف<input type="file" id="xf" accept=".xlsx" hidden></label>` : ''}</div></section><div id="ib"></div>`;
  const show = b => {
    const st = { ok: ['ok', 'جاهز'], error: ['err', 'خطأ'], saved: ['ok', 'محفوظ'], failed: ['err', 'تعذر الحفظ'] };
    $('#ib').innerHTML = `<section class="card"><div class="row"><span class="pill">${num(b.total)} صف</span><span class="pill ok">${num(b.ok + b.saved)} صالح</span><span class="pill err">${num(b.errors + b.failed)} بحاجة تصحيح</span>${b.saved ? `<span class="pill brand">${num(b.saved)} محفوظ</span>` : ''}</div>
      <div class="tablewrap"><table class="stack"><thead><tr><th>#</th><th>اللوحة</th><th>الوقود</th><th>الحد</th><th>الحالة</th></tr></thead><tbody>${b.rows.map(r => `<tr><td data-l="الصف">${ar(r.row)}</td><td data-l="اللوحة" dir="auto">${esc(r.plate)}</td><td data-l="الوقود">${esc(FUEL[r.fuelType] || r.fuelType || '—')}</td><td data-l="الحد">${r.period ? `${esc(PERIOD[r.period])} ${num(r.liters)}` : '—'}</td>
        <td data-l="الحالة"><span class="pill ${st[r.status][0]}">${st[r.status][1]}</span>${[...(r.errors || []), r.error].filter(Boolean).map(x => `<div class="muted">${esc(x)}</div>`).join('')}</td></tr>`).join('')}</tbody></table></div>
      ${b.ok || b.failed ? `<button class="primary" id="cm">احفظ ${num(b.ok + b.failed)} مركبة صالحة</button>` : ''}</section>`;
    $('#cm') && ($('#cm').onclick = async e => show(await busy(e.currentTarget, () => api('POST', `/api/portal/import/${b.id}/commit`))));
  };
  $('#xf') && ($('#xf').onchange = async e => { const fd = new FormData(); fd.append('file', e.target.files[0]); show(await busy(null, () => api('POST', '/api/portal/import', fd))); e.target.value = ''; });
}
async function reports(box, owner) {
  const list = await api('GET', '/api/portal/reports');
  box.innerHTML = `${owner ? `<section class="card"><h3 style="margin-top:0">جدولة تقرير وقود</h3><form id="rf" class="form2">
    <div><label for="rfq">التكرار</label><select id="rfq" name="frequency">${opts(PERIOD, 'weekly')}</select></div><div><label for="rh">الساعة (توقيت الرياض)</label><input id="rh" name="hour" type="number" min="0" max="23" value="8"></div>
    <div><label for="rc">القناة</label><select id="rc" name="channel"><option value="email">البريد</option><option value="whatsapp">واتساب</option></select></div><div><label for="rt">إلى</label><input id="rt" name="target" required></div>
    <div style="align-self:end"><button class="primary">جدولة</button></div></form></section>` : ''}
    <section class="card"><h3 style="margin-top:0">التقارير المجدولة</h3>${list.length ? `<table class="stack"><tbody>${list.map(r => `<tr><td data-l="التقرير">${esc(r.freq)} · ${r.channel === 'email' ? 'بريد' : 'واتساب'} <span dir="ltr">${esc(r.target)}</span></td><td data-l="القادم">${when(r.nextRunAt)}</td><td data-l="الحالة">${r.status === 'active' ? '<span class="pill ok">فعّال</span>' : '<span class="pill">موقوف</span>'}</td>
      <td>${owner ? `<button class="small" data-rs="${r.id}" data-to="${r.status === 'active' ? 'paused' : 'active'}">${r.status === 'active' ? 'إيقاف' : 'تشغيل'}</button> <button class="small" data-rs="${r.id}" data-to="deleted">حذف</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">لا توجد تقارير مجدولة.</p>'}</section>
    <section class="card"><h3 style="margin-top:0">معاينة الآن</h3><div class="row">${Object.entries(PERIOD).map(([k, t]) => `<button class="small" data-now="${k}">${t}</button>`).join('')}</div><div id="rnow"></div></section>`;
  $('#rf') && ($('#rf').onsubmit = async e => { e.preventDefault(); const b = Object.fromEntries(new FormData(e.target)); b.hour = Number(b.hour); await busy(e.submitter, () => api('POST', '/api/portal/reports', b)); toast('تمت الجدولة'); reports(box, owner); });
  box.querySelectorAll('[data-rs]').forEach(b => b.onclick = async () => { await busy(b, () => api('POST', `/api/portal/reports/${b.dataset.rs}/status`, { status: b.dataset.to })); reports(box, owner); });
  box.querySelectorAll('[data-now]').forEach(b => b.onclick = async () => {
    const r = await busy(b, () => api('POST', '/api/portal/reports/now', { frequency: b.dataset.now }));
    $('#rnow').innerHTML = `<div class="grid" style="margin-top:10px"><div class="stat"><b>${num(r.liters)}</b><span>لتر</span></div><div class="stat"><b>${num(r.sar)}</b><span>ريال</span></div><div class="stat"><b>${num(r.count)}</b><span>تعبئة</span></div><div class="stat"><b>${num(r.declined)}</b><span>مرفوضة</span></div></div>
      ${r.topVehicles.length ? `<h3>الأعلى صرفًا</h3><table><tbody>${r.topVehicles.map(t => `<tr><td dir="auto">${esc(t.plate)}</td><td>${num(t.liters)} لتر</td><td>${num(t.sar)} ريال</td></tr>`).join('')}</tbody></table>` : ''}
      ${r.declines.length ? `<h3>أسباب الرفض</h3>${r.declines.map(d => `<div>${esc(d.reason)} — ${num(d.count)}</div>`).join('')}` : ''}`;
  });
}
async function tx(box) {
  const list = await api('GET', '/api/portal/transactions?days=30');
  box.innerHTML = `<section class="card"><h3 style="margin-top:0">عمليات آخر 30 يومًا</h3><div class="tablewrap"><table class="stack"><thead><tr><th>الوقت</th><th>اللوحة</th><th>الوقود</th><th>اللترات</th><th>المبلغ</th><th>الحالة</th></tr></thead><tbody>
    ${list.slice(0, 200).map(t => `<tr><td data-l="الوقت">${when(t.at)}</td><td data-l="اللوحة" dir="auto">${esc(t.plate)}</td><td data-l="الوقود">${esc(t.fuel)}</td><td data-l="اللترات">${num(t.liters, 2)}</td><td data-l="المبلغ">${num(t.amountSar, 2)}</td>
      <td data-l="الحالة">${t.status === 'approved' ? '<span class="pill ok">مقبولة</span>' : `<span class="pill err">مرفوضة</span><div class="muted">${esc(t.reason)}</div>`}</td></tr>`).join('')}</tbody></table></div></section>`;
}

boot().catch(e => { app.innerHTML = `<div class="card"><div class="note err">${esc(e.message)}</div></div>`; });
