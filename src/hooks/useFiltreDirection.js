import { useCallback, useEffect, useMemo, useState } from 'react'
import { sectionsDesRegions, codesDuGroupe, departementDeSection, departementDe } from '../lib/sections'

/**
 * Filtre d'affichage d'un compte DIRECTION (acces_direction.sql) — même forme
 * de retour que useFiltreSections, pour que Registre, Carte IGN et Stats n'aient
 * rien à savoir de plus. Sélection unique :
 *   null             = toutes ses régions (Alpes + Pyrénées), par défaut ;
 *   'REGION:<nom>'   = une région entière ;
 *   '<code section>' = une section mère (et ses postes rattachés).
 * Bascule « Dépt » disponible dès qu'une section est choisie, comme pour un poste.
 * Toujours en lecture seule (`lectureSeule`) : le serveur refuse de toute façon
 * toute écriture à un compte sans section.
 */
export function useFiltreDirection(poste) {
  const [sections, setSections] = useState([])
  const [erreurSections, setErreurSections] = useState(null)
  const [selection, setSelection] = useState(null)
  const [vueDepartement, setVueDepartement] = useState(false)

  const regions = useMemo(() => poste?.regions ?? [], [poste])

  useEffect(() => {
    setSelection(null)
    setVueDepartement(false)
    if (!poste) {
      setSections([])
      return
    }
    setErreurSections(null)
    sectionsDesRegions(regions)
      .then(setSections)
      .catch((e) => {
        setSections([])
        setErreurSections(e.message)
      })
  }, [poste, regions])

  const regionChoisie = selection?.startsWith('REGION:') ? selection.slice('REGION:'.length) : null
  const sectionChoisie = selection && !regionChoisie ? sections.find((s) => s.code === selection) ?? null : null

  const codesTout = useMemo(() => sections.flatMap((s) => codesDuGroupe(s.code)), [sections])
  const codesSection = useMemo(() => {
    if (regionChoisie) return sections.filter((s) => s.region === regionChoisie).flatMap((s) => codesDuGroupe(s.code))
    if (selection) return codesDuGroupe(selection)
    return codesTout
  }, [selection, regionChoisie, sections, codesTout])

  const departementVue = sectionChoisie ? departementDeSection(sectionChoisie.code) : null
  const enVueDepartement = vueDepartement && departementVue != null
  const codesRequete = enVueDepartement ? codesTout : codesSection

  const filtrerVue = useCallback(
    (evenements) => (enVueDepartement ? evenements.filter((s) => departementDe(s) === departementVue) : evenements),
    [enVueDepartement, departementVue]
  )

  const nomTout = regions.join(' + ') || 'Direction'

  return {
    direction: true,
    lectureSeule: true,
    sections,
    regions,
    // Pages affichées seulement une fois la liste chargée : avant, codesRequete serait vide.
    pret: sections.length > 0,
    erreurSections,
    couleurPropre: null,
    monGroupe: null,
    nomPropre: nomTout,
    toutesSections: sections,
    region: null,
    selection,
    selectionner: (code) => {
      setVueDepartement(false)
      setSelection(code)
    },
    reinitialiser: () => setSelection(null),
    codesRequete,
    filtrerVue,
    departementVue,
    vueDepartement: enVueDepartement,
    basculerVueDepartement: () => setVueDepartement((v) => !v),
    intitule: enVueDepartement
      ? `Département ${departementVue}`
      : regionChoisie
        ? `Région ${regionChoisie}`
        : sectionChoisie
          ? sectionChoisie.nom
          : `Régions ${nomTout}`,
    multiple: !sectionChoisie || enVueDepartement,
    // Carte : cadrer sur les repères affichés dès qu'on regarde plus d'une section.
    cadrageLarge: !sectionChoisie,
    codesATraiter: null,
  }
}
