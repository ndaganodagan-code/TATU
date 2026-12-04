-- Pin search_path on the small helper functions (Supabase security advisor).
ALTER FUNCTION public.forbid_change() SET search_path = public;
ALTER FUNCTION public.fail(TEXT) SET search_path = public;
ALTER FUNCTION public.fixture_is_void(public.fixture_status) SET search_path = public;
ALTER FUNCTION public.fixture_outcome(SMALLINT, SMALLINT) SET search_path = public;
ALTER FUNCTION public.uid_of(JSONB, TEXT) SET search_path = public;
ALTER FUNCTION public.source_locked(public.fixtures) SET search_path = public;
