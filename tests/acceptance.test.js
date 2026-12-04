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

async function postQuote({ userId = 'alice', companyId = 'company-alpha', rfqId = 'rfq-new', amountMinor = 1200, key = 'key-one', bodyExtras = {} } = {}) {
  const response = await fetch(`${baseUrl}/api/quotes`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-user-id': userId,
      'idempotency-key': key,
    },
    body: JSON.stringify({ companyId, rfqId, amountMinor, ...bodyExtras }),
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

// Advanced acceptance checks: intentionally exercise real security and
// concurrency edges. Candidates may add their own tests alongside these.

test('a viewer can read a quote belonging to their company', async () => {
  const result = await getQuote(ALPHA_QUOTE, 'company-alpha', 'viewer');
  assert.equal(result.status, 200);
  assert.equal(result.body.id, ALPHA_QUOTE);
  assert.equal(typeof result.body.amountMinor, 'number');
});

test('a known user without membership in selected company gets 403', async () => {
  const result = await getQuote(BETA_QUOTE, 'company-beta', 'alice');
  assert.equal(result.status, 403);
  assert.equal(result.body.id, undefined);
});

test('unknown identity is rejected on both reading and submitting', async () => {
  const read = await getQuote(ALPHA_QUOTE, 'company-alpha', 'unknown-person');
  const write = await postQuote({ userId: 'unknown-person' });
  assert.equal(read.status, 401);
  assert.equal(write.status, 401);
  const count = await pool.query("SELECT used_count FROM quota_accounts WHERE company_id = 'company-alpha'");
  assert.equal(count.rows[0].used_count, 1);
});

test('an authorized member gets 404 for a nonexistent quote in their company', async () => {
  const result = await getQuote('33333333-3333-4333-8333-333333333333', 'company-alpha', 'alice');
  assert.equal(result.status, 404);
});

test('zero is a valid minor-unit amount and returned as a number', async () => {
  const result = await postQuote({ amountMinor: 0, key: 'valid-zero' });
  assert.equal(result.status, 201);
  assert.equal(result.body.amountMinor, 0);
  assert.equal(typeof result.body.amountMinor, 'number');
  const retrieved = await getQuote(result.body.id, 'company-alpha', 'alice');
  assert.equal(retrieved.status, 200);
  assert.equal(retrieved.body.amountMinor, 0);
});

test('invalid types and blank fields are rejected without quota consumption', async () => {
  const invalidCases = [
    { amountMinor: 1.5 },
    { amountMinor: '100' },
    { amountMinor: null },
    { amountMinor: Number.MAX_SAFE_INTEGER + 1 },
    { companyId: '   ' },
    { rfqId: ' \t ' },
    { rfqId: 99 },
  ];
  for (const [i, values] of invalidCases.entries()) {
    const result = await postQuote({ ...values, key: `invalid-${i}` });
    assert.equal(result.status, 400, `invalid case ${i}: ${JSON.stringify(values)}`);
  }
  const count = await pool.query("SELECT used_count FROM quota_accounts WHERE company_id = 'company-alpha'");
  assert.equal(count.rows[0].used_count, 1);
  const quotes = await pool.query("SELECT COUNT(*)::integer AS n FROM quotes WHERE company_id = 'company-alpha'");
  assert.equal(quotes.rows[0].n, 1);
});

test('untrusted body cannot replace header identity or idempotency key', async () => {
  const result = await postQuote({
    key: 'real-header-key',
    bodyExtras: { userId: 'bob', idempotencyKey: 'spoofed-body-key', createdBy: 'bob' },
  });
  assert.equal(result.status, 201);
  const row = await pool.query('SELECT created_by, idempotency_key FROM quotes WHERE id = $1', [result.body.id]);
  assert.equal(row.rows[0].created_by, 'alice');
  assert.equal(row.rows[0].idempotency_key, 'real-header-key');
});

test('same key can be used independently by different companies', async () => {
  const first = await postQuote({ userId: 'charlie', companyId: 'company-alpha', key: 'company-local-key' });
  const second = await postQuote({ userId: 'charlie', companyId: 'company-beta', key: 'company-local-key' });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.id, second.body.id);
  const result = await pool.query('SELECT company_id, used_count FROM quota_accounts ORDER BY company_id');
  assert.deepEqual(result.rows.map(row => row.used_count), [2, 2]);
});

test('another currently authorized submitter can replay an identical company-scoped request', async () => {
  const first = await postQuote({ userId: 'alice', key: 'shared-authorized-key' });
  const replay = await postQuote({ userId: 'charlie', key: 'shared-authorized-key' });
  assert.equal(first.status, 201);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, first.body.id);
  const row = await pool.query("SELECT COUNT(*)::integer AS n FROM quotes WHERE company_id = 'company-alpha'");
  assert.equal(row.rows[0].n, 2);
});

