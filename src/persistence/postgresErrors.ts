/** Drizzle/driver errors may wrap a PostgreSQL SQLSTATE in Error.cause. Match only the named constraint. */
export function isPostgresUniqueConstraint(error: unknown, constraint: string): boolean {
  const visited = new Set<object>();
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth++) {
    if (visited.has(current)) break;
    visited.add(current);
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (candidate.code === "23505" && candidate.constraint === constraint) return true;
    current = candidate.cause;
  }
  return false;
}
