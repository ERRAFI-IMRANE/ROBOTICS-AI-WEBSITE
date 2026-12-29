RESET ROLE;
BEGIN;
CREATE TABLE IF NOT EXISTS public.cert_events (
 slug text PRIMARY KEY CHECK(slug='raithon'), enabled boolean NOT NULL DEFAULT false
);
INSERT INTO public.cert_events VALUES ('raithon',false) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS public.cert_people (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, active boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS public.cert_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), recipient uuid REFERENCES public.cert_people,
 name text NOT NULL, downloaded_at timestamptz DEFAULT now() NOT NULL
);
ALTER TABLE public.cert_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cert_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cert_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cert_events,public.cert_people,public.cert_history FROM PUBLIC,anon,authenticated;
GRANT SELECT,UPDATE ON public.cert_events TO service_role;
GRANT SELECT,INSERT,UPDATE ON public.cert_people TO service_role;
GRANT SELECT,INSERT ON public.cert_history TO service_role;
INSERT INTO storage.buckets(id,name,public) VALUES ('raithon-private','raithon-private',false)
ON CONFLICT(id) DO UPDATE SET public=false;
DROP POLICY IF EXISTS cert_private_only ON storage.objects;
CREATE POLICY cert_private_only ON storage.objects AS RESTRICTIVE FOR ALL TO anon,authenticated
 USING (bucket_id <> 'raithon-private') WITH CHECK (bucket_id <> 'raithon-private');
CREATE OR REPLACE FUNCTION public.cert_record_download(p_id uuid,p_name text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM public.cert_events WHERE slug='raithon' AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO public.cert_history(recipient,name)
 SELECT id,name FROM public.cert_people WHERE active AND id=p_id AND name=p_name FOR SHARE;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.cert_record_download(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cert_record_download(uuid,text) TO service_role;

-- Switch existing poll policies and all installed save overloads, retaining other checks.
DO $$
DECLARE p record;
BEGIN
 FOR p IN SELECT * FROM pg_policies WHERE schemaname='public'
 AND tablename IN ('polls','poll_options','poll_votes','poll_allowed_voters')
 AND concat(qual,with_check) LIKE '%''forms''%' LOOP
 EXECUTE format('ALTER POLICY %I ON public.%I',p.policyname,p.tablename)
 ||coalesce(' USING ('||replace(p.qual,'''forms''','''votes''')||')','')
 ||coalesce(' WITH CHECK ('||replace(p.with_check,'''forms''','''votes''')||')','');
 END LOOP;
 FOR p IN SELECT pg_get_functiondef(oid) AS def FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='save_admin_poll' LOOP
 EXECUTE replace(p.def,'IF NOT public.has_club_permission(''forms'') THEN','IF public.has_club_permission(''votes'') IS NOT TRUE THEN');
 END LOOP;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
