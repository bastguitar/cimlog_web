/**
 * Proxy Grist pour Track'Log — lecture (et écriture) des interventions
 * clôturées, sans jamais exposer la clé API Grist au navigateur.
 *
 * Track'Log va bientôt tourner sur un réseau administratif fermé, sans accès
 * direct à la base Track'Alerte : les interventions closes sont donc lues
 * depuis Grist (alimenté par pousser_intervention_grist, voir
 * grist_synchronisation*.sql côté track-alerte), jamais directement
 * depuis `events`/`victimes`.
 *
 * Portée par section : mêmes garde-fous que tracklog_evenements/tracklog_victimes
 * (voir sections_lecture_region.sql, cimlog_web). La RPC
 * tracklog_squad_codes_region() est appelée ICI, côté serveur, avec le jeton du
 * poste appelant (jamais avec le service_role) — jamais confiée au client.
 * Les squadCodes demandés sont toujours filtrés contre elle : un poste ne
 * peut donc jamais lire (ni modifier) une section hors de sa région, quel que
 * soit ce qu'il transmet en paramètre. Toute écriture passe en plus par
 * verifierEcritureAutorisee, qui revérifie la section ET le verrou
 * TOEnvoyeLe (une fiche dont le télégramme officiel est déjà parti ne peut
 * plus être modifiée par personne, y compris via un appel direct à cette
 * fonction) — y compris pour les victimes et l'effectif engagé, rattachés à
 * la même intervention.
 *
 * La clé Grist elle-même n'est jamais dans ce fichier : elle est lue à
 * chaque appel dans reglages_techniques (même table que
 * pousser_intervention_grist), via le service_role auto-injecté par le
 * runtime Supabase — rien à configurer en plus de ce qui existe déjà.
 *
 * DÉPLOIEMENT (tableau de bord Supabase, aucun outil local requis) :
 *   1. Edge Functions > Deploy a new function > nom : grist
 *   2. Coller ce fichier
 *   3. Laisser « Verify JWT » COCHÉE (à l'inverse de connexion_matricule) :
 *      l'appelant est toujours une session de poste déjà connectée, jamais
 *      un appareil sans session.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import JSZip from 'npm:jszip@3.10.1'

const url = Deno.env.get('SUPABASE_URL')!
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const service = createClient(url, serviceRoleKey)

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Toujours 200 côté transport, même en cas d'erreur applicative (motif +
// codeErreur dans le corps) : supabase-js traite tout statut non-2xx comme
// une erreur réseau générique (FunctionsHttpError) et n'expose pas le corps
// JSON qu'on aurait renvoyé — inutilisable pour distinguer un 409 (fiche
// figée) d'un 403 (hors région) côté appelant.
const reponse = (corps: unknown) =>
  new Response(JSON.stringify(corps), { status: 200, headers: { 'Content-Type': 'application/json', ...cors } })

class ErreurHttp extends Error {
  statut: number
  constructor(statut: number, message: string) {
    super(message)
    this.statut = statut
  }
}

// Ne change essentiellement jamais en cours de route — mise en cache pour
// la durée de vie de l'instance (les instances Edge Function sont réutilisées
// entre appels tant qu'elles restent "chaudes") pour éviter un aller-retour
// Postgres à chaque requête. Un redéploiement repart d'un cache vide.
let cleGristCache: { docId: string; docIdFormation: string | null; apiKey: string } | null = null

/**
 * Même table que pousser_intervention_grist — jamais de clé écrite dans ce fichier.
 * `docIdFormation` : document Grist SÉPARÉ des sections de formation (CNEAS, voir
 * grist_formation_cneas.sql côté Track'Alerte) — null s'il n'est pas configuré, ou s'il est
 * identique au vrai document par erreur (il ne doit jamais l'être).
 */
async function lireCleGrist() {
  if (cleGristCache) return cleGristCache
  const { data, error } = await service
    .from('reglages_techniques')
    .select('cle, valeur')
    .in('cle', ['grist_doc_id', 'grist_doc_id_formation', 'grist_api_key'])
  if (error) throw new ErreurHttp(500, `reglages_techniques : ${error.message}`)
  const parCle = Object.fromEntries((data ?? []).map((r: { cle: string; valeur: string }) => [r.cle, r.valeur]))
  if (!parCle.grist_doc_id || !parCle.grist_api_key) throw new ErreurHttp(500, 'Grist non configuré (reglages_techniques).')
  const formation = (parCle.grist_doc_id_formation as string | undefined)?.trim() || null
  cleGristCache = {
    docId: parCle.grist_doc_id as string,
    docIdFormation: formation && formation !== parCle.grist_doc_id ? formation : null,
    apiKey: parCle.grist_api_key as string,
  }
  return cleGristCache
}

// Sections de formation (sections.formation, ex. CRS74 = CNEAS) : interventions fictives de
// stagiaires, rangées dans le document Grist de formation, jamais dans le vrai, jamais vers Lars.
let codesFormationCache: Set<string> | null = null
async function lireCodesFormation() {
  if (codesFormationCache) return codesFormationCache
  const { data, error } = await service.from('sections').select('code').eq('formation', true)
  if (error) throw new ErreurHttp(500, `sections (formation) : ${error.message}`)
  codesFormationCache = new Set((data ?? []).map((s: { code: string }) => s.code))
  return codesFormationCache
}

/** Seul point de contact en LECTURE avec Grist — SQL paramétré, jamais fourni par le client. */
async function requeteGrist(docId: string, apiKey: string, sql: string, args: unknown[] = []) {
  const r = await fetch(`https://grist.numerique.gouv.fr/api/docs/${docId}/sql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ sql, args }),
  })
  if (!r.ok) throw new ErreurHttp(502, `Grist : ${r.status} ${await r.text()}`)
  const { records } = await r.json()
  return ((records ?? []) as Array<{ fields: Record<string, unknown> }>).map((rec) => rec.fields)
}

/** Modifie des lignes existantes. */
async function patchGrist(docId: string, apiKey: string, table: string, gristId: number, champs: Record<string, unknown>) {
  const r = await fetch(`https://grist.numerique.gouv.fr/api/docs/${docId}/tables/${table}/records`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ records: [{ id: gristId, fields: champs }] }),
  })
  if (!r.ok) throw new ErreurHttp(502, `Grist : ${r.status} ${await r.text()}`)
}

/** Ajoute une ligne — renvoie son id Grist interne. */
async function postGrist(docId: string, apiKey: string, table: string, champs: Record<string, unknown>) {
  const r = await fetch(`https://grist.numerique.gouv.fr/api/docs/${docId}/tables/${table}/records`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ records: [{ fields: champs }] }),
  })
  if (!r.ok) throw new ErreurHttp(502, `Grist : ${r.status} ${await r.text()}`)
  const { records } = await r.json()
  return records[0].id as number
}

