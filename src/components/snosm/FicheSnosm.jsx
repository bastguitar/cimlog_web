import { useEffect, useRef, useState } from 'react'
import { chargerTousSecouristes, chargerToutPersonnel } from '../../lib/annuaire'
import { effectifsDuJour } from '../../lib/effectifsDuJour'
import { codesFormation } from '../../lib/sections'
import { ChampSnosm, ChampDateTime, MenuFlottant } from './ChampsSnosm'
import SchemaAvalanche from './SchemaAvalanche'
import { ICONES_TYPE_AVALANCHE, ICONES_NIVEAU_RISQUE, COULEURS_TAILLE_AVALANCHE } from './IconesAvalanche'
import {
  contientAutre,
  OPTIONS_ENCADREMENT,
  OPTIONS_DIPLOME_ENCADRANT,
  OPTIONS_TYPE_DOMAINE,
  OPTIONS_LOCALISATION_PISTE,
  OPTIONS_NEIGE,
  OPTIONS_NATURE_OPERATION,
  OPTIONS_METEO,
  OPTIONS_ETAT_MEDICAL,
  OPTIONS_LOCALISATION_BLESSURE,
  OPTIONS_TYPE_BLESSURE,
  OPTIONS_CIRCONSTANCES_VICTIME,
  OPTIONS_TYPE_INTERVENTION,
  snosmTypeOperationDepuis,
  OPTIONS_ORIGINE_ALERTE,
  PRECISIONS_ORIGINE_ALERTE,
  OPTIONS_PPSM,
  OPTIONS_MEDICALISATION,
  OPTIONS_SUIVI_JUDICIAIRE,
  OPTIONS_MEDIAS_INFORMES,
  OPTIONS_STATUT_PERSONNE,
  OPTIONS_DURETE_NEIGE,
  OPTIONS_OBSTACLES,
  OPTIONS_ENVIRONNEMENT_AVALANCHE,
  OPTIONS_OUI_NON_NE_SAIS_PAS,
  OPTIONS_GONFLAGE,
  OPTIONS_POSITION_VICTIME_AIRBAG,
  OPTIONS_SAC_ET_VICTIME,
  OPTIONS_ALIMENTATION_DVA,
  OPTIONS_TYPE_AVALANCHE,
  OPTIONS_TAILLE_AVALANCHE,
  OPTIONS_NIVEAU_RISQUE,
  visibleSiActiviteGlisse,
  optionsLocalisationPisteSelonDomaine,
  snosmOrigineDepuis,
  ppsmDepuisSquadCode,
  ppsmDepuisHelicoptere,
  visibleSiHelicoptereSaf,
  OPTIONS_ROLE_EFFECTIF,
  roleSnosmDepuis,
  OPTIONS_GESTES_SECOURISME,
  OPTIONS_TECHNIQUES_EVACUATION,
  snosmStatutDepuis,
  optionsAutoritesAvisees,
  autoritesAviseesDefaut,
  OPTIONS_OUI_NON,
  OPTIONS_MOYENS_LOCALISATION_AVALANCHE,
  OPTIONS_POSITION_1_AVALANCHE,
  OPTIONS_POSITION_2_AVALANCHE,
  OPTIONS_MATERIEL_AVALANCHE,
  OPTIONS_NATIONALITE,
  OPTIONS_PAYS,
  paysSnosmDepuis,
  sexeDepuis,
} from '../../lib/optionsSnosm'
import {
  modifierIntervention,
  modifierVictime,
  ajouterVictime,
  supprimerVictime,
  ajouterEffectifEngage,
  modifierEffectifEngage,
  supprimerEffectifEngage,
  listerEffectifsEngages,
  chargerReferentiels,
  chargerCosTelephonisteDuJour,
  chargerDestinationsEvac,
} from '../../lib/registre'
import { gpsDecimal } from '../../lib/gps'
import { construireModeleTO, genererPdfDepuisModele, nomFichierTO } from '../../lib/telegrammeTO'

/**
 * Les 7 onglets SNOSM sont les seuls onglets de la fiche — pas d'onglet
 * "Infos"/"Victimes" séparé : les champs déjà connus via Track'Alerte (lieu,
 * requérant, équipe engagée, description…) sont fondus directement dans les
 * groupes SNOSM correspondants (Général/Localisation, Moyens engagés,
 * Intervention), pour ne consulter qu'un seul endroit plutôt que de
 * dupliquer la même information sous deux formes.
 */
const SOUS_ONGLETS = [
  { cle: 'general', label: 'Général' },
  { cle: 'moyens', label: 'Moyens engagés' },
  { cle: 'intervention', label: 'Intervention' },
  { cle: 'renfort', label: 'Renfort' },
  { cle: 'implique', label: 'Impliqué' },
  { cle: 'avis', label: 'Avis' },
  { cle: 'avalanche', label: 'Avalanche' },
]

// Avalanche exclu (décision utilisateur) : rare, souvent sans objet — ne doit pas empêcher de
// créer le TO tant que le reste n'a pas été relu. Sert à la fois à la validation du bouton
// "Créer le TO" et à savoir quel est le dernier onglet à parcourir.
const ONGLETS_REQUIS_TO = SOUS_ONGLETS.filter((o) => o.cle !== 'avalanche')

const GROUPES_GENERAL = [
  {
    titre: 'Alerte',
    champs: [
      { cle: 'snosm_numero_texte', label: 'N° de texte' },
      {
        cle: 'snosm_origine_alerte',
        label: 'Origine de l’alerte',
        type: 'radio-texte',
        options: OPTIONS_ORIGINE_ALERTE,
        champLie: 'snosm_origine_alerte_autre',
        // Case de précision ouverte pour « Autre » et pour « Service des pistes » (lequel), reprise sur le TO.
        precisionsLie: PRECISIONS_ORIGINE_ALERTE,
      },
    ],
  },
  {
    titre: 'Horaires',
    champs: [
      { cle: 'snosm_alerte_le', label: 'Alerte', type: 'datetime' },
      { cle: 'snosm_depart_le', label: 'Départ', type: 'datetime' },
      { cle: 'snosm_arrivee_lieux_le', label: 'Sur les lieux', type: 'datetime' },
      { cle: 'snosm_fin_operation_le', label: 'Fin d’opération', type: 'datetime' },
    ],
  },
  {
    titre: 'Localisation',
    champs: [
      { cle: 'massif', label: 'Massif' },
      { cle: 'com', label: 'Commune' },
      { cle: 'lieu', label: 'Lieu', classe: 'champ-lieu-snosm' },
      { cle: 'county', label: 'Département', classe: 'champ-departement-snosm' },
      { cle: 'snosm_nature_operation', label: 'Nature de l’opération', type: 'radio', options: OPTIONS_NATURE_OPERATION },
      // options : voir groupesAvecReferentiels (Track'Alerte fait foi, ReferentielActivites dans Grist).
      // champLie : précision libre quand l'activité choisie est un « Autre(s) … » (remplace ce choix sur le TO).
      { cle: 'activity', label: 'Nature de l’activité', type: 'liste', options: [], champLie: 'snosm_activite_autre' },
      { cle: 'alt', label: 'Altitude (m)' },
      // Coordonnées en degrés décimaux « lat, lon » — telles qu'envoyées au SNOSM et imprimées sur le TO
      // (décision utilisateur, 21/11/2026). Reprises de Track'Alerte (CoordonneesGPS), normalisées à
      // l'ouverture (voir gpsDecimal) ; un agent peut aussi y coller des degrés/minutes/secondes.
      { cle: 'gps', label: 'Coordonnées GPS (degrés décimaux)' },
      // maxSuggestions : les 10 choix météo dépassaient la limite par défaut (8) — certains
      // (Tempête de neige, Venteux) n'apparaissaient jamais dans le menu sans les taper (décision
      // utilisateur : tout le menu doit être visible d'un coup, façon menu déroulant classique).
      {
        cle: 'snosm_meteo',
        label: 'Météo',
        type: 'tags',
        options: OPTIONS_METEO,
        maxSuggestions: OPTIONS_METEO.length,
        listeFermee: true,
        champLie: 'snosm_meteo_autre',
      },
    ],
  },
  {
    // Regroupe les 3 champs liés au ski (décision utilisateur) — Encadrement/Diplôme, sans rapport
    // avec le domaine skiable en soi, est séparé dans son propre groupe juste en dessous.
    titre: 'Domaine',
    champs: [
      {
        cle: 'snosm_type_domaine',
        label: 'Type de domaine',
        type: 'repliable',
        options: OPTIONS_TYPE_DOMAINE,
        visibleSi: visibleSiActiviteGlisse,
      },
      {
        cle: 'snosm_localisation_piste',
        label: 'Localisation piste',
        type: 'repliable',
        options: OPTIONS_LOCALISATION_PISTE,
        visibleSi: visibleSiActiviteGlisse,
        optionsSi: optionsLocalisationPisteSelonDomaine,
      },
      {
        cle: 'snosm_neige',
        label: 'Neige',
        type: 'repliable',
        options: OPTIONS_NEIGE,
        visibleSi: visibleSiActiviteGlisse,
      },
    ],
  },
  {
    titre: 'Encadrement',
    champs: [
      { cle: 'snosm_encadrement', label: 'Encadrement', type: 'bulles', options: OPTIONS_ENCADREMENT, avecFleche: true },
      {
        cle: 'snosm_diplome_encadrant',
        label: 'Diplôme encadrant',
        type: 'repliable',
        options: OPTIONS_DIPLOME_ENCADRANT,
        visibleSi: (bf) => bf.snosm_encadrement === 'encadrement associatif' || bf.snosm_encadrement === 'encadrement professionnel',
      },
      // Carte professionnelle de l'encadrant — encadrement professionnel uniquement (décision utilisateur,
      // 08/11/2026). Jamais exportés vers le SNOSM, effacés à 10 ans (voir grist/index.ts).
      {
        cle: 'snosm_carte_pro_validite',
        label: 'Validité carte pro',
        type: 'date',
        icone: <IconeCalendrier />,
        visibleSi: (bf) => bf.snosm_encadrement === 'encadrement professionnel',
      },
      {
        cle: 'snosm_carte_pro_numero',
        label: 'N° carte pro',
        visibleSi: (bf) => bf.snosm_encadrement === 'encadrement professionnel',
      },
    ],
  },
]

// Scindé en deux : "Effectif CRS Engagé" (rendu à part, tableau répétable)
// s'intercale entre les deux sur le vrai formulaire — juste après
// Médicalisation, avant Équipe(s) cynophile(s) CRS.
const GROUPES_MOYENS_AVANT_EFFECTIF = [
  {
    titre: 'Opération',
    champs: [
      { cle: 'snosm_type_operation_moyens', label: 'Opération', type: 'radio', options: OPTIONS_TYPE_INTERVENTION },
      {
        cle: 'snosm_ppsm',
        label: 'PPSM(s)',
        type: 'liste-multiple',
        options: OPTIONS_PPSM,
        libelleAjout: 'un autre PPSM',
      },
      {
        // options : voir groupesAvecReferentiels (Track'Alerte fait foi, ReferentielHelicos dans Grist).
        cle: 'snosm_helicopteres',
        label: 'Hélicoptère(s)',
        type: 'liste-multiple',
        options: [],
        libelleAjout: 'un autre hélicoptère',
      },
      {
        cle: 'snosm_medicalisation',
        label: 'Médicalisation',
        type: 'radio',
        options: OPTIONS_MEDICALISATION,
        pleineLargeur: false,
      },
      // Nom du médecin engagé — préremplis depuis Track'Alerte (rôle "Médecin" de l'effectif de la
      // main courante pleine page, poussé dans SnosmMedecin), modifiable ensuite. Visible seulement
      // si l'intervention est médicalisée (décision utilisateur, 01/11/2026) ; vide tant qu'aucun
      // médecin n'a été déclaré dans l'effectif côté Track'Alerte.
      {
        cle: 'snosm_medecin',
        label: 'Médecin engagé',
        visibleSi: (bf) => bf.snosm_medicalisation === 'Oui',
      },
    ],
  },
]

const GROUPES_MOYENS_APRES_EFFECTIF = [
  {
    titre: '',
    champs: [
      { cle: 'snosm_equipes_cynophiles_crs', label: 'Équipe(s) cynophile(s) CRS', type: 'nombre' },
      { cle: 'snosm_equipes_drones', label: 'Équipe(s) drone(s)', type: 'nombre' },
      {
        cle: 'snosm_emploi_heli_saf',
        label: 'Emploi hélicoptère du SAF justifié par',
        type: 'texte-long',
        visibleSi: visibleSiHelicoptereSaf,
      },
    ],
  },
]

