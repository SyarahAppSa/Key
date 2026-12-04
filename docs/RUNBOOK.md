# دليل التشغيل

## المتطلبات

| المكوّن | الإصدار | ملاحظة |
|---|---|---|
| Node.js | 22.13 أو أحدث | يستخدم `node:sqlite` المدمجة |
| Tesseract OCR + بيانات `ara` | 5.x | لقراءة الصور وPDF الممسوح. بدونه تُطلب البيانات يدويًا من العميل |
| poppler-utils (`pdftoppm`) | أي إصدار حديث | لتحويل صفحات PDF الممسوحة إلى صور قبل OCR |
| Chromium | — | للاختبار الشامل وتوليد المستندات الاصطناعية فقط |

على Debian/Ubuntu:

```bash
sudo apt-get install -y tesseract-ocr tesseract-ocr-ara poppler-utils
```

## التثبيت والتشغيل

```bash
npm run setup
```

تطوير (الخادم على 8080 مع إعادة تحميل، والواجهة على 4200 مع وكيل `/api`):

```bash
npm run dev
```

```bash
npm start --prefix web
```

إنتاج تجريبي (خادم واحد يقدّم الواجهة المبنية):

```bash
npm run build && npm start
```

> بعد إعادة بناء الواجهة أعد تشغيل الخادم؛ قائمة الملفات الثابتة تُقرأ عند البدء.

## الاختبارات

| الأمر | ما يغطيه |
|---|---|
| `npm test` | ٧١ اختبار وحدة وتكامل: قواعد الاستخراج والحدود واللوحات، الحفظ ومنع التكرار، الصلاحيات، الرموز، الملفات غير الموثوقة، Excel، السائقون، طبقة النماذج والتحويل الاحتياطي (ضد خادم OpenAI/Claude وهمي في `server/test/fake-llm.ts`)، والمرحلة الثالثة |
| `npm run ai:eval -w server` | مقارنة المزوّدين على ١٥ حوارًا اصطناعيًا (اختبار القبول ١٤). يكتب `docs/AI_EVAL.md`. يستدعي المزوّدين الفعليين فقط إن وُجدت مفاتيحهم، ويكلّف مالًا |
| `npm run e2e` | رحلة كاملة على جوال (iPhone 13) ضد خادم يعمل على `BASE_URL` (الافتراضي `http://localhost:8080`). اللقطات والتقرير في `e2e/artifacts/` |
| `npm run demo:data` | يعيد توليد المستندات وملفات Excel الاصطناعية في `demo/` |

## متغيرات الإعداد