/** Supprime des lignes par id Grist interne. */
async function deleteGrist(docId: string, apiKey: string, table: string, gristIds: number[]) {
  const r = await fetch(`https://grist.numerique.gouv.fr/api/docs/${docId}/tables/${table}/data/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(gristIds),
  })
  if (!r.ok) throw new ErreurHttp(502, `Grist : ${r.status} ${await r.text()}`)
}

// ---------------------------------------------------------------------------
// Champs SNOSM — une seule table [app-key, colonne Grist, type] par table
// Grist, utilisée à la fois pour lire (SELECT + mapping) et écrire (liste
// blanche + conversion) : évite que les quatre listes dérivent les unes des
// autres sur ~90 champs. Les colonnes Grist restent du texte (le vocabulaire
// fermé du SNOSM est imposé côté client via <select>, voir
// src/lib/optionsSnosm.js — cette Edge Function reste agnostique du contenu
// des menus déroulants, elle ne fait que transporter la valeur choisie).
// ---------------------------------------------------------------------------
type TypeChamp = 'text' | 'int' | 'numeric' | 'bool' | 'datetime'

const CHAMPS_SNOSM_INTERVENTION: Array<[string, string, TypeChamp]> = [
  ['snosm_numero_texte', 'SnosmNumeroTexte', 'text'],
  ['snosm_origine_alerte', 'SnosmOrigineAlerte', 'text'],
  ['snosm_origine_alerte_autre', 'SnosmOrigineAlerteAutre', 'text'],
  ['snosm_alerte_le', 'SnosmAlerteLe', 'datetime'],
  ['snosm_depart_le', 'SnosmDepartLe', 'datetime'],
  ['snosm_arrivee_lieux_le', 'SnosmArriveeLieuxLe', 'datetime'],
  ['snosm_fin_operation_le', 'SnosmFinOperationLe', 'datetime'],
  ['snosm_meteo', 'SnosmMeteo', 'text'],
  // Précisions libres d'un choix « Autre(s) » (Météo, Nature de l'activité) — remplacent « autre » sur le
  // TO seulement ; le choix fermé reste seul exporté vers le SNOSM (28/11/2026).
  ['snosm_meteo_autre', 'SnosmMeteoAutre', 'text'],
  ['snosm_activite_autre', 'SnosmActiviteAutre', 'text'],
  ['snosm_nature_operation', 'SnosmNatureOperation', 'text'],
  ['snosm_type_domaine', 'SnosmTypeDomaine', 'text'],
  ['snosm_encadrement', 'SnosmEncadrement', 'text'],
  ['snosm_diplome_encadrant', 'SnosmDiplomeEncadrant', 'text'],
  // Carte professionnelle de l'encadrant (encadrement professionnel) — validité en texte AAAA-MM-JJ
  // (comme DateNaissance). JAMAIS exportés vers le SNOSM (identifient l'encadrant), effacés à 10 ans
  // (COLONNES_INTERVENTION_A_ANONYMISER).
  ['snosm_carte_pro_validite', 'SnosmCarteProValidite', 'text'],
  ['snosm_carte_pro_numero', 'SnosmCarteProNumero', 'text'],
  ['snosm_localisation_piste', 'SnosmLocalisationPiste', 'text'],
  ['snosm_neige', 'SnosmNeige', 'text'],
  ['snosm_type_operation_moyens', 'SnosmTypeOperationMoyens', 'text'],
  ['snosm_ppsm', 'SnosmPPSM', 'text'],
  ['snosm_helicopteres', 'SnosmHelicopteres', 'text'],
  ['snosm_medicalisation', 'SnosmMedicalisation', 'text'],
  // Nom du médecin engagé — alimenté par Track'Alerte (rôle "Médecin" de l'effectif, main courante
  // pleine page, poussé à la clôture via pousser_intervention_grist, format "NOM Prénom" séparés par
  // ", " si plusieurs, NULL si non médicalisée ou aucun médecin déclaré ce jour-là pour la section).
  // JAMAIS exporté vers le SNOSM (voir COLONNES_EXPORT_INTERVENTION/construireAccident plus bas) —
  // nom de personnel CRS, même exclusion que Rédacteur/Signataire/Directeur d'enquête.
  ['snosm_medecin', 'SnosmMedecin', 'text'],
  ['snosm_equipes_cynophiles_crs', 'SnosmEquipesCynophilesCRS', 'int'],
  ['snosm_equipes_drones', 'SnosmEquipesDrones', 'int'],
  ['snosm_emploi_heli_saf', 'SnosmEmploiHeliSAFJustification', 'text'],
  ['snosm_gestes_secourisme', 'SnosmGestesSecourisme', 'text'],
  ['snosm_techniques_evacuation', 'SnosmTechniquesEvacuation', 'text'],
  ['snosm_renfort_gendarmes', 'SnosmRenfortGendarmes', 'int'],
  ['snosm_renfort_pompiers', 'SnosmRenfortPompiers', 'int'],
  ['snosm_renfort_pisteurs', 'SnosmRenfortPisteurs', 'int'],
  ['snosm_renfort_medecins', 'SnosmRenfortMedecins', 'int'],
  ['snosm_renfort_autres', 'SnosmRenfortAutres', 'int'],
  ['snosm_equipes_cynophiles_civiles', 'SnosmEquipesCynophilesCiviles', 'int'],
  ['snosm_equipes_cynophiles_gendarmerie', 'SnosmEquipesCynophilesGendarmerie', 'int'],
  ['snosm_equipes_cynophiles_pompiers', 'SnosmEquipesCynophilesPompiers', 'int'],
  ['snosm_equipes_cynophiles_pisteurs', 'SnosmEquipesCynophilesPisteurs', 'int'],
  ['snosm_suivi_judiciaire', 'SnosmSuiviJudiciaire', 'text'],
  ['snosm_directeur_enquete', 'SnosmDirecteurEnquete', 'text'],
  ['snosm_autre_service_enquete', 'SnosmAutreServiceEnquete', 'text'],
  ['snosm_autorites_avisees', 'SnosmAutoritesAvisees', 'text'],
  ['snosm_medias_informes', 'SnosmMediasInformes', 'text'],
  ['snosm_avis_divers', 'SnosmAvisDivers', 'text'],
  // Récit des circonstances à destination du SNOSM, écrit par l'agent (ce qui s'est passé et ce qui
  // a conduit à l'accident — demande explicite de Lars, 27/10/2026). Volontairement SÉPARÉ de
  // CirconstancesGenerales (= "Informations complémentaires" Track'Alerte, repères logistiques
  // terrain, souvent contaminé par des données personnelles — voir le commentaire au-dessus de
  // crs_accidents.circonstances, plus bas) : un champ propre à Track'Log, jamais écrit par
  // Track'Alerte, ne peut pas hériter de cette contamination.
  ['snosm_circonstances_recit', 'SnosmCirconstancesRecit', 'text'],
  ['snosm_redacteur', 'SnosmRedacteur', 'text'],
  ['snosm_signataire', 'SnosmSignataire', 'text'],
  // Contenu édité du TO (JSON) et date de dernière validation — posés par "Valider et créer le TO"
  // (voir telegrammeTO.js/ModaleTO.jsx). Pas de verrou associé : la fiche reste modifiable après
  // création du TO (décision utilisateur — la vraie synchronisation SNOSM vers Chamonix se fait
  // plusieurs jours après, on peut régénérer un TO à jour entre-temps).
  ['snosm_to_texte', 'SnosmTOTexte', 'text'],
  ['snosm_to_cree_le', 'SnosmTOCreeLe', 'datetime'],
  ['snosm_avalanche', 'SnosmAvalanche', 'bool'],
  ['snosm_avalanche_type', 'SnosmAvalancheType', 'text'],
  ['snosm_avalanche_taille', 'SnosmAvalancheTaille', 'text'],
  ['snosm_avalanche_niveau_risque', 'SnosmAvalancheNiveauRisque', 'text'],
  ['snosm_avalanche_declenchement_le', 'SnosmAvalancheDeclenchementLe', 'datetime'],
  ['snosm_avalanche_point_depart_gps', 'SnosmAvalanchePointDepartGPS', 'text'],
  // Passées en texte libre côté Grist aussi (colonnes Numeric -> Text) : cliquer un par un jusqu'à
  // 150 avec le compteur +/- n'était pas praticable, décision utilisateur de taper la valeur.
  ['snosm_avalanche_longueur', 'SnosmAvalancheLongueur', 'text'],
  ['snosm_avalanche_largeur_cassure', 'SnosmAvalancheLargeurCassure', 'text'],
  ['snosm_avalanche_hauteur_cassure', 'SnosmAvalancheHauteurCassure', 'text'],
  ['snosm_avalanche_largeur_depot', 'SnosmAvalancheLargeurDepot', 'text'],
  ['snosm_avalanche_altitude', 'SnosmAvalancheAltitude', 'text'],
  // Texte libre côté Grist aussi (Numeric -> Text), comme les 4 autres mesures du schéma d'avalanche
  // (voir plus bas) : maintenant saisie directement sur le schéma, pas au compteur +/-.
  ['snosm_avalanche_pente', 'SnosmAvalanchePente', 'text'],
  // Texte libre (Numeric -> Text) : même traitement que les autres mesures, saisie avec unité dans la case.
  ['snosm_avalanche_denivele', 'SnosmAvalancheDenivele', 'text'],
  ['snosm_avalanche_orientation', 'SnosmAvalancheOrientation', 'text'],
  ['snosm_avalanche_nb_impliques', 'SnosmAvalancheNombreImpliques', 'int'],
  ['snosm_avalanche_nb_victimes', 'SnosmAvalancheNombreVictimes', 'int'],
  ['snosm_avalanche_nb_blesses', 'SnosmAvalancheNombreBlesses', 'int'],
  ['snosm_avalanche_nb_indemnes', 'SnosmAvalancheNombreIndemnes', 'int'],
  ['snosm_avalanche_nb_decedes', 'SnosmAvalancheNombreDecedes', 'int'],
]

const CHAMPS_SNOSM_VICTIME: Array<[string, string, TypeChamp]> = [
  ['snosm_statut', 'SnosmStatut', 'text'],
  ['snosm_etat_medical', 'SnosmEtatMedical', 'text'],
  ['snosm_lieu_naissance', 'SnosmLieuNaissance', 'text'],
  ['snosm_profession', 'SnosmProfession', 'text'],
  ['snosm_demeurant', 'SnosmDemeurant', 'text'],
  ['snosm_localisation_blessure', 'SnosmLocalisationBlessure', 'text'],
  ['snosm_type_blessure', 'SnosmTypeBlessure', 'text'],
  ['snosm_commune', 'SnosmCommune', 'text'],
  ['snosm_pays', 'SnosmPays', 'text'],
  ['snosm_circonstances_liste', 'SnosmCirconstancesListe', 'text'],
  // Précisions libres d'un choix « Autre(s) » (blessures, circonstance) — TO seulement, pas d'export SNOSM.
  ['snosm_localisation_blessure_autre', 'SnosmLocalisationBlessureAutre', 'text'],
  ['snosm_type_blessure_autre', 'SnosmTypeBlessureAutre', 'text'],
  ['snosm_circonstances_liste_autre', 'SnosmCirconstancesListeAutre', 'text'],
  ['snosm_destination', 'SnosmDestination', 'text'],
  ['snosm_fin_prise_en_charge_le', 'SnosmFinPriseEnChargeLe', 'datetime'],
  ['snosm_avalanche_moyens_localisation', 'SnosmAvalancheMoyensLocalisation', 'text'],
  // Texte libre (Numeric -> Text) : saisie directe avec unité affichée dans la case, plus de compteur +/-.
  ['snosm_avalanche_distance_m', 'SnosmAvalancheDistanceM', 'text'],
  ['snosm_avalanche_profondeur_cm', 'SnosmAvalancheProfondeurCm', 'text'],
  ['snosm_avalanche_duree_mn', 'SnosmAvalancheDureeMn', 'text'],
  ['snosm_avalanche_bouchon_neige', 'SnosmAvalancheBouchonNeige', 'text'],
  ['snosm_avalanche_poche_air', 'SnosmAvalanchePocheAir', 'text'],
  ['snosm_avalanche_position1', 'SnosmAvalanchePosition1', 'text'],
  ['snosm_avalanche_position2', 'SnosmAvalanchePosition2', 'text'],
  ['snosm_avalanche_durete_neige', 'SnosmAvalancheDureteNeige', 'text'],
  ['snosm_avalanche_obstacles', 'SnosmAvalancheObstacles', 'text'],
  ['snosm_avalanche_environnement', 'SnosmAvalancheEnvironnement', 'text'],
  // DVA présent/en marche et Sac airbag : passés de case à cocher à radio oui/non (Bool -> Text),
  // pour un design harmonisé avec les autres radios de ce bloc.
  ['snosm_avalanche_dva_present', 'SnosmAvalancheDVAPresent', 'text'],
  ['snosm_avalanche_dva_en_marche', 'SnosmAvalancheDVAEnMarche', 'text'],
  // Pelle/Sonde/RECCO fusionnés dans un seul champ "Matériel utilisé" à choix multiple — remplace les
  // 3 cases à cocher séparées ci-dessus (colonnes SnosmAvalanchePelle/Sonde/RECCO laissées inutilisées
  // côté Grist plutôt que supprimées).
  ['snosm_avalanche_materiel', 'SnosmAvalancheMateriel', 'text'],
  ['snosm_avalanche_sac_airbag', 'SnosmAvalancheSacAirbag', 'text'],
  ['snosm_avalanche_marque_modele', 'SnosmAvalancheMarqueModele', 'text'],
  ['snosm_avalanche_alimentation', 'SnosmAvalancheAlimentation', 'text'],
  ['snosm_avalanche_gonflage', 'SnosmAvalancheGonflage', 'text'],
  ['snosm_avalanche_position_victime', 'SnosmAvalanchePositionVictime', 'text'],
  ['snosm_avalanche_sac_et_victime', 'SnosmAvalancheSacEtVictime', 'text'],
  // Bascule indépendante de la case "Avalanche" de l'onglet dédié — permet d'afficher le bloc avalanche
  // d'une victime sans devoir cocher la case au niveau de l'intervention entière.
  ['snosm_victime_avalanche', 'SnosmVictimeAvalanche', 'bool'],
  ['snosm_code_postal', 'SnosmCodePostal', 'text'],
]

const CHAMPS_EFFECTIF: Array<[string, string, TypeChamp]> = [
  ['role', 'Role', 'text'],
  ['personne', 'Personne', 'text'],
  ['depassement_horaire', 'DepassementHoraire', 'bool'],
  ['heure_depassement', 'HeureDepassement', 'datetime'],
  // Opération sur plusieurs jours (recherche, 27/11/2026, demande Lannemezan) : jours où la personne
  // était engagée, « AAAA-MM-JJ » séparés par des virgules. Vide = cas ordinaire (rien ne change).
  ['jours_engagement', 'JoursEngagement', 'text'],
]

function depuisGrist(valeur: unknown, type: TypeChamp) {
  if (type === 'bool') return Boolean(valeur)
  if (valeur == null || valeur === '') return null
  if (type === 'datetime') return new Date(Number(valeur) * 1000).toISOString()
  return valeur
}

function versGristValeur(valeur: unknown, type: TypeChamp) {
  if (type === 'datetime') return valeur ? Math.floor(new Date(valeur as string).getTime() / 1000) : null
  return valeur
}

const COLONNES_INTERVENTIONS = `id, EventId, Section, NumeroIntervention, Statut, ClotureLe, TOEnvoyeLe,
  OrigineAlerte, AlerteLe, DepartLe, ArriveeLe, FinLe, Massif, Departement, Commune, Lieu, TypeLocalisation, Altitude, CoordonneesGPS,
  TGI, RequerantNom, RequerantTelephone, ContreAppel, Activite, AccidentType, TypeOperation, Helicopter,
  MoyensEngages, SupportUnits, Secouristes, Meteo, Medicalisation, Infirmier, CirconstancesGenerales,
  RecherchePersonne, PersonneRechercheeNom, NombreVictimes, CosDuJour, TelephonisteDuJour, Regulation, ${CHAMPS_SNOSM_INTERVENTION.map(([, col]) => col).join(', ')}`

/** Même forme que l'ancien row Supabase `events` — pour ne rien changer côté Registre/CarteIGN/Stats/ModaleFiche. */
function versEvenementApp(
  f: Record<string, unknown>,
  victimesParEvent: Map<number, unknown[]>,
  effectifsParEvent: Map<number, unknown[]>
) {
  const [lat, lon] = String(f.CoordonneesGPS ?? '')
    .split(',')
    .map((x) => Number(x.trim()))
  const alerteLe = f.AlerteLe ? new Date(Number(f.AlerteLe) * 1000).toISOString() : null
  const eventId = f.EventId as number
  const base: Record<string, unknown> = {
    id: eventId,
    _gristId: f.id,
    local_id: f.NumeroIntervention,
    squad_code: f.Section,
    statut: f.Statut,
    com: f.Commune,
    lieu: f.Lieu,
    activity: f.Activite,
    accident_type: f.AccidentType,
    created_at: alerteLe,
    alert_at: alerteLe,
    alert_origin: f.OrigineAlerte,
    // Statuts terrain horodatés (main courante Track'Alerte, premier DEPART/ASL/FIN de l'intervention) — lecture seule, jamais réécrits d'ici.
    depart_le: depuisGrist(f.DepartLe, 'datetime'),
    arrivee_le: depuisGrist(f.ArriveeLe, 'datetime'),
    fin_le: depuisGrist(f.FinLe, 'datetime'),
    clotureLe: f.ClotureLe ? new Date(Number(f.ClotureLe) * 1000).toISOString() : null,
    toEnvoyeLe: f.TOEnvoyeLe ? new Date(Number(f.TOEnvoyeLe) * 1000).toISOString() : null,
    team: String(f.Secouristes ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    helicopter: f.Helicopter || null,
    county: f.Departement,
    massif: f.Massif,
    alt: f.Altitude,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    gps: f.CoordonneesGPS || null,
    tgi: f.TGI,
    type_localisation: f.TypeLocalisation,
    meteo: f.Meteo,
    requerant_nom: f.RequerantNom,
    requerant_telephone: f.RequerantTelephone,
    contre_appel: f.ContreAppel,
    description: f.CirconstancesGenerales,
    // depuisGrist(..., 'bool') plutôt qu'un passthrough brut : Grist renvoie ces deux colonnes en
    // 0/1 (pas un vrai booléen JS) via l'API SQL — un `{is_med && <Composant/>}` react affichait le
    // "0" littéral au lieu de rien du tout pour une intervention non médicalisée (bug remonté par
    // l'utilisateur, pastille MED du Registre : "Choucas 050" au lieu de "Choucas 05").
    is_med: depuisGrist(f.Medicalisation, 'bool'),
    infirmier: depuisGrist(f.Infirmier, 'bool'),
    support_units: f.SupportUnits,
    type_intervention: f.TypeOperation,
    moyens_engages: f.MoyensEngages,
    // Régulation alerte : fiche Track'Alerte clôturée sans aucun statut envoyé (aucun moyen CRS
    // engagé) — poussé par pousser_intervention_grist (regulation_grist.sql côté Track'Alerte).
    regulation: depuisGrist(f.Regulation, 'bool'),
    recherche_personne: f.RecherchePersonne,
    personne_recherchee_nom: f.PersonneRechercheeNom,
    // Renseignés par Track'Alerte seulement sur le premier secours clôturé de la journée pour cette
    // section (les suivants du même jour les laissent vides exprès) — voir cosTelephonisteDuJour
    // pour retrouver la valeur du jour quand elle est vide sur CETTE intervention précise.
    cos_du_jour: f.CosDuJour || null,
    telephoniste_du_jour: f.TelephonisteDuJour || null,
    victimes: victimesParEvent.get(eventId) ?? [],
    effectifs_engages: effectifsParEvent.get(eventId) ?? [],
  }
  for (const [appKey, gristCol, type] of CHAMPS_SNOSM_INTERVENTION) base[appKey] = depuisGrist(f[gristCol], type)
  return base
}

function versVictimeApp(f: Record<string, unknown>) {
  const base: Record<string, unknown> = {
    id: f.id,
    local_id: f.NumeroVictime,
    sexe: f.Sexe,
    age: f.Age,
    pathologie: f.Blessures,
    circonstances: f.Circonstances,
    cinetique: f.Cinetique,
    douleur: f.Douleur,
    nom: f.Nom,
    prenom: f.Prenom,
    date_naissance: f.DateNaissance || null,
    nationalite: f.Nationalite,
    telephone: f.Telephone,
    statut_personne: f.StatutPersonne,
    // Calculées à l'échelle de l'intervention côté Track'Alerte (pas par victime) — même valeur sur
    // toutes les lignes Victimes d'une fiche à plusieurs victimes. Correct dans l'immense majorité
    // des cas (une seule victime) ; à corriger à la main si plusieurs victimes d'une même
    // intervention sont parties vers des destinations différentes.
    destination_track_alerte: f.Destination || null,
    depose_le: depuisGrist(f.DeposeLe, 'datetime'),
    adresse_track_alerte: f.Adresse || null,
    lieu_naissance_track_alerte: f.LieuNaissance || null,
    commune_track_alerte: f.Commune || null,
    code_postal_track_alerte: f.CodePostal || null,
    // Pays de l'adresse (16/12/2026), distinct de la nationalité : libellé Track'Alerte, souvent avec
    // drapeau (« 🇬🇧 R.U. ») — ramené à la liste SNOSM par paysSnosmDepuis (optionsSnosm.js).
    pays_track_alerte: f.Pays || null,
    profession_track_alerte: f.Profession || null,
  }
  for (const [appKey, gristCol, type] of CHAMPS_SNOSM_VICTIME) base[appKey] = depuisGrist(f[gristCol], type)
  return base
}

function versEffectifApp(f: Record<string, unknown>) {
  const base: Record<string, unknown> = { id: f.id }
  for (const [appKey, gristCol, type] of CHAMPS_EFFECTIF) base[appKey] = depuisGrist(f[gristCol], type)
  return base
}

function groupeParEvenement<T>(lignes: Array<Record<string, unknown> & { EventId: number }>, versApp: (f: Record<string, unknown>) => T) {
  const parEvenement = new Map<number, T[]>()
  for (const f of lignes) {
    const eventId = f.EventId
    if (!parEvenement.has(eventId)) parEvenement.set(eventId, [])
    parEvenement.get(eventId)!.push(versApp(f))
  }
  return parEvenement
}

/**
 * Interventions + leurs victimes — deux requêtes lancées EN PARALLÈLE
 * (Promise.all), pas l'une après l'autre : la seconde ne dépend pas du
 * résultat de la première (on filtre les victimes par un JOIN sur les mêmes
 * critères Section/date plutôt que par une liste d'EventId récupérée
 * d'abord), ce qui évite un aller-retour réseau supplémentaire vers Grist à
 * chaque chargement du Registre/Carte IGN/Stats. L'effectif engagé n'est PAS
 * chargé ici (coûteux, inutile pour une liste) — seulement dans ficheEvenement.
 */
async function listerEvenements(
  docId: string,
  apiKey: string,
  squadCodes: string[],
  { debut, fin }: { debut?: string; fin?: string }
) {
  const placeholders = squadCodes.map(() => '?').join(', ')
  const args: unknown[] = [...squadCodes]
  let filtre = ` and Statut != 'brouillon'`
  if (debut) {
    filtre += ' and AlerteLe >= ?'
    args.push(Math.floor(new Date(debut).getTime() / 1000))
  }
  if (fin) {
    filtre += ' and AlerteLe < ?'
    args.push(Math.floor(new Date(fin).getTime() / 1000))
  }

  const [lignes, lignesVictimes, lignesEquipe] = await Promise.all([
    requeteGrist(
      docId,
      apiKey,
      `select ${COLONNES_INTERVENTIONS} from Interventions where Section in (${placeholders})${filtre} order by AlerteLe desc`,
      args
    ),
    requeteGrist(
      docId,
      apiKey,
      `select v.* from Victimes v join Interventions i on i.EventId = v.EventId where i.Section in (${placeholders})${filtre}`,
      args
    ),
    // Juste les noms et rôles de l'effectif CRS engagé saisi dans l'onglet SNOSM (30/11/2026) : la
    // colonne Équipe du Registre restait vide quand Track'Alerte n'avait pas d'équipe (Secouristes)
    // alors que la fiche en montrait une. Le reste de l'effectif (horaires) reste réservé à la fiche.
    requeteGrist(
      docId,
      apiKey,
      `select e.EventId, e.Personne, e.Role from EffectifsEngages e join Interventions i on i.EventId = e.EventId where i.Section in (${placeholders})${filtre} order by e.id`,
      args
    ).catch((e) => {
      // Complément d'affichage seulement : en cas d'échec, le Registre se charge quand même (équipe Track'Alerte seule).
      console.error('Effectif engagé non chargé pour le Registre :', e)
      return []
    }),
  ])
  const victimes = groupeParEvenement(lignesVictimes as Array<Record<string, unknown> & { EventId: number }>, versVictimeApp)
  const equipe = groupeParEvenement(lignesEquipe as Array<Record<string, unknown> & { EventId: number }>, (f) => ({
    personne: String(f.Personne ?? '').trim(),
    role: String(f.Role ?? '').trim(),
  }))
  // Registre : seulement ceux allés sur le terrain (30/11/2026, demandé). Le rôle est en principe
  // COS / Secouriste / Téléphoniste, mais les fonctions portent des noms différents selon les sections
  // (PERMANENCIER, So RADIO, ASTREINTE COS, Téléphoniste avec ou sans accent…) : on écarte tout ce qui
  // ressemble à un poste de commandement ou de transmissions, sans tenir compte des accents ni de la
  // casse ; le reste (Secouriste, vide…) est sur le terrain. Les écartés sont renvoyés à part, pour les
  // retirer aussi de l'équipe Track'Alerte s'ils y figurent.
  const surLeTerrain = (e: { role: string }) =>
    !/\b(cos|telephoniste|permanencier|radio)\b/.test(
      e.role.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    )
  const vide = new Map<number, unknown[]>()
  return lignes.map((f) => {
    const effectif = (equipe.get(f.EventId as number) ?? []).filter((e) => e.personne)
    return {
      ...versEvenementApp(f, victimes, vide),
      equipe_snosm: effectif.filter(surLeTerrain).map((e) => e.personne),
      equipe_hors_terrain: effectif.filter((e) => !surLeTerrain(e)).map((e) => e.personne),
    }
  })
}

async function ficheEvenement(docId: string, apiKey: string, squadCodes: string[], eventId: number) {
  const placeholders = squadCodes.map(() => '?').join(', ')
  const [lignesEvt, lignesVictimes, lignesEffectifs] = await Promise.all([
    requeteGrist(
      docId,
      apiKey,
      `select ${COLONNES_INTERVENTIONS} from Interventions where EventId = ? and Section in (${placeholders})`,
      [eventId, ...squadCodes]
    ),
    requeteGrist(docId, apiKey, `select * from Victimes where EventId = ?`, [eventId]),
    requeteGrist(docId, apiKey, `select * from EffectifsEngages where EventId = ?`, [eventId]),
  ])
  const f = lignesEvt[0]
  if (!f) return null
  const victimes = groupeParEvenement(lignesVictimes as Array<Record<string, unknown> & { EventId: number }>, versVictimeApp)
  const effectifs = groupeParEvenement(lignesEffectifs as Array<Record<string, unknown> & { EventId: number }>, versEffectifApp)
  return versEvenementApp(f, victimes, effectifs)
}

/** app-key -> colonne Grist, pour les champs modifiables de l'onglet Infos (Phase 2) + SNOSM. */
const CHAMPS_MODIFIABLES_INTERVENTION: Record<string, [string, TypeChamp]> = {
  alert_origin: ['OrigineAlerte', 'text'],
  requerant_nom: ['RequerantNom', 'text'],
  requerant_telephone: ['RequerantTelephone', 'text'],
  contre_appel: ['ContreAppel', 'text'],
  personne_recherchee_nom: ['PersonneRechercheeNom', 'text'],
  county: ['Departement', 'text'],
  massif: ['Massif', 'text'],
  alt: ['Altitude', 'text'],
  tgi: ['TGI', 'text'],
  type_localisation: ['TypeLocalisation', 'text'],
  meteo: ['Meteo', 'text'],
  type_intervention: ['TypeOperation', 'text'],
  activity: ['Activite', 'text'],
  helicopter: ['Helicopter', 'text'],
  support_units: ['SupportUnits', 'text'],
  is_med: ['Medicalisation', 'bool'],
  infirmier: ['Infirmier', 'bool'],
  description: ['CirconstancesGenerales', 'text'],
  com: ['Commune', 'text'],
  lieu: ['Lieu', 'text'],
  // Coordonnées GPS modifiables depuis la fiche SNOSM (champ Localisation, degrés décimaux).
  gps: ['CoordonneesGPS', 'text'],
}
for (const [appKey, gristCol, type] of CHAMPS_SNOSM_INTERVENTION) CHAMPS_MODIFIABLES_INTERVENTION[appKey] = [gristCol, type]

// nom/prenom/date_naissance/sexe/nationalite/telephone/age : connus via Track'Alerte mais désormais
// modifiables aussi depuis l'onglet Impliqué (décision utilisateur — corrige une saisie erronée à
// la prise d'appel). Volontairement PAS pathologie/circonstances/cinetique/douleur, retirés de cet
// onglet (redondants avec Circonstances SNOSM et le compte-rendu généré automatiquement).
const CHAMPS_MODIFIABLES_VICTIME: Record<string, [string, TypeChamp]> = {
  nom: ['Nom', 'text'],
  prenom: ['Prenom', 'text'],
  date_naissance: ['DateNaissance', 'text'],
  sexe: ['Sexe', 'text'],
  nationalite: ['Nationalite', 'text'],
  telephone: ['Telephone', 'text'],
  age: ['Age', 'int'],
}
for (const [appKey, gristCol, type] of CHAMPS_SNOSM_VICTIME) CHAMPS_MODIFIABLES_VICTIME[appKey] = [gristCol, type]

const CHAMPS_MODIFIABLES_EFFECTIF: Record<string, [string, TypeChamp]> = {}
for (const [appKey, gristCol, type] of CHAMPS_EFFECTIF) CHAMPS_MODIFIABLES_EFFECTIF[appKey] = [gristCol, type]

function traduireChamps(champsDemandes: Record<string, unknown>, dictionnaire: Record<string, [string, TypeChamp]>) {
  const champs: Record<string, unknown> = {}
  for (const [cle, valeur] of Object.entries(champsDemandes ?? {})) {
    const entree = dictionnaire[cle]
    if (entree) champs[entree[0]] = versGristValeur(valeur, entree[1])
  }
  return champs
}

/** Actions qui modifient une fiche — réservées à la section du poste connecté (voir codesDeMaSection). */
const ACTIONS_ECRITURE = new Set([
  'updateIntervention',
  'updateVictime',
  'ajouterVictime',
  'ajouterEffectif',
  'modifierEffectif',
  'supprimerEffectif',
])

/**
 * Codes de la section du poste appelant : sa section mère (parent_code, ou lui-même) et tous les
 * postes rattachés à cette mère. Un poste secondaire (Modane, Luchon…) peut donc modifier les fiches
 * de sa mère et des postes frères, mais jamais celles d'une autre section de la région.
 * section_courante() est lue avec le jeton de l'appelant, jamais fournie par le client.
 */
async function codesDeMaSection(commeAppelant: ReturnType<typeof createClient>): Promise<string[]> {
  const { data: maSection, error } = await commeAppelant.rpc('section_courante')
  if (error || !maSection) throw new ErreurHttp(401, 'Poste non identifié.')
  const { data: moi, error: erreurMoi } = await service.from('sections').select('code, parent_code').eq('code', maSection).single()
  if (erreurMoi || !moi) throw new ErreurHttp(403, 'Section inconnue.')
  const mere = moi.parent_code ?? moi.code
  const { data: groupe, error: erreurGroupe } = await service
    .from('sections')
    .select('code')
    .or(`code.eq.${mere},parent_code.eq.${mere}`)
  if (erreurGroupe) throw new ErreurHttp(500, `Sections : ${erreurGroupe.message}`)
  return (groupe ?? []).map((s) => s.code as string)
}

/** Charge la ligne d'intervention et vérifie section + verrou — jamais confié au client. Sert de garde-fou pour TOUTE écriture liée à cette intervention (elle-même, ses victimes, son effectif). */
async function verifierEcritureAutorisee(docId: string, apiKey: string, squadCodes: string[], eventId: number) {
  const placeholders = squadCodes.map(() => '?').join(', ')
  const [f] = await requeteGrist(
    docId,
    apiKey,
    `select id, Section, TOEnvoyeLe from Interventions where EventId = ? and Section in (${placeholders})`,
    [eventId, ...squadCodes]
  )
  if (!f) throw new ErreurHttp(403, 'Hors de votre région.')
  if (f.TOEnvoyeLe) throw new ErreurHttp(409, 'Télégramme officiel déjà envoyé — fiche figée.')
  return f
}

async function updateIntervention(
  docId: string,
  apiKey: string,
  squadCodes: string[],
  eventId: number,
  champsDemandes: Record<string, unknown>
) {
  const ligne = await verifierEcritureAutorisee(docId, apiKey, squadCodes, eventId)
  const champs = traduireChamps(champsDemandes, CHAMPS_MODIFIABLES_INTERVENTION)
  if (Object.keys(champs).length === 0) throw new ErreurHttp(400, 'Aucun champ modifiable fourni.')
  await patchGrist(docId, apiKey, 'Interventions', ligne.id as number, champs)
}

/** Vérifie qu'une victime appartient bien à l'intervention (jamais confié au client) avant de la modifier/supprimer. */
async function verifierVictimeDeEvenement(docId: string, apiKey: string, victimeId: number, eventId: number) {
  const [v] = await requeteGrist(docId, apiKey, `select id from Victimes where id = ? and EventId = ?`, [victimeId, eventId])
  if (!v) throw new ErreurHttp(403, "Cette victime n'appartient pas à cette intervention.")
}

async function updateVictime(
  docId: string,
  apiKey: string,
  squadCodes: string[],
  eventId: number,
  victimeId: number,
  champsDemandes: Record<string, unknown>
) {
  await verifierEcritureAutorisee(docId, apiKey, squadCodes, eventId)
  await verifierVictimeDeEvenement(docId, apiKey, victimeId, eventId)
  const champs = traduireChamps(champsDemandes, CHAMPS_MODIFIABLES_VICTIME)
  if (Object.keys(champs).length === 0) throw new ErreurHttp(400, 'Aucun champ modifiable fourni.')
  await patchGrist(docId, apiKey, 'Victimes', victimeId, champs)
}

/** Ajoute un impliqué saisi à la main (pas connu de Track'Alerte) — champs vides, tous modifiables ensuite comme n'importe quelle victime. */
async function ajouterVictime(docId: string, apiKey: string, squadCodes: string[], eventId: number) {
  await verifierEcritureAutorisee(docId, apiKey, squadCodes, eventId)
  const existantes = await requeteGrist(docId, apiKey, `select NumeroVictime from Victimes where EventId = ?`, [eventId])
  const prochainNumero = 1 + Math.max(0, ...existantes.map((v) => Number(v.NumeroVictime) || 0))
  const gristId = await postGrist(docId, apiKey, 'Victimes', { EventId: eventId, NumeroVictime: prochainNumero })
  return gristId
}

/**
 * Retire un impliqué ajouté par erreur (30/12/2026, remonté par une section :
 * une victime ou un témoin en trop ne pouvait pas être retiré en rédigeant le
 * TO). Mêmes garde-fous que pour le modifier : section, fiche non figée,
 * impliqué bien rattaché à cette intervention. Les autres gardent leur numéro.
 */
async function supprimerVictime(docId: string, apiKey: string, squadCodes: string[], eventId: number, victimeId: number) {
  await verifierEcritureAutorisee(docId, apiKey, squadCodes, eventId)
  await verifierVictimeDeEvenement(docId, apiKey, victimeId, eventId)
  await deleteGrist(docId, apiKey, 'Victimes', [victimeId])
}

async function listerEffectifs(docId: string, apiKey: string, squadCodes: string[], eventId: number) {
  await verifierEcritureAutorisee(docId, apiKey, squadCodes, eventId).catch(() => {
    // Lecture seule tolérée même fiche figée — seule l'écriture doit être bloquée.
  })
  const lignes = await requeteGrist(docId, apiKey, `select * from EffectifsEngages where EventId = ?`, [eventId])
  return lignes.map(versEffectifApp)
}

async function ajouterEffectif(
  docId: string,
  apiKey: string,
  squadCodes: string[],
  eventId: number,
  champsDemandes: Record<string, unknown>
) {
  await verifierEcritureAutorisee(docId, apiKey, squadCodes, eventId)
  const champs = traduireChamps(champsDemandes, CHAMPS_MODIFIABLES_EFFECTIF)
  const gristId = await postGrist(docId, apiKey, 'EffectifsEngages', { EventId: eventId, ...champs })
  return gristId
}

async function modifierEffectif(
  docId: string,
  apiKey: string,
  squadCodes: string[],
  eventId: number,
  effectifId: number,
  champsDemandes: Record<string, unknown>
) {
  await verifierEcritureAutorisee(docId, apiKey, squadCodes, eventId)
  const [e] = await requeteGrist(docId, apiKey, `select id from EffectifsEngages where id = ? and EventId = ?`, [effectifId, eventId])
  if (!e) throw new ErreurHttp(403, "Cet effectif n'appartient pas à cette intervention.")
  const champs = traduireChamps(champsDemandes, CHAMPS_MODIFIABLES_EFFECTIF)
  if (Object.keys(champs).length === 0) throw new ErreurHttp(400, 'Aucun champ modifiable fourni.')
  await patchGrist(docId, apiKey, 'EffectifsEngages', effectifId, champs)
}

async function supprimerEffectif(docId: string, apiKey: string, squadCodes: string[], eventId: number, effectifId: number) {
  await verifierEcritureAutorisee(docId, apiKey, squadCodes, eventId)
  const [e] = await requeteGrist(docId, apiKey, `select id from EffectifsEngages where id = ? and EventId = ?`, [effectifId, eventId])
  if (!e) throw new ErreurHttp(403, "Cet effectif n'appartient pas à cette intervention.")
  await deleteGrist(docId, apiKey, 'EffectifsEngages', [effectifId])
}

/**
 * Référentiels hélicoptères/activités — poussés automatiquement par Track'Alerte
 * (déclencheur Postgres sur ref_helico/ref_activites + fonction Edge dédiée,
 * voir pousser_referentiel.js côté track-alerte) dans ReferentielHelicos/
 * ReferentielActivites. Track'Alerte fait foi : Track'Log ne garde plus aucune copie
 * en dur de ces deux listes, juste ce miroir, filtré sur les lignes actives et
 * trié dans l'ordre attendu par l'appli d'origine.
 */
async function listerReferentiels(docId: string, apiKey: string) {
  const [helicos, activites] = await Promise.all([
    requeteGrist(docId, apiKey, `select Nom from ReferentielHelicos where Actif = ? order by Ordre`, [true]),
    requeteGrist(docId, apiKey, `select Nom from ReferentielActivites where Actif = ? order by Ordre`, [true]),
  ])
  return {
    helicopteres: helicos.map((r) => r.Nom as string),
    activites: activites.map((r) => r.Nom as string),
  }
}

/**
 * Grade (rang police) de chaque secouriste, pour préfixer son nom partout où il est proposé/inscrit
 * (Effectif CRS engagé, Rédacteur, Signataire, Directeur d'enquête — décision utilisateur,
 * 02/10/2026). Posé sur `matricules_secouristes` (voir sql/grade_secouristes.sql côté
 * track-alerte), PAS l'annuaire (projet Supabase séparé) — cette table n'a aucune politique
 * RLS (accès normalement réservé à la fonction Edge connexion_matricule), lue ici via le
 * service_role comme pour reglages_techniques. On ne renvoie QUE secouriste_id/grade — jamais le
 * matricule lui-même ni les autres colonnes de cette table.
 */
async function chargerGrades() {
  const { data, error } = await service.from('matricules_secouristes').select('secouriste_id, grade').not('grade', 'is', null)
  if (error) throw new ErreurHttp(500, `matricules_secouristes : ${error.message}`)
  const grades: Record<string, string> = {}
  for (const r of (data ?? []) as Array<{ secouriste_id: string | null; grade: string }>) {
    if (r.secouriste_id) grades[r.secouriste_id] = r.grade
  }
  return grades
}

// ---------------------------------------------------------------------------
// Tables de référence recopiées dans Grist (demandé le 16/12/2026) — pour que Track'Log puisse
// quitter Supabase (projet d'hébergement sur l'intranet police) en n'y laissant que
// l'identification : postes, destinations d'évacuation, annuaire + grades, effectifs de
// permanence. Supabase reste la SOURCE (Track'Alerte et le national matériel les écrivent) ; les
// tables Ref* de Grist ne sont qu'un miroir, réécrit par synchroniserReferentiels (job planifié,
// voir sql/referentiels_grist.sql) et lu par lireTablesReference / effectifsDuJourGrist. Ne jamais
// les modifier à la main dans Grist : la synchro suivante écraserait la modification.
//
// Synchro par différence (ajouts, modifications, suppressions seulement) : une synchro sans
// changement n'écrit rien dans Grist, et n'allonge donc pas l'historique du document.
// ---------------------------------------------------------------------------

// DateTime : secondes depuis 1970 (avec les millisecondes), comparées comme un nombre.
type TypeColonneRef = 'Text' | 'Numeric' | 'Int' | 'Bool' | 'DateTime:Europe/Paris'
type LigneRef = Record<string, unknown>
type ConfigReferentiel = {
  table: string
  cle: string
  colonnes: Record<string, TypeColonneRef>
  lire: () => Promise<LigneRef[]>
}

const texte = (v: unknown) => (v === null || v === undefined ? '' : String(v))
const nombreOuNull = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))
const videVersNull = (v: unknown) => (v === null || v === undefined || v === '' ? null : v)

/** Toutes les lignes d'une table Supabase, par pages : chaque réponse est plafonnée à 1 000 lignes. */
async function toutesLesLignes(
  table: string,
  colonnes: string,
  tri: string,
  // deno-lint-ignore no-explicit-any
  filtre?: (q: any) => any
): Promise<LigneRef[]> {
  const lignes: LigneRef[] = []
  const page = 1000
  for (let debut = 0; ; debut += page) {
    let q = service.from(table).select(colonnes).order(tri, { ascending: true }).range(debut, debut + page - 1)
    if (filtre) q = filtre(q)
    const { data, error } = await q
    if (error) throw new ErreurHttp(500, `${table} : ${error.message}`)
    lignes.push(...((data ?? []) as LigneRef[]))
    if (!data || data.length < page) return lignes
  }
}

const REFERENTIELS: ConfigReferentiel[] = [
  {
    table: 'RefSections',
    cle: 'Code',
    colonnes: {
      Code: 'Text', Nom: 'Text', Identifiant: 'Text', Groupe: 'Text', ParentCode: 'Text', Region: 'Text',
      Lat: 'Numeric', Lon: 'Numeric', Zoom: 'Int', Formation: 'Bool', AnnuaireSectionId: 'Text',
    },
    lire: async () =>
      (await toutesLesLignes('sections', 'code, nom, identifiant, groupe, parent_code, region, lat, lon, zoom, formation, annuaire_section_id', 'code')).map((s) => ({
        Code: texte(s.code), Nom: texte(s.nom), Identifiant: texte(s.identifiant), Groupe: texte(s.groupe),
        ParentCode: texte(s.parent_code), Region: texte(s.region), Lat: nombreOuNull(s.lat), Lon: nombreOuNull(s.lon),
        Zoom: nombreOuNull(s.zoom), Formation: Boolean(s.formation), AnnuaireSectionId: texte(s.annuaire_section_id),
      })),
  },
  {
    table: 'RefDestinationsEvac',
    cle: 'DestinationId',
    colonnes: { DestinationId: 'Text', Nom: 'Text', Ordre: 'Int', Groupe: 'Text', Lat: 'Numeric', Lon: 'Numeric', Actif: 'Bool' },
    lire: async () =>
      (await toutesLesLignes('ref_destinations_evac', 'id, nom, ordre, groupe, lat, lon, actif', 'id')).map((d) => ({
        DestinationId: texte(d.id), Nom: texte(d.nom), Ordre: nombreOuNull(d.ordre), Groupe: texte(d.groupe),
        Lat: nombreOuNull(d.lat), Lon: nombreOuNull(d.lon), Actif: Boolean(d.actif),
      })),
  },
  {
    // Annuaire des personnels (miroir quotidien de la base matériel, voir src/lib/annuaire.js) avec,
    // sur la même ligne, le nom de la section d'affectation et le grade (matricules_secouristes).
    // Jamais l'e-mail, le mot de passe ni le matricule : ils ne sont pas lus ici.
    table: 'RefAnnuaire',
    cle: 'AnnuaireId',
    colonnes: { AnnuaireId: 'Text', Nom: 'Text', Prenom: 'Text', TypePersonnel: 'Text', SectionId: 'Text', Section: 'Text', Grade: 'Text' },
    lire: async () => {
      const [personnes, sectionsAnnuaire, grades] = await Promise.all([
        toutesLesLignes('annuaire_personnel', 'id, nom, prenom, type_personnel, section_id', 'id'),
        toutesLesLignes('annuaire_sections_externes', 'id, nom', 'id'),
        toutesLesLignes('matricules_secouristes', 'secouriste_id, grade', 'secouriste_id', (q) => q.not('grade', 'is', null)),
      ])
      const nomDeSection = new Map(sectionsAnnuaire.map((s) => [texte(s.id), texte(s.nom)]))
      const gradeDe = new Map(grades.filter((g) => g.secouriste_id).map((g) => [texte(g.secouriste_id), texte(g.grade)]))
      return personnes.map((p) => ({
        AnnuaireId: texte(p.id), Nom: texte(p.nom), Prenom: texte(p.prenom), TypePersonnel: texte(p.type_personnel),
        SectionId: texte(p.section_id), Section: nomDeSection.get(texte(p.section_id)) ?? '', Grade: gradeDe.get(texte(p.id)) ?? '',
      }))
    },
  },
  {
    // Effectifs de permanence (main courante de Track'Alerte) des 400 derniers jours : Track'Log ne
    // s'en sert que pour proposer l'effectif du jour d'une fiche, remplie au plus tard quelques
    // semaines après. Jour en texte « AAAA-MM-JJ » : pas de fuseau horaire à interpréter.
    table: 'RefEffectifsPermanence',
    cle: 'EffectifId',
    colonnes: { EffectifId: 'Text', SectionCode: 'Text', Jour: 'Text', Role: 'Text', Nom: 'Text', SecouristeId: 'Text', Ordre: 'Int' },
    lire: async () => {
      const limite = new Date(Date.now() - 400 * 24 * 3600 * 1000).toISOString().slice(0, 10)
      return (await toutesLesLignes('effectifs_mc', 'id, section_code, jour, role, nom, secouriste_id, ordre', 'id', (q) => q.gte('jour', limite))).map((e) => ({
        EffectifId: texte(e.id), SectionCode: texte(e.section_code), Jour: texte(e.jour), Role: texte(e.role),
        Nom: texte(e.nom), SecouristeId: texte(e.secouriste_id), Ordre: nombreOuNull(e.ordre),
      }))
    },
  },
]

/** Même valeur des deux côtés ? Grist rend '' pour un texte vide, null ou 0/1 selon le type. */
function memeValeur(a: unknown, b: unknown, type: TypeColonneRef) {
  if (type === 'Text') return texte(a) === texte(b)
  if (type === 'Bool') return Boolean(a) === Boolean(b)
  // Nombre vide : Grist peut le rendre 0 plutôt que null — les deux valent « vide » ici.
  if ((type === 'Int' || type === 'Numeric') && !Number(a) && !Number(b)) return true
  const na = nombreOuNull(a)
  const nb = nombreOuNull(b)
  return na === nb || (na !== null && nb !== null && Math.abs(na - nb) < 1e-9)
}

const enTetesGrist = (apiKey: string) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` })

