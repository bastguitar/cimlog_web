import { supabase } from './supabase'

/**
 * Main courante de Track'Alerte, en lecture seule (demandé le 16/12/2026) — voir
 * src/pages/MainCourante.jsx. Lue dans la copie Grist (table MainCourante, action
 * `mainCourante` de la fonction grist), jamais dans Supabase : Track'Alerte pourra purger ses
 * messages anciens sans que Track'Log les perde. La copie est refaite toutes les 5 minutes
 * (sql/main_courante_grist.sql).
 *
 * Le serveur décide seul des postes lisibles (le sien, et ceux de sa section quand la main
 * courante y est regroupée, comme à Lannemezan) : `postes` n'est qu'une demande parmi eux.
 *
 * Messages à la forme de Track'Alerte (messagesDuJour), ordre chronologique, plus `reactions`
 * (pouces) et `postes` (mains courantes où paraît chaque message).
 */
export async function chargerMainCourante({ postes = [], debut, fin = null }) {
  const { data, error } = await supabase.functions.invoke('grist', {
    body: {
      action: 'mainCourante',
      params: { postes, debut: debut.toISOString(), fin: fin ? fin.toISOString() : null },
    },
  })
  if (error) throw new Error(`Main courante : ${error.message}`)
  if (!data?.ok) throw new Error(data?.motif ?? 'Main courante indisponible.')
  // Un passage de synchro qui se chevauche avec un autre peut doubler une ligne quelques minutes.
  const vus = new Set()
  const messages = data.messages.filter((m) => !vus.has(m.idStatus) && vus.add(m.idStatus))
  return { poste: data.poste, postes: data.postes, codes: data.codes, dernierMessage: data.dernierMessage, messages }
}

// ---------------------------------------------------------------------------
// Règles d'affichage reprises de Track'Alerte (src/lib/reglesMainCourante.js,
// intervention.js, couleursSections.js) — même lecture d'une ligne qu'à l'écran du poste.
// ---------------------------------------------------------------------------

/** Mentions « Service général » (rappels, fin de service). */
const TYPES_MENTION_SG = ['Rappel sur astreinte', 'Rappel sur RC', 'Rappel sur MI', 'Fin de service']
export const estMentionSG = (contenu) => TYPES_MENTION_SG.some((t) => String(contenu ?? '').startsWith(`${t} :`))

/** Étapes terrain (statuts) — seules les clés comptent ici. */
export const ETAPES = ['DEPART', 'ASL', 'EVAC', 'DEPOSE', 'FIN']
export const estEtape = (cle) => ETAPES.includes(cle)

/** Ligne de clôture : « Clôture intervention » (statut) ou « Clôture régulation » (message). */
export const estCloture = (m) =>
  (m.type === 'status' && m.content === 'Clôture intervention') ||
  (m.type === 'message' && m.content === 'Clôture régulation')

/** Avancement d'un secours (couleur de sa pastille), comme les onglets de Track'Alerte. */
export function progressionSecours(statut, dernierStatut) {
  if (statut === 'terminee') return 'cloturee'
  if (dernierStatut === 'FIN') return 'a-cloturer'
  const rang = ETAPES.indexOf(dernierStatut)
  if (rang < ETAPES.indexOf('DEPART')) return 'attente'
  if (rang < ETAPES.indexOf('ASL')) return 'route'
  if (rang < ETAPES.indexOf('DEPOSE')) return 'sur-site'
  return 'depose'
}
const COULEURS_PROGRESSION = {
  attente: '#ef4444',
  route: '#f97316',
  'sur-site': '#22c55e',
  depose: '#8b5cf6',
  'a-cloturer': '#2563eb',
  cloturee: '#64748b',
}
export const couleurProgression = (cle) => COULEURS_PROGRESSION[cle] ?? COULEURS_PROGRESSION.cloturee

/** Destinations qui ne sont pas un lieu : leur nom décrit le résultat (voir Track'Alerte). */
const DESTINATIONS_HORS_LIEU = {
  'Déposé à son véhicule': { evac: 'vers son véhicule', depose: 'à son véhicule' },
  'Remis aux pompiers': { evac: 'vers les pompiers', depose: 'remise aux pompiers' },
  'Pompes funèbres': { evac: 'vers les pompes funèbres', depose: 'aux pompes funèbres' },
}

