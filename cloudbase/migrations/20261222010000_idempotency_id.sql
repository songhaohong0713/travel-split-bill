BEGIN;

-- idempotency_keys.id used to repeat the client's key, so the same key from two
-- users collided on the primary key although uniqueness is per (owner_id, key).
-- Only the inserted id changes. Existing rows, signatures and grants stay.
CREATE OR REPLACE FUNCTION public.tsb_create_expense_with_idempotency(p_expense_id text, p_trip_id text, p_owner_id text, p_occurred_at date, p_payload jsonb, p_key text, p_response jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_response jsonb;
BEGIN
  IF coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role' THEN RAISE EXCEPTION 'TSB_FORBIDDEN'; END IF;
  IF NOT EXISTS (SELECT 1 FROM trip_members WHERE trip_id=p_trip_id AND user_id=p_owner_id) THEN RETURN jsonb_build_object('not_found', true); END IF;
  SELECT response_json::jsonb INTO v_response FROM idempotency_keys WHERE owner_id=p_owner_id AND key=p_key;
  IF v_response IS NOT NULL THEN RETURN jsonb_build_object('replayed', true, 'response', v_response); END IF;
  INSERT INTO expenses(id, trip_id, owner_id, revision, occurred_at, payload_json) VALUES (p_expense_id, p_trip_id, p_owner_id, 1, p_occurred_at, p_payload);
  INSERT INTO idempotency_keys(id, owner_id, key, status_code, response_json) VALUES (gen_random_uuid()::text, p_owner_id, p_key, 201, p_response::text);
  RETURN jsonb_build_object('replayed', false, 'response', p_response);
END; $$;

CREATE OR REPLACE FUNCTION public.tsb_put_idempotency(p_owner_id text, p_key text, p_status integer, p_response text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_status integer;
  v_response text;
BEGIN
  IF coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role' THEN
    RAISE EXCEPTION 'TSB_FORBIDDEN';
  END IF;
  INSERT INTO idempotency_keys(id, owner_id, key, status_code, response_json)
  VALUES (gen_random_uuid()::text, p_owner_id, p_key, p_status, p_response)
  ON CONFLICT (owner_id, key) DO NOTHING;
  SELECT status_code, response_json INTO v_status, v_response
  FROM idempotency_keys
  WHERE owner_id = p_owner_id AND key = p_key;
  RETURN jsonb_build_object('status_code', v_status, 'response_json', v_response);
END;
$$;

REVOKE ALL ON FUNCTION public.tsb_create_expense_with_idempotency(text, text, text, date, jsonb, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tsb_put_idempotency(text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tsb_create_expense_with_idempotency(text, text, text, date, jsonb, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.tsb_put_idempotency(text, text, integer, text) TO service_role;

COMMIT;
