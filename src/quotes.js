import { HttpError } from './errors.js';
import { pool } from './db.js';

/**
 * TODO (candidate): Implement tenant-safe retrieval.
 *
 * @param {{userId:string, companyId:string, quoteId:string}} input
 * @returns {Promise<{id:string, companyId:string, rfqId:string, amountMinor:number}>}
 */
export async function getQuote(input) {
  // Use `pool` for database access. Avoid relying on the client to assert ownership.
  void pool;
  void input;
  throw new HttpError(501, 'NOT_IMPLEMENTED', 'Implement getQuote in src/quotes.js');
}

/**
 * TODO (candidate): Implement authorized, quota-safe, idempotent creation.
 *
 * @param {{userId:string, companyId:string, rfqId:string, amountMinor:number, idempotencyKey:string}} input
 * @returns {Promise<{status:number, quote:{id:string, companyId:string, rfqId:string, amountMinor:number}}>}
 */
export async function createQuote(input) {
  void pool;
  void input;
  throw new HttpError(501, 'NOT_IMPLEMENTED', 'Implement createQuote in src/quotes.js');
}
