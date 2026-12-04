import { createServer } from 'node:http';
import { getQuote, createQuote } from './quotes.js';
import { HttpError } from './errors.js';

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function requiredHeader(req, headerName) {
  const value = req.headers[headerName];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(headerName === 'x-user-id' ? 401 : 400,
      'MISSING_HEADER', `Missing required header: ${headerName}`);
  }
  return value.trim();
}

async function readJsonBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk.toString('utf8');
    if (Buffer.byteLength(body) > 16_384) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 16 KiB');
    }
  }
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected an object');
    }
    return parsed;
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Expected a JSON object');
  }
}

export function createApp() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { status: 'ok' });
      }

      const quoteMatch = /^\/api\/quotes\/([0-9a-f-]{36})$/i.exec(url.pathname);
      if (req.method === 'GET' && quoteMatch) {
        const userId = requiredHeader(req, 'x-user-id');
        const companyId = url.searchParams.get('companyId');
        if (!companyId) throw new HttpError(400, 'MISSING_COMPANY', 'companyId is required');
        const quote = await getQuote({ userId, companyId, quoteId: quoteMatch[1] });
        return sendJson(res, 200, quote);
      }

      if (req.method === 'POST' && url.pathname === '/api/quotes') {
        const userId = requiredHeader(req, 'x-user-id');
        const idempotencyKey = requiredHeader(req, 'idempotency-key');
        const body = await readJsonBody(req);
        // Untrusted JSON must never override trusted request identity headers.
        // Request field validation and company authorization belong to candidate code.
        const result = await createQuote({ ...body, userId, idempotencyKey });
        return sendJson(res, result.status, result.quote);
      }

      return sendJson(res, 404, { error: 'NOT_FOUND', message: 'Route not found' });
    } catch (error) {
      if (error instanceof HttpError) {
        return sendJson(res, error.status, { error: error.code, message: error.message });
      }
      // Do not leak SQL errors or stack traces to API consumers.
      console.error('Unhandled request error:', error);
      return sendJson(res, 500, { error: 'INTERNAL_ERROR', message: 'Internal server error' });
    }
  });
}
