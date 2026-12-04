/**
 * مسارات إضافية لرحلة التسجيل: المصدر في المستند، طلب الورقة من صاحبها، التصوير بالجوال، والتحويل لموظف.
 * كل مسار للمسودة يمر عبر draftOf (ملكية الجلسة + نفس 404 للمفقود وغير المملوك).
 * المسارات العامة (/api/share/*، /api/handoff/*) تقبل الرمز في ترويسة فقط، وبحد معدل لكل عنوان IP.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import type { Ctx } from '../services/context.js';
import { AppError } from '../services/context.js';
import type { DraftRow, JourneyService } from '../services/journey.js';
import type { DocumentService } from '../services/documents.js';
import { SourceService } from '../services/source.js';
import { LinkService, RateLimiter } from '../services/links.js';

export type ExtrasDeps = {
  ctx: Ctx; journey: JourneyService; documents: DocumentService;
  draftOf: (req: FastifyRequest) => { s: { id: string }; d: DraftRow };
};

export function registerRegistrationExtras(app: FastifyInstance, deps: ExtrasDeps) {
  const { ctx, journey, documents, draftOf } = deps;
  const source = new SourceService(ctx);
  const links = new LinkService(ctx, journey, documents);
  const publicLimiter = new RateLimiter(Number(process.env.PUBLIC_LINK_RATE_PER_MIN ?? 30), 60_000);
  const createLimiter = new RateLimiter(20, 60 * 60_000);
  const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? (req.body as Record<string, any>) : {});
  const hdr = (req: FastifyRequest, name: string) => { const v = req.headers[name]; return typeof v === 'string' ? v : ''; };
  const origin = (req: FastifyRequest) => `${req.protocol}://${req.host}`;
  const readFile = async (req: FastifyRequest) => {
    const file = await req.file();
    if (!file) throw new AppError(400, 'no_file', 'أرفق ملفًا');
    const buffer = await file.toBuffer().catch((e) => { if (e.code === 'FST_REQ_FILE_TOO_LARGE') return null; throw e; });
    return { filename: file.filename, buffer: buffer ?? Buffer.alloc(ctx.cfg.upload.maxBytes + 1), truncated: !buffer || file.file.truncated };
  };

  // ---------------- ورّني من وين جبت الرقم ----------------
  app.get('/api/drafts/:id/fields/:key/source', async (req) => {
    const { d } = draftOf(req);
    return source.locate(d, String((req.params as any).key));
  });
  app.get('/api/drafts/:id/documents/:docId/pages/:page', async (req, reply) => {
    const { d } = draftOf(req);
    const p = req.params as any;
    const img = await source.pageImage(d, String(p.docId), Number(p.page));
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Content-Disposition', 'inline');
    return reply.type(img.type).send(img.body);
  });

  // ---------------- اطلب الورقة من صاحبها ----------------
  app.post('/api/drafts/:id/doc-requests', async (req) => {
    const { d } = draftOf(req);
    createLimiter.take('rq:' + d.id);
    const r = links.createRequest(d, String(body(req).kind ?? ''));
    // الرمز بعد # لا يصل للخادم في عنوان الطلب، فلا يظهر في سجلات الوصول
    return { id: r.id, kind: r.kind, kindLabel: r.kindLabel, expiresAt: r.expiresAt, url: `${origin(req)}/r#t=${r.token}` };
  });
  app.get('/api/drafts/:id/doc-requests', async (req) => links.listRequests(draftOf(req).d, (req.query as any)?.notify === '1'));
  app.delete('/api/drafts/:id/doc-requests/:reqId', async (req) => links.revokeRequest(draftOf(req).d, String((req.params as any).reqId)));
  app.get('/api/share/request', async (req) => { publicLimiter.take('share:' + req.ip); return links.publicRequest(hdr(req, 'x-share-token')); });
  app.post('/api/share/request/upload', async (req) => {
    publicLimiter.take('share:' + req.ip);
    const t = hdr(req, 'x-share-token');
    links.publicRequest(t); // تحقق قبل قراءة الملف
    return links.fulfil(t, await readFile(req));
  });

  // ---------------- صوّرها بجوالك وكمّل على الكمبيوتر ----------------
  app.post('/api/drafts/:id/device-links', async (req) => {
    const { s, d } = draftOf(req);
    createLimiter.take('dl:' + d.id);
    const l = links.createDeviceLink(d, s.id);
    const url = `${origin(req)}/m#t=${l.token}`;
    const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#24124a', light: '#ffffff' } });
    return { id: l.id, expiresAt: l.expiresAt, url, qr: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') };
  });
  app.get('/api/drafts/:id/device-links/:linkId', async (req) => { const { s, d } = draftOf(req); return links.deviceLinkState(d, s.id, String((req.params as any).linkId)); });
  app.post('/api/drafts/:id/device-links/:linkId/confirm', async (req) => { const { s, d } = draftOf(req); return links.confirmDeviceLink(d, s.id, String((req.params as any).linkId), String(body(req).code ?? '')); });
  app.delete('/api/drafts/:id/device-links/:linkId', async (req) => { const { s, d } = draftOf(req); return links.revokeDeviceLink(d, s.id, String((req.params as any).linkId)); });
  app.post('/api/handoff/claim', async (req) => { publicLimiter.take('ho:' + req.ip); return links.claim(hdr(req, 'x-link-token')); });
  app.get('/api/handoff/state', async (req) => { publicLimiter.take('hos:' + req.ip); return links.phoneState(hdr(req, 'x-phone-key')); });
  app.post('/api/handoff/upload', async (req) => {
    publicLimiter.take('ho:' + req.ip);
    const key = hdr(req, 'x-phone-key');
    links.phoneState(key);
    const replace = (req.query as any)?.replace;
    return links.phoneUpload(key, await readFile(req), typeof replace === 'string' && replace ? replace : undefined);
  });

  // ---------------- أكمل مع موظف ----------------
  app.post('/api/drafts/:id/handoff/preview', async (req) => links.handoffSummary(draftOf(req).d, String(body(req).reason ?? '') || undefined));
  app.post('/api/drafts/:id/handoff', async (req) => {
    const { d } = draftOf(req);
    const b = body(req);
    return links.createHandoff(d, b.consent, String(b.hash ?? ''), String(b.reason ?? '') || undefined);
  });
  app.get('/api/agent/handoffs', async () => {
    // صندوق الموظف التجريبي: في البيئة التجريبية فقط. في الإنتاج يُربط بأداة خدمة العملاء بصلاحيات الموظفين
    if (!ctx.cfg.demoMode) throw new AppError(404, 'not_found', 'غير موجود');
    return links.listHandoffs();
  });

  return { source, links };
}
