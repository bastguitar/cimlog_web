import { useEffect, useMemo, useState } from 'react'
import { listerPeriode } from '../lib/registre'
import { calculerFicheDeces, calculerFichePrefecture, COLONNES, INDEX_RECHERCHE_AVALANCHE, nomDepartement } from '../lib/fichePrefecture'
import {
  ENTETE,
  PIED_FICHE,
  SOUS_TITRE_FICHE,
  TITRE_FICHE,
  exporterFicheDecesPdf,
  exporterFichePrefectureExcel,
  exporterFichePrefecturePdf,
} from '../lib/exportFichePrefecture'

const MOIS_LONGS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre']

/** « 2026-11 » du mois précédent : la fiche s'envoie au début du mois suivant. */
function moisPrecedent() {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const moisCourant = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const CLE_UNITE = 'tracklog.fichePrefecture.unite'
const lireUnite = (cle, defaut) => {
  try {
    return localStorage.getItem(cle) || defaut
  } catch {
    return defaut
  }
}

/**
 * Fiche préfecture (Fiche A « Accidents en montagne », demandée le 02/12/2026) : le mois choisi,
 * pour la section ou le département affichés (même filtre que les Stats), à l'écran comme sur le
 * formulaire papier, puis en PDF ou en Excel. Calcul : lib/fichePrefecture.js.
 */
export default function FichePrefecture({ fSections, onFermer }) {
  const [mois, setMois] = useState(moisPrecedent)
  const [evenements, setEvenements] = useState(null)
  const [erreur, setErreur] = useState(null)
  // Nom de l'unité tel qu'attendu sur la fiche (« DETACHEMENT CRS ALPES BRIANCON »), retenu par section affichée.
  const cleUnite = `${CLE_UNITE}.${fSections.intitule ?? ''}`
  const [unite, setUnite] = useState(() => lireUnite(cleUnite, (fSections.intitule ?? '').toUpperCase()))
  const departement = nomDepartement(fSections.departementVue)

  const [annee, numMois] = mois.split('-').map(Number)
  const moisAnnee = `${MOIS_LONGS[numMois - 1]} ${annee}`

  const { codesRequete, filtrerVue } = fSections
  useEffect(() => {
    let annule = false
    setEvenements(null)
    setErreur(null)
    listerPeriode(new Date(annee, numMois - 1, 1), new Date(annee, numMois, 1), codesRequete)
      .then((liste) => !annule && setEvenements(filtrerVue(liste)))
      .catch((e) => !annule && setErreur(e.message))
    return () => {
      annule = true
    }
  }, [annee, numMois, codesRequete, filtrerVue])

  useEffect(() => {
    const surTouche = (e) => e.key === 'Escape' && onFermer()
    window.addEventListener('keydown', surTouche)
    return () => window.removeEventListener('keydown', surTouche)
  }, [onFermer])

  const fiche = useMemo(() => (evenements ? calculerFichePrefecture(evenements) : null), [evenements])
  // Fiche décès SNOSM, à joindre seulement s'il y a eu des décès dans le mois.
  const deces = useMemo(() => (evenements ? calculerFicheDeces(evenements) : []), [evenements])

  function changerUnite(valeur) {
    setUnite(valeur)
    try {
      localStorage.setItem(cleUnite, valeur)
    } catch {
      // Navigateur sans stockage : le nom reste valable pour cette fois.
    }
  }

  async function exporter(format) {
    try {
      const options = { departement, unite, moisAnnee }
      if (format === 'pdf') exporterFichePrefecturePdf(fiche, options)
      else if (format === 'deces') exporterFicheDecesPdf(deces, options)
      else await exporterFichePrefectureExcel(fiche, options)
    } catch (e) {
      setErreur(`Export ${format === 'excel' ? 'Excel' : 'PDF'} : ${e.message}`)
    }
  }

  // Cases de l'en-tête placées comme dans le PDF (mêmes fusions).
  const ligneCases = (valeurs, noir) =>
    COLONNES.map((c, j) =>
      noir && j === INDEX_RECHERCHE_AVALANCHE ? <td key={c} className="case-noire-pref" /> : <td key={c}>{valeurs[c] || ''}</td>
    )

  return (
    <div className="fond-modale" onClick={onFermer}>
      <div className="modale-fiche modale-prefecture" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <header className="barre-prefecture">
          <h2>Fiche préfecture</h2>
          <label>
            Mois <input type="month" value={mois} max={moisCourant()} onChange={(e) => e.target.value && setMois(e.target.value)} />
          </label>
          <label className="unite-prefecture">
            Unité <input type="text" value={unite} onChange={(e) => changerUnite(e.target.value)} />
          </label>
          <div className="groupe-droite-mc">
            <button type="button" className="bouton-effectifs" disabled={!fiche} onClick={() => exporter('pdf')}>
              PDF
            </button>
            <button type="button" className="bouton-effectifs" disabled={!fiche} onClick={() => exporter('excel')}>
              Excel
            </button>
            {deces.length > 0 && (
              <button
                type="button"
                className="bouton-effectifs"
                title="Fiche complémentaire SNOSM « Décès au cours d'accidents en montagne », à joindre"
                onClick={() => exporter('deces')}
              >
                Fiche décès ({deces.filter((l) => l.ordre).length})
              </button>
            )}
            <button type="button" className="fermer-modale" onClick={onFermer} aria-label="Fermer">
              ×
            </button>
          </div>
        </header>

        {erreur && <p className="erreur">{erreur}</p>}
        {!fiche && !erreur && <p className="aide">Chargement…</p>}

        {fiche && (
          <div className="corps-prefecture">
            <div className="cartouches-prefecture">
              <div>
                <div className="cartouche-pref">
                  <em>Département :</em> {departement}
                </div>
                <div className="cartouche-pref">
                  <em>Unité de secours en montagne :</em> {unite}
                </div>
              </div>
              <div className="titre-pref">
                <strong>{TITRE_FICHE}</strong>
                <span>{SOUS_TITRE_FICHE}</span>
              </div>
              <div className="cartouche-pref mois-pref">
                <em>Mois, année :</em>
                <br />
                {moisAnnee.toUpperCase()}
              </div>
            </div>

            <div className="defilement-bilan-stats">
              <table className="tableau-prefecture">
                <thead>
                  {ENTETE.map((ligne, r) => (
                    <tr key={r}>
                      {ligne.map((cellule, i) => {
                        const { content, rowSpan, colSpan } = typeof cellule === 'string' ? { content: cellule } : cellule
                        return (
                          <th key={i} rowSpan={rowSpan} colSpan={colSpan} className={r === 0 ? 'grand-entete-pref' : ''}>
                            {content}
                          </th>
                        )
                      })}
                    </tr>
                  ))}
                </thead>
                <tbody>
                  {fiche.lignes.map((l) => (
                    <tr key={l.cle}>
                      <th scope="row">{l.label}</th>
                      {ligneCases(l.valeurs, l.noir)}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">TOTAUX</th>
                    {COLONNES.map((c) => (
                      <td key={c}>{fiche.totaux[c]}</td>
                    ))}
                  </tr>
                  <tr className="espace-pref" aria-hidden="true">
                    <td colSpan={COLONNES.length + 1} />
                  </tr>
                  <tr className="ligne-sater-pref">
                    <th scope="row">{fiche.sater.label}</th>
                    {ligneCases(fiche.sater.valeurs)}
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="pied-pref">{PIED_FICHE}</p>

            {fiche.nonClassees.length > 0 && (
              <div className="non-classees-pref">
                <strong>
                  {fiche.nonClassees.length} secours non comptés : activité sans correspondance sur la fiche
                </strong>{' '}
                — à reporter à la main si besoin (dans l'Excel).
                <ul>
                  {fiche.nonClassees.map((s) => (
                    <li key={s.id}>
                      {new Date(s.created_at).toLocaleDateString('fr-FR')} — n° {s.local_id ?? s.id} —{' '}
                      {s.activity || 'activité non renseignée'}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="aide">
              Secours effectués avec un moyen CRS (sans les régulations ni les secours passés au SDIS / BT / SAMU).
              Victimes : seulement celles dont l'identité est renseignée dans l'onglet SNOSM.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
