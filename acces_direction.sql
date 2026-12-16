-- =====================================================================
--  Accès DIRECTION à Track'Log (demandé le 16/12/2026) — compte NOMINATIF,
--  en LECTURE SEULE, sur les régions Alpes et Pyrénées, identités des
--  victimes comprises.
--
--  Principes :
--   - Un compte direction n'a PAS de ligne dans `profils` : section_courante()
--     renvoie NULL, sections_visibles() une liste vide. Les policies
--     par_section (events, messages, victimes, effectifs_mc…) ne lui ouvrent
--     donc RIEN en direct, ni en lecture ni en écriture — Track'Alerte ne voit
--     aucune différence. L'Edge Function `grist` refuse toute écriture
--     (codesDeMaSection exige section_courante()).
--   - Sa lecture passe uniquement par tracklog_squad_codes_region(), étendue
--     ci-dessous : pour un poste, résultat STRICTEMENT identique à avant ;
--     pour un compte direction actif, les sections de ses régions.
--   - Double authentification exigée CÔTÉ SERVEUR : tant que la session
--     n'est pas au niveau aal2 (code e-mail + code TOTP), la direction ne
--     reçoit aucune section, quel que soit ce que fait le navigateur.
--
--  Remplace la définition de tracklog_squad_codes_region() de
--  sections_lecture_region.sql : si ce dernier est rejoué, relancer ce
--  script ensuite (sinon la direction perd simplement son accès).
--
--  APRÈS ce script (tableau de bord Supabase) :
--   1. Authentication > Users > Add user > Create new user : l'adresse de la
--      personne, un mot de passe long et aléatoire jamais transmis (la
--      connexion se fait par code), « Auto Confirm User » coché.
--   2. Ajouter la ligne d'accès (adresse à remplacer) :
--        INSERT INTO acces_direction (utilisateur, nom)
--        SELECT id, 'Prénom NOM' FROM auth.users WHERE email = 'adresse@interieur.gouv.fr';
--   3. Couper l'accès sans supprimer le compte :
--        UPDATE acces_direction SET actif = false WHERE utilisateur = (SELECT id FROM auth.users WHERE email = '…');
-- =====================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS acces_direction (
  utilisateur uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  nom         text NOT NULL,
  regions     text[] NOT NULL DEFAULT ARRAY['Alpes', 'Pyrénées'],
  actif       boolean NOT NULL DEFAULT true,
  cree_le     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE acces_direction IS
  'Comptes nominatifs de la direction : lecture seule de Track''Log sur leurs régions, double authentification obligatoire. Jamais de ligne profils pour ces comptes.';

-- Aucune policy : la table n'est lisible que par les fonctions ci-dessous.
ALTER TABLE acces_direction ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON acces_direction FROM anon, authenticated;

/*
 * Régions du compte direction connecté — NULL pour un poste, pour un compte
 * désactivé, ou tant que la double authentification n'est pas faite (aal1).
 */
CREATE OR REPLACE FUNCTION direction_regions()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT d.regions
  FROM acces_direction d
  WHERE d.utilisateur = auth.uid()
    AND d.actif
    AND coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
$fn$;

/*
 * Pour l'écran de connexion de Track'Log : le compte connecté est-il un
 * compte direction actif ? Volontairement SANS exigence aal2 — l'appli doit
 * le savoir pour proposer l'étape TOTP. Ne renvoie que le nom et les
 * régions, jamais une donnée d'intervention.
 */
CREATE OR REPLACE FUNCTION tracklog_ma_direction()
RETURNS TABLE (nom text, regions text[])
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT d.nom, d.regions
  FROM acces_direction d
  WHERE d.utilisateur = auth.uid()
    AND d.actif
$fn$;

/*
 * Même fonction que dans sections_lecture_region.sql, plus la branche
 * direction. Pour un poste : direction_regions() vaut NULL, `= ANY (NULL)`
 * n'est jamais vrai, il reste exactement la région du poste. Pour la
 * direction : section_courante() vaut NULL (pas de profil), il reste les
 * régions de son accès.
 */
CREATE OR REPLACE FUNCTION tracklog_squad_codes_region()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT coalesce(array_agg(s.code), ARRAY[]::text[])
  FROM sections s
  WHERE s.region IS NOT NULL
    AND (
      s.region = (SELECT region FROM sections WHERE code = section_courante())
      OR s.region = ANY (direction_regions())
    )
$fn$;

REVOKE ALL ON FUNCTION direction_regions() FROM PUBLIC;
REVOKE ALL ON FUNCTION tracklog_ma_direction() FROM PUBLIC;
REVOKE ALL ON FUNCTION tracklog_squad_codes_region() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION direction_regions() TO authenticated;
GRANT EXECUTE ON FUNCTION tracklog_ma_direction() TO authenticated;
GRANT EXECUTE ON FUNCTION tracklog_squad_codes_region() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