| المتغير | القيمة التجريبية | الوصف |
|---|---|---|
| `PORT` | `8080` | منفذ الخادم |
| `MIFTAH_DATA_DIR` | `./data` | مجلد قاعدة البيانات والملفات المرفوعة (خاص، صلاحيات 0700/0600) |
| `MIFTAH_SECRET` | *(قيمة تطوير)* | **إلزامي في أي بيئة مشتركة**: توقيع ملف الجلسة وتجزئة الرموز. 32 حرفًا عشوائيًا على الأقل |
| `MIFTAH_SECURE_COOKIES` | `false` | اجعله `true` خلف HTTPS |
| `MIFTAH_DEMO_MODE` | `true` | يُظهر وسم «بيئة تجريبية» وصندوق الرسائل التجريبي وأدوات `/api/dev/*` ودخول المستخدمين الاصطناعيين. **أطفئه خارج العرض** |
| `MIFTAH_ENABLED` | `true` | مفتاح التفعيل الرئيسي |
| `MIFTAH_ROLLOUT` | `pilot` | `pilot` = مجموعة محددة فقط، `all` = الجميع |
| `MIFTAH_PILOT_CODES` | `PILOT-2026` | رموز تفعيل التجربة للتسجيل الجديد (مفصولة بفواصل) |
| `MIFTAH_PILOT_ACCOUNTS` | `ACC-DEMO-1` | حسابات البوابة التي يظهر لها مفتاح في وضع `pilot` |
| `UPLOAD_MAX_BYTES` | `10485760` | حد حجم الملف |
| `UPLOAD_MAX_PAGES` | `10` | حد صفحات PDF |
| `UPLOAD_MAX_FILES` | `10` | حد المستندات للطلب |
| `EXCEL_MAX_ROWS` | `2000` | حد صفوف ملف Excel |
| `OTP_TTL_SECONDS` | `300` | صلاحية الرمز |
| `OTP_MAX_ATTEMPTS` | `5` | محاولات الإدخال للرمز الواحد |
| `OTP_RESEND_COOLDOWN_SECONDS` | `30` | الانتظار قبل إعادة الإرسال |
| `OTP_MAX_SENDS_PER_HOUR` | `5` | حد الإرسال للرقم بالساعة |
| `EMAIL_VERIFICATION_REQUIRED` | `false` | تفعيل التحقق من البريد |
| `VAT_REQUIRED` | `true` | إلزام الرقم الضريبي |
| `AUTHORIZATION_POLICY` | `cr_manager_or_letter` | `none` لتعطيل شرط التفويض |
| `OCR_PROVIDER` | `tesseract` | `none` لإيقاف OCR |
| `OCR_MIN_CONFIDENCE` | `80` | أقل ثقة لقبول قيمة من صورة دون «تحتاج مراجعة» |
| `OCR_CONCURRENCY` | `2` | عمليات OCR المتزامنة (كل عملية بخيط واحد) |
| `CLAMD_HOST` / `CLAMD_PORT` | *(فارغ)* / `3310` | تفعيل فحص ClamAV. بدونه يعمل فاحص تجريبي يكشف ملف EICAR فقط |
| `RETENTION_ABANDONED_DRAFT_DAYS` | `14` | حذف المسودات المتروكة |
| `RETENTION_DOCUMENTS_AFTER_OPEN_DAYS` | `30` | حذف المستندات بعد فتح الحساب |
| `PREVIEW_TTL_MINUTES` | `30` | صلاحية معاينة المركبات قبل الاعتماد |
| `JOURNEY_TARGET_SECONDS` | `60` | هدف زمن الرحلة في القياس |
| `MIFTAH_METRICS_TOKEN` | *(فارغ)* | خارج وضع العرض لا تُتاح `/api/metrics/journeys` إلا بهذه الترويسة `x-metrics-token` |
| `DEMO_LATENCY_MS` | `120` | تأخير محاكاة خدمات سيارة آب |
| `RETENTION_EXCEL_UPLOAD_DAYS` | `7` | تفريغ صفوف ملفات Excel المرفوعة |
| `RETENTION_PREVIEW_DAYS` | `7` | تفريغ محتوى المعاينات بعد انتهائها |

### مزوّدو النماذج

| المتغير | الافتراضي | الوصف |
|---|---|---|
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | *(فارغ)* | **من مدير الأسرار فقط**، ومشروع منفصل للاختبار وآخر للإنتاج. لا تُكتب في ملفات أو سجلات |
| `OPENAI_MODEL` | `gpt-5-mini` | يُتحقق من الاسم المتاح في حساب OpenAI قبل التشغيل |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | |
| `ANTHROPIC_EFFORT` | `low` | جهد Claude (`low` يناسب استخراج النية بزمن قصير) |
| `ANTHROPIC_SERVER_FALLBACKS` | `true` | التحويل الاحتياطي داخل منصة Claude عند ازدحام النموذج |
| `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` | *(فارغ)* | لبوابة داخلية أو للاختبار |
| `AI_PROVIDER_ORDER` | `openai,anthropic` | الأساسي ثم الاحتياطي. التبديل دون نشر |
| `AI_DEMO_WHEN_NO_KEYS` | `true` | في وضع العرض وبلا مفاتيح يعمل مزوّدان محاكيان. خارج العرض بلا مفاتيح تعمل القواعد وحدها |
| `AI_FIRST_TOKEN_TIMEOUT_MS` | `2500` | مهلة أول رمز قبل التحويل للاحتياطي |
| `AI_TOTAL_TIMEOUT_MS` | `8000` | المهلة الكلية للطلب، تُحسب من بدايته وتشمل الاحتياطي |
| `AI_FALLBACK_ENABLED` / `AI_FALLBACK_TASKS` | `true` / `intent` | سياسة التحويل لكل مهمة |
| `AI_BREAKER_FAILURES` / `AI_BREAKER_WINDOW_MS` / `AI_BREAKER_COOLDOWN_MS` | `3` / `60000` / `30000` | قاطع الدائرة لكل مزوّد |
| `AI_PRICE_*_INPUT` / `AI_PRICE_*_OUTPUT` | Claude ٤/٢٠، OpenAI ٠ | دولار لكل مليون رمز لحساب التكلفة. **اضبط أسعار OpenAI** من صفحة أسعارها |
| `AI_DAILY_COST_CAP_USD` | `25` | سقف يومي؛ بعده تعمل القواعد وحدها |
| `AI_MAX_REQ_PER_SESSION_MIN` | `20` | حد الطلبات لكل جلسة بالدقيقة |
| `AI_MAX_OUTPUT_TOKENS` | `4096` | |

