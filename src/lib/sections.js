import { supabase } from './supabase'
import { tablesReference, parNom } from './tablesReference'

/**
 * Codes des sections de FORMATION (`sections.formation`, ex. CRS74 = CNEAS) : interventions
 * fictives de stagiaires, rangées dans un document Grist séparé, jamais transmises au SNOSM.
 * Sert au bandeau « Formation » de la fiche et du TO. Un échec n'est pas mis en cache.
 */
let promesseCodesFormation = null
export function codesFormation() {
  if (!promesseCodesFormation) {
    promesseCodesFormation = tablesReference()
      .then(async (tables) => {
        // Miroir Grist (voir tablesReference.js) ; Supabase si Grist n'a pas répondu.
        if (tables) return new Set(tables.sections.filter((s) => s.formation).map((s) => s.code))
        const { data, error } = await supabase.from('sections').select('code').eq('formation', true)
        if (error) throw error
        return new Set((data ?? []).map((s) => s.code))
      })
      .catch((e) => {
        console.error('Sections de formation non chargées :', e)
        promesseCodesFormation = null
        return new Set()
      })
  }
  return promesseCodesFormation
}

/**
 * Regroupement section mère / postes secondaires — le même que côté base
 * (voir visibilite_regionale.sql, sections_lecture_region.sql). Un poste
 * secondaire partage toujours la couleur et le filtre de sa mère : inutile
 * de multiplier les entrées de légende pour Grenoble-Huez, Albertville-
 * Modane, etc.
 */
const GROUPES = {
  CRS38: ['CRS38', 'CRS38H'],
  CRS05: ['CRS05'],
  CRS73: ['CRS73', 'CRS73M', 'CRS73C'],
  CRS06: ['CRS06', 'CRS06S', 'CRS06V'],
  CRS65: ['CRS65', 'CRS65G', 'CRS65L', 'CRS65S'],
  CRS66: ['CRS66', 'CRS66B'],
}

const CODE_VERS_GROUPE = new Map()
for (const [groupe, codes] of Object.entries(GROUPES)) {
  for (const code of codes) CODE_VERS_GROUPE.set(code, groupe)
}

// Département (code à 2 chiffres) de chaque section/poste — utilisé par le TO (titre IFSM, préfectures)
// et le préremplissage des autorités avisées. C'est lui qui figure dans le titre IFSM, même
// quand l'intervention a lieu dans un autre département (décision utilisateur, 21/11/2026 : ex.
// secours d'Albertville en Haute-Savoie -> « IFSM SAVOIE … »). Luchon (CRS65L) est en Haute-Garonne,
// le reste de Lannemezan dans les Hautes-Pyrénées (même découpage que SOUS_GROUPES ci-dessous).
const DEPARTEMENT_PAR_SQUAD_CODE = {
  CRS38: '38',
  CRS38H: '38',
  CRS05: '05',
  CRS73: '73',
  CRS73M: '73',
  CRS73C: '73',
  CRS06: '06',
  CRS06S: '06',
  CRS06V: '06',
  CRS65: '65',
  CRS65G: '65',
  CRS65S: '65',
  CRS65L: '31',
  CRS66: '66',
  CRS66B: '66',
  CRS66H: '66',
  CRS74: '74',
}

/** Département de la section (code à 2 chiffres), null si inconnue. */
export const departementDeSection = (squadCode) => DEPARTEMENT_PAR_SQUAD_CODE[squadCode] ?? null

/**
 * Département du lieu d'une intervention (code à 2 chiffres, ou 2A/2B) — champ Departement de la
 * fiche (county), écrit « 5 » ou « 05 » selon la saisie ; à défaut, le code postal accolé à la
 * commune (« Village - 05100 »). En dernier recours, le département de la section : les fiches
 * reprises de l'historique de Briançon (CRS05, 2025-2026, ~700 fiches vérifiées dans Grist le
 * 22/11/2026) n'ont ni département ni code postal — sans ce repli elles disparaîtraient de la vue
 * Département. Un éventuel renfort hors département y serait compté à tort dans le 05.
 */
export function departementDe(s) {
  const d = String(s?.county ?? '').trim().match(/^(\d{1,2}|2[AB])(?!\d)/i)
  if (d) return d[1].toUpperCase().padStart(2, '0')
  const cp = String(s?.com ?? '').match(/(\d{5})\s*$/)
  if (cp) return cp[1].slice(0, 2)
  return departementDeSection(s?.squad_code)
}

/**
 * Postes dont « À traiter » ne compte que leurs propres secours (14/12/2026,
 * demandé) : Albertville, Modane et Courchevel font chacun leurs TO, les
 * compter ensemble prêtait à confusion quand les secours s'enchaînent. Le
 * Registre montre toujours le groupe entier ; seul le « À traiter » (compteur,
 * filtre, liseré rouge) se limite au poste. Même règle côté Track'Alerte
 * (track-alerte, src/lib/toATraiter.js, POSTES_SEPARES).
 */
const POSTES_TO_SEPARES = new Set(['CRS73', 'CRS73M', 'CRS73C'])
export const toSepare = (squadCode) => POSTES_TO_SEPARES.has(squadCode)

/** Code de la section mère d'un squad_code — lui-même s'il n'a pas de mère connue. */
export const groupeDe = (squadCode) => CODE_VERS_GROUPE.get(squadCode) ?? squadCode

