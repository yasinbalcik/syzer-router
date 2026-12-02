import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/manager.mjs';
import { createServer } from '../src/gateway.mjs';
import { checkNetwork, lanAddresses, networkView, shareConnection } from '../src/network.mjs';
import { Store } from '../src/storage.mjs';

test('LAN permission uses socket address and validates Host/Origin even when LAN is enabled', () => {
  const req = (ip, host = '127.0.0.1:20138', origin) => ({ socket: { remoteAddress: ip }, headers: { host, ...(origin ? { origin } : {}) } });
  assert.throws(() => checkNetwork(req('192.168.1.50'), 20138, false), /erişimi kapalı/);
  assert.throws(() => checkNetwork(req('::ffff:192.168.1.50'), 20138, false), /erişimi kapalı/);
  assert.doesNotThrow(() => checkNetwork(req('::ffff:127.0.0.1'), 20138, false));
  assert.throws(() => checkNetwork(req('127.0.0.1', 'evil.example:20138'), 20138, true), /Host/);
  assert.throws(() => checkNetwork(req('127.0.0.1', '127.0.0.1:20138', 'https://evil.example'), 20138, true), /kaynak/);
  assert.deepEqual(lanAddresses({ wifi: [{ family: 'IPv4', internal: false, address: '192.168.1.2' }], lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }] }), ['192.168.1.2']);
});

test('physical private LAN is preferred over Hamachi and VPN addresses stay labeled and available', () => {
  const ipv4 = address => ({ address, family: 'IPv4', internal: false });
  const interfaces = { Hamachi: [ipv4('25.0.0.10')], Ethernet: [ipv4('192.168.1.2')], WireGuard: [ipv4('10.1.2.3')], LinkLocal: [ipv4('169.254.1.1')] };
  assert.deepEqual(lanAddresses(interfaces), ['192.168.1.2', '25.0.0.10', '10.1.2.3']);
  const network = networkView(20138, interfaces);
  assert.equal(network.urls[0], 'http://192.168.1.2:20138');
  assert.equal(network.addresses[0].label, 'Yerel ağ · Ethernet');
  assert.equal(network.addresses[1].kind, 'vpn');
  assert.equal(network.addresses[1].label, 'Sanal ağ / VPN · Hamachi');
});

