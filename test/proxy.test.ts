import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { startProxy, type RunningProxy } from '../src/proxy/server';

async function fake(status: number): Promise<{ server: Server; url: string }> { const server = createServer((_q, r) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(JSON.stringify({ choices: [{ message: { content: 'fallback' } }] })); }); const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as any).port))); return { server, url: `http://127.0.0.1:${port}/v1` }; }
describe('proxy failover', () => { let proxy: RunningProxy | undefined; const servers: Server[] = []; afterEach(async () => { await proxy?.close(); await Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r())))); }); it('falls back after a primary 500', async () => { const primary = await fake(500), fallback = await fake(200); servers.push(primary.server, fallback.server); proxy = await startProxy({ upstreams: [{ name: 'primary', baseUrl: primary.url, apiKey: 'x', model: 'a' }, { name: 'fallback', baseUrl: fallback.url, apiKey: 'x', model: 'b' }] }); const response = await fetch(`${proxy.url}/chat/completions`, { method: 'POST', body: JSON.stringify({ model: 'ignored', messages: [] }) }); expect(response.ok).toBe(true); expect(await response.text()).toContain('fallback'); }); it('removes reasoning fields only from assistant messages', async () => {
  let forwardedBody: any;
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    forwardedBody = JSON.parse(Buffer.concat(chunks).toString());
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
  });
  const port = await new Promise<number>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve((upstream.address() as any).port)));
  servers.push(upstream);
  proxy = await startProxy({ upstreams: [{ name: 'upstream', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'x', model: 'test-model' }] });
  const toolCalls = [{ id: 'call-1', type: 'function', function: { name: 'repo_map', arguments: '{}' } }];
  const response = await fetch(`${proxy.url}/chat/completions`, {
    method: 'POST',
    body: JSON.stringify({
      model: 'ignored',
      messages: [
        { role: 'system', reasoning_content: 'keep-system', reasoning: 'keep-system-too' },
        { role: 'assistant', content: 'answer', reasoning_content: 'drop', reasoning: 'drop-too', tool_calls: toolCalls },
        { role: 'user', reasoning_content: 'keep-user' }
      ]
    })
  });
  expect(response.ok).toBe(true);
  expect(forwardedBody.messages[0]).toEqual({ role: 'system', reasoning_content: 'keep-system', reasoning: 'keep-system-too' });
  expect(forwardedBody.messages[1]).toEqual({ role: 'assistant', content: 'answer', tool_calls: toolCalls });
  expect(forwardedBody.messages[2]).toEqual({ role: 'user', reasoning_content: 'keep-user' });
}); it('adds the Google thought signature sentinel only for Google upstreams', async () => {
  let googleBody: any;
  const googleUpstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    googleBody = JSON.parse(Buffer.concat(chunks).toString());
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'google' } }] }));
  });
  const googlePort = await new Promise<number>((resolve) => googleUpstream.listen(0, '127.0.0.1', () => resolve((googleUpstream.address() as any).port)));
  servers.push(googleUpstream);
  proxy = await startProxy({ upstreams: [{ name: 'google', baseUrl: `http://127.0.0.1:${googlePort}/generativelanguage.googleapis.com/v1`, apiKey: 'x', model: 'gemini' }] });
  const googleToolCalls = [
    { id: 'call-1', type: 'function', function: { name: 'repo_map', arguments: '{}' } },
    { id: 'call-2', type: 'function', function: { name: 'search', arguments: '{"query":"x"}' } }
  ];
  let response = await fetch(`${proxy.url}/chat/completions`, {
    method: 'POST',
    body: JSON.stringify({ model: 'ignored', messages: [{ role: 'assistant', content: 'answer', tool_calls: googleToolCalls }] })
  });
  expect(response.ok).toBe(true);
  expect(googleBody.messages[0].tool_calls[0].extra_content).toEqual({ google: { thought_signature: 'skip_thought_signature_validator' } });
  expect(googleBody.messages[0].tool_calls[1]).toEqual(googleToolCalls[1]);

  await proxy.close();
  let nonGoogleBody: any;
  const nonGoogleUpstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    nonGoogleBody = JSON.parse(Buffer.concat(chunks).toString());
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'other' } }] }));
  });
  const nonGooglePort = await new Promise<number>((resolve) => nonGoogleUpstream.listen(0, '127.0.0.1', () => resolve((nonGoogleUpstream.address() as any).port)));
  servers.push(nonGoogleUpstream);
  proxy = await startProxy({ upstreams: [{ name: 'other', baseUrl: `http://127.0.0.1:${nonGooglePort}/v1`, apiKey: 'x', model: 'other-model' }] });
  const originalToolCalls = [
    { id: 'call-1', type: 'function', function: { name: 'repo_map', arguments: '{}' } },
    { id: 'call-2', type: 'function', function: { name: 'search', arguments: '{"query":"x"}' } }
  ];
  response = await fetch(`${proxy.url}/chat/completions`, {
    method: 'POST',
    body: JSON.stringify({ model: 'ignored', messages: [{ role: 'assistant', content: 'answer', tool_calls: originalToolCalls }] })
  });
  expect(response.ok).toBe(true);
  expect(nonGoogleBody.messages[0].tool_calls).toEqual(originalToolCalls);
}); });
