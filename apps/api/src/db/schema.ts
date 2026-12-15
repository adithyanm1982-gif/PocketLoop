import type { Db } from './client';

/** Portable DDL (SQLite + PostgreSQL). Money = integer paise; timestamps = UTC ISO-8601 TEXT. */
export const DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    swiggy_ref_hash TEXT NOT NULL,
    verified_at TEXT,
    hostel_block TEXT,
    gate TEXT,
    pool_consent INTEGER NOT NULL DEFAULT 0,
    crew_consent INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS tokens (
    user_id TEXT NOT NULL,
    server_scope TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (user_id, server_scope)
  )`,
  `CREATE TABLE IF NOT EXISTS budgets (
    user_id TEXT NOT NULL,
    week_start TEXT NOT NULL,
    amount_paise INTEGER NOT NULL,
    PRIMARY KEY (user_id, week_start)
  )`,
  `CREATE TABLE IF NOT EXISTS pending_agent_actions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    parameters_json TEXT NOT NULL,
    interpretation_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pending_agent_actions_user_expiry ON pending_agent_actions(user_id, expires_at)`,
  `CREATE TABLE IF NOT EXISTS pools (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL,
    restaurant_id TEXT NOT NULL,
    state TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    deadline TEXT NOT NULL,
    pay_deadline TEXT,
    promised_at TEXT,
    arrived_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_pools_one_open_per_key ON pools(key) WHERE state = 'OPEN'`,
  `CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY,
    pool_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    items_json TEXT NOT NULL,
    quoted_paise INTEGER NOT NULL,
    fallback TEXT NOT NULL,
    state TEXT NOT NULL,
    pickup_code_hash TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    member_id TEXT,
    total_paise INTEGER NOT NULL,
    mode TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS coin_entries (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    kind TEXT NOT NULL,
    ref_key TEXT NOT NULL UNIQUE,
    expires_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS crews (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    invite_code TEXT NOT NULL UNIQUE
  )`,
  `CREATE TABLE IF NOT EXISTS crew_members (
    crew_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (crew_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    crew_id TEXT NOT NULL,
    slot_json TEXT NOT NULL,
    status TEXT NOT NULL,
    swiggy_order_id TEXT,
    simulated INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS redemptions (
    id TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    coins INTEGER NOT NULL,
    state TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tool_log (
    id TEXT PRIMARY KEY,
    correlation_id TEXT NOT NULL,
    server TEXT NOT NULL,
    tool TEXT NOT NULL,
    status TEXT NOT NULL,
    ms INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
];

export const TABLE_NAMES = [
  'users', 'tokens', 'budgets', 'pending_agent_actions', 'pools', 'members', 'orders',
  'coin_entries', 'crews', 'crew_members', 'bookings', 'redemptions', 'tool_log',
] as const;

export async function migrate(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    for (const stmt of DDL) await tx.run(stmt);
  });
  // Outside the transaction: on PostgreSQL a failed statement would abort the whole migration.
  await ensureColumn(db, 'pools', 'notice_sent', 'INTEGER NOT NULL DEFAULT 0');
  // Un-discounted cart total; members.quoted_paise is what will be charged.
  await ensureColumn(db, 'members', 'solo_paise', 'INTEGER');
  // Phase 7: each crew member approves how many of their OWN coins they pledge to the outing.
  await ensureColumn(db, 'crew_members', 'approved_coins', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn(db, 'crew_members', 'approved_at', 'TEXT');
  // Phase 7: FIFO lots (coins + original expires_at) a reservation consumed, so release/settle can restore expiry.
  await ensureColumn(db, 'redemptions', 'lots_json', 'TEXT');
}

/** Idempotent ADD COLUMN; only the "already exists" error is ignored. */
async function ensureColumn(db: Db, table: string, column: string, type: string): Promise<void> {
  try {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  } catch (e) {
    if (!/duplicate column|already exists/i.test((e as Error).message)) throw e;
  }
}