function complementLu(cle, complement) {
  if (!complement) return complement
  if (cle === 'EVAC') return DESTINATIONS_HORS_LIEU[complement.trim()]?.evac ?? complement
  if (cle === 'DEPOSE') {
    let texte = complement
    for (const [nom, d] of Object.entries(DESTINATIONS_HORS_LIEU)) texte = texte.replace(`au ${nom}`, d.depose)
    return texte
  }
  return complement
}

/** Texte d'une ligne de main courante tel qu'affiché par Track'Alerte. */
export function texteLigneMc(m) {
  const contenu = m?.content ?? ''
  if (m?.type !== 'status') return contenu
  const [cle, ...reste] = contenu.split(' ')
  if (cle === 'EVAC' && DESTINATIONS_HORS_LIEU[reste.join(' ').trim()]) {
    return `EVAC En cours d'évacuation ${complementLu('EVAC', reste.join(' '))}`
  }
  if (cle === 'DEPOSE' && reste.length) return `DEPOSE ${complementLu('DEPOSE', reste.join(' '))}`
  return contenu
}

/** Couleurs propres des postes de Lannemezan, appliquées à la mention du poste seulement. */
const COULEURS_POSTES = { CRS65G: '#2563eb', CRS65L: '#16a34a', CRS65S: '#ec4899' }
const CODE_PAR_IDENTIFIANT = { CRSGAVARNIE: 'CRS65G', CRSLUCHON: 'CRS65L', CRSSAINTLARY: 'CRS65S' }
export function couleurPoste(mention) {
  const cle = (mention ?? '').trim().split(/\s+/)[0].toUpperCase()
  return COULEURS_POSTES[CODE_PAR_IDENTIFIANT[cle] ?? cle] ?? null
}

/** Luchon (Haute-Garonne) s'affiche CRS31L ; le code en base reste CRS65L. */
const CODES_AFFICHES = { CRS65L: 'CRS31L' }
export const texteAffiche = (texte) =>
  texte == null ? texte : String(texte).replace(/\b(CRS\d+[A-Z]?)\b/g, (c) => CODES_AFFICHES[c] ?? c)

/** « Arvieux - 05350 » → « Arvieux ». */
export const sansCodePostal = (com) => String(com ?? '').replace(/\s*-\s*\d{5}$/, '')

/**
 * Teinte de chaque intervention dans le fil : rangées par id croissant, elles prennent la
 * palette à tour de rôle — deux secours voisins n'ont jamais la même.
 */
const TEINTES_FIL_MC = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#be123c', '#4d7c0f', '#c026d3', '#0f766e']
export function teintesInterventions(ids) {
  const uniques = [...new Set(ids.filter((id) => id != null).map(Number))].sort((a, b) => a - b)
  return new Map(uniques.map((id, i) => [id, TEINTES_FIL_MC[i % TEINTES_FIL_MC.length]]))
}
export function couleurFilIntervention(eventId, teintes) {
  if (eventId == null) return null
  return teintes?.get(Number(eventId)) ?? TEINTES_FIL_MC[Number(eventId) % TEINTES_FIL_MC.length] ?? null
}

/** Minuit du jour (heure locale). */
export const debutDuJour = (d = new Date()) => {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

/** « AAAA-MM-JJ » en heure locale. */
export const dateISO = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Effectif de permanence d'un poste un jour donné (copie Grist), groupé par rôle dans l'ordre saisi. */
export async function effectifsParRole(code, jour) {
  const { data, error } = await supabase.functions.invoke('grist', {
    body: { action: 'effectifsDuJour', params: { section: code, jour: dateISO(jour) } },
  })
  if (error || !data?.ok) return []
  const roles = new Map()
  for (const e of data.effectifs ?? []) {
    if (!roles.has(e.role)) roles.set(e.role, [])
    roles.get(e.role).push(e.nom)
  }
  return [...roles]
}
