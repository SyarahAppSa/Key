import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

/** يمثل مسار التسجيل الحالي في سيارة آب. يبقى متاحًا سواء كانت ميزة مفتاح مفعلة أم لا. */
@Component({
  selector: 'app-classic',
  imports: [RouterLink],
  template: `
    <div class="stack" style="max-width:640px;margin:24px auto">
      <a routerLink="/register" class="small">→ العودة</a>
      <h1>تسجيل شركة (النموذج المعتاد)</h1>
      <p class="note info">هذه الصفحة تمثل مسار التسجيل الحالي في العرض التجريبي. عند الربط يوجّه الزر إلى صفحة التسجيل الفعلية.</p>
      <form class="card stack" onsubmit="return false">
        <label class="field"><span class="lbl">اسم المنشأة</span><input /></label>
        <label class="field"><span class="lbl">رقم السجل التجاري</span><input inputmode="numeric" class="ltr" /></label>
        <label class="field"><span class="lbl">الرقم الضريبي</span><input inputmode="numeric" class="ltr" /></label>
        <label class="field"><span class="lbl">البريد الإلكتروني</span><input type="email" class="ltr" /></label>
        <label class="field"><span class="lbl">رقم الجوال</span><input type="tel" class="ltr" /></label>
        <button class="btn" disabled>إرسال (غير مفعّل في العرض)</button>
      </form>
    </div>
  `,
})
export class ClassicPage {}
