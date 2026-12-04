/**
 * واجهة موحدة لمزوّدي النماذج: OpenAI Responses API و Anthropic Claude Messages API.
 * كل مزوّد يبث نصًا (JSON حسب العقد) ويعيد الاستهلاك؛ لا يرى أي مزوّد إلا السياق المقلَّص المصرّح بإرساله.
 */
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { ACTION_JSON_SCHEMA, SYSTEM_PROMPT } from './contract.js';

export type ProviderName = 'openai' | 'anthropic' | 'demo';
export type LlmRequest = { system: string; user: string; maxOutputTokens: number };
export type Usage = { inputTokens: number; outputTokens: number };
export type StreamEvent = { type: 'delta'; text: string } | { type: 'done'; usage: Usage; servedModel?: string };

/** فئات الأعطال التي تحدد قرار التحويل */
export class ProviderError extends Error {
  constructor(public kind: 'timeout' | 'rate_limited' | 'unavailable' | 'bad_request' | 'refused' | 'aborted', message: string) { super(message); }
}

export interface LlmProvider {
  readonly name: ProviderName;
  readonly model: string;
  stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
}

function classify(e: any): ProviderError {
  if (e instanceof ProviderError) return e;
  const status = e?.status as number | undefined;
  const name = e?.constructor?.name ?? '';
  if (name.includes('UserAbort') || e?.name === 'AbortError') return new ProviderError('aborted', 'aborted');
  if (name.includes('Timeout')) return new ProviderError('timeout', 'timeout');
  if (status === 429) return new ProviderError('rate_limited', 'rate limited');
  if (status === 400 || status === 422) return new ProviderError('bad_request', `bad request ${status}`);
  return new ProviderError('unavailable', status ? `http ${status}` : String(e?.message ?? e).slice(0, 120));
}

export class OpenAIProvider implements LlmProvider {
  readonly name = 'openai' as const;
  private client: OpenAI;
  constructor(opts: { apiKey: string; model: string; baseURL?: string; timeoutMs: number }, public readonly model = opts.model) {
    // إعادة المحاولة يديرها الموجّه (مرة تحويل واحدة ضمن المهلة الكلية) — لا نترك SDK يكرر
    this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseURL || undefined, maxRetries: 0, timeout: opts.timeoutMs });
  }
  async *stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    let stream: AsyncIterable<any>;
    try {
      stream = await this.client.responses.create({
        model: this.model,
        instructions: req.system,
        input: req.user,
        max_output_tokens: req.maxOutputTokens,
        store: false,
        text: { format: { type: 'json_schema', name: 'miftah_action', schema: ACTION_JSON_SCHEMA as any, strict: true } },
        stream: true,
      }, { signal });
    } catch (e) { throw classify(e); }
    let usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let model: string | undefined;
    try {
      for await (const ev of stream) {
        if (ev.type === 'response.output_text.delta') yield { type: 'delta', text: ev.delta };
        else if (ev.type === 'response.refusal.delta') throw new ProviderError('refused', 'refused');
        else if (ev.type === 'response.completed' || ev.type === 'response.incomplete') {
          usage = { inputTokens: ev.response?.usage?.input_tokens ?? 0, outputTokens: ev.response?.usage?.output_tokens ?? 0 };
          model = ev.response?.model;
        } else if (ev.type === 'response.failed' || ev.type === 'error') throw new ProviderError('unavailable', 'stream failed');
      }
    } catch (e) { throw classify(e); }
    yield { type: 'done', usage, servedModel: model };
  }
}

export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic' as const;
  private client: Anthropic;
  constructor(private opts: { apiKey: string; model: string; baseURL?: string; timeoutMs: number; effort: 'low' | 'medium' | 'high'; serverFallbacks: boolean }, public readonly model = opts.model) {
    this.client = new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseURL || undefined, maxRetries: 0, timeout: opts.timeoutMs });
  }
  async *stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    // مخرجات منظمة عبر output_config.format؛ التفكير التكيفي هو الافتراضي في Opus 5.5 ونضبط عمقه بـ effort.
    // fallbacks:"default" يعيد الطلب داخل الخادم على نموذج بديل إذا رُفض لأسباب السلامة (يمكن إيقافه من الإعدادات).
    const body: any = {
      model: this.model,
      max_tokens: req.maxOutputTokens,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
      output_config: { effort: this.opts.effort, format: { type: 'json_schema', schema: ACTION_JSON_SCHEMA } },
    };
    let stream: any;
    try {
      stream = this.opts.serverFallbacks
        ? this.client.beta.messages.stream({ ...body, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
        : this.client.messages.stream(body, { signal });
    } catch (e) { throw classify(e); }
    let usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let model: string | undefined;
    let stop: string | null = null;
    try {
      for await (const ev of stream) {
        if (ev.type === 'message_start') { model = ev.message?.model; usage.inputTokens = ev.message?.usage?.input_tokens ?? 0; }
        else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') yield { type: 'delta', text: ev.delta.text };
        else if (ev.type === 'message_delta') { stop = ev.delta?.stop_reason ?? stop; usage.outputTokens = ev.usage?.output_tokens ?? usage.outputTokens; }
      }
    } catch (e) { throw classify(e); }
    if (stop === 'refusal') throw new ProviderError('refused', 'refusal');
    yield { type: 'done', usage, servedModel: model };
  }
}

/**
 * مزوّد تجريبي يحاكي النموذج بقواعد ثابتة (بلا شبكة) — يُستخدم عند غياب المفاتيح في البيئة التجريبية فقط،
 * ويحمل وسم simulated في القياس. يدعم حقن الأعطال لاختبار التحويل.
 */
export type DemoFault = 'none' | 'slow' | 'rate_limited' | 'down' | 'break_mid_stream' | 'invalid_json';
export class DemoProvider implements LlmProvider {
  readonly name = 'demo' as const;
  fault: DemoFault = 'none';
  constructor(public readonly model: string, private respond: (userPrompt: string) => string, private latencyMs = 60) {}
  async *stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const wait = (ms: number) => new Promise<void>((res, rej) => {
      const t = setTimeout(res, ms);
      signal.addEventListener('abort', () => { clearTimeout(t); rej(new ProviderError('aborted', 'aborted')); }, { once: true });
    });
    if (this.fault === 'down') { await wait(5); throw new ProviderError('unavailable', 'http 503'); }
    if (this.fault === 'rate_limited') { await wait(5); throw new ProviderError('rate_limited', 'rate limited'); }
    await wait(this.fault === 'slow' ? 60_000 : this.latencyMs);
    const full = this.fault === 'invalid_json' ? '{"reply":"تمام' : this.respond(req.user);
    const parts = full.match(/[\s\S]{1,24}/g) ?? [];
    for (const [i, p] of parts.entries()) {
      if (this.fault === 'break_mid_stream' && i === Math.floor(parts.length / 2)) throw new ProviderError('unavailable', 'stream interrupted');
      yield { type: 'delta', text: p };
      await wait(8);
    }
    yield { type: 'done', usage: { inputTokens: Math.ceil((req.system.length + req.user.length) / 4), outputTokens: Math.ceil(full.length / 4) } };
  }
}

export { SYSTEM_PROMPT };
