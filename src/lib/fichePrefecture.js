/**
 * Fiche A « Accidents en montagne — bilan mensuel, hors domaines skiables », à adresser chaque
 * mois à la préfecture (SIDPC). Demandé le 02/12/2026 : Priscilla (secrétariat) la remplissait à la
 * main en reprenant tous les secours du mois et en faisant elle-même la correspondance entre les
 * activités Track'Alerte et les lignes de la fiche.
 *
 * Règles (décisions de bastguitar, 02/12/2026) :
 *  - Secours pris en compte : ceux effectués avec un moyen CRS (même règle que le bilan des Stats),
 *    sans les régulations, les fiches sans moyen ni les secours passés au SDIS / BT / SAMU.
 *  - Activité : table de correspondance ci-dessous (fichier activitésStats.txt fourni). Une
 *    activité marquée « (sans) » n'entre pas dans la fiche (ski de piste, suicide, véhicule…).
 *  - Aéronef, ULM, planeur : jamais dans une case du tableau, mais une ligne à part sous le tableau,
 *    « ULM (plan SATER) », non comptée dans les totaux.
 *  - Renseignements sur les victimes : depuis l'onglet SNOSM, SEULEMENT les personnes dont
 *    l'identité est renseignée, même en partie (nom, prénom ou date de naissance). Les autres
 *    personnes prises en charge ne sont pas comptées : c'est voulu.
 */
import { estHorsCRS, estRegulation, estSansMoyen, moyensDe } from './moyens'
import { sexeDepuis } from './optionsSnosm'

/** Lignes de la fiche, dans l'ordre du formulaire. `noir` : case « recherche en avalanches » noircie. */
export const LIGNES_PREFECTURE = [
  { cle: 'ALPINISME', label: 'Alpinisme' },
  { cle: 'CASCADE DE GLACE', label: 'Cascade de glace' },
  { cle: 'RANDONNEE A SKIS', label: 'Randonnée à skis' },
  { cle: 'RANDONNEE EN RAQUETTES', label: 'Randonnée en raquettes' },
  { cle: 'RANDONNEE A PIED', label: 'Randonnée à pied' },
  { cle: 'VTT', label: 'VTT', noir: true },
  { cle: 'ESCALADE', label: 'Escalade / falaises et écoles' },
  { cle: 'VIA FERRATA', label: 'Via ferrata', noir: true },
  { cle: 'SPELEOLOGIE', label: 'Spéléologie', noir: true },
  { cle: 'CANYONISME', label: 'Canyonisme' },
  { cle: 'PARAPENTE', label: 'Parapente / deltaplane', noir: true },
  { cle: 'AUTRES', label: 'Autres activités sportives' },
]

/** Ligne à part sous le tableau (aéronef, ULM, planeur). */
export const LIGNE_SATER = { cle: 'SATER', label: 'ULM (plan SATER)' }

