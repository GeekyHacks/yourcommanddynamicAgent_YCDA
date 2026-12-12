# Antipatterns

Schema, query, and application mistakes that recur in real codebases — and the fix for each. Distilled from Bill Karwin's *SQL Antipatterns*, the PostgreSQL "Don't Do This" wiki, and Joe Celko's *SQL for Smarties*.

## Schema antipatterns

### Comma-separated lists in a column ("Jaywalking")
Storing `tags = 'a,b,c'` in one column.
- **Why it hurts:** can't index, can't join, can't enforce FKs, can't query "rows with tag b" without `LIKE '%b%'` (which also matches `xbx`).
- **Fix:** a junction table (`item_tags(item_id, tag_id)`). Many-to-many gets its own table.

### Entity-Attribute-Value (EAV)
A generic `attributes(entity_id, name, value)` table to "support any field."
- **Why it hurts:** no types, no constraints, no clean queries; every read becomes a pivot. Reinvents the database, badly.
- **Fix:** model real columns. For genuinely dynamic, sparse, schemaless data, use a `jsonb`/`JSON` column with indexes — not EAV rows.

### Storing a tree as adjacency-only when you need subtree queries ("Naive Trees")
`parent_id` alone, then recursing in app code (N+1).
- **Fix:** `parent_id` + recursive CTE (`WITH RECURSIVE`) for subtree queries, or a closure table / `ltree` (Postgres) for heavy hierarchy workloads.

### Polymorphic / "promiscuous" foreign keys
One `commentable_id` + `commentable_type` text column pointing at different tables.
- **Why it hurts:** no real FK constraint is possible — referential integrity is gone.
- **Fix:** separate FK columns (one per parent type) with a check, or separate join tables per relationship.

### Multi-column attributes ("Multicolumn Attribute")
`phone1, phone2, phone3`.
- **Fix:** a child table (`phones(person_id, number, kind)`). One row per value.

### Float for money ("Rounding Errors")
- **Fix:** `numeric`/`DECIMAL`. Floats can't represent `0.10` exactly; sums drift.

### `timestamp without time zone` for real instants (Postgres)
- **Why it hurts:** stores wall-clock with no offset; ambiguous across DST and zones.
- **Fix:** `timestamptz`. Store instants in UTC semantics.

### `char(n)`, `varchar(n)` cargo-cult caps, `money`, `serial` (Postgres)
From the Postgres "Don't Do This" list:
- `char(n)` pads with spaces and is almost never what you want → use `text`/`varchar`.
- Arbitrary `varchar(255)` adds no benefit over `text` unless the cap is a real domain rule.
- `money` is locale-dependent and low-precision → `numeric`.
- Legacy `serial` for new apps → `bigint GENERATED ALWAYS AS IDENTITY`.

### Uppercase / quoted mixed-case identifiers (Postgres)
`CREATE TABLE "Users"` forces you to quote it forever, and `"Users"` ≠ `users`.
- **Fix:** unquoted `snake_case` everywhere.

### Table inheritance for normal modeling (Postgres)
Postgres table inheritance has surprising constraint/index semantics.
- **Fix:** use it only for declarative partitioning; model relationships with FKs.

## Query antipatterns

### `SELECT *`
Ships unused columns, breaks covering indexes, and silently changes results when columns are added.
- **Fix:** list the columns you need.

### Implicit / accidental cross joins
Comma-style joins (`FROM a, b WHERE ...`) make a missing join condition produce a cartesian explosion.
- **Fix:** explicit `JOIN ... ON`. The join condition is mandatory and visible.

### `NOT IN (subquery)` with possible NULLs
Returns zero rows if the subquery yields any `NULL` — a classic silent bug.
- **Fix:** `NOT EXISTS`, or guarantee the column is `NOT NULL`.

### Non-sargable predicates
`WHERE lower(email) = ?`, `WHERE date(created_at) = ?`, `WHERE col + 1 = ?` — the function/arithmetic on the column disables the index.
- **Fix:** index the expression, or rewrite as a range (`created_at >= d AND created_at < d+1`).

### `OFFSET` for deep pagination
`OFFSET 100000` scans and throws away 100k rows every page.
- **Fix:** keyset/seek pagination (`WHERE (sort_key, id) < (:last_key, :last_id)`).

### `COUNT(*)` on huge tables for "total rows"
Exact counts scan the table.
- **Fix:** approximate counts (`reltuples` in Postgres `pg_class`, `information_schema` estimates in MySQL) when an estimate is acceptable; maintained counter for exact-and-hot.

### Random `ORDER BY rand()` / `ORDER BY random()`
Sorts the entire table to pick a few rows.
- **Fix:** sample by random key range, or `TABLESAMPLE` (Postgres).

### Ambiguous `GROUP BY`
Selecting columns that aren't in `GROUP BY` or an aggregate. MySQL historically allowed this and returned arbitrary values (`ONLY_FULL_GROUP_BY` now defaults on); Postgres rejects it.
- **Fix:** every non-aggregated selected column is in `GROUP BY`, or wrapped in an aggregate.

## Application-integration antipatterns

### N+1 queries
One query per parent row in a loop. The most common ORM performance bug.
- **Fix:** eager-load with a `JOIN` or a single `WHERE id IN (...)` batch. Inspect the SQL your ORM emits.

### SQL injection via string concatenation
Building queries with string interpolation of user input.
- **Fix:** **always** use parameterized queries / prepared statements. No exceptions. This is a security boundary, not a style choice.

### SELECT-then-INSERT to enforce uniqueness
Races under concurrency; two requests both "see no row" and both insert.
- **Fix:** `UNIQUE` constraint + `ON CONFLICT`/`ON DUPLICATE KEY` upsert. Let the database be the arbiter.

### Connection-per-request without pooling
Opening a fresh DB connection per request — expensive, especially in Postgres.
- **Fix:** a connection pool (framework pool, PgBouncer).

### Long transactions wrapping HTTP/file I/O
Holding locks and a snapshot open across slow external calls.
- **Fix:** do external work outside the transaction; keep transactions to the DB writes only.

### Ignoring errors that are meant to be retried
Treating deadlock (MySQL 1213) / serialization failure (Postgres 40001) as fatal.
- **Fix:** retry with backoff + jitter; make the work idempotent.

### Soft deletes everywhere without thought
A `deleted_at` column on every table, then forgetting `WHERE deleted_at IS NULL` in queries and unique constraints.
- **Fix:** use soft delete deliberately; pair it with partial unique indexes (`WHERE deleted_at IS NULL`) and a consistent query filter (or a view).

## Quick fixes table

| Smell | Fix |
|---|---|
| `tags = 'a,b,c'` | junction table |
| generic attribute table (EAV) | real columns, or `jsonb` |
| `float` money | `numeric`/`DECIMAL` |
| `NOT IN (subquery)` | `NOT EXISTS` |
| `OFFSET 100000` | keyset pagination |
| `lower(col) = ?` no index | expression index |
| `SELECT *` | name the columns |
| string-built SQL | parameterized queries |
| SELECT-then-INSERT | `UNIQUE` + upsert |
| N+1 | join / `IN` batch / eager load |
