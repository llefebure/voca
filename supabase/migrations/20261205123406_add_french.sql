-- French joins the supported target-language list.
--
-- One ALTER DOMAIN migration plus entries in both apps' language maps
-- (src/voca/services/languages.py, frontend/lib/languages.ts — the latter
-- also carries the language's TTS model/voice). The `public.language_code`
-- domain stays the single canonical definition: the drift-guard tests in
-- both suites parse the VALUE IN (...) list from the baseline's CREATE
-- DOMAIN and fail loudly on divergence.
ALTER DOMAIN public.language_code DROP CONSTRAINT language_code_check;

ALTER DOMAIN public.language_code ADD CHECK (VALUE IN ('es', 'fr'));
