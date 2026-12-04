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
      /** cr_manager_or_letter: الممثل مدير مسجّل في السجل التجاري، أو خطاب تفويض يحوّل الطلب للمراجعة */
      authorizationPolicy: (env.AUTHORIZATION_POLICY || 'cr_manager_or_letter') as 'cr_manager_or_letter' | 'none',
    },
    ocr: { provider: (env.OCR_PROVIDER || 'tesseract') as 'tesseract' | 'none', minConfidence: num('OCR_MIN_CONFIDENCE', 80) },
    scanner: { clamdHost: env.CLAMD_HOST || '', clamdPort: num('CLAMD_PORT', 3310) },
    retention: {
      abandonedDraftDays: num('RETENTION_ABANDONED_DRAFT_DAYS', 14),
      documentsAfterOpenDays: num('RETENTION_DOCUMENTS_AFTER_OPEN_DAYS', 30),
    },
    previewTtlMinutes: num('PREVIEW_TTL_MINUTES', 30),
    journeyTargetSeconds: num('JOURNEY_TARGET_SECONDS', 60),
  };
}
