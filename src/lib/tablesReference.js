import { supabase } from './supabase'

/**
 * Tables de référence lues dans Grist (demandé le 16/12/2026) : postes, destinations d'évacuation
 * et annuaire (avec grade et nom de section). Supabase en reste la source : la fonction grist les
 * recopie dans Grist (synchroniserReferentiels, job planifié, voir sql/referentiels_grist.sql) pour
 * que Track'Log puisse un jour quitter Supabase en n'y laissant que l'identification (projet
 * d'hébergement sur l'intranet police).
 *
 * Un seul appel par session, partagé par tous les écrans. S'il échoue (fonction pas encore
 * redéployée, synchro pas encore passée, Grist indisponible), on obtient null et chaque appelant
 * relit Supabase exactement comme avant : la transition ne dégrade rien. L'échec est gardé une
 * minute, pour ne pas relancer à chaque écran un appel voué à échouer.
 *
 * Les lignes ont les noms de colonnes de Supabase (code, nom, region…), pour que le reste de
 * l'appli les traite sans changement.
 */
let promesseTables = null

export function tablesReference() {
  if (!promesseTables) {
    promesseTables = supabase.functions
      .invoke('grist', { body: { action: 'tablesReference', params: {} } })
      .then(({ data, error }) => {
        if (error) throw error
        if (!data?.ok) throw new Error(data?.motif ?? 'réponse invalide')
        return { sections: data.sections, destinations: data.destinations, annuaire: data.annuaire }
      })
      .catch((e) => {
        console.warn('Tables de référence Grist indisponibles, lecture dans Supabase :', e.message)
        // Nouvel essai possible une minute plus tard (connexion pas encore établie, Grist lent…).
        setTimeout(() => {
          promesseTables = null
        }, 60_000)
        return null
      })
  }
  return promesseTables
}

/** Tri alphabétique à la française, comme les « order by nom » de Supabase. */
export const parNom = (a, b) => String(a.nom ?? '').localeCompare(String(b.nom ?? ''), 'fr')
