import { jsPDF } from 'jspdf'
import logoCrsUrl from '../assets/logo-crs.png'
import { departementDeSection, groupeDe } from './sections'
import { gpsDecimal } from './gps'
import {
  remplacerAutre,
  OPTIONS_ETAT_MEDICAL,
  snosmOrigineDepuis,
  snosmTypeOperationDepuis,
  ppsmDepuisHelicoptere,
  ppsmDepuisSquadCode,
  autoritesAviseesDefaut,
  snosmStatutDepuis,
  sexeDepuis,
  paysSnosmDepuis,
  libelleOrigineAlerte,
} from './optionsSnosm'

/**
 * Génère le « TO » (télégramme officiel, IFSM — Intervention des Formations
 * Spécialisées Montagne) d'une intervention. Deux étapes distinctes :
 *   1. construireModeleTO(fiche, options) — données pures, lues sur les
 *      champs SNOSM réels (formulaire aujourd'hui complet — ce fichier
 *      datait d'avant sa construction, beaucoup de champs restaient
 *      volontairement vides).
 *   2. genererPdfDepuisModele(modele) — construit le PDF à partir de ce
 *      modèle.
 *
 * Le modèle validé (JSON) est sauvegardé sur la fiche (snosm_to_texte,
 * snosm_to_cree_le) — pour re-télécharger exactement le même PDF plus tard
 * (bouton Registre) sans repasser par une régénération. La fiche SNOSM reste
 * modifiable après validation du TO : la vraie synchronisation vers la base
 * SNOSM (Chamonix) se fait plusieurs jours après, on peut donc régénérer un
 * TO à jour entre-temps — pas de verrou associé à snosm_to_cree_le.
 *
 * Mise en page volontairement dense (espacements/tailles de police réduits,
 * champs courts groupés par 2 ou 3 sur une ligne) pour tenir sur un recto —
 * atteint pour une intervention à une victime avec un texte de circonstances
 * courant ; plusieurs victimes ou un texte long font toujours déborder sur
 * une page suivante (mise en page inchangée pour ces cas-là, rien n'est
 * jamais tronqué).
 */

const NOIR = [23, 23, 28]
const GRIS = [110, 110, 118]
const GRIS_CLAIR = [225, 226, 230]
const ROUGE_CRS = [182, 36, 44]
const MARGE = 14

// Zone/région et préfectures — dérivées à partir de ce que l'utilisateur a
// confirmé sur UN exemplaire réel (Alpes/Albertville). Le cas Pyrénées n'a
// pas encore été vérifié sur un vrai document : laissé à compléter plutôt
// que deviné.
const REGION_PAR_GROUPE = {
  CRS38: 'ALPES',
  CRS05: 'ALPES',
  CRS73: 'ALPES',
  CRS06: 'ALPES',
  CRS65: 'PYRÉNÉES',
  CRS66: 'PYRÉNÉES',
}
const ZONE_PAR_REGION = {
  ALPES: 'DIRECTION ZONALE CRS SUD-EST',
}
const PREFECTURE_PAR_DEPARTEMENT = {
  '04': 'ALPES-DE-HAUTE-PROVENCE',
  '05': 'HAUTES-ALPES',
  '06': 'ALPES-MARITIMES',
  '26': 'DRÔME',
  '38': 'ISÈRE',
  '73': 'SAVOIE',
  '74': 'HAUTE-SAVOIE',
  '09': 'ARIÈGE',
  '31': 'HAUTE-GARONNE',
  '64': 'PYRÉNÉES-ATLANTIQUES',
  '65': 'HAUTES-PYRÉNÉES',
  '66': 'PYRÉNÉES-ORIENTALES',
}

function chargerImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = url
  })
}

/*
 * Poids du TO (signalé par Albertville le 06/12/2026 : ~8 000 Ko, trop lourd
 * pour le Rescom, qui l'envoie alors en lien que la préfecture n'arrive pas à
 * ouvrir). Cause : le logo (1227 × 1710 px, RGBA) était intégré tel quel et
 * sans compression, soit ~8,4 Mo de pixels bruts pour 16 × 21 mm à l'écran.
 * Il est maintenant réduit à HAUTEUR_LOGO_PX (≈ 360 dpi à sa taille
 * d'affichage, toujours net à l'impression), intégré une seule fois (alias
 * ALIAS_LOGO, réutilisé par l'en-tête des pages suivantes) et compressé
 * (COMPRESSION_LOGO), le reste du PDF aussi (`compress: true`).
 */
const HAUTEUR_LOGO_PX = 300
const ALIAS_LOGO = 'logo-crs'
const COMPRESSION_LOGO = 'FAST'

function reduireImage(img) {
  const hauteur = Math.min(HAUTEUR_LOGO_PX, img.naturalHeight)
  const largeur = Math.round((img.naturalWidth * hauteur) / img.naturalHeight)
  const toile = document.createElement('canvas')
  toile.width = largeur
  toile.height = hauteur
  toile.getContext('2d').drawImage(img, 0, 0, largeur, hauteur)
  return toile
}

const formatDateHeureTO = (iso) => {
  if (!iso) return null
  const d = new Date(iso)
  const jour = String(d.getDate()).padStart(2, '0')
  const mois = String(d.getMonth() + 1).padStart(2, '0')
  const heure = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `Le ${jour}/${mois}/${d.getFullYear()} à ${heure}:${min}`
}