**ماذا يُرسل للمزوّد:** نص رسالة العميل بعد الحجب (الرمز، المفاتيح، البريد، الجوال، الآيبان، الضريبي، السجل، الهوية، واللوحات تُستبدل بمراجع مثل `P1` تُعاد على الخادم)، مع الخطوة والقيم المسموحة. لا مستندات ولا ملفات Excel ولا رموز تحقق. OpenAI بـ `store:false`. نفس الحجب على الاحتياطي. أي تسرب يوقف الطلب قبل الإرسال (`assertClean`).

**حقن أعطال المزوّدين في العرض:**

```bash
curl -X POST -H 'x-miftah: 1' -H 'content-type: application/json' -d '{"provider":"demo-primary","fault":"rate_limited"}' http://localhost:8080/api/dev/ai-faults
```

الأعطال: `none`، `slow`، `rate_limited`، `down`، `break_mid_stream`، `invalid_json`. الحالة والقياس: `GET /api/assist/status` و`GET /api/metrics/assist` وصفحة «القياس».

## تشغيل الميزة وإيقافها

- **تجربة لمجموعة محددة:** `MIFTAH_ROLLOUT=pilot` مع `MIFTAH_PILOT_CODES` (للتسجيل الجديد) و`MIFTAH_PILOT_ACCOUNTS` (للبوابة).
- **إيقاف كامل:** `MIFTAH_ENABLED=false`. تختفي بطاقة «سجّل مع مفتاح»، وترفض واجهات مفتاح الطلبات (`feature_disabled`)، ويبقى «التسجيل المعتاد» يعمل. هذا مغطى باختبار «مفتاح التفعيل».
- زر «المتابعة بالطريقة المعتادة» متاح في كل خطوة ويوجّه إلى `/register/classic` (يُستبدل بصفحة التسجيل الفعلية عند الربط).

## قاعدة البيانات: الترحيل والاسترجاع

التغييرات في مخزن «مفتاح» فقط، ولا تمس قواعد سيارة آب.

```bash
npm run db:migrate -w server
```

```bash
npm run db:rollback -w server
```

الاسترجاع يحذف جداول مفتاح كلها (تعريفها في `server/src/db.ts`). خذ نسخة من `MIFTAH_DATA_DIR` قبل الاسترجاع.

## التنظيف الدوري

```bash
npm run retention:sweep
```

يُشغَّل يوميًا (cron أو مهمة مجدولة). يحذف ملفات المسودات المتروكة والمستندات المنتهية مدتها ويفرغ حقولها، ويفرغ صفوف ملفات Excel والمعاينات المنتهية.

## ربط الخدمات الفعلية

1. نفّذ واجهات `server/src/integrations/ports.ts` بمحولات HTTP لخدمات سيارة آب (انظر [خريطة التكاملات](INTEGRATIONS.md)).
2. مرّرها إلى `buildApp({ integrations: { ... } })` في `server/src/index.ts` بدل المحاكاة.
3. أطفئ `MIFTAH_DEMO_MODE` واضبط `MIFTAH_SECRET` و`MIFTAH_SECURE_COOKIES=true`.
4. اربط الجلسة بالدخول الموحد للبوابة بدل `/api/demo/login`.
