# PostgreSQL Specifics

Best practices and gotchas for PostgreSQL 16+. Source of truth: the official PostgreSQL documentation (Data Definition, Indexes, Performance Tips) and the community "Don't Do This" wiki.

## "Don't Do This" — the canonical gotcha list

From the PostgreSQL wiki's expert-community guidance:

- **Don't use `char(n)`** — it pads with spaces and has no performance advantage. Use `text` or `varchar`.
- **Don't add a length cap to `varchar` reflexively** — `varchar(n)` only makes sense when `n` is a real domain rule. Otherwise use `text`; changing the cap later requires a table-level lock historically.
- **Don't use `timestamp` (without time zone) for real instants** — use `timestamptz`. `timestamptz` doesn't store a zone; it stores a UTC instant and converts on display, which is what you almost always want.
- **Don't use the `money` type** — locale-dependent, fixed low precision. Use `numeric`.
- **Don't use `serial`/`bigserial` for new apps** — use identity columns: `id bigint GENERATED ALWAYS AS IDENTITY`. Identity is SQL-standard and avoids `serial`'s sequence-ownership quirks.
- **Don't use `SQL_ASCII` encoding** — use `UTF8`. `SQL_ASCII` means "no encoding," a future data-corruption incident.
- **Don't use uppercase / quoted mixed-case identifiers** — unquoted identifiers fold to lowercase, so `"User"` and `user` differ. Stick to unquoted `snake_case`.
- **Don't use `BETWEEN` with timestamps** — `BETWEEN` is inclusive on both ends, so `BETWEEN '2026-06-01' AND '2026-06-30'` misses most of June 30. Use `>= start AND < next_start`.
- **Don't use table inheritance for normal modeling** — only for declarative partitioning. Constraints and indexes don't propagate the way you expect.
- **Don't use rules** — use triggers or views instead; rules rewrite queries in confusing ways.

## Types worth knowing

- **`jsonb`** (not `json`) for semi-structured data — binary, indexable with GIN, supports `@>`, `?`, path operators. Use `json` only to preserve exact input text/whitespace/key order.
- **Arrays** — first-class, but don't use them to dodge a junction table for relational data.
- **`uuid`** native type; pair with UUIDv7 generation for time-ordered keys.
- **`inet`/`cidr`** for IP addresses; **range types** (`int4range`, `tstzrange`) for intervals, with exclusion constraints to prevent overlaps:
  ```sql
  EXCLUDE USING gist (room WITH =, during WITH &&)  -- no double-booking a room
  ```
- **`numeric`** for exact decimals; **`text`** for strings; **`timestamptz`** for instants.
- **Generated columns:** `col type GENERATED ALWAYS AS (expr) STORED`.

## Indexing specifics

- Default index is **B-tree**. Reach for:
  - **GIN** — `jsonb`, arrays, full-text `tsvector`.
  - **GiST / SP-GiST** — geometry, ranges, nearest-neighbor, exclusion constraints.
  - **BRIN** — very large, physically-correlated tables (append-only time series); tiny and cheap.
- **Foreign keys are NOT auto-indexed.** Always add an index on FK columns yourself — joins and parent deletes need it.
- **Partial indexes:** `CREATE INDEX ... WHERE deleted_at IS NULL` — smaller and faster for filtered access.
- **Expression indexes:** `CREATE INDEX ON users (lower(email))` to support `WHERE lower(email) = ?`.
- **Covering indexes:** `CREATE INDEX ... (a) INCLUDE (b, c)` for index-only scans.
- **`CREATE INDEX CONCURRENTLY`** to build without blocking writes (can't run inside a transaction block).

## Concurrency / MVCC

- Default isolation: **READ COMMITTED**. `REPEATABLE READ` gives true snapshot isolation; `SERIALIZABLE` uses SSI (retry on `40001`).
- MVCC keeps dead tuples until **`VACUUM`** reclaims them. **Autovacuum** normally handles this, but:
  - High-churn tables can bloat — monitor and tune autovacuum thresholds per table.
  - **Long-running transactions hold back the xmin horizon**, preventing cleanup database-wide. Keep transactions short; watch for idle-in-transaction connections.
- Run `ANALYZE` (autovacuum does) so the planner has fresh statistics; bump `default_statistics_target` for skewed columns.

## Performance toolkit

- **`EXPLAIN (ANALYZE, BUFFERS)`** is the source of truth for plans + real I/O.
- **`pg_stat_statements`** extension — find your slowest/most-frequent queries in production.
- **`pg_stat_user_indexes`** / `pg_stat_user_tables` — spot unused indexes and seq-scan-heavy tables.
- Key memory knobs: `work_mem` (per-sort/hash; raise to avoid disk spills), `shared_buffers`, `effective_cache_size` (tells the planner how much OS cache exists).
- Bulk load with `COPY`, not row-by-row `INSERT`.

## Operational notes

- Use **`lock_timeout`** during migrations so a DDL waiting on a lock fails fast instead of queuing behind it and blocking all traffic.
- Add constraints/FKs with `NOT VALID` then `VALIDATE CONSTRAINT` to avoid long `ACCESS EXCLUSIVE` locks.
- **Connection cost is high** — use a pooler (PgBouncer) rather than connection-per-request.
- **Declarative partitioning** (`PARTITION BY RANGE/LIST/HASH`) for very large tables; drop old partitions instead of mass-deleting.
- Point-in-time recovery via WAL archiving; test restores.

## Checklist

- [ ] `text`/`varchar` (no reflexive cap), `timestamptz`, `numeric` money, identity PKs, `UTF8`, `snake_case`.
- [ ] FK columns explicitly indexed.
- [ ] `jsonb` (not `json`) for semi-structured; GIN where queried.
- [ ] `EXPLAIN (ANALYZE, BUFFERS)` + `pg_stat_statements` drive tuning.
- [ ] Short transactions; autovacuum healthy; no idle-in-transaction leaks.
- [ ] Migrations use `lock_timeout`, `NOT VALID`/`VALIDATE`, `CREATE INDEX CONCURRENTLY`.
- [ ] Connection pooling in front of the database.