/** « 15/09/2026 21:45 » — date + heure de fin de service d'un dépassement horaire (décision utilisateur : la date seule ne suffit pas, un dépassement peut se terminer après minuit). */
const formatDateHeureFinService = (iso) => {
  if (!iso) return null
  const d = new Date(iso)
  const jour = String(d.getDate()).padStart(2, '0')
  const mois = String(d.getMonth() + 1).padStart(2, '0')
  const heure = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${jour}/${mois}/${d.getFullYear()} ${heure}:${min}`
}

/**
 * Ligne « Effectif CRS engagé » du TO. Rôle entre parenthèses après le nom (ex. « CDT DUPONT Jean
 * (Secouriste) ») — le nom porte déjà son grade (voir avecGradeDepuisNom, FicheSnosm.jsx).
 * Dépassement horaire (date + heure de fin de service) ajouté à la suite SEULEMENT pour les unités
 * Pyrénées (CRS65/CRS66) — décision utilisateur, 09/10/2026 : cette mention ne concerne pas les
 * unités Alpes.
 *
 * Opération sur plusieurs jours (27/11/2026, demande Lannemezan) : si des jours d'engagement sont
 * renseignés (FicheSnosm, lien « Opération sur plusieurs jours ? »), l'effectif est regroupé par
 * jour, une ligne par jour : « Le 14/11 : A (COS) - B (Secouriste) ». Une personne sans jour coché
 * compte pour le premier jour. Sans aucun jour renseigné (le cas ordinaire), liste simple comme avant.
 */
function texteEffectifEngage(effectifs, region) {
  const libelle = (e) => {
    let texte = e.role ? `${e.personne} (${e.role})` : e.personne
    if (region === 'PYRÉNÉES' && e.depassement_horaire) {
      const dateHeure = formatDateHeureFinService(e.heure_depassement)
      texte += dateHeure ? ` (Fin de service : ${dateHeure})` : ' (Fin de service)'
    }
    return texte
  }
  const personnes = effectifs.filter((e) => e.personne)
  const joursDe = (e) => String(e.jours_engagement ?? '').split(',').map((j) => j.trim()).filter(Boolean)
  const tousLesJours = [...new Set(personnes.flatMap(joursDe))].sort()
  if (tousLesJours.length === 0) return personnes.map(libelle).join(' - ') || null

  return tousLesJours
    .map((jour, i) => {
      const du = personnes.filter((e) => joursDe(e).includes(jour) || (i === 0 && joursDe(e).length === 0))
      return du.length ? `Le ${jour.slice(8, 10)}/${jour.slice(5, 7)} : ${du.map(libelle).join(' - ')}` : null
    })
    .filter(Boolean)
    .join('\n')
}

/** 1ère lettre en majuscule, le reste en minuscule — même convention que le reste du TO (nationalité,
 * blessures…), décision utilisateur. */
function premiereMajusculeSeule(texte) {
  if (!texte) return texte
  return texte.charAt(0).toUpperCase() + texte.slice(1).toLowerCase()
}

/** « Village - 38380 » -> « 38380 Village », convention des télégrammes officiels. */
function formatCommuneTO(com) {
  if (!com) return null
  const m = com.match(/^(.*?)\s*-\s*(\d{5})\s*$/)
  if (!m) return premiereMajusculeSeule(com)
  return `${m[2]} ${premiereMajusculeSeule(m[1])}`
}

function departementNom(fiche) {
  if (!fiche.county) return ''
  return PREFECTURE_PAR_DEPARTEMENT[fiche.county] ?? fiche.county
}

// Nom du poste de prise d'alerte, pour les sections qui en comptent plusieurs (voir GROUPES,
// src/lib/sections.js) — ajouté après le département sur le TO (décision utilisateur, 09/10/2026,
// ex. « IFSM SAVOIE MODANE 756 »). Les sections à poste unique (CRS05…) n'ont pas besoin d'entrée ici.
// Comme pour Albertville ou Grenoble, la section mère (CRS06 = Nice) n'a pas de poste ajouté ;
// Saint-Martin-Vésubie est CRS06V (même correspondance que PPSM_PAR_SQUAD_CODE, optionsSnosm.js).
// CRS06S : volontairement sans nom de poste pour le moment (décision utilisateur, 22/11/2026).
const NOM_POSTE_PAR_SQUAD_CODE = {
  CRS38H: 'HUEZ',
  CRS73M: 'MODANE',
  CRS73C: 'COURCHEVEL',
  CRS06V: 'SAINT-MARTIN-VÉSUBIE',
  CRS65G: 'GAVARNIE',
  CRS65L: 'LUCHON',
  CRS65S: 'SAINT-LARY-SOULAN',
  CRS66B: 'BOLQUÈRE',
}

/** « IFSM <Département> [<Poste>] <n°> » — département en toutes lettres majuscules (plus le code à 2
 * chiffres), poste de prise d'alerte ajouté pour les sections qui en ont plusieurs (décision
 * utilisateur, 09/10/2026). Utilisé à la fois pour le n° affiché en en-tête du document et comme base
 * du nom de fichier téléchargé (voir nomFichierIfsm, qui y ajoute juste le nom de la victime). */
function identifiantIfsm(fiche) {
  // Département de la section qui a fait le secours (voir departementDeSection, sections.js) ;
  // section inconnue : département du lieu de l'intervention, comme avant.
  const codeDepartement = departementDeSection(fiche.squad_code) ?? fiche.county
  const departement = departementNom({ county: codeDepartement })
  const poste = NOM_POSTE_PAR_SQUAD_CODE[fiche.squad_code] ?? ''
  return ['IFSM', departement, poste, fiche.local_id ?? ''].filter(Boolean).join(' ')
}

/** « IFSM <Département> [<Poste>] <n°> <Nom de la victime principale> » — nom du fichier téléchargé. */
function nomFichierIfsm(fiche, premiereVictimeNom) {
  return [identifiantIfsm(fiche), premiereVictimeNom || ''].filter(Boolean).join(' ')
}

// Emoji (drapeaux compris) retirés avant affichage sur le TO — jsPDF ne les rend pas (case vide ou
// glyphe manquant). Tout code point au-delà de 0x2000 est un emoji/symbole dans ce contexte (les
// caractères accentués français utiles restent tous en-dessous, y compris Latin Extended-A/B).
function retirerEmoji(texte) {
  return Array.from(String(texte ?? ''))
    .filter((car) => car.codePointAt(0) < 0x2000)
    .join('')
    .trim()
}

// Ponctuation typographique utilisée volontairement dans ce fichier (tiret cadratin entre
// localisation/type de blessure, par ex.) — gardée en plus de la plage Latin de base ci-dessous.
const PONCTUATION_AUTORISEE = new Set(['—', '–', '’', '‘', '“', '”', '…'])

/**
 * Dernier filet avant impression jsPDF : retire tout caractère que la police par défaut
 * (WinAnsiEncoding) ne sait pas dessiner — emoji en tête — quelle que soit l'origine du texte
 * (saisie directe, ou un TO déjà validé et sauvegardé AVANT ce filet, voir snosm_to_texte). Sans
 * ça, jsPDF n'affiche ni case vide ni erreur : il dessine des caractères illisibles à la place
 * (bug remonté par l'utilisateur sur le champ Nationalité). Latin-1 Supplément + Latin Extended-A
 * (0x017F) couvrent tous les caractères accentués français utiles.
 */
export function texteImprimable(valeur) {
  if (valeur == null) return valeur
  const nettoye = Array.from(String(valeur))
    .filter((car) => car.codePointAt(0) <= 0x017f || PONCTUATION_AUTORISEE.has(car))
    .join('')
    .trim()
  return nettoye || null
}

// Vocabulaire du menu déroulant Pays de l'onglet Impliqué (voir OPTIONS_PAYS, optionsSnosm.js) ->
// nationalité (adjectif). Couvre les nationalités les plus fréquentes en intervention ; ce qui n'y
// figure pas (ou est déjà un adjectif, ex. valeur déjà corrigée à la main) est renvoyé tel quel,
// juste nettoyé de tout emoji.
const NATIONALITE_PAR_PAYS = {
  FRANCE: 'Française',
  ALLEMAGNE: 'Allemande',
  ITALIE: 'Italienne',
  ESPAGNE: 'Espagnole',
  SUISSE: 'Suisse',
  BELGIQUE: 'Belge',
  'PAYS-BAS': 'Néerlandaise',
  PORTUGAL: 'Portugaise',
  AUTRICHE: 'Autrichienne',
  POLOGNE: 'Polonaise',
  'ROYAUME-UNI': 'Britannique',
  'ETATS-UNIS': 'Américaine',
  CANADA: 'Canadienne',
  IRLANDE: 'Irlandaise',
  RUSSIE: 'Russe',
}

/** null si 0 (le champ disparaît alors de la mise en page), sinon le nombre en texte. */
function nombreSi(n) {
  return n > 0 ? String(n) : null
}

/** Libellé du Bilan de l'opération pour chaque état médical SNOSM (même ordre que la liste du SNOSM). */
const LIBELLES_BILAN = {
  'Décédé traumatique': 'Décédé(s) traumatique(s)',
  'Décédé non traumatique': 'Décédé(s) non traumatique(s)',
  Blessé: 'Blessé(s)',
  Disparu: 'Disparu(s)',
  Malade: 'Malade(s)',
  Indemne: 'Indemne(s)',
}

/** Bilan de l'opération (décision utilisateur, 02/12/2026) : un compte par état médical SNOSM des
 * victimes, seulement ceux à 1 ou plus — [libellé, nombre]. Calculé depuis les victimes du modèle, si
 * bien que les TO validés avant (JSON figé, ancien bilan Assistés/Blessés/Décédés, sans les malades)
 * l'affichent aussi. */
function lignesBilan(victimesModele) {
  return OPTIONS_ETAT_MEDICAL.map((etat) => [
    `${LIBELLES_BILAN[etat] || etat} : `,
    nombreSi((victimesModele || []).filter((v) => v.etatMedical === etat).length),
  ]).filter(([, n]) => n)
}

/** Nationalité affichée sur le TO par le pays (« française », pas « France ») — voir le mot de l'utilisateur en tête de fichier. */
function nationaliteDepuisPays(brut) {
  const nettoye = retirerEmoji(brut)
  if (!nettoye) return null
  const cle = nettoye
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
  return NATIONALITE_PAR_PAYS[cle] ?? nettoye
}

/**
 * Modèle éditable du TO — fonction pure, pas de PDF ici. Chaque champ vient
 * maintenant du vrai formulaire SNOSM (voir FicheSnosm.jsx) plutôt que d'un
 * champ vide comme dans la première version de ce générateur.
 */
/**
 * Fiche complétée des préremplissages de la fiche SNOSM (brouillonFicheDepuis et
 * brouillonUneVictimeDepuis, FicheSnosm.jsx), seulement pour les cases restées vides. Ce que
 * Track'Alerte transmet n'est qu'un préremplissage de la fiche : tant qu'elle n'a pas été
 * enregistrée, les champs SNOSM sont vides dans Grist, et un TO construit depuis Grist (bouton
 * « Créer le TO » du Registre, TO joint à la DJ de Track'Alerte) les perdait — Grenoble n°817,
 * 03/12/2026 : adresse et lieu de naissance absents, apparus après un simple « Enregistrer ».
 * Mêmes règles que la fiche, pour que les deux TO soient identiques. Seule différence : l'hélicoptère
 * Track'Alerte est repris tel quel (la fiche ne le reprend que s'il figure au référentiel, chargé à
 * part et absent ici).
 */
function avecPreremplissages(fiche) {
  const f = { ...fiche }
  if (!f.snosm_origine_alerte && f.alert_origin) {
    const origine = snosmOrigineDepuis(f.alert_origin)
    if (origine) {
      f.snosm_origine_alerte = origine
      if (origine === 'AUTRE' && !f.snosm_origine_alerte_autre) f.snosm_origine_alerte_autre = f.alert_origin
    }
  }
  if (!f.snosm_alerte_le) f.snosm_alerte_le = f.created_at || f.alert_at || null
  if (!f.snosm_depart_le) f.snosm_depart_le = f.depart_le || null
  if (!f.snosm_arrivee_lieux_le) f.snosm_arrivee_lieux_le = f.arrivee_le || f.depart_le || f.created_at || null
  if (!f.snosm_fin_operation_le) f.snosm_fin_operation_le = f.fin_le || null
  if (!f.snosm_type_operation_moyens) f.snosm_type_operation_moyens = snosmTypeOperationDepuis(f.type_intervention)
  if (!f.snosm_helicopteres) f.snosm_helicopteres = f.helicopter || null
  if (!f.snosm_ppsm) {
    const premierHelico = (f.snosm_helicopteres ?? '').split(',')[0].trim()
    f.snosm_ppsm = ppsmDepuisHelicoptere(premierHelico) ?? ppsmDepuisSquadCode(f.squad_code)
  }
  if (!f.snosm_medicalisation && f.is_med != null)
    f.snosm_medicalisation = f.is_med === true || f.is_med === 'true' || f.is_med === 1 ? 'Oui' : 'Non'
  if (!f.snosm_autorites_avisees) {
    const defaut = autoritesAviseesDefaut(f.squad_code, f.county)
    if (defaut.length) f.snosm_autorites_avisees = defaut.join(', ')
  }
  f.victimes = (fiche.victimes ?? []).map((victime) => {
    const v = { ...victime }
    if (!v.snosm_statut) v.snosm_statut = snosmStatutDepuis(v.statut_personne)
    if (!v.snosm_destination) v.snosm_destination = v.destination_track_alerte || null
    if (!v.snosm_fin_prise_en_charge_le) v.snosm_fin_prise_en_charge_le = v.depose_le || null
    if (!v.snosm_demeurant) v.snosm_demeurant = v.adresse_track_alerte || null
    if (!v.snosm_code_postal) v.snosm_code_postal = v.code_postal_track_alerte || null
    if (!v.snosm_lieu_naissance) v.snosm_lieu_naissance = v.lieu_naissance_track_alerte || null
    if (!v.snosm_commune) v.snosm_commune = v.commune_track_alerte || null
    if (!v.snosm_profession) v.snosm_profession = v.profession_track_alerte || null
    if (!v.snosm_pays) v.snosm_pays = paysSnosmDepuis(v.pays_track_alerte)
    if (v.sexe) v.sexe = sexeDepuis(v.sexe) ?? v.sexe
    return v
  })
  return f
}

export function construireModeleTO(ficheBrute, { sectionNom, formation = false } = {}) {
  const fiche = avecPreremplissages(ficheBrute)
  const groupe = groupeDe(fiche.squad_code)
  const region = REGION_PAR_GROUPE[groupe] ?? null
  const zone = region ? (ZONE_PAR_REGION[region] ?? null) : null
  // Préfecture du lieu du secours, plus celle du département de la section quand il diffère (décision
  // utilisateur, 21/11/2026 : ex. secours d'Albertville en Haute-Savoie -> les deux préfectures).
  const departementsPrefecture = [...new Set([fiche.county, departementDeSection(fiche.squad_code)].filter(Boolean))]
  const prefectures = departementsPrefecture.map((d) => `PRÉFECTURE ${departementNom({ county: d })}`)
  const prefecture = prefectures.length ? prefectures.join(' - ') : null
  const nomDe = sectionNom ? `CRS ${region ?? ''} ${sectionNom}`.replace(/\s+/g, ' ').trim().toUpperCase() : null
  const autoritesDefaut = zone && prefecture && region ? `DCCRS - ${zone} - ${prefecture} - CRS ${region}` : null
  const victimes = fiche.victimes ?? []
  const numeroIfsm = identifiantIfsm(fiche)

  return {
    numeroIfsm,
    // Section de formation (CNEAS) : TO marqué « exercice » en tête de chaque page.
    formation,
    entete: {
      de: nomDe,
      a: zone,
      pourInformation: prefecture,
      numeroTexte: fiche.snosm_numero_texte || (fiche.local_id != null ? String(fiche.local_id) : null),
    },
    alerte: {
      origine: libelleOrigineAlerte(fiche.snosm_origine_alerte, fiche.snosm_origine_alerte_autre),
      alerteLe: formatDateHeureTO(fiche.snosm_alerte_le || fiche.alert_at),
      departLe: formatDateHeureTO(fiche.snosm_depart_le),
      surLesLieux: formatDateHeureTO(fiche.snosm_arrivee_lieux_le),
      finOperation: formatDateHeureTO(fiche.snosm_fin_operation_le || fiche.clotureLe),
    },
    localisation: {
      typeDomaine: fiche.snosm_type_domaine,
      lieuPrecis: fiche.lieu,
      altitude: fiche.alt ? `${fiche.alt} m` : null,
      massif: fiche.massif,
      commune: formatCommuneTO(fiche.com),
      // Degrés décimaux « lat, lon » — même valeur que celle envoyée au SNOSM (ajout 21/11/2026).
      gps: gpsDecimal(fiche.gps),
    },
    natureOperation: {
      natureIntervention: fiche.snosm_nature_operation || 'Secours en montagne',
      // « Autre(s) … » remplacé par la précision saisie (snosm_activite_autre), s'il y en a une.
      natureActivite: fiche.activity ? premiereMajusculeSeule(remplacerAutre(fiche.activity, fiche.snosm_activite_autre)) : null,
    },
    // Encadrement professionnel uniquement : diplôme + carte pro de l'encadrant (décision utilisateur,
    // 08/11/2026). Absent (null) pour les autres encadrements — la ligne disparaît alors du TO.
    encadrementPro:
      fiche.snosm_encadrement === 'encadrement professionnel'
        ? {
            diplome: fiche.snosm_diplome_encadrant || null,
            carteProValidite: fiche.snosm_carte_pro_validite
              ? new Date(`${fiche.snosm_carte_pro_validite.slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR')
              : null,
            carteProNumero: fiche.snosm_carte_pro_numero || null,
          }
        : null,
    // Récit rédigé par l'agent (champ « Circonstances / description » du Compte rendu, onglet
    // Intervention) — snosm_circonstances_recit depuis le 27/10/2026, jamais fiche.description
    // (= Informations complémentaires Track'Alerte, bloc-notes souvent chargé de données
    // personnelles). Le TO lisait encore description : case vide sur le PDF (bug Albertville, 21/11/2026).
    circonstances: {
      circonstances: fiche.snosm_circonstances_recit || null,
    },
    moyens: {
      operation: fiche.snosm_type_operation_moyens,
      helicopteres: fiche.snosm_helicopteres,
      ppsm: fiche.snosm_ppsm,
      // Rôle entre parenthèses après le nom (ex. « CDT DUPONT Jean (Secouriste) ») — le nom porte déjà
      // son grade (voir avecGradeDepuisNom, FicheSnosm.jsx). Dépassement horaire (date + heure de fin
      // de service) ajouté à la suite SEULEMENT pour les unités Pyrénées (CRS65/CRS66) — décision
      // utilisateur, 09/10/2026 : cette mention ne concerne pas les unités Alpes.
      effectifEngage: texteEffectifEngage(fiche.effectifs_engages ?? [], region),
      medicalisation: fiche.snosm_medicalisation,
      // Nom du médecin engagé — alimenté par Track'Alerte (rôle "Médecin" de l'effectif), affiché
      // entre parenthèses à la suite de la médicalisation dans le TO (décision utilisateur, 01/11/2026).
      medecin: fiche.snosm_medecin || null,
      // Affichés seulement si > 0 (décision utilisateur, même règle que le Bilan) — absents du TO jusqu'ici.
      equipesCynophilesCRS: nombreSi(Number(fiche.snosm_equipes_cynophiles_crs) || 0),
      equipesDrones: nombreSi(Number(fiche.snosm_equipes_drones) || 0),
    },
    compteRendu: {
      gestesSecourisme: fiche.snosm_gestes_secourisme,
      techniquesEvacuation: fiche.snosm_techniques_evacuation,
    },
    victimes: victimes.map((v) => ({
      id: v.id,
      statut: v.snosm_statut || 'Victime',
      nom: v.nom,
      prenom: v.prenom,
      sexe: v.sexe,
      dateNaissance: v.date_naissance ? new Date(v.date_naissance).toLocaleDateString('fr-FR') : null,
      nationalite: nationaliteDepuisPays(v.nationalite),
      telephone: v.telephone,
      // Lieu de naissance / Profession (onglet Impliqué) — ajoutés au TO le 21/11/2026 (décision utilisateur).
      lieuNaissance: v.snosm_lieu_naissance || null,
      profession: v.snosm_profession || null,
      // Adresse de l'impliqué (Demeurant, Code postal, Commune, Pays — onglet Impliqué), absente du TO
      // jusqu'au 21/11/2026 (remonté par Albertville). Ex. « 12 rue des Alpes, 73200 Albertville, France ».
      adresse:
        [v.snosm_demeurant, [v.snosm_code_postal, v.snosm_commune].filter(Boolean).join(' '), v.snosm_pays]
          .map((p) => (p ?? '').trim())
          .filter(Boolean)
          .join(', ') || null,
      etatMedical: v.snosm_etat_medical,
      // Minuscules (décision utilisateur) — la mise en majuscules ne sert qu'aux menus de saisie.
      // Un choix « Autre(s) » est remplacé par sa précision (texte saisi gardé tel quel, sans mise en minuscules).
      circonstance: remplacerAutre(v.snosm_circonstances_liste?.toLowerCase(), v.snosm_circonstances_liste_autre),
      natureBlessures:
        [
          remplacerAutre(v.snosm_localisation_blessure?.toLowerCase(), v.snosm_localisation_blessure_autre),
          remplacerAutre(v.snosm_type_blessure?.toLowerCase(), v.snosm_type_blessure_autre),
        ]
          .filter(Boolean)
          .join(' — ') || null,
      destination: v.snosm_destination,
      // Heure de dépose (Heure fin de prise en charge, onglet Impliqué — préremplie depuis la dépose
      // Track'Alerte), affichée à côté de la destination (décision utilisateur, 21/11/2026).
      heureDepose: formatDateHeureFinService(v.snosm_fin_prise_en_charge_le || v.depose_le),
    })),
    judiciaire: {
      suiviJudiciaire: fiche.snosm_suivi_judiciaire,
      // Pas de directeur d'enquête à afficher si aucun suivi judiciaire (décision utilisateur).
      directeurEnquete: fiche.snosm_suivi_judiciaire === 'Non' ? null : fiche.snosm_directeur_enquete,
    },
    autorites: {
      autoritesAvisees: fiche.snosm_autorites_avisees || autoritesDefaut,
      mediasInformes: fiche.snosm_medias_informes,
      avisDivers: fiche.snosm_avis_divers,
    },
    finalisation: {
      redacteur: fiche.snosm_redacteur,
      signataire: fiche.snosm_signataire,
    },
  }
}

