# MySQL Specifics

Best practices and gotchas for MySQL 8.0+ with the **InnoDB** storage engine. Source of truth: the official MySQL Reference Manual (Optimization; InnoDB; InnoDB Locking and Transaction Model).

## Use InnoDB

InnoDB is the default and the right choice: it's transactional (ACID), does row-level locking, supports foreign keys, and crash-recovers. **Don't use MyISAM** for application data — no transactions, no FKs, table-level locking, and corruption risk. If you see `ENGINE=MyISAM`, that's a red flag.

## The clustered index (this shapes everything)

In InnoDB the table **is** the primary-key B-tree (a clustered index). Consequences:

- Rows are physically ordered by the PK. Range scans on the PK are very fast.
- **Every secondary index stores the PK value** as its row pointer. So a large PK inflates *every* secondary index.
- **Keep the PK small and monotonic.** A `BIGINT AUTO_INCREMENT` is ideal. A **random UUIDv4 PK is harmful** — random inserts scatter writes across the clustered index (page splits, fragmentation) and bloat every secondary index. If you need UUIDs, use **UUIDv7** (time-ordered) and store as `BINARY(16)`, or keep an `AUTO_INCREMENT` PK and a separate unique UUID column.
- If you don't declare a PK, InnoDB picks a unique-not-null index or invents a hidden 6-byte rowid — declare one explicitly.

## Foreign keys and indexes

- FKs require InnoDB and are enforced. Choose `ON DELETE` deliberately (`RESTRICT`/`CASCADE`/`SET NULL`).
- **InnoDB auto-creates an index on FK columns** (unlike Postgres) — but verify it's the index your queries actually want.
- Composite index column order: equality columns first, then range/sort (same rule as everywhere). The **leftmost-prefix** rule applies — `(a,b,c)` helps `WHERE a`, `WHERE a AND b`, etc., not `WHERE b` alone.
- MySQL 8.0 supports **functional/expression indexes** (`(CAST(... )), ((lower(email)))`) and **descending indexes**.
- No partial-index syntax — emulate with a generated column that's `NULL` for excluded rows, then index it. Generated columns can be indexed.

## Types and gotchas

- **Money:** `DECIMAL(p,s)`, never `FLOAT`/`DOUBLE`.
- **`TIMESTAMP` vs `DATETIME`:** `TIMESTAMP` is stored UTC and converts by session time zone (range ~1970–2038); `DATETIME` stores a literal wall-clock with no zone and a wider range. Pick one convention — commonly store UTC and be explicit. Don't rely on the server's local zone.
- **`utf8` is a trap:** the legacy `utf8` alias is `utf8mb3` (max 3 bytes, **can't store emoji** or some CJK). **Always use `utf8mb4`** (and a `utf8mb4` collation like `utf8mb4_0900_ai_ci`).
- **`ONLY_FULL_GROUP_BY`** is on by default in 8.0 — selecting non-aggregated columns not in `GROUP BY` is now an error (it used to silently return arbitrary values). Good; don't disable it.
- **`ENUM`** is compact but changing the value set is a schema change; a lookup table + FK is more flexible.
- **`JSON`** type for semi-structured data; index it via generated columns or functional indexes (`->>` extraction).
- **`BOOLEAN`** is an alias for `TINYINT(1)` — fine, just know it's an integer under the hood.

## InnoDB locking and transaction model

- **Default isolation: REPEATABLE READ.** The transaction sees one consistent snapshot via nonlocking consistent reads (MVCC). `READ COMMITTED` is also common for high-concurrency OLTP to reduce gap locking.
- **Lock types:**
  - **Record lock** — locks an index record.
  - **Gap lock** — locks the gap between index records (prevents phantom inserts under REPEATABLE READ).
  - **Next-key lock** — record + gap; InnoDB's default for many scans.
- **Locking is index-driven.** A `WHERE` that can't use an index may lock **many more rows (or gaps) than it returns**, sometimes effectively the whole range. Index your predicates to keep locks narrow. Switching to `READ COMMITTED` reduces gap locking when you don't need phantom protection.
- **Locking reads:** `SELECT ... FOR UPDATE` (exclusive), `SELECT ... FOR SHARE` (shared). `FOR UPDATE SKIP LOCKED` / `NOWAIT` (8.0+) for work-queue patterns.
- **Deadlocks** (error `1213`): InnoDB detects and rolls back one transaction. Prevent with consistent lock ordering, short transactions, and indexed predicates; **retry** on `1213`. Inspect with `SHOW ENGINE INNODB STATUS`.
- **Upsert:** `INSERT ... ON DUPLICATE KEY UPDATE ...`, or `INSERT IGNORE`. Be aware these consume `AUTO_INCREMENT` values and can take gap locks.

## Performance toolkit

- **`EXPLAIN ANALYZE`** (8.0.18+) runs the query and shows actual timings; `EXPLAIN FORMAT=JSON` for the plan without running.
- Watch for `type: ALL` (full scan), `Using filesort`, `Using temporary` in `EXPLAIN` output on hot queries.
- **`performance_schema`** and the **`sys`** schema (`sys.statements_with_full_table_scans`, `sys.schema_unused_indexes`) for finding bad queries and dead indexes.
- The slow query log + `pt-query-digest` (Percona Toolkit) to rank real production offenders.
- `innodb_buffer_pool_size` is the master knob — the working set should fit in the buffer pool; size it to most of available RAM on a dedicated DB host.

## Operations

- **Online DDL:** `ALTER TABLE ... ALGORITHM=INPLACE, LOCK=NONE` where supported; check the manual for which operations require `COPY` (full rebuild). For large tables or `COPY` operations, use **`gh-ost`** or **`pt-online-schema-change`** to avoid long locks.
- Backups: `mysqldump`/`mydumper` (logical) or physical + binlog for point-in-time recovery. Test restores.
- Replication is binlog-based; watch **replica lag** when routing reads to replicas and when running big backfills.
- Connection pooling at the app/proxy layer (e.g. ProxySQL) for high concurrency.

## Checklist

- [ ] InnoDB everywhere (no MyISAM); `utf8mb4` charset/collation.
- [ ] Small monotonic PK (`BIGINT AUTO_INCREMENT` or UUIDv7 as `BINARY(16)`); no random UUIDv4 PK.
- [ ] `DECIMAL` money; deliberate `TIMESTAMP`/`DATETIME` (UTC) convention.
- [ ] Predicates indexed (keeps InnoDB locks narrow); leftmost-prefix respected.
- [ ] Isolation chosen (`REPEATABLE READ` default; `READ COMMITTED` to cut gap locks); deadlock retry on 1213.
- [ ] `EXPLAIN ANALYZE` + `sys`/slow log drive tuning; buffer pool sized to working set.
- [ ] Large `ALTER`s use online DDL or gh-ost/pt-osc; backups restore-tested.