const SANS = null
/** Activité Track'Alerte -> ligne de la fiche (null = hors fiche). Clés comparées sans accents ni casse. */
const CORRESPONDANCE = {
  'Aéronef': 'SATER',
  'Alpinisme mixte': 'ALPINISME',
  'Alpinisme neige et glace': 'ALPINISME',
  'Alpinisme rocher': 'ALPINISME',
  'Animaux': SANS,
  'Autres activités sportives': 'AUTRES',
  'Autres divers': SANS,
  'Autres sports de glisse': 'AUTRES',
  'Baignade': 'AUTRES',
  'Base jump': 'AUTRES',
  'Canyon': 'CANYONISME',
  'Cascade de glace': 'CASCADE DE GLACE',
  'Catastrophe naturelle': SANS,
  'Cerf volant traction': SANS,
  'Chasse-pêche-champignons': SANS,
  'Cycles (autres)': SANS,
  'Deltaplane': 'PARAPENTE',
  'Escalade école': 'ESCALADE',
  'Équitation': 'AUTRES',
  'Falaise (plusieurs longueurs)': 'ESCALADE',
  'Hydrospeed': 'AUTRES',
  'Kayak': 'AUTRES',
  'Luge': 'AUTRES',
  'Parapente': 'PARAPENTE',
  'Planeur': 'SATER',
  'Randonnée pédestre hors sentier': 'RANDONNEE A PIED',
  'Randonnée pédestre (sur sentier)': 'RANDONNEE A PIED',
  'Raquettes à neige': 'RANDONNEE EN RAQUETTES',
  "Refuge-tente-restaurant d'altitude": SANS,
  'Remontée mécanique': SANS,
  'Sanitaire': SANS,
  'Ski de fond': SANS,
  'Ski de montagne': 'RANDONNEE A SKIS',
  'Ski de pente raide': 'RANDONNEE A SKIS',
  'Ski de piste': SANS,
  'Ski de randonnée': 'RANDONNEE A SKIS',
  'Ski hors piste': 'AUTRES',
  'Spéléologie': 'SPELEOLOGIE',
  'Suicide': SANS,
  'Snowboard hors piste': 'AUTRES',
  'Snowboard sur piste': SANS,
  'Travaux agricoles': SANS,
  'Travaux forestiers': SANS,
  'ULM': 'SATER',
  'Véhicule à moteur': SANS,
  'Vélo de route': SANS,
  'Via ferrata / via cordata': 'VIA FERRATA',
  'VTT cross country': 'VTT',
  'VTT DH/enduro': 'VTT',
  'Wingsuit': 'AUTRES',
  'Rafting': 'AUTRES',
}