/**
 * Classe utilitaire : place le curseur vertical, gère les sauts de page (en
 * redessinant un en-tête compact + le logo sur chaque nouvelle page) et
 * fournit les blocs de mise en page (titre de section, champ label/valeur,
 * paire de champs sur une ligne).
 */
class MisePage {
  constructor(doc, logo, titreCourt) {
    this.doc = doc
    this.logo = logo
    this.titreCourt = titreCourt
    this.largeur = doc.internal.pageSize.getWidth()
    this.hauteur = doc.internal.pageSize.getHeight()
    this.y = MARGE
  }

  /** Réserve `h` mm ; saute de page avant si nécessaire. */
  espace(h) {
    if (this.y + h > this.hauteur - 12) {
      this.doc.addPage()
      this.y = MARGE
      this.enTeteCourant()
    }
    return this.y
  }

  enTeteCourant() {
    if (this.logo) this.doc.addImage(this.logo, 'PNG', this.largeur - MARGE - 12, 9, 12, 15, ALIAS_LOGO, COMPRESSION_LOGO)
    this.doc.setFont(undefined, 'bold')
    this.doc.setFontSize(8)
    this.doc.setTextColor(...GRIS)
    this.doc.text(this.titreCourt, MARGE, 13)
    this.doc.setDrawColor(...GRIS_CLAIR)
    // La ligne s'arrête avant l'écusson plutôt que de courir sur toute la largeur en-dessous.
    this.doc.line(MARGE, 18, this.largeur - MARGE - 12 - 5, 18)
    this.y = 24
  }

