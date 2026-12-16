import { useCallback, useEffect, useRef, useState } from 'react'
import { numeroSemaine } from '../../lib/semaines'

/**
 * Copie du calendrier de Track'Alerte (src/components/CalendrierSemaines.jsx), classes préfixées
 * mct- pour ne pas se mêler au CSS de Track'Log.
 *
 * Petit calendrier « aller à une date » de la main courante plein écran
 * (14/12/2026, demandé) : remplace le sélecteur natif du navigateur, qui ne
 * permet ni d'afficher le numéro de semaine ni de colorer une semaine. Les
 * semaines d'alerte — les semaines ISO impaires, voir semaines.js — y
 * ressortent sur toute la ligne, pour retrouver d'un coup d'œil ses tours.
 *
 * Lignes du lundi au dimanche : la relève a lieu le lundi à 8 h, la nuit du
 * lundi revient donc encore à l'équipe sortante, mais pour se repérer dans un
 * mois la semaine civile suffit.
 */

const NOMS_JOURS = ['L', 'M', 'M', 'J', 'V', 'S', 'D']

const debutJour = (d) => {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

/** Les lignes (semaines) du mois affiché, lundi en tête, jours voisins compris. */
function semainesDuMois(annee, mois) {
  const premier = new Date(annee, mois, 1)
  const depart = new Date(premier)
  depart.setDate(1 - ((premier.getDay() + 6) % 7))
  const lignes = []
  const curseur = new Date(depart)
  do {
    const jours = []
    for (let i = 0; i < 7; i++) {
      jours.push(new Date(curseur))
      curseur.setDate(curseur.getDate() + 1)
    }
    lignes.push({ numero: numeroSemaine(jours[0]), jours })
  } while (curseur.getMonth() === mois && curseur.getFullYear() === annee)
  return lignes
}

export default function CalendrierSemaines({ valeur, min, max, onChoisir, onFermer }) {
  const [affiche, setAffiche] = useState(() => ({ annee: valeur.getFullYear(), mois: valeur.getMonth() }))
  const cadre = useRef(null)
  const limite = debutJour(max)
  const plancher = min ? debutJour(min) : null
  const selection = debutJour(valeur).getTime()
  const aujourdhui = debutJour(new Date()).getTime()

  // Fermé par un clic ailleurs ou Échap, comme le sélecteur qu'il remplace.
  // Le bouton calendrier lui-même est exclu : il se charge de refermer.
  useEffect(() => {
    const dehors = (e) => {
      if (cadre.current?.contains(e.target)) return
      if (e.target.closest?.('.mct-bouton-calendrier-mc, .mct-champ-date-mc')) return
      onFermer()
    }
    const touche = (e) => e.key === 'Escape' && onFermer()
    document.addEventListener('pointerdown', dehors)
    document.addEventListener('keydown', touche)
    return () => {
      document.removeEventListener('pointerdown', dehors)
      document.removeEventListener('keydown', touche)
    }
  }, [onFermer])

  const changerMois = (delta) =>
    setAffiche(({ annee, mois }) => {
      const d = new Date(annee, mois + delta, 1)
      return { annee: d.getFullYear(), mois: d.getMonth() }
    })

  const moisSuivantPossible = new Date(affiche.annee, affiche.mois + 1, 1) <= limite
  const titre = new Date(affiche.annee, affiche.mois, 1).toLocaleDateString('fr-FR', {
    month: 'long',
    year: 'numeric',
  })

  return (
    <div className="mct-popup-calendrier-mc" ref={cadre} role="dialog" aria-label="Aller à une date">
      <div className="mct-entete-calendrier-mc">
        <button type="button" onClick={() => changerMois(-1)} aria-label="Mois précédent">
          ‹
        </button>
        <span>{titre}</span>
        <button type="button" onClick={() => changerMois(1)} disabled={!moisSuivantPossible} aria-label="Mois suivant">
          ›
        </button>
      </div>
      <table className="mct-grille-calendrier-mc">
        <thead>
          <tr>
            <th className="mct-col-semaine-mc" title="Numéro de semaine">
              Sem.
            </th>
            {NOMS_JOURS.map((n, i) => (
              <th key={i}>{n}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {semainesDuMois(affiche.annee, affiche.mois).map((ligne) => {
            const alerte = ligne.numero % 2 === 1
            return (
              <tr
                key={ligne.jours[0].getTime()}
                className={alerte ? 'mct-semaine-alerte-mc' : undefined}
                title={alerte ? `Semaine ${ligne.numero} — semaine d’alerte` : `Semaine ${ligne.numero}`}
              >
                <td className="mct-col-semaine-mc">
                  <span className="mct-numero-semaine-mc">S{ligne.numero}</span>
                </td>
                {ligne.jours.map((j) => {
                  const t = j.getTime()
                  const classes = ['mct-jour-calendrier-mc']
                  if (j.getMonth() !== affiche.mois) classes.push('hors-mois')
                  if (t === selection) classes.push('choisi')
                  if (t === aujourdhui) classes.push('aujourdhui')
                  return (
                    <td key={t}>
                      <button
                        type="button"
                        className={classes.join(' ')}
                        disabled={j > limite || (plancher && j < plancher)}
                        onClick={() => onChoisir(new Date(j))}
                      >
                        {j.getDate()}
                      </button>
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="mct-legende-calendrier-mc">
        <span className="mct-pastille-alerte-mc" aria-hidden="true" />
        Semaine d’alerte (impaire)
      </div>
    </div>
  )
}

/**
 * Champ date du mode « Période » : même calendrier que l'icône du mode
 * « Jour », à la place du <input type="date"> natif — dont les jours hors
 * bornes s'affichaient en grosses cases grises sur certains navigateurs
 * (signalé le 14/12/2026).
 */
export function ChampDateSemaines({ valeur, min, max, onChange, libelle }) {
  const [ouvert, setOuvert] = useState(false)
  const fermer = useCallback(() => setOuvert(false), [])
  return (
    <span className="mct-calendrier-jour-mc">
      <button
        type="button"
        className="mct-champ-date-mc"
        onClick={() => setOuvert((o) => !o)}
        aria-label={libelle}
        aria-expanded={ouvert}
      >
        {valeur.toLocaleDateString('fr-FR')}
      </button>
      {ouvert && (
        <CalendrierSemaines
          valeur={valeur}
          min={min}
          max={max}
          onChoisir={(d) => {
            onChange(d)
            setOuvert(false)
          }}
          onFermer={fermer}
        />
      )}
    </span>
  )
}
