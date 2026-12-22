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
    kind TEXT NOT NULL CHECK (kind IN ('DROP', 'LATE', 'RESERVED', 'USED', 'RELEASED', 'REVERSAL', 'pod_purchase')),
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

/** Phase 2 (Essentials Pod). Booleans are INTEGER 0/1 and timestamps UTC ISO TEXT, like the rest of the schema.
 *  pod_stock_moves is APPEND-ONLY: on_hand = SUM(qty). Never UPDATE/DELETE it. */
export const POD_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS pods (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    gate TEXT NOT NULL,
    shop_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED')),
    shelf_fee_paise INTEGER NOT NULL DEFAULT 150000,
    pick_fee_paise INTEGER NOT NULL DEFAULT 500,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pods_gate_status ON pods(gate, status)`,
  `CREATE TABLE IF NOT EXISTS pod_skus (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    price_paise INTEGER NOT NULL CHECK (price_paise > 0),
    earn_coins INTEGER NOT NULL DEFAULT 1 CHECK (earn_coins IN (0, 1)),
    student_tag TEXT,
    avg_daily_demand INTEGER NOT NULL DEFAULT 10,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS pod_stock_moves (
    id TEXT PRIMARY KEY,
    pod_id TEXT NOT NULL REFERENCES pods(id),
    sku_id TEXT NOT NULL REFERENCES pod_skus(id),
    qty INTEGER NOT NULL CHECK (qty <> 0),
    kind TEXT NOT NULL CHECK (kind IN ('RECEIVE', 'PICK', 'ADJUST', 'AUDIT_ADJUST')),
    ref_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pod_stock_moves_pod_sku ON pod_stock_moves(pod_id, sku_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS pod_orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    pod_id TEXT NOT NULL REFERENCES pods(id),
    pool_id TEXT REFERENCES pools(id),
    total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
    state TEXT NOT NULL CHECK (state IN ('QUOTED', 'PAID', 'PICKING', 'PACKED', 'HANDED_TO_RIDER', 'DELIVERED', 'CANCELLED')),
    pickup_code_hash TEXT,
    picking_at TEXT,
    packed_at TEXT,
    delivered_at TEXT,
    cancelled_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pod_orders_user_state ON pod_orders(user_id, state)`,
  `CREATE INDEX IF NOT EXISTS idx_pod_orders_pool ON pod_orders(pool_id)`,
  `CREATE INDEX IF NOT EXISTS idx_pod_orders_pod_state ON pod_orders(pod_id, state)`,
  `CREATE TABLE IF NOT EXISTS pod_order_items (
    order_id TEXT NOT NULL REFERENCES pod_orders(id),
    sku_id TEXT NOT NULL REFERENCES pod_skus(id),
    qty INTEGER NOT NULL CHECK (qty > 0),
    price_paise INTEGER NOT NULL CHECK (price_paise >= 0),
    PRIMARY KEY (order_id, sku_id)
  )`,
  /** Phase 7A: one row per accepted shop item scan (unit_no 1..qty). Deliberately NOT in POD_TABLE_NAMES (that list is length-asserted). */
  `CREATE TABLE IF NOT EXISTS pod_order_scans (
    order_id TEXT NOT NULL REFERENCES pod_orders(id),
    sku_id TEXT NOT NULL,
    unit_no INTEGER NOT NULL CHECK (unit_no > 0),
    scanned_at TEXT NOT NULL,
    PRIMARY KEY (order_id, sku_id, unit_no),
    FOREIGN KEY (order_id, sku_id) REFERENCES pod_order_items(order_id, sku_id)
  )`,
  `CREATE TABLE IF NOT EXISTS pod_audits (
    id TEXT PRIMARY KEY,
    pod_id TEXT NOT NULL REFERENCES pods(id),
    counted_json TEXT NOT NULL,
    expected_json TEXT NOT NULL,
    variance_pct DOUBLE PRECISION NOT NULL,
    flagged INTEGER NOT NULL DEFAULT 0 CHECK (flagged IN (0, 1)),
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pod_audits_pod_created ON pod_audits(pod_id, created_at)`,
  /** Phase 4: in-app coin-expiry nudges. coin_entry_id is a plain reference (no FK) so the legacy coin_entries rebuild in migrate() stays safe. */
  `CREATE TABLE IF NOT EXISTS coin_expiry_notices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    coin_entry_id TEXT NOT NULL,
    window_days INTEGER NOT NULL CHECK (window_days IN (7, 2)),
    coins_expiring INTEGER NOT NULL CHECK (coins_expiring > 0),
    expires_at TEXT NOT NULL,
    notice_text TEXT NOT NULL,
    dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1)),
    created_at TEXT NOT NULL,
    UNIQUE (coin_entry_id, window_days)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_coin_expiry_notices_user ON coin_expiry_notices(user_id, dismissed, expires_at)`,
  /** Phase 14B: one row per quote blocked by INSUFFICIENT_STOCK (feeds live stockoutRate). Plain refs, no FKs; NOT in TABLE_NAMES / POD_TABLE_NAMES. */
  `CREATE TABLE IF NOT EXISTS pod_quote_rejections (
    id TEXT PRIMARY KEY,
    pod_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pod_quote_rejections_pod ON pod_quote_rejections(pod_id, created_at)`,
];

export const TABLE_NAMES = [
  'users', 'tokens', 'budgets', 'pending_agent_actions', 'pools', 'members', 'orders',
  'coin_entries', 'crews', 'crew_members', 'bookings', 'redemptions', 'tool_log',
] as const;

/** Kept separate: existing tests/selftests assert TABLE_NAMES.length === 13. */
export const POD_TABLE_NAMES = ['pods', 'pod_skus', 'pod_stock_moves', 'pod_orders', 'pod_order_items', 'pod_audits'] as const;

export async function migrate(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    for (const stmt of DDL) await tx.run(stmt);
    for (const stmt of POD_DDL) await tx.run(stmt); // after pools (pod_orders.pool_id FK)
  });
  // Outside the transaction: on PostgreSQL a failed statement would abort the whole migration.
  // Phase 2: databases created before 'pod_purchase' have no CHECK on coin_entries.kind.
  await ensureCoinKindCheck(db);
  await ensureColumn(db, 'pools', 'notice_sent', 'INTEGER NOT NULL DEFAULT 0');
  // Un-discounted cart total; members.quoted_paise is what will be charged.
  await ensureColumn(db, 'members', 'solo_paise', 'INTEGER');
  // Phase 19 (P0_2): pools are keyed by restaurant CLUSTER, so each member carries the restaurant they actually ordered from
  // (NULL on legacy rows = the pool's restaurant_id), and the pool records its cluster (NULL on legacy rows).
  await ensureColumn(db, 'members', 'restaurant_id', 'TEXT');
  await ensureColumn(db, 'pools', 'cluster_id', 'TEXT');
  // Phase 7: each crew member approves how many of their OWN coins they pledge to the outing.
  await ensureColumn(db, 'crew_members', 'approved_coins', 'INTEGER NOT NULL DEFAULT 0');
  // Phase 21: a refunded pod order stays DELIVERED but no longer counts as spend.
  await ensureColumn(db, 'pod_orders', 'refunded_at', 'TEXT');
  await ensureColumn(db, 'crew_members', 'approved_at', 'TEXT');
  // Phase 7: FIFO lots (coins + original expires_at) a reservation consumed, so release/settle can restore expiry.
  await ensureColumn(db, 'redemptions', 'lots_json', 'TEXT');
}

const COIN_KINDS_SQL = "'DROP', 'LATE', 'RESERVED', 'USED', 'RELEASED', 'REVERSAL', 'pod_purchase'";

/** Adds the coin_entries.kind CHECK (incl. 'pod_purchase') to older databases; no-op when already present.
 *  SQLite cannot ALTER a CHECK, so the table is rebuilt inside one transaction (no FKs reference coin_entries).
 *  PostgreSQL adds a named constraint (fails if a legacy row has an unknown kind, which is the intended safety net). */
async function ensureCoinKindCheck(db: Db): Promise<void> {
  if (db.driver === 'pg') {
    const has = await db.query(
      "SELECT 1 FROM pg_constraint WHERE conrelid = 'coin_entries'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%pod_purchase%'",
    );
    if (has.length === 0) await db.exec(`ALTER TABLE coin_entries ADD CONSTRAINT coin_entries_kind_chk CHECK (kind IN (${COIN_KINDS_SQL}))`);
    return;
  }
  const row = (await db.query<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'coin_entries'"))[0];
  if (!row || row.sql.includes('pod_purchase')) return;
  await db.transaction(async (tx) => {
    await tx.run('DROP TABLE IF EXISTS coin_entries_new');
    await tx.run(`CREATE TABLE coin_entries_new (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, amount INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN (${COIN_KINDS_SQL})),
      ref_key TEXT NOT NULL UNIQUE, expires_at TEXT, created_at TEXT NOT NULL)`);
    await tx.run('INSERT INTO coin_entries_new (id, user_id, amount, kind, ref_key, expires_at, created_at) SELECT id, user_id, amount, kind, ref_key, expires_at, created_at FROM coin_entries');
    await tx.run('DROP TABLE coin_entries');
    await tx.run('ALTER TABLE coin_entries_new RENAME TO coin_entries');
  });
}

/** Idempotent ADD COLUMN; only the "already exists" error is ignored. */
async function ensureColumn(db: Db, table: string, column: string, type: string): Promise<void> {
  try {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  } catch (e) {
    if (!/duplicate column|already exists/i.test((e as Error).message)) throw e;
  }
}