/** Crée la table Grist si elle n'existe pas, et ajoute les colonnes qui lui manquent. */
async function assurerTableGrist(docId: string, apiKey: string, config: Pick<ConfigReferentiel, 'table' | 'colonnes'>) {
  const base = `https://grist.numerique.gouv.fr/api/docs/${docId}/tables`
  const colonnes = (ids: string[]) => ids.map((id) => ({ id, fields: { label: id, type: config.colonnes[id] } }))
  const r = await fetch(`${base}/${config.table}/columns`, { headers: enTetesGrist(apiKey) })
  if (r.status === 404 || r.status === 400) {
    const creation = await fetch(base, {
      method: 'POST',
      headers: enTetesGrist(apiKey),
      body: JSON.stringify({ tables: [{ id: config.table, columns: colonnes(Object.keys(config.colonnes)) }] }),
    })
    if (!creation.ok) throw new ErreurHttp(502, `Grist (création ${config.table}) : ${creation.status} ${await creation.text()}`)
    return
  }
  if (!r.ok) throw new ErreurHttp(502, `Grist (${config.table}) : ${r.status} ${await r.text()}`)
  const { columns } = (await r.json()) as { columns: Array<{ id: string }> }
  const existantes = new Set(columns.map((c) => c.id))
  const manquantes = Object.keys(config.colonnes).filter((id) => !existantes.has(id))
  if (manquantes.length === 0) return
  const ajout = await fetch(`${base}/${config.table}/columns`, {
    method: 'POST',
    headers: enTetesGrist(apiKey),
    body: JSON.stringify({ columns: colonnes(manquantes) }),
  })
  if (!ajout.ok) throw new ErreurHttp(502, `Grist (colonnes ${config.table}) : ${ajout.status} ${await ajout.text()}`)
}

/** Envoie une requête Grist par paquets de 500 lignes. */
async function parPaquets<T>(elements: T[], envoyer: (paquet: T[]) => Promise<Response>, quoi: string) {
  for (let i = 0; i < elements.length; i += 500) {
    const r = await envoyer(elements.slice(i, i + 500))
    if (!r.ok) throw new ErreurHttp(502, `Grist (${quoi}) : ${r.status} ${await r.text()}`)
  }
}

async function synchroniserTable(docId: string, apiKey: string, config: ConfigReferentiel) {
  const source = await config.lire()
  await assurerTableGrist(docId, apiKey, config)

  const url = `https://grist.numerique.gouv.fr/api/docs/${docId}/tables/${config.table}`
  const r = await fetch(`${url}/records`, { headers: enTetesGrist(apiKey) })
  if (!r.ok) throw new ErreurHttp(502, `Grist (lecture ${config.table}) : ${r.status} ${await r.text()}`)
  const { records } = (await r.json()) as { records: Array<{ id: number; fields: LigneRef }> }

  // Garde-fou : une source vide ou réduite de plus de moitié est une panne côté Supabase (comme
  // pour synchroniser_annuaire_personnel), pas une vraie suppression — on ne touche à rien.
  if (records.length > 0 && source.length < records.length / 2) {
    throw new ErreurHttp(500, `${config.table} : ${source.length} lignes lues contre ${records.length} dans Grist, synchro annulée par prudence.`)
  }

  return await ecrireDifferences(docId, apiKey, config, source, records)
}

/**
 * Écrit dans Grist ce qui diffère entre `source` (les lignes voulues) et `records` (les lignes
 * Grist correspondantes, avec leur id) : ajouts, modifications, suppressions — rien d'autre.
 * Une ligne Grist sans clé, en double, ou absente de la source est supprimée.
 */
async function ecrireDifferences(
  docId: string,
  apiKey: string,
  config: Pick<ConfigReferentiel, 'table' | 'cle' | 'colonnes'>,
  source: LigneRef[],
  records: Array<{ id: number; fields: LigneRef }>
) {
  const url = `https://grist.numerique.gouv.fr/api/docs/${docId}/tables/${config.table}`
  const existantes = new Map<string, { id: number; fields: LigneRef }>()
  const aSupprimer: number[] = []
  for (const rec of records) {
    const cle = texte(rec.fields[config.cle])
    if (!cle || existantes.has(cle)) aSupprimer.push(rec.id)
    else existantes.set(cle, rec)
  }

  const ajouts: Array<{ fields: LigneRef }> = []
  const modifications: Array<{ id: number; fields: LigneRef }> = []
  const vues = new Set<string>()
  for (const ligne of source) {
    const cle = texte(ligne[config.cle])
    if (!cle || vues.has(cle)) continue
    vues.add(cle)
    const existante = existantes.get(cle)
    if (!existante) ajouts.push({ fields: ligne })
    else if (Object.entries(config.colonnes).some(([col, type]) => !memeValeur(existante.fields[col], ligne[col], type))) {
      modifications.push({ id: existante.id, fields: ligne })
    }
  }
  for (const [cle, rec] of existantes) if (!vues.has(cle)) aSupprimer.push(rec.id)

  const enTetes = enTetesGrist(apiKey)
  await parPaquets(ajouts, (p) => fetch(`${url}/records`, { method: 'POST', headers: enTetes, body: JSON.stringify({ records: p }) }), `ajout ${config.table}`)
  await parPaquets(modifications, (p) => fetch(`${url}/records`, { method: 'PATCH', headers: enTetes, body: JSON.stringify({ records: p }) }), `modification ${config.table}`)
  await parPaquets(aSupprimer, (p) => fetch(`${url}/data/delete`, { method: 'POST', headers: enTetes, body: JSON.stringify(p) }), `suppression ${config.table}`)

  return { lignes: vues.size, ajouts: ajouts.length, modifications: modifications.length, suppressions: aSupprimer.length }
}

/** Recopie toutes les tables de référence ; l'échec d'une table n'empêche pas les autres. */
async function synchroniserReferentiels(docId: string, apiKey: string) {
  const resultats: Record<string, unknown> = {}
  for (const config of REFERENTIELS) {
    try {
      resultats[config.table] = await synchroniserTable(docId, apiKey, config)
    } catch (e) {
      resultats[config.table] = { erreur: (e as Error).message }
    }
  }
  return resultats
}

/**
 * Postes, destinations d'évacuation et annuaire (avec grade et nom de section), lus dans le miroir
 * Grist, aux noms de colonnes de Supabase : l'appli les traite comme avant. Une table encore vide
 * (synchro pas encore passée) renvoie une erreur 503 : l'appli relit alors Supabase.
 */
async function lireTablesReference(docId: string, apiKey: string) {
  const [sections, destinations, annuaire] = await Promise.all([
    requeteGrist(docId, apiKey, `select Code, Nom, Groupe, ParentCode, Region, Lat, Lon, Zoom, Formation, AnnuaireSectionId from RefSections`),
    requeteGrist(docId, apiKey, `select Nom, Ordre, Groupe, Actif from RefDestinationsEvac`),
    requeteGrist(docId, apiKey, `select AnnuaireId, Nom, Prenom, TypePersonnel, SectionId, Section, Grade from RefAnnuaire`),
  ])
  if (sections.length === 0 || destinations.length === 0 || annuaire.length === 0) {
    throw new ErreurHttp(503, 'Tables de référence pas encore recopiées dans Grist.')
  }
  return {
    sections: sections.map((s) => ({
      code: s.Code, nom: s.Nom, groupe: videVersNull(s.Groupe), parent_code: videVersNull(s.ParentCode),
      region: videVersNull(s.Region), lat: nombreOuNull(s.Lat), lon: nombreOuNull(s.Lon), zoom: nombreOuNull(s.Zoom),
      formation: Boolean(s.Formation), annuaire_section_id: videVersNull(s.AnnuaireSectionId),
    })),
    destinations: destinations.map((d) => ({ nom: d.Nom, ordre: nombreOuNull(d.Ordre), groupe: videVersNull(d.Groupe), actif: Boolean(d.Actif) })),
    annuaire: annuaire.map((p) => ({
      id: p.AnnuaireId, nom: p.Nom, prenom: videVersNull(p.Prenom), type_personnel: videVersNull(p.TypePersonnel),
      section_id: videVersNull(p.SectionId), section: videVersNull(p.Section), grade: videVersNull(p.Grade),
    })),
  }
}

/** Effectif de permanence d'un poste pour un jour (« AAAA-MM-JJ »), lu dans le miroir Grist. */
async function effectifsDuJourGrist(docId: string, apiKey: string, section: string, jour: string) {
  const lignes = await requeteGrist(
    docId,
    apiKey,
    `select EffectifId, Role, Nom, SecouristeId, Ordre from RefEffectifsPermanence where SectionCode = ? and Jour = ? order by Ordre`,
    [section, jour]
  )
  return lignes.map((e) => ({
    id: e.EffectifId, role: e.Role, nom: e.Nom, secouriste_id: videVersNull(e.SecouristeId), ordre: nombreOuNull(e.Ordre),
  }))
}

// ---------------------------------------------------------------------------
// Main courante de Track'Alerte recopiée dans Grist (demandé le 16/12/2026) : Track'Log la montre en
// lecture seule (onglet « Main courante », src/pages/MainCourante.jsx), à la place de l'export PDF
// de Track'Alerte. Une fois la copie faite, les messages anciens pourront être purgés de Supabase
// (données personnelles hors de la zone sécurisée) sans que Track'Log les perde.
//
// Table Grist MainCourante, une ligne par message, telle que l'écran de Track'Alerte l'affiche
// (prises d'intervention fondues en « Secouristes X / Y avisés… », en-tête de brouillon retiré) ;
// Postes = la ou les mains courantes où le message apparaît (« ,CRS73,CRS73M, »), calculées avec
// les règles de Track'Alerte (renforts, transmissions, famille de postes, ligne d'alerte) : c'est
// sur elle que se fait le filtrage par poste à la lecture.
//
// Synchro par FENÊTRE glissante (`jours`, 2 par défaut) : seuls les messages créés depuis sont
// relus dans Supabase et comparés aux lignes Grist de la même période ; rien d'antérieur n'est
// jamais touché. C'est ce qui permettra de purger Supabase : un message purgé hors de la fenêtre
// reste dans Grist. Un rayage, un rattachement ou une réaction posés après la fenêtre ne remontent
// pas (voir sql/main_courante_grist.sql, passage horaire sur 8 jours). Reprise de l'historique :
// `debut`/`fin` explicites, un mois à la fois.
// ---------------------------------------------------------------------------