const GROUPES_MOYENS = [...GROUPES_MOYENS_AVANT_EFFECTIF, ...GROUPES_MOYENS_APRES_EFFECTIF]

const GROUPES_INTERVENTION = [
  {
    titre: 'Compte rendu',
    champs: [
      // Un seul champ "Circonstances / description", comme avant (décision utilisateur, 27/10/2026 :
      // garder le formulaire tel quel) — mais adossé à snosm_circonstances_recit (champ dédié,
      // jamais écrit par Track'Alerte) plutôt qu'à "description" (CirconstancesGenerales =
      // Informations complémentaires Track'Alerte, un bloc-notes logistique terrain qui contient très
      // souvent des données personnelles, voir le commentaire de brouillonFicheDepuis plus haut) :
      // Lars veut le vrai récit rédigé par l'agent, jamais exposé au risque de fuite de ce champ-là.
      { cle: 'snosm_circonstances_recit', label: 'Circonstances / description', type: 'texte-long' },
      {
        cle: 'snosm_gestes_secourisme',
        label: 'Geste(s) de secourisme effectué(s)',
        type: 'tags',
        options: OPTIONS_GESTES_SECOURISME,
        maxSuggestions: OPTIONS_GESTES_SECOURISME.length,
        listeFermee: true,
      },
      {
        cle: 'snosm_techniques_evacuation',
        label: 'Technique(s) d’évacuation mise(s) en œuvre',
        type: 'tags',
        options: OPTIONS_TECHNIQUES_EVACUATION,
        maxSuggestions: OPTIONS_TECHNIQUES_EVACUATION.length,
        listeFermee: true,
      },
    ],
  },
]

const GROUPES_RENFORT = [
  {
    titre: 'Renfort',
    champs: [
      { cle: 'snosm_renfort_gendarmes', label: 'Gendarmerie(s)', type: 'nombre' },
      { cle: 'snosm_renfort_pompiers', label: 'Pompier(s)', type: 'nombre' },
      { cle: 'snosm_renfort_pisteurs', label: 'Pisteur(s)', type: 'nombre' },
      { cle: 'snosm_renfort_medecins', label: 'Médecin(s)', type: 'nombre' },
      { cle: 'snosm_renfort_autres', label: 'Autres personnes', type: 'nombre' },
    ],
  },
  {
    titre: 'Équipes cynophiles',
    champs: [
      { cle: 'snosm_equipes_cynophiles_civiles', label: 'Civiles', type: 'nombre' },
      { cle: 'snosm_equipes_cynophiles_gendarmerie', label: 'Gendarmerie', type: 'nombre' },
      { cle: 'snosm_equipes_cynophiles_pompiers', label: 'Pompiers', type: 'nombre' },
      { cle: 'snosm_equipes_cynophiles_pisteurs', label: 'Pisteurs', type: 'nombre' },
    ],
  },
]

const GROUPES_AVIS = [
  {
    titre: 'Procédure judiciaire',
    champs: [
      { cle: 'snosm_suivi_judiciaire', label: 'Suivi judiciaire', type: 'radio', options: OPTIONS_SUIVI_JUDICIAIRE },
      { cle: 'snosm_directeur_enquete', label: 'Directeur d’enquête CRS', type: 'personnel' },
      { cle: 'snosm_autre_service_enquete', label: 'Autre service directeur d’enquête' },
    ],
  },
  {
    titre: 'Autorités et médias',
    champs: [
      // options : voir groupesAvecAutorites (selon la section de la fiche).
      { cle: 'snosm_autorites_avisees', label: 'Autorités avisée(s)', type: 'tags', options: [], pleineLargeur: true },
      { cle: 'snosm_medias_informes', label: 'Médias informés', type: 'radio', options: OPTIONS_MEDIAS_INFORMES },
      { cle: 'snosm_avis_divers', label: 'Avis divers', type: 'texte-long', rows: 2 },
    ],
  },
  {
    titre: 'Rédaction',
    champs: [
      { cle: 'snosm_redacteur', label: 'Rédacteur', type: 'personnel' },
      { cle: 'snosm_signataire', label: 'Signataire', type: 'personnel' },
    ],
  },
]

// Longueur du dépôt/Largeur cassure/Hauteur cassure/Largeur dépôt/Pente ne sont plus dans les listes
// plates ci-dessous : saisies directement sur le schéma d'avalanche (SchemaAvalanche.jsx), affiché
// juste avant dans l'onglet — toujours les 5 mêmes champs texte libre, juste une présentation différente.
const CHAMPS_SCHEMA_AVALANCHE = [
  'snosm_avalanche_longueur',
  'snosm_avalanche_largeur_cassure',
  'snosm_avalanche_hauteur_cassure',
  'snosm_avalanche_largeur_depot',
  'snosm_avalanche_pente',
]

// Ordre de l'onglet (décision utilisateur) : Niveau de risque puis Type d'avalanche ; les schémas
// (dessin d'avalanche / rose des vents + curseur Taille) côte à côte ; Déclenchement/Point de
// départ/Altitude/Dénivelé ; puis le bilan (impliqués/victimes/blessés/indemnes/décédés).
const CHAMPS_AVALANCHE_NIVEAU_TYPE = [
  { cle: 'snosm_avalanche_niveau_risque', label: 'Niveau de risque', type: 'radio', options: OPTIONS_NIVEAU_RISQUE, icones: ICONES_NIVEAU_RISQUE },
  { cle: 'snosm_avalanche_type', label: 'Type d’avalanche', type: 'radio', options: OPTIONS_TYPE_AVALANCHE, icones: ICONES_TYPE_AVALANCHE },
]
// Résumé de la classification officielle SLF (Institut suisse pour l'étude de la neige et des
// avalanches) — demandé par l'utilisateur, 11/10/2026 : les secouristes ne connaissent pas toujours
// bien la catégorisation, affiché via un petit bouton d'aide à côté du champ (voir BoutonInfo).
// Source : https://www.slf.ch/fr/bulletin-davalanches-et-situation-nivologique/en-savoir-plus-sur-le-bulletin-davalanches/taille-davalanche/
const INFO_TAILLE_AVALANCHE = (
  <div className="info-taille-avalanche-snosm">
    <dl>
      <dt>1 — Coulée (petite avalanche)</dt>
      <dd>Ensevelissement peu probable, sauf terrain piégeux (ravin, rochers) · moins de 50 m de long</dd>
      <dt>2 — Avalanche moyenne</dt>
      <dd>Peut ensevelir, blesser ou tuer — la majorité des accidents mortels se produisent dans cette catégorie · 50 à 200 m de long</dd>
      <dt>3 — Grande avalanche</dt>
      <dd>
        Peut ensevelir et détruire des véhicules, endommager de gros poids lourds, détruire de petits bâtiments, casser des arbres · plusieurs
        centaines de mètres de long
      </dd>
      <dt>4 — Très grande avalanche</dt>
      <dd>Peut détruire des trains, de grands bâtiments et de petites forêts · 1 à 2 km de long</dd>
      <dt>5 — Avalanche exceptionnelle</dt>
      <dd>Potentiel de destruction catastrophique · plus de 2 km de long</dd>
    </dl>
    <p className="info-taille-avalanche-source">Source : SLF (Institut pour l'étude de la neige et des avalanches, Suisse)</p>
  </div>
)
const CHAMP_TAILLE_AVALANCHE = {
  cle: 'snosm_avalanche_taille',
  label: 'Taille d’avalanche',
  type: 'echelle',
  options: OPTIONS_TAILLE_AVALANCHE,
  couleurs: COULEURS_TAILLE_AVALANCHE,
  info: INFO_TAILLE_AVALANCHE,
}
const CHAMP_ORIENTATION_AVALANCHE = { cle: 'snosm_avalanche_orientation', label: 'Orientation', type: 'orientation' }
const CHAMPS_AVALANCHE_HORAIRES = [
  { cle: 'snosm_avalanche_declenchement_le', label: 'Déclenchement', type: 'datetime' },
  { cle: 'snosm_avalanche_point_depart_gps', label: 'Point de départ (GPS)' },
  { cle: 'snosm_avalanche_altitude', label: 'Altitude (m)' },
  { cle: 'snosm_avalanche_denivele', label: 'Dénivelé total', type: 'texte-unite', unite: 'm' },
]
const CHAMPS_AVALANCHE_BILAN = [
  { cle: 'snosm_avalanche_nb_impliques', label: 'Nombre d’impliqués', type: 'nombre' },
  { cle: 'snosm_avalanche_nb_victimes', label: 'Nombre de victimes', type: 'nombre' },
  { cle: 'snosm_avalanche_nb_blesses', label: 'Nombre de blessés', type: 'nombre' },
  { cle: 'snosm_avalanche_nb_indemnes', label: 'Nombre d’indemnes', type: 'nombre' },
  { cle: 'snosm_avalanche_nb_decedes', label: 'Nombre de décédés', type: 'nombre' },
]
// Combiné (ordre de l'onglet) — sert à ChampsLecture (mode lecture, simple liste texte) et à
// l'initialisation du brouillon ; le rendu en édition utilise les sous-groupes ci-dessus séparément
// pour la mise en page côte à côte.
const CHAMPS_AVALANCHE_EVENEMENT = [
  ...CHAMPS_AVALANCHE_NIVEAU_TYPE,
  CHAMP_TAILLE_AVALANCHE,
  ...CHAMPS_AVALANCHE_HORAIRES,
  CHAMP_ORIENTATION_AVALANCHE,
  ...CHAMPS_AVALANCHE_BILAN,
]

/**
 * Un seul groupe, tout modifiable (y compris nom/prénom/date de naissance/sexe/nationalité/
 * téléphone, connus via Track'Alerte mais parfois mal saisis à la prise d'appel — décision
 * utilisateur). Pathologie/Circonstances/Cinétique/Douleur (texte libre Track'Alerte) ni Âge ne sont
 * affichés ici : les deux premiers redondants avec Circonstances (liste SNOSM) et le compte-rendu
 * généré automatiquement (onglet Intervention), Âge redondant avec Date de naissance.
 * Statut, puis État médical, chacun sur sa propre ligne (décision utilisateur) ; puis le bloc
 * identité (Nom/Prénom/Sexe/adresse/Nationalité/Téléphone/naissance/Profession, dans cet ordre) ;
 * puis blessure, puis destination/prise en charge.
 */
function IconeHomme() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <circle cx="8" cy="4.2" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 6.6v6.2M8 9.4h3.2M8 9.4H4.8M8 12.8l-2 2.4M8 12.8l2 2.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}
function IconeFemme() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <circle cx="8" cy="4.2" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 6.6v6M5.6 10.6h4.8M6.2 15v-2.2M9.8 15v-2.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}
const ICONES_SEXE = { Homme: <IconeHomme />, Femme: <IconeFemme /> }

/** Petites icônes décoratives dans quelques champs de l'onglet Impliqué — inspirées de la maquette fournie. */
function IconeTelephone() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="M3.2 2.4c.6-.3 1.3-.1 1.6.5l.8 1.6c.3.5.1 1.1-.3 1.5l-.7.6c.5 1.3 1.6 2.4 2.9 2.9l.6-.7c.4-.4 1-.5 1.5-.3l1.6.8c.6.3.8 1 .5 1.6l-.5 1c-.3.6-1 1-1.7.9-3.9-.5-7-3.6-7.5-7.5-.1-.7.3-1.4.9-1.7z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  )
}
function IconeCalendrier() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <rect x="2" y="3" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M2 6.5h12M5 1.6v2.4M11 1.6v2.4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}
function IconePin() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="M8 14.4S3 9.8 3 6.4a5 5 0 0 1 10 0c0 3.4-5 8-5 8z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="6.3" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}
function IconePersonneVictime() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <circle cx="8" cy="4.6" r="2.6" fill="currentColor" />
      <path d="M2.4 14c.5-3.2 2.9-5 5.6-5s5.1 1.8 5.6 5" fill="currentColor" />
    </svg>
  )
}
function IconeMaison() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M2 8.2 8 3l6 5.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.4 7.2V14h9.2V7.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  )
}

