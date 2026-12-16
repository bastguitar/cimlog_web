import { supabase } from './supabase'

/**
 * Accès DIRECTION (16/12/2026) — compte nominatif, lecture seule sur les
 * régions Alpes et Pyrénées. Voir acces_direction.sql pour la règle côté base.
 *
 * Connexion en deux temps, sans mot de passe :
 *   1. un code à 6 chiffres envoyé sur l'adresse professionnelle (pas un lien :
 *      les messageries ministérielles « cliquent » souvent les liens pour les
 *      analyser, ce qui grille un lien à usage unique avant son destinataire) ;
 *   2. un code TOTP (application d'authentification sur téléphone), inscrite à
 *      la première connexion.
 * La base n'ouvre rien tant que l'étape 2 n'est pas faite (aal2 exigé dans
 * direction_regions()) : ces étapes côté navigateur ne sont qu'un parcours,
 * jamais la sécurité elle-même.
 */

const normaliser = (email) => email.trim().toLowerCase()

/** Compte direction du connecté (nom, régions, double authentification faite ?) — null pour un poste. */
export async function accesDirection() {
  const { data, error } = await supabase.rpc('tracklog_ma_direction').maybeSingle()
  if (error || !data) return null
  const { data: niveau } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  return {
    direction: true,
    code: null,
    nom: 'Direction',
    personne: data.nom,
    regions: data.regions ?? [],
    mfaRequis: niveau?.currentLevel !== 'aal2',
  }
}

/**
 * Envoie le code de connexion. `shouldCreateUser: false` : une adresse inconnue
 * ne crée jamais de compte. Même suite à l'écran qu'elle soit connue ou non —
 * inutile d'indiquer à un inconnu quelles adresses ont un accès.
 */
export async function demanderCode(email) {
  const { error } = await supabase.auth.signInWithOtp({
    email: normaliser(email),
    options: { shouldCreateUser: false },
  })
  if (!error) return
  if (['otp_disabled', 'user_not_found', 'signup_disabled'].includes(error.code)) return
  if (error.code === 'over_email_send_rate_limit' || error.status === 429) {
    throw new Error('Trop de demandes de code : réessayez dans quelques minutes.')
  }
  throw new Error(`Envoi du code impossible : ${error.message}`)
}

export async function verifierCode(email, code) {
  const { error } = await supabase.auth.verifyOtp({ email: normaliser(email), token: code.trim(), type: 'email' })
  if (error) throw new Error('Code incorrect ou expiré.')
}

/**
 * Facteur TOTP à valider : celui déjà inscrit, ou une nouvelle inscription
 * (QR code + clé à saisir à la main). Les inscriptions jamais validées (onglet
 * fermé avant le premier code) sont retirées d'abord, sinon elles
 * s'accumulent. Supabase refuse d'inscrire un facteur supplémentaire sans
 * aal2 dès qu'il en existe un validé : quelqu'un qui n'aurait que la boîte
 * mail ne peut pas remplacer le téléphone de la personne.
 */
export async function preparerDoubleAuth() {
  const { data, error } = await supabase.auth.mfa.listFactors()
  if (error) throw new Error(`Double authentification : ${error.message}`)

  const valide = data.totp[0]
  if (valide) return { factorId: valide.id, nouveau: false }

  for (const f of data.all.filter((f) => f.factor_type === 'totp' && f.status !== 'verified')) {
    await supabase.auth.mfa.unenroll({ factorId: f.id })
  }
  const { data: inscription, error: erreurInscription } = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: "Track'Log",
    issuer: "Track'Log",
  })
  if (erreurInscription) throw new Error(`Double authentification : ${erreurInscription.message}`)
  return {
    factorId: inscription.id,
    nouveau: true,
    qr: inscription.totp.qr_code,
    secret: inscription.totp.secret,
  }
}

export async function validerDoubleAuth(factorId, code) {
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() })
  if (error) throw new Error('Code incorrect.')
}
