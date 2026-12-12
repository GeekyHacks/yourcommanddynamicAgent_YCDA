# Migrations and Operations

Safe online schema change, backfills, backups, partitioning, and scaling. PostgreSQL 16+ / MySQL 8.0+ (InnoDB).

## Principles for production migrations

Assume the table has millions of rows and live concurrent traffic. A migration that takes an `ACCESS EXCLUSIVE` lock or rewrites the table in place is an outage.

1. **Forward-only and incremental.** Many small reversible steps beat one big bang. Each deploy should leave the schema usable by both the old and new application code (expand → migrate → contract).
2. **Separate schema change from data change.** Add the structure, backfill data in batches, then enforce constraints — three steps, not one.
3. **Make it online.** Know the lock level and whether the specific DDL rewrites the table *for your engine and version* before you run it.
4. **Test on production-sized data.** A migration that's instant on 1k rows can lock for minutes on 100M.

## The expand/contract (parallel change) pattern

To rename or retype a column without downtime:

1. **Expand:** add the new column (nullable / with a safe default). Deploy app code that writes **both** old and new.
2. **Backfill:** copy old → new in batches (see below).
3. **Migrate reads:** deploy app code that reads from the new column.
4. **Contract:** stop writing the old column; drop it in a later deploy.

Each step is independently deployable and reversible.

## Adding columns and constraints safely

### Postgres
- `ADD COLUMN ... DEFAULT ...` is fast (metadata-only) in modern Postgres for non-volatile defaults — no full rewrite. A volatile default still rewrites; add the column nullable then backfill instead.
- Add constraints in two steps to avoid a long validating lock:
  ```sql
  ALTER TABLE t ADD CONSTRAINT c CHECK (...) NOT VALID;  -- fast, enforced for new rows
  ALTER TABLE t VALIDATE CONSTRAINT c;                   -- scans existing rows without ACCESS EXCLUSIVE
  ```
  Same `NOT VALID`/`VALIDATE` flow for foreign keys.
- Build indexes without locking writes:
  ```sql
  CREATE INDEX CONCURRENTLY idx ON t (col);   -- cannot run inside a transaction block
  ```
  Drop the same way: `DROP INDEX CONCURRENTLY`.
- Set timeouts so a migration fails fast instead of queuing behind/blocking traffic:
  ```sql
  SET lock_timeout = '3s';
  SET statement_timeout = '0';
  ```

### MySQL (InnoDB)
- Prefer online DDL: `ALTER TABLE ... ALGORITHM=INPLACE, LOCK=NONE`. Check the manual for which operations support `INPLACE` vs require `COPY` (a full rebuild) on your version.
- For large tables or operations that force a `COPY`, use a tool that builds a shadow table and swaps it: **`gh-ost`** or **`pt-online-schema-change`**.
- Adding a `FULLTEXT` index, changing a column type, or some PK changes still rebuild the table — schedule and/or use a tool.

## Backfilling data in batches

Never `UPDATE` a whole large table in one statement — it holds locks, bloats MVCC/undo, and can run for hours.

```sql
-- Loop in the application or a script; commit each batch
UPDATE users SET new_col = compute(old_col)
WHERE id BETWEEN $lo AND $hi AND new_col IS NULL;
-- advance $lo/$hi by a few thousand rows; sleep briefly between batches
```

- Keep each batch small (1k–10k rows), commit between batches, throttle to protect replication lag.
- Make the backfill **resumable and idempotent** (the `new_col IS NULL` guard above) so a crash mid-run is harmless.

## Backups and recovery

- **Know your RPO/RTO** (how much data you can lose / how fast you must recover) before choosing a strategy.
- **Logical backups:** `pg_dump`/`pg_restore` (Postgres), `mysqldump`/`mydumper` (MySQL). Portable, slower to restore, good for smaller DBs and migrations.
- **Physical + PITR:** continuous WAL archiving / binlog-based point-in-time recovery for production. Lets you restore to any moment before an incident.
- **Test restores.** An untested backup is a hypothesis, not a backup. Restore to a scratch instance on a schedule.

## Scaling levers (in rough order of reach)

1. **Schema + index + query tuning** — almost always the first and biggest win. See `indexing-and-performance.md`.
2. **Connection pooling** — Postgres connections are expensive; put PgBouncer (or your framework's pooler) in front. Don't open a connection per request.
3. **Read replicas** — offload read traffic; accept replication lag (reads can be slightly stale). Route reporting/analytics off the primary.
4. **Caching** — application or Redis cache for hot, rarely-changing reads. Invalidate carefully.
5. **Partitioning** — split one huge table into partitions by range (time) or list/hash. Postgres declarative partitioning; MySQL native partitioning. Helps prune scans and ages out old data cheaply (drop a partition vs delete millions of rows).
6. **Sharding** — last resort; horizontally split data across nodes by a shard key. Big application complexity (cross-shard joins, rebalancing). Exhaust the above first.

See `references/canonical-sources.md` → *Designing Data-Intensive Applications* for replication, partitioning, and consistency trade-offs at the systems level.

## Migration checklist

- [ ] Each step keeps old and new app code working (expand/contract).
- [ ] Schema change, backfill, and constraint validation are separate steps.
- [ ] DDL lock level and rewrite behavior verified for this engine/version on production-sized data.
- [ ] Postgres: `NOT VALID`+`VALIDATE`, `CREATE INDEX CONCURRENTLY`, `lock_timeout` set. MySQL: online DDL or gh-ost/pt-osc for big tables.
- [ ] Backfills batched, throttled, resumable, idempotent.
- [ ] Backups tested by actual restore; RPO/RTO known.