// Statut + Victime avalanche : rendus à part sur une même ligne (Statut à gauche, Victime avalanche
// décalée à droite — décision utilisateur), pas dans les groupes ci-dessous.
const CHAMP_STATUT_IMPLIQUE = { cle: 'snosm_statut', label: 'Statut', type: 'bulles', options: OPTIONS_STATUT_PERSONNE }
const CHAMP_VICTIME_AVALANCHE = { cle: 'snosm_victime_avalanche', label: 'Victime avalanche', type: 'checkbox' }

// Un groupe par sujet — chacun forcé sur sa propre ligne (plutôt qu'un seul gros tas de champs
// laissé au flexbox), pour ne jamais mélanger état médical / identité / coordonnées / blessure /
// devenir (décision utilisateur).
const GROUPES_IMPLIQUE = [
  [{ cle: 'snosm_etat_medical', label: 'État médical', type: 'liste', options: OPTIONS_ETAT_MEDICAL, pleineLargeur: false }],
  [
    { cle: 'nom', label: 'Nom' },
    { cle: 'prenom', label: 'Prénom' },
    { cle: 'sexe', label: 'Sexe', type: 'radio', options: ['Homme', 'Femme'], icones: ICONES_SEXE, pleineLargeur: false },
    { cle: 'date_naissance', label: 'Date de naissance', type: 'date', icone: <IconeCalendrier /> },
  ],
  [
    { cle: 'snosm_lieu_naissance', label: 'Lieu de naissance', icone: <IconePin /> },
    { cle: 'nationalite', label: 'Nationalité', type: 'liste-si-vide', options: OPTIONS_NATIONALITE },
    { cle: 'snosm_profession', label: 'Profession' },
  ],
  [
    { cle: 'snosm_demeurant', label: 'Demeurant', icone: <IconeMaison /> },
    { cle: 'snosm_code_postal', label: 'Code postal' },
    { cle: 'snosm_commune', label: 'Commune', type: 'commune-code-postal' },
    { cle: 'snosm_pays', label: 'Pays', type: 'liste', options: OPTIONS_PAYS, pleineLargeur: false },
    { cle: 'telephone', label: 'Téléphone', icone: <IconeTelephone /> },
  ],
  [
    {
      cle: 'snosm_localisation_blessure',
      label: 'Localisation blessure',
      type: 'tags',
      options: OPTIONS_LOCALISATION_BLESSURE,
      maxSuggestions: OPTIONS_LOCALISATION_BLESSURE.length,
      listeFermee: true,
      champLie: 'snosm_localisation_blessure_autre',
    },
    {
      cle: 'snosm_type_blessure',
      label: 'Type de blessure',
      type: 'tags',
      options: OPTIONS_TYPE_BLESSURE,
      maxSuggestions: OPTIONS_TYPE_BLESSURE.length,
      listeFermee: true,
      champLie: 'snosm_type_blessure_autre',
    },
    {
      cle: 'snosm_circonstances_liste',
      label: 'Circonstance SNOSM (victime)',
      type: 'liste',
      options: OPTIONS_CIRCONSTANCES_VICTIME,
      champLie: 'snosm_circonstances_liste_autre',
    },
  ],
  [
    { cle: 'snosm_destination', label: 'Destination', type: 'destination', icone: <IconeMaison /> },
    { cle: 'snosm_fin_prise_en_charge_le', label: 'Heure fin de prise en charge', type: 'datetime' },
  ],
]

// Liste à plat — utilisée pour initialiser le brouillon (une seule boucle sur toutes les clés) et par
// l'Edge Function/le reste du code qui n'a pas besoin du découpage par groupe.
const CHAMPS_IMPLIQUE = [CHAMP_STATUT_IMPLIQUE, CHAMP_VICTIME_AVALANCHE, ...GROUPES_IMPLIQUE.flat()]

/** Sous-groupe airbag (marque/alimentation/gonflage/position…), affiché seulement si Sac airbag = oui. */
function visibleSiAirbag(bv) {
  return bv.snosm_avalanche_sac_airbag === 'oui'
}

const CHAMPS_AVALANCHE_VICTIME = [
  { cle: 'snosm_avalanche_moyens_localisation', label: 'Moyens de localisation', type: 'liste', options: OPTIONS_MOYENS_LOCALISATION_AVALANCHE },
  { cle: 'snosm_avalanche_distance_m', label: 'Distance parcourue', type: 'texte-unite', unite: 'm' },
  { cle: 'snosm_avalanche_profondeur_cm', label: 'Profondeur ensevelissement', type: 'texte-unite', unite: 'cm' },
  { cle: 'snosm_avalanche_duree_mn', label: 'Durée ensevelissement', type: 'texte-unite', unite: 'mn' },
  { cle: 'snosm_avalanche_dva_present', label: 'DVA présent', type: 'radio', options: OPTIONS_OUI_NON, pleineLargeur: false },
  { cle: 'snosm_avalanche_dva_en_marche', label: 'DVA en marche', type: 'radio', options: OPTIONS_OUI_NON, pleineLargeur: false },
  { cle: 'snosm_avalanche_bouchon_neige', label: 'Bouchon de neige', type: 'radio', options: OPTIONS_OUI_NON_NE_SAIS_PAS },
  { cle: 'snosm_avalanche_poche_air', label: 'Poche d’air', type: 'radio', options: OPTIONS_OUI_NON_NE_SAIS_PAS },
  { cle: 'snosm_avalanche_position1', label: 'Position 1', type: 'liste', options: OPTIONS_POSITION_1_AVALANCHE },
  { cle: 'snosm_avalanche_position2', label: 'Position 2', type: 'liste', options: OPTIONS_POSITION_2_AVALANCHE },
  { cle: 'snosm_avalanche_durete_neige', label: 'Dureté neige / tête', type: 'radio', options: OPTIONS_DURETE_NEIGE },
  { cle: 'snosm_avalanche_obstacles', label: 'Obstacles / écoulement', type: 'radio', options: OPTIONS_OBSTACLES },
  { cle: 'snosm_avalanche_environnement', label: 'Environnement (où se trouve la victime)', type: 'radio', options: OPTIONS_ENVIRONNEMENT_AVALANCHE },
  { cle: 'snosm_avalanche_materiel', label: 'Matériel utilisé', type: 'cases-multiples', options: OPTIONS_MATERIEL_AVALANCHE },
  { cle: 'snosm_avalanche_sac_airbag', label: 'Sac airbag', type: 'radio', options: OPTIONS_OUI_NON, pleineLargeur: false },
  { cle: 'snosm_avalanche_marque_modele', label: 'Marque et modèle', visibleSi: visibleSiAirbag },
  { cle: 'snosm_avalanche_alimentation', label: 'Alimentation', type: 'radio', options: OPTIONS_ALIMENTATION_DVA, visibleSi: visibleSiAirbag },
  { cle: 'snosm_avalanche_gonflage', label: 'Gonflage', type: 'radio', options: OPTIONS_GONFLAGE, visibleSi: visibleSiAirbag },
  { cle: 'snosm_avalanche_position_victime', label: 'Position sur la victime', type: 'radio', options: OPTIONS_POSITION_VICTIME_AIRBAG, visibleSi: visibleSiAirbag },
  { cle: 'snosm_avalanche_sac_et_victime', label: 'Sac airbag et la victime', type: 'radio', options: OPTIONS_SAC_ET_VICTIME, visibleSi: visibleSiAirbag },
]

const TOUS_GROUPES_INTERVENTION = [...GROUPES_GENERAL, ...GROUPES_MOYENS, ...GROUPES_INTERVENTION, ...GROUPES_RENFORT, ...GROUPES_AVIS]

/**
 * Injecte les options des 2 champs dont Track'Alerte fait foi (activité,
 * hélicoptère(s)) au moment du rendu — plutôt que de les coder en dur dans
 * les groupes déclaratifs ci-dessus, qui restent une source unique partagée
 * entre lecture et édition.
 */
function groupesAvecReferentiels(groupes, referentiels) {
  return groupes.map((g) => ({
    ...g,
    champs: g.champs.map((c) => {
      if (c.cle === 'activity') return { ...c, options: referentiels.activites }
      if (c.cle === 'snosm_helicopteres') return { ...c, options: referentiels.helicopteres }
      return c
    }),
  }))
}

/** Autorités avisées : la liste dépend de la section de la fiche (PGHM SAVOIE et CODIS 73 pour Albertville). */
function groupesAvecAutorites(groupes, squadCode) {
  return groupes.map((g) => ({
    ...g,
    champs: g.champs.map((c) => (c.cle === 'snosm_autorites_avisees' ? { ...c, options: optionsAutoritesAvisees(squadCode) } : c)),
  }))
}

function valeurInitiale(type) {
  if (type === 'checkbox') return false
  if (type === 'nombre') return 0
  return ''
}

function BlocChamps({ groupes, brouillon, majChamp, secouristes, classeGrille = '' }) {
  return groupes.map((groupe, i) => (
    <div className="section-fiche" key={groupe.titre || i}>
      {groupe.titre && <h4>{groupe.titre}</h4>}
      <div className={`grille-details-fiche${classeGrille ? ' ' + classeGrille : ''}`}>
        {groupe.champs.map((c) => (
          <ChampSnosm
            key={c.cle}
            description={c}
            valeur={brouillon[c.cle]}
            onChange={(v) => majChamp(c.cle, v)}
            secouristes={secouristes}
            brouillon={brouillon}
            valeurLiee={c.champLie ? brouillon[c.champLie] : undefined}
            onChangeLiee={c.champLie ? (v) => majChamp(c.champLie, v) : undefined}
          />
        ))}
      </div>
    </div>
  ))
}

