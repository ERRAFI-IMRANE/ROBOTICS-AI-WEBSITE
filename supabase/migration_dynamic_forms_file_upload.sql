-- REVIEW AND RUN ONCE IN THE SUPABASE SQL EDITOR.
-- Adds the 'file' field type (images & documents) to dynamic Forms, backed by a
-- private Supabase Storage bucket ('form-uploads'). Only Forms admins can view/download
-- uploaded files via signed URLs.
BEGIN;

-- 1) Update form_fields.field_type CHECK constraint to allow 'file'
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'form_fields'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%field_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.form_fields DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE public.form_fields
  ADD CONSTRAINT form_fields_field_type_check
  CHECK (field_type IN (
    'short_text', 'long_text', 'email', 'phone', 'number',
    'date', 'select', 'radio', 'checkboxes', 'file'
  ));

-- 2) Private Storage bucket for public form uploads (max 10 MB per file)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'form-uploads',
  'form-uploads',
  false,
  10485760,
  ARRAY[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'application/zip',
    'application/x-zip-compressed'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Public respondents can ONLY upload into <published_form_id>/<file_field_id>/<filename>
DROP POLICY IF EXISTS dynamic_form_uploads_public_insert ON storage.objects;
CREATE POLICY dynamic_form_uploads_public_insert
  ON storage.objects FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    bucket_id = 'form-uploads'
    AND array_length(storage.foldername(name), 1) >= 2
    AND EXISTS (
      SELECT 1
      FROM public.forms f
      JOIN public.form_fields ff ON ff.form_id = f.id
      WHERE f.status = 'published'
        AND ff.field_type = 'file'
        AND f.id::text = (storage.foldername(name))[1]
        AND ff.id::text = (storage.foldername(name))[2]
    )
  );

-- Only Forms admins can read or delete uploaded files
DROP POLICY IF EXISTS dynamic_form_uploads_admin_read ON storage.objects;
CREATE POLICY dynamic_form_uploads_admin_read
  ON storage.objects FOR SELECT
  TO authenticated
  USING (bucket_id = 'form-uploads' AND public.has_club_permission('forms'));

DROP POLICY IF EXISTS dynamic_form_uploads_admin_delete ON storage.objects;
CREATE POLICY dynamic_form_uploads_admin_delete
  ON storage.objects FOR DELETE
  TO authenticated
  USING (bucket_id = 'form-uploads' AND public.has_club_permission('forms'));

-- 3) Update save_admin_form to allow field_type = 'file'
CREATE OR REPLACE FUNCTION public.save_admin_form(
  p_form_id uuid,
  p_slug text,
  p_title text,
  p_description text,
  p_status text,
  p_submit_button_label text,
  p_success_message text,
  p_fields jsonb
) RETURNS public.forms
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  saved public.forms;
  field jsonb;
  field_options jsonb;
  field_id uuid;
  field_position integer := 0;