const TABLE_MC = 'MainCourante'
// Identifiants en Numeric, pas en Int : les id_status récents (bigint, 13 chiffres) dépassent les
// entiers 32 bits de Grist, qui les rangeait en texte brut — la ligne n'était alors jamais
// reconnue et chaque passage la supprimait puis la recréait (constaté le 16/12/2026).
const COLONNES_MC: Record<string, TypeColonneRef> = {
  IdStatus: 'Numeric', CreeLe: 'DateTime:Europe/Paris', Postes: 'Text', EventId: 'Numeric', NumeroSecours: 'Text',
  SectionSecours: 'Text', TransmisePar: 'Text', Commune: 'Text', Lieu: 'Text', Activite: 'Text', StatutSecours: 'Text',
  Type: 'Text', Origine: 'Text', Contenu: 'Text', SquadCode: 'Text', SquadCodeAuteur: 'Text', Barre: 'Bool',
  ReponseA: 'Numeric', Equipe: 'Text', EquipeMembres: 'Text', MoyensEngages: 'Text', Reactions: 'Text',
}
const CONFIG_MC = { table: TABLE_MC, cle: 'IdStatus', colonnes: COLONNES_MC }

// --- Règles de rangement, copie de track-alerte/src/lib/reglesMainCourante.js (même source que la
// --- sauvegarde hebdomadaire des mains courantes). À garder identiques.
type MessageMc = {
  idStatus: number; content: string; origin: string | null; type: string; createdAt: string
  eventId: number | null; localId: string | null; squadCode: string | null; squadCodeAuteur: string | null
  reponseA: number | null; eventSquadCode: string | null; equipe: string | null; equipeMembres: string[]
  com: string; lieu: string; transmisePar: string | null; barre: boolean; activity: string | null
  statut: string | null; moyensEngages: unknown[]
}

const ignoreDeLaMc = (contenu: string) => contenu.startsWith('***ALERTE SECOURS')

function messageVisible(m: MessageMc, maSection: string) {
  const proprietaire = m.squadCode
  if (!maSection || maSection === proprietaire) return true
  if (m.transmisePar === maSection) return true
  return (m.squadCodeAuteur ?? proprietaire) === maSection
}

function posteMcEnFamille(m: MessageMc, famille: Set<string>) {
  const poste = m.eventSquadCode ?? null
  return m.eventId != null && poste && famille.has(poste) ? poste : null
}

function messagesDesPostes(liste: MessageMc[], codesAffiches: string[], famille: Set<string>) {
  const retenus = new Set(
    liste.filter((x) => {
      const poste = posteMcEnFamille(x, famille)
      return poste ? codesAffiches.includes(poste) : codesAffiches.some((c) => messageVisible(x, c))
    })
  )
  const secoursAffiches = new Set([...retenus].map((x) => x.eventId).filter((id) => id != null))
  return liste.filter(
    (x) =>
      retenus.has(x) ||
      (x.origin === 'Système' &&
        x.eventId != null &&
        (secoursAffiches.has(x.eventId) || codesAffiches.includes(x.eventSquadCode ?? '')))
  )
}