  titreSection(numero, titre) {
    this.espace(8)
    this.doc.setFillColor(...ROUGE_CRS)
    this.doc.rect(MARGE, this.y - 3, 3.5, 3.5, 'F')
    this.doc.setFont(undefined, 'bold')
    this.doc.setFontSize(9)
    this.doc.setTextColor(...NOIR)
    this.doc.text(`${numero} — ${titre}`, MARGE + 6, this.y)
    this.doc.setDrawColor(...GRIS_CLAIR)
    this.doc.line(MARGE, this.y + 2, this.largeur - MARGE, this.y + 2)
    this.y += 5.5
  }

  /**
   * Un champ « Label : valeur » — la valeur suit toujours le label sur la
   * même ligne, juste après les deux-points (décision utilisateur : plus de
   * renvoi à la ligne suivante même pour un label long, la colonne de valeur
   * s'ajuste à la largeur du label au lieu d'une colonne fixe). Rien n'est
   * dessiné si la valeur est vide — un champ non renseigné n'apparaît pas du
   * tout sur le TO plutôt que de laisser des pointillés à remplir à la main.
   */
  champ(label, valeurBrute) {
    const valeur = texteImprimable(valeurBrute)
    if (!valeur) return
    this.doc.setFont(undefined, 'bold')
    this.doc.setFontSize(7.5)
    const labelAvecEspace = label.endsWith(' ') ? label : `${label} `
    // + 1 : un espace en fin de chaîne ne se voit pas toujours à l'affichage (largeur mesurée mais
    // visuellement collée à la valeur suivante selon la police) — même filet que champsDoubles, qui
    // ajoute sa propre marge fixe plutôt que de compter sur le seul espace texte.
    const xValeur = MARGE + this.doc.getTextWidth(labelAvecEspace) + 1
    const largeurValeur = this.largeur - MARGE - xValeur
    const lignes = this.doc.splitTextToSize(valeur, largeurValeur)
    this.espace(4.2 * lignes.length + 1)
    this.doc.setTextColor(...NOIR)
    this.doc.text(labelAvecEspace, MARGE, this.y)
    this.doc.setFont(undefined, 'normal')
    this.doc.text(lignes, xValeur, this.y)
    this.y += 4.2 * lignes.length + 1
  }