BEGIN
  IF NOT public.has_club_permission('forms') THEN RAISE EXCEPTION 'Forms permission required'; END IF;
  p_slug := lower(trim(p_slug));
  IF p_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN RAISE EXCEPTION 'Use lowercase letters, numbers, and hyphens for the form URL'; END IF;
  IF length(trim(coalesce(p_title, ''))) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'Form title is required'; END IF;
  IF p_status NOT IN ('draft', 'published', 'closed') THEN RAISE EXCEPTION 'Invalid form status'; END IF;
  IF jsonb_typeof(p_fields) <> 'array' OR jsonb_array_length(p_fields) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Add between 1 and 100 fields'; END IF;

  IF p_form_id IS NULL THEN
    INSERT INTO public.forms(slug,title,description,status,submit_button_label,success_message,created_by)
    VALUES(p_slug,trim(p_title),left(coalesce(p_description,''),4000),p_status,left(coalesce(nullif(trim(p_submit_button_label),''),'Submit response'),80),left(coalesce(nullif(trim(p_success_message),''),'Your response has been submitted.'),1000),auth.uid()) RETURNING * INTO saved;
  ELSE
    UPDATE public.forms SET slug=p_slug,title=trim(p_title),description=left(coalesce(p_description,''),4000),status=p_status,
      submit_button_label=left(coalesce(nullif(trim(p_submit_button_label),''),'Submit response'),80),success_message=left(coalesce(nullif(trim(p_success_message),''),'Your response has been submitted.'),1000)
    WHERE id=p_form_id RETURNING * INTO saved;
    IF saved.id IS NULL THEN RAISE EXCEPTION 'Form not found'; END IF;
    DELETE FROM public.form_fields WHERE form_id=saved.id;
  END IF;

  FOR field IN SELECT value FROM jsonb_array_elements(p_fields) LOOP
    IF field->>'field_type' NOT IN ('short_text','long_text','email','phone','number','date','select','radio','checkboxes','file') THEN
      RAISE EXCEPTION 'Invalid field type';
    END IF;
    IF length(trim(coalesce(field->>'label',''))) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Every field needs a label'; END IF;
    field_options := coalesce(field->'options','[]'::jsonb);
    IF jsonb_typeof(field_options) <> 'array' THEN RAISE EXCEPTION 'Field options must be a list'; END IF;
    IF jsonb_array_length(field_options) > 100 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(field_options) AS option(value)
      WHERE jsonb_typeof(value) <> 'string' OR length(trim(value#>>'{}')) NOT BETWEEN 1 AND 200
    ) THEN RAISE EXCEPTION 'Options must be short, non-empty text values'; END IF;
    IF field->>'field_type' IN ('select','radio','checkboxes') AND jsonb_array_length(field_options) < 1 THEN
      RAISE EXCEPTION 'Choice fields need at least one option';
    END IF;
    IF field->>'field_type' = 'file' AND jsonb_array_length(field_options) > 0
      AND (field_options->>0) NOT IN ('any', 'images', 'documents')
    THEN
      RAISE EXCEPTION 'Invalid file upload filter';
    END IF;

    BEGIN field_id := nullif(field->>'id','')::uuid; EXCEPTION WHEN invalid_text_representation THEN field_id := gen_random_uuid(); END;
    field_id := coalesce(field_id, gen_random_uuid());
    INSERT INTO public.form_fields(id,form_id,field_type,label,description,placeholder,required,options,position)
    VALUES(field_id,saved.id,field->>'field_type',trim(field->>'label'),left(coalesce(field->>'description',''),1000),left(coalesce(field->>'placeholder',''),300),coalesce((field->>'required')::boolean,false),field_options,field_position);
    field_position := field_position + 1;
  END LOOP;
  RETURN saved;
END;
$$;

-- 4) Update submit_public_form to validate 'file' upload metadata
CREATE OR REPLACE FUNCTION public.submit_public_form(p_slug text, p_answers jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  target public.forms;
  field public.form_fields;
  answer jsonb;
  submission_id uuid;
  option_value jsonb;
  file_path text;
  file_name text;
  file_type text;
  file_size bigint;
  file_mode text;
  image_mimes text[] := ARRAY['image/jpeg','image/png','image/webp','image/gif'];
  doc_mimes text[] := ARRAY[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'application/zip',
    'application/x-zip-compressed'
  ];
BEGIN
  SELECT * INTO target FROM public.forms WHERE slug=lower(trim(p_slug)) AND status='published' FOR SHARE;
  IF target.id IS NULL THEN RAISE EXCEPTION 'This form is not accepting responses'; END IF;
  IF jsonb_typeof(p_answers) <> 'object' OR pg_column_size(p_answers) > 100000 THEN RAISE EXCEPTION 'Invalid form response'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_answers) AS answer_key(key)
    WHERE NOT EXISTS (SELECT 1 FROM public.form_fields ff WHERE ff.form_id=target.id AND ff.id::text=key)
  ) THEN RAISE EXCEPTION 'The response contains an unknown field'; END IF;

  FOR field IN SELECT * FROM public.form_fields WHERE form_id=target.id ORDER BY position LOOP
    answer := p_answers->(field.id::text);
    IF field.required AND (answer IS NULL OR answer='null'::jsonb OR answer='""'::jsonb OR answer='[]'::jsonb OR answer='{}'::jsonb) THEN
      RAISE EXCEPTION 'Answer required: %', field.label;
    END IF;
    IF answer IS NULL OR answer='null'::jsonb OR answer='""'::jsonb OR answer='[]'::jsonb OR answer='{}'::jsonb THEN
      CONTINUE;
    END IF;

    IF field.field_type = 'file' THEN
      IF jsonb_typeof(answer) <> 'object' THEN
        RAISE EXCEPTION 'Invalid file upload: %', field.label;
      END IF;
      file_path := coalesce(answer->>'path', '');
      file_name := trim(coalesce(answer->>'name', ''));
      file_type := lower(trim(coalesce(answer->>'type', '')));
      BEGIN
        file_size := (answer->>'size')::bigint;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Invalid file size: %', field.label;
      END;

      IF file_path = '' OR file_path LIKE '%..%'
        OR left(file_path, length(target.id::text || '/' || field.id::text || '/')) <> (target.id::text || '/' || field.id::text || '/')
      THEN
        RAISE EXCEPTION 'Invalid file path: %', field.label;
      END IF;
      IF length(file_name) NOT BETWEEN 1 AND 255 THEN
        RAISE EXCEPTION 'Invalid file name: %', field.label;
      END IF;
      IF file_size IS NULL OR file_size <= 0 OR file_size > 10485760 THEN
        RAISE EXCEPTION 'File must be 10 MB or smaller: %', field.label;
      END IF;

      file_mode := coalesce(field.options->>0, 'any');
      IF file_mode = 'images' AND NOT (file_type = ANY(image_mimes)) THEN
        RAISE EXCEPTION 'Only image files are allowed for: %', field.label;
      ELSIF file_mode = 'documents' AND NOT (file_type = ANY(doc_mimes)) THEN
        RAISE EXCEPTION 'Only document files are allowed for: %', field.label;
      ELSIF NOT (file_type = ANY(image_mimes) OR file_type = ANY(doc_mimes)) THEN
        RAISE EXCEPTION 'Unsupported file type for: %', field.label;
      END IF;
    ELSIF field.field_type = 'checkboxes' THEN
      IF jsonb_typeof(answer) <> 'array' THEN RAISE EXCEPTION 'Invalid answer: %', field.label; END IF;
      FOR option_value IN SELECT value FROM jsonb_array_elements(answer) LOOP
        IF NOT field.options @> jsonb_build_array(option_value) THEN RAISE EXCEPTION 'Invalid option: %', field.label; END IF;
      END LOOP;
    ELSE
      IF jsonb_typeof(answer) <> 'string' AND field.field_type <> 'number' THEN RAISE EXCEPTION 'Invalid answer: %', field.label; END IF;
      IF (field.field_type='long_text' AND length(trim(answer#>>'{}')) > 4000)
        OR (field.field_type<>'long_text' AND length(trim(answer#>>'{}')) > 500)
      THEN RAISE EXCEPTION 'Answer too long: %', field.label; END IF;
      IF field.field_type IN ('select','radio') AND NOT field.options @> jsonb_build_array(to_jsonb(answer#>>'{}')) THEN
        RAISE EXCEPTION 'Invalid option: %', field.label;
      END IF;
      IF field.field_type='email' AND (answer#>>'{}') !~* '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' THEN
        RAISE EXCEPTION 'Invalid email address';
      END IF;
      IF field.field_type='number' AND (answer#>>'{}') !~ '^-?[0-9]+([.][0-9]+)?$' THEN
        RAISE EXCEPTION 'Invalid number';
      END IF;
    END IF;
  END LOOP;

  INSERT INTO public.form_submissions(form_id,answers) VALUES(target.id,p_answers) RETURNING id INTO submission_id;
  RETURN submission_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_admin_form(uuid,text,text,text,text,text,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_admin_form(uuid,text,text,text,text,text,text,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.submit_public_form(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_public_form(text,jsonb) TO anon, authenticated;

COMMIT;
