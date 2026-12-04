import pg from 'pg';

// The database is the source of truth for quotas and quotes.
// This assessment intentionally uses plain SQL instead of an ORM.
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://challenge:challenge@localhost:5432/challenge',
});
