import { supabase } from './supabase'
import { groupeDe } from './sections'

/** Identité lisible d'une victime — nom, naissance, téléphone, ce qui existe. */
export function formatIdentiteVictime(v) {
  const nom = [v.nom, v.prenom].filter(Boolean).join(' ')
  const naissance = v.date_naissance
    ? `né(e) le ${new Date(v.date_naissance).toLocaleDateString('fr-FR')}${v.lieu_naissance ? ` à ${v.lieu_naissance}` : ''}`
    : v.lieu_naissance
      ? `né(e) à ${v.lieu_naissance}`
      : ''
  return [nom, naissance, v.telephone].filter(Boolean).join(', ')
}

/** Nom de commune sans le code postal accolé (« Village - 38380 » -> « Village »), tel que saisi côté Cim'Alerte. */
export function sansCodePostal(com) {
  return (com ?? '').replace(/\s*-\s*\d{5}\s*$/, '')
}

/**
 * Juste le nom de famille d'un équipier, sans le prénom ni la section entre
 * parenthèses (« TARNOWKA Serge (BRIANCON) » -> « TARNOWKA ») — repose sur la
 * convention NOM (majuscules) Prénom (Section) déjà utilisée côté
 * Cim'Alerte : les mots en tête entièrement en majuscules forment le nom.
 */
/** « NOM Prénom (UNITE) » -> « NOM Prénom » — Cim'Alerte enregistre un même équipier avec ou sans son unité selon les fiches. */
export function sansUnite(equipier) {
  return (equipier ?? '').split(' (')[0].replace(/\s+/g, ' ').trim()
}

/**
 * Clé de regroupement d'un équipier : sans unité, sans accents, sans casse. Les fiches importées de
 * l'ancien logiciel écrivent parfois le même prénom sans accent (« Jerome » / « Jérôme »).
 */
