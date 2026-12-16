import { Component } from 'react'

/**
 * Filet de sécurité de toute l'appli : sans lui, la moindre erreur pendant l'affichage démonte
 * toute la page et ne laisse que le fond (écran noir en mode sombre, signalé le 16/12/2026).
 * Affiche le message d'erreur (à transmettre tel quel) et propose de recharger ; un clic sur
 * « Revenir à l'accueil » repart du Registre, utile si c'est une page précise qui plante.
 */
export default class FiletErreur extends Component {
  state = { erreur: null }

  static getDerivedStateFromError(erreur) {
    return { erreur }
  }

  componentDidCatch(erreur, info) {
    console.error('Track\'Log — erreur d\'affichage', erreur, info?.componentStack)
  }

  render() {
    const { erreur } = this.state
    if (!erreur) return this.props.children
    return (
      <div className="filet-erreur" role="alert">
        <h1>Track'Log n'a pas pu s'afficher</h1>
        <p>Une erreur est survenue. Recharger la page suffit souvent ; sinon, transmettez le message ci-dessous.</p>
        <pre>{`${erreur?.name ?? 'Erreur'} : ${erreur?.message ?? String(erreur)}\nPage : ${window.location.pathname}`}</pre>
        <div className="filet-erreur-actions">
          <button type="button" onClick={() => window.location.reload()}>Recharger</button>
          <button type="button" className="secondaire" onClick={() => window.location.assign('/')}>
            Revenir à l'accueil
          </button>
        </div>
      </div>
    )
  }
}