// Même clé de comparaison que les pictogrammes (lib/activites.js) : sans accents, casse ni
// ponctuation, et sans le mot « avalanche » qui s'ajoute parfois à l'activité (« Ski de randonnée avalanche »).
const normaliser = (texte) =>
  String(texte ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\bavalanches?\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/**
 * Même activité sous un autre intitulé (liste précédente de Track'Alerte, fiches reprises de l'ancien
 * logiciel) — seulement les équivalences sans ambiguïté. Le reste (Trail, Speedriding, Snowboard sans
 * précision, Mission SAMU…) n'est pas deviné : il apparaît sous le tableau, à classer à la main.
 */
const SYNONYMES = {
  'Alpinisme': 'ALPINISME',
  'Randonnée pédestre sur sentier': 'RANDONNEE A PIED',
  'Randonnée pédestre': 'RANDONNEE A PIED',
  'Randonnée pédestre sur sentier/ bivouac': 'RANDONNEE A PIED',
  'Randonnée pédestre hors sentier/ via ferrata': 'RANDONNEE A PIED',
  'Recherche - Randonnée pédestre': 'RANDONNEE A PIED',
  'Recherche personne disparue - Randonnée pédestre': 'RANDONNEE A PIED',
  'Raquette à neige': 'RANDONNEE EN RAQUETTES',
  'Randonnée en raquettes': 'RANDONNEE EN RAQUETTES',
  'Randonnée pédestre raquette': 'RANDONNEE EN RAQUETTES',
  'Ski de randonnée - Chute de sérac': 'RANDONNEE A SKIS',
  'Ski alpin': SANS,
  'Ski sur piste': SANS,
  'Surf hors piste': 'AUTRES',
  'Escalade': 'ESCALADE',
  'escalade grande voie montagne': 'ESCALADE',
  'École d’escalade': 'ESCALADE',
  'Falaise': 'ESCALADE',
  'Via ferrata': 'VIA FERRATA',
  'Via ferrata/via corda': 'VIA FERRATA',
  'Via-ferrata cordata': 'VIA FERRATA',
  'Parapente/Deltaplane': 'PARAPENTE',
  'Wing suit': 'AUTRES',
  'Planeur/aeronef': 'SATER',
  'Crash planeur': 'SATER',
  'Crash avion': 'SATER',
  'Aéronefs': 'SATER',
  'VTT': 'VTT',
  'VTT Cross country': 'VTT',
  'Vélo route': SANS,
  'cyclisme sur route': SANS,
  'Autre cycle': SANS,
  'Moto': SANS,
  'Quad': SANS,
  'Voiture': SANS,
  'Motoneige': SANS,
  'Autre véhicule à moteur': SANS,
  'Moto/Quad': SANS,
  'Moto tout terrain': SANS,
  'Chasse - pêche - cueillette': SANS,
  'Chasse': SANS,
  'Champignon': SANS,
  'Champignons': SANS,
  'Cerf-volant traction': SANS,
  'Canyoning': 'CANYONISME',
  'Autre activité sportive': 'AUTRES',
  'Autre sport de glisse': 'AUTRES',
  'Speleo': 'SPELEOLOGIE',
  'Refuge tente restaurant altitude': SANS,
  'Travaux agricoles pastoraux': SANS,
}

const CORRESPONDANCE_NORMALISEE = new Map(
  [...Object.entries(SYNONYMES), ...Object.entries(CORRESPONDANCE)].map(([a, l]) => [normaliser(a), l])
)

/** Ligne de la fiche pour une activité : clé de ligne, null (hors fiche), ou undefined (activité inconnue). */
export function ligneDeActivite(activite) {
  const cle = normaliser(activite)
  if (!cle) return undefined
  return CORRESPONDANCE_NORMALISEE.has(cle) ? CORRESPONDANCE_NORMALISEE.get(cle) : undefined
}

/** Colonnes de la fiche, dans l'ordre (hors libellé d'activité). */
export const COLONNES = [
  'gendarmerie', 'securiteCivile', 'societePrivee', 'terrestres', 'total', 'rechercheHorsAvalanche', 'rechercheAvalanche',
  'decedeTraumatique', 'decedeNonTraumatique', 'blesses', 'disparus', 'malades', 'indemnes',
  'francais', 'etrangers', 'moins15', 'de15a30', 'de31a50', 'plus50', 'masculin', 'feminin',
]
const INDEX_RECHERCHE_AVALANCHE = COLONNES.indexOf('rechercheAvalanche')
export { INDEX_RECHERCHE_AVALANCHE }

const ligneVide = () => Object.fromEntries(COLONNES.map((c) => [c, 0]))

/**
 * Hélicoptère de l'intervention : Choucas = Gendarmerie nationale, Dragon = Sécurité civile,
 * YETI / SAF = société privée. Aucun hélicoptère reconnu = intervention terrestre. Plusieurs
 * hélicoptères sur la même intervention : c'est le premier cité qui compte (une intervention = une
 * seule case, pour que le total reste le nombre d'interventions).
 */
function colonneMoyen(s) {
  for (const m of moyensDe(s)) {
    const cle = normaliser(m)
    if (/\bchoucas\b/.test(cle)) return 'gendarmerie'
    if (/\bdragon\b/.test(cle)) return 'securiteCivile'
    if (/\b(yeti|saf)\b/.test(cle)) return 'societePrivee'
  }
  return 'terrestres'
}

const estEffectuee = (s) => !estSansMoyen(s) && !estRegulation(s) && !estHorsCRS(s)
const vrai = (v) => v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true'

/** Identité renseignée, même en partie : nom, prénom ou date de naissance. */
export const identiteRenseignee = (v) => Boolean(String(v.nom ?? '').trim() || String(v.prenom ?? '').trim() || v.date_naissance)

function ageA(v, dateIso) {
  if (v.date_naissance && dateIso) {
    const n = new Date(v.date_naissance)
    const r = new Date(dateIso)
    if (!Number.isNaN(n.getTime()) && !Number.isNaN(r.getTime())) {
      let age = r.getFullYear() - n.getFullYear()
      if (r.getMonth() < n.getMonth() || (r.getMonth() === n.getMonth() && r.getDate() < n.getDate())) age--
      if (age >= 0 && age < 120) return age
    }
  }
  const age = parseInt(v.age, 10)
  return Number.isFinite(age) ? age : null
}

const COLONNE_ETAT = {
  'Décédé traumatique': 'decedeTraumatique',
  'Décédé non traumatique': 'decedeNonTraumatique',
  'Blessé': 'blesses',
  'Disparu': 'disparus',
  'Malade': 'malades',
  'Indemne': 'indemnes',
}

function compterVictime(ligne, v, dateIso) {
  const etat = COLONNE_ETAT[v.snosm_etat_medical]
  if (etat) ligne[etat]++
  const nat = normaliser(v.nationalite)
  if (nat) ligne[nat.startsWith('fran') || nat === 'fr' ? 'francais' : 'etrangers']++
  const age = ageA(v, dateIso)
  if (age != null) ligne[age < 15 ? 'moins15' : age <= 30 ? 'de15a30' : age <= 50 ? 'de31a50' : 'plus50']++
  const sexe = sexeDepuis(v.sexe)
  if (sexe === 'Homme') ligne.masculin++
  if (sexe === 'Femme') ligne.feminin++
}

/**
 * Calcule la fiche à partir des interventions du mois (déjà filtrées sur la section / le mois).
 * Retourne { lignes: [{ cle, label, noir, valeurs }], totaux, sater, nonClassees }.
 * `nonClassees` : secours effectués dont l'activité n'est pas dans la table de correspondance —
 * affichés sous le tableau pour que rien ne disparaisse sans qu'on le voie.
 */
export function calculerFichePrefecture(evenements) {
  const parLigne = new Map([...LIGNES_PREFECTURE, LIGNE_SATER].map((l) => [l.cle, ligneVide()]))
  const nonClassees = []
  for (const s of evenements) {
    if (!estEffectuee(s)) continue
    const cleLigne = ligneDeActivite(s.activity)
    if (cleLigne === undefined) {
      nonClassees.push(s)
      continue
    }
    if (cleLigne === null) continue
    const ligne = parLigne.get(cleLigne)
    ligne[colonneMoyen(s)]++
    ligne.total++
    // « Dont recherche en avalanches » : case Avalanche de l'onglet SNOSM, ou « avalanche » dans
    // l'activité ou le type d'accident. Sinon « hors avalanches » si c'était une recherche de personne.
    const avalanche = vrai(s.snosm_avalanche) || /avalanche/i.test(`${s.activity ?? ''} ${s.accident_type ?? ''}`)
    if (avalanche) ligne.rechercheAvalanche++
    else if (vrai(s.recherche_personne)) ligne.rechercheHorsAvalanche++
    for (const v of s.victimes ?? []) if (identiteRenseignee(v)) compterVictime(ligne, v, s.created_at)
  }
  const lignes = LIGNES_PREFECTURE.map((l) => ({ ...l, valeurs: parLigne.get(l.cle) }))
  const totaux = ligneVide()
  for (const l of lignes) for (const c of COLONNES) totaux[c] += l.valeurs[c]
  return { lignes, totaux, sater: { ...LIGNE_SATER, valeurs: parLigne.get('SATER') }, nonClassees }
}

/** Nom du département en toutes lettres pour l'en-tête de la fiche. */
const NOMS_DEPARTEMENTS = {
  '04': 'ALPES DE HAUTE PROVENCE',
  '05': 'HAUTES ALPES',
  '06': 'ALPES MARITIMES',
  '09': 'ARIEGE',
  '26': 'DROME',
  '31': 'HAUTE GARONNE',
  '38': 'ISERE',
  '64': 'PYRENEES ATLANTIQUES',
  '65': 'HAUTES PYRENEES',
  '66': 'PYRENEES ORIENTALES',
  '73': 'SAVOIE',
  '74': 'HAUTE SAVOIE',
}
export const nomDepartement = (code) => NOMS_DEPARTEMENTS[code] ?? code ?? ''