/** Tous les squad_code d'un groupe (section mère + postes secondaires) — pour interroger tracklog_evenements/tracklog_messages. */
export const codesDuGroupe = (groupeCode) => GROUPES[groupeCode] ?? [groupeCode]

/**
 * Découpage d'un groupe par département pour le filtre d'affichage seulement
 * (voir useFiltreSections) — Lannemezan (demandé le 08/11/2026) : comme dans
 * Track'Alerte, Gavarnie + Saint-Lary (65) et Luchon (31) ont chacun leur
 * numérotation ; un poste arrive sur le département du sien et peut basculer
 * sur l'autre. `groupeDe` reste inchangé : TO, SNOSM et destinations
 * d'évacuation continuent de raisonner sur le groupe Lannemezan entier.
 */
const SOUS_GROUPES = {
  CRS65: [
    { code: 'CRS65-65', nom: 'Hautes-Pyrénées (65)', poste: 'CRS65G', codes: ['CRS65', 'CRS65G', 'CRS65S'] },
    { code: 'CRS65-31', nom: 'Haute-Garonne (31)', poste: 'CRS65L', codes: ['CRS65L'] },
  ],
}

/** Sous-groupes par département du groupe d'un poste — null si son groupe n'est pas découpé. */
export const sousGroupesDe = (squadCode) => SOUS_GROUPES[groupeDe(squadCode)] ?? null

/** Centre/zoom du poste principal de chaque sous-groupe (`poste`) — pour cadrer la carte quand on bascule de département. */
export async function positionsSousGroupes(sousGroupes) {
  const codes = sousGroupes.map((g) => g.poste)
  const tables = await tablesReference()
  if (tables) {
    const positions = tables.sections.filter((s) => codes.includes(s.code))
    if (positions.length === codes.length) {
      return Object.fromEntries(positions.map((p) => [p.code, { code: p.code, lat: p.lat, lon: p.lon, zoom: p.zoom }]))
    }
  }
  const { data, error } = await supabase
    .from('sections')
    .select('code, lat, lon, zoom')
    .in('code', sousGroupes.map((g) => g.poste))
  if (error) return {}
  return Object.fromEntries((data ?? []).map((p) => [p.code, p]))
}

const PALETTE = ['#3b82c4', '#4d9e5c', '#e08a3c', '#2ba89e', '#8b5fbf', '#c4547e', '#b5a642', '#6b7c93']
const COULEUR_PAR_GROUPE = new Map(Object.keys(GROUPES).map((g, i) => [g, PALETTE[i % PALETTE.length]]))

/** Couleur fixe d'une section (retrouvée via son groupe) — grise si inconnue. */
export const couleurSection = (squadCode) => COULEUR_PAR_GROUPE.get(groupeDe(squadCode)) ?? '#8a8a8a'

/**
 * Sections mères de la région du poste connecté, avec leur couleur — pour la
 * légende/filtre par section. `sections` reste lisible par tout poste
 * connecté (voir auth_rls.sql, policy "lecture") : ce n'est qu'un nom et une
 * région, jamais une intervention.
 */
export async function sectionsDeLaRegion(codeSection) {
  // Miroir Grist (voir tablesReference.js) ; Supabase si Grist n'a pas répondu ou ne connaît pas
  // encore ce poste (créé depuis la dernière synchro).
  const tables = await tablesReference()
  const moi = tables?.sections.find((s) => s.code === codeSection)
  if (moi) {
    if (!moi.region) return []
    return tables.sections
      .filter((s) => GROUPES[s.code] && s.region === moi.region)
      .sort(parNom)
      .map((s) => ({ code: s.code, nom: s.nom, region: s.region, lat: s.lat, lon: s.lon, zoom: s.zoom, couleur: couleurSection(s.code) }))
  }

  const { data, error } = await supabase.from('sections').select('code, nom, region').eq('code', codeSection).single()
  if (error) throw new Error(`Section : ${error.message}`)
  const region = data.region
  if (!region) return []

  const codesMeres = Object.keys(GROUPES)
  const { data: meres, error: erreurMeres } = await supabase
    .from('sections')
    .select('code, nom, region, lat, lon, zoom')
    .in('code', codesMeres)
    .eq('region', region)
    .order('nom', { ascending: true })
  if (erreurMeres) throw new Error(`Sections : ${erreurMeres.message}`)

  return meres.map((s) => ({ ...s, couleur: couleurSection(s.code) }))
}

/**
 * Sections mères des régions d'un compte DIRECTION (Alpes, Pyrénées…), avec
 * leur couleur — même liste que sectionsDeLaRegion, sur plusieurs régions.
 * Ce n'est qu'un menu : ce que la direction peut réellement lire est décidé
 * côté serveur (tracklog_squad_codes_region, acces_direction.sql).
 */
export async function sectionsDesRegions(regions) {
  if (!regions?.length) return []
  const tables = await tablesReference()
  if (tables) {
    return tables.sections
      .filter((s) => GROUPES[s.code] && regions.includes(s.region))
      .sort(parNom)
      .map((s) => ({ code: s.code, nom: s.nom, region: s.region, lat: s.lat, lon: s.lon, zoom: s.zoom, couleur: couleurSection(s.code) }))
  }
  const { data, error } = await supabase
    .from('sections')
    .select('code, nom, region, lat, lon, zoom')
    .in('code', Object.keys(GROUPES))
    .in('region', regions)
    .order('nom', { ascending: true })
  if (error) throw new Error(`Sections : ${error.message}`)
  return data.map((s) => ({ ...s, couleur: couleurSection(s.code) }))
}
