// The embedder against a local fake HTTP server: batch halving, timeout, API key handling, both providers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { makeEmbedder } from '../src/embedder.js';
import { DEFAULTS, merge } from '../src/config.js';

function fakeServer(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let s = ''; req.on('data', d => s += d);
    req.on('end', () => {
      const body = JSON.parse(s || '{}');
      seen.push({ url: req.url, headers: req.headers, body });
      handler(body, req, res);
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, seen, url: `http://127.0.0.1:${server.address().port}` })));
}
const json = (res, status, obj) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
const vec = t => [t.length, 1];
const cfgFor = (url, embedder = {}) => merge(DEFAULTS, { embedder: { url, dimensions: 2, ...embedder } });

test('embedder: a batch the server rejects is halved until it fits, order preserved', async () => {
  const { server, seen, url } = await fakeServer((b, req, res) =>
    b.input.length > 2 ? json(res, 500, { error: 'context too long' }) : json(res, 200, { embeddings: b.input.map(vec) }));
  try {
    const texts = ['a', 'bb', 'ccc', 'dddd', 'eeeee'];
    const out = await makeEmbedder(cfgFor(url)).documents(texts);
    assert.deepEqual(out, texts.map(t => vec('search_document: ' + t)));
    const sizes = seen.map(s => s.body.input.length);
    assert.equal(sizes[0], 5);                       // tried whole first
    assert.deepEqual(sizes, [5, 2, 3, 1, 2]);                // 5 fails, 2 ok, 3 fails, then 1 and 2 ok
    assert.equal(seen[0].url, '/api/embed');
  } finally { server.close(); }
});

test('embedder: a single text that keeps failing is an error, not a loop', async () => {
  const { server, seen, url } = await fakeServer((b, req, res) => json(res, 500, {}));
  try {
    await assert.rejects(makeEmbedder(cfgFor(url)).documents(['one', 'two', 'three']), /HTTP 500/);
    assert.ok(seen.length <= 7, `too many requests: ${seen.length}`);   // 1 + 2 + 4 at most
  } finally { server.close(); }
});

test('embedder: a server that never answers times out', async () => {
  const { server, url } = await fakeServer(() => {});   // never responds
  try {
    const t0 = Date.now();
    await assert.rejects(makeEmbedder(cfgFor(url)).query('hello', 150), /timeout/);
    assert.ok(Date.now() - t0 < 3000);
  } finally { server.closeAllConnections?.(); server.close(); }
});

test('embedder: openai provider sends the key, sorts by index; a missing key is a clear error', async () => {
  const { server, seen, url } = await fakeServer((b, req, res) =>
    json(res, 200, { data: [...b.input].map((t, i) => ({ index: i, embedding: vec(t) })).reverse() }));
  const VAR = 'QUIETMEM_TEST_EMBEDDER_KEY';
  try {
    const cfg = cfgFor(url, { provider: 'openai', apiKeyEnv: VAR, documentPrefix: '' });
    delete process.env[VAR];
    await assert.rejects(makeEmbedder(cfg).documents(['x']), new RegExp(`${VAR} is not set`));
    assert.equal(seen.length, 0, 'no request without a key');
    process.env[VAR] = 'test-value';
    const out = await makeEmbedder(cfg).documents(['a', 'bb', 'ccc']);
    assert.deepEqual(out, [vec('a'), vec('bb'), vec('ccc')]);
    assert.equal(seen[0].url, '/v1/embeddings');
    assert.equal(seen[0].headers.authorization, 'Bearer test-value');
  } finally { delete process.env[VAR]; server.close(); }
});

test('embedder: unknown provider is refused', async () => {
  await assert.rejects(makeEmbedder(cfgFor('http://127.0.0.1:1', { provider: 'nope' })).query('x'), /unknown provider/);
});