function brouillonFicheDepuis(fiche, referentiels) {
  const bf = {}
  for (const g of TOUS_GROUPES_INTERVENTION)
    for (const c of g.champs) {
      bf[c.cle] = fiche[c.cle] ?? valeurInitiale(c.type)
      if (c.champLie) bf[c.champLie] = fiche[c.champLie] ?? ''
    }
  for (const c of CHAMPS_AVALANCHE_EVENEMENT) bf[c.cle] = fiche[c.cle] ?? valeurInitiale(c.type)
  for (const cle of CHAMPS_SCHEMA_AVALANCHE) bf[cle] = fiche[cle] ?? ''
  bf.snosm_avalanche = Boolean(fiche.snosm_avalanche)
  // GPS : toujours affiché (et donc réenregistré) au format décimal 6 décimales, quel que soit le format reçu.
  bf.gps = gpsDecimal(bf.gps) ?? ''
  // Le n° de texte SNOSM est le n° d'intervention Track'Alerte — prérempli s'il n'a pas déjà été saisi.
  if (!bf.snosm_numero_texte && fiche.local_id) bf.snosm_numero_texte = String(fiche.local_id)
  // Origine de l'alerte : reclassée depuis la valeur Track'Alerte (CODIS74, SAMU38…) dans une des 6 cases
  // du radio SNOSM — ce qui ne rentre dans aucune case connue est reporté en AUTRE avec le texte d'origine en précision.
  if (!bf.snosm_origine_alerte && fiche.alert_origin) {
    const bucket = snosmOrigineDepuis(fiche.alert_origin)
    if (bucket) {
      bf.snosm_origine_alerte = bucket
      if (bucket === 'AUTRE' && !bf.snosm_origine_alerte_autre) bf.snosm_origine_alerte_autre = fiche.alert_origin
    }
  }
  // Nature de l'opération : quasi toujours "Secours en montagne" en pratique — précochée par défaut, modifiable.
  if (!bf.snosm_nature_operation) bf.snosm_nature_operation = 'Secours en montagne'
  // Alerte/Départ/Sur les lieux/Fin d'opération : préremplis depuis Track'Alerte (heure d'alerte, puis
  // statuts terrain horodatés de la main courante — premier DEPART/ASL/FIN), modifiables ensuite comme
  // n'importe quel champ, jamais réécrits sur Track'Alerte lui-même (colonnes Snosm* dédiées côté Grist).
  if (!bf.snosm_alerte_le && fiche.created_at) bf.snosm_alerte_le = fiche.created_at
  if (!bf.snosm_depart_le && fiche.depart_le) bf.snosm_depart_le = fiche.depart_le
  // "Sur les lieux" n'a pas toujours de statut ASL horodaté dans la main courante (terrain rapide, bouton
  // non pressé) — plutôt que de laisser le champ entièrement vide (saisie à la main risquant une erreur
  // de date, constaté le 25/10/2026 : 3 jours d'écart tapés par erreur), on reprend au moins le jour du
  // départ ou de l'alerte comme point de départ, à corriger ensuite si l'heure exacte diffère.
  if (!bf.snosm_arrivee_lieux_le) bf.snosm_arrivee_lieux_le = fiche.arrivee_le || fiche.depart_le || fiche.created_at || null
  if (!bf.snosm_fin_operation_le && fiche.fin_le) bf.snosm_fin_operation_le = fiche.fin_le
  // Opération (héliportée/terrestre/mixte) : reprend le type d'intervention Track'Alerte (reclassé —
  // poussé en minuscules côté Track'Alerte, "mixte" ≠ "Mixte" pour la comparaison stricte du radio).
  if (!bf.snosm_type_operation_moyens) {
    const type = snosmTypeOperationDepuis(fiche.type_intervention)
    if (type) bf.snosm_type_operation_moyens = type
  }
  // Hélicoptère(s) : reprend l'hélicoptère Track'Alerte seulement s'il correspond exactement à un appareil
  // connu — le texte libre Track'Alerte est trop hétérogène pour être fiable au-delà d'une correspondance exacte.
  if (!bf.snosm_helicopteres && referentiels.helicopteres.includes(fiche.helicopter)) bf.snosm_helicopteres = fiche.helicopter
  // PPSM : déduit en priorité de l'hélicoptère engagé (c'est lui qui détermine le PPSM sur le terrain, pas
  // le poste qui a pris l'alerte) ; à défaut retombe sur le squad_code (poste précis — CRS73C, CRS38H…).
  if (!bf.snosm_ppsm) {
    const premierHelico = (bf.snosm_helicopteres ?? '').split(',')[0].trim()
    const ppsm = ppsmDepuisHelicoptere(premierHelico) ?? ppsmDepuisSquadCode(fiche.squad_code)
    if (ppsm) bf.snosm_ppsm = ppsm
  }
  // Médicalisation : Track'Alerte ne connaît que Oui/Non (is_med), jamais "Non obtenue" — devinable seulement dans ce
  // sens-là. `is_med` peut arriver en booléen strict ou en équivalent (chaîne/0-1) selon ce que Grist renvoie —
  // comparaison volontairement large plutôt que `typeof … === 'boolean'`, qui ratait le préremplissage si ce n'était pas le cas.
  if (!bf.snosm_medicalisation && fiche.is_med != null) bf.snosm_medicalisation = fiche.is_med === true || fiche.is_med === 'true' || fiche.is_med === 1 ? 'Oui' : 'Non'
  // Circonstances / description (onglet Intervention) : adossé à snosm_circonstances_recit, jamais
  // écrit par Track'Alerte — contrairement à "description" (CirconstancesGenerales = "Informations
  // complémentaires" Track'Alerte), un bloc-notes logistique terrain (nombre de personnes, repères
  // vestimentaires…) qui contient très souvent des numéros de téléphone / noms complets de victimes,
  // témoins ou famille, confirmé avec la session Track'Alerte le 21/10/2026 — jamais pris pour
  // "circonstances" exporté vers le SNOSM (voir supabase/functions/grist/index.ts). Volontairement
  // laissé vierge (décision utilisateur, 27/10/2026, pas de brouillon auto-généré) : l'agent rédige
  // lui-même le récit à chaque intervention.
  // Autorités avisées : point de départ selon la section/le département (DCCRS, zone, CRS région,
  // préfecture du département de l'intervention) — juste un point de départ, toujours modifiable.
  if (!bf.snosm_autorites_avisees) {
    const defaut = autoritesAviseesDefaut(fiche.squad_code, fiche.county)
    if (defaut.length) bf.snosm_autorites_avisees = defaut.join(', ')
  }
  return bf
}

/** Brouillon d'une seule victime — factorisé pour être réutilisé aussi bien à l'ouverture de la fiche
 * qu'à l'ajout à la volée d'un impliqué saisi à la main (voir ajouterImplique). */
function brouillonUneVictimeDepuis(v) {
  const bv = {}
  for (const c of [...CHAMPS_IMPLIQUE, ...CHAMPS_AVALANCHE_VICTIME]) {
    bv[c.cle] = v[c.cle] ?? valeurInitiale(c.type)
    if (c.champLie) bv[c.champLie] = v[c.champLie] ?? ''
  }
  // Statut (victime/témoin/encadrant) : reclassé depuis StatutPersonne (Track'Alerte, minuscules sans accent).
  if (!bv.snosm_statut) {
    const statut = snosmStatutDepuis(v.statut_personne)
    if (statut) bv.snosm_statut = statut
  }
  // Destination / Heure fin de prise en charge : reprises de Track'Alerte (calculées à l'échelle de
  // l'intervention, pas par victime — même valeur sur toutes les victimes d'une fiche à plusieurs
  // victimes, à corriger à la main si elles sont parties vers des endroits différents).
  if (!bv.snosm_destination && v.destination_track_alerte) bv.snosm_destination = v.destination_track_alerte
  if (!bv.snosm_fin_prise_en_charge_le && v.depose_le) bv.snosm_fin_prise_en_charge_le = v.depose_le
  // Adresse / Code postal / Lieu de naissance / Commune : repris de Track'Alerte (par victime, contrairement à destination/dépose ci-dessus).
  if (!bv.snosm_demeurant && v.adresse_track_alerte) bv.snosm_demeurant = v.adresse_track_alerte
  if (!bv.snosm_code_postal && v.code_postal_track_alerte) bv.snosm_code_postal = v.code_postal_track_alerte
  if (!bv.snosm_lieu_naissance && v.lieu_naissance_track_alerte) bv.snosm_lieu_naissance = v.lieu_naissance_track_alerte
  if (!bv.snosm_commune && v.commune_track_alerte) bv.snosm_commune = v.commune_track_alerte
  if (!bv.snosm_profession && v.profession_track_alerte) bv.snosm_profession = v.profession_track_alerte
  // Pays : celui de l'adresse saisi dans Track'Alerte (16/12/2026), ramené au menu SNOSM ; France
  // s'il n'a pas été saisi (immense majorité des cas). Toujours modifiable ensuite via le menu déroulant.
  if (!bv.snosm_pays) bv.snosm_pays = paysSnosmDepuis(v.pays_track_alerte)
  // Sexe : reclassé depuis la valeur brute Track'Alerte ('F'/'M'…) vers 'Femme'/'Homme' (radio SNOSM).
  if (bv.sexe) bv.sexe = sexeDepuis(bv.sexe) ?? bv.sexe
  return bv
}