export function cleEquipier(equipier) {
  return sansUnite(equipier).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

export function nomSeul(equipier) {
  const sansSection = sansUnite(equipier)
  const mots = sansSection.split(' ')
  const nom = []
  for (const mot of mots) {
    if (mot && mot === mot.toUpperCase() && mot !== mot.toLowerCase()) nom.push(mot)
    else break
  }
  return nom.length > 0 ? nom.join(' ') : sansSection
}

// Grades posés devant le nom dans l'effectif SNOSM (matricules_secouristes, grade_secouristes.sql côté Track'Alerte).
const GRADE_EN_TETE = /^(?:Cdt|Cne|BM|BC|Gpx stagiaire|Gpx|PA)\s+/

/**
 * Noms de famille de l'équipe pour la colonne « Équipe » du Registre (30/11/2026) : l'équipe
 * Cim'Alerte (`team`) puis l'effectif CRS engagé saisi dans l'onglet SNOSM (`equipe_snosm`, sans le
 * grade), sans doublon — la fiche montrait une équipe quand le Registre affichait « — ».
 */
export function equipeDe(s) {
  const noms = new Map()
  const ajouter = (nom) => {
    const cle = nom.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    if (nom && !noms.has(cle)) noms.set(cle, nom)
  }
  for (const e of s.team ?? []) ajouter(nomSeul(e))
  for (const e of s.equipe_snosm ?? []) ajouter(nomSeul(String(e).replace(GRADE_EN_TETE, '')))
  return [...noms.values()]
}

/**
 * Point d'entrée unique vers l'Edge Function `grist` (voir
 * supabase/functions/grist) — jamais d'appel direct à l'API Grist depuis le
 * navigateur, la clé n'y est pas exposée. `codesRequete` (toujours un
 * tableau, voir useFiltreSections) est revérifié côté serveur contre la
 * région réelle du poste connecté : ce qu'on envoie ici n'est qu'une
 * demande, jamais une autorisation.
 */
async function appelerGrist(action, params) {
  const { data, error } = await supabase.functions.invoke('grist', { body: { action, params } })
  if (error) throw new Error(`Grist : ${error.message}`)
  if (!data?.ok) {
    const erreur = new Error(data?.motif ?? 'Erreur Grist')
    erreur.codeErreur = data?.codeErreur
    throw erreur
  }
  return data
}

/**
 * Interventions d'une année, les plus récentes d'abord — pour le Registre.
 * `codesRequete` : squad_code à interroger, calculé par useFiltreSections
 * (jamais confié tel quel côté serveur — revérifié contre la région réelle).
 */
export async function listerAnnee(annee, codesRequete) {
  const debut = new Date(annee, 0, 1)
  const fin = new Date(annee + 1, 0, 1)
  const { evenements } = await appelerGrist('evenements', {
    squadCodes: codesRequete,
    debut: debut.toISOString(),
    fin: fin.toISOString(),
  })
  return evenements
}

/** Interventions sur une période arbitraire — pour les Stats (fenêtre glissante, indépendante de l'année parcourue). */
export async function listerPeriode(debut, fin, codesRequete) {
  const { evenements } = await appelerGrist('evenements', {
    squadCodes: codesRequete,
    debut: debut.toISOString(),
    fin: fin.toISOString(),
  })
  return [...evenements].sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
}

/**
 * Fiche d'une intervention — tout ce qui a été saisi à la prise d'alerte
 * côté Cim'Alerte, plus les victimes. Pas les relevés terrain successifs ni
 * les photos (voir ResumeSecours.jsx côté alerte_secours_web pour la fiche
 * complète, orientée saisie et suivi en direct) — ici on relit après coup,
 * on ne suit pas une intervention en cours.
 */
export async function ficheSecours(id, codesRequete) {
  const { evenement } = await appelerGrist('fiche', { squadCodes: codesRequete, eventId: id })
  return evenement
}

/**
 * Modifie les champs généraux d'une intervention (onglet Infos de
 * ModaleFiche) — refusé côté serveur si la fiche est hors de la région du
 * poste connecté, ou si `TOEnvoyeLe` est déjà posé (télégramme officiel déjà
 * envoyé, fiche figée). `champs` porte les mêmes clés que celles lues par
 * ficheSecours (alert_origin, requerant_nom, meteo, …) — la traduction vers
 * les colonnes Grist se fait côté Edge Function, jamais ici.
 */
export async function modifierIntervention(id, codesRequete, champs) {
  await appelerGrist('updateIntervention', { squadCodes: codesRequete, eventId: id, champs })
}

/** Modifie les champs SNOSM d'une victime déjà connue de la fiche — mêmes règles que modifierIntervention. */
export async function modifierVictime(victimeId, eventId, codesRequete, champs) {
  await appelerGrist('updateVictime', { squadCodes: codesRequete, eventId, victimeId, champs })
}

/** Ajoute un impliqué saisi à la main (pas connu de Cim'Alerte) — renvoie son id Grist interne. */
export async function ajouterVictime(eventId, codesRequete) {
  const { id } = await appelerGrist('ajouterVictime', { squadCodes: codesRequete, eventId })
  return id
}

/** Effectif CRS engagé (rôle, personne, dépassement horaire) — répétable, propre à l'onglet SNOSM. */
export async function listerEffectifsEngages(eventId, codesRequete) {
  const { effectifs } = await appelerGrist('listerEffectifs', { squadCodes: codesRequete, eventId })
  return effectifs
}

export async function ajouterEffectifEngage(eventId, codesRequete, champs) {
  const { id } = await appelerGrist('ajouterEffectif', { squadCodes: codesRequete, eventId, champs })
  return id
}

export async function modifierEffectifEngage(effectifId, eventId, codesRequete, champs) {
  await appelerGrist('modifierEffectif', { squadCodes: codesRequete, eventId, effectifId, champs })
}

export async function supprimerEffectifEngage(effectifId, eventId, codesRequete) {
  await appelerGrist('supprimerEffectif', { squadCodes: codesRequete, eventId, effectifId })
}

/**
 * Référentiels hélicoptères/activités — Cim'Alerte fait foi, poussés
 * automatiquement dans ReferentielHelicos/ReferentielActivites (Grist) à
 * chaque changement côté ref_helico/ref_activites. Plus aucune copie en dur
 * de ces deux listes dans Track'Log (voir optionsSnosm.js).
 */
export async function chargerReferentiels(codesRequete) {
  const { referentiels } = await appelerGrist('referentiels', { squadCodes: codesRequete })
  return referentiels
}

/**
 * Destinations d'évacuation proposées dans l'onglet Impliqué (champ Destination) — table publique du
 * projet Supabase partagé (ref_destinations_evac), tenue à jour côté Track-Alerte (message de la
 * session Track'Alerte, 09/10/2026) : plus de liste en dur ici, pour rester synchro automatiquement.
 * `groupe IS NULL` = commun à toutes les sections ; sinon filtré sur le groupe (CRS38, CRS73…) du
 * squad_code — plusieurs postes partagent un même groupe (ex. CRS38 = Grenoble/Huez), d'où groupeDe()
 * plutôt que le squad_code brut.
 */
export async function chargerDestinationsEvac(squadCode) {
  const groupe = groupeDe(squadCode)
  const { data, error } = await supabase
    .from('ref_destinations_evac')
    .select('nom, ordre, groupe')
    .or(`groupe.is.null,groupe.eq.${groupe}`)
    .eq('actif', true)
    .order('ordre', { ascending: true })
  if (error) return []
  return data.map((d) => d.nom)
}

/** secouriste_id (annuaire) -> grade — voir annuaire.js, utilisé pour préfixer le nom partout où un secouriste est proposé. */
export async function chargerGradesSecouristes(codesRequete) {
  const { grades } = await appelerGrist('gradesSecouristes', { squadCodes: codesRequete })
  return grades
}

/**
 * COS/Téléphoniste du jour pour une section — Cim'Alerte ne les pousse que sur le premier secours
 * clôturé de la journée (voir cos_du_jour/telephoniste_du_jour sur la fiche elle-même) ; pour une
 * intervention qui n'est pas la première du jour, cette fonction va chercher la valeur sur la ligne
 * la plus ancienne du jour pour cette section.
 */
export async function chargerCosTelephonisteDuJour(squadCode, jourReference, codesRequete) {
  if (!squadCode || !jourReference) return { cos: null, telephoniste: null }
  const jour = new Date(jourReference)
  const debut = new Date(jour.getFullYear(), jour.getMonth(), jour.getDate()).toISOString()
  const fin = new Date(jour.getFullYear(), jour.getMonth(), jour.getDate() + 1).toISOString()
  const { cos, telephoniste } = await appelerGrist('cosTelephonisteDuJour', {
    squadCodes: codesRequete,
    section: squadCode,
    debut,
    fin,
  })
  return { cos, telephoniste }
}
