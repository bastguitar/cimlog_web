import { useEffect, useRef, useState } from 'react'

/**
 * Menu d'affichage d'un compte DIRECTION (voir useFiltreDirection) : toutes ses
 * régions, une région entière, ou une section précise — classées par région.
 * Mêmes classes que SelecteurSections, pour garder le même aspect.
 */
export default function SelecteurDirection({ sections, regions, selection, onSelect, nomTout }) {
  const [ouvert, setOuvert] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!ouvert) return
    const fermerSiExterieur = (e) => {
      if (!ref.current?.contains(e.target)) setOuvert(false)
    }
    document.addEventListener('mousedown', fermerSiExterieur)
    return () => document.removeEventListener('mousedown', fermerSiExterieur)
  }, [ouvert])

  const regionChoisie = selection?.startsWith('REGION:') ? selection.slice('REGION:'.length) : null
  const etiquette = !selection
    ? nomTout
    : regionChoisie
      ? `CRS ${regionChoisie}`
      : (sections.find((s) => s.code === selection)?.nom ?? selection)

  const choisir = (code) => {
    onSelect(code)
    setOuvert(false)
  }

  const option = (code, libelle, pastille, retrait = false) => (
    <button
      key={code ?? 'tout'}
      type="button"
      className={`option-menu-sections${selection === code ? ' active' : ''}${retrait ? ' option-retrait' : ''}`}
      onClick={() => choisir(code)}
    >
      {pastille}
      {libelle}
    </button>
  )

  return (
    <div className="menu-sections menu-direction" ref={ref}>
      <span className="badge-direction" title="Compte direction — consultation seulement">
        Direction · lecture seule
      </span>
      <button
        type="button"
        className={selection ? 'bouton-sections actif' : 'bouton-sections'}
        onClick={() => setOuvert((o) => !o)}
        title="Choisir ce qui est affiché"
      >
        {etiquette}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {ouvert && (
        <div className="liste-menu-sections">
          {option(null, nomTout, <span className="point-section point-section-region" />)}
          {regions.map((region) => [
            option(`REGION:${region}`, `CRS ${region}`, <span className="point-section point-section-region" />),
            ...sections
              .filter((s) => s.region === region)
              .map((s) => option(s.code, s.nom, <span className="point-section" style={{ background: s.couleur }} />, true)),
          ])}
        </div>
      )}
    </div>
  )
}
