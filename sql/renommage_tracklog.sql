-- =====================================================================
--  Fonctions de la base renommées cimlog_* -> tracklog_* (16/12/2026).
--
--  Demande : ne plus parler que de Track'Log et Track'Alerte, y compris
--  dans le code. Les 5 fonctions sont recréées à l'identique sous leur
--  nouveau nom (définitions relues dans la base le 16/12/2026, droits
--  d'exécution identiques), puis les anciennes sont supprimées une fois la
--  fonction Edge grist et l'appli redéployées avec les nouveaux noms.
--
--  Appelants : tracklog_squad_codes_region (fonction Edge grist, et les
--  trois fonctions de lecture ci-dessous), tracklog_ma_direction (appli,
--  src/lib/direction.js). tracklog_evenements, tracklog_messages et
--  tracklog_victimes ne sont plus appelées par l'appli (les fiches sont lues
--  dans Grist) : gardées pour ne rien changer d'autre qu'un nom.
--
--  ÉTAPE 1 (avant le déploiement) : ce bloc. Les anciens et les nouveaux
--  noms fonctionnent ensemble.
-- =====================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.tracklog_squad_codes_region()
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(array_agg(s.code), ARRAY[]::text[])
  FROM sections s
  WHERE s.region IS NOT NULL
    AND (
      s.region = (SELECT region FROM sections WHERE code = section_courante())
      OR s.region = ANY (direction_regions())
    )
$function$;

CREATE OR REPLACE FUNCTION public.tracklog_evenements(p_squad_codes text[], p_debut timestamp with time zone DEFAULT NULL::timestamp with time zone, p_fin timestamp with time zone DEFAULT NULL::timestamp with time zone, p_event_ids bigint[] DEFAULT NULL::bigint[])
 RETURNS SETOF events
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT e.*
  FROM events e
  WHERE p_squad_codes <@ tracklog_squad_codes_region()
    AND e.squad_code = ANY (p_squad_codes)
    AND e.statut <> 'brouillon'
    AND (p_event_ids IS NULL OR e.id = ANY (p_event_ids))
    AND (p_debut IS NULL OR e.created_at >= p_debut)
    AND (p_fin IS NULL OR e.created_at < p_fin)
$function$;

CREATE OR REPLACE FUNCTION public.tracklog_ma_direction()
 RETURNS TABLE(nom text, regions text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT d.nom, d.regions
  FROM acces_direction d
  WHERE d.utilisateur = auth.uid()
    AND d.actif
$function$;

CREATE OR REPLACE FUNCTION public.tracklog_messages(p_squad_codes text[], p_debut timestamp with time zone DEFAULT NULL::timestamp with time zone, p_fin timestamp with time zone DEFAULT NULL::timestamp with time zone, p_event_id bigint DEFAULT NULL::bigint)
 RETURNS SETOF messages
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT m.*
  FROM messages m
  LEFT JOIN events e ON e.id = m.event_id
  WHERE p_squad_codes <@ tracklog_squad_codes_region()
    AND coalesce(e.squad_code, m.squad_code) = ANY (p_squad_codes)
    AND (p_event_id IS NULL OR m.event_id = p_event_id)
    AND (p_debut IS NULL OR m.created_at >= p_debut)
    AND (p_fin IS NULL OR m.created_at < p_fin)
$function$;

CREATE OR REPLACE FUNCTION public.tracklog_victimes(p_event_ids bigint[])
 RETURNS SETOF victimes
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT v.*
  FROM victimes v
  JOIN events e ON e.id = v.event_id
  WHERE e.squad_code = ANY (tracklog_squad_codes_region())
    AND v.event_id = ANY (p_event_ids)
$function$;

REVOKE ALL ON FUNCTION public.tracklog_squad_codes_region() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tracklog_squad_codes_region() TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tracklog_ma_direction() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tracklog_ma_direction() TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tracklog_evenements(text[], timestamptz, timestamptz, bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tracklog_evenements(text[], timestamptz, timestamptz, bigint[]) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tracklog_messages(text[], timestamptz, timestamptz, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tracklog_messages(text[], timestamptz, timestamptz, bigint) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tracklog_victimes(bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tracklog_victimes(bigint[]) TO anon, authenticated, service_role;

COMMIT;

-- ÉTAPE 2 (après le déploiement de la fonction grist et de l'appli) :
--   BEGIN;
--   DROP FUNCTION public.cimlog_squad_codes_region();
--   DROP FUNCTION public.cimlog_ma_direction();
--   DROP FUNCTION public.cimlog_evenements(text[], timestamptz, timestamptz, bigint[]);
--   DROP FUNCTION public.cimlog_messages(text[], timestamptz, timestamptz, bigint);
--   DROP FUNCTION public.cimlog_victimes(bigint[]);
--   COMMIT;
