import { useMemo, useState } from 'react'
import { sansUnite, cleEquipier } from '../lib/registre'
import { aLeMoyen, estHorsCRS, estRegulation, estSansMoyen, moyensDuFiltre } from '../lib/moyens'

/** Repéré par le sélecteur « Moyen » — voir estSansMoyen ci-dessous. */
export const SANS_MOYEN = '__sans_moyen__'
/** Tous les moyens CRS à la fois — exclut « sans moyen », les régulations et les fiches aux seuls moyens extérieurs (SDIS…). */
export const MOYENS_CRS = '__moyens_crs__'
/** Régulations alerte — voir lib/moyens.js (estRegulation). */
export const REGULATION = '__regulation__'
// Un moyen précis : sa clé (lib/moyens.js, cleMoyen) préfixée — un filtre = un
// moyen, quelle que soit la façon dont il est écrit ou combiné sur la fiche.
const PREFIXE_MOYEN = 'moyen:'
export const valeurFiltreMoyen = (cle) => PREFIXE_MOYEN + cle

const FILTRES_VIDES = {
  mois: '',
  numero: '',
  commune: '',
  secouriste: '',
  moyen: '',
  activite: '',
  aTraiter: false,
}

/**
 * Toutes les interventions closes avant la mise en place du TO/SNOSM dans
 * Track'Log ont déjà été traitées par ailleurs (ancien système) — leur
 * `TOEnvoyeLe` Grist restera vide pour toujours, ce n'est pas un oubli à
 * rattraper. Sans cette date de bascule, « à traiter » comptait plusieurs
 * milliers d'interventions historiques au lieu des seules nouvelles.
 */
// Reporté au lancement officiel (lundi 16/11/2026, 6h00 Paris), décidé le
// 15/11 : tout ce qui a été clôturé avant a été traité dans l'ancien
// système (GendLoc) — fiches reprises, sans TO dans Track'Log. « À
// traiter » ne compte plus que les interventions réelles prises dans
// Track'Alerte. (Était 2026-09-11T22:12:46.865Z, mise en place du TO.)
const DEBUT_A_TRAITER = '2026-11-16T05:00:00.000Z'

/** Clôturée depuis la bascule TO/SNOSM, mais sans TO généré dans Track'Log — même signal que le
 * liseré rouge/vert du Registre (snosm_to_cree_le), pas TOEnvoyeLe : ce dernier marquerait l'envoi
 * officiel au SNOSM (Chamonix), une action qui n'existe encore nulle part dans Track'Log — resterait
 * vide pour toujours et "à traiter" ne se serait jamais vidé, même une fois tous les TO créés. */
// Une régulation (clôturée sans aucun départ des secouristes : aucun statut
// envoyé en main courante — même règle que la pastille « Régulation »,
// regulation_alerte.sql côté Track'Alerte) n'a pas de TO à faire (demandé le
// 20/11/2026) : ni comptée « À traiter », ni liseré rouge.
export const estATraiter = (s) =>
  Boolean(s.clotureLe) && s.clotureLe >= DEBUT_A_TRAITER && !s.snosm_to_cree_le && !estRegulation(s)

/** estATraiter, limité aux postes `codes` quand il y en a (useFiltreSections, codesATraiter). */
export const aTraiterPour = (codes) => (s) => estATraiter(s) && (!codes || codes.includes(s.squad_code))