  /** Deux ou trois champs courts côte à côte (dates, altitude/massif, opération/hélico/PPSM…) — ceux
   * sans valeur sont retirés de la ligne (même règle que champ() ci-dessus), la ligne entière est
   * sautée si plus aucun des champs du groupe n'est renseigné. */
  champsDoubles(pairesBrutes) {
    const remplies = pairesBrutes.map(([label, valeur]) => [label, texteImprimable(valeur)]).filter(([, valeur]) => valeur)
    if (remplies.length === 0) return
    this.espace(5.5)
    const y = this.y
    const largeurColonne = (this.largeur - MARGE * 2) / remplies.length
    remplies.forEach(([label, valeur], i) => {
      const x = MARGE + i * largeurColonne
      this.doc.setFont(undefined, 'bold')
      this.doc.setFontSize(7.5)
      this.doc.setTextColor(...NOIR)
      this.doc.text(label, x, y)
      const largeurLabel = this.doc.getTextWidth(label) + 1.5
      this.doc.setFont(undefined, 'normal')
      this.doc.text(valeur, x + largeurLabel, y)
    })
    this.y += 5.5
  }

  /** Comme champsDoubles, mais TOUJOURS affiché même vide (pointillés à défaut) — réservé au bloc de
   * signature final (Rédacteur/Signataire) : contrairement au reste du TO, cette ligne doit rester
   * visible même non renseignée, pour être complétée à la main sur le document imprimé. */
  champsDoublesToujours(pairesBrutes) {
    this.espace(5.5)
    const y = this.y
    const largeurColonne = (this.largeur - MARGE * 2) / pairesBrutes.length
    pairesBrutes.forEach(([label, valeurBrute], i) => {
      const valeur = texteImprimable(valeurBrute)
      const x = MARGE + i * largeurColonne
      this.doc.setFont(undefined, 'bold')
      this.doc.setFontSize(7.5)
      this.doc.setTextColor(...NOIR)
      this.doc.text(label, x, y)
      const largeurLabel = this.doc.getTextWidth(label) + 1.5
      this.doc.setFont(undefined, valeur ? 'normal' : 'italic')
      this.doc.setTextColor(...(valeur ? NOIR : GRIS))
      this.doc.text(valeur || '……………', x + largeurLabel, y)
    })
    this.y += 5.5
  }

