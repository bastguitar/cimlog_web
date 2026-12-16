import { useEffect, useState } from 'react'
import { BrowserRouter, NavLink, Route, Routes } from 'react-router-dom'
import Connexion from './components/Connexion'
import Registre from './pages/Registre'
import CarteIGN from './pages/CarteIGN'
import Stats from './pages/Stats'
import MainCourante from './pages/MainCourante'
import { deconnecter, posteConnecte } from './lib/session'
import { supabase } from './lib/supabase'
import { useFiltreSections } from './hooks/useFiltreSections'
import { useFiltreDirection } from './hooks/useFiltreDirection'
import SelecteurSections from './components/SelecteurSections'
import SelecteurDirection from './components/SelecteurDirection'
import GardeInactivite from './components/GardeInactivite'
import logoTrackLog from './assets/logo-tracklog.png'
import './App.css'

export default function App() {
  const [poste, setPoste] = useState(undefined) // undefined = en cours de vérification
  const [erreurAuto, setErreurAuto] = useState(null)
  // En haut de l'arbre : la sélection de section doit survivre à la
  // navigation entre onglets, pas repartir de zéro à chaque page.
  // Compte direction (lib/direction.js) : son propre filtre, toujours en lecture
  // seule — celui des postes reste strictement inchangé. Les deux hooks sont
  // appelés à chaque rendu (règle des hooks), seul l'un reçoit le compte.
  const direction = Boolean(poste?.direction)
  const directionPrete = direction && !poste.mfaRequis
  const fPoste = useFiltreSections(poste && !direction ? poste : null)
  const fDirection = useFiltreDirection(directionPrete ? poste : null)
  const fSections = direction ? fDirection : fPoste

  useEffect(() => {
    /*
     * Lien direct depuis le site de prise d'alerte (?access_token=...&
     * refresh_token=...) : reprend la session déjà ouverte là-bas plutôt que
     * de redemander le mot de passe — les deux sites partagent le même
     * projet Supabase, donc la même session y est valable. Retirés de la
     * barre d'adresse dès qu'on les a lus : ce sont des jetons de connexion,
     * ils n'ont rien à faire dans un lien qui traîne (historique, favoris…).
     */
    const params = new URLSearchParams(window.location.search)
    const accessToken = params.get('access_token')
    const refreshToken = params.get('refresh_token')

    if (accessToken && refreshToken) {
      const url = new URL(window.location.href)
      url.searchParams.delete('access_token')
      url.searchParams.delete('refresh_token')
      window.history.replaceState({}, '', url)

      supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken }).then(({ error }) => {
        if (error) {
          setErreurAuto('Lien de connexion invalide ou expiré.')
          setPoste(null)
          return
        }
        posteConnecte().then(setPoste).catch(() => setPoste(null))
      })
      return
    }

    posteConnecte()
      .then(setPoste)
      .catch(() => setPoste(null))
  }, [])

  if (poste === undefined) return null
  if (!poste) return <Connexion onConnecte={setPoste} erreurInitiale={erreurAuto} />
  // Code e-mail validé mais pas encore la double authentification (page rechargée entre les deux).
  if (direction && poste.mfaRequis) return <Connexion onConnecte={setPoste} directionEnAttente />

  return (
    <BrowserRouter>
      <div className="app">
        <header className="entete">
          <img src={logoTrackLog} alt="Track'Log" className="logo-entete" />
          <nav>
            <NavLink to="/" end>Registre secours</NavLink>
            {/* Main courante de Track'Alerte, lecture seule — postes seulement (voir pages/MainCourante.jsx). */}
            {!direction && <NavLink to="/main-courante">Main courante</NavLink>}
            <NavLink to="/carte">Carte IGN</NavLink>
            <NavLink to="/stats">Stats</NavLink>
          </nav>
          <div className="entete-droite">
            {/* Vue Section (tout ce qu'a fait la section, dans son département et en renfort ailleurs)
                ou vue Département (tout ce qui s'est passé dans son département, toutes sections). */}
            {fSections.departementVue && (
              <div className="bascule-vue-departement" role="group" aria-label="Périmètre affiché">
                <button
                  type="button"
                  className={fSections.vueDepartement ? '' : 'actif'}
                  aria-pressed={!fSections.vueDepartement}
                  onClick={() => fSections.vueDepartement && fSections.basculerVueDepartement()}
                  title="Toutes les interventions de la section, dans son département et hors département"
                >
                  Section
                </button>
                <button
                  type="button"
                  className={fSections.vueDepartement ? 'actif' : ''}
                  aria-pressed={fSections.vueDepartement}
                  onClick={() => !fSections.vueDepartement && fSections.basculerVueDepartement()}
                  title={`Toutes les interventions dans le ${fSections.departementVue}, quelle que soit la section qui les a faites`}
                >
                  Dépt {fSections.departementVue}
                </button>
              </div>
            )}
            {direction ? (
              <SelecteurDirection
                sections={fSections.sections}
                regions={fSections.regions}
                selection={fSections.selection}
                onSelect={fSections.selectionner}
                nomTout={fSections.nomPropre}
              />
            ) : (
              <SelecteurSections
                sections={fSections.sections}
                region={fSections.region}
                selection={fSections.selection}
                onSelect={fSections.selectionner}
                nomPropre={fSections.nomPropre}
                couleurPropre={fSections.couleurPropre}
              />
            )}
            <button
              type="button"
              className="bouton-deconnexion"
              onClick={() => deconnecter().then(() => setPoste(null))}
              title="Déconnexion"
              aria-label="Déconnexion"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3" />
                <path d="M16 17l5-5-5-5" />
                <path d="M21 12H9" />
              </svg>
            </button>
          </div>
        </header>

        {/* La direction n'a pas de « propre section » vers laquelle revenir. */}
        <GardeInactivite
          actif={!direction && fSections.selection != null}
          nomSection={poste.nom}
          onExpiration={fSections.reinitialiser}
        />

        <main>
          {direction && !fSections.pret ? (
            <p className="aide">{fSections.erreurSections ?? 'Chargement des sections…'}</p>
          ) : (
            <Routes>
              <Route path="/" element={<Registre poste={poste} fSections={fSections} />} />
              <Route path="/carte" element={<CarteIGN poste={poste} fSections={fSections} />} />
              <Route path="/stats" element={<Stats poste={poste} fSections={fSections} />} />
              {!direction && <Route path="/main-courante" element={<MainCourante poste={poste} />} />}
            </Routes>
          )}
        </main>
      </div>
    </BrowserRouter>
  )
}
