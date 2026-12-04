/** خادم وهمي يحاكي OpenAI Responses و Anthropic Messages بالبث — لاختبار التحويل والحجب دون شبكة */
import http from 'node:http';

export type Mode = 'ok' | 'slow' | '429' | '500' | 'break' | 'invalid' | 'hang_after_first';
export type Seen = { path: string; body: any; closedEarly: boolean };

export async function startFakeLlm() {
  const state = {
    openai: 'ok' as Mode, anthropic: 'ok' as Mode,
    seen: [] as Seen[],
    /** الرد الذي «يولده» النموذج */
    output: (_provider: 'openai' | 'anthropic', _body: any) => JSON.stringify({ reply: 'تمام، ديزل ٦٠ لتر يوميًا لكل مركبة.', intent: 'policy', policy: { fuelType: 'diesel', value: 60, unit: 'liter', period: 'daily', scope: 'per_vehicle' }, branch: null, targetBranch: null, vehicles: [] }),
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : {};
      const provider = req.url!.includes('/responses') ? 'openai' : 'anthropic';
      const seen: Seen = { path: req.url!, body, closedEarly: false };
      state.seen.push(seen);
      res.on('close', () => { if (!res.writableEnded) seen.closedEarly = true; });
      const mode = state[provider];
      if (mode === '429' || mode === '500') {
        res.writeHead(mode === '429' ? 429 : 500, { 'content-type': 'application/json', 'retry-after': '1' });
        res.end(JSON.stringify(provider === 'openai' ? { error: { message: 'x', type: 'rate_limit' } } : { type: 'error', error: { type: 'rate_limit_error', message: 'x' } }));
        return;
      }
      if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
      if (res.destroyed) return;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const out = mode === 'invalid' ? '{"reply":"تمام", "intent": "policy"' : state.output(provider, body);
      const chunks = out.match(/[\s\S]{1,16}/g)!;
      const ev = (type: string, data: any) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      if (provider === 'openai') {
        ev('response.created', { response: { id: 'resp_1', model: body.model, status: 'in_progress' } });
        for (const [i, c] of chunks.entries()) {
          if (mode === 'break' && i === 3) { res.destroy(); return; }
          if (mode === 'hang_after_first' && i === 1) return; // يبقى معلقًا حتى يُلغى
          ev('response.output_text.delta', { item_id: 'msg_1', output_index: 0, content_index: 0, delta: c, sequence_number: i + 1 });
          await new Promise((r) => setTimeout(r, 2));
        }
        ev('response.completed', { response: { id: 'resp_1', model: body.model, status: 'completed', usage: { input_tokens: 420, output_tokens: 60, total_tokens: 480 } } });
      } else {
        ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 400, output_tokens: 1 } } });
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        for (const [i, c] of chunks.entries()) {
          if (mode === 'break' && i === 3) { res.destroy(); return; }
          if (mode === 'hang_after_first' && i === 1) return;
          ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: c } });
          await new Promise((r) => setTimeout(r, 2));
        }
        ev('content_block_stop', { index: 0 });
        ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 55 } });
        ev('message_stop', {});
      }
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  return { state, port, close: () => new Promise((r) => server.close(r)), base: `http://127.0.0.1:${port}` };
}