test('a viewer cannot reuse a previously successful submitter idempotency key', async () => {
  const first = await postQuote({ userId: 'alice', key: 'viewer-replay' });
  assert.equal(first.status, 201);
  const replay = await postQuote({ userId: 'viewer', key: 'viewer-replay' });
  assert.equal(replay.status, 403);
  const row = await pool.query("SELECT used_count FROM quota_accounts WHERE company_id = 'company-alpha'");
  assert.equal(row.rows[0].used_count, 2);
});

test('revoked membership takes effect on subsequent read AND replay', async () => {
  const first = await postQuote({ userId: 'alice', key: 'membership-revoked' });
  assert.equal(first.status, 201);
  await pool.query('DELETE FROM company_memberships WHERE user_id = $1 AND company_id = $2', ['alice', 'company-alpha']);
  const read = await getQuote(first.body.id, 'company-alpha', 'alice');
  const replay = await postQuote({ userId: 'alice', key: 'membership-revoked' });
  assert.equal(read.status, 403);
  assert.equal(replay.status, 403);
  const row = await pool.query("SELECT used_count FROM quota_accounts WHERE company_id = 'company-alpha'");
  assert.equal(row.rows[0].used_count, 2);
});

test('eight distinct concurrent submissions cannot overspend one remaining quota unit', async () => {
  const outcomes = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    postQuote({ key: `distinct-race-${i}`, rfqId: `rfq-race-${i}` }),
  ));
  const statuses = outcomes.map(x => x.status);
  assert.equal(statuses.filter(x => x === 201).length, 1, JSON.stringify(statuses));
  assert.equal(statuses.filter(x => x === 409).length, 7, JSON.stringify(statuses));
  const counts = await pool.query(`
    SELECT (SELECT used_count FROM quota_accounts WHERE company_id = 'company-alpha') AS used,
           (SELECT COUNT(*)::integer FROM quotes WHERE company_id = 'company-alpha') AS quotes
  `);
  assert.equal(counts.rows[0].used, 2);
  assert.equal(counts.rows[0].quotes, 2);
});

test('six concurrent identical submissions create only one quote and debit once', async () => {
  const outcomes = await Promise.all(Array.from({ length: 6 }, () =>
    postQuote({ key: 'parallel-duplicate', rfqId: 'rfq-duplicate' }),
  ));
  const statuses = outcomes.map(x => x.status);
  assert.equal(statuses.filter(x => x === 201).length, 1, JSON.stringify(statuses));
  assert.equal(statuses.filter(x => x === 200).length, 5, JSON.stringify(statuses));
  assert.equal(new Set(outcomes.map(x => x.body.id)).size, 1);
  const counts = await pool.query(`
    SELECT (SELECT used_count FROM quota_accounts WHERE company_id = 'company-alpha') AS used,
           (SELECT COUNT(*)::integer FROM quotes WHERE company_id = 'company-alpha') AS quotes
  `);
  assert.equal(counts.rows[0].used, 2);
  assert.equal(counts.rows[0].quotes, 2);
});

test('a database insert failure rolls back any reserved quota', async () => {
  // Deliberately inject a SQL failure AFTER any preceding quota reservation.
  // This tests atomicity; normal validation must not reject this RFQ ID.
  await pool.query(`
    CREATE OR REPLACE FUNCTION challenge_test_reject_insert() RETURNS trigger AS $$
    BEGIN
      IF NEW.rfq_id = 'rfq-force-failure' THEN
        RAISE EXCEPTION 'injected quote insert failure';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `);
  await pool.query(`
    CREATE TRIGGER challenge_test_fail_insert
    BEFORE INSERT ON quotes FOR EACH ROW
    EXECUTE FUNCTION challenge_test_reject_insert()
  `);
  try {
    const result = await postQuote({ key: 'rollback-test-key', rfqId: 'rfq-force-failure' });
    assert.equal(result.status, 500);
    assert.equal(result.body.error, 'INTERNAL_ERROR');
    assert.equal(JSON.stringify(result.body).includes('injected quote insert failure'), false);
    const counts = await pool.query(`
      SELECT (SELECT used_count FROM quota_accounts WHERE company_id = 'company-alpha') AS used,
             (SELECT COUNT(*)::integer FROM quotes WHERE company_id = 'company-alpha') AS quotes
    `);
    assert.equal(counts.rows[0].used, 1);
    assert.equal(counts.rows[0].quotes, 1);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS challenge_test_fail_insert ON quotes');
    await pool.query('DROP FUNCTION IF EXISTS challenge_test_reject_insert()');
  }
});