  espaceur(h = 1.5) {
    this.y += h
  }
}

/** Construit le PDF à partir d'un modèle (édité ou non par l'utilisateur) — fonction pure, ne télécharge rien. */
export async function genererPdfDepuisModele(modele) {
  const doc = new jsPDF({ compress: true })
  const logo = await chargerImage(logoCrsUrl).then(reduireImage).catch(() => null)
  const page = new MisePage(
    doc,
    logo,
    `${modele.formation ? 'EXERCICE DE FORMATION — ' : ''}Intervention des Formations Spécialisées Montagne n° ${modele.numeroIfsm}`
  )

  // ---- En-tête ------------------------------------------------------------
  // Mise en page dense (voir commentaire en tête de fichier) : logo et police réduits, DE/À et
  // Pour information/N° de texte groupés par 2 au lieu de 4 lignes séparées.
  if (logo) doc.addImage(logo, 'PNG', page.largeur - MARGE - 16, 8, 16, 21, ALIAS_LOGO, COMPRESSION_LOGO)
  doc.setFont(undefined, 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...NOIR)
  doc.text('Intervention des Formations Spécialisées Montagne', MARGE, 15)
  doc.setFontSize(9)
  doc.setTextColor(...ROUGE_CRS)
  doc.text(`n° ${modele.numeroIfsm}`, MARGE, 21)
  doc.setDrawColor(...ROUGE_CRS)
  doc.setLineWidth(0.6)
  // La ligne s'arrête avant l'écusson plutôt que de courir sur toute la largeur en-dessous.
  doc.line(MARGE, 25, page.largeur - MARGE - 16 - 5, 25)
  doc.setLineWidth(0.2)
  page.y = 30

  if (modele.formation) {
    doc.setFont(undefined, 'bold')
    doc.setFontSize(9)
    doc.setTextColor(...ROUGE_CRS)
    doc.text('EXERCICE DE FORMATION — DOCUMENT FICTIF, NON TRANSMIS AU SNOSM', MARGE, page.y)
    page.y += 6
  }

  page.champsDoubles([
    ['DE : ', modele.entete.de],
    ['À : ', modele.entete.a],
  ])
  // Pleine largeur : avec deux préfectures (lieu + section, 21/11/2026), « Pour information » débordait
  // sur « N° de texte » quand les deux partageaient la ligne.
  page.champ('Pour information :', modele.entete.pourInformation)
  page.champ('N° de texte :', modele.entete.numeroTexte)
  doc.setFont(undefined, 'bold')
  doc.setFontSize(7.5)
  doc.setTextColor(...NOIR)
  page.espace(4)
  doc.text('OBJET : SECOURS EN MONTAGNE - I.F.S.M. STOP', MARGE, page.y)
  page.y += 5.5

  // ---- 1. Alerte -----------------------------------------------------------
  page.titreSection(1, 'ALERTE')
  page.champ('Origine :', modele.alerte.origine)
  page.champsDoubles([
    ['Alerte : ', modele.alerte.alerteLe],
    ['Départ : ', modele.alerte.departLe],
  ])
  page.champsDoubles([
    ['Sur les lieux : ', modele.alerte.surLesLieux],
    ["Fin d'opération : ", modele.alerte.finOperation],
  ])
  page.espaceur()

  // ---- 2. Localisation -------------------------------------------------
  page.titreSection(2, 'LOCALISATION')
  page.champ('Type de domaine :', modele.localisation.typeDomaine)
  page.champ('Lieu précis :', modele.localisation.lieuPrecis)
  page.champsDoubles([
    ['Altitude : ', modele.localisation.altitude],
    ['Massif : ', modele.localisation.massif],
  ])
  page.champ('Commune :', modele.localisation.commune)
  page.champ('Coordonnées GPS :', modele.localisation.gps)
  page.espaceur()

  // ---- 3. Nature de l'opération ------------------------------------------
  page.titreSection(3, "NATURE DE L'OPÉRATION")
  page.champ("Nature de l'intervention :", modele.natureOperation.natureIntervention)
  page.champ("Nature de l'activité ayant donné lieu au déclenchement :", modele.natureOperation.natureActivite)
  // modele.encadrementPro absent des TO validés avant le 08/11/2026 (JSON figé) : rien affiché.
  if (modele.encadrementPro) {
    page.champ('Encadrement :', 'Encadrement professionnel')
    page.champ('Diplôme encadrant :', modele.encadrementPro.diplome)
    page.champsDoubles([
      ['N° carte pro : ', modele.encadrementPro.carteProNumero],
      ['Validité carte pro : ', modele.encadrementPro.carteProValidite],
    ])
  }
  page.espaceur()

  // ---- 4. Circonstances -------------------------------------------------
  page.titreSection(4, "CIRCONSTANCES DE L'ACCIDENT")
  page.champ('Circonstances :', modele.circonstances.circonstances)
  page.espaceur()

  // ---- 5. Moyens engagés -------------------------------------------------
  page.titreSection(5, 'MOYENS ENGAGÉS')
  page.champsDoubles([
    ['Opération : ', modele.moyens.operation],
    ['Hélicoptère(s) : ', modele.moyens.helicopteres],
    ['PPSM(s) : ', modele.moyens.ppsm],
  ])
  page.champ('Effectif CRS engagé :', modele.moyens.effectifEngage)
  // Nom du médecin entre parenthèses à la suite de la médicalisation (ex. "Oui (Dr. Untel)") — décision
  // utilisateur, 01/11/2026 : jamais affiché seul, uniquement en complément d'une médicalisation renseignée.
  const medicalisationAvecMedecin =
    modele.moyens.medicalisation && modele.moyens.medecin
      ? `${modele.moyens.medicalisation} (Dr. ${modele.moyens.medecin})`
      : modele.moyens.medicalisation
  page.champsDoubles([
    ['Médicalisation : ', medicalisationAvecMedecin],
    ['Équipe(s) cynophile(s) CRS : ', modele.moyens.equipesCynophilesCRS],
    ['Équipe(s) drone(s) : ', modele.moyens.equipesDrones],
  ])
  page.espaceur()

  // ---- 6. Compte rendu d'opération ---------------------------------------
  page.titreSection(6, "COMPTE RENDU D'OPÉRATION")
  page.champ('Geste(s) de secourisme effectué(s) :', modele.compteRendu.gestesSecourisme)
  page.champ("Technique(s) d'évacuation(s) mise(s) en œuvre :", modele.compteRendu.techniquesEvacuation)
  page.espaceur()

  // ---- 7. Bilan -----------------------------------------------------------
  page.titreSection(7, "BILAN DE L'OPÉRATION")
  // Trois par ligne au plus : « Décédé(s) non traumatique(s) » ne tiendrait pas à six côte à côte.
  const bilan = lignesBilan(modele.victimes)
  for (let i = 0; i < bilan.length; i += 3) page.champsDoubles(bilan.slice(i, i + 3))
  page.espaceur()

  // ---- 8. Identité des personnes secourues -------------------------------
  page.titreSection(8, 'IDENTITÉ DES PERSONNES SECOURUES')
  if (modele.victimes.length === 0) {
    page.champ('', 'Aucune victime enregistrée.')
  } else {
    modele.victimes.forEach((v, i) => {
      if (i > 0) {
        // Même écart VISUEL de part et d'autre du trait séparateur — pas le même nombre de mm de part
        // et d'autre : jsPDF positionne le texte par sa ligne de base (le texte "monte" au-dessus de
        // son y), alors que la ligne elle-même est tracée exactement à son y. Avancer `y` de la même
        // valeur avant et après donnait donc un vrai espace visuel au-dessus du trait (entre le bas du
        // texte précédent et le trait) mais quasi aucun en dessous (le haut du texte suivant touchait
        // presque le trait, son corps remontant au-dessus de sa ligne de base) — corrigé en avançant
        // davantage après le trait pour compenser cette remontée (bug remonté par l'utilisateur, capture
        // à l'appui, après un premier correctif qui n'avait égalisé que les mm, pas le rendu visuel).
        page.espace(8)
        page.y += 2
        doc.setDrawColor(...GRIS_CLAIR)
        doc.line(MARGE, page.y, page.largeur - MARGE, page.y)
        page.y += 4.5
      }
      page.champsDoubles([
        ['Statut : ', v.statut],
        ['État médical : ', v.etatMedical],
      ])
      page.champsDoubles([
        ['Nom : ', v.nom],
        ['Prénom : ', v.prenom],
        ['Sexe : ', v.sexe],
      ])
      page.champsDoubles([
        ['Date naissance : ', v.dateNaissance],
        ['Lieu de naissance : ', v.lieuNaissance],
      ])
      page.champ('Adresse :', v.adresse)
      page.champsDoubles([
        ['Nationalité : ', v.nationalite],
        ['Profession : ', v.profession],
        ['Téléphone : ', v.telephone],
      ])
      page.champ('Circonstance :', v.circonstance)
      page.champ('Nature des blessures :', v.natureBlessures)
      page.champsDoubles([
        ['Destination : ', v.destination],
        ['Heure de dépose : ', v.heureDepose],
      ])
    })
  }
  page.espaceur()

  // ---- 9. Procédure judiciaire --------------------------------------------
  page.titreSection(9, 'PROCÉDURE JUDICIAIRE')
  page.champsDoubles([
    ['Suivi judiciaire : ', modele.judiciaire.suiviJudiciaire],
    ['Directeur d’enquête : ', modele.judiciaire.directeurEnquete],
  ])
  page.espaceur()

  // ---- 10. Autorités avisées ----------------------------------------------
  page.titreSection(10, 'AUTORITÉS AVISÉES ET COMMUNICATION MÉDIAS')
  page.champ('Autorités avisées :', modele.autorites.autoritesAvisees)
  page.champ('Médias informés :', modele.autorites.mediasInformes)
  page.champ('Avis divers :', modele.autorites.avisDivers)
  page.espaceur(6)

  page.espace(9)
  doc.setDrawColor(...NOIR)
  doc.line(MARGE, page.y - 2.5, page.largeur - MARGE, page.y - 2.5)
  doc.setFont(undefined, 'bold')
  doc.setFontSize(8.5)
  doc.setTextColor(...NOIR)
  doc.text('STOP ET FIN', MARGE, page.y + 1.5)
  page.y += 5.5
  page.champsDoublesToujours([
    ['Rédacteur : ', modele.finalisation.redacteur],
    ['Signataire : ', modele.finalisation.signataire],
  ])

  // ---- Pied de page --------------------------------------------------------
  const nombrePages = doc.internal.getNumberOfPages()
  for (let i = 1; i <= nombrePages; i++) {
    doc.setPage(i)
    doc.setFont(undefined, 'italic')
    doc.setFontSize(7.5)
    doc.setTextColor(...GRIS)
    doc.text(`Page ${i}/${nombrePages}`, page.largeur - MARGE, page.hauteur - 10, { align: 'right' })
  }

  return doc
}

