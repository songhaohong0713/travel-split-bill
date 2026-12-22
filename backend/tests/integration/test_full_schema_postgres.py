"""Every production SQL file, applied in order to one empty PostgreSQL database.

Migrations are found by pattern, so a new file is covered without editing this
test. Only the objects CloudBase itself provides are replaced by stand-ins.
"""

import json
from pathlib import Path

import pytest
from postgres_scratch import requires_postgres, scratch_database

ROOT = Path(__file__).resolve().parents[3]
INFRA = ROOT / "infra/cloudbase"
SQL_FILES = [
    INFRA / "initial_postgresql_schema.sql",
    INFRA / "cloudbase_http_api_migration.sql",
    *sorted(INFRA.glob("2*.sql")),
    *sorted((ROOT / "cloudbase/migrations").glob("*.sql")),
]

CLOUDBASE_OBJECTS = """
CREATE SCHEMA storage;
CREATE TABLE storage.buckets(
  id text PRIMARY KEY, name text, public boolean,
  file_size_limit bigint, allowed_mime_types text[]
);
CREATE TABLE storage.objects(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text, name text, owner_id text
);
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT current_setting('request.jwt.claims', true)::jsonb ->> 'sub'
$$;
"""

SEED = """
INSERT INTO users(id) VALUES ('a'), ('b');
INSERT INTO trips(id, owner_id, name, default_currency) VALUES ('t', 'a', 'Tokyo', 'CNY');
INSERT INTO trip_members(id, trip_id, user_id) VALUES ('m1', 't', 'a'), ('m2', 't', 'b');
"""

KEY = "11111111-1111-4111-8111-111111111111"

pytestmark = requires_postgres


@pytest.fixture(scope="module")
def migrated():
    with scratch_database(CLOUDBASE_OBJECTS) as run:
        for path in SQL_FILES:
            result = run(path.read_text("utf-8"), check=False)
            assert result.returncode == 0, f"{path.name}: {result.stderr}"
        run(SEED)
        yield run


@pytest.fixture
def run(migrated):
    migrated("DELETE FROM expenses; DELETE FROM idempotency_keys;")
    return migrated


def call(run, expression, role="service_role", check=True):
    claims = json.dumps({"role": role})
    result = run(
        f"SET request.jwt.claims = '{claims}'; SET ROLE {role}; SELECT {expression};",
        check=check,
    )
    if not check:
        return result
    text = result.stdout.strip()
    return json.loads(text) if text else None


def put(run, owner, status, response):
    return call(
        run, f"tsb_put_idempotency('{owner}', '{KEY}', {status}, '{response}')"
    )


def create_expense(run, expense_id, owner):
    response = json.dumps({"data": {"id": expense_id}})
    return call(
        run,
        "tsb_create_expense_with_idempotency("
        f"'{expense_id}', 't', '{owner}', '2026-12-22', '{{}}', '{KEY}', '{response}')",
    )


def test_every_sql_file_applies_in_order(migrated):
    # The bootstrap files plus every migration on disk, none matched twice.
    on_disk = {*INFRA.glob("*.sql"), *(ROOT / "cloudbase/migrations").glob("*.sql")}
    assert set(SQL_FILES) == on_disk
    assert len(SQL_FILES) == len(on_disk)
    assert migrated("SELECT count(*) FROM trips").stdout.strip() == "1"


def test_first_stored_response_wins(run):
    assert call(run, f"tsb_get_idempotency('a', '{KEY}')") is None
    first = put(run, "a", 201, '{"x":1}')
    assert first == {"status_code": 201, "response_json": '{"x":1}'}
    assert put(run, "a", 200, '{"x":2}') == first
    assert call(run, f"tsb_get_idempotency('a', '{KEY}')") == first


def test_two_users_may_store_the_same_key(run):
    put(run, "a", 201, '{"owner":"a"}')
    assert put(run, "b", 201, '{"owner":"b"}')["response_json"] == '{"owner":"b"}'
    stored = call(run, f"tsb_get_idempotency('a', '{KEY}')")
    assert stored["response_json"] == '{"owner":"a"}'


def test_two_users_may_create_expenses_with_the_same_key(run):
    assert create_expense(run, "e-a", "a")["replayed"] is False
    assert create_expense(run, "e-b", "b")["replayed"] is False
    replay = create_expense(run, "e-again", "a")
    assert replay == {"replayed": True, "response": {"data": {"id": "e-a"}}}
    ids = run("SELECT id FROM expenses ORDER BY id").stdout.split()
    assert ids == ["e-a", "e-b"]


@pytest.mark.parametrize("role", ["anon", "authenticated"])
@pytest.mark.parametrize(
    "expression",
    [
        f"tsb_get_idempotency('a', '{KEY}')",
        f"tsb_put_idempotency('a', '{KEY}', 201, '{{}}')",
        (
            "tsb_create_expense_with_idempotency("
            f"'e', 't', 'a', '2026-12-22', '{{}}', '{KEY}', '{{}}')"
        ),
    ],
)
def test_client_roles_cannot_call_idempotency_functions(run, role, expression):
    refused = call(run, expression, role=role, check=False)
    assert refused.returncode != 0
    assert "permission denied for function" in refused.stderr