/** Sans accents/casse — pour comparer un nom Track'Alerte/Track-Alerte (texte libre) à un nom d'annuaire. */
const normaliseNom = (s) =>
  (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()

function brouillonVictimesDepuis(fiche) {
  const bv = {}
  for (const v of fiche.victimes ?? []) bv[v.id] = brouillonUneVictimeDepuis(v)
  return bv
}

/**
 * Corps entier de la fiche d'intervention — les 7 onglets du formulaire
 * IFSM réel (voir les captures fournies) sont les seuls onglets, plus de
 * niveau "Infos/Victimes/SNOSM" séparé : les champs déjà connus via
 * Track'Alerte sont fondus directement dans les groupes SNOSM concernés.
 * Édition en bloc, TOUJOURS active tant que le télégramme officiel n'est
 * pas parti — pas de bouton "Modifier" à chercher, pas de sous-onglet à
 * valider avant de passer au suivant : on ouvre la fiche et on rédige,
 * "Enregistrer" écrit d'un coup les champs d'intervention ET ceux de
 * chaque victime modifiée. L'effectif CRS engagé (répétable) reste éditable
 * indépendamment — chaque ligne s'enregistre elle-même.
 */
export default function FicheSnosm({ fiche, codesRequete, onFicheMaj, sectionNom, onFermer, lectureSeule = false }) {
  const [sousOnglet, setSousOnglet] = useState('general')
  // Onglets déjà consultés — conditionne l'apparition du bouton "Créer le TO" en bas de fiche
  // (décision utilisateur : ne pas pouvoir créer le TO sans être passé par chaque onglet).
  const [ongletsVus, setOngletsVus] = useState(() => new Set(['general']))
  useEffect(() => {
    setOngletsVus((v) => (v.has(sousOnglet) ? v : new Set(v).add(sousOnglet)))
  }, [sousOnglet])
  // Remonte en haut du corps de l'onglet à chaque changement — sans ça, rester scrollé en bas d'un
  // long onglet (ex. Avalanche) et passer au suivant affichait ce dernier déjà défilé, ses premiers
  // champs invisibles (bug remonté par l'utilisateur). C'est `.corps-sous-onglet-snosm` qui défile
  // (overflow-y: auto, voir App.css), pas la fenêtre — `window.scrollTo` n'aurait rien fait ici.
  const corpsOngletRef = useRef(null)
  useEffect(() => {
    corpsOngletRef.current?.scrollTo({ top: 0 })
  }, [sousOnglet])
  // Figée si le TO est parti, ou si la fiche appartient à une autre section que celle du poste
  // connecté (consultation seulement — l'Edge Function grist refuse aussi l'écriture).
  const verrouillee = Boolean(fiche.toEnvoyeLe) || lectureSeule
  const [edition, setEdition] = useState(!verrouillee)
  // Référentiels hélicoptères/activités : Track'Alerte fait foi (voir optionsSnosm.js), plus aucune
  // copie en dur ici — déclaré avant brouillonFiche pour que son préremplissage hélicoptère/PPSM
  // (ci-dessous) puisse s'appuyer dessus dès le premier rendu.
  const [referentiels, setReferentiels] = useState({ helicopteres: [], activites: [] })
  useEffect(() => {
    chargerReferentiels(codesRequete).then(setReferentiels).catch(() => {})
  }, [codesRequete])
  const [brouillonFiche, setBrouillonFiche] = useState(() => (verrouillee ? null : brouillonFicheDepuis(fiche, referentiels)))
  const [brouillonVictimes, setBrouillonVictimes] = useState(() => (verrouillee ? null : brouillonVictimesDepuis(fiche)))
  const [enregistrement, setEnregistrement] = useState(false)
  // Confirmation visuelle après un enregistrement réussi — sans ça, un « Enregistrer » qui n'a
  // rien trouvé à modifier (ex. déjà sauvegardé via la flèche « onglet suivant ») donne
  // l'impression de ne rien faire (bug remonté par l'utilisateur), alors qu'il n'y avait
  // simplement rien de nouveau à écrire. S'efface tout seul après quelques secondes.
  const [confirmationSauvegarde, setConfirmationSauvegarde] = useState(false)
  const [erreur, setErreur] = useState(null)
  const [effectifs, setEffectifs] = useState(fiche.effectifs_engages ?? [])
  // Opération sur plusieurs jours (recherche, 27/11/2026, demande Lannemezan) : qui était engagé
  // quel jour (J, rappelés à J+1, J+2…). DISCRET ET OPTIONNEL : rien ne s'affiche pour un secours
  // tenu sur une seule journée (alerte et clôture le même jour) — le cas de tous les jours — et,
  // sinon, seulement un lien sous le tableau tant qu'on ne l'active pas. Une fois activé, chaque
  // ligne d'effectif porte ses jours (cases à cocher) et le TO regroupe l'effectif par jour.
  const joursOperation = joursEntre(fiche.created_at, fiche.clotureLe)
  const [plusieursJours, setPlusieursJours] = useState(() => (fiche.effectifs_engages ?? []).some((e) => e.jours_engagement))
  const [creationTO, setCreationTO] = useState(false)
  // Tout l'annuaire (toutes sections) — Directeur d'enquête/Rédacteur/Signataire peuvent être n'importe qui, pas seulement la section courante.
  // Dédoublonné sur le libellé (nom + prénom, sans la section) : une même personne peut apparaître
  // plusieurs fois côté annuaire (affectations multiples), mais ne doit être proposée qu'une fois ici.
  // Ceux de la section de l'intervention (sectionNom) sont mis en premier — annuaire et sections
  // Track'Log utilisent des casses/accents différents ("BRIANCON" vs "Briançon"), d'où la comparaison
  // normalisée. Le reste de l'annuaire suit, rien n'est retiré de la liste.
  const [secouristes, setSecouristes] = useState([])
  // Directeur d'enquête/Rédacteur/Signataire : liste distincte de l'effectif CRS engagé ci-dessus —
  // souvent un cadre, pas un secouriste de terrain, donc pas filtrée sur type_personnel (décision
  // utilisateur : proposer tout le personnel de la section en premier, le reste de l'annuaire ensuite).
  const [personnel, setPersonnel] = useState([])
  // id annuaire (uuid, secouriste_id de effectifs_mc) -> "Nom Prenom" — pour afficher le nom complet
  // des puces "Effectif du jour" (effectifs_mc.nom ne porte parfois que le nom de famille).
  const [personnelParId, setPersonnelParId] = useState(new Map())
  // Nom brut (sans grade, tel que connu de Track-Alerte) -> libellé avec grade — pour préfixer
  // automatiquement le grade des secouristes engagés récupérés de Track-Alerte (fiche.team), qui
  // n'arrivent eux qu'en texte brut, sans grade (décision utilisateur, 09/10/2026 : toujours afficher
  // le grade, pas seulement quand on resélectionne depuis le menu déroulant).
  const [secouristesParNom, setSecouristesParNom] = useState(new Map())
  // Section de formation (CNEAS) : bandeau sur la fiche et mention sur le TO.
  const [estFormation, setEstFormation] = useState(false)
  useEffect(() => {
    codesFormation().then((codes) => setEstFormation(codes.has(fiche.squad_code)))
  }, [fiche.squad_code])
  useEffect(() => {
    // Ordre des menus : sections prioritaires d'abord, le reste de l'annuaire ensuite.
    // Centre de formation (CNEAS) : les fiches d'exercice sont remplies par les STAGIAIRES, pas
    // par les formateurs (demande utilisateur, 10/11/2026). Dans l'annuaire, un stagiaire est un
    // secouriste de la section SANS AFFECTATION jusqu'à son affectation fin novembre (convention
    // base matériel : creer_futur_agent / affecter_agent) — proposés en tête, avant le CNEAS.
    const prioritaires = estFormation ? [normaliseNom('SANS AFFECTATION'), normaliseNom(sectionNom)] : [normaliseNom(sectionNom)]
    const rang = (s) => {
      const i = prioritaires.indexOf(normaliseNom(s.section))
      return i === -1 ? prioritaires.length : i
    }
    const trierSectionDabord = (liste) => {
      const vus = new Set()
      const dedoublonnes = liste.filter((s) => (vus.has(s.libelle) ? false : vus.add(s.libelle)))
      // Tri stable : l'ordre alphabétique est conservé à l'intérieur de chaque groupe.
      return [...dedoublonnes].sort((a, b) => rang(a) - rang(b)).map((s) => s.libelle)
    }
    chargerTousSecouristes(codesRequete)
      .then((liste) => {
        setSecouristes(trierSectionDabord(liste))
        setSecouristesParNom(new Map(liste.map((s) => [normaliseNom(s.nom), s.libelle])))
      })
      .catch((e) => console.error('Liste des secouristes (Effectif engagé) :', e))
    chargerToutPersonnel(codesRequete)
      .then((liste) => {
        setPersonnel(trierSectionDabord(liste))
        setPersonnelParId(new Map(liste.map((p) => [p.id, p.libelle])))
      })
      .catch((e) => console.error('Liste du personnel (Avis, Directeur d’enquête) :', e))
  }, [sectionNom, codesRequete, estFormation])
  /** Nom Track-Alerte (brut) -> libellé avec grade s'il est connu de l'annuaire, sinon tel quel. */
  const avecGradeDepuisNom = (nom) => secouristesParNom.get(normaliseNom(nom)) ?? nom
  // Destinations d'évacuation proposées en suggestion (champ Destination, onglet Impliqué) — table
  // Supabase partagée, propre à la section (voir chargerDestinationsEvac, registre.js).
  const [destinationsEvac, setDestinationsEvac] = useState([])
  useEffect(() => {
    chargerDestinationsEvac(fiche.squad_code)
      .then(setDestinationsEvac)
      .catch(() => {})
  }, [fiche.squad_code])
  // Effectif de permanence du poste, le jour de l'intervention (COS, téléphoniste/permanencier…) —
  // pour ajouter rapidement à l'Effectif CRS Engagé sans ressaisir un nom déjà connu.
  const [effectifJour, setEffectifJour] = useState([])
  useEffect(() => {
    effectifsDuJour(fiche.squad_code, fiche.created_at).then(setEffectifJour).catch(() => {})
  }, [fiche.squad_code, fiche.created_at])
  // COS/Téléphoniste du jour côté Grist (poussés par Track'Alerte seulement sur le premier secours
  // clôturé du jour) — déjà sur la fiche si c'est elle la première de la journée, sinon on va les
  // chercher sur la plus ancienne intervention du jour pour cette section.
  const [cosTelephoniste, setCosTelephoniste] = useState({ cos: null, telephoniste: null })
  useEffect(() => {
    if (fiche.cos_du_jour || fiche.telephoniste_du_jour) {
      setCosTelephoniste({ cos: fiche.cos_du_jour, telephoniste: fiche.telephoniste_du_jour })
      return
    }
    chargerCosTelephonisteDuJour(fiche.squad_code, fiche.created_at, codesRequete)
      .then(setCosTelephoniste)
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiche.squad_code, fiche.created_at, fiche.cos_du_jour, fiche.telephoniste_du_jour])
  // Rattrapage : le tout premier rendu calcule brouillonFiche avant que chargerReferentiels() ait pu
  // revenir (referentiels vaut encore {helicopteres: [], activites: []}) — dès que la liste arrive,
  // retente le préremplissage hélicoptère/PPSM une seule fois, sans jamais écraser une valeur déjà saisie.
  useEffect(() => {
    if (referentiels.helicopteres.length === 0) return
    if (!referentiels.helicopteres.includes(fiche.helicopter)) return
    setBrouillonFiche((bf) => {
      if (!bf || bf.snosm_helicopteres) return bf
      const ppsm = bf.snosm_ppsm || ppsmDepuisHelicoptere(fiche.helicopter) || ppsmDepuisSquadCode(fiche.squad_code)
      return { ...bf, snosm_helicopteres: fiche.helicopter, ...(ppsm ? { snosm_ppsm: ppsm } : {}) }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [referentiels])

  function demarrerEdition() {
    setBrouillonFiche(brouillonFicheDepuis(fiche, referentiels))
    setBrouillonVictimes(brouillonVictimesDepuis(fiche))
    setEdition(true)
    setErreur(null)
  }

  function majChampFiche(cle, valeur) {
    setBrouillonFiche((b) => ({ ...b, [cle]: valeur }))
  }

  function majChampVictime(victimeId, cle, valeur) {
    setBrouillonVictimes((b) => {
      const victime = { ...b[victimeId], [cle]: valeur }
      // Témoin/Encadrant : présumé indemne par défaut (rarement blessé), jamais écrasé si déjà renseigné.
      if (cle === 'snosm_statut' && (valeur === 'Témoin' || valeur === 'Encadrant') && !b[victimeId]?.snosm_etat_medical) {
        victime.snosm_etat_medical = 'Indemne'
      }
      return { ...b, [victimeId]: victime }
    })
  }

  // Identifiant de la victime qu'on vient d'ajouter — sert juste à y faire défiler la vue une fois
  // (décision utilisateur : l'affichage restait sur le bouton "+ Ajouter un impliqué", la nouvelle
  // carte apparaissait hors écran sans qu'on la voie).
  const [victimeAjouteeId, setVictimeAjouteeId] = useState(null)
  useEffect(() => {
    if (!victimeAjouteeId) return
    document.getElementById(`carte-victime-${victimeAjouteeId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setVictimeAjouteeId(null)
  }, [victimeAjouteeId])

  /** Ajoute un impliqué saisi à la main (champs vierges) — pas connu de Track-Alerte, ex. un témoin
   * arrivé sur place et jamais remonté par l'appli mobile. Créé tout de suite côté Grist (même
   * logique que + Ajouter un effectif), pas seulement en local le temps d'un futur Enregistrer. */
  /** Retire un impliqué ajouté par erreur (30/12/2026, remonté par une section : impossible
   * jusqu'ici en rédigeant le TO). Ce qui restait à enregistrer part d'abord ; si le TO a déjà
   * été créé, son contenu est remis à jour sans cet impliqué. */
  async function retirerImplique(v) {
    if (!window.confirm(`Retirer l'impliqué(e) ${v.local_id ?? ''} de la fiche ? Il ne figurera plus dans le TO.`)) return
    if (!(await sauvegarderMaintenant())) return
    try {
      await supprimerVictime(v.id, fiche.id, codesRequete)
      const ficheSans = { ...fiche, victimes: (fiche.victimes ?? []).filter((x) => x.id !== v.id) }
      onFicheMaj((f) => ({ ...f, victimes: (f.victimes ?? []).filter((x) => x.id !== v.id) }))
      setBrouillonVictimes((b) => {
        const suite = { ...(b ?? {}) }
        delete suite[v.id]
        return suite
      })
      await resynchroniserTOSiExistant(ficheSans)
      setErreur(null)
    } catch (e) {
      setErreur(e.message)
    }
  }

  async function ajouterImplique() {
    try {
      const id = await ajouterVictime(fiche.id, codesRequete)
      const prochainNumero = 1 + Math.max(0, ...(fiche.victimes ?? []).map((v) => Number(v.local_id) || 0))
      const victimeVide = { id, local_id: prochainNumero }
      onFicheMaj((f) => ({ ...f, victimes: [...(f.victimes ?? []), victimeVide] }))
      setBrouillonVictimes((b) => ({ ...(b ?? {}), [id]: brouillonUneVictimeDepuis(victimeVide) }))
      setVictimeAjouteeId(id)
    } catch (e) {
      setErreur(e.message)
    }
  }

  /** Écrit les champs modifiés (fiche + victimes) et renvoie une fiche à jour — utilisé par
   * "Enregistrer" seul, par la flèche "onglet suivant" (sauvegarde à chaque changement d'onglet,
   * décision utilisateur) et par "Créer le TO" (qui a besoin d'une fiche à jour pour construire le
   * modèle, pas des anciennes valeurs si rien n'avait encore été enregistré). */
  async function sauvegarderBrouillon() {
    // Fiche figée (TOEnvoyeLe) : pas de brouillon à sauvegarder, rien à faire.
    if (!brouillonFiche) return fiche
    const champsFiche = {}
    for (const [cle, valeur] of Object.entries(brouillonFiche)) {
      if (valeur !== (fiche[cle] ?? (typeof valeur === 'boolean' ? false : typeof valeur === 'number' ? 0 : '')))
        champsFiche[cle] = valeur
    }
    if (Object.keys(champsFiche).length > 0) await modifierIntervention(fiche.id, codesRequete, champsFiche)

    const victimesMaj = []
    for (const v of fiche.victimes ?? []) {
      const bv = brouillonVictimes[v.id] ?? {}
      const champsV = {}
      for (const [cle, valeur] of Object.entries(bv)) {
        if (valeur !== (v[cle] ?? (typeof valeur === 'boolean' ? false : typeof valeur === 'number' ? 0 : '')))
          champsV[cle] = valeur
      }
      if (Object.keys(champsV).length > 0) {
        await modifierVictime(v.id, fiche.id, codesRequete, champsV)
        victimesMaj.push({ id: v.id, champsV })
      }
    }

    const ficheAJour = {
      ...fiche,
      ...champsFiche,
      victimes: (fiche.victimes ?? []).map((v) => {
        const maj = victimesMaj.find((m) => m.id === v.id)
        return maj ? { ...v, ...maj.champsV } : v
      }),
    }
    onFicheMaj(() => ficheAJour)
    return ficheAJour
  }

  /** Verrou (409) : la fiche a été figée entre-temps (télégramme officiel envoyé ailleurs) — même
   * traitement partout où une sauvegarde peut échouer pour cette raison. */
  function gererErreurSauvegarde(e) {
    setErreur(e.message)
    if (e.codeErreur === 409) {
      setEdition(false)
      setBrouillonFiche(null)
      setBrouillonVictimes(null)
    }
  }

  /* Enregistrement automatique pendant la saisie (décision de bastguitar le 30/12/2026) : plus de
   * bouton « Enregistrer », les gens ne savaient pas sur quoi cliquer entre Annuler / Enregistrer /
   * Créer le TO. Chaque modification est écrite ~1 s après la dernière frappe ; les écritures passent
   * l'une après l'autre (file d'attente) pour ne jamais se croiser. Fermer la fenêtre (bouton, croix,
   * Échap, clic à côté) écrit aussi ce qui restait en attente. */
  const fileSauvegardeRef = useRef(Promise.resolve(true))
  const minuteurSauvegardeRef = useRef(null)
  const sauvegardeEnAttenteRef = useRef(false)
  const ecrireRef = useRef(null)
  ecrireRef.current = async () => {
    const ficheAJour = await sauvegarderBrouillon()
    await resynchroniserTOSiExistant(ficheAJour)
  }

  /** Écrit tout de suite ce qui est en attente (après les écritures déjà lancées). Renvoie vrai si
   * tout est bien enregistré. */
  function sauvegarderMaintenant() {
    clearTimeout(minuteurSauvegardeRef.current)
    if (!sauvegardeEnAttenteRef.current) return fileSauvegardeRef.current.then((ok) => ok || !sauvegardeEnAttenteRef.current)
    sauvegardeEnAttenteRef.current = false
    setEnregistrement(true)
    fileSauvegardeRef.current = fileSauvegardeRef.current.then(async () => {
      try {
        await ecrireRef.current()
        setErreur(null)
        setConfirmationSauvegarde(true)
        setTimeout(() => setConfirmationSauvegarde(false), 2500)
        return true
      } catch (e) {
        // Réessayé au prochain enregistrement (sauf fiche figée entre-temps : 409).
        if (e.codeErreur !== 409) sauvegardeEnAttenteRef.current = true
        gererErreurSauvegarde(e)
        return false
      } finally {
        setEnregistrement(false)
      }
    })
    return fileSauvegardeRef.current
  }
  const sauvegarderMaintenantRef = useRef(sauvegarderMaintenant)
  sauvegarderMaintenantRef.current = sauvegarderMaintenant

  // Une modification du brouillon (fiche ou victimes) programme une écriture ~1 s plus tard.
  const premierBrouillonRef = useRef(true)
  useEffect(() => {
    if (premierBrouillonRef.current) {
      premierBrouillonRef.current = false
      return
    }
    if (!brouillonFiche) return
    sauvegardeEnAttenteRef.current = true
    clearTimeout(minuteurSauvegardeRef.current)
    minuteurSauvegardeRef.current = setTimeout(() => sauvegarderMaintenantRef.current(), 1000)
  }, [brouillonFiche, brouillonVictimes])

  // Fenêtre refermée par la croix, Échap ou un clic à côté : on écrit ce qui restait en attente.
  useEffect(() => () => {
    if (sauvegardeEnAttenteRef.current) sauvegarderMaintenantRef.current()
  }, [])

  /** Bouton « Fermer » : écrit ce qui reste en attente, puis referme la fenêtre (reste ouverte en
   * cas d'erreur, pour que le message soit vu). */
  async function fermer() {
    if (await sauvegarderMaintenant()) onFermer?.()
  }

  /** Bouton "Suivant" du bas de fiche — sauvegarde ce qui a été saisi sur l'onglet quitté avant de
   * passer au suivant (décision utilisateur), pour ne jamais perdre une saisie en cours de route. */
  async function passerAuSuivant(cleSuivante) {
    if (await sauvegarderMaintenant()) setSousOnglet(cleSuivante)
  }

  /** Reconstruit le modèle du TO depuis la fiche à jour et l'enregistre (snosm_to_texte,
   * snosm_to_cree_le) — partagé entre "Créer le TO" (ci-dessous, qui génère et ouvre le PDF en plus)
   * et la resynchronisation silencieuse après un "Enregistrer"/"Suivant" (voir plus bas) : dans les
   * deux cas, le contenu du TO doit refléter la fiche telle qu'elle vient d'être sauvegardée. */
  async function regenererModeleTO(ficheAJour) {
    // effectifs (état local, tenu à jour par rafraichirEffectifs à chaque ajout/modif/suppression)
    // plutôt que ficheAJour.effectifs_engages, qui peut être périmé ou vide selon la façon dont la
    // fiche a été chargée au départ — sans ça, l'effectif CRS engagé pouvait manquer entièrement du
    // TO généré alors qu'il s'affichait bien dans l'onglet Moyens engagés (bug remonté par l'utilisateur).
    const modele = construireModeleTO({ ...ficheAJour, effectifs_engages: effectifs }, { sectionNom, formation: estFormation })
    const champs = { snosm_to_texte: JSON.stringify(modele), snosm_to_cree_le: new Date().toISOString() }
    await modifierIntervention(fiche.id, codesRequete, champs)
    onFicheMaj((f) => ({ ...f, ...champs }))
    return modele
  }

  /** Si un TO a déjà été créé au moins une fois, le régénère en silence après un simple
   * "Enregistrer"/passage à l'onglet suivant — sans ça, une correction faite APRÈS la création du TO
   * (ex. une date corrigée) n'était reprise que si l'agent repassait explicitement par "Créer le TO"
   * (onglet Avis) : sinon le PDF déjà généré restait avec l'ancienne valeur, source d'erreur silencieuse
   * remontée par l'utilisateur le 25/10/2026. Jamais de PDF régénéré/téléchargé ici, juste le contenu
   * JSON tenu à jour — le PDF à jour n'est (re)téléchargé que si l'agent reclique "Créer le TO". */
  async function resynchroniserTOSiExistant(ficheAJour) {
    if (!fiche.snosm_to_cree_le) return
    await regenererModeleTO(ficheAJour)
  }

  /** Génère le TO à partir des données SNOSM actuelles, l'enregistre et l'ouvre directement dans un
   * nouvel onglet, sans étape d'édition intermédiaire (décision utilisateur — l'aperçu éditable
   * ajoutait un clic superflu pour le cas courant). La fenêtre est ouverte tout de suite, avant
   * l'attente réseau, pour rester dans le geste utilisateur et échapper au blocage de popup. */
  /** "Créer le TO" — enregistre d'abord ce qui a été saisi (comme "Enregistrer"),
   * puis construit le modèle depuis la fiche fraîchement sauvegardée : sans ça, une modification pas
   * encore enregistrée manquerait dans le TO généré. */
  async function validerEtCreerTO() {
    setCreationTO(true)
    setErreur(null)
    const fenetre = window.open('', '_blank')
    try {
      if (!(await sauvegarderMaintenant())) {
        fenetre?.close()
        return
      }
      const ficheAJour = await sauvegarderBrouillon()
      const modele = await regenererModeleTO(ficheAJour)
      const doc = await genererPdfDepuisModele(modele)
      const nom = nomFichierTO(fiche, modele)
      // Métadonnée PDF "Titre" — nomme l'onglet du navigateur d'après le fichier plutôt que l'URL blob illisible.
      doc.setProperties({ title: nom.replace(/\.pdf$/, '') })
      doc.save(nom)
      if (fenetre) fenetre.location.href = doc.output('bloburl')
      // TO créé : la fenêtre de la fiche se referme toute seule (bastguitar, 30/12/2026).
      onFermer?.()
    } catch (e) {
      fenetre?.close()
      gererErreurSauvegarde(e)
    } finally {
      setCreationTO(false)
    }
  }

  async function rafraichirEffectifs() {
    const liste = await listerEffectifsEngages(fiche.id, codesRequete)
    setEffectifs(liste)
  }

  async function ajouterLigneEffectif(role = '', personne = '') {
    try {
      await ajouterEffectifEngage(fiche.id, codesRequete, {
        role,
        personne,
        depassement_horaire: false,
        heure_depassement: null,
        // Opération sur plusieurs jours : une personne ajoutée l'est d'abord pour le jour J.
        ...(plusieursJours ? { jours_engagement: joursOperation[0] } : {}),
      })
      await rafraichirEffectifs()
    } catch (e) {
      setErreur(e.message)
    }
  }

  /**
   * Ajoute une personne de l'effectif du jour — jamais deux fois la même. Le rôle
   * libre de l'effectif du jour (COS, SOM OPJ, PERMANENCIER…) est reclassé dans l'une
   * des 3 valeurs du tableau SNOSM, toujours modifiable ensuite si le classement ne convient pas.
   */
  async function ajouterDepuisEffectifJour(entree) {
    const nomComplet = personnelParId.get(entree.secouriste_id) ?? entree.nom
    if (effectifs.some((e) => e.personne === nomComplet)) return
    await ajouterLigneEffectif(roleSnosmDepuis(entree.role), nomComplet)
  }

  /** Secouristes engagés sur CETTE intervention côté Track-Alerte (fiche.team) — pas de rôle connu,
   * Secouriste par défaut. Le nom brut Track-Alerte n'a jamais de grade : on le résout ici via
   * l'annuaire (voir avecGradeDepuisNom) avant d'enregistrer, pour qu'une ligne ajoutée depuis l'équipe
   * porte toujours le grade comme une ligne choisie à la main dans le menu déroulant. */
  async function ajouterDepuisEquipe(nom) {
    const nomAvecGrade = avecGradeDepuisNom(nom)
    if (effectifs.some((e) => normaliseNom(e.personne) === normaliseNom(nomAvecGrade) || normaliseNom(e.personne) === normaliseNom(nom))) return
    await ajouterLigneEffectif('Secouriste', nomAvecGrade)
  }

  /** Ajoute automatiquement, dès l'ouverture de la fiche, les secouristes engagés connus de
   * Track-Alerte (fiche.team) comme lignes d'effectif — plus besoin de cliquer une bulle une par une
   * (décision utilisateur, 09/10/2026). N'attend que secouristesParNom soit chargé pour que le grade
   * soit résolu dès l'ajout, pas seulement après une resélection manuelle. */
  useEffect(() => {
    if (verrouillee || !fiche.team?.length || secouristesParNom.size === 0) return
    let annule = false
    async function ajouterManquants() {
      const dejaPresents = new Set(effectifs.map((e) => normaliseNom(e.personne)))
      for (const nom of fiche.team) {
        if (annule) return
        const nomAvecGrade = avecGradeDepuisNom(nom)
        if (dejaPresents.has(normaliseNom(nomAvecGrade)) || dejaPresents.has(normaliseNom(nom))) continue
        dejaPresents.add(normaliseNom(nomAvecGrade))
        try {
          await ajouterEffectifEngage(fiche.id, codesRequete, {
            role: 'Secouriste',
            personne: nomAvecGrade,
            depassement_horaire: false,
            heure_depassement: null,
          })
        } catch {
          // Une ligne qui échoue à s'ajouter automatiquement reste ajoutable à la main ensuite.
        }
      }
      if (!annule) await rafraichirEffectifs()
    }
    ajouterManquants()
    return () => {
      annule = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiche.team, fiche.id, codesRequete, secouristesParNom, verrouillee])

  async function majEffectif(id, champs) {
    try {
      await modifierEffectifEngage(id, fiche.id, codesRequete, champs)
      setEffectifs((es) => es.map((e) => (e.id === id ? { ...e, ...champs } : e)))
    } catch (e) {
      setErreur(e.message)
    }
  }

  /** Active la saisie par jour : chacun est d'abord engagé le jour J, il ne reste qu'à cocher les
   * jours de rappel. */
  async function activerPlusieursJours() {
    setPlusieursJours(true)
    for (const e of effectifs) {
      if (!e.jours_engagement) await majEffectif(e.id, { jours_engagement: joursOperation[0] })
    }
  }

  /** Retour au cas ordinaire : les jours sont effacés, le TO redevient une liste simple. */
  async function desactiverPlusieursJours() {
    setPlusieursJours(false)
    for (const e of effectifs) {
      if (e.jours_engagement) await majEffectif(e.id, { jours_engagement: null })
    }
  }

  async function supprimerLigneEffectif(id) {
    try {
      await supprimerEffectifEngage(id, fiche.id, codesRequete)
      setEffectifs((es) => es.filter((e) => e.id !== id))
    } catch (e) {
      setErreur(e.message)
    }
  }

  const indexSousOngletActuel = SOUS_ONGLETS.findIndex((o) => o.cle === sousOnglet)
  const sousOngletSuivant = SOUS_ONGLETS[indexSousOngletActuel + 1]
  const tousOngletsVus = ONGLETS_REQUIS_TO.every((o) => ongletsVus.has(o.cle))
  const dernierOngletRequis = ONGLETS_REQUIS_TO[ONGLETS_REQUIS_TO.length - 1]
  const pretPourTO = tousOngletsVus && sousOnglet === dernierOngletRequis.cle

  return (
    <div className="onglet-snosm-racine">
      {estFormation && (
        <div className="bandeau-formation-snosm" role="note">
          Exercice de formation — fiche fictive, jamais transmise au SNOSM
        </div>
      )}
      {lectureSeule && (
        <div className="bandeau-lecture-seule-snosm" role="note">
          Intervention de {sectionNom} — consultation seulement, modifiable uniquement par sa section
        </div>
      )}
      <div className="entete-snosm">
        <div className="actions-entete-snosm">
          {!edition && !verrouillee && (
            <button type="button" className="bouton-secondaire" onClick={demarrerEdition}>
              Modifier
            </button>
          )}
        </div>
      </div>

      {erreur && <p className="erreur">{erreur}</p>}

      <div className="sous-onglets-snosm">
        {SOUS_ONGLETS.map((o) => (
          <button
            key={o.cle}
            type="button"
            className={sousOnglet === o.cle ? 'onglet-fiche actif' : 'onglet-fiche'}
            onClick={() => setSousOnglet(o.cle)}
          >
            {o.label}
            {o.cle === 'implique' && fiche.victimes?.length > 0 && ` (${fiche.victimes.length})`}
          </button>
        ))}
      </div>

      <div className="corps-sous-onglet-snosm" ref={corpsOngletRef}>
        {sousOnglet === 'general' &&
          (edition ? (
            <BlocChamps groupes={groupesAvecReferentiels(GROUPES_GENERAL, referentiels)} brouillon={brouillonFiche} majChamp={majChampFiche} />
          ) : (
            <LectureGroupes groupes={GROUPES_GENERAL} fiche={fiche} />
          ))}

        {sousOnglet === 'moyens' && (
          <>
            {edition ? (
              <BlocChamps
                groupes={groupesAvecReferentiels(GROUPES_MOYENS_AVANT_EFFECTIF, referentiels)}
                brouillon={brouillonFiche}
                majChamp={majChampFiche}
              />
            ) : (
              <LectureGroupes groupes={GROUPES_MOYENS_AVANT_EFFECTIF} fiche={fiche} />
            )}
            <div className="section-fiche">
              <h4>Effectif CRS engagé</h4>
              {/* Ajoutés automatiquement dans le tableau ci-dessous dès l'ouverture de la fiche (voir
                  l'effet ci-dessus) — ces bulles ne servent plus qu'à réajouter un secouriste retiré
                  par erreur, sans avoir à retaper son nom. */}
              {fiche.team?.length > 0 && (
                <div className="effectif-jour-snosm">
                  <span className="etiquette-effectif-jour-snosm">Secouristes engagés (Track-Alerte) — cliquer pour réajouter si retiré :</span>
                  {fiche.team.map((nom) => (
                    <button
                      type="button"
                      key={nom}
                      className="puce-effectif-jour-snosm"
                      disabled={verrouillee}
                      onClick={() => ajouterDepuisEquipe(nom)}
                    >
                      {nom}
                    </button>
                  ))}
                </div>
              )}
              {effectifJour.length > 0 && (
                <div className="effectif-jour-snosm">
                  <span className="etiquette-effectif-jour-snosm">Effectif du jour — cliquer pour ajouter :</span>
                  {effectifJour.map((e) => (
                    <button
                      type="button"
                      key={e.id}
                      className="puce-effectif-jour-snosm"
                      disabled={verrouillee}
                      onClick={() => ajouterDepuisEffectifJour(e)}
                    >
                      {personnelParId.get(e.secouriste_id) ?? e.nom} <span className="role-effectif-jour-snosm">{e.role}</span>
                    </button>
                  ))}
                </div>
              )}
              {/* COS/Téléphoniste du jour (Grist, poussés par Track'Alerte) — même valeur toute la
                  journée pour cette section, proposée tant qu'elle n'a pas déjà été ajoutée ici. */}
              {(() => {
                const cosDejaAjoute = effectifs.some((e) => e.role === 'COS')
                const telephonisteDejaAjoute = effectifs.some((e) => e.role === 'Téléphoniste')
                const puces = [
                  cosTelephoniste.cos && !cosDejaAjoute ? { role: 'COS', personne: cosTelephoniste.cos } : null,
                  cosTelephoniste.telephoniste && !telephonisteDejaAjoute
                    ? { role: 'Téléphoniste', personne: cosTelephoniste.telephoniste }
                    : null,
                ].filter(Boolean)
                if (puces.length === 0) return null
                return (
                  <div className="effectif-jour-snosm">
                    <span className="etiquette-effectif-jour-snosm">COS/Téléphoniste du jour — cliquer pour ajouter :</span>
                    {puces.map((p) => (
                      <button
                        type="button"
                        key={p.role}
                        className="puce-effectif-jour-snosm"
                        disabled={verrouillee}
                        onClick={() => ajouterLigneEffectif(p.role, p.personne)}
                      >
                        {p.personne} <span className="role-effectif-jour-snosm">{p.role}</span>
                      </button>
                    ))}
                  </div>
                )
              })()}
              <TableauEffectifs
                effectifs={effectifs}
                verrouillee={verrouillee}
                onAjouter={() => ajouterLigneEffectif()}
                onMaj={majEffectif}
                onSupprimer={supprimerLigneEffectif}
                secouristes={secouristes}
                secouristesConnus={(fiche.team?.length ?? 0) > 0 || effectifJour.length > 0}
                joursOperation={joursOperation}
                plusieursJours={plusieursJours}
                onActiverPlusieursJours={activerPlusieursJours}
                onDesactiverPlusieursJours={desactiverPlusieursJours}
              />
            </div>
            {edition ? (
              <BlocChamps groupes={GROUPES_MOYENS_APRES_EFFECTIF} brouillon={brouillonFiche} majChamp={majChampFiche} />
            ) : (
              <LectureGroupes groupes={GROUPES_MOYENS_APRES_EFFECTIF} fiche={fiche} />
            )}
          </>
        )}

        {sousOnglet === 'intervention' &&
          (edition ? <BlocChamps groupes={GROUPES_INTERVENTION} brouillon={brouillonFiche} majChamp={majChampFiche} /> : <LectureGroupes groupes={GROUPES_INTERVENTION} fiche={fiche} />)}

        {sousOnglet === 'renfort' &&
          (edition ? (
            <BlocChamps groupes={GROUPES_RENFORT} brouillon={brouillonFiche} majChamp={majChampFiche} classeGrille="grille-renfort-snosm" />
          ) : (
            <LectureGroupes groupes={GROUPES_RENFORT} fiche={fiche} classeGrille="grille-renfort-snosm" />
          ))}

        {sousOnglet === 'avis' &&
          (edition ? (
            <BlocChamps groupes={groupesAvecAutorites(GROUPES_AVIS, fiche.squad_code)} brouillon={brouillonFiche} majChamp={majChampFiche} secouristes={personnel} />
          ) : (
            <LectureGroupes groupes={GROUPES_AVIS} fiche={fiche} />
          ))}

        {sousOnglet === 'avalanche' && (
          <div className="section-fiche">
            {edition ? (
              // Le formulaire reste visible dès l'ouverture de l'onglet (décision utilisateur,
              // 11/10/2026), mais les champs restent verrouillés (grisés, non interactifs) tant que la
              // bascule "Avalanche" n'est pas activée — remplace l'ancienne case à cocher qui masquait
              // tout le formulaire : on voit maintenant ce qui serait demandé, sans pouvoir le remplir
              // par erreur sur une intervention sans avalanche.
              <>
                <label className="bascule-avalanche-snosm">
                  <input
                    type="checkbox"
                    checked={Boolean(brouillonFiche.snosm_avalanche)}
                    onChange={(e) => majChampFiche('snosm_avalanche', e.target.checked)}
                  />
                  <span className="bascule-avalanche-snosm-piste" aria-hidden="true" />
                  <span className="bascule-avalanche-snosm-texte">Avalanche</span>
                </label>
                <div
                  className={`champs-avalanche-snosm${brouillonFiche.snosm_avalanche ? '' : ' champs-avalanche-snosm-verrouilles'}`}
                  aria-disabled={!brouillonFiche.snosm_avalanche}
                >
                  <div className="grille-details-fiche" style={{ marginTop: 10 }}>
                    {CHAMPS_AVALANCHE_NIVEAU_TYPE.map((c) => (
                      <ChampSnosm key={c.cle} description={c} valeur={brouillonFiche[c.cle]} onChange={(v) => majChampFiche(c.cle, v)} />
                    ))}
                  </div>
                  <div className="schemas-avalanche-cote-a-cote">
                    <SchemaAvalanche valeurs={brouillonFiche} onChange={majChampFiche} />
                    <div className="schemas-avalanche-colonne">
                      <ChampSnosm
                        description={CHAMP_ORIENTATION_AVALANCHE}
                        valeur={brouillonFiche.snosm_avalanche_orientation}
                        onChange={(v) => majChampFiche('snosm_avalanche_orientation', v)}
                      />
                      <ChampSnosm
                        description={CHAMP_TAILLE_AVALANCHE}
                        valeur={brouillonFiche.snosm_avalanche_taille}
                        onChange={(v) => majChampFiche('snosm_avalanche_taille', v)}
                      />
                    </div>
                  </div>
                  <div className="grille-details-fiche" style={{ marginTop: 10 }}>
                    {CHAMPS_AVALANCHE_HORAIRES.map((c) => (
                      <ChampSnosm key={c.cle} description={c} valeur={brouillonFiche[c.cle]} onChange={(v) => majChampFiche(c.cle, v)} />
                    ))}
                  </div>
                  <div className="grille-details-fiche" style={{ marginTop: 10 }}>
                    {CHAMPS_AVALANCHE_BILAN.map((c) => (
                      <ChampSnosm key={c.cle} description={c} valeur={brouillonFiche[c.cle]} onChange={(v) => majChampFiche(c.cle, v)} />
                    ))}
                  </div>
                </div>
              </>
            ) : fiche.snosm_avalanche ? (
              <>
                <SchemaAvalanche valeurs={fiche} onChange={() => {}} lecture />
                <div className="grille-details-fiche">
                  <ChampsLecture champs={CHAMPS_AVALANCHE_EVENEMENT} source={fiche} />
                </div>
              </>
            ) : (
              <p className="aide">Pas d’avalanche renseignée pour cette intervention.</p>
            )}
          </div>
        )}

        {sousOnglet === 'implique' && (
          <>
            {edition && !verrouillee && (
              <button type="button" className="bouton-secondaire" onClick={ajouterImplique} style={{ marginBottom: 12 }}>
                + Ajouter un impliqué
              </button>
            )}
            {(fiche.victimes ?? []).length === 0 && <p className="aide">Aucune victime enregistrée.</p>}
            {(fiche.victimes ?? []).map((v) => {
              const avalancheVictime = edition
                ? brouillonFiche.snosm_avalanche || brouillonVictimes[v.id]?.snosm_victime_avalanche
                : fiche.snosm_avalanche || v.snosm_victime_avalanche
              return (
                <div className="carte-victime" key={v.id} id={`carte-victime-${v.id}`}>
                  <div className="entete-carte-victime">
                    <IconePersonneVictime />
                    <strong>Impliqué(e) {v.local_id ?? ''}</strong>
                    {edition && (
                      <button
                        type="button"
                        className="bouton-retirer-implique"
                        onClick={() => retirerImplique(v)}
                        title="Retirer cet impliqué ajouté par erreur"
                      >
                        Retirer
                      </button>
                    )}
                  </div>
                  {edition ? (
                    <>
                      <div className="ligne-statut-avalanche-snosm">
                        <ChampSnosm
                          description={CHAMP_STATUT_IMPLIQUE}
                          valeur={brouillonVictimes[v.id]?.snosm_statut}
                          onChange={(val) => majChampVictime(v.id, 'snosm_statut', val)}
                          idPrefix={v.id}
                        />
                        <ChampSnosm
                          description={CHAMP_VICTIME_AVALANCHE}
                          valeur={brouillonVictimes[v.id]?.snosm_victime_avalanche}
                          onChange={(val) => majChampVictime(v.id, 'snosm_victime_avalanche', val)}
                          idPrefix={v.id}
                        />
                      </div>
                      {GROUPES_IMPLIQUE.map((groupe, i) => (
                        <div className="grille-details-fiche" style={{ marginTop: i === 0 ? 8 : 10 }} key={i}>
                          {groupe.map((c) => (
                            <ChampSnosm
                              key={c.cle}
                              description={c}
                              valeur={brouillonVictimes[v.id]?.[c.cle]}
                              onChange={(val) => majChampVictime(v.id, c.cle, val)}
                              valeurLiee={c.champLie ? brouillonVictimes[v.id]?.[c.champLie] : undefined}
                              onChangeLiee={c.champLie ? (val) => majChampVictime(v.id, c.champLie, val) : undefined}
                              brouillon={brouillonVictimes[v.id]}
                              idPrefix={v.id}
                              destinations={destinationsEvac}
                            />
                          ))}
                        </div>
                      ))}
                      {avalancheVictime && (
                        <>
                          <h4 style={{ marginTop: 12 }}>Avalanche — cette victime</h4>
                          <div className="grille-details-fiche">
                            {CHAMPS_AVALANCHE_VICTIME.map((c) => (
                              <ChampSnosm
                                key={c.cle}
                                description={c}
                                valeur={brouillonVictimes[v.id]?.[c.cle]}
                                onChange={(val) => majChampVictime(v.id, c.cle, val)}
                                brouillon={brouillonVictimes[v.id]}
                                idPrefix={v.id}
                              />
                            ))}
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="ligne-statut-avalanche-snosm">
                        <Detail label="Statut">{v.snosm_statut || '—'}</Detail>
                        <Detail label="Victime avalanche">{v.snosm_victime_avalanche ? 'Oui' : 'Non'}</Detail>
                      </div>
                      {GROUPES_IMPLIQUE.map((groupe, i) => (
                        <div className="grille-details-fiche" style={{ marginTop: i === 0 ? 8 : 10 }} key={i}>
                          <ChampsLecture champs={groupe} source={v} />
                        </div>
                      ))}
                      {avalancheVictime && (
                        <div className="grille-details-fiche">
                          <ChampsLecture champs={CHAMPS_AVALANCHE_VICTIME} source={v} />
                        </div>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </>
        )}

        {sousOngletSuivant && (
          <div className="barre-onglet-suivant-snosm">
            <button
              type="button"
              className="bouton-onglet-suivant-snosm"
              onClick={() => passerAuSuivant(sousOngletSuivant.cle)}
              disabled={enregistrement}
              title={`Onglet suivant : ${sousOngletSuivant.label}`}
              aria-label={`Onglet suivant : ${sousOngletSuivant.label}`}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        )}
      </div>

      <div className="actions-edition-fiche">
        {edition && enregistrement && <span className="confirmation-sauvegarde-snosm">Enregistrement…</span>}
        {edition && !enregistrement && confirmationSauvegarde && <span className="confirmation-sauvegarde-snosm">Enregistré ✓</span>}
        {/* Plus de bouton « Enregistrer » : la fiche s'enregistre toute seule pendant la saisie. */}
        <button type="button" className="bouton-secondaire" onClick={fermer} disabled={creationTO}>
          Fermer
        </button>
        {/* Pas en lecture seule (autre section, compte direction) : « Créer le TO » enregistre le
            modèle dans la fiche, le serveur le refuserait. Le TO reste téléchargeable depuis le Registre. */}
        {pretPourTO && !lectureSeule && (
          <button type="button" className="bouton-principal" onClick={validerEtCreerTO} disabled={creationTO}>
            {creationTO ? '…' : 'Créer le TO'}
          </button>
        )}
      </div>


    </div>
  )
}

/** Toujours affiché, même vide (« — ») — un onglet pas encore rempli doit montrer ses champs, pas disparaître. */
function ChampsLecture({ champs, source }) {
  return champs
    .filter((c) => !c.visibleSi || c.visibleSi(source))
    .map((c) => {
    const valeur = source[c.cle]
    // "[]" : jsonb vide côté Track'Alerte, sérialisé en texte tel quel par Grist — pas une vraie valeur.
    const vide = valeur == null || valeur === '' || valeur === '[]'
    // Précision d'un « Autre » : affichée seulement si un choix « autre » est encore sélectionné.
    const precisionOuverte = c.type === 'radio-texte' ? !c.precisionsLie || Boolean(c.precisionsLie[valeur]) : contientAutre(valeur)
    const valeurLiee = c.champLie && precisionOuverte ? source[c.champLie] : null
    return (
      <Detail key={c.cle} label={c.label}>
        {c.type === 'checkbox' ? (valeur ? 'Oui' : 'Non') : vide ? '—' : String(valeur)}
        {valeurLiee ? ` (${valeurLiee})` : ''}
      </Detail>
    )
  })
}

function LectureGroupes({ groupes, fiche, classeGrille = '' }) {
  return groupes.map((groupe, i) => (
    <div className="section-fiche" key={groupe.titre || i}>
      {groupe.titre && <h4>{groupe.titre}</h4>}
      <div className={`grille-details-fiche${classeGrille ? ' ' + classeGrille : ''}`}>
        <ChampsLecture champs={groupe.champs} source={fiche} />
      </div>
    </div>
  ))
}

function Detail({ label, children }) {
  return (
    <div className="detail-fiche">
      <span className="etiquette-detail-fiche">{label}</span>
      <span>{children}</span>
    </div>
  )
}

function TableauEffectifs({
  effectifs,
  verrouillee,
  onAjouter,
  onMaj,
  onSupprimer,
  secouristes,
  secouristesConnus,
  joursOperation,
  plusieursJours,
  onActiverPlusieursJours,
  onDesactiverPlusieursJours,
}) {
  // Jours proposés : ceux de l'opération (alerte → clôture), plus tout jour déjà coché qui en
  // sortirait (date de clôture corrigée depuis), pour ne jamais masquer une saisie existante.
  const joursAffiches = plusieursJours
    ? [...new Set([...joursOperation, ...effectifs.flatMap((e) => listeJours(e.jours_engagement))])].sort()
    : null
  return (
    <div className="tableau-effectifs-snosm">
      {/* Masqué quand des secouristes Track'Alerte/effectif du jour sont déjà proposés juste au-dessus
          (boutons à cliquer pour les ajouter) — « aucun effectif » y serait trompeur : quelqu'un est
          bien connu sur cette intervention, juste pas encore ajouté comme ligne d'effectif ici. */}
      {effectifs.length === 0 && !secouristesConnus && <p className="aide">Aucun effectif renseigné.</p>}
      {plusieursJours && (
        <p className="aide">Opération sur plusieurs jours : cochez pour chacun les jours où il était engagé. Le TO regroupera l’effectif par jour.</p>
      )}
      {effectifs.map((e) => (
        <LigneEffectif
          key={e.id}
          effectif={e}
          verrouillee={verrouillee}
          onMaj={onMaj}
          onSupprimer={onSupprimer}
          secouristes={secouristes}
          joursAffiches={joursAffiches}
        />
      ))}
      {!verrouillee && (
        <button type="button" className="bouton-secondaire" onClick={onAjouter}>
          + Ajouter un effectif
        </button>
      )}
      {/* Seulement si l'opération s'étale sur plusieurs jours — jamais pour un secours de la journée. */}
      {!verrouillee && joursOperation.length > 1 && (
        <button
          type="button"
          className="lien-plusieurs-jours-snosm"
          onClick={plusieursJours ? onDesactiverPlusieursJours : onActiverPlusieursJours}
        >
          {plusieursJours ? 'Revenir à un effectif unique (sans jours)' : 'Opération sur plusieurs jours ? Préciser les jours d’engagement'}
        </button>
      )}
    </div>
  )
}

/** « 2026-11-14,2026-11-15 » → ['2026-11-14', '2026-11-15'] (vide ou null → []). */
function listeJours(texte) {
  return String(texte ?? '')
    .split(',')
    .map((j) => j.trim())
    .filter(Boolean)
}

const pad2 = (n) => String(n).padStart(2, '0')
const jourLocal = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

/** Jours calendaires de l'alerte à la clôture (ou à aujourd'hui), au plus 15. */
function joursEntre(debutIso, finIso) {
  if (!debutIso) return []
  const d = new Date(debutIso)
  d.setHours(0, 0, 0, 0)
  const fin = new Date(finIso ?? Date.now())
  fin.setHours(0, 0, 0, 0)
  const jours = []
  while (d <= fin && jours.length < 15) {
    jours.push(jourLocal(d))
    d.setDate(d.getDate() + 1)
  }
  return jours
}

/**
 * Ordre Personne (avec suggestions au fil de la saisie, tout l'annuaire) puis Rôle
 * (3 valeurs fixes, jamais de texte libre) — décision utilisateur, dans cet ordre-là
 * précisément. Dépassement horaire déplie une heure de fin quand coché.
 */
function LigneEffectif({ effectif, verrouillee, onMaj, onSupprimer, secouristes, joursAffiches = null }) {
  const joursCoches = listeJours(effectif.jours_engagement)
  const basculerJour = (jour) => {
    const nouveaux = joursCoches.includes(jour) ? joursCoches.filter((j) => j !== jour) : [...joursCoches, jour].sort()
    onMaj(effectif.id, { jours_engagement: nouveaux.join(',') || null })
  }
  const [personne, setPersonne] = useState(effectif.personne ?? '')
  const [ouvert, setOuvert] = useState(false)
  // Le clic sur une suggestion (onMouseDown) enregistre déjà la valeur choisie ; sans
  // ce drapeau, le blur qui suit immédiatement après relirait "personne" tel qu'il
  // était avant le clic (fermeture de closure figée sur l'ancien rendu) et écraserait
  // la sélection avec le texte tapé juste avant — une vraie régression déjà observée.
  const selectionViaSuggestionRef = useRef(false)
  const ancreRef = useRef(null)
  const filtre = personne.trim().toLowerCase()
  const suggestions = (filtre ? (secouristes ?? []).filter((s) => s.toLowerCase().includes(filtre)) : secouristes ?? []).slice(0, 8)

  return (
    <div className="ligne-effectif-snosm">
      <div className="champ-personne-effectif-snosm" ref={ancreRef}>
        <input
          type="text"
          placeholder="Personne"
          value={personne}
          disabled={verrouillee}
          autoComplete="off"
          onChange={(e) => {
            setPersonne(e.target.value)
            setOuvert(true)
          }}
          onFocus={() => setOuvert(true)}
          onBlur={() => {
            setTimeout(() => setOuvert(false), 150)
            if (selectionViaSuggestionRef.current) {
              selectionViaSuggestionRef.current = false
              return
            }
            if (personne !== effectif.personne) onMaj(effectif.id, { personne })
          }}
        />
        <MenuFlottant ancreRef={ancreRef} ouvert={ouvert && suggestions.length > 0}>
          {suggestions.map((s) => (
            <li key={s}>
              <button
                type="button"
                onMouseDown={() => {
                  selectionViaSuggestionRef.current = true
                  setPersonne(s)
                  onMaj(effectif.id, { personne: s })
                }}
              >
                {s}
              </button>
            </li>
          ))}
        </MenuFlottant>
      </div>
      <select value={effectif.role ?? ''} disabled={verrouillee} onChange={(e) => onMaj(effectif.id, { role: e.target.value })}>
        <option value="">Rôle —</option>
        {OPTIONS_ROLE_EFFECTIF.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      <div className="depassement-effectif-snosm">
        <label className="champ-checkbox-snosm">
          <input
            type="checkbox"
            checked={Boolean(effectif.depassement_horaire)}
            disabled={verrouillee}
            onChange={(e) => {
              const coche = e.target.checked
              // Précoche la date du jour (modifiable) pour qu'il n'y ait plus que l'heure à ajuster.
              const heure_depassement = coche ? (effectif.heure_depassement ?? new Date().toISOString()) : null
              onMaj(effectif.id, { depassement_horaire: coche, heure_depassement })
            }}
          />
          Dépassement horaire
        </label>
        {effectif.depassement_horaire && (
          <ChampDateTime
            label="Heure de fin de service"
            valeur={effectif.heure_depassement}
            onChange={(v) => onMaj(effectif.id, { heure_depassement: v })}
            disabled={verrouillee}
          />
        )}
      </div>
      {!verrouillee && (
        <button type="button" className="fermer-modale" onClick={() => onSupprimer(effectif.id)} aria-label="Supprimer cet effectif">
          ×
        </button>
      )}
      {joursAffiches && (
        <div className="jours-effectif-snosm">
          <span className="etiquette-jours-effectif-snosm">Engagé le :</span>
          {joursAffiches.map((jour) => (
            <label key={jour} className="champ-checkbox-snosm">
              <input type="checkbox" checked={joursCoches.includes(jour)} disabled={verrouillee} onChange={() => basculerJour(jour)} />
              {jour.slice(8, 10)}/{jour.slice(5, 7)}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}
