# عقد الربط مع سيارة آب (v1)

هذا العقد هو ما يستدعيه مفتاح. الصندوق التجريبي `Syarah.Sandbox` يطبّقه حرفيًا حتى تتوفر بيئة اختبار سيارة آب الحقيقية.
عند توفرها يتغير **عنوان الخدمة والمفتاح فقط** (`Syarah__BaseUrl` و`Syarah__ApiKey`). إذا اختلفت الحقول، يُعدَّل ملف واحد هو `src/Miftah.Api/Syarah/SyarahClient.cs`.

## قواعد عامة
- **المصادقة:** الرأس `X-Api-Key` (أو OAuth2 client-credentials إن كان هذا معيار سيارة آب).
- **منع التكرار:** كل طلب إنشاء يحمل `Idempotency-Key`. المفتاح نفسه مع الجسم نفسه يعيد النتيجة الأولى بلا إنشاء ثانٍ. المفتاح نفسه مع جسم مختلف يعيد `409 IDEMPOTENCY_MISMATCH`.
  - **هذا شرط أساسي في سيارة آب:** عليه يقوم الاستئناف بلا تكرار.
- **الأخطاء:** `{ "code": "...", "message": "رسالة عربية للعميل" }`.
  - `4xx`: قاعدة عمل لا تُعاد تلقائيًا.
  - `5xx` و`429`: مؤقتة، ويعيدها مفتاح حتى ٣ مرات بالمفتاح نفسه.
- **الأرقام:** الأرقام والتواريخ بصيغة ISO 8601 UTC. المبالغ بالريال.

## الحسابات والتسجيل
| الطريقة | المسار | الغرض | الحقول المطلوبة |
|---|---|---|---|
| GET | `/v1/accounts/lookup?cr=` | هل للسجل التجاري حساب قائم؟ (قبل الإنشاء دائمًا) | `cr` (١٠ أرقام) ← `exists, accountId, status, maskedPhone, name` |
| POST | `/v1/accounts` | فتح حساب منشأة + مستخدم مالك | `crNumber, name, vatNumber, phone (E.164), email, city, addressShortCode, repName` ← `accountId, userId, status (active/pending_review), requireDriver, requireNfc` |
| GET | `/v1/accounts/{id}` | الحالة ونمط الدفع والرصيد وسياسة الأسطول | — |
| POST | `/v1/accounts/{id}/link-requests` | ربط حساب قائم: رمز إلى الجوال المسجل في سيارة آب | ← `requestId, sentTo (مقنّع), expiresAt` |
| POST | `/v1/link-requests/{rid}/confirm` | تأكيد الربط | `code` ← `accountId, userId` |
| PATCH | `/v1/accounts/{id}/fleet-policy` | السائق إلزامي؟ شريحة NFC إلزامية؟ | `requireDriver, requireNfc` |
| GET | `/v1/accounts/{id}/wallet` | الرصيد والحد الائتماني | — |

## المركبات والسائقون وحدود الوقود
| الطريقة | المسار | الغرض | الحقول |
|---|---|---|---|
| GET/POST | `/v1/accounts/{id}/vehicles` | قائمة / إضافة مركبة | `plate, fuelType (gasoline91/gasoline95/diesel), label` |
| PUT | `/v1/vehicles/{vid}/fuel-policy` | الحد | `period (daily/weekly/monthly), liters` (حتى ٥٠٠/٢٥٠٠/١٠٠٠٠) |
| POST | `/v1/vehicles/{vid}/nfc-tag` | إصدار شريحة NFC | — |
| GET/POST | `/v1/accounts/{id}/drivers` | قائمة / إضافة سائق | `name, phone` |
| PUT | `/v1/vehicles/{vid}/driver` | ربط سائق بمركبة | `driverId` |

## الأهلية والتعبئة
| الطريقة | المسار | الغرض |
|---|---|---|
| GET | `/v1/vehicles/{vid}/eligibility` | `eligible`، و`conditions[] {code, ok, message}`، و`remainingLiters` |
| POST | `/v1/refuels` | تفويض تعبئة من المحطة: `vehicleId, liters, fuelType, stationId, token` |
| GET | `/v1/accounts/{id}/transactions?from&to` | عمليات التعبئة (مقبولة/مرفوضة مع `declineCode`) |

**رموز شروط الجاهزية** (يعرض مفتاح الناقص منها بالضبط):
- `ACCOUNT_ACTIVE`, `VEHICLE_ACTIVE`, `FUEL_POLICY`, `BALANCE`
- `NFC_TAG` (إن كانت الشريحة إلزامية)، `DRIVER` (إن كان السائق إلزاميًا)، `LIMIT_REMAINING`

**رموز رفض التعبئة:**
- `LIMIT_EXCEEDED`, `INSUFFICIENT_BALANCE`, `FUEL_TYPE_MISMATCH`, `NFC_MISMATCH`
- `ACCOUNT_SUSPENDED`, `VEHICLE_ACTIVE`, `DRIVER`

## مسارات بيئة الاختبار فقط (الصندوق التجريبي)
- `POST /sandbox/station/refuel`: محاكاة جهاز المحطة.
- `POST /sandbox/accounts/{id}/topup`: شحن تجريبي.
- `POST /sandbox/accounts/{id}/status`: تغيير حالة الحساب.
- `GET /sandbox/outbox`: الرسائل التي «أُرسلت».
- `POST /sandbox/faults`: حقن أعطال لاختبار الاستئناف.
  - `after_commit` ينفّذ الطلب ثم يرد ٥٠٣.

**المطلوب من سيارة آب:** ما يعادل محاكاة المحطة والشحن التجريبي في بيئة الاختبار، حتى نثبت «تعبئة تجريبية ناجحة» على نظامهم.
