import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';

const ALPHA_QUOTE = '11111111-1111-4111-8111-111111111111';
const BETA_QUOTE = '22222222-2222-4222-8222-222222222222';
let server;
let baseUrl;

before(async () => {
  const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
  await pool.query(schema);
  server = createApp();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  const seed = await readFile(new URL('../db/seed.sql', import.meta.url), 'utf8');
  await pool.query(seed);
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await pool.end();
});

async function getQuote(id, companyId, userId) {
  const response = await fetch(`${baseUrl}/api/quotes/${id}?companyId=${companyId}`, {
    headers: userId ? { 'x-user-id': userId } : {},
  });
  return { status: response.status, body: await response.json() };
}

async function postQuote({ userId = 'alice', companyId = 'company-alpha', rfqId = 'rfq-new', amountMinor = 1200, key = 'key-one' } = {}) {
  const response = await fetch(`${baseUrl}/api/quotes`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-user-id': userId,
      'idempotency-key': key,
    },
    body: JSON.stringify({ companyId, rfqId, amountMinor }),
  });
  return { status: response.status, body: await response.json() };
}

test('a company member can retrieve their own company quote', async () => {
  const result = await getQuote(ALPHA_QUOTE, 'company-alpha', 'alice');
  assert.equal(result.status, 200);
  assert.equal(result.body.id, ALPHA_QUOTE);
  assert.equal(result.body.companyId, 'company-alpha');
});

test('a user cannot retrieve another company quote', async () => {
  const result = await getQuote(BETA_QUOTE, 'company-alpha', 'alice');
  assert.equal(result.status, 404);
});

test('company context matters for a user who belongs to both companies', async () => {
  const denied = await getQuote(ALPHA_QUOTE, 'company-beta', 'charlie');
  const allowed = await getQuote(ALPHA_QUOTE, 'company-alpha', 'charlie');
  assert.equal(denied.status, 404);
  assert.equal(allowed.status, 200);
});

test('anonymous access is rejected', async () => {
  const result = await getQuote(ALPHA_QUOTE, 'company-alpha', null);
  assert.equal(result.status, 401);
});

test('a submitter creates a quote and consumes exactly one quota unit', async () => {
  const result = await postQuote();
  assert.equal(result.status, 201);
  assert.equal(result.body.companyId, 'company-alpha');
  assert.equal(result.body.rfqId, 'rfq-new');
  const count = await pool.query('SELECT used_count FROM quota_accounts WHERE company_id = $1', ['company-alpha']);
  assert.equal(count.rows[0].used_count, 2);
});

test('a user cannot submit on behalf of an unrelated company', async () => {
  const result = await postQuote({ userId: 'bob', companyId: 'company-alpha' });
  assert.equal(result.status, 403);
});

test('a viewer cannot submit quotes', async () => {
  const result = await postQuote({ userId: 'viewer' });
  assert.equal(result.status, 403);
});

test('two distinct concurrent submissions compete for the last quota unit', async () => {
  const [a, b] = await Promise.all([
    postQuote({ key: 'parallel-1', rfqId: 'rfq-one' }),
    postQuote({ key: 'parallel-2', rfqId: 'rfq-two' }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const counts = await pool.query(`
    SELECT (SELECT used_count FROM quota_accounts WHERE company_id = 'company-alpha') AS used,
           (SELECT COUNT(*)::integer FROM quotes WHERE company_id = 'company-alpha') AS quotes
  `);
  assert.equal(counts.rows[0].used, 2);
  assert.equal(counts.rows[0].quotes, 2);
});

test('retrying the same submission does not create another quote or consume quota', async () => {
  const first = await postQuote({ key: 'retry-001' });
  const second = await postQuote({ key: 'retry-001' });
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(second.body.id, first.body.id);
  const count = await pool.query('SELECT used_count FROM quota_accounts WHERE company_id = $1', ['company-alpha']);
  assert.equal(count.rows[0].used_count, 2);
});

test('reusing an idempotency key with a different payload is rejected', async () => {
  const first = await postQuote({ key: 'collision-001', amountMinor: 1200 });
  const second = await postQuote({ key: 'collision-001', amountMinor: 1300 });
  assert.equal(first.status, 201);
  assert.equal(second.status, 409);
});

test('a second different submission fails after quota is exhausted', async () => {
  const first = await postQuote({ key: 'first' });
  const second = await postQuote({ key: 'second', rfqId: 'rfq-other' });
  assert.equal(first.status, 201);
  assert.equal(second.status, 409);
});

test('invalid quote payload is rejected without consuming quota', async () => {
  const result = await postQuote({ amountMinor: -100 });
  assert.equal(result.status, 400);
  const count = await pool.query('SELECT used_count FROM quota_accounts WHERE company_id = $1', ['company-alpha']);
  assert.equal(count.rows[0].used_count, 1);
});