test('real HTTP web management, scoped sharing, model streaming and live LAN disable', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'syzer-web-'));
  const upstream = http.createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    assert.equal(req.headers.authorization, 'Bearer provider-secret');
    let body = ''; for await (const chunk of req) body += chunk;
    assert.equal(JSON.parse(body).model, 'test-model');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Merhaba ağ' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const ctx = await createApp({ dir }), server = createServer(ctx);
  await new Promise(r => server.listen(0, '0.0.0.0', r));
  t.after(async () => { server.closeAllConnections(); upstream.closeAllConnections(); await Promise.all([new Promise(r => server.close(r)), new Promise(r => upstream.close(r))]); await rm(dir, { recursive: true, force: true }); });
  const port = server.address().port, base = `http://127.0.0.1:${port}`, { webKey, gatewayKey } = ctx.store.get();
  const rpc = (method, args = [], key = webKey, headers = {}) => fetch(`${base}/api/manage`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ method, args }) });
  let r = await fetch(base); assert.equal(r.status, 200); assert.match(await r.text(), /bridge.js/);
  assert.equal((await fetch(`${base}/src/storage.mjs`)).status, 404);
  assert.equal((await rpc('state', [], '')).status, 401);
  assert.equal((await rpc('state', [], gatewayKey)).status, 401);
  assert.equal((await rpc('state', [], webKey, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await rpc('constructor')).status, 400);
  assert.equal((await rpc('launchCli', ['missing'])).status, 400);
  r = await rpc('state'); const initial = (await r.json()).data;
  assert.equal(initial.port, port); assert.ok(initial.network.localUrl);
  await ctx.manager.addProvider({ template: 'custom-openai', name: 'Web test', type: 'openai', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1` });
  const pid = ctx.store.get().providers[0].id;
  await ctx.manager.addKey(pid, { apiKey: 'provider-secret', label: 'Test' });
  const id = await ctx.manager.addConnection({ name: 'shared', defaultModel: `${pid}/test-model` });
  await ctx.manager.addConnection({ name: 'private', defaultModel: `${pid}/test-model` });
  r = await rpc('shareConnection', [id]); const share = (await r.json()).data;
  assert.ok(share.localUrl.includes('#key=')); assert.notEqual(share.apiKey, gatewayKey); assert.notEqual(share.apiKey, webKey);
  const again = await shareConnection(ctx.manager, id, port); assert.equal(again.apiKey, share.apiKey);
  const localGateway = share.gateways.find(g => g.origin === base);
  assert.equal(localGateway.profiles.openai.baseUrl, `${base}/c/shared/v1`);
  assert.equal(localGateway.profiles.anthropic.baseUrl, `${base}/c/shared`);
  assert.equal(localGateway.profiles.gemini.baseUrl, `${base}/c/shared/v1beta`);
  // Submit exactly the exported requests, proving their URLs, auth and bodies work.
  for (const [protocol, profile] of Object.entries(localGateway.profiles)) {
    for (const request of profile.requests) {
      const response = await fetch(request.url, { method: request.method, headers: request.headers, body: JSON.stringify(request.body) });
      if (protocol === 'gemini') {
        assert.equal(response.status, 400, 'the Gemini endpoint requires a Google-backed target');
        assert.equal((await response.json()).error.status, 'INVALID_ARGUMENT');
        continue;
      }
      assert.equal(response.status, 200, request.name);
      const data = await response.json();
      if (protocol === 'anthropic') { assert.equal(data.type, 'message'); assert.equal(data.content[0].text, 'Merhaba ağ'); }
      else if (request.name === 'Chat Completions') assert.equal(data.choices[0].message.content, 'Merhaba ağ');
      else { assert.equal(data.object, 'response'); assert.ok(JSON.stringify(data.output).includes('Merhaba ağ')); }
    }
  }
  assert.equal((await rpc('state', [], share.apiKey)).status, 401);
  r = await fetch(`${base}/chat/shared`); assert.equal(r.status, 200); assert.ok(r.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  const headers = { authorization: `Bearer ${share.apiKey}`, 'content-type': 'application/json' };
  assert.equal((await fetch(`${base}/c/private/v1/models`, { headers })).status, 401);
  assert.equal((await fetch(`${base}/c/shared/v1/models`, { headers: { authorization: `Bearer ${webKey}` } })).status, 401);
  r = await fetch(`${base}/c/shared/v1/chat/completions`, { method: 'POST', headers, body: JSON.stringify({ model: `${pid}/test-model`, stream: true, messages: [{ role: 'user', content: 'Merhaba' }] }) });
  assert.equal(r.status, 200); assert.match(await r.text(), /Merhaba ağ/);
  r = await rpc('state'); assert.ok(!(await r.text()).includes('provider-secret'));
  const loaded = new Store(dir); await loaded.load(); assert.equal(loaded.get().webKey, webKey);
  const ip = lanAddresses()[0];
  if (ip) {
    const lanUrl = `http://${ip}:${port}`;
    assert.equal((await fetch(lanUrl)).status, 403);
    await ctx.manager.setAllowLan(true);
    assert.equal((await fetch(lanUrl)).status, 200);
    assert.equal((await fetch(`${lanUrl}/c/shared/v1/models`, { headers })).status, 200);
    const lanGateway = share.gateways.find(g => g.origin === lanUrl);
    for (const protocol of ['openai', 'anthropic']) {
      const request = lanGateway.profiles[protocol].requests[0];
      const response = await fetch(request.url, { method: request.method, headers: request.headers, body: JSON.stringify(request.body) });
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(protocol === 'openai' ? data.choices[0].message.content : data.content[0].text, 'Merhaba ağ');
    }
    await ctx.manager.setAllowLan(false);
    assert.equal((await fetch(`${lanUrl}/c/shared/v1/models`, { headers })).status, 403);
  } else t.diagnostic('No LAN interface; socket authorization tested separately.');
});
