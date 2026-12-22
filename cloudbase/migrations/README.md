# Canonical CloudBase PostgreSQL incremental migrations

This directory is the single source for current incremental migrations. Apply
unapplied versions in filename order using the existing deployment migration
history. Never replay all versions against an already initialized environment.

`infra/cloudbase` retains the pre-versioned bootstrap schema and legacy RPC
definitions needed to restore pre-upgrade backups in isolated tests. It is not
a second incremental deployment source. Four identical copies formerly named
20261021_daily_settlement, 20261022_backend_hardening,
20261022_business_backup and 20261027_v2_offline_trip have been removed; their
canonical versions here retain the existing deployed filenames and SQL.

For the 2026-11-01 fixes, apply `20261101020000_trip_nickname.sql` and then
`20261101030000_calendar_orphans.sql` before deploying the matching backend.
They add nullable trip nicknames, cleanup attempt counts, fixed trip UTC offsets,
conservative receipt retention timestamps and service-only operational RPCs.
Old trips stay without an offset until their creator sets it; old images begin
a fresh 30-day retention window. No historic payment record is rewritten.

For multi-member settlement, apply `20261119010000_offset_settlement.sql` before
deploying the matching backend. It only makes `payment_records.from_id`
nullable, so that an offset (one member's days cancelling out, amount 0, no
payer) can be projected. Existing rows and the projection trigger are unchanged.

For trips of up to six members, apply `20261121010000_trip_member_limit.sql`
in the same release as the matching backend, and not before the multi-member
settlement backend is live: until then a three-member trip cannot be previewed
or settled. It rebuilds `tsb_create_trip_invite` and `tsb_accept_trip_invite`
with `CREATE OR REPLACE`. The limit rises from 2 to 6, one invite link admits
several members until it expires, is replaced or the trip is full, and
accepting returns the real member count. Links already used under the
single-use rule stay expired. No table or data changes.

The number of members is enforced only inside those two functions. The backend
reports every `full` result as 「这段旅行已满 6 人」. Deploying the backend while
the live functions are still the previous ones rejects the third person and
describes that rejection as a trip that already holds 6. `6` lives in
`backend/app/core/limits.py` as `MAX_TRIP_MEMBERS`; both functions repeat it,
and `backend/tests/unit/test_cloudbase_migration_contract.py` checks the copies.

Do not execute `infra/cloudbase/20260919_trip_collaboration.sql` or
`infra/cloudbase/20260929_collaboration_permissions.sql` after this migration.
Those files still `CREATE OR REPLACE` the 2-person functions. Replaying either
one once this migration is applied aborts with `TSB_STALE_INVITE_SQL` and
leaves the current functions in place. An isolated restore may run them only
against an empty database, and only before this migration.

For the per-trip settlement cadence, apply
`20261122010000_settlement_cadence.sql` before deploying the matching backend.
It adds `trips.settlement_cadence` (`daily` or `trip`, every existing trip
`daily`), two CHECK constraints, the new functions
`tsb_create_trip_with_cadence` and `tsb_set_trip_settlement_cadence`, and
rebuilds `tsb_update_trip_dates` and `tsb_ledger_snapshot` under their existing
signatures. No stored row changes apart from the new column's default.

The previous backend keeps working on the migrated database: it still calls
`tsb_create_trip_with_timezone`, which is left as deployed and creates `daily`
trips, and it ignores the two keys the snapshot gains (`settlement_cadence`,
`settlement_end_date`). The matching backend does not work on an unmigrated
database: the trip list, trip creation and the cadence setting answer 503. So
the order is migration, then backend. Before deploying the backend, confirm the
gateway serves the new objects: read `settlement_cadence` from `trips`, and
call `tsb_ledger_snapshot` once to see the two new keys.

Applying the migration invalidates every settlement preview that is open at
that moment, once: confirming it answers "账单已变化", and previewing again
works. Take backups afterwards: an archive exported before this migration is
refused by a migrated database (`SCHEMA_MISMATCH`), as is a trip-merge plan
prepared from an earlier export.

Once any trip has been switched to `trip`, do not roll the backend back. The
previous backend ignores the cadence, treats that trip as `daily`, and lets its
past days be settled before the trip has ended.

For placeholder members, apply `20261123010000_placeholder_members.sql` before
deploying the matching backend. It adds `trip_members.is_placeholder` (false
for every existing member) and `trip_members.added_by`, creates
`tsb_add_placeholder_member`, `tsb_delete_placeholder_member`,
`tsb_claim_check`, `tsb_claim_snapshot` and `tsb_claim_placeholder_member`, and
rebuilds `tsb_create_trip_invite` under its existing signature so that a full
trip can still issue a link while it has a placeholder to claim.
`tsb_accept_trip_invite` and the settlement projection trigger are not touched.

The previous backend keeps working on the migrated database: it names neither
new column and calls none of the new functions. The matching backend does not
work on an unmigrated one: the member list, the invite preview and every
"mark paid" or "confirm received" read `is_placeholder` and answer 503. So the
order is migration, then backend, and between the two confirm the gateway
serves the new column: read `is_placeholder` from `trip_members`.

Once a placeholder exists, do not roll the backend back. The previous backend
treats it as an ordinary member: nobody can confirm receipt for it, a mark paid
toward it stays open forever, and nothing can claim or delete it. Never drop
the two columns either; nothing else tells a placeholder from a real member.

A claim cannot be undone: it rewrites the placeholder's id into the claimer's
across one trip and deletes the placeholder's user row. Take a backup before
the first claim in production. An archive exported before this migration is
refused by a migrated database (`SCHEMA_MISMATCH`).

For HKD and MOP trips, apply `20261222020000_hkd_mop_currencies.sql`, then
deploy the matching backend, then upload the mini program. Without the
migration such a trip can record expenses, but settling it fails on the
currency check of `payment_records`. Once an HKD or MOP trip exists, do not
roll the backend back: the previous one cannot read its currency.

For receipt fileID preview, apply `20261219010000_receipt_share.sql` before
deploying the matching backend. It creates bucket `receipt-share`, the inbox
and view policies, and `receipt_view_copies`, and it extends
`tsb_queue_receipt_delete` so deleting a receipt also queues its view copies.
The previous backend does not read that table. The matching backend answers
503 on preview if the table is missing. This PostgreSQL environment enforces
storage access with those RLS policies. `infra/cloudbase/storage-security-rules.json`
is the traditional-mode JSON rule and is not what this database applies.
Before relying on the view policy, run `SELECT pg_typeof(auth.uid()), auth.uid();`
and confirm the value is the WeChat openid.

For settlement retries, apply `20261221010000_settlement_idempotency.sql` before
deploying the matching backend. It adds `tsb_get_idempotency` and
`tsb_put_idempotency` on the existing `idempotency_keys` table. The previous
backend does not call those functions. The matching backend still accepts
requests without `Idempotency-Key`; retries from the new mini program send the
same key and receive the original result. Deploy the backend before uploading
that mini program.

`20261222010000_idempotency_id.sql` lets two users hold the same idempotency
key. It replaces `tsb_create_expense_with_idempotency` and `tsb_put_idempotency`
so that new rows get their own id instead of reusing the key. No table, stored
row, signature or grant changes. It can be applied before or after the matching
backend, and must come after `20261221010000_settlement_idempotency.sql`.

`backend/tests/integration/test_full_schema_postgres.py` applies every file here,
after the `infra/cloudbase` bootstrap files, to an empty PostgreSQL in CI. New
migrations are picked up by file name. Its stand-ins for CloudBase's own
`storage` and `auth` objects are minimal: it does not test storage policies.