const RE_PRISE = /^(.+?) a pris l['’]intervention n°(\S+)/
const DELAI_PRISES_MS = 10 * 60 * 1000

function nomDeFamille(libelle: string) {
  const mots = libelle.trim().split(/\s+/)
  const nom: string[] = []
  for (const m of mots) {
    if (/\p{Ll}/u.test(m) || !/\p{Lu}/u.test(m)) break
    nom.push(m)
  }
  return nom.length && nom.length < mots.length ? nom.join(' ') : libelle.trim()
}

/** Prises d'intervention d'un même départ fondues en une ligne (voir reglesMainCourante.js). */
function avisesDuSecours<T extends { type: string; content: string; created_at: string; event_id: number | null }>(liste: T[]): T[] {
  const prises = liste
    .map((m) => ({ m, r: m.type === 'message' ? String(m.content ?? '').match(RE_PRISE) : null }))
    .filter((p) => p.r)
    .sort((a, b) => new Date(a.m.created_at).getTime() - new Date(b.m.created_at).getTime())
  if (!prises.length) return liste
  const remplace = new Map<T, string | null>()
  const groupes: Array<{ cle: string; debut: number; premier: T; numero: string; noms: string[] }> = []
  for (const p of prises) {
    const cle = `${p.m.event_id ?? ''}|${p.r![2]}`
    const t = new Date(p.m.created_at).getTime()
    const g = groupes.find((x) => x.cle === cle && t - x.debut <= DELAI_PRISES_MS)
    const nom = nomDeFamille(p.r![1])
    if (g) {
      if (!g.noms.includes(nom)) g.noms.push(nom)
      remplace.set(p.m, null)
    } else groupes.push({ cle, debut: t, premier: p.m, numero: p.r![2], noms: [nom] })
  }
  for (const g of groupes) {
    remplace.set(
      g.premier,
      g.noms.length > 1 ? `Secouristes ${g.noms.join(' / ')} avisés du secours n°${g.numero}` : `Secouriste ${g.noms[0]} avisé du secours n°${g.numero}`
    )
  }
  const sortie: T[] = []
  for (const m of liste) {
    if (!remplace.has(m)) sortie.push(m)
    else if (remplace.get(m) !== null) sortie.push({ ...m, content: remplace.get(m)! })
  }
  return sortie
}
// --- Fin de la copie.

/**
 * Positions GPS reprises de l'ancien logiciel (≈ 1 400 messages, juin-novembre 2026) : du HTML brut,
 * « <i class='fas fa-map' title='Position GPS' onclick='map.setView(L.latLng(45.1, 6.2), 16);'></i>
 * - 12m ». Le pare-feu de grist.numerique.gouv.fr (Incapsula) refuse tout envoi qui en contient
 * (onclick = injection de script, constaté le 16/12/2026), et l'écran l'affiche en texte brut : on
 * recopie « Position GPS 45.1, 6.2 - 12m ». Toute autre balise est retirée, par la même prudence.
 */
const RE_POSITION_GPS = /<i\b[^>]*map\.setView\(L\.latLng\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)[^>]*>\s*<\/i>/gi
function contenuLisible(contenu: string) {
  return contenu
    .replace(RE_POSITION_GPS, (_, lat, lon) => `Position GPS ${Number(lat).toFixed(5)}, ${Number(lon).toFixed(5)}`)
    .replace(/<\/?[a-z][^>]*>/gi, '')
}

type LigneMessageSupabase = {
  id_status: number; content: string; origin: string | null; type: string; created_at: string; event_id: number | null
  squad_code: string | null; squad_code_auteur: string | null; barre: boolean | null; equipe: string | null
  equipe_membres: string[] | null; reponse_a: number | null
  events: {
    local_id: unknown; squad_code: string | null; com: string | null; lieu: string | null; statut: string | null
    transmise_par: string | null; activity: string | null; moyens_engages: unknown
  } | null
}

const epoch = (iso: string) => new Date(iso).getTime() / 1000

/** Bornes de la synchro : `debut`/`fin` (ISO) explicites, sinon les `jours` derniers jours jusqu'à maintenant. */
function fenetreMc(params: { jours?: number; debut?: string; fin?: string }) {
  if (params.debut) {
    const debut = new Date(params.debut)
    const fin = params.fin ? new Date(params.fin) : new Date(Date.now() + 24 * 3600 * 1000)
    if (isNaN(debut.getTime()) || isNaN(fin.getTime()) || fin <= debut) throw new ErreurHttp(400, 'Période invalide.')
    return { debut, fin }
  }
  const jours = Math.min(Math.max(Number(params.jours) || 2, 1), 40)
  return { debut: new Date(Date.now() - jours * 24 * 3600 * 1000), fin: new Date(Date.now() + 24 * 3600 * 1000) }
}

async function synchroniserMainCourante(params: { jours?: number; debut?: string; fin?: string }) {
  const { debut, fin } = fenetreMc(params)
  const cles = await lireCleGrist()

  const [brutes, sections, reactions] = await Promise.all([
    toutesLesLignes(
      'messages',
      'id_status, content, origin, type, created_at, event_id, squad_code, squad_code_auteur, barre, equipe, equipe_membres, reponse_a, ' +
        'events(local_id, squad_code, com, lieu, statut, transmise_par, activity, moyens_engages)',
      'id_status',
      (q) => q.gte('created_at', debut.toISOString()).lt('created_at', fin.toISOString())
    ) as Promise<unknown> as Promise<LigneMessageSupabase[]>,
    toutesLesLignes('sections', 'code, parent_code, formation, actif', 'code'),
    // Table minuscule (quelques dizaines de pouces) : lue entière plutôt que par liste d'ids.
    toutesLesLignes('reactions_messages', 'id_status, auteur, sens', 'id_status'),
  ])

  // Même préparation que l'écran et la sauvegarde : pas de brouillon, pas d'en-tête générique,
  // prises d'intervention fondues.
  const liste: MessageMc[] = avisesDuSecours(
    brutes.filter((m) => m.events?.statut !== 'brouillon' && !ignoreDeLaMc(String(m.content ?? '')))
  ).map((m) => ({
    idStatus: m.id_status,
    content: contenuLisible(String(m.content ?? '')),
    origin: m.origin,
    type: m.type,
    createdAt: m.created_at,
    eventId: m.event_id,
    localId: m.events?.local_id != null ? String(m.events.local_id) : null,
    squadCode: m.squad_code ?? m.events?.squad_code ?? null,
    squadCodeAuteur: m.squad_code_auteur ?? null,
    reponseA: m.reponse_a ?? null,
    eventSquadCode: m.events?.squad_code ?? null,
    equipe: m.equipe ?? null,
    equipeMembres: m.equipe_membres ?? [],
    com: m.events?.com ?? '',
    lieu: m.events?.lieu ?? '',
    transmisePar: m.events?.transmise_par ?? null,
    barre: Boolean(m.barre),
    activity: m.events?.activity ?? null,
    statut: m.events?.statut ?? null,
    moyensEngages: Array.isArray(m.events?.moyens_engages) ? (m.events!.moyens_engages as unknown[]) : [],
  }))

  // Mains courantes où paraît chaque message : une par poste actif, comme la sauvegarde
  // hebdomadaire (famille = section mère et ses postes, vide si le poste est seul).
  const actives = sections.filter((s) => s.actif)
  const postesDe = new Map<number, Set<string>>()
  for (const poste of actives) {
    const code = texte(poste.code)
    const mere = texte(poste.parent_code) || code
    const famille = new Set(actives.filter((s) => s.code === mere || s.parent_code === mere).map((s) => texte(s.code)))
    if (famille.size < 2) famille.clear()
    for (const m of messagesDesPostes(liste, [code], famille)) {
      if (!postesDe.has(m.idStatus)) postesDe.set(m.idStatus, new Set())
      postesDe.get(m.idStatus)!.add(code)
    }
  }

  const reactionsDe = new Map<number, Array<{ auteur: unknown; sens: unknown }>>()
  for (const r of reactions) {
    const id = Number(r.id_status)
    if (!reactionsDe.has(id)) reactionsDe.set(id, [])
    reactionsDe.get(id)!.push({ auteur: r.auteur, sens: r.sens })
  }

  const ligneGrist = (m: MessageMc, postes: string[]): LigneRef => ({
    IdStatus: m.idStatus,
    CreeLe: epoch(m.createdAt),
    Postes: `,${postes.sort().join(',')},`,
    EventId: m.eventId,
    NumeroSecours: texte(m.localId),
    SectionSecours: texte(m.eventSquadCode),
    TransmisePar: texte(m.transmisePar),
    Commune: texte(m.com),
    Lieu: texte(m.lieu),
    Activite: texte(m.activity),
    StatutSecours: texte(m.statut),
    Type: texte(m.type),
    Origine: texte(m.origin),
    Contenu: m.content,
    SquadCode: texte(m.squadCode),
    SquadCodeAuteur: texte(m.squadCodeAuteur),
    Barre: m.barre,
    ReponseA: m.reponseA,
    Equipe: texte(m.equipe),
    EquipeMembres: m.equipeMembres.length ? JSON.stringify(m.equipeMembres) : '',
    MoyensEngages: m.moyensEngages.length ? JSON.stringify(m.moyensEngages) : '',
    Reactions: reactionsDe.has(m.idStatus) ? JSON.stringify(reactionsDe.get(m.idStatus)) : '',
  })

  // Sections de formation (CNEAS) : dans le document de formation, jamais dans le vrai — comme
  // leurs fiches. Sans document de formation configuré, elles ne sont pas recopiées.
  const formation = new Set(sections.filter((s) => s.formation).map((s) => texte(s.code)))
  const documents: Array<{ nom: string; docId: string; garder: (code: string) => boolean }> = [
    { nom: 'principal', docId: cles.docId, garder: (c) => !formation.has(c) },
  ]
  if (cles.docIdFormation) documents.push({ nom: 'formation', docId: cles.docIdFormation, garder: (c) => formation.has(c) })

  const resultats: Record<string, unknown> = { debut: debut.toISOString(), fin: fin.toISOString(), messagesLus: brutes.length }
  for (const doc of documents) {
    const source: LigneRef[] = []
    for (const m of liste) {
      const postes = [...(postesDe.get(m.idStatus) ?? [])].filter(doc.garder)
      if (postes.length) source.push(ligneGrist(m, postes))
    }
    await assurerTableGrist(doc.docId, cles.apiKey, CONFIG_MC)
    const existantes = await requeteGrist(
      doc.docId,
      cles.apiKey,
      `select * from ${TABLE_MC} where CreeLe >= ? and CreeLe < ?`,
      [epoch(debut.toISOString()), epoch(fin.toISOString())]
    )
    // Garde-fou, comme les référentiels : une lecture Supabase vide ou réduite de plus de moitié
    // sur la période est une panne (ou une purge trop large), pas une vraie suppression.
    if (existantes.length >= 50 && source.length < existantes.length / 2) {
      resultats[doc.nom] = { erreur: `${source.length} messages lus contre ${existantes.length} dans Grist sur la période, synchro annulée par prudence.` }
      continue
    }
    const records = existantes.map(({ id, ...fields }) => ({ id: id as number, fields }))
    resultats[doc.nom] = await ecrireDifferences(doc.docId, cles.apiKey, CONFIG_MC, source, records)
  }
  return resultats
}

/** Jusqu'où remonter, le jour même, pour les messages des secours toujours en cours (comme Track'Alerte). */
const JOURS_SECOURS_EN_COURS = 7

/**
 * Postes dont le poste connecté peut lire la main courante — mêmes règles que Track'Alerte
 * (mc_postes_section, mc_regroupee_lannemezan.sql) : la sienne, et celles des autres postes de sa
 * section quand la section mère a la main courante regroupée (Lannemezan). Jamais au-delà, même
 * si Track'Log laisse par ailleurs consulter les fiches de toute la région. Le compte direction
 * (pas de section_courante) n'y a pas accès.
 */
async function postesMcPermis(commeAppelant: ReturnType<typeof createClient>) {
  const { data: moi, error } = await commeAppelant.rpc('section_courante')
  if (error || !moi) throw new ErreurHttp(401, 'Poste non identifié.')
  const { data, error: erreurSections } = await service
    .from('sections')
    .select('code, nom, parent_code, identifiant, mc_regroupee, formation')
  if (erreurSections) throw new ErreurHttp(500, `Sections : ${erreurSections.message}`)
  const sections = (data ?? []) as Array<{
    code: string; nom: string; parent_code: string | null; identifiant: string | null; mc_regroupee: boolean | null; formation: boolean | null
  }>
  const poste = sections.find((s) => s.code === moi)
  if (!poste) throw new ErreurHttp(403, 'Section inconnue.')
  const mere = poste.parent_code ? sections.find((s) => s.code === poste.parent_code) : null
  const freres = mere?.mc_regroupee
    ? sections.filter((s) => s.parent_code === poste.parent_code && s.identifiant && s.code !== poste.code)
    : []
  const postes = [poste, ...freres.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'))]
  return {
    poste: poste.code,
    postes: postes.map((s) => ({ code: s.code, nom: s.nom })),
    formation: new Set(sections.filter((s) => s.formation).map((s) => s.code)),
  }
}

/** Lignes de la table MainCourante, à la forme des messages de Track'Alerte (messagesDuJour). */
function versMessageApp(f: Record<string, unknown>) {
  const json = (v: unknown) => {
    if (!v) return []
    try {
      const x = JSON.parse(String(v))
      return Array.isArray(x) ? x : []
    } catch {
      return []
    }
  }
  return {
    idStatus: Number(f.IdStatus),
    content: texte(f.Contenu),
    origin: videVersNull(f.Origine),
    type: texte(f.Type),
    createdAt: new Date(Number(f.CreeLe) * 1000).toISOString(),
    eventId: Number(f.EventId) || null,
    localId: videVersNull(f.NumeroSecours),
    squadCode: videVersNull(f.SquadCode),
    squadCodeAuteur: videVersNull(f.SquadCodeAuteur),
    reponseA: Number(f.ReponseA) || null,
    eventSquadCode: videVersNull(f.SectionSecours),
    equipe: videVersNull(f.Equipe),
    equipeMembres: json(f.EquipeMembres),
    com: texte(f.Commune),
    lieu: texte(f.Lieu),
    transmisePar: videVersNull(f.TransmisePar),
    barre: Boolean(f.Barre),
    activity: videVersNull(f.Activite),
    statut: videVersNull(f.StatutSecours),
    moyensEngages: json(f.MoyensEngages),
    reactions: json(f.Reactions),
    postes: texte(f.Postes).split(',').filter(Boolean),
  }
}

/**
 * Main courante des postes demandés entre `debut` et `fin` (ISO ; `fin` absente = jusqu'à
 * maintenant, et alors, comme l'écran de Track'Alerte, les messages des 7 jours précédents des
 * secours toujours en cours). Ordre chronologique.
 */
async function lireMainCourante(
  commeAppelant: ReturnType<typeof createClient>,
  params: { postes?: string[]; debut?: string; fin?: string | null }
) {
  const permis = await postesMcPermis(commeAppelant)
  const codesPermis = permis.postes.map((p) => p.code)
  let codes = (params.postes ?? []).filter((c) => codesPermis.includes(c))
  if (codes.length === 0) codes = [permis.poste]

  const debut = new Date(String(params.debut ?? ''))
  if (isNaN(debut.getTime())) throw new ErreurHttp(400, 'Date de début invalide.')
  const jusquaMaintenant = !params.fin
  const fin = jusquaMaintenant ? new Date(Date.now() + 24 * 3600 * 1000) : new Date(String(params.fin))
  if (isNaN(fin.getTime()) || fin <= debut) throw new ErreurHttp(400, 'Période invalide.')
  if (fin.getTime() - debut.getTime() > 400 * 24 * 3600 * 1000) throw new ErreurHttp(400, 'Période trop longue (400 jours au plus).')

  // Même aiguillage que les fiches : le CNEAS lit le document de formation.
  const cles = await lireCleGrist()
  let docId = cles.docId
  if (codes.every((c) => permis.formation.has(c))) {
    if (!cles.docIdFormation) return { poste: permis.poste, postes: permis.postes, codes, dernierMessage: null, messages: [] }
    docId = cles.docIdFormation
  } else {
    codes = codes.filter((c) => !permis.formation.has(c))
  }

  const filtrePostes = codes.map(() => 'Postes like ?').join(' or ')
  const argsPostes = codes.map((c) => `%,${c},%`)
  const lignes = await requeteGrist(
    docId,
    cles.apiKey,
    `select * from ${TABLE_MC} where CreeLe >= ? and CreeLe < ? and (${filtrePostes}) order by CreeLe, IdStatus`,
    [epoch(debut.toISOString()), epoch(fin.toISOString()), ...argsPostes]
  )
  let avant: Record<string, unknown>[] = []
  if (jusquaMaintenant) {
    const depuis = new Date(debut.getTime() - JOURS_SECOURS_EN_COURS * 24 * 3600 * 1000)
    avant = await requeteGrist(
      docId,
      cles.apiKey,
      `select * from ${TABLE_MC} where CreeLe >= ? and CreeLe < ? and EventId is not null and EventId != 0 and StatutSecours not in ('terminee', 'brouillon') and (${filtrePostes}) order by CreeLe, IdStatus`,
      [epoch(depuis.toISOString()), epoch(debut.toISOString()), ...argsPostes]
    )
  }
  // Heure de la dernière copie : le message le plus récent de toute la table (indice de fraîcheur).
  const [dernier] = await requeteGrist(docId, cles.apiKey, `select max(CreeLe) as Dernier from ${TABLE_MC}`)
  return {
    poste: permis.poste,
    postes: permis.postes,
    codes,
    dernierMessage: dernier?.Dernier ? new Date(Number(dernier.Dernier) * 1000).toISOString() : null,
    messages: [...avant, ...lignes].map(versMessageApp),
  }
}

/**
 * COS/Téléphoniste du jour pour une section — Track'Alerte ne remplit CosDuJour/TelephonisteDuJour
 * QUE sur le premier secours clôturé de la journée pour cette section (les suivants du même jour
 * les laissent vides exprès, pour ne pas répéter la même valeur sur chaque ligne). Utilisé quand
 * l'intervention consultée n'est pas la première du jour : on va chercher la ligne la plus
 * ancienne du jour pour cette section, `Section` déjà vérifiée contre `squadCodes` par l'appelant.
 */
async function cosTelephonisteDuJour(docId: string, apiKey: string, section: string, debut: number, fin: number) {
  // "is not null" ne suffit pas : Track'Alerte pousse une CHAÎNE VIDE (pas un vrai NULL) sur les
  // interventions qui ne sont pas la première du jour — sans l'exclure explicitement, la ligne
  // vide (souvent plus proche dans le tri) gagnait sur la vraie valeur (bug trouvé en testant
  // avant déploiement, jamais vu par l'utilisateur).
  const [f] = await requeteGrist(
    docId,
    apiKey,
    `select CosDuJour, TelephonisteDuJour from Interventions where Section = ? and AlerteLe >= ? and AlerteLe < ? and ((CosDuJour is not null and CosDuJour != '') or (TelephonisteDuJour is not null and TelephonisteDuJour != '')) order by AlerteLe asc limit 1`,
    [section, debut, fin]
  )
  return { cos: (f?.CosDuJour as string) || null, telephoniste: (f?.TelephonisteDuJour as string) || null }
}

/**
 * Politique de conservation des données personnelles — Track'Log (décidée avec l'utilisateur,
 * 24-25/09/2026, dossier d'homologation). Contrairement à Track'Alerte (purge en deux temps : 1 an
 * puis 10 ans — voir sql/purge_identites.sql côté track-alerte), un seul passage à 10 ans ici :
 * les données vivent déjà sur le réseau sécurisé du Ministère (Grist), moins de pression pour agir
 * vite, seule une conservation trop longue reste à borner.
 *
 * Efface, 10 ans après l'alerte (AlerteLe) : tout ce qui identifie directement une personne (nom,
 * coordonnées, date/lieu de naissance) OU la décrit assez pour la reconnaître (récit libre des
 * circonstances). Conserve tout ce qui sert aux statistiques (date, commune de l'INTERVENTION,
 * activité, type d'accident, moyens engagés, sexe/âge/pathologie/gravité des victimes).
 *
 * ⚠ SnosmToTexte (le PDF du TO déjà validé, gardé en JSON pour retéléchargement) contient une copie
 * figée de tout ce qui est effacé ici (nom, circonstances…) — sans le vider aussi, l'anonymisation
 * serait incomplète. Il est donc effacé également ; SnosmTOCreeLe (juste une date) est conservé.
 *
 * ⚠ Rédacteur/Signataire/Directeur d'enquête/Médecin engagé (SnosmRedacteur/SnosmSignataire/
 * SnosmDirecteurEnquete/SnosmMedecin) NE SONT PAS effacés : ce sont des membres du personnel CRS (ou
 * du médecin engagé) en service, pas des personnes secourues — même logique que Track'Alerte, qui ne
 * purge jamais la liste des secouristes engagés. À confirmer avec l'utilisateur si ce n'est pas ce
 * qui est attendu.
 */
const COLONNES_VICTIME_A_ANONYMISER = [
  'Nom', 'Prenom', 'DateNaissance', 'LieuNaissance', 'Nationalite', 'Profession',
  'Telephone', 'Adresse', 'CodePostal', 'Commune', 'Pays', 'Circonstances', 'InfosComplementaires',
  'SnosmLieuNaissance', 'SnosmProfession', 'SnosmDemeurant', 'SnosmCommune', 'SnosmPays', 'SnosmCodePostal',
]
const COLONNES_INTERVENTION_A_ANONYMISER = [
  'RequerantNom', 'RequerantTelephone', 'PersonneRechercheeNom', 'CirconstancesGenerales', 'SnosmTOTexte',
  'SnosmCarteProValidite', 'SnosmCarteProNumero',
]

/** Vérifie le secret du job planifié (pg_cron -> net.http_post) — jamais un jeton de poste, aucune notion de section/région ici : ce job s'applique à toutes les interventions, quelle que soit leur section. */
async function verifierSecretCron(requete: Request) {
  const { data, error } = await service.from('reglages_techniques').select('valeur').eq('cle', 'grist_cron_secret').maybeSingle()
  if (error || !data?.valeur) throw new ErreurHttp(500, 'grist_cron_secret non configuré (reglages_techniques).')
  const recu = requete.headers.get('X-Cron-Secret') ?? ''
  if (recu !== data.valeur) throw new ErreurHttp(401, 'Secret cron invalide.')
}

async function anonymiserAnciennesInterventions(docId: string, apiKey: string) {
  const limite = Math.floor((Date.now() - 10 * 365.25 * 24 * 3600 * 1000) / 1000)

  const victimes = await requeteGrist(
    docId,
    apiKey,
    `select v.id from Victimes v join Interventions i on i.EventId = v.EventId
     where i.AlerteLe < ? and (${COLONNES_VICTIME_A_ANONYMISER.map((c) => `(v.${c} is not null and v.${c} != '')`).join(' or ')})`,
    [limite]
  )
  const champsVideVictime = Object.fromEntries(COLONNES_VICTIME_A_ANONYMISER.map((c) => [c, null]))
  for (const v of victimes) await patchGrist(docId, apiKey, 'Victimes', v.id as number, champsVideVictime)

  const interventions = await requeteGrist(
    docId,
    apiKey,
    `select id from Interventions
     where AlerteLe < ? and (${COLONNES_INTERVENTION_A_ANONYMISER.map((c) => `(${c} is not null and ${c} != '')`).join(' or ')})`,
    [limite]
  )
  const champsVideIntervention = Object.fromEntries(COLONNES_INTERVENTION_A_ANONYMISER.map((c) => [c, null]))
  for (const i of interventions) await patchGrist(docId, apiKey, 'Interventions', i.id as number, champsVideIntervention)

  return { victimesAnonymisees: victimes.length, interventionsAnonymisees: interventions.length }
}

/**
 * Export périodique vers le SNOSM (Lars Fornell, ENSA Chamonix) — mail automatique avec un ZIP de
 * JSON au format EXACT attendu par leur import existant (voir CRS_schema_base.pdf, transmis par Lars
 * le 20/10/2026) : une table par fichier, mêmes noms de tables/colonnes que leur base, et des
 * identifiants numériques (pas nos libellés texte) pour les champs à choix fermé — leur import ne
 * fait aucune résolution de son côté. Remplace l'extraction manuelle mensuelle que faisait jusqu'ici
 * Manu Grigoletto depuis la base police.
 *
 * Périmètre toujours volontairement réduit (voir échanges avec Lars, 07-20/10/2026) : PAS exportés —
 * noms des fonctionnaires/secouristes (Rédacteur/Signataire/Directeur d'enquête/Effectif engagé/Médecin
 * engagé, donc aucune ligne CrsAccidentsFonctionnaire), identité complète des victimes (nom/prénom/adresse précise/
 * téléphone/profession/nationalité/pays — seuls sexe/âge calculé/code postal-commune/destination sont
 * gardés), tout l'onglet Avis SAUF Circonstances (suivi judiciaire/autorités avisées/médias toujours
 * exclus ; Circonstances incluse depuis le 20/10/2026 — Lars l'a signalée prioritaire côté SNOSM,
 * contrairement à notre périmètre initial). Pas de PPSM ni d'autorités avisées (confirmé inutile par Lars).
 *
 * ⚠ tga_commune_id (commune de l'intervention ET du domicile victime) reste VIDE : Lars n'a pas encore
 * transmis le contenu de tga_communes/tga_departements (redemandé le 20/10/2026, "référentiel national
 * standard, disponible sur demande"). Pas un bug — juste une correspondance encore impossible à faire.
 *
 * Authentifié par le même secret cron que anonymiserAnciennesInterventions (job planifié, pas une
 * session de poste). Couvre TOUTES les sections par défaut — voir TOUTES_SECTIONS_SNOSM plus bas.
 */

// ---------------------------------------------------------------------------------------------
// Correspondance vers les identifiants numériques SNOSM (CRS_schema_base.pdf, Lars Fornell, v1.0,
// 20/10/2026) — une paire [id, libellé exact du document] par valeur possible. normTxte() ignore
// accents/casse/ponctuation pour que notre vocabulaire (parfois formulé différemment) retrouve le
// bon id malgré tout ; quand l'ordre de nos propres menus (voir src/lib/optionsSnosm.js) correspond
// déjà exactement à celui du document, idParIndex() est utilisé à la place (plus sûr qu'un
// rapprochement textuel quand le libellé diffère un peu).
// ---------------------------------------------------------------------------------------------
function normTxte(valeur: unknown): string {
  return String(valeur ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
}

function idParTexte(valeur: unknown, paires: Array<[number, string]>, alias: Record<string, number> = {}): number | null {
  const v = normTxte(valeur)
  if (!v) return null
  if (alias[v] != null) return alias[v]
  const trouve = paires.find(([, label]) => normTxte(label) === v)
  return trouve ? trouve[0] : null
}

/** `options` dans le même ordre que le document Lars (vérifié un par un) — id = position + premierId. */
function idParIndex(valeur: unknown, options: string[], premierId = 1): number | null {
  const v = normTxte(valeur)
  if (!v) return null
  const i = options.findIndex((o) => normTxte(o) === v)
  return i === -1 ? null : i + premierId
}

/**
 * Pour les champs "choix multiples" (nos tags/cases séparés par ', ') -> plusieurs id. `alias`
 * couvre les cas où notre libellé (menu src/lib/optionsSnosm.js) et celui de Lars (CRS_schema_base.pdf)
 * désignent la même chose mais avec des mots différents (accord, mot manquant, coquille de son PDF) —
 * le simple rapprochement texte normalisé (idParTexte) ne suffit pas, vérifié un par un par
 * comparaison exhaustive des deux vocabulaires (20/10/2026), voir les dictionnaires ALIAS_* ci-dessous.
 */
function idsParTexteMultiple(valeur: unknown, paires: Array<[number, string]>, alias: Record<string, number> = {}): number[] {
  const valeurs = String(valeur ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
  const ids: number[] = []
  for (const v of valeurs) {
    const id = idParTexte(v, paires, alias)
    if (id != null) ids.push(id)
  }
  return ids
}

/** Coordonnées GPS -> "lat, lon" en degrés décimaux (6 décimales). Copie de src/lib/gps.js (le
 * front et la fonction ne partagent pas de code) — garder les deux identiques. */
function gpsDecimal(brut: unknown): string | null {
  const texte = String(brut ?? '').trim()
  if (!texte) return null
  const simple = texte.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/)
  if (simple) {
    const [lat, lon] = [Number(simple[1]), Number(simple[2])]
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? `${lat.toFixed(6)}, ${lon.toFixed(6)}` : texte
  }
  const motif = /([NSEOW])?\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*(?:(\d+(?:[.,]\d+)?)\s*['′’]?\s*)?(?:(\d+(?:[.,]\d+)?)\s*(?:["″”]|'')?\s*)?([NSEOW])?/gi
  const valeurs: number[] = []
  for (const m of texte.matchAll(motif)) {
    if (!m[2]) continue
    const n = (x?: string) => (x ? Number(x.replace(',', '.')) : 0)
    let v = Math.abs(n(m[2])) + n(m[3]) / 60 + n(m[4]) / 3600
    const hemi = (m[1] || m[5] || '').toUpperCase()
    if (m[2].startsWith('-') || hemi === 'S' || hemi === 'W' || hemi === 'O') v = -v
    valeurs.push(v)
    if (valeurs.length === 2) break
  }
  const [lat, lon] = valeurs
  if (valeurs.length !== 2 || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return texte
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`
}

function entierSi(valeur: unknown): number | null {
  if (valeur == null || valeur === '') return null
  const n = parseInt(String(valeur).replace(/[^0-9-]/g, ''), 10)
  return Number.isFinite(n) ? n : null
}

// crs_unites (p.29) — un id par section mère ou poste nommé ; les postes sans entrée propre
// (CRS38H Huez, CRS06V St-Martin-Vésubie, CRS65G/L/S Gavarnie/Luchon/St-Lary, CRS66B Bolquère)
// retombent sur l'id de leur section mère, faute de ligne dédiée chez Lars.
const CRS_UNITE_ID_PAR_GROUPE: Record<string, number> = { CRS73: 2, CRS05: 3, CRS38: 4, CRS06: 5, CRS65: 6, CRS66: 7 }
const CRS_UNITE_ID_PAR_SQUAD_CODE: Record<string, number> = { CRS73M: 8, CRS73C: 9 }
const GROUPES_SNOSM: Record<string, string> = {
  CRS38: 'CRS38',
  CRS38H: 'CRS38',
  CRS05: 'CRS05',
  CRS73: 'CRS73',
  CRS73M: 'CRS73',
  CRS73C: 'CRS73',
  CRS06: 'CRS06',
  CRS06S: 'CRS06',
  CRS06V: 'CRS06',
  CRS65: 'CRS65',
  CRS65G: 'CRS65',
  CRS65L: 'CRS65',
  CRS65S: 'CRS65',
  CRS66: 'CRS66',
  CRS66B: 'CRS66',
}
function crsUniteId(squadCode: string): number | null {
  return CRS_UNITE_ID_PAR_SQUAD_CODE[squadCode] ?? CRS_UNITE_ID_PAR_GROUPE[GROUPES_SNOSM[squadCode] ?? squadCode] ?? null
}

const CRS_ORIGINES_ORDRE = ['CODIS', 'SAMU', 'CORG', 'VICTIME TEMOIN', 'SERVICE DES PISTES', 'AUTRE']
const CRS_NATURE_OPERATIONS_ORDRE = ['Secours en montagne', 'Mission SAMU', 'Plan secours spéléologie', 'Assistance judiciaire', 'Plan SATER']

const CRS_NATURE_ACTIVITES: Array<[number, string]> = [
  [1, 'AERONEF'], [2, 'ALPINISME MIXTE'], [3, 'ALPINISME NEIGE ET GLACE'], [4, 'ALPINISME ROCHER'], [5, 'ANIMAUX'],
  [6, 'AUTRES ACTIVITES SPORTIVES'], [7, 'AUTRES DIVERS'], [8, 'AUTRES SPORTS DE GLISSE'], [9, 'BAIGNADE'], [10, 'BASE JUMP'],
  [11, 'CANYON'], [12, 'CASCADE DE GLACE'], [13, 'CATASTROPHE NATURELLE'], [14, 'CERF VOLANT TRACTION'],
  [15, 'CHASSE - PECHE - CHAMPIGNONS'], [16, 'CYCLE (AUTRES)'], [17, 'DELTAPLANE'], [18, 'ESCALADE ECOLE'], [19, 'EQUITATION'],
  [20, 'FALAISE (PLUSIEURS LONGUEURS)'], [21, 'HYDROSPEED'], [22, 'KAYAK'], [23, 'LUGE'], [24, 'PARAPENTE'], [25, 'PLANEUR'],
  [26, 'RANDONNEE PEDESTRE HORS SENTIER'], [27, 'RANDONNEE PEDESTRE (SUR SENTIER)'], [28, 'RAQUETTES A NEIGE'],
  [29, "REFUGE - TENTE - RESTAURANT D'ALTITUDE"], [30, 'REMONTEE MECANIQUE'], [31, 'SANITAIRE'], [32, 'SKI DE FOND'],
  [33, 'SKI DE MONTAGNE'], [34, 'SKI DE PENTE RAIDE'], [35, 'SKI DE PISTE'], [36, 'SKI DE RANDONNEE'], [37, 'SKI HORS PISTE'],
  [38, 'SPEEDRIDING'], [39, 'SPELEOLOGIE'], [40, 'SUICIDE'], [41, 'SNOWBOARD HORS PISTE'], [42, 'SNOWBOARD SUR PISTE'],
  [43, 'TRAIL'], [44, 'TRAVAIL EN HAUTEUR'], [45, 'TRAVAUX AGRICOLES'], [46, 'TRAVAUX FORESTIERS'], [47, 'ULM'],
  [48, 'VEHICULE A MOTEUR'], [49, 'VELO DE ROUTE'], [50, 'VIA-FERRATA / VIA CORDATA'], [51, 'VTT CROSS COUNTRY'],
  [52, 'VTT DH/ENDURO'], [53, 'WINGSUIT'], [54, 'AUTRE :'], [55, 'RAFTING'],
]
// ReferentielActivites (Track'Alerte/Track'Alerte, vérifié en direct sur Grist le 20/10/2026) porte
// "Cycles (autres)" au pluriel, Lars "CYCLE (AUTRES)" au singulier.
const ALIAS_NATURE_ACTIVITE: Record<string, number> = { 'CYCLES AUTRES': 16 }

const TGA_MASSIFS: Array<[number, string]> = [
  [1, 'ALBERES'], [2, 'AURE LOURON'], [3, 'AUTRE'], [4, 'BELLEDONNE'], [5, 'BEVERA-PAILLONS'], [6, 'CANIGOU'], [7, 'CAPCIR'],
  [8, 'CERDAGNE'], [9, 'CHAMPSAUR'], [10, 'CHARTREUSE'], [11, 'CIANS'], [12, 'DEVOLUY'], [13, 'DIOIS'], [14, 'ECRINS'],
  [15, 'EMBRUNNAIS'], [16, 'ESTEREL'], [17, 'ESTERON'], [18, 'FENOUILLEDES ROUSSILLON'], [19, 'GRANDES ROUSSES'],
  [20, 'HAUT VAR'], [21, 'HAUT VERDON'], [22, 'HAUTE ROYA'], [23, 'HAUTE TINEE'], [24, 'HAUTE VESUBIE'], [25, 'HAUTE-BIGORRE'],
  [26, 'LITTORAL'], [27, 'LUCHONNAIS'], [28, 'MAURES'], [29, 'MERCANTOUR'], [30, 'MOYENNE TINEE'], [31, 'PAYS GRASSOIS'],
  [32, 'PAYS MENTONNAIS'], [33, 'PAYS NICOIS'], [34, 'PAYS VENCOIS'], [35, 'PELVOUX'], [36, 'PIEMONT 31'], [37, 'PIEMONT 65'],
  [38, 'PUYMORENS'], [39, 'QUEYRAS'], [40, 'ROYA'], [41, 'TAILLEFER'], [42, 'THABOR'], [43, 'UBAYE'], [44, 'VALLESPIR'],
  [45, 'VAR'], [46, 'VERCORS'], [47, 'VERDON'], [48, 'VESUBIE'], [49, 'BEAUFORTAIN'], [50, 'TARENTAISE'],
  [51, 'HAUTE TARENTAISE'], [52, 'LAUZIERE'], [53, 'ENCOMBRES'], [54, 'VANOISE'], [55, 'MAURIENNE'], [56, 'HAUTE MAURIENNE'],
  [57, 'LES GRANDES ROUSSES'], [58, 'LES CERCES'], [59, 'LE THABOR'], [60, 'LES BAUGES'], [61, 'LE MONT BLANC'],
  [62, 'HURTIERES'], [63, 'ARAVIS'], [64, 'LE CONFLENT'], [65, 'Albanais'], [66, 'Chablais'], [67, 'Giffre'], [68, 'Môle'],
  [69, 'Aiguilles Rouges'], [70, 'Salève'], [71, 'Bassin Chambérien'], [72, 'Jura'],
]

const TGA_ENCADREMENTS: Array<[number, string]> = [[1, 'Non encadré'], [2, 'Encadrement associatif'], [3, 'Encadrement professionnel']]

const TGA_DIPLOME_ENCADRANTS: Array<[number, string]> = [
  [1, 'Guide de haute montagne'],
  [2, 'Moniteur / Monitrice de ski'],
  [3, 'Accompagnateur / Accompagnatrice en moyenne montagne (AMM)'],
  [4, 'DEJEPS Canyonisme'],
  [5, 'DEJEPS Escalade'],
  [6, 'Autres'],
]
/** "amm" chez nous est une abréviation du libellé complet de Lars, "autre" (notre singulier) vs "Autres" (son pluriel) — cas particuliers avant le rapprochement par texte. */
function idDiplomeEncadrant(valeur: unknown): number | null {
  const v = normTxte(valeur)
  if (v === 'AMM') return 3
  if (v === 'AUTRE') return 6
  return idParTexte(valeur, TGA_DIPLOME_ENCADRANTS)
}

const TGA_TYPE_DOMAINES_ORDRE = [
  'Domaine montagne', 'Domaine skiable sur piste', 'Domaine skiable hors-piste', 'Autre à préciser', 'Village / Fond de Vallée',
]

const TGA_LOCPISTES: Array<[number, string]> = [
  [1, 'Piste verte'], [2, 'Piste bleue'], [3, 'Piste rouge'], [4, 'Piste noire'], [5, 'SnowPark et SnowCross'],
  [6, 'Compétition'], [7, 'Hors piste gravitaire'], [8, 'Montagne'], [9, 'Village'],
]

const TGA_NEIGES: Array<[number, string]> = [
  [1, 'Dure'], [2, 'Douce'], [3, 'Verglacée'], [4, 'Humide / de printemps'], [5, 'Poudreuse / fraiche'],
  [6, 'Croutée'], [7, 'Bosselée'], [8, 'Faible enneigement'],
]

// On n'a que 8 directions (rose des vents SNOSM), Lars en a 16 : on prend le point cardinal exact,
// jamais les intermédiaires. Libellés = son champ "point" (déjà en minuscules), pas "name".
const TGA_POINT_CARDINALS: Array<[number, string]> = [
  [1, 'nord'], [3, 'nord-est'], [5, 'est'], [7, 'sud-est'], [9, 'sud'], [11, 'sud-ouest'], [13, 'ouest'], [15, 'nord-ouest'],
]

const TGA_RAS_ORDRE = ['1-FAIBLE', '2-LIMITE', '3-MARQUE', '4-FORT', '5-TRES FORT']
const TGA_AVALANCHE_TYPES_ORDRE = [
  'neige fraiche',
  'neige soufflee (neige ventee)',
  'neige ancienne(sous couche fragile persistante)',
  'avalanche mouillee (neige humide)',
  'avalanche de glissement (avalanche de fond)',
]

/** "Taille d'avalanche" : comparé par le seul numéro 1-5 en tête du libellé — les deux formulations
 * ("coulee (petite avalanche)" chez nous / "Petite avalanche (coulée)" chez Lars) diffèrent sinon. */
function idTailleAvalanche(valeur: unknown): number | null {
  const m = String(valeur ?? '').match(/\d/)
  return m ? parseInt(m[0], 10) : null
}

const TGA_AVALANCHE_DURETES_ORDRE = ['faible (poing)', 'faible (4 doigts)', 'moyen (1 doigt)', 'forte (1 crayon)', 'forte (1 couteau)']
const TGA_AVALANCHE_POSITIONS_ORDRE = [
  'En surface',
  'Enseveli total',
  'Enseveli partiel critique (tête sous la neige)',
  'Enseveli partiel non critique (tête en dehors de la neige)',
]
const TGA_AVALANCHE_POSITION_CORPS_ORDRE = ['Sur le ventre', 'Sur le dos', 'Sur le côté', 'Tête en haut', 'Tête en bas']
const TGA_AVALANCHE_OBSTACLES_ORDRE = ['rocher', 'arbre', 'barre rocheuse', 'barre de serac', 'couloir', 'autre']

// Nos 8 valeurs correspondent aux 7 premières de Lars + "crevasse / rimaye" -> son id 9 (il a en plus
// "Replat", id 8, qu'on n'a pas dans notre menu).
const TGA_AVALANCHE_ENVIRONNEMENTS: Array<[number, string]> = [
  [1, 'ravine'], [2, 'thalweg'], [3, 'creux'], [4, 'doline'], [5, 'gypsiere'], [6, "cours d'eau"], [7, 'lac'], [9, 'crevasse / rimaye'],
]

const TGA_AVALANCHE_MOYENS: Array<[number, string]> = [
  [1, 'DVA'], [2, 'Recco'], [3, 'Chien'], [4, 'Géolocalisation téléphone'], [5, 'Sondage'], [6, 'Indice de surface'], [7, 'Autre'],
]

const CRS_ETAT_MEDICALS_ORDRE = ['Décédé traumatique', 'Décédé non traumatique', 'Blessé', 'Disparu', 'Malade', 'Indemne']
const CRS_STATUTS_ORDRE = ['Victime', 'Témoin', 'Encadrant']

function idSexe(valeur: unknown): number | null {
  const v = normTxte(valeur)
  if (v === 'HOMME') return 1
  if (v === 'FEMME') return 2
  return null
}

// tga_nationalites (table de Lars, transmise remplie le 23/10/2026 — vide dans son premier envoi
// du 20/10/2026) : notre menu Nationalité (OPTIONS_NATIONALITE, src/lib/optionsSnosm.js) n'a que 16
// valeurs fixes au féminin ("Française"), les siennes sont au masculin avec suffixe ("Français-e") —
// pas de rapprochement texte automatique fiable sur un si petit nombre de valeurs, correspondance
// vérifiée une par une plutôt qu'un référentiel complet comme pour les communes (39192 lignes, celui-là
// justifie une table Supabase ; 16 valeurs ne le justifient pas). "Autre" (notre 16e option) n'a pas
// d'équivalent chez lui — volontairement laissé non mappé (null) plutôt que deviné.
const TGA_NATIONALITE_ID_PAR_LIBELLE: Record<string, number> = {
  FRANCAISE: 64,
  BRITANNIQUE: 145,
  ALLEMANDE: 5,
  ITALIENNE: 87,
  ESPAGNOLE: 58,
  SUISSE: 160,
  BELGE: 21,
  NEERLANDAISE: 135,
  PORTUGAISE: 140,
  AUTRICHIENNE: 13,
  POLONAISE: 138,
  AMERICAINE: 60,
  CANADIENNE: 35,
  IRLANDAISE: 84,
  RUSSE: 146,
}
function idNationalite(valeur: unknown): number | null {
  return TGA_NATIONALITE_ID_PAR_LIBELLE[normTxte(valeur)] ?? null
}

const TGA_CIRCONSTANCES: Array<[number, string]> = [
  [1, 'Avalanche'], [2, 'Chute de pierres'], [3, 'Chute de serac'], [4, 'Foudre'], [5, 'Rupture de matériel'],
  [6, 'Décollage ou atterrissage'], [7, 'Vol'], [8, 'Condition physique insuffisante'], [9, 'Dévissage (personne encordée)'],
  [10, 'Equipement du sujet non adapté'], [11, "Erreur d'itinéraire"], [12, 'Erreur technique'],
  [13, 'Glissade ou chute (non usage de la corde)'], [14, 'Noyade'], [15, 'Chute en crevasse'], [16, 'Tempête'],
  [17, 'Asphyxie hors avalanche'], [18, 'Autres'], [19, '(Domaine skiable) Chute solitaire'],
  [20, '(Domaine skiable) Chute contre obstacle naturel'], [21, '(Domaine skiable) Chute contre obstacle artificiel'],
  [22, '(Domaine skiable) Collision entre usagers'], [23, '(Domaine skiable) Avalanche départ spontané'],
  [24, '(Domaine skiable) Avalanche déclenchement provoqué'], [25, '(Domaine skiable) Personne égarée'],
  [26, '(Domaine skiable) Saut de barres'], [27, '(Domaine skiable) Glissade'], [28, '(Domaine skiable) Epuisement'],
  [29, '(Domaine skiable) Hypothermie'], [30, '(Domaine skiable) Non traumatique'], [31, "Pathologies d'altitude"],
]
// Notre option ("tableur SNOSM" historique) a une coquille jamais corrigée : "atterissage" (1 r) au
// lieu de "atterrissage" — on la fait correspondre telle quelle plutôt que de la "corriger" ici (le
// champ reste modifiable en texte libre côté formulaire, toute autre valeur passe par idParTexte).
const ALIAS_CIRCONSTANCE_VICTIME: Record<string, number> = { 'DECOLLAGE OU ATTERISSAGE': 6 }

// Nos libellés viennent désormais de ref_destinations_evac (Supabase, voir chargerDestinationsEvac) —
// texte libre proche mais pas forcément identique mot pour mot à ce que Lars nous a listé ici ; ce qui
// ne matche pas reste simplement non renseigné (jamais deviné), à affiner avec lui après un premier test.
const CRS_DESTINATIONS: Array<[number, string]> = [
  [1, 'CH BRIANÇON'], [2, 'CH DIGNE'], [3, 'CH FOIX'], [4, 'CH GAP'], [5, 'CH LA MURE'], [6, 'CH LANNEMEZAN'], [7, 'CH LOURDES'],
  [8, 'CH PAU'], [9, 'CH PERPIGNAN'], [10, 'CH PUICERDA'], [11, 'CH ST GAUDENS'], [12, 'CH TARBES'], [13, 'CHU AIX MARSEILLE'],
  [14, 'CHU MONTPELLIER'], [15, 'CHU NORD LA TRONCHE'], [16, 'CHU RANGEUIL'], [17, 'CHU SUD GRENOBLE'], [18, 'CLINIQUE BELLEDONNE'],
  [19, 'CLINIQUE CEDRES'], [20, 'CLINIQUE CERET'], [21, 'CLINIQUE PRADES'], [22, 'CHU PASTEUR'], [23, 'CH CANNE'], [24, 'CH GRASSE'],
  [25, 'CHU LENVAL'], [26, 'INSTITUT ARNAUD TZANCK'], [27, 'CABINET MEDICAL'], [28, 'LIBRE'], [29, 'POMPES FUNÈBRES'], [30, 'AUTRE'],
  [31, 'CH ALBERTVILLE'], [32, 'CH ST JEAN DE MAURIENNE'], [33, 'CH CHAMBERY'], [34, 'CH ANNECY'], [35, 'CH LYON'],
  [36, 'CLINIQUE MEDIPOLE'], [37, 'CH GENEVE'], [38, 'CH BOURG ST MAURICE'],
]

// Nos libellés viennent de ReferentielHelicos (Track'Alerte, voir chargerReferentiels), déjà proches des siens.
// ⚠ Vérifié le 20/10/2026 contre le contenu RÉEL de ReferentielHelicos (23 appareils actifs) : 3 ne
// figurent dans AUCUNE des 21 entrées du document de Lars (Choucas 74, Choucas 66, Dragon 13) — appareils
// probablement entrés en service après la rédaction de son schéma. Volontairement laissés NON mappés
// (null) plutôt que devinés — à signaler à Lars.
const CRS_HELICOPTERES: Array<[number, string]> = [
  [1, 'CHOUCAS 04'], [2, 'CHOUCAS 05'], [3, 'CHOUCAS 09'], [4, 'CHOUCAS 65'], [5, 'CHOUCAS 69'], [6, 'CHOUCAS 73'],
  [7, 'DRAGON 34'], [8, 'DRAGON 38-1'], [9, 'DRAGON 38-2'], [10, 'DRAGON 64'], [11, 'DRAGON 65'], [12, 'DRAGON 66'],
  [13, 'DRAGON 69'], [14, 'DRAGON 74'], [15, 'SAMU'], [16, 'AUTRES'], [17, 'DRAGON 06'], [18, 'DRAGON 83'], [19, 'DRAGON 73'],
  [20, 'SAF 145'], [21, 'SAF 135'],
]
// YETI 1/YETI 2 (hélicoptères SAF, voir SnosmEmploiHeliSAFJustification) ne sont pas nommés chez
// Lars, seulement "SAF 145"/"SAF 135" génériques — confirmé par Lars (mail, 20/10/2026) : les deux
// correspondent à SAF 145, le SAF ne vole plus en EC135 (= SAF 135, id 21, donc jamais utilisé ici).
// Renommés YETI 73-1/73-2 dans Track'log le 11/11/2026 (nom gendloc) : les deux noms restent reconnus.
const ALIAS_HELICOPTERE: Record<string, number> = { 'YETI 73-1': 20, 'YETI 73-2': 20, 'YETI 1': 20, 'YETI 2': 20 }

const TGA_METEOS: Array<[number, string]> = [
  [1, 'Ensoleillé / beau temps'], [2, 'Nuageux / couvert'], [3, 'Pluvieux'], [4, 'Venteux'], [5, 'Neigeux'],
  [6, 'Brouillard'], [7, 'Jour Blanc'], [8, 'Tempête de neige'], [9, 'Nuit'], [10, 'Autre'],
]

// Libellés formulés un peu différemment des nôtres (ex. "POSE D'UNE ATTELLE DE BRAS" chez Lars vs
// "POSE ATTELLE DE BRAS" chez nous) : paires explicites plutôt qu'un rapprochement automatique.
const CRS_SECOURISME_EFFECTUES: Array<[number, string]> = [
  [1, 'POSE ATTELLE DE BRAS'], [2, 'POSE ATTELLE JAMBE'], [3, 'POSE ATTELLE EPAULE'],
  [4, 'POSE ATTELLE CERVICO-THORACIQUE'], [5, 'POSE COLLIER CERVICAL'], [6, 'POSE CEINTURE PELVIENNE'],
  [7, 'CONDITIONNEMENT MATELAS COQUILLE'], [8, 'RELEVAGE/CONDITIONNEMENT PERCHE'], [9, 'AIDE A LA MEDICALISATION'],
  [10, 'MISE EN POSITION LATERALE DE SECURITE'], [11, 'REANIMATION CARDIO-PULMONAIRE'],
  [12, 'POSE PANSEMENT COMPRESSIF / GARROT'], [13, 'REALISATION PANSEMENT'], [14, 'BILAN SECOURISME'], [15, 'NEANT'],
]

const CRS_TECHNIQUES_EVACUATIONS: Array<[number, string]> = [
  [1, "HELITREUILLAGE CULOTTE/SANGLE D'EVACUATION"], [2, 'HELITREUILLAGE PERCHE'], [3, 'RECUPERATION HELITREUILLAGE SUR RELAIS'],
  [4, 'RECUPERATION EN APPUI PATIN'], [5, 'MISE EN OEUVRE MAIN COURANTE'], [6, 'MISE EN OEUVRE TYROLIENNE / BALANCIER'],
  [7, 'EVACUATION EN PAROI / CACOLET'], [8, 'DESCENTE TRAINEAU'], [9, 'PORTAGE/BRANCARDAGE'], [10, 'DEPLACEMENT ENCORDE'],
]
// Notre option "HELITREUILLAGE SUR RELAIS" (OPTIONS_TECHNIQUES_EVACUATION) correspond à son
// "RECUPERATION HELITREUILLAGE SUR RELAIS" (id 3) — mot "RECUPERATION" absent chez nous.
const ALIAS_TECHNIQUES_EVACUATION: Record<string, number> = { 'HELITREUILLAGE SUR RELAIS': 3 }

const TGA_BLESSURES: Array<[number, string]> = [
  [1, 'Suspicion de fracture fermée'], [2, 'Suspicion de luxation'], [3, "Suspicion d'entorse"], [4, 'Plaie hémoragique'],
  [5, 'Suspicion de fracture ouverte'], [6, 'Contusion / Hématome'], [7, 'Brûlure'], [8, 'Gelûre'],
  [9, "Suspicion d'hémorragie interne"], [10, 'Problèmes musculaires'], [11, 'Trauma crânien avec perte de connaissance'],
  [12, 'Trauma crânien sans perte de connaissance'], [13, 'Décifit neurologique (de type AVC)'], [14, 'Malaise'], [15, 'Décès'],
  [16, "Crise d'épilepsie"], [17, "Crise d'angoisse / tétanie / spasmophilie"], [18, 'Nausées / vomissement'],
  [19, 'Condition physique (fatigue, hypoglycémie)'], [20, 'Arrêt cardio-respiratoire (ACR)'], [21, 'Choc émotionnel'],
  [22, 'Problème respiratoire'], [23, 'Autre'], [24, 'Problème ophtalmologique'], [25, "Suspicion d'alcoolémie / drogue"],
  [26, 'Hypothermie associée'], [27, 'Dermabrasion'], [28, 'Douleurs thoraciques'], [29, 'Hypothermie isolée'],
  [30, 'Indemnes'], [31, 'MAM'], [32, 'Plaie non hémoragique'],
]
// Vérifié un par un contre OPTIONS_TYPE_BLESSURE (20/10/2026) : mots manquants côté Lars ou côté nous
// ("de"/"d'"), accords différents (pluriel chez lui, singulier chez nous), coquilles de son PDF
// ("hémoragique" 1 r, "Décifit" au lieu de "Déficit") — rapprochement texte insuffisant, alias explicites.
const ALIAS_BLESSURE: Record<string, number> = {
  'ARRET CARDIO RESPIRATOIRE': 20,
  'DEFICIT NEUROLOGIQUE DE TYPE AVC': 13,
  INDEMNE: 30,
  'NAUSEE VOMISSEMENT': 18,
  'PLAIE HEMORRAGIQUE': 4,
  'PLAIE NON HEMORRAGIQUE': 32,
  'PROBLEME MUSCULAIRE': 10,
  'SUSPICION ALCOOLEMIE DROGUE': 25,
  'SUSPICION HEMORRAGIE INTERNE': 9,
  'SUSPICION ENTORSE': 3,
  'SUSPICION FRACTURE FERMEE': 1,
  'SUSPICION FRACTURE OUVERTE': 5,
}

const TGA_LOCALISATIONBLESSURES: Array<[number, string]> = [
  [1, 'Visage'], [2, 'Cou'], [3, 'Rachis cervical'], [4, 'Tête'], [5, 'Thorax'], [6, 'Rachis lombaire'], [7, 'Abdomen'],
  [8, 'Épaule'], [9, 'Clavicule'], [10, 'Bras'], [11, 'Coude'], [12, 'Poignet'], [13, 'Avant-bras'], [14, 'Main'],
  [15, 'Rachis dorsal'], [16, 'Bassin'], [17, 'Doigts'], [18, 'Fémur'], [19, 'Genou'], [20, 'Tibia péroné'], [21, 'Cheville'],
  [22, 'Pied'], [23, 'Organes génitaux'], [24, 'Indemne'], [25, 'Non traumatique'], [26, 'Polytraumatismes'], [27, 'Autres'],
]
// Notre option "Autre" (OPTIONS_LOCALISATION_BLESSURE) vs son "Autres" au pluriel (id 27).
const ALIAS_LOCALISATION_BLESSURE: Record<string, number> = { AUTRE: 27 }

// ---------------------------------------------------------------------------------------------
// Chargement + construction des objets d'export.
// ---------------------------------------------------------------------------------------------
// Lars (24/10/2026, point bloquant) : tout id exporté doit être stable d'un export à l'autre pour
// une même intervention/victime/choix. Affiné le 27/10/2026 : tous les id SNOSM sont des entiers 32
// bits non signés (max 4 294 967 295) — un simple décalage arithmétique de l'EventId Grist ne suffit
// pas (nos EventId ne sont pas bornés, voir scripts/intervention-test.mjs : pas de plage garantie,
// certains dépassent déjà le milliard). Solution : une table de correspondance Supabase par type
// (ref_snosm_id_intervention / ref_snosm_id_victime, voir sql/ref_snosm_id.sql) qui attribue à
// chaque EventId/victime un petit entier UNE SEULE FOIS (séquence démarrant à 20 000, jamais
// réattribué) — stable par construction, quelle que soit la taille de l'identifiant Grist source.
// Nouvelle règle de Lars pour les tables de liaison (remplace sa demande du 23/10) : id >= 100 000,
// formule = id_parent (déjà résolu via la table de correspondance) * 1000 + id_choix — toujours
// >= 20 000 000 puisque le parent est déjà >= 20 000, donc toujours au-dessus de son plancher sans
// calcul supplémentaire, et toujours << 4 294 967 295 tant qu'on reste sous ~4,29 millions d'interventions/
// victimes distinctes un jour exportées (marge considérable).
async function obtenirIdsSnosm(table: string, colonneCle: string, cles: number[]): Promise<Map<number, number>> {
  const carte = new Map<number, number>()
  const clesDistinctes = [...new Set(cles)]
  if (clesDistinctes.length === 0) return carte
  const { data: existantes, error: erreurLecture } = await service.from(table).select(`${colonneCle}, snosm_id`).in(colonneCle, clesDistinctes)
  if (erreurLecture) throw new ErreurHttp(500, `${table} (lecture) : ${erreurLecture.message}`)
  for (const r of (existantes ?? []) as Array<Record<string, number>>) carte.set(r[colonneCle], r.snosm_id)
  const manquantes = clesDistinctes.filter((c) => !carte.has(c))
  if (manquantes.length > 0) {
    // ignoreDuplicates : au cas où deux exports tenteraient d'attribuer un id à la même clé en même
    // temps (improbable, jamais observé, mais sans conséquence si ça arrivait) — on relit ensuite
    // pour récupérer l'id réellement attribué, qu'il vienne de cet appel ou d'un appel concurrent.
    const { error: erreurInsertion } = await service
      .from(table)
      .upsert(manquantes.map((c) => ({ [colonneCle]: c })), { onConflict: colonneCle, ignoreDuplicates: true })
    if (erreurInsertion) throw new ErreurHttp(500, `${table} (insertion) : ${erreurInsertion.message}`)
    const { data: resolues, error: erreurRelecture } = await service.from(table).select(`${colonneCle}, snosm_id`).in(colonneCle, manquantes)
    if (erreurRelecture) throw new ErreurHttp(500, `${table} (relecture) : ${erreurRelecture.message}`)
    for (const r of (resolues ?? []) as Array<Record<string, number>>) carte.set(r[colonneCle], r.snosm_id)
  }
  return carte
}

/** Id stable pour une ligne de table de liaison : id du parent (DÉJÀ résolu via obtenirIdsSnosm, donc
 * petit et stable) * 1000 + id du choix sélectionné — formule exacte demandée par Lars (27/10/2026).
 * Un même parent ne peut pas sélectionner deux fois le même choix (idsParTexteMultiple déduplique),
 * donc ce couple est toujours unique dans sa propre table. */
function idLiaisonStable(idParentPetit: number, idChoix: number): number {
  return idParentPetit * 1000 + idChoix
}
const COLONNES_EXPORT_INTERVENTION = `id, EventId, Section, NumeroIntervention, Statut, ClotureLe, AlerteLe, DepartLe, ArriveeLe, FinLe, Departement, Massif, Commune, Lieu, CoordonneesGPS,
  CirconstancesGenerales, SnosmCirconstancesRecit,
  SnosmNumeroTexte, SnosmOrigineAlerte, SnosmOrigineAlerteAutre, SnosmAlerteLe, SnosmDepartLe, SnosmArriveeLieuxLe, SnosmFinOperationLe,
  SnosmNatureOperation, Activite, Altitude, SnosmMeteo, SnosmTypeDomaine, SnosmLocalisationPiste, SnosmNeige, SnosmEncadrement, SnosmDiplomeEncadrant,
  SnosmTypeOperationMoyens, SnosmGestesSecourisme, SnosmTechniquesEvacuation, SnosmMedicalisation,
  SnosmRenfortGendarmes, SnosmRenfortPompiers, SnosmRenfortPisteurs, SnosmRenfortMedecins, SnosmRenfortAutres,
  SnosmEquipesCynophilesCiviles, SnosmEquipesCynophilesGendarmerie, SnosmEquipesCynophilesPompiers, SnosmEquipesCynophilesPisteurs,
  SnosmEquipesCynophilesCRS, SnosmHelicopteres, SnosmEmploiHeliSAFJustification,
  SnosmAvalanche, SnosmAvalancheType, SnosmAvalancheTaille, SnosmAvalancheNiveauRisque, SnosmAvalancheDeclenchementLe, SnosmAvalanchePointDepartGPS,
  SnosmAvalancheLongueur, SnosmAvalancheLargeurCassure, SnosmAvalancheHauteurCassure, SnosmAvalancheLargeurDepot, SnosmAvalancheAltitude, SnosmAvalanchePente, SnosmAvalancheDenivele, SnosmAvalancheOrientation,
  SnosmAvalancheNombreImpliques, SnosmAvalancheNombreVictimes, SnosmAvalancheNombreBlesses, SnosmAvalancheNombreIndemnes, SnosmAvalancheNombreDecedes`

const COLONNES_EXPORT_VICTIME = `v.id, v.EventId, v.NumeroVictime, v.Sexe, v.DateNaissance, v.Age, v.Nationalite, v.Circonstances, v.Cinetique, v.SnosmStatut, v.SnosmEtatMedical,
  v.SnosmCodePostal, v.SnosmCommune, v.SnosmDestination, v.SnosmFinPriseEnChargeLe, v.SnosmCirconstancesListe,
  v.SnosmLocalisationBlessure, v.SnosmTypeBlessure, v.SnosmVictimeAvalanche,
  v.SnosmAvalancheMoyensLocalisation, v.SnosmAvalancheDistanceM, v.SnosmAvalancheProfondeurCm, v.SnosmAvalancheDureeMn, v.SnosmAvalancheBouchonNeige, v.SnosmAvalanchePocheAir,
  v.SnosmAvalanchePosition1, v.SnosmAvalanchePosition2, v.SnosmAvalancheDureteNeige, v.SnosmAvalancheObstacles, v.SnosmAvalancheEnvironnement, v.SnosmAvalancheMateriel,
  v.SnosmAvalancheSacAirbag, v.SnosmAvalancheMarqueModele, v.SnosmAvalancheAlimentation, v.SnosmAvalancheGonflage, v.SnosmAvalanchePositionVictime, v.SnosmAvalancheSacEtVictime,
  v.SnosmAvalancheDVAPresent, v.SnosmAvalancheDVAEnMarche`

/**
 * Format EXACT attendu par Lars pour toute date ("AAAA-MM-JJ HH:MM:SS", heure locale française, voir
 * "Conventions" de CRS_schema_base.pdf) — jamais l'ISO 8601 UTC de depuisGrist() (ex.
 * "2026-10-20T14:30:00.000Z"), qui ne sert qu'en interne à l'app. `epochSecondes` = valeur brute
 * d'une colonne Grist DateTime (secondes depuis epoch, UTC) ; Europe/Paris gère automatiquement
 * l'heure d'été/hiver, pas de décalage fixe à coder en dur.
 */
function versDateSnosm(epochSecondes: unknown): string | null {
  if (epochSecondes == null || epochSecondes === '') return null
  const date = new Date(Number(epochSecondes) * 1000)
  if (Number.isNaN(date.getTime())) return null
  const parties = new Intl.DateTimeFormat('fr-CA', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const get = (type: string) => parties.find((p) => p.type === type)?.value ?? '00'
  // Certains moteurs JS rendent "24" pour minuit avec hour12:false (quirk connu d'Intl) au lieu de "00".
  const heure = get('hour') === '24' ? '00' : get('hour')
  return `${get('year')}-${get('month')}-${get('day')} ${heure}:${get('minute')}:${get('second')}`
}

/** Âge À LA DATE DE L'INTERVENTION (pas aujourd'hui) — on envoie l'âge, jamais la date de naissance elle-même (trop identifiante). */
function calculerAge(dateNaissanceIso: string | null, dateReferenceIso: string | null): number | null {
  if (!dateNaissanceIso || !dateReferenceIso) return null
  const naissance = new Date(dateNaissanceIso)
  const reference = new Date(dateReferenceIso)
  if (Number.isNaN(naissance.getTime()) || Number.isNaN(reference.getTime())) return null
  let age = reference.getFullYear() - naissance.getFullYear()
  const avantAnniversaire =
    reference.getMonth() < naissance.getMonth() ||
    (reference.getMonth() === naissance.getMonth() && reference.getDate() < naissance.getDate())
  if (avantAnniversaire) age--
  return age
}

/**
 * tga_commune_id — référentiel transmis par Lars (mail du 21/10/2026, dump SQL des 39192 communes
 * INSEE), importé dans la table Supabase `ref_tga_communes` (nom, code_postal) plutôt que codé en dur
 * ici (bien trop volumineux pour un fichier collé à la main dans le dashboard). Appariement par
 * (code postal, nom normalisé) — jamais par nom seul (des dizaines de communes françaises partagent
 * le même nom dans des départements différents) : sans code postal fiable, on laisse null plutôt que
 * de deviner.
 */

/** "Village - 38380" (format Commune, niveau intervention, voir sansCodePostal dans src/lib/registre.js) -> {nom, codePostal}. */
function communeEtCodePostal(valeur: unknown): { nom: string; codePostal: string | null } {
  const texte = String(valeur ?? '').trim()
  const m = texte.match(/^(.*?)\s*-\s*(\d{5})\s*$/)
  if (m) return { nom: m[1].trim(), codePostal: m[2] }
  return { nom: texte, codePostal: null }
}

/**
 * Le référentiel de Lars abrège systématiquement "Saint"/"Sainte" en "St"/"Ste" (convention INSEE
 * standard) — jamais chez nous, où le nom est saisi/affiché en toutes lettres. Sans cette
 * normalisation spécifique aux communes, toute commune "Saint-…"/"Sainte-…" (une bonne partie des
 * communes françaises) ne trouvait aucune correspondance — vérifié le 21/10/2026 sur un vrai export
 * (Saint-Sorlin-d'Arves, Saint-Christophe-en-Oisans…). Volontairement séparée de normTxte() (utilisée
 * par toutes les autres listes) pour ne pas risquer d'effet de bord ailleurs.
 */
function normTxteCommune(valeur: unknown): string {
  return normTxte(valeur).replace(/\bSAINTE\b/g, 'STE').replace(/\bSAINT\b/g, 'ST')
}

/** Charge en un seul aller-retour toutes les communes dont on a besoin pour ce lot d'export (pas une requête par ligne). */
async function chargerCommunesParCodePostal(codesPostaux: string[]): Promise<Map<string, number>> {
  const carte = new Map<string, number>()
  if (codesPostaux.length === 0) return carte
  const { data, error } = await service.from('ref_tga_communes').select('id, nom, code_postal').in('code_postal', codesPostaux)
  if (error) throw new ErreurHttp(500, `ref_tga_communes : ${error.message}`)
  // Le dump de Lars contient des lignes dupliquées pour une même commune (même code INSEE, même nom,
  // même code postal, juste un id différent — vérifié le 21/10/2026, ~10% des communes concernées) :
  // on garde toujours le plus petit id, pour un résultat stable d'un export à l'autre plutôt que
  // dépendant de l'ordre de retour de la requête.
  for (const r of (data ?? []) as Array<{ id: number; nom: string; code_postal: string | null }>) {
    if (!r.code_postal) continue
    const cle = `${r.code_postal}|${normTxteCommune(r.nom)}`
    const existant = carte.get(cle)
    if (existant == null || r.id < existant) carte.set(cle, r.id)
  }
  return carte
}

function idCommune(nom: string | null, codePostal: string | null, carteCommunes: Map<string, number>): number | null {
  if (!nom || !codePostal) return null
  return carteCommunes.get(`${codePostal}|${normTxteCommune(nom)}`) ?? null
}

/**
 * Repli quand le champ Commune de Track'Alerte n'a PAS de code postal accolé (arrive régulièrement
 * selon comment la commune a été saisie à la prise d'alerte — pas systématique, vérifié le 21/10/2026
 * sur une vraie intervention de test où ça bloquait tga_commune_id malgré une saisie normale) : on
 * cherche le nom parmi les seules communes du département de l'intervention (Departement, ex. "05") —
 * l'INSEE interdit deux communes du même nom dans un même département, donc un nom unique dans ce
 * périmètre reste fiable sans code postal. tga_departements étant vide chez Lars, on déduit le
 * département directement des deux premiers chiffres de code_postal dans ref_tga_communes (vrai pour
 * toute la France métropolitaine utile ici), pas besoin de cette table.
 */
/**
 * Track'Alerte stocke parfois le département sans le zéro initial ("5" au lieu de "05", vérifié
 * le 21/10/2026) — sans ce padding, la requête par préfixe de code postal visait "5%" (Manche,
 * Calvados…) au lieu de "05%" (Hautes-Alpes) : mauvais département entièrement, pas juste une
 * correspondance manquée. Ne touche pas à la Corse (2A/2B) ni aux codes à 3 chiffres (outre-mer,
 * hors périmètre CRS Alpes/Pyrénées), qui ne matchent pas le format \d{1,2}.
 */
function normDepartement(valeur: unknown): string {
  const d = String(valeur ?? '').trim()
  return /^\d{1,2}$/.test(d) ? d.padStart(2, '0') : d
}

async function chargerCommunesParDepartement(departements: string[]): Promise<Map<string, number>> {
  const carte = new Map<string, number>()
  if (departements.length === 0) return carte
  const motifs = departements.map((d) => `code_postal.like.${d}%`).join(',')
  const { data, error } = await service.from('ref_tga_communes').select('id, nom, code_insee, code_postal').or(motifs)
  if (error) throw new ErreurHttp(500, `ref_tga_communes (département) : ${error.message}`)
  const parCle = new Map<string, Array<{ id: number; codeInsee: string | null }>>()
  for (const r of (data ?? []) as Array<{ id: number; nom: string; code_insee: string | null; code_postal: string | null }>) {
    if (!r.code_postal) continue
    const cle = `${r.code_postal.slice(0, 2)}|${normTxteCommune(r.nom)}`
    if (!parCle.has(cle)) parCle.set(cle, [])
    parCle.get(cle)!.push({ id: r.id, codeInsee: r.code_insee })
  }
  for (const [cle, lignes] of parCle) {
    // Même garde-fou que chargerCommunesParCodePostal : si deux codes INSEE différents partagent le
    // même nom dans ce département (vraie ambiguïté, jamais observée mais possible), on ne devine pas.
    if (new Set(lignes.map((l) => l.codeInsee)).size > 1) continue
    carte.set(cle, Math.min(...lignes.map((l) => l.id)))
  }
  return carte
}

/** Essaie d'abord (code postal, nom) exact, puis par nom seul dans le département de l'intervention. */
function idCommuneIntervention(
  nom: string,
  codePostal: string | null,
  departement: unknown,
  carteCommunesCp: Map<string, number>,
  carteCommunesDept: Map<string, number>
): number | null {
  const direct = idCommune(nom, codePostal, carteCommunesCp)
  if (direct != null) return direct
  const dept = normDepartement(departement)
  if (!dept) return null
  return carteCommunesDept.get(`${dept}|${normTxteCommune(nom)}`) ?? null
}

/**
 * crs_accidents.circonstances — Lars (27/10/2026) : doit contenir le récit rédigé par l'agent (ce
 * qui s'est passé, ce qui a conduit à l'accident), jamais un texte généré automatiquement. Exporté
 * directement depuis SnosmCirconstancesRecit, un champ dédié à Track'Log, jamais écrit par
 * Track'Alerte — contrairement à CirconstancesGenerales (= "Informations complémentaires"
 * Track'Alerte), délibérément réservé à des repères logistiques terrain et souvent contaminé par
 * des données personnelles (confirmé sur un vrai export de test, 426 interventions, 21/10/2026) :
 * AlertForm.jsx:2418 côté Track'Alerte. SnosmCirconstancesRecit ne pouvant jamais hériter de cette
 * contamination (Track'Alerte n'y écrit jamais), aucune vérification supplémentaire n'est nécessaire
 * ici. Pré-rempli côté formulaire (src/components/snosm/FicheSnosm.jsx) avec un brouillon généré
 * depuis les champs structurés des victimes (genererCirconstancesGlobales, src/lib/optionsSnosm.js),
 * que l'agent est censé relire et réécrire en un vrai récit avant de valider le TO.
 */

/** Une intervention -> crs_accidents (champs qu'on peut remplir) + les id de ses tables de liaison. */
function construireAccident(
  f: Record<string, unknown>,
  carteCommunesCp: Map<string, number>,
  carteCommunesDept: Map<string, number>,
  idSnosmAccident: number
) {
  const { nom: communeNom, codePostal: communeCp } = communeEtCodePostal(f.Commune)
  const accident = {
    // Id résolu via ref_snosm_id_intervention (voir obtenirIdsSnosm) — stable d'un export à l'autre
    // pour une même intervention, demande de Lars (20/10/2026, précisée le 27/10/2026 : petit entier
    // 32 bits, pas un simple décalage de l'EventId Grist qui peut déjà être arbitrairement grand).
    id: idSnosmAccident,
    crs_unite_id: crsUniteId(f.Section as string),
    no_texte: f.SnosmNumeroTexte || f.NumeroIntervention || null,
    crs_origine_id: idParIndex(f.SnosmOrigineAlerte, CRS_ORIGINES_ORDRE),
    origine: f.SnosmOrigineAlerteAutre || null,
    // Repli sur les champs de base (toujours renseignés par Track'Alerte, main courante) quand l'onglet
    // SNOSM n'a pas été rempli à la main — sinon gdh_alerte/gdh_debut/gdh_fin/gdh_sur_lieux restent vides
    // pour la quasi-totalité des interventions (constat de Lars, 24/10/2026, point 3).
    gdh_alerte: versDateSnosm(f.SnosmAlerteLe || f.AlerteLe),
    gdh_debut: versDateSnosm(f.SnosmDepartLe || f.DepartLe),
    gdh_fin: versDateSnosm(f.SnosmFinOperationLe || f.FinLe),
    gdh_sur_lieux: versDateSnosm(f.SnosmArriveeLieuxLe || f.ArriveeLe),
    tga_massif_id: idParTexte(f.Massif, TGA_MASSIFS),
    tga_commune_id: idCommuneIntervention(communeNom, communeCp, f.Departement, carteCommunesCp, carteCommunesDept),
    lieu_compl: f.Lieu || null,
    // varchar(50), "texte libre (formats variés)" chez Lars — normalisé en degrés décimaux « lat, lon »
    // 6 décimales (décision utilisateur, 21/11/2026) ; texte non reconnu transmis tel quel (tronqué à 50).
    gps: gpsDecimal(f.CoordonneesGPS)?.slice(0, 50) ?? null,
    crs_nature_operation_id: idParIndex(f.SnosmNatureOperation, CRS_NATURE_OPERATIONS_ORDRE),
    crs_nature_activite_id: idParTexte(f.Activite, CRS_NATURE_ACTIVITES, ALIAS_NATURE_ACTIVITE),
    altitude: entierSi(f.Altitude),
    tga_encadrement_id: idParTexte(f.SnosmEncadrement, TGA_ENCADREMENTS),
    tga_diplome_encadrant_id: idDiplomeEncadrant(f.SnosmDiplomeEncadrant),
    tga_type_domaine_id: idParIndex(f.SnosmTypeDomaine, TGA_TYPE_DOMAINES_ORDRE),
    tga_locpiste_id: idParTexte(f.SnosmLocalisationPiste, TGA_LOCPISTES),
    tga_neige_id: idParTexte(f.SnosmNeige, TGA_NEIGES),
    crs_operation: idParIndex(f.SnosmTypeOperationMoyens, ['Héliportée', 'Terrestre', 'Mixte']),
    medicalisation: idParIndex(f.SnosmMedicalisation, ['Oui', 'Non', 'Non obtenue']),
    cyno_crs: entierSi(f.SnosmEquipesCynophilesCRS),
    helicoptere_prive_raison: f.SnosmEmploiHeliSAFJustification || null,
    circonstances: (f.SnosmCirconstancesRecit as string) || null,
    sec_pghm: entierSi(f.SnosmRenfortGendarmes),
    sec_pompiers: entierSi(f.SnosmRenfortPompiers),
    sec_pisteurs: entierSi(f.SnosmRenfortPisteurs),
    sec_autres: entierSi(f.SnosmRenfortAutres),
    medecin: entierSi(f.SnosmRenfortMedecins),
    cyno_gie: entierSi(f.SnosmEquipesCynophilesGendarmerie),
    cyno_pompiers: entierSi(f.SnosmEquipesCynophilesPompiers),
    cyno_autres: entierSi(f.SnosmEquipesCynophilesCiviles),
    cyno_pisteurs: entierSi(f.SnosmEquipesCynophilesPisteurs),
    avalanche: depuisGrist(f.SnosmAvalanche, 'bool') ? 1 : 0,
    tga_avalanche_type_depot_id: idTailleAvalanche(f.SnosmAvalancheTaille),
    tga_avalanche_type_id: idParIndex(f.SnosmAvalancheType, TGA_AVALANCHE_TYPES_ORDRE),
    tga_ra_id: idParIndex(f.SnosmAvalancheNiveauRisque, TGA_RAS_ORDRE),
    avalanche_heure_declenchement: versDateSnosm(f.SnosmAvalancheDeclenchementLe),
    avalanche_pd_gps: f.SnosmAvalanchePointDepartGPS || null,
    avalanche_longueur: entierSi(f.SnosmAvalancheLongueur),
    avalanche_largeur: entierSi(f.SnosmAvalancheLargeurCassure),
    avalanche_hauteur_cassure: entierSi(f.SnosmAvalancheHauteurCassure),
    avalanche_largeur_depot: entierSi(f.SnosmAvalancheLargeurDepot),
    avalanche_altitude: entierSi(f.SnosmAvalancheAltitude),
    avalanche_denivele_total: entierSi(f.SnosmAvalancheDenivele),
    avalanche_pente: f.SnosmAvalanchePente || null,
    tga_point_cardinal_id: idParTexte(f.SnosmAvalancheOrientation, TGA_POINT_CARDINALS),
    // "Nombre de victimes" chez Lars (avalanche_nb_participants) — distinct de avalanche_nb_impliques
    // ("Nombre d'impliqués") juste en dessous, deux champs séparés dans son schéma.
    avalanche_nb_participants: entierSi(f.SnosmAvalancheNombreVictimes),
    avalanche_nb_impliques: entierSi(f.SnosmAvalancheNombreImpliques),
    avalanche_nb_blesses: entierSi(f.SnosmAvalancheNombreBlesses),
    avalanche_nb_indemnes: entierSi(f.SnosmAvalancheNombreIndemnes),
    avalanche_nb_decedes: entierSi(f.SnosmAvalancheNombreDecedes),
  }

  const liaisons = {
    helicopteres: idsParTexteMultiple(f.SnosmHelicopteres, CRS_HELICOPTERES, ALIAS_HELICOPTERE),
    meteos: idsParTexteMultiple(f.SnosmMeteo, TGA_METEOS),
    secourismeEffectues: idsParTexteMultiple(f.SnosmGestesSecourisme, CRS_SECOURISME_EFFECTUES),
    techniquesEvacuations: idsParTexteMultiple(f.SnosmTechniquesEvacuation, CRS_TECHNIQUES_EVACUATIONS, ALIAS_TECHNIQUES_EVACUATION),
  }

  return { accident, liaisons }
}

/** Une victime -> crs_victimes (champs qu'on peut remplir) + les id de ses tables de liaison. */
function construireVictime(
  v: Record<string, unknown>,
  alerteLeIso: string | null,
  carteCommunes: Map<string, number>,
  idSnosmVictime: number,
  idSnosmAccidentParent: number
) {
  const ageCalcule = calculerAge((v.DateNaissance as string) || null, alerteLeIso)
  // Pelle/Sonde/RECCO : 3 colonnes séparées chez Lars (crs_victimes), un seul champ "Matériel utilisé"
  // à choix multiple chez nous — 1/2 seulement si le champ a été renseigné (sinon vide, pas "Non" par défaut).
  const materielBrut = String(v.SnosmAvalancheMateriel ?? '').toLowerCase()
  const materielRenseigne = materielBrut.trim().length > 0

  const victime = {
    // Id résolu via ref_snosm_id_victime (voir obtenirIdsSnosm) — même logique que crs_accident.id.
    id: idSnosmVictime,
    crs_accident_id: idSnosmAccidentParent,
    crs_statut_id: idParIndex(v.SnosmStatut, CRS_STATUTS_ORDRE) ?? 1,
    crs_etat_medical_id: idParIndex(v.SnosmEtatMedical, CRS_ETAT_MEDICALS_ORDRE),
    tga_commune_id: idCommune((v.SnosmCommune as string) || null, (v.SnosmCodePostal as string) || null, carteCommunes),
    tga_nationalite_id: idNationalite(v.Nationalite),
    tga_circonstance_id: idParTexte(v.SnosmCirconstancesListe, TGA_CIRCONSTANCES, ALIAS_CIRCONSTANCE_VICTIME),
    crs_destination_id: idParTexte(v.SnosmDestination, CRS_DESTINATIONS),
    age: ageCalcule ?? entierSi(v.Age),
    tga_sexe_id: idSexe(v.Sexe),
    heure_fin_prise_charge: versDateSnosm(v.SnosmFinPriseEnChargeLe),
    avalanche_distance: entierSi(v.SnosmAvalancheDistanceM),
    avalanche_profondeur: entierSi(v.SnosmAvalancheProfondeurCm),
    avalanche_bouchon: idParIndex(v.SnosmAvalancheBouchonNeige, ['oui', 'non', 'ne sais pas']),
    avalanche_duree: entierSi(v.SnosmAvalancheDureeMn),
    avalanche_poche: idParIndex(v.SnosmAvalanchePocheAir, ['oui', 'non', 'ne sais pas']),
    tga_avalanche_position_id: idParIndex(v.SnosmAvalanchePosition1, TGA_AVALANCHE_POSITIONS_ORDRE),
    tga_avalanche_durete_id: idParIndex(v.SnosmAvalancheDureteNeige, TGA_AVALANCHE_DURETES_ORDRE),
    avalanche_dva: idParIndex(v.SnosmAvalancheDVAPresent, ['oui', 'non']),
    avalanche_dva_en_marche: idParIndex(v.SnosmAvalancheDVAEnMarche, ['oui', 'non']),
    avalanche_pelle: materielRenseigne ? (materielBrut.includes('pelle') ? 1 : 2) : null,
    avalanche_sonde: materielRenseigne ? (materielBrut.includes('sonde') ? 1 : 2) : null,
    avalanche_recco: materielRenseigne ? (materielBrut.includes('recco') ? 1 : 2) : null,
    avalanche_sac_airbag: idParIndex(v.SnosmAvalancheSacAirbag, ['oui', 'non']),
    avalanche_sac_airbag_marque_modele: v.SnosmAvalancheMarqueModele || null,
    avalanche_sac_airbag_alimentation: idParIndex(v.SnosmAvalancheAlimentation, ['cartouche', 'électrique']),
    avalanche_sac_airbag_gonfle: idParIndex(v.SnosmAvalancheGonflage, ['complètement', 'partiellement', 'non']),
    avalanche_sac_airbag_sur_victime: idParIndex(v.SnosmAvalanchePositionVictime, ['avec ventrale', 'sans ventrale', 'non']),
    avalanche_sac_airbag_lies_separes: idParIndex(v.SnosmAvalancheSacEtVictime, ['liés', 'séparés']),
  }

  const liaisons = {
    blessures: idsParTexteMultiple(v.SnosmTypeBlessure, TGA_BLESSURES, ALIAS_BLESSURE),
    localisationsBlessures: idsParTexteMultiple(v.SnosmLocalisationBlessure, TGA_LOCALISATIONBLESSURES, ALIAS_LOCALISATION_BLESSURE),
    environnement: idParTexte(v.SnosmAvalancheEnvironnement, TGA_AVALANCHE_ENVIRONNEMENTS),
    moyen: idParTexte(v.SnosmAvalancheMoyensLocalisation, TGA_AVALANCHE_MOYENS),
    obstacle: idParIndex(v.SnosmAvalancheObstacles, TGA_AVALANCHE_OBSTACLES_ORDRE),
    positionCorps: idParIndex(v.SnosmAvalanchePosition2, TGA_AVALANCHE_POSITION_CORPS_ORDRE),
  }

  return { victime, liaisons }
}

async function construireZip(fichiers: Record<string, unknown>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [nom, contenu] of Object.entries(fichiers)) zip.file(nom, JSON.stringify(contenu, null, 2))
  return await zip.generateAsync({ type: 'uint8array' })
}

function versBase64(octets: Uint8Array): string {
  let binaire = ''
  for (const o of octets) binaire += String.fromCharCode(o)
  return btoa(binaire)
}

async function lireConfigEnvoiSnosm() {
  const { data, error } = await service
    .from('reglages_techniques')
    .select('cle, valeur')
    .in('cle', ['resend_api_key', 'snosm_email_expediteur', 'snosm_email_destinataire'])
  if (error) throw new ErreurHttp(500, `reglages_techniques : ${error.message}`)
  const parCle = Object.fromEntries((data ?? []).map((r: { cle: string; valeur: string }) => [r.cle, r.valeur]))
  if (!parCle.resend_api_key || !parCle.snosm_email_expediteur) throw new ErreurHttp(500, 'Envoi SNOSM non configuré (reglages_techniques).')
  return parCle as { resend_api_key: string; snosm_email_expediteur: string; snosm_email_destinataire?: string }
}

async function envoyerEmailSnosm(expediteur: string, destinataire: string, sujet: string, nomFichierZip: string, zipBase64: string) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${(await lireConfigEnvoiSnosm()).resend_api_key}` },
    body: JSON.stringify({
      from: expediteur,
      to: destinataire,
      subject: sujet,
      html: `<p>Export automatique Track'Log.</p><p>Fichier joint : ${nomFichierZip}</p>`,
      attachments: [{ filename: nomFichierZip, content: zipBase64 }],
    }),
  })
  if (!r.ok) throw new ErreurHttp(502, `Resend : ${r.status} ${await r.text()}`)
  return await r.json()
}

const TOUTES_SECTIONS_SNOSM = [
  'CRS38', 'CRS38H', 'CRS05', 'CRS73', 'CRS73M', 'CRS73C',
  'CRS06', 'CRS06S', 'CRS06V', 'CRS65', 'CRS65G', 'CRS65L', 'CRS65S', 'CRS66', 'CRS66B',
]

/** Construit les fichiers JSON (format Lars) pour une période donnée — utilisé par exporterSnosm (ZIP + mail) et apercuSnosm (debug, sans mail). */
async function construireExportSnosm(docId: string, apiKey: string, params: { debut?: string; fin?: string; squadCodes?: string[] }) {
  // Une section de formation (CNEAS) n'est JAMAIS exportée vers Lars, même demandée
  // explicitement — ses interventions ne sont de toute façon pas dans ce document.
  const codesFormation = await lireCodesFormation()
  const demandes = params.squadCodes?.length ? params.squadCodes : TOUTES_SECTIONS_SNOSM
  const squadCodes = demandes.filter((c) => !codesFormation.has(c))
  if (squadCodes.length === 0) throw new ErreurHttp(400, 'Aucune section opérationnelle à exporter.')
  const fin = params.fin ? new Date(params.fin) : new Date()
  const debut = params.debut ? new Date(params.debut) : new Date(fin.getTime() - 31 * 24 * 3600 * 1000)
  const debutEpoch = Math.floor(debut.getTime() / 1000)
  const finEpoch = Math.floor(fin.getTime() / 1000)
  const placeholders = squadCodes.map(() => '?').join(', ')

  const [lignesInterventions, lignesVictimes] = await Promise.all([
    requeteGrist(
      docId,
      apiKey,
      // SnosmTOCreeLe is not null : le secouriste a validé/créé le TO — seul critère fiable de
      // "l'onglet SNOSM a réellement été rempli" (une intervention clôturée côté Track'Alerte ne
      // l'est pas forcément côté formulaire SNOSM, parfois rempli en groupe en fin de journée).
      // Décision utilisateur (24/10/2026) : ne jamais exporter une intervention non complétée.
      `select ${COLONNES_EXPORT_INTERVENTION} from Interventions where Section in (${placeholders}) and Statut != 'brouillon' and ClotureLe is not null and SnosmTOCreeLe is not null and AlerteLe >= ? and AlerteLe < ? order by AlerteLe asc`,
      [...squadCodes, debutEpoch, finEpoch]
    ),
    requeteGrist(
      docId,
      apiKey,
      `select ${COLONNES_EXPORT_VICTIME} from Victimes v join Interventions i on i.EventId = v.EventId where i.Section in (${placeholders}) and i.Statut != 'brouillon' and i.ClotureLe is not null and i.SnosmTOCreeLe is not null and i.AlerteLe >= ? and i.AlerteLe < ?`,
      [...squadCodes, debutEpoch, finEpoch]
    ),
  ])

  const parEventId = new Map<number, Record<string, unknown>>()
  for (const f of lignesInterventions) parEventId.set(f.EventId as number, f)

  // Un seul aller-retour vers ref_tga_communes pour tout le lot (pas une requête par intervention/victime).
  const codesPostauxInterventions = lignesInterventions.map((f) => communeEtCodePostal(f.Commune).codePostal)
  const codesPostauxVictimes = (lignesVictimes as Array<Record<string, unknown>>).map((v) => (v.SnosmCodePostal as string) || null)
  const codesPostauxDistincts = [...new Set([...codesPostauxInterventions, ...codesPostauxVictimes].filter((cp): cp is string => Boolean(cp)))]
  // Départements de TOUTES les interventions (pas seulement celles sans code postal dans le texte) :
  // sert aussi de repli quand le code postal présent dans le texte ne matche pas (ex. article "Le/La"
  // manquant) — toujours plus utile qu'un simple null.
  const departementsDistincts = [...new Set(lignesInterventions.map((f) => normDepartement(f.Departement)).filter(Boolean))]
  const [carteCommunesCp, carteCommunesDept, idsSnosmAccidents, idsSnosmVictimes] = await Promise.all([
    chargerCommunesParCodePostal(codesPostauxDistincts),
    chargerCommunesParDepartement(departementsDistincts),
    obtenirIdsSnosm('ref_snosm_id_intervention', 'event_id', lignesInterventions.map((f) => f.EventId as number)),
    obtenirIdsSnosm(
      'ref_snosm_id_victime',
      'victime_id',
      (lignesVictimes as Array<Record<string, unknown>>).map((v) => v.id as number)
    ),
  ])

  const CrsAccident: unknown[] = []
  const CrsAccidentsHelicoptere: unknown[] = []
  const CrsAccidentsMeteo: unknown[] = []
  const CrsAccidentsSecourismeEffectue: unknown[] = []
  const CrsAccidentsTechniquesEvacuation: unknown[] = []

  for (const f of lignesInterventions) {
    const idSnosmAccident = idsSnosmAccidents.get(f.EventId as number)!
    const { accident, liaisons } = construireAccident(f, carteCommunesCp, carteCommunesDept, idSnosmAccident)
    CrsAccident.push(accident)
    for (const helicoId of liaisons.helicopteres)
      CrsAccidentsHelicoptere.push({ id: idLiaisonStable(idSnosmAccident, helicoId), crs_accident_id: accident.id, crs_helicoptere_id: helicoId })
    for (const meteoId of liaisons.meteos)
      CrsAccidentsMeteo.push({ id: idLiaisonStable(idSnosmAccident, meteoId), crs_accident_id: accident.id, tga_meteo_id: meteoId })
    for (const gesteId of liaisons.secourismeEffectues)
      CrsAccidentsSecourismeEffectue.push({ id: idLiaisonStable(idSnosmAccident, gesteId), crs_accident_id: accident.id, crs_secourisme_effectue_id: gesteId })
    for (const techId of liaisons.techniquesEvacuations)
      CrsAccidentsTechniquesEvacuation.push({
        id: idLiaisonStable(idSnosmAccident, techId),
        crs_accident_id: accident.id,
        crs_techniques_evacuation_id: techId,
      })
  }

  const CrsVictime: unknown[] = []
  const CrsVictimesBlessure: unknown[] = []
  const CrsVictimesLocalisationblessure: unknown[] = []
  const CrsVictimesAvalancheEnvironnement: unknown[] = []
  const CrsVictimesAvalancheMoyen: unknown[] = []
  const CrsVictimesAvalancheObstacle: unknown[] = []
  const CrsVictimesAvalanchePositionCorp: unknown[] = []

  for (const v of lignesVictimes as Array<Record<string, unknown> & { EventId: number }>) {
    const interv = parEventId.get(v.EventId)
    const alerteLeIso = interv ? (depuisGrist(interv.SnosmAlerteLe || interv.AlerteLe, 'datetime') as string | null) : null
    const idSnosmVictime = idsSnosmVictimes.get(v.id as number)!
    const idSnosmAccidentParent = idsSnosmAccidents.get(v.EventId)!
    const { victime, liaisons } = construireVictime(v, alerteLeIso, carteCommunesCp, idSnosmVictime, idSnosmAccidentParent)
    CrsVictime.push(victime)
    for (const blessureId of liaisons.blessures)
      CrsVictimesBlessure.push({ id: idLiaisonStable(idSnosmVictime, blessureId), crs_victime_id: victime.id, tga_blessure_id: blessureId })
    for (const locId of liaisons.localisationsBlessures)
      CrsVictimesLocalisationblessure.push({
        id: idLiaisonStable(idSnosmVictime, locId),
        crs_victime_id: victime.id,
        tga_localisationblessure_id: locId,
      })
    if (liaisons.environnement != null)
      CrsVictimesAvalancheEnvironnement.push({
        id: idLiaisonStable(idSnosmVictime, liaisons.environnement),
        crs_victime_id: victime.id,
        tga_avalanche_environnement_id: liaisons.environnement,
      })
    if (liaisons.moyen != null)
      CrsVictimesAvalancheMoyen.push({
        id: idLiaisonStable(idSnosmVictime, liaisons.moyen),
        crs_victime_id: victime.id,
        tga_avalanche_moyen_id: liaisons.moyen,
      })
    if (liaisons.obstacle != null)
      CrsVictimesAvalancheObstacle.push({
        id: idLiaisonStable(idSnosmVictime, liaisons.obstacle),
        crs_victime_id: victime.id,
        tga_avalanche_obstacle_id: liaisons.obstacle,
      })
    if (liaisons.positionCorps != null)
      CrsVictimesAvalanchePositionCorp.push({
        id: idLiaisonStable(idSnosmVictime, liaisons.positionCorps),
        crs_victime_id: victime.id,
        tga_avalanche_position_corp_id: liaisons.positionCorps,
      })
  }

  return {
    periode: `${debut.toISOString().slice(0, 10)}_au_${fin.toISOString().slice(0, 10)}`,
    fichiers: {
      'CrsAccident.json': CrsAccident,
      'CrsVictime.json': CrsVictime,
      'CrsAccidentsHelicoptere.json': CrsAccidentsHelicoptere,
      'CrsAccidentsMeteo.json': CrsAccidentsMeteo,
      'CrsAccidentsSecourismeEffectue.json': CrsAccidentsSecourismeEffectue,
      'CrsAccidentsTechniquesEvacuation.json': CrsAccidentsTechniquesEvacuation,
      'CrsVictimesBlessure.json': CrsVictimesBlessure,
      'CrsVictimesLocalisationblessure.json': CrsVictimesLocalisationblessure,
      'CrsVictimesAvalancheEnvironnement.json': CrsVictimesAvalancheEnvironnement,
      'CrsVictimesAvalancheMoyen.json': CrsVictimesAvalancheMoyen,
      'CrsVictimesAvalancheObstacle.json': CrsVictimesAvalancheObstacle,
      'CrsVictimesAvalanchePositionCorp.json': CrsVictimesAvalanchePositionCorp,
    },
    nombreInterventions: CrsAccident.length,
    nombreVictimes: CrsVictime.length,
  }
}

async function exporterSnosm(
  docId: string,
  apiKey: string,
  params: { debut?: string; fin?: string; destinataire?: string; squadCodes?: string[] }
) {
  const config = await lireConfigEnvoiSnosm()
  const destinataire = params.destinataire || config.snosm_email_destinataire
  if (!destinataire) throw new ErreurHttp(400, 'Aucun destinataire (ni params.destinataire, ni snosm_email_destinataire).')

  const { periode, fichiers, nombreInterventions, nombreVictimes } = await construireExportSnosm(docId, apiKey, params)

  // Préfixe "CRS" + horodatage de génération (pas la période couverte) : convention demandée par
  // Lars, qui reprend le format de l'export actuel (ex. CRS_2026-09-11_122947.zip).
  const maintenant = new Date()
  const iso = maintenant.toISOString()
  const dateDuJour = iso.slice(0, 10)
  const heureDuJour = iso.slice(11, 19).replace(/:/g, '')
  const nomFichierZip = `CRS_${dateDuJour}_${heureDuJour}.zip`
  const octetsZip = await construireZip(fichiers)
  const zipBase64 = versBase64(octetsZip)

  await envoyerEmailSnosm(config.snosm_email_expediteur, destinataire, `Export SNOSM Track'Log — ${periode}`, nomFichierZip, zipBase64)

  return { nombreInterventions, nombreVictimes, destinataire, periode, fichiers: Object.keys(fichiers) }
}

/** Debug — mêmes données que exporterSnosm, renvoyées directement dans la réponse HTTP (pas de ZIP, pas de mail). */
async function apercuSnosm(docId: string, apiKey: string, params: { debut?: string; fin?: string; squadCodes?: string[] }) {
  const { fichiers, nombreInterventions, nombreVictimes } = await construireExportSnosm(docId, apiKey, params)
  return { fichiers, nombreInterventions, nombreVictimes }
}

Deno.serve(async (requete) => {
  if (requete.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })

  try {
    const { action, params = {} } = await requete.json()

    // Job planifié (pg_cron -> net.http_post), jamais une session de poste : pas de notion de
    // section/région ici (l'anonymisation s'applique à toutes les interventions), donc authentifié
    // par un secret dédié plutôt que par tracklog_squad_codes_region() — vérifié AVANT tout le reste.
    if (action === 'anonymiserAnciennes') {
      await verifierSecretCron(requete)
      const { docId, apiKey } = await lireCleGrist()
      const resultat = await anonymiserAnciennesInterventions(docId, apiKey)
      return reponse({ ok: true, ...resultat })
    }
    if (action === 'exporterSnosm') {
      await verifierSecretCron(requete)
      const { docId, apiKey } = await lireCleGrist()
      const resultat = await exporterSnosm(docId, apiKey, params)
      return reponse({ ok: true, ...resultat })
    }
    if (action === 'synchroniserReferentiels') {
      await verifierSecretCron(requete)
      const { docId, apiKey } = await lireCleGrist()
      const resultats = await synchroniserReferentiels(docId, apiKey)
      return reponse({ ok: true, resultats })
    }
    if (action === 'synchroniserMainCourante') {
      await verifierSecretCron(requete)
      const resultats = await synchroniserMainCourante(params)
      return reponse({ ok: true, resultats })
    }
    if (action === 'apercuSnosm') {
      await verifierSecretCron(requete)
      const { docId, apiKey } = await lireCleGrist()
      const resultat = await apercuSnosm(docId, apiKey, params)
      return reponse({ ok: true, ...resultat })
    }

    const auth = requete.headers.get('Authorization') ?? ''
    const commeAppelant = createClient(url, anonKey, { global: { headers: { Authorization: auth } } })

    const { data: codesRegion, error: erreurRegion } = await commeAppelant.rpc('tracklog_squad_codes_region')
    if (erreurRegion) throw new ErreurHttp(401, 'Poste non identifié.')

    // Tables de référence (miroir Grist, voir synchroniserReferentiels) : tout poste identifié les
    // lit, comme il lit aujourd'hui `sections` ou l'annuaire dans Supabase — pas de squadCodes à
    // fournir. Toujours le vrai document, jamais celui de formation.
    if (action === 'tablesReference') {
      // Un appel avec la seule clé publique (sans session de poste) ne lève pas d'erreur sur
      // tracklog_squad_codes_region : il obtient une liste VIDE. Il faut donc l'exiger non vide.
      if ((codesRegion ?? []).length === 0) throw new ErreurHttp(401, 'Poste non identifié.')
      const { docId, apiKey } = await lireCleGrist()
      const tables = await lireTablesReference(docId, apiKey)
      return reponse({ ok: true, ...tables })
    }
    // Main courante (copie de Track'Alerte, lecture seule) : périmètre propre, plus étroit que la
    // région — voir postesMcPermis. Les squadCodes du client ne servent qu'à choisir parmi eux.
    if (action === 'mainCourante') {
      const resultat = await lireMainCourante(commeAppelant, params)
      return reponse({ ok: true, ...resultat })
    }
    if (action === 'effectifsDuJour') {
      if (!(codesRegion ?? []).includes(params.section)) throw new ErreurHttp(403, 'Hors de votre région.')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(params.jour ?? ''))) throw new ErreurHttp(400, 'Jour invalide.')
      const { docId, apiKey } = await lireCleGrist()
      const effectifs = await effectifsDuJourGrist(docId, apiKey, params.section, params.jour)
      return reponse({ ok: true, effectifs })
    }

    const squadCodesDemandes: string[] = params.squadCodes ?? []
    let squadCodes = squadCodesDemandes.filter((c) => (codesRegion ?? []).includes(c))
    if (squadCodes.length === 0) throw new ErreurHttp(403, 'Aucune section autorisée.')

    // Écriture : seulement sa propre section (section mère + ses postes rattachés, ex. Albertville,
    // Modane, Courchevel) — jamais une autre section de la région, que l'on peut seulement consulter
    // (demandé le 19/11/2026). verifierEcritureAutorisee refuse alors toute fiche hors de ces codes.
    if (ACTIONS_ECRITURE.has(action)) {
      const codesSection = await codesDeMaSection(commeAppelant)
      squadCodes = squadCodes.filter((c) => codesSection.includes(c))
      if (squadCodes.length === 0) throw new ErreurHttp(403, "Modification réservée à la section qui a pris l'intervention.")
    }

    const cles = await lireCleGrist()
    const { apiKey } = cles

    // Aiguillage formation : une demande qui ne porte QUE sur des sections de formation (le CNEAS
    // qui consulte ses propres fiches) lit et écrit le document Grist de formation. Une demande
    // mixte (vue région d'un autre poste) laisse tomber les sections de formation et reste sur le
    // vrai document : les fiches d'exercice n'apparaissent jamais au milieu des vraies.
    // Référentiels (listes de choix) : toujours le vrai document, en lecture seule.
    const codesFormation = await lireCodesFormation()
    let docId = cles.docId
    if (action !== 'referentiels' && action !== 'gradesSecouristes') {
      if (squadCodes.every((c) => codesFormation.has(c))) {
        if (!cles.docIdFormation) throw new ErreurHttp(503, 'Document Grist de formation non configuré.')
        docId = cles.docIdFormation
      } else {
        squadCodes = squadCodes.filter((c) => !codesFormation.has(c))
      }
    }

    if (action === 'evenements') {
      const evenements = await listerEvenements(docId, apiKey, squadCodes, params)
      return reponse({ ok: true, evenements })
    }
    if (action === 'fiche') {
      const evenement = await ficheEvenement(docId, apiKey, squadCodes, params.eventId)
      if (!evenement) throw new ErreurHttp(404, 'Intervention introuvable.')
      return reponse({ ok: true, evenement })
    }
    if (action === 'updateIntervention') {
      await updateIntervention(docId, apiKey, squadCodes, params.eventId, params.champs)
      return reponse({ ok: true })
    }
    if (action === 'updateVictime') {
      await updateVictime(docId, apiKey, squadCodes, params.eventId, params.victimeId, params.champs)
      return reponse({ ok: true })
    }
    if (action === 'ajouterVictime') {
      const id = await ajouterVictime(docId, apiKey, squadCodes, params.eventId)
      return reponse({ ok: true, id })
    }
    if (action === 'supprimerVictime') {
      await supprimerVictime(docId, apiKey, squadCodes, params.eventId, params.victimeId)
      return reponse({ ok: true })
    }
    if (action === 'listerEffectifs') {
      const effectifs = await listerEffectifs(docId, apiKey, squadCodes, params.eventId)
      return reponse({ ok: true, effectifs })
    }
    if (action === 'ajouterEffectif') {
      const id = await ajouterEffectif(docId, apiKey, squadCodes, params.eventId, params.champs)
      return reponse({ ok: true, id })
    }
    if (action === 'modifierEffectif') {
      await modifierEffectif(docId, apiKey, squadCodes, params.eventId, params.effectifId, params.champs)
      return reponse({ ok: true })
    }
    if (action === 'supprimerEffectif') {
      await supprimerEffectif(docId, apiKey, squadCodes, params.eventId, params.effectifId)
      return reponse({ ok: true })
    }
    if (action === 'referentiels') {
      const referentiels = await listerReferentiels(docId, apiKey)
      return reponse({ ok: true, referentiels })
    }
    if (action === 'gradesSecouristes') {
      const grades = await chargerGrades()
      return reponse({ ok: true, grades })
    }
    if (action === 'cosTelephonisteDuJour') {
      if (!squadCodes.includes(params.section)) throw new ErreurHttp(403, 'Hors de votre région.')
      const debut = Math.floor(new Date(params.debut).getTime() / 1000)
      const fin = Math.floor(new Date(params.fin).getTime() / 1000)
      const resultat = await cosTelephonisteDuJour(docId, apiKey, params.section, debut, fin)
      return reponse({ ok: true, ...resultat })
    }

    throw new ErreurHttp(400, 'Action inconnue.')
  } catch (e) {
    const codeErreur = e instanceof ErreurHttp ? e.statut : 500
    return reponse({ ok: false, motif: (e as Error).message, codeErreur })
  }
})
