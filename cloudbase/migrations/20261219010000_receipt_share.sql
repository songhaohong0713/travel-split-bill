BEGIN;

-- Client uploads and per-member view copies. The private originals stay in
-- bucket receipts, which anon and authenticated still cannot touch.
INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'receipt-share',
  'receipt-share',
  false,
  5000000,
  ARRAY['image/jpeg', 'image/png']
)
ON CONFLICT (id) DO NOTHING;

-- Any signed-in mini program user may write a new inbox object.
-- They cannot read inbox objects, and they cannot write view copies.
CREATE POLICY receipt_share_inbox_insert ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'receipt-share'
  AND (storage.foldername(name))[1] = 'inbox'
);

-- A member may download only the view copy stored under their own uid.
-- CloudBase documents auth.uid() as text (JWT sub), unlike Supabase uuid.
-- Cast to text so a uuid-returning env cannot abort this migration.
-- Still confirm on the live database that auth.uid() equals the WeChat openid:
--   SELECT pg_typeof(auth.uid()), auth.uid();
CREATE POLICY receipt_share_view_select ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id = 'receipt-share'
  AND (storage.foldername(name))[1] = 'view'
  AND (storage.foldername(name))[2] = auth.uid()::text
);

-- The uploader may delete only their own inbox object after a failed handoff.
CREATE POLICY receipt_share_inbox_delete ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'receipt-share'
  AND (storage.foldername(name))[1] = 'inbox'
  AND owner_id = auth.uid()::text
);

CREATE TABLE public.receipt_view_copies (
  object_key varchar(255) PRIMARY KEY,
  image_id varchar(36) NOT NULL
);
CREATE INDEX receipt_view_copies_image_id ON public.receipt_view_copies (image_id);
ALTER TABLE public.receipt_view_copies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.receipt_view_copies FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT, DELETE ON public.receipt_view_copies TO service_role;

CREATE OR REPLACE FUNCTION public.tsb_queue_receipt_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF OLD.status IN ('stored', 'pending') THEN
    INSERT INTO receipt_cleanup(object_key) VALUES (OLD.object_key) ON CONFLICT DO NOTHING;
  END IF;
  INSERT INTO receipt_cleanup(object_key)
    SELECT object_key FROM receipt_view_copies WHERE image_id = OLD.id
    ON CONFLICT DO NOTHING;
  DELETE FROM receipt_view_copies WHERE image_id = OLD.id;
  RETURN OLD;
END $$;

COMMIT;
