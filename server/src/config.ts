import path from 'node:path';

const env = process.env;
const num = (k: string, d: number) => (env[k] !== undefined && env[k] !== '' ? Number(env[k]) : d);
const bool = (k: string, d: boolean) => (env[k] === undefined || env[k] === '' ? d : ['1', 'true', 'yes'].includes(String(env[k]).toLowerCase()));
const list = (k: string, d: string[] = []) => (env[k] ? String(env[k]).split(',').map((s) => s.trim()).filter(Boolean) : d);

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(overrides: Partial<Record<string, string>> = {}) {
  Object.assign(env, overrides);
  const dataDir = path.resolve(env.MIFTAH_DATA_DIR || './data');
  return {
    port: num('PORT', 8080),
    host: env.HOST || '0.0.0.0',
    dataDir,
    dbFile: env.MIFTAH_DB_FILE || path.join(dataDir, 'miftah.db'),
    uploadDir: path.join(dataDir, 'uploads'),
    webDist: env.MIFTAH_WEB_DIST || path.resolve('../web/dist/web/browser'),
    secret: env.MIFTAH_SECRET || 'dev-only-secret-change-me-0123456789abcdef',
    secureCookies: bool('MIFTAH_SECURE_COOKIES', false),
    /** وسم «بيئة تجريبية» + صندوق الرسائل التجريبي + أدوات الأعطال */
    demoMode: bool('MIFTAH_DEMO_MODE', true),
    flag: {
      enabled: bool('MIFTAH_ENABLED', true),
      /** all | pilot  — في وضع pilot تظهر الميزة فقط لمن يحمل رمز التجربة أو حسابًا ضمن القائمة */
      rollout: (env.MIFTAH_ROLLOUT || 'pilot') as 'all' | 'pilot',
      pilotCodes: list('MIFTAH_PILOT_CODES', ['PILOT-2026']),
      pilotAccounts: list('MIFTAH_PILOT_ACCOUNTS', ['ACC-DEMO-1']),
    },
    upload: {
      maxBytes: num('UPLOAD_MAX_BYTES', 10 * 1024 * 1024),
      maxPages: num('UPLOAD_MAX_PAGES', 10),
      maxFilesPerDraft: num('UPLOAD_MAX_FILES', 10),
      maxImagePixels: num('UPLOAD_MAX_IMAGE_PIXELS', 40_000_000),
      maxExcelRows: num('EXCEL_MAX_ROWS', 2000),
    },
    otp: {
      ttlSeconds: num('OTP_TTL_SECONDS', 300),
      maxAttempts: num('OTP_MAX_ATTEMPTS', 5),
      resendCooldownSeconds: num('OTP_RESEND_COOLDOWN_SECONDS', 30),
      maxSendsPerHour: num('OTP_MAX_SENDS_PER_HOUR', 5),
      length: 6,
    },
    registration: {
      emailVerificationRequired: bool('EMAIL_VERIFICATION_REQUIRED', false),
      vatRequired: bool('VAT_REQUIRED', true),
      /** none (الافتراضي): لا يُطلب إثبات تفويض. cr_manager_or_letter: الممثل مدير مسجّل في السجل التجاري، أو خطاب تفويض يحوّل الطلب للمراجعة */
      authorizationPolicy: (env.AUTHORIZATION_POLICY || 'none') as 'cr_manager_or_letter' | 'none',
    },
    ocr: { provider: (env.OCR_PROVIDER || 'tesseract') as 'tesseract' | 'none', minConfidence: num('OCR_MIN_CONFIDENCE', 80) },
    scanner: { clamdHost: env.CLAMD_HOST || '', clamdPort: num('CLAMD_PORT', 3310) },
    retention: {
      abandonedDraftDays: num('RETENTION_ABANDONED_DRAFT_DAYS', 14),
      documentsAfterOpenDays: num('RETENTION_DOCUMENTS_AFTER_OPEN_DAYS', 30),
      /** صفوف ملفات Excel المرفوعة (لوحات وجوالات السائقين) والمعاينات المنتهية */
      excelUploadDays: num('RETENTION_EXCEL_UPLOAD_DAYS', 7),
      previewDays: num('RETENTION_PREVIEW_DAYS', 7),
    },
    ai: {
      /** ترتيب المزوّدين: الأول أساسي والثاني احتياطي. يُتجاهل أي مزوّد بلا مفتاح */
      order: list('AI_PROVIDER_ORDER', ['openai', 'anthropic']) as ('openai' | 'anthropic')[],
      openai: { apiKey: env.OPENAI_API_KEY || '', model: env.OPENAI_MODEL || 'gpt-5-mini', baseURL: env.OPENAI_BASE_URL || '' },
      anthropic: {
        apiKey: env.ANTHROPIC_API_KEY || '', model: env.ANTHROPIC_MODEL || 'claude-opus-5-5', baseURL: env.ANTHROPIC_BASE_URL || '',
        effort: (env.ANTHROPIC_EFFORT || 'low') as 'low' | 'medium' | 'high',
        /** إعادة الطلب على نموذج بديل داخل خادم Anthropic عند رفض السلامة */
        serverFallbacks: bool('ANTHROPIC_SERVER_FALLBACKS', true),
      },
      /** في البيئة التجريبية وبلا مفاتيح: مزوّد محاكى بلا شبكة (يظهر كـ demo في القياس) */
      demoWhenNoKeys: bool('AI_DEMO_WHEN_NO_KEYS', true),
      firstTokenTimeoutMs: num('AI_FIRST_TOKEN_TIMEOUT_MS', 2500),
      totalTimeoutMs: num('AI_TOTAL_TIMEOUT_MS', 8000),
      maxOutputTokens: num('AI_MAX_OUTPUT_TOKENS', 4096),
      fallbackEnabled: bool('AI_FALLBACK_ENABLED', true),
      fallbackTasks: list('AI_FALLBACK_TASKS', ['intent']),
      breaker: { failures: num('AI_BREAKER_FAILURES', 3), windowMs: num('AI_BREAKER_WINDOW_MS', 60_000), cooldownMs: num('AI_BREAKER_COOLDOWN_MS', 30_000) },
      /** دولار لكل مليون رمز — حدّثها من صفحات الأسعار الرسمية */
      pricing: {
        openai: { input: num('AI_PRICE_OPENAI_INPUT', 0), output: num('AI_PRICE_OPENAI_OUTPUT', 0) },
        anthropic: { input: num('AI_PRICE_ANTHROPIC_INPUT', 4), output: num('AI_PRICE_ANTHROPIC_OUTPUT', 20) },
        demo: { input: 0, output: 0 },
      },
      dailyCostCapUsd: num('AI_DAILY_COST_CAP_USD', 25),
      maxRequestsPerSessionPerMinute: num('AI_MAX_REQ_PER_SESSION_MIN', 20),
    },
    admin: {
      /** دورة فحص صحة الخدمات؛ 0 يطفئ الفحص الدوري (الاختبارات) */
      healthIntervalMs: num('ADMIN_HEALTH_INTERVAL_MS', 20_000),
      /** عنوان تنبيهات المناوبة (يُرسل عبر مزوّد البريد) */
      alertEmail: env.ADMIN_ALERT_EMAIL || 'oncall@miftah.example',
      /** طلب متوقف: لم يتحرك منذ هذه المدة قبل فتح الحساب */
      stuckAfterMinutes: num('ADMIN_STUCK_AFTER_MINUTES', 30),
      stuckAlertCount: num('ADMIN_STUCK_ALERT_COUNT', 3),
      otpFailAlertCount: num('ADMIN_OTP_FAIL_ALERT_COUNT', 5),
      aiCostAlertRatio: num('ADMIN_AI_COST_ALERT_RATIO', 0.8),
    },
    /** «ادعُ شركة واكسب»: نسبة الخصم على شهر اشتراك لكل شركة تكمل تسجيلها وأول مركبة من رابط الدعوة */
    referral: {
      enabled: bool('REFERRAL_ENABLED', true),
      percent: num('REFERRAL_PERCENT', 30),
      /** مدة احتفاظ الجلسة برمز الدعوة بعد زيارة الرابط */
      attributionDays: num('REFERRAL_ATTRIBUTION_DAYS', 30),
    },
    reports: {
      enabled: bool('REPORTS_ENABLED', true),
      /** الرابط العام للبوابة في رسائل «عرض التقرير الكامل» */
      publicUrl: (env.MIFTAH_PUBLIC_URL || 'http://localhost:8080').replace(/\/$/, ''),
      /** قوالب واتساب المعتمدة في Meta؛ لا يُرسل غيرها */
      whatsappTemplates: list('WHATSAPP_APPROVED_TEMPLATES', ['miftah_report_consent_v1', 'miftah_fuel_report_v1', 'miftah_case_update_v1']),
      /** أقصى مدى للسجل السابق المتاح للتقارير */
      historyMonths: num('REPORTS_HISTORY_MONTHS', 24),
      /** سياسة الحسابات المتوقفة: مدة إتاحة طلب تقرير فترة الاستخدام بعد الإيقاف */
      suspendedAccessMonths: num('REPORTS_SUSPENDED_ACCESS_MONTHS', 12),
      schedulerIntervalMs: num('REPORTS_SCHEDULER_INTERVAL_MS', 30_000),
      maxDeliveryAttempts: num('REPORTS_MAX_DELIVERY_ATTEMPTS', 5),
      recipientTokenHours: num('REPORTS_RECIPIENT_TOKEN_HOURS', 72),
      /** تعريف التقرير: العمليات المكتملة + التسويات المكتملة في الفترة (يُطابق مع تعريف سيارة آب الحالي) */
      includeStatuses: list('REPORTS_INCLUDE_STATUSES', ['completed']),
    },
    previewTtlMinutes: num('PREVIEW_TTL_MINUTES', 30),
    journeyTargetSeconds: num('JOURNEY_TARGET_SECONDS', 60),
  };
}
