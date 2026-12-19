import pg from 'pg';
import { readFile } from 'node:fs/promises';

export const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL || 'postgres://syncpad:syncpad@localhost:5432/syncpad',
});

export const q = (text, params) => pool.query(text, params);

export async function migrate() {
  const sql = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  await pool.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
  await pool.query(sql);
}

// Role of a user on a document: 'owner' | 'editor' | 'viewer' | null
export async function roleFor(docId, userId) {
  const { rows } = await q(
    `SELECT d.owner_id, d.link_access, p.role
       FROM documents d
       LEFT JOIN permissions p ON p.doc_id = d.id AND p.user_id = $2
      WHERE d.id = $1`,
    [docId, userId]
  );
  if (!rows.length) return null;
  const r = rows[0];
  if (r.owner_id === userId) return 'owner';
  if (r.role === 'editor' || r.link_access === 'edit') return 'editor';
  if (r.role === 'viewer' || r.link_access === 'view') return 'viewer';
  return null;
}
