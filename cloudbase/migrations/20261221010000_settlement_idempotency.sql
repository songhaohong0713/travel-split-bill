BEGIN;

-- Settlement retries reuse the existing idempotency_keys table. The previous
-- backend never calls these functions. The matching backend looks the key up
-- before mutating and stores the original response after a successful write.
CREATE FUNCTION public.tsb_get_idempotency(p_owner_id text, p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_status integer;
  v_response text;
BEGIN
  IF coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role' THEN
    RAISE EXCEPTION 'TSB_FORBIDDEN';
  END IF;
  SELECT status_code, response_json INTO v_status, v_response
  FROM idempotency_keys
  WHERE owner_id = p_owner_id AND key = p_key;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('status_code', v_status, 'response_json', v_response);
END;
$$;

CREATE FUNCTION public.tsb_put_idempotency(p_owner_id text, p_key text, p_status integer, p_response text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_status integer;
  v_response text;
BEGIN
  IF coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role' THEN
    RAISE EXCEPTION 'TSB_FORBIDDEN';
  END IF;
  INSERT INTO idempotency_keys(id, owner_id, key, status_code, response_json)
  VALUES (p_key, p_owner_id, p_key, p_status, p_response)
  ON CONFLICT (owner_id, key) DO NOTHING;
  SELECT status_code, response_json INTO v_status, v_response
  FROM idempotency_keys
  WHERE owner_id = p_owner_id AND key = p_key;
  RETURN jsonb_build_object('status_code', v_status, 'response_json', v_response);
END;
$$;

REVOKE ALL ON FUNCTION public.tsb_get_idempotency(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tsb_put_idempotency(text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tsb_get_idempotency(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.tsb_put_idempotency(text, text, integer, text) TO service_role;

COMMIT;