/** Un texte se retrouve dans une intervention — numéro exact, ou sous-chaîne d'un des champs. */
function correspond(s, mot) {
  if (String(s.local_id) === mot) return true
  const cible = [s.com, s.lieu, s.activity, ...(s.victimes ?? []).flatMap((v) => [v.nom, v.prenom])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return cible.includes(mot)
}

/**
 * La même règle de filtrage, en fonction pure — pour l'appliquer à une
 * seconde liste (l'année N-1, par exemple) avec exactement les mêmes
 * critères que ceux choisis pour l'année affichée par le hook.
 */
export function filtrerEvenements(evenements, filtres, recherche = '', aTraiter = estATraiter) {
  const mot = recherche.trim().toLowerCase()
  const communeMot = filtres.commune.trim().toLowerCase()
  const numeroMot = filtres.numero.trim()

  return evenements.filter((s) => {
    if (mot && !correspond(s, mot)) return false
    if (numeroMot && String(s.local_id) !== numeroMot) return false
    if (communeMot && !(s.com ?? '').toLowerCase().includes(communeMot)) return false
    if (filtres.secouriste && !(s.team ?? []).some((e) => cleEquipier(e) === cleEquipier(filtres.secouriste))) {
      return false
    }
    if (filtres.activite && s.activity !== filtres.activite) return false
    if (filtres.moyen === SANS_MOYEN) {
      // Les régulations ont leur propre filtre (même partage que la tuile des Stats).
      if (!estSansMoyen(s) || estRegulation(s)) return false
    } else if (filtres.moyen === REGULATION) {
      if (!estRegulation(s)) return false
    } else if (filtres.moyen === MOYENS_CRS) {
      if (estSansMoyen(s) || estRegulation(s) || estHorsCRS(s)) return false
    } else if (filtres.moyen?.startsWith(PREFIXE_MOYEN)) {
      if (!aLeMoyen(s, filtres.moyen.slice(PREFIXE_MOYEN.length))) return false
    } else if (filtres.moyen) {
      return false
    }
    // Mois civil (0 = janvier) : même mois quelle que soit l'année — la comparaison N-1 des Stats
    // retrouve donc le même mois de l'année précédente.
    if (filtres.mois !== '' && new Date(s.created_at).getMonth() !== Number(filtres.mois)) return false
    if (filtres.aTraiter && !aTraiter(s)) return false
    return true
  })
}

/**
 * Filtres d'une liste d'interventions — partagés par le Registre et la
 * Carte IGN, qui lisent tous deux `listerAnnee` et proposent les mêmes
 * critères (mois, n°, commune, secouriste, moyen, activité, recherche
 * libre) sur les mêmes données.
 */
export function useFiltresRegistre(evenements, codesATraiter = null) {
  const [recherche, setRecherche] = useState('')
  const [filtres, setFiltres] = useState(FILTRES_VIDES)
  const [filtresOuverts, setFiltresOuverts] = useState(false)

  // Mois ayant au moins une intervention, le plus récent d'abord (même ordre que la liste).
  const moisAnnee = useMemo(
    () => [...new Set(evenements.map((s) => new Date(s.created_at).getMonth()))].sort((a, b) => b - a),
    [evenements]
  )
  const secouristes = useMemo(
    // Une seule entrée par équipier, qu'il soit noté avec ou sans unité, avec ou sans accents
    // (cleEquipier) — on affiche la graphie accentuée quand elle existe, plus juste.
    () => {
      const parCle = new Map()
      for (const nom of evenements.flatMap((s) => (s.team ?? []).map(sansUnite)).filter(Boolean)) {
        const cle = cleEquipier(nom)
        const actuel = parCle.get(cle)
        const accents = (n) => n.normalize('NFD').length - n.length
        if (!actuel || accents(nom) > accents(actuel)) parCle.set(cle, nom)
      }
      return [...parCle.values()].sort((a, b) => a.localeCompare(b, 'fr'))
    },
    [evenements]
  )
  const moyens = useMemo(() => moyensDuFiltre(evenements), [evenements])
  const activites = useMemo(
    () => [...new Set(evenements.map((s) => s.activity).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr')),
    [evenements]
  )

  const majFiltre = (cle, valeur) => setFiltres((f) => ({ ...f, [cle]: valeur }))
  const resetFiltres = () => setFiltres(FILTRES_VIDES)
  const nombreFiltresActifs = Object.values(filtres).filter(Boolean).length
  const filtresActifs = nombreFiltresActifs > 0 || recherche.trim() !== ''
  // Indépendant du filtre "aTraiter" lui-même (actif ou non) — pour afficher
  // le compte sur le bouton même quand on ne l'a pas encore activé.
  const cleCodes = codesATraiter?.join(',') ?? ''
  const aTraiter = useMemo(() => aTraiterPour(cleCodes ? cleCodes.split(',') : null), [cleCodes])
  const nombreATraiter = useMemo(() => evenements.filter(aTraiter).length, [evenements, aTraiter])

  const evenementsFiltres = useMemo(
    () => filtrerEvenements(evenements, filtres, recherche, aTraiter),
    [evenements, recherche, filtres, aTraiter]
  )

  return {
    recherche,
    setRecherche,
    filtres,
    majFiltre,
    resetFiltres,
    filtresOuverts,
    setFiltresOuverts,
    nombreFiltresActifs,
    filtresActifs,
    nombreATraiter,
    // Même règle que le compteur, pour le liseré rouge des lignes.
    estATraiter: aTraiter,
    moisAnnee,
    secouristes,
    moyens,
    activites,
    evenementsFiltres,
  }
}
