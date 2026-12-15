/**
 * Dual-driver DB client.
 *  - postgres:// | postgresql://  -> pg
 *  - sqlite:<path>                -> better-sqlite3 (zero setup)
 * SQL is written with `?` placeholders; the pg driver rewrites them to $1..$n.
 */
export type SqlParam = string | number | null;
export type Row = Record<string, unknown>;

export interface Queryable {
  /** Run a SELECT (or RETURNING) and return rows. */
  query<T extends Row = Row>(sql: string, params?: SqlParam[]): Promise<T[]>;
  /** Run INSERT/UPDATE/DELETE and return affected row count. */
  run(sql: string, params?: SqlParam[]): Promise<{ changes: number }>;
}

export interface Db extends Queryable {
  readonly driver: 'pg' | 'sqlite';
  /** Execute raw multi-statement-safe DDL (single statement per call for pg). */
  exec(sql: string): Promise<void>;
  /** Run fn inside a transaction; commits on resolve, rolls back on throw. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const toPg = (sql: string): string => {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
};

export function detectDriver(url: string): 'pg' | 'sqlite' {
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) return 'pg';
  if (url.startsWith('sqlite:')) return 'sqlite';
  throw new Error(`Unsupported DATABASE_URL "${url}". Use postgres://, postgresql:// or sqlite:<path>`);
}

async function createSqlite(url: string): Promise<Db> {
  const { default: Database } = await import('better-sqlite3');
  const file = url.slice('sqlite:'.length) || ':memory:';
  const conn = new Database(file);
  conn.pragma('journal_mode = WAL');
  conn.pragma('foreign_keys = ON');

  // Serialise transactions on the single connection.
  let chain: Promise<unknown> = Promise.resolve();

  const q: Queryable = {
    async query<T extends Row = Row>(sql: string, params: SqlParam[] = []) {
      return conn.prepare(sql).all(...params) as T[];
    },
    async run(sql, params = []) {
      const r = conn.prepare(sql).run(...params);
      return { changes: r.changes };
    },
  };

  return {
    driver: 'sqlite',
    ...q,
    async exec(sql) {
      conn.exec(sql);
    },
    transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const run = async (): Promise<T> => {
        conn.exec('BEGIN IMMEDIATE'); // take the write lock up front
        try {
          const out = await fn(q);
          conn.exec('COMMIT');
          return out;
        } catch (e) {
          conn.exec('ROLLBACK');
          throw e;
        }
      };
      const next = chain.then(run, run);
      chain = next.catch(() => undefined);
      return next;
    },
    async close() {
      conn.close();
    },
  };
}

async function createPg(url: string): Promise<Db> {
  const pgMod = await import('pg');
  const Pool = pgMod.default?.Pool ?? pgMod.Pool;
  const pool = new Pool({ connectionString: url });
  // An idle client erroring (e.g. server restart) must not crash the process with an unhandled 'error' event.
  pool.on('error', (e: Error) => console.error('pg pool error:', e.message));

  const wrap = (c: { query: (t: string, p?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }> }): Queryable => ({
    async query<T extends Row = Row>(sql: string, params: SqlParam[] = []) {
      const r = await c.query(toPg(sql), params);
      return r.rows as T[];
    },
    async run(sql, params = []) {
      const r = await c.query(toPg(sql), params);
      return { changes: r.rowCount ?? 0 };
    },
  });

  return {
    driver: 'pg',
    ...wrap(pool),
    async exec(sql) {
      await pool.query(sql);
    },
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(wrap(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

export async function createDb(url: string = process.env.DATABASE_URL ?? 'sqlite:./pocketloop.db'): Promise<Db> {
  return detectDriver(url) === 'pg' ? createPg(url) : createSqlite(url);
}

let shared: Promise<Db> | undefined;
/** Process-wide singleton used by app code (e.g. deleteUserAccount). */
export function getDb(): Promise<Db> {
  shared ??= createDb();
  return shared;
}