/** « IFSM <n°> <Département> <Nom de la victime principale>.pdf » — nom du fichier téléchargé, indépendant du n° IFSM affiché en en-tête du document (voir nomFichierIfsm ci-dessus). */
export function nomFichierTO(fiche, modele) {
  const premiereVictime = modele.victimes[0]?.nom || ''
  const nom = nomFichierIfsm(fiche, premiereVictime).replace(/[\\/:*?"<>|]/g, '').trim()
  return `${nom || 'IFSM'}.pdf`
}

/** Génère + télécharge un TO à partir d'un modèle déjà construit (édité ou non). */
export async function telechargerTOModele(fiche, modele) {
  const doc = await genererPdfDepuisModele(modele)
  const nom = nomFichierTO(fiche, modele)
  // Métadonnée PDF "Titre" — la plupart des lecteurs PDF intégrés aux navigateurs (Chrome/Edge)
  // nomment l'onglet d'après elle plutôt que d'après l'URL blob, sinon illisible (décision utilisateur).
  doc.setProperties({ title: nom.replace(/\.pdf$/, '') })
  doc.save(nom)
}

/**
 * Génère et télécharge le TO d'une intervention — la dernière version
 * validée (snosm_to_texte) si elle existe, sinon un modèle frais depuis les
 * données SNOSM actuelles (jamais encore validé). Utilisé par le bouton TO/
 * Télécharger TO du Registre, et par ModaleTO pour la première ouverture.
 */
export async function telechargerTelegrammeTO(fiche, options) {
  const modele = fiche.snosm_to_texte ? JSON.parse(fiche.snosm_to_texte) : construireModeleTO(fiche, options)
  // TO enregistrés avant le correctif du 21/11/2026 : leurs circonstances venaient de fiche.description
  // (vide ou notes Track'Alerte) — toujours reprises du récit de l'agent.
  if (fiche.snosm_to_texte && 'snosm_circonstances_recit' in fiche)
    modele.circonstances = { circonstances: fiche.snosm_circonstances_recit || null }
  // Titre IFSM : département de la section (et non plus du lieu) depuis le 21/11/2026 — recalculé.
  if (fiche.snosm_to_texte && fiche.squad_code) modele.numeroIfsm = identifiantIfsm(fiche)
  // « Pour information » : les deux préfectures (lieu + section) depuis le 21/11/2026 — recalculé.
  if (fiche.snosm_to_texte && modele.entete) modele.entete.pourInformation = construireModeleTO(fiche, options).entete.pourInformation
  // GPS ajouté à la Localisation le 21/11/2026 : repris de la fiche pour les TO enregistrés avant.
  if (fiche.snosm_to_texte && modele.localisation && 'gps' in fiche) modele.localisation.gps = gpsDecimal(fiche.gps)
  // Idem pour l'adresse, le lieu de naissance et la profession des victimes, ajoutés au TO le
  // 21/11/2026 : repris d'un modèle frais.
  if (fiche.snosm_to_texte && fiche.victimes?.length && Array.isArray(modele.victimes)) {
    const frais = construireModeleTO(fiche, options).victimes
    modele.victimes = modele.victimes.map((v) => {
      const f = frais.find((x) => x.id === v.id)
      return { ...v, adresse: f?.adresse ?? null, lieuNaissance: f?.lieuNaissance ?? null, profession: f?.profession ?? null, heureDepose: f?.heureDepose ?? null }
    })
  }
  await telechargerTOModele(fiche, modele)
}
