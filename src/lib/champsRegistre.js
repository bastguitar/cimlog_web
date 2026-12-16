import { estRegulation, estSansMoyen } from './moyens'
import { libelleOrigineAlerte, remplacerAutre } from './optionsSnosm'

/**
 * Contenu des cellules du Registre — partagé par l'écran (pages/Registre.jsx)
 * et l'export PDF (lib/exportRegistrePdf.js), pour que les deux affichent
 * exactement la même chose.
 */

export const formatHeure = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

// Nature des blessures saisie dans l'onglet Impliqué (SNOSM) — même texte que sur le TO.
const blessuresSnosmDe = (v) =>
  [
    remplacerAutre(v.snosm_localisation_blessure?.toLowerCase(), v.snosm_localisation_blessure_autre),
    remplacerAutre(v.snosm_type_blessure?.toLowerCase(), v.snosm_type_blessure_autre),
  ]
    .filter(Boolean)
    .join(' — ')

// Par victime : les blessures Track'Alerte, sinon celles de l'onglet Impliqué (30/11/2026 — la colonne
// restait vide quand seules les blessures SNOSM étaient remplies).
export const pathologiesDe = (s) =>
  (s.victimes ?? []).map((v) => v.pathologie || blessuresSnosmDe(v)).filter(Boolean).join(', ')

// État médical SNOSM de chaque victime (Blessé, Décédé non traumatique…), une ligne par victime,
// dans l'ordre des numéros de victime — doublons gardés (deux blessés = deux lignes).
export const etatsMedicauxDe = (s) =>
  [...(s.victimes ?? [])]
    .sort((a, b) => (a.local_id ?? 0) - (b.local_id ?? 0))
    .map((v) => v.snosm_etat_medical)
    .filter(Boolean)

// Origine de l'alerte : celle de la fiche SNOSM quand elle est renseignée (c'est elle qui part sur
// le TO ; « AUTRE » remplacé par sa précision, service des pistes entre parenthèses), sinon la
// valeur brute saisie dans Track'Alerte.
export const origineDe = (s) =>
  libelleOrigineAlerte(s.snosm_origine_alerte, s.snosm_origine_alerte_autre) || s.alert_origin

// Pastille NON MED : seulement si un moyen CRS a réellement été engagé — sans moyen (ou régulation),
// médicalisé ou non n'a pas de sens.
export const avecMoyenEngage = (s) => !estSansMoyen(s) && !estRegulation(s)

// Track'Alerte ne remplit plus accident_type (octobre 2026) : le motif est désormais saisi par victime
// (victimes.circonstances). On garde accident_type pour les fiches plus anciennes qui le portent.
// Par victime, la circonstance SNOSM (onglet Impliqué) prend le relais quand Track'Alerte n'en a pas (30/11/2026).
export const motifDe = (s) =>
  s.accident_type ||
  [
    ...new Set(
      (s.victimes ?? [])
        .map((v) => v.circonstances?.trim() || remplacerAutre(v.snosm_circonstances_liste?.toLowerCase(), v.snosm_circonstances_liste_autre))
        .filter(Boolean)
    ),
  ].join(', ')

// Activité, « Autre(s) » remplacé par la précision saisie dans le SNOSM (comme sur le TO).
export const activiteDe = (s) => remplacerAutre(s.activity, s.snosm_activite_autre)

// Médicalisation : celle de la fiche SNOSM quand elle est renseignée (corrigée à la main, part sur le
// TO), sinon celle de Track'Alerte (30/11/2026).
export const estMedicalise = (s) => (s.snosm_medicalisation ? s.snosm_medicalisation === 'Oui' : Boolean(s.is_med))

/** « RÉGULATION », « MED », « NON MED » ou null — même règle que les pastilles de la colonne Moyen. */
export const pastilleMedDe = (s) => (estRegulation(s) ? 'RÉGULATION' : estMedicalise(s) ? 'MED' : avecMoyenEngage(s) ? 'NON MED' : null)
