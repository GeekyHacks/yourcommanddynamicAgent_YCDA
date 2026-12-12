# Indexing and Query Performance

Index types, composite/covering/partial indexes, reading `EXPLAIN`, and rewriting slow queries. PostgreSQL 16+ / MySQL 8.0+ (InnoDB).

## The core trade-off

An index speeds up reads that match its shape and **slows down every write** to the table (each `INSERT`/`UPDATE`/`DELETE` must maintain it), consumes storage, and adds planning cost. The PostgreSQL docs put it plainly: indexes that are seldom or never used should be removed. So: index for **real, measured access paths**, not "just in case."

Rule of thumb: start with PK, FK columns, and unique constraints. Add more only when a specific query needs them and `EXPLAIN` proves it.

## Index types

### B-tree (the default; use it ~95% of the time)
Supports `=`, `<`, `<=`, `>`, `>=`, `BETWEEN`, `IN`, `IS NULL`, prefix `LIKE 'abc%'`, and `ORDER BY`. Both engines default to B-tree.

### PostgreSQL specialty indexes
- **GIN** — many-values-per-row: `jsonb`, arrays, full-text `tsvector`. Use for "does this document contain X."
- **GiST / SP-GiST** — geometric, range, nearest-neighbor, `tsvector`.
- **BRIN** — huge tables with natural physical ordering (append-only time-series). Tiny index, great for range scans over correlated data.
- **Hash** — equality only; rarely worth it over B-tree.

### MySQL/InnoDB
- B-tree for secondary indexes. The **primary key is a clustered index** — the table *is* the PK B-tree, and every secondary index stores the PK as its row pointer. This is why a fat or random PK (random UUID) bloats every secondary index.
- `FULLTEXT` for text search; `SPATIAL` for geometry.

## Composite (multi-column) indexes

Column order is everything. For an index on `(a, b, c)`:

- Serves `WHERE a=?`, `WHERE a=? AND b=?`, `WHERE a=? AND b=? AND c=?`, and `WHERE a=? ORDER BY b`.
- Does **not** efficiently serve `WHERE b=?` or `WHERE c=?` alone (no usable leading column).

**Ordering rule:** equality columns first, then the column you range-scan or sort on. A `WHERE` with `a = ? AND b > ?` wants `(a, b)`. Putting the range column first throws away the rest of the index.

Don't create `(a)`, `(a,b)`, and `(a,b,c)` all at once — `(a,b,c)` already covers the leading-prefix cases. One well-ordered composite often replaces several single-column indexes.

## Covering indexes (index-only scans)

If an index contains every column a query reads, the engine answers from the index without touching the table — a big win for hot read paths.

```sql
-- Postgres: INCLUDE adds payload columns without affecting sort order
CREATE INDEX idx_orders_user_covering
  ON orders (user_id) INCLUDE (status, total);

-- MySQL: put the columns in the index key
CREATE INDEX idx_orders_user_covering
  ON orders (user_id, status, total);
```

## Partial / filtered indexes

Index only the rows queries actually touch — smaller, faster, cheaper to maintain.

```sql
-- Postgres: only index live rows
CREATE INDEX idx_active_users ON users (email) WHERE deleted_at IS NULL;
```

MySQL has no partial-index syntax; emulate with a generated column that is `NULL` for excluded rows, then index it.

## Expression / functional indexes

If you filter on a transformed column, index the transformation — otherwise the plain index is unusable.

```sql
-- WHERE lower(email) = ?  needs:
CREATE INDEX idx_users_email_lower ON users (lower(email));   -- Postgres
CREATE INDEX idx_users_email_lower ON users ((lower(email))); -- MySQL 8.0+
```

## What NOT to index

- Low-selectivity columns alone (a 2-value `boolean`, a status that's 90% one value) — a scan is cheaper than the index hop. They can still be useful as a **trailing** column in a composite or as a **partial** index predicate.
- Columns you never filter, join, or sort on.
- Every column "to be safe" — write amplification and bloat are real costs.

## Reading EXPLAIN

This is the source of truth. Never optimize on a guess.

```sql
-- Postgres: actually runs the query and reports real timings + I/O
EXPLAIN (ANALYZE, BUFFERS) SELECT ...;

-- MySQL 8.0.18+
EXPLAIN ANALYZE SELECT ...;
-- MySQL plan without running:
EXPLAIN FORMAT=JSON SELECT ...;
```

What to look for:

- **Seq Scan / full table scan on a large table** in a selective query → missing or unusable index.
- **Bad row estimates** (estimated rows wildly off from actual) → stale statistics; run `ANALYZE` (PG) / `ANALYZE TABLE` (MySQL). The planner can only be as good as its stats.
- **Nested Loop over a large outer input** → often a missing index on the inner side, or it should be a hash join.
- **Sort / Hash spilling to disk** (Postgres `external merge Disk`) → raise `work_mem` or add an index that provides order.
- **Rows Removed by Filter** large → the index isn't selective enough; refine the predicate or index.
- **Index used?** Confirm the index you added actually appears in the plan. If not, the predicate may be non-sargable (see below).

## Query rewriting — the high-value fixes

### N+1 queries (the #1 application performance bug)
One query for parents, then one query per parent for children. Collapse into one:

```sql
-- Instead of N lookups by id:
SELECT * FROM order_items WHERE order_id = ANY($1);   -- Postgres array
SELECT * FROM order_items WHERE order_id IN (?, ?, ?); -- or a JOIN
```
In ORMs this is eager loading / `JOIN` / `IN` batching. Always check what SQL your ORM emits in a loop.

### Make predicates sargable (index-usable)
Don't wrap the indexed column in a function or arithmetic:
```sql
WHERE date(created_at) = '2026-06-26'      -- BAD: function on column
WHERE created_at >= '2026-06-26'           -- GOOD: range, uses index
  AND created_at <  '2026-06-27'
```

### NOT IN vs NOT EXISTS
`NOT IN (subquery)` returns **zero rows** if the subquery yields any `NULL`. Prefer `NOT EXISTS`, which is null-safe and often plans better.

### Keyset (seek) pagination for deep pages
`OFFSET 100000 LIMIT 20` scans and discards 100k rows. Instead remember the last key:
```sql
SELECT * FROM events
WHERE (created_at, id) < ($last_created_at, $last_id)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

### Only select what you need
`SELECT *` defeats covering indexes and ships unused bytes. List the columns.

### Batch writes
Multi-row `INSERT` and bulk `COPY` (Postgres) / `LOAD DATA` (MySQL) beat row-by-row inserts by orders of magnitude. For bulk loads, consider dropping and rebuilding non-essential indexes around the load.

## Maintenance that keeps plans fast

- Keep statistics current: Postgres autovacuum runs `ANALYZE`, but after big data changes run it manually. MySQL: `ANALYZE TABLE`.
- Postgres: monitor table/index **bloat** from dead tuples; `VACUUM` reclaims space, autovacuum should keep up but verify on high-churn tables.
- Periodically review unused indexes (`pg_stat_user_indexes` in Postgres, `sys.schema_unused_indexes` in MySQL) and drop them.

## Checklist

- [ ] PK, FKs, and unique constraints indexed (FKs especially in Postgres).
- [ ] Composite indexes ordered equality-then-range/sort.
- [ ] Hot read paths use covering/partial/expression indexes where they help.
- [ ] No low-selectivity single-column indexes; no speculative indexes.
- [ ] Every slow query inspected with `EXPLAIN (ANALYZE, BUFFERS)`.
- [ ] No N+1; predicates are sargable; deep pagination is keyset.
- [ ] Statistics fresh; unused indexes pruned.
