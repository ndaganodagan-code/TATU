-- Pools lock automatically the moment their first counting match kicks off.
UPDATE public.settings SET value = '0' WHERE key = 'lock_lead_minutes';
