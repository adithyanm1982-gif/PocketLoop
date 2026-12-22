/** Business-rule failure; routes turn it into `{ error: code, ...extra }` with `status`. */
export class PoolError extends Error {
  constructor(readonly code: string, readonly status = 409, readonly extra: Record<string, unknown> = {}) {
    super(code);
    this.name = 'PoolError';
  }
}
