#!/usr/bin/env node
/**
 * Ajoute dans Grist les colonnes texte des précisions « Autre » (28/11/2026) — à lancer AVANT de
 * redéployer l'Edge Function grist, qui lit ces colonnes : sans elles, toute lecture des
 * interventions échouerait. Sans effet sur une colonne déjà présente (relançable sans risque).
 *
 *   Interventions : SnosmMeteoAutre, SnosmActiviteAutre
 *   Victimes      : SnosmLocalisationBlessureAutre, SnosmTypeBlessureAutre, SnosmCirconstancesListeAutre
 *
 * À lancer sur le vrai document ET sur le document de formation (grist_doc_id_formation,
 * reglages_techniques) s'il est configuré — l'Edge Function lit les deux.
 *
 * Usage :
 *   GRIST_API_KEY=... node scripts/colonnes-precision-autre.mjs [docId ...]
 *     (docId par défaut : 9rMpYraJkSiX, le vrai document)
 */

const COLONNES = {
  Interventions: ['SnosmMeteoAutre', 'SnosmActiviteAutre'],
  Victimes: ['SnosmLocalisationBlessureAutre', 'SnosmTypeBlessureAutre', 'SnosmCirconstancesListeAutre'],
}

const apiKey = process.env.GRIST_API_KEY
if (!apiKey) {
  console.error('Variable d’environnement GRIST_API_KEY manquante — demandez la clé grist_api_key (reglages_techniques) avant de lancer ce script.')
  process.exit(1)
}
const docIds = process.argv.slice(2).length ? process.argv.slice(2) : ['9rMpYraJkSiX']

async function grist(docId, chemin, options = {}) {
  const r = await fetch(`https://grist.numerique.gouv.fr/api/docs/${docId}${chemin}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, ...options.headers },
  })
  const corps = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`Grist ${r.status} : ${JSON.stringify(corps)}`)
  return corps
}

for (const docId of docIds) {
  for (const [table, colonnes] of Object.entries(COLONNES)) {
    const { columns } = await grist(docId, `/tables/${table}/columns`)
    const existantes = new Set(columns.map((c) => c.id))
    const manquantes = colonnes.filter((c) => !existantes.has(c))
    if (manquantes.length === 0) {
      console.log(`${docId} / ${table} : déjà à jour`)
      continue
    }
    await grist(docId, `/tables/${table}/columns`, {
      method: 'POST',
      body: JSON.stringify({ columns: manquantes.map((id) => ({ id, fields: { type: 'Text', label: id } })) }),
    })
    console.log(`${docId} / ${table} : ajouté ${manquantes.join(', ')}`)
  }
}
