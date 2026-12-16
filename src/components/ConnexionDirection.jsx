import { useEffect, useRef, useState } from 'react'
import { demanderCode, verifierCode, preparerDoubleAuth, validerDoubleAuth } from '../lib/direction'
import { deconnecter, posteConnecte } from '../lib/session'

/**
 * Connexion DIRECTION — adresse professionnelle -> code reçu par e-mail ->
 * code TOTP (inscription par QR code la première fois). Voir lib/direction.js.
 *
 * `etapeInitiale` = 'mfa' : session déjà ouverte par le code e-mail mais sans
 * double authentification (page rechargée entre les deux) — on reprend là.
 */
export default function ConnexionDirection({ onConnecte, onRetour, etapeInitiale = 'email' }) {
  const [etape, setEtape] = useState(etapeInitiale) // 'email' | 'code' | 'mfa'
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [facteur, setFacteur] = useState(null) // { factorId, nouveau, qr?, secret? }
  const [erreur, setErreur] = useState(null)
  const [enCours, setEnCours] = useState(false)
  const champ = useRef(null)

  useEffect(() => {
    champ.current?.focus()
  }, [etape, facteur])

  useEffect(() => {
    if (etapeInitiale === 'mfa') executer(passerALaDoubleAuth)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function executer(action) {
    setEnCours(true)
    setErreur(null)
    try {
      await action()
    } catch (err) {
      setErreur(err.message)
      setCode('')
    } finally {
      setEnCours(false)
    }
  }

  async function passerALaDoubleAuth() {
    setFacteur(await preparerDoubleAuth())
    setCode('')
    setEtape('mfa')
  }

  const envoyer = (e) => {
    e.preventDefault()
    executer(async () => {
      await demanderCode(email)
      setCode('')
      setEtape('code')
    })
  }

  const validerCodeEmail = (e) => {
    e.preventDefault()
    executer(async () => {
      await verifierCode(email, code)
      // Code valable mais compte sans accès direction (ou désactivé) : on referme la session tout de suite.
      const compte = await posteConnecte().catch(() => null)
      if (!compte?.direction) {
        await deconnecter()
        setEtape('email')
        throw new Error("Ce compte n'a pas d'accès direction.")
      }
      await passerALaDoubleAuth()
    })
  }

  const validerTotp = (e) => {
    e.preventDefault()
    executer(async () => {
      await validerDoubleAuth(facteur.factorId, code)
      const compte = await posteConnecte()
      if (!compte?.direction || compte.mfaRequis) throw new Error('Double authentification non reconnue.')
      onConnecte(compte)
    })
  }

  const retour = () => deconnecter().finally(onRetour)

  return (
    <div className="ecran-connexion">
      {etape === 'email' && (
        <form className="carte-connexion" onSubmit={envoyer}>
          <h1>Track'Log</h1>
          <p className="aide-connexion">Accès direction</p>
          <label>
            <span>Adresse professionnelle</span>
            <input
              ref={champ}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              required
            />
          </label>
          {erreur && <p className="message-erreur">{erreur}</p>}
          <button type="submit" className="bouton-principal" disabled={enCours || !email.trim()}>
            {enCours ? 'Envoi…' : 'Recevoir un code'}
          </button>
          <button type="button" className="lien-connexion" onClick={onRetour}>
            Connexion d'un poste
          </button>
        </form>
      )}

      {etape === 'code' && (
        <form className="carte-connexion" onSubmit={validerCodeEmail}>
          <h1>Track'Log</h1>
          <p className="aide-connexion">
            Si cette adresse a un accès, un code à 6 chiffres vient d'y être envoyé.
          </p>
          <label>
            <span>Code reçu par e-mail</span>
            <input
              ref={champ}
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              required
            />
          </label>
          {erreur && <p className="message-erreur">{erreur}</p>}
          <button type="submit" className="bouton-principal" disabled={enCours || code.length !== 6}>
            {enCours ? 'Vérification…' : 'Valider'}
          </button>
          <button type="button" className="lien-connexion" onClick={() => setEtape('email')}>
            Changer d'adresse ou renvoyer un code
          </button>
        </form>
      )}

      {etape === 'mfa' && (
        <form className="carte-connexion carte-connexion-large" onSubmit={validerTotp}>
          <h1>Track'Log</h1>
          {facteur?.nouveau ? (
            <>
              <p className="aide-connexion">
                Première connexion : scannez ce QR code avec une application d'authentification
                (Google Authenticator, Microsoft Authenticator, FreeOTP…), puis saisissez le code affiché.
              </p>
              <img className="qr-double-auth" src={facteur.qr} alt="QR code de double authentification" />
              <p className="secret-double-auth">
                Ou saisissez la clé : <code>{facteur.secret}</code>
              </p>
            </>
          ) : (
            <p className="aide-connexion">Code de votre application d'authentification</p>
          )}
          {facteur && (
            <label>
              <span>Code à 6 chiffres</span>
              <input
                ref={champ}
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
              />
            </label>
          )}
          {erreur && <p className="message-erreur">{erreur}</p>}
          <button type="submit" className="bouton-principal" disabled={enCours || !facteur || code.length !== 6}>
            {enCours ? 'Vérification…' : 'Se connecter'}
          </button>
          <button type="button" className="lien-connexion" onClick={retour}>
            Annuler
          </button>
        </form>
      )}
    </div>
  )
}
