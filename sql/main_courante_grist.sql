-- =====================================================================
--  Main courante de Track'Alerte recopiée dans Grist (16/12/2026).
--
--  Track'Log l'affiche en lecture seule (onglet « Main courante ») à la
--  place de l'export PDF de Track'Alerte. Une fois l'historique recopié,
--  les messages anciens pourront être purgés de Supabase sans que
--  Track'Log les perde.
--
--  Le travail est fait par l'action `synchroniserMainCourante` de l'Edge
--  Function grist (même mécanisme que referentiels_grist.sql : pg_cron ->
--  net.http_post, secret grist_cron_secret). Elle relit dans Supabase les
--  messages d'une FENÊTRE (les N derniers jours, ou une période donnée),
--  calcule pour chacun la ou les mains courantes où il paraît (mêmes
--  règles que Track'Alerte et la sauvegarde hebdomadaire), puis n'écrit
--  dans la table Grist MainCourante que les différences de cette période.
--  Rien d'antérieur à la fenêtre n'est jamais touché.
--
--  Deux passages :
--    - toutes les 5 minutes, 2 jours : ce qui s'écrit arrive dans
--      Track'Log en 5 minutes au plus ;
--    - chaque heure, 8 jours : rayages, rattachements, pouces et clôtures
--      posés après coup, et l'état des secours restés ouverts.
--  Une modification faite plus de 8 jours après le message ne remonte pas.
--
--  MISE EN SERVICE, dans l'ordre :
--    1. Redéployer l'Edge Function grist (supabase/functions/grist/index.ts,
--       tableau de bord > Edge Functions > grist > coller le fichier).
--    2. Exécuter ce fichier.
--    3. Reprendre l'historique, un mois par appel (la table Grist est
--       créée au premier) — attendre la réponse de chacun avant le suivant :
--         SELECT synchroniser_main_courante_grist(NULL, '2026-02-01', '2026-06-01');
--         SELECT synchroniser_main_courante_grist(NULL, '2026-06-01', '2026-07-01');
--         SELECT synchroniser_main_courante_grist(NULL, '2026-07-01', '2026-08-01');
--         SELECT synchroniser_main_courante_grist(NULL, '2026-08-01', '2026-09-01');
--         SELECT synchroniser_main_courante_grist(NULL, '2026-09-01', '2026-11-01');
--         SELECT synchroniser_main_courante_grist(NULL, '2026-11-01', '2027-01-01');
--       Réponse de chaque appel :
--         SELECT status_code, content FROM net._http_response ORDER BY created DESC LIMIT 1;
--       (ajouts/modifications/suppressions par document, ou le motif d'erreur).
--    4. Activer les deux passages (lignes du bas, à décommenter).
--
--  PURGE DE SUPABASE (plus tard) : ne jamais purger les messages des
--  8 derniers jours (fenêtre du passage horaire). Au-delà, la copie Grist
--  n'est plus jamais réécrite. Garde-fou : si une période relue contient
--  moins de la moitié des lignes déjà dans Grist, la synchro s'arrête sans
--  rien supprimer.
--
--  Ne jamais modifier la table MainCourante à la main dans Grist : le
--  passage suivant remet ce que dit Supabase (tant que le message est
--  dans la fenêtre).
-- =====================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.synchroniser_main_courante_grist(
  p_jours integer DEFAULT 2,
  p_debut date DEFAULT NULL,
  p_fin date DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_anon_key text;
  v_secret   text;
  v_params   jsonb;
BEGIN
  SELECT valeur INTO v_anon_key FROM reglages_techniques WHERE cle = 'supabase_anon_key';
  SELECT valeur INTO v_secret   FROM reglages_techniques WHERE cle = 'grist_cron_secret';
  IF v_anon_key IS NULL OR v_secret IS NULL THEN
    RAISE WARNING 'synchroniser_main_courante_grist : reglages_techniques incomplet (supabase_anon_key / grist_cron_secret), appel ignoré';
    RETURN;
  END IF;

  -- Période explicite (reprise de l'historique) ou les p_jours derniers jours. Dates prises à
  -- minuit, heure de Paris.
  IF p_debut IS NOT NULL THEN
    v_params := jsonb_build_object(
      'debut', to_char((p_debut::timestamp AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'fin', CASE WHEN p_fin IS NULL THEN NULL
                  ELSE to_char((p_fin::timestamp AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END
    );
  ELSE
    v_params := jsonb_build_object('jours', coalesce(p_jours, 2));
  END IF;

  PERFORM net.http_post(
    url     := 'https://xoqcilvsxpprnfukvgwd.supabase.co/functions/v1/grist',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_anon_key,
      'X-Cron-Secret', v_secret
    ),
    body    := jsonb_build_object('action', 'synchroniserMainCourante', 'params', v_params),
    timeout_milliseconds := 120000
  );
END $$;

REVOKE ALL ON FUNCTION public.synchroniser_main_courante_grist(integer, date, date) FROM PUBLIC, anon, authenticated;

COMMIT;

-- Étape 4, les deux passages :
--   (h42 : jamais en même temps qu'un passage des 5 minutes.)
--   SELECT cron.schedule('main-courante-grist', '*/5 * * * *', 'SELECT synchroniser_main_courante_grist(2)');
--   SELECT cron.schedule('main-courante-grist-8j', '42 * * * *', 'SELECT synchroniser_main_courante_grist(8)');
