-- =====================================================================
--  Tables de référence de Track'Log recopiées dans Grist (16/12/2026).
--
--  Objectif : préparer l'hébergement de Track'Log sur l'intranet police en
--  mettant dans Grist tout ce que l'appli lit encore dans Supabase, sauf
--  l'identification. Supabase reste la SOURCE (Track'Alerte et le national
--  matériel continuent d'y écrire) ; Grist n'en a qu'une copie :
--
--    RefSections             <- sections (postes, régions, coordonnées)
--    RefDestinationsEvac     <- ref_destinations_evac
--    RefAnnuaire             <- annuaire_personnel + nom de section
--                               (annuaire_sections_externes) + grade
--                               (matricules_secouristes) ; jamais e-mail,
--                               mot de passe ni matricule
--    RefEffectifsPermanence  <- effectifs_mc des 400 derniers jours
--
--  Le travail est fait par l'action `synchroniserReferentiels` de l'Edge
--  Function grist (même mécanisme que anonymiser_grist_apres_10_ans.sql :
--  pg_cron -> net.http_post, secret grist_cron_secret déjà en place). Elle
--  crée les tables Grist au premier passage, puis n'envoie que les
--  différences. Garde-fou : si une table lue dans Supabase a moins de la
--  moitié des lignes déjà dans Grist (panne), elle n'est pas touchée.
--
--  Côté appli, Track'Log lit ces tables dans Grist et relit Supabase si
--  Grist ne répond pas ou n'a pas encore été rempli : rien ne change pour
--  les postes tant que la synchro n'est pas passée.
--
--  MISE EN SERVICE, dans l'ordre :
--    1. Redéployer l'Edge Function grist (supabase/functions/grist/index.ts,
--       tableau de bord > Edge Functions > grist > coller le fichier).
--    2. Exécuter ce fichier.
--    3. Lancer une première synchro à la main :
--         SELECT synchroniser_referentiels_grist();
--       puis vérifier dans Grist les 4 tables Ref* (et la réponse dans
--       net._http_response, colonne content : nombre de lignes par table,
--       ou le motif d'erreur).
--    4. Activer la synchro toutes les heures (dernière ligne, à décommenter).
--
--  Ne jamais modifier ces tables à la main dans Grist : la synchro suivante
--  remet les valeurs de Supabase.
-- =====================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.synchroniser_referentiels_grist()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_anon_key text;
  v_secret   text;
BEGIN
  SELECT valeur INTO v_anon_key FROM reglages_techniques WHERE cle = 'supabase_anon_key';
  SELECT valeur INTO v_secret   FROM reglages_techniques WHERE cle = 'grist_cron_secret';
  IF v_anon_key IS NULL OR v_secret IS NULL THEN
    RAISE WARNING 'synchroniser_referentiels_grist : reglages_techniques incomplet (supabase_anon_key / grist_cron_secret), appel ignoré';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := 'https://xoqcilvsxpprnfukvgwd.supabase.co/functions/v1/grist',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_anon_key,
      'X-Cron-Secret', v_secret
    ),
    body    := jsonb_build_object('action', 'synchroniserReferentiels', 'params', '{}'::jsonb),
    -- Le premier passage crée les tables et envoie tout l'annuaire : plus long que les suivants.
    timeout_milliseconds := 120000
  );
END $$;

REVOKE ALL ON FUNCTION public.synchroniser_referentiels_grist() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Étape 3, première synchro à la main :
--   SELECT synchroniser_referentiels_grist();
--   SELECT status_code, content FROM net._http_response ORDER BY created DESC LIMIT 1;

-- Étape 4, toutes les heures à h20 (après la copie de l'annuaire de 3 h) :
--   SELECT cron.schedule('referentiels-grist', '20 * * * *', 'SELECT synchroniser_referentiels_grist()');
