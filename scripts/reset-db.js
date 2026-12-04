import { readFile } from 'node:fs/promises';
import { pool } from '../src/db.js';

try {
  const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
  const seed = await readFile(new URL('../db/seed.sql', import.meta.url), 'utf8');
  await pool.query(schema);
  await pool.query(seed);
  console.log('Database schema initialized and fixtures restored.');
} catch (error) {
  console.error('Failed to reset challenge database:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
