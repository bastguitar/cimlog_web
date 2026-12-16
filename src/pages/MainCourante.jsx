import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CalendrierSemaines, { ChampDateSemaines } from '../components/mc/CalendrierSemaines'
import { debutSemaine } from '../lib/semaines'
import {
  chargerMainCourante,
  couleurFilIntervention,
  couleurPoste,
  couleurProgression,
  debutDuJour,
  effectifsParRole,
  estCloture,
  estEtape,
  estMentionSG,
  progressionSecours,
  sansCodePostal,
  teintesInterventions,
  texteAffiche,
  texteLigneMc,
} from '../lib/mainCourante'
import './MainCourante.css'

/**
 * Main courante de Track'Alerte, en LECTURE SEULE (demandé le 16/12/2026) : remplace l'export PDF
 * de Track'Alerte pour relire une journée ou une période. Même dessin et même circulation que la
 * main courante plein écran du poste (track-alerte/src/components/MainCouranteJour.jsx, dont ce
 * fichier reprend l'affichage) : jour par jour ou sur une période, calendrier des semaines
 * d'alerte, vue synoptique, pastilles par intervention et SG, autres postes de la section quand la
 * main courante y est regroupée (Lannemezan). Rien ne s'écrit d'ici : ni message, ni statut, ni
 * modification, ni pouce — on écrit dans Track'Alerte.
 *
 * Lue dans la copie Grist (voir src/lib/mainCourante.js), refaite toutes les 5 minutes : le jour
 * même, ce qui vient d'être écrit dans Track'Alerte arrive ici avec ce délai. Réservée aux postes :
 * pas d'onglet pour le compte direction (App.jsx), que la fonction grist refuse de toute façon.
 */

const STATUTS_SECOURS = { brouillon: '#64748b', en_cours: '#16a34a', terminee: '#dc2626' }

/** Relecture automatique le jour même — la copie Grist n'avance que toutes les 5 minutes. */
const RELECTURE_MS = 60_000

const formatHeure = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

const styleMentionPoste = (mention) => {
  const couleur = couleurPoste(mention)
  return couleur ? { color: couleur, fontWeight: 700 } : undefined
}

function formatJour(d) {
  if (d.getTime() === debutDuJour().getTime()) return 'Aujourd’hui'
  const hier = debutDuJour()
  hier.setDate(hier.getDate() - 1)
  if (d.getTime() === hier.getTime()) return 'Hier'
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
}

const msJusquAMinuit = () => {
  const minuit = debutDuJour()
  minuit.setDate(minuit.getDate() + 1)
  return minuit.getTime() - Date.now()
}

/** Fait défiler jusqu'à la fin de la liste qui contient `ancre` — et rien d'autre (pas la page). */
function defilerListeEnBas(ancre) {
  for (let el = ancre?.parentElement; el && el !== document.body; el = el.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) {
      if (el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight
      return
    }
  }
}

/** Fait défiler jusqu'au message cité et le fait clignoter un instant. */
function allerAuMessage(idElement) {
  const cible = document.getElementById(idElement)
  if (!cible) return
  cible.scrollIntoView({ block: 'center', behavior: 'smooth' })
  cible.classList.add('mct-message-retrouve')
  setTimeout(() => cible.classList.remove('mct-message-retrouve'), 1600)
}

export default function MainCourante({ poste }) {
  const [messages, setMessages] = useState([])
  const [postes, setPostes] = useState([]) // postes lisibles : le sien d'abord
  const [posteCode, setPosteCode] = useState(poste?.code ?? null)
  const [erreur, setErreur] = useState(null)
  const [chargement, setChargement] = useState(true)

  const [jour, setJour] = useState(() => debutDuJour())
  const aujourdhui = jour.getTime() === debutDuJour().getTime()
  const [modeAffichage, setModeAffichage] = useState('jour')
  const [periodeDebut, setPeriodeDebut] = useState(() => debutSemaine(new Date()))
  const [periodeFin, setPeriodeFin] = useState(() => debutDuJour())
  const enPeriode = modeAffichage === 'periode'
  const [vueSynoptique, setVueSynoptique] = useState(false)
  const [calendrierOuvert, setCalendrierOuvert] = useState(false)
  const fermerCalendrier = useCallback(() => setCalendrierOuvert(false), [])

  // 'moi' (ce poste), un autre poste, ou 'tous' — seulement là où la main courante est regroupée.
  const [filtrePostes, setFiltrePostes] = useState('moi')
  // Pastille choisie en bas : 'tous', 'sg' (mentions de service général) ou l'id d'un secours.
  const [vue, setVue] = useState('tous')
  const [effectifs, setEffectifs] = useState(new Map()) // code → [[rôle, noms]]

  const finListe = useRef(null)
  const idLigne = (id) => `mct-ligne-${id}`

  const codesAffiches = useMemo(() => {
    if (filtrePostes === 'tous') return postes.map((p) => p.code)
    if (filtrePostes === 'moi') return posteCode ? [posteCode] : []
    return [filtrePostes]
  }, [filtrePostes, postes, posteCode])
  const autresPostes = codesAffiches.some((c) => c !== posteCode)
  const nomPoste = (code) => postes.find((p) => p.code === code)?.nom ?? texteAffiche(code)
  const posteDuMessage = (m) => m.postes?.find((c) => codesAffiches.includes(c)) ?? m.squadCode

  // Bornes affichées : un jour (aujourd'hui sans borne haute, avec les secours encore ouverts des
  // jours précédents — c'est le serveur qui les ajoute) ou une période, fin incluse.
  const charger = useCallback(
    async (silencieux = false) => {
      if (!silencieux) setChargement(true)
      let debut, fin
      if (enPeriode) {
        debut = periodeDebut
        fin = new Date(periodeFin)
        fin.setDate(fin.getDate() + 1)
      } else {
        debut = jour
        fin = null
        if (jour.getTime() !== debutDuJour().getTime()) {
          fin = new Date(jour)
          fin.setDate(fin.getDate() + 1)
        }
      }
      try {
        const r = await chargerMainCourante({ postes: codesAffiches, debut, fin })
        setMessages(r.messages)
        setPostes(r.postes)
        setPosteCode(r.poste)
        setErreur(null)
      } catch (e) {
        setErreur(
          /no such table/i.test(e.message)
            ? 'La main courante n’a pas encore été recopiée depuis Track’Alerte.'
            : e.message
        )
      } finally {
        setChargement(false)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enPeriode, periodeDebut, periodeFin, jour, codesAffiches.join(',')]
  )

  useEffect(() => {
    charger()
    // Un jour passé ou une période ne bougent plus : une seule lecture suffit.
    if (!aujourdhui || enPeriode) return undefined
    const minuteur = setInterval(() => {
      if (!document.hidden) charger(true)
    }, RELECTURE_MS)
    return () => clearInterval(minuteur)
  }, [charger, aujourdhui, enPeriode])

  // Effectifs de permanence de chaque poste affiché, le jour regardé (mode Jour seulement).
  useEffect(() => {
    if (enPeriode || codesAffiches.length === 0) return undefined
    let vivant = true
    Promise.all(codesAffiches.map((c) => effectifsParRole(c, jour).then((r) => [c, r]))).then(
      (paires) => vivant && setEffectifs(new Map(paires))
    )
    return () => {
      vivant = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enPeriode, jour, codesAffiches.join(',')])

  // Passage de minuit, page laissée ouverte : si l'on regardait aujourd'hui, on suit le nouveau jour.
  const [minuit, setMinuit] = useState(0)
  useEffect(() => {
    const minuteur = setTimeout(() => {
      const nouveau = debutDuJour()
      const veille = new Date(nouveau)
      veille.setDate(veille.getDate() - 1)
      setJour((j) => (j.getTime() === veille.getTime() ? nouveau : j))
      setPeriodeFin((f) => (f.getTime() === veille.getTime() ? nouveau : f))
      setMinuit((n) => n + 1)
    }, msJusquAMinuit() + 1000)
    return () => clearTimeout(minuteur)
  }, [minuit])

  // Une pastille de secours qui n'existe plus dans ce qui est affiché revient sur « Tous ».
  useEffect(() => {
    if (vue !== 'tous' && vue !== 'sg' && !messages.some((m) => String(m.eventId) === vue)) setVue('tous')
  }, [messages, vue])

  const messageParId = useMemo(() => new Map(messages.map((m) => [m.idStatus, m])), [messages])
  // Teintes sur TOUS les messages chargés : un filtre ne doit pas changer les couleurs.
  const teintes = useMemo(() => teintesInterventions(messages.map((m) => m.eventId)), [messages])

  const messagesFiltres = useMemo(() => {
    if (vue === 'tous') return messages
    if (vue === 'sg') return messages.filter((m) => estMentionSG(m.content))
    return messages.filter((m) => String(m.eventId) === vue)
  }, [messages, vue])

  // Le plus récent en bas, sous les yeux, comme un fil de discussion.
  useEffect(() => {
    if (!vueSynoptique) defilerListeEnBas(finListe.current)
  }, [messagesFiltres.length, jour, vueSynoptique])

  // Secours présents dans ce qui est affiché, pour les pastilles : en cours d'abord, puis les plus
  // récents — même ordre que Track'Alerte.
  const secours = useMemo(() => {
    const parId = new Map()
    for (const m of messages) {
      if (m.eventId == null) continue
      if (!parId.has(m.eventId)) {
        parId.set(m.eventId, {
          id: m.eventId,
          localId: m.localId,
          com: m.com,
          lieu: m.lieu,
          statut: m.statut,
          squadCode: m.eventSquadCode,
          debut: m.createdAt,
          dernierStatut: null,
        })
      }
      const cle = m.type === 'status' && !m.barre ? m.content.split(' ')[0] : null
      if (cle && estEtape(cle)) parId.get(m.eventId).dernierStatut = cle
    }
    return [...parId.values()].sort((a, b) => {
      const aClo = a.statut === 'terminee'
      const bClo = b.statut === 'terminee'
      if (aClo !== bClo) return aClo ? 1 : -1
      return new Date(b.debut).getTime() - new Date(a.debut).getTime()
    })
  }, [messages])

  const changerJour = (delta) =>
    setJour((j) => {
      const d = new Date(j)
      d.setDate(d.getDate() + delta)
      return d
    })

  return (
    <section className="mct-panneau-main-courante">
      <div className="mct-entete-panneau-mc">
        <button type="button" className="mct-bouton-synoptique-mc" onClick={() => setVueSynoptique((v) => !v)}>
          {vueSynoptique ? 'Vue chronologique' : 'Vue synoptique'}
        </button>
        <span className="mct-titre-panneau-mc mct-nav-jour-mc">
          {modeAffichage === 'jour' ? (
            <>
              <button type="button" className="mct-fleche-jour-mc" onClick={() => changerJour(-1)} aria-label="Jour précédent">
                ‹
              </button>
              <span className="mct-etiquette-jour-mc">{formatJour(jour)}</span>
              <button
                type="button"
                className="mct-fleche-jour-mc"
                onClick={() => changerJour(1)}
                disabled={aujourdhui}
                aria-label="Jour suivant"
              >
                ›
              </button>
              <span className="mct-calendrier-jour-mc">
                <button
                  type="button"
                  className="mct-bouton-calendrier-mc"
                  onClick={() => setCalendrierOuvert((o) => !o)}
                  aria-label="Aller à une date"
                  aria-expanded={calendrierOuvert}
                  title="Aller à une date"
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3.5" y="5" width="17" height="16" rx="2" />
                    <path d="M3.5 9.5h17" />
                    <path d="M8 3v4M16 3v4" />
                  </svg>
                </button>
                {calendrierOuvert && (
                  <CalendrierSemaines
                    valeur={jour}
                    max={debutDuJour()}
                    onChoisir={(d) => {
                      setJour(d)
                      setCalendrierOuvert(false)
                    }}
                    onFermer={fermerCalendrier}
                  />
                )}
              </span>
              <span className="mct-bascule-mode-mc">
                <button type="button" className="actif" onClick={() => setModeAffichage('jour')}>
                  Jour
                </button>
                <button type="button" onClick={() => setModeAffichage('periode')}>
                  Période
                </button>
              </span>
              {!aujourdhui && (
                <button type="button" className="mct-bouton-aujourdhui-mc" onClick={() => setJour(debutDuJour())}>
                  Aujourd’hui
                </button>
              )}
            </>
          ) : (
            <span className="mct-periode-jour-mc">
              <ChampDateSemaines libelle="Début de la période" valeur={periodeDebut} max={periodeFin} onChange={setPeriodeDebut} />
              <span aria-hidden="true">→</span>
              <ChampDateSemaines
                libelle="Fin de la période"
                valeur={periodeFin}
                min={periodeDebut}
                max={debutDuJour()}
                onChange={setPeriodeFin}
              />
              <span className="mct-bascule-mode-mc">
                <button type="button" onClick={() => setModeAffichage('jour')}>
                  Jour
                </button>
                <button type="button" className="actif" onClick={() => setModeAffichage('periode')}>
                  Période
                </button>
              </span>
            </span>
          )}
        </span>
        {postes.length > 1 && (
          <select
            className="mct-filtre-postes-mc"
            value={filtrePostes}
            onChange={(e) => setFiltrePostes(e.target.value)}
            aria-label="Main courante affichée"
          >
            <option value="moi">{nomPoste(posteCode)} (ce poste)</option>
            {postes
              .filter((p) => p.code !== posteCode)
              .map((p) => (
                <option key={p.code} value={p.code}>
                  {p.nom}
                </option>
              ))}
            <option value="tous">Tous les postes</option>
          </select>
        )}
        <span
          className="mct-info-copie-mc"
          title="Copie de la main courante de Track’Alerte, refaite toutes les 5 minutes. On écrit dans Track’Alerte."
        >
          Lecture seule
        </span>
      </div>

      {vueSynoptique ? (
        <VueSynoptique
          messages={messagesFiltres}
          teintes={teintes}
          estAujourdhui={aujourdhui && !enPeriode}
          erreur={erreur}
          chargement={chargement}
        />
      ) : (
        <>
          {!enPeriode &&
            codesAffiches.map((c) => (
              <div className="mct-bloc-effectifs-mc lecture-seule" key={`effectifs-${c}`}>
                <span className="mct-etiquette-effectifs-mc" style={autresPostes ? styleMentionPoste(c) : undefined}>
                  {autresPostes ? `Effectifs — ${nomPoste(c)}` : 'Effectifs de permanence'}
                </span>
                {(effectifs.get(c) ?? []).length === 0 ? (
                  <span className="mct-groupe-effectif-mc aucun">effectifs non saisis</span>
                ) : (
                  effectifs.get(c).map(([role, noms]) => (
                    <span className="mct-groupe-effectif-mc" key={role}>
                      <span className="mct-role-effectif-mc">{role}</span>
                      {noms.join(', ')}
                    </span>
                  ))
                )}
              </div>
            ))}

          <div className="mct-liste-main-courante">
            {erreur && <p className="erreur">{erreur}</p>}
            {!erreur && chargement && messages.length === 0 && <p className="aide">Chargement…</p>}
            {!erreur && !chargement && messagesFiltres.length === 0 && (
              <p className="aide">
                {enPeriode ? 'Aucun message sur cette période.' : aujourdhui ? 'Aucun message aujourd’hui.' : 'Aucun message ce jour-là.'}
              </p>
            )}
            <ul>
              {messagesFiltres.map((m) => (
                <li key={m.idStatus} id={idLigne(m.idStatus)} className={m.barre ? 'mct-mc-rayee' : undefined}>
                  <div
                    className="mct-ligne-mc mct-ligne-mc-generale"
                    style={{ '--fil-intervention': couleurFilIntervention(m.eventId, teintes) }}
                  >
                    <span className="mct-heure-mc">
                      <time>{formatHeure(m.createdAt)}</time>
                    </span>
                    <span className="mct-secours-mc">
                      <span className="mct-ligne-numero-commune-mc">
                        {m.eventId != null ? (
                          <span className="mct-numero-mc pastille" style={{ background: couleurFilIntervention(m.eventId, teintes) }}>
                            n°{m.localId ?? '—'}
                          </span>
                        ) : (
                          <span className="mct-numero-mc general">Général</span>
                        )}
                        {m.com && <span className="mct-commune-mc">{sansCodePostal(m.com)}</span>}
                      </span>
                      {m.activity && <span className="mct-activite-mc">{m.activity}</span>}
                    </span>
                    {/* Ligne d'alerte (« Système ») : le poste qui a pris l'alerte, pas « Système ». */}
                    <span className="mct-origine-mc">
                      <span style={styleMentionPoste(m.origin === 'Système' ? m.squadCode : m.origin)}>
                        {texteAffiche(m.origin === 'Système' ? m.squadCode : m.origin) || ''}
                      </span>
                      {autresPostes && (
                        <span className="mct-poste-mc" style={styleMentionPoste(posteDuMessage(m))}>
                          {nomPoste(posteDuMessage(m))}
                        </span>
                      )}
                    </span>
                    <span className="mct-message-mc">
                      <ContenuMessageMc
                        m={m}
                        cite={
                          m.reponseA != null
                            ? { message: messageParId.get(m.reponseA), aller: () => allerAuMessage(idLigne(m.reponseA)) }
                            : null
                        }
                      />
                    </span>
                  </div>
                </li>
              ))}
              <li ref={finListe} className="mct-fin-mc" />
            </ul>
          </div>
        </>
      )}

      {/* Pied : les pastilles de Track'Alerte, pour filtrer seulement (pas de zone d'écriture). */}
      <div className="mct-composer-mc">
        <div className="mct-pastilles-cible-mc" role="tablist" aria-label="Afficher">
          <button type="button" className={vue === 'tous' ? 'mct-pastille-cible-mc actif' : 'mct-pastille-cible-mc'} onClick={() => setVue('tous')}>
            Tous
          </button>
          <button
            type="button"
            className={vue === 'sg' ? 'mct-pastille-cible-mc mct-pastille-sg-mc actif' : 'mct-pastille-cible-mc mct-pastille-sg-mc'}
            title="N’afficher que les mentions de service général"
            onClick={() => setVue('sg')}
          >
            SG
          </button>
          {secours.map((s) => (
            <button
              key={s.id}
              type="button"
              className={vue === String(s.id) ? 'mct-pastille-cible-mc actif' : 'mct-pastille-cible-mc'}
              style={{ '--couleur-secours': couleurProgression(progressionSecours(s.statut, s.dernierStatut)) }}
              onClick={() => setVue(String(s.id))}
            >
              {autresPostes && s.squadCode && s.squadCode !== posteCode && (
                <span className="mct-poste-pastille-mc">{nomPoste(s.squadCode)} · </span>
              )}
              n°{s.localId ?? '—'} — {(s.com ? sansCodePostal(s.com) : '') || s.lieu || 'sans titre'}
            </button>
          ))}
        </div>
        <p className="mct-aide-jour-passe">
          Lecture seule — main courante de Track’Alerte, recopiée toutes les 5 minutes. On écrit dans Track’Alerte.
        </p>
      </div>
    </section>
  )
}

/** Clôture en rouge, étape terrain en gras, mention SG en rouge sombre — comme Track'Alerte. */
function classeContenu(m) {
  if (estCloture(m)) return 'mct-contenu-mc cloture'
  if (m.type === 'status' && estEtape(m.content.split(' ')[0])) return 'mct-contenu-mc etape'
  if (estMentionSG(m.content)) return 'mct-contenu-mc mention-sg'
  return 'mct-contenu-mc'
}

function ContenuMessageMc({ m, cite = null }) {
  if (m.origin === 'Système') return <ContenuNouvelleAlerte content={m.content} moyensEngages={m.moyensEngages} />
  return (
    <span className={classeContenu(m)}>
      {cite && <CitationMc message={cite.message} onClick={cite.aller} />}
      {texteLigneMc(m)}
      <EquipeStatutMc m={m} />
      <ReactionsMc reactions={m.reactions} />
    </span>
  )
}

/** Équipe d'un statut sur un secours à plusieurs équipes : « Terrestre · Dupont, Martin ». */
function EquipeStatutMc({ m }) {
  if (m.type !== 'status' || !m.equipe) return null
  const membres = m.equipeMembres ?? []
  return (
    <span className={`mct-equipe-statut-mc ${m.equipe.startsWith('Hélico') ? 'helico' : 'terrestre'}`}>
      <strong>{m.equipe}</strong>
      {membres.length > 0 && <span className="membres"> · {membres.join(', ')}</span>}
    </span>
  )
}

/** Pouces posés depuis l'appli secouristes (ou le poste), en clair : « 👍 BOIS, ASTOUL ». */
const SENS = [
  { sens: 'haut', emoji: '👍' },
  { sens: 'bas', emoji: '👎' },
]
const nomCourt = (libelle) => String(libelle).trim().split(/\s+/)[0]
function ReactionsMc({ reactions = [] }) {
  const pouces = SENS.map((p) => ({ ...p, auteurs: reactions.filter((r) => r.sens === p.sens).map((r) => r.auteur) }))
  if (pouces.every((p) => p.auteurs.length === 0)) return null
  return (
    <span className="mct-reactions-mc">
      {pouces.map(
        (p) =>
          p.auteurs.length > 0 && (
            <span key={p.sens} className="mct-reaction-mc" title={p.auteurs.join(', ')}>
              {p.emoji} {p.auteurs.slice(0, 3).map(nomCourt).join(', ')}
              {p.auteurs.length > 3 && ` +${p.auteurs.length - 3}`}
            </span>
          )
      )}
    </span>
  )
}

/** Citation du message auquel celui-ci répond ; un clic y emmène. */
function CitationMc({ message, onClick }) {
  return (
    <span
      className="mct-citation-mc"
      role="button"
      tabIndex={0}
      title="Voir le message d'origine"
      onClick={(e) => {
        e.stopPropagation()
        onClick?.()
      }}
      onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
    >
      <span className="mct-texte-citation-mc">
        {message ? (
          <>
            <strong>
              {texteAffiche(message.origin) || 'Poste'}
              <time>{formatHeure(message.createdAt)}</time>
            </strong>
            <span>{message.content.length > 140 ? `${message.content.slice(0, 140)}…` : message.content}</span>
          </>
        ) : (
          <em>Réponse à un message qui n’est plus affiché</em>
        )}
      </span>
    </span>
  )
}

/**
 * Ligne d'alerte (« Système ») : une carte à part, moyens engagés et médicalisation en pastilles —
 * reprise de ContenuNouvelleAlerte.jsx (Track'Alerte).
 */
const SUFFIXES_MEDICALISATION = ['secours médicalisé', 'secours non médicalisé', 'médicalisation non précisée']

function separerEnteteAlerte(content, moyensEngages) {
  const regulation = content.startsWith('RÉGULATION ALERTE')
  let texte = content.replace(/^(ALERTE SECOURS|RÉGULATION ALERTE) n°\S+ - /, '')
  let medicalisation = null
  for (const suffixe of SUFFIXES_MEDICALISATION) {
    if (texte.endsWith(` - ${suffixe}`)) {
      texte = texte.slice(0, -(suffixe.length + 3))
      medicalisation = suffixe
      break
    }
  }
  if (regulation) {
    const [avant, apres] = texte.split(' - Décision : ')
    const [decision, finalite] = (apres ?? '').split(' - Finalité : ')
    return { texte: avant, medicalisation, moyens: null, regulation, decision: decision || null, finalite: finalite || null }
  }
  const moyensTexte = moyensEngages?.length > 0 ? moyensEngages.join(', ') : null
  if (moyensTexte && texte.endsWith(` - ${moyensTexte}`)) texte = texte.slice(0, -(moyensTexte.length + 3))
  return { texte, medicalisation, moyens: moyensTexte, regulation: false, decision: null, finalite: null }
}

function ContenuNouvelleAlerte({ content, moyensEngages }) {
  const { texte, medicalisation, moyens, regulation, decision, finalite } = separerEnteteAlerte(content, moyensEngages)
  return (
    <span className="mct-contenu-mc systeme">
      <span className={regulation ? 'mct-etiquette-nouvelle-alerte regulation' : 'mct-etiquette-nouvelle-alerte'}>
        {regulation ? 'Régulation alerte' : 'Alerte'}
      </span>
      {texte}
      {decision && (
        <>
          {' — '}
          <strong className="mct-decision-regulation">Décision : {decision}</strong>
        </>
      )}
      {finalite && (
        <>
          {' — '}
          <strong className="mct-decision-regulation">Finalité : {finalite}</strong>
        </>
      )}
      {moyens && <span className="mct-badge-moyens-engages">{moyens}</span>}
      {medicalisation && (
        <span
          className={
            medicalisation === 'secours médicalisé'
              ? 'mct-badge-medicalisation med'
              : medicalisation === 'secours non médicalisé'
                ? 'mct-badge-medicalisation non-med'
                : 'mct-badge-medicalisation inconnue'
          }
        >
          {medicalisation === 'secours médicalisé'
            ? 'Médicalisé'
            : medicalisation === 'secours non médicalisé'
              ? 'Non médicalisé'
              : 'Médicalisation ?'}
        </span>
      )}
    </span>
  )
}

/** Heure pleine contenant `instant` (ms). */
function heurePleine(instant) {
  const d = new Date(instant)
  d.setMinutes(0, 0, 0)
  return d.getTime()
}

/**
 * Vue synoptique : une colonne par intervention (dans l'ordre de leur alerte), regroupées par
 * heure sur des lignes communes — pour voir quelles interventions se sont chevauchées. Les
 * messages généraux n'y ont pas de colonne. Reprise de Track'Alerte.
 */
function VueSynoptique({ messages, teintes, estAujourdhui, erreur, chargement }) {
  const colonnes = useMemo(() => {
    const parEvent = new Map()
    for (const m of messages) {
      if (m.eventId == null) continue
      if (!parEvent.has(m.eventId)) {
        parEvent.set(m.eventId, { eventId: m.eventId, localId: m.localId, com: m.com, activity: m.activity, statut: m.statut, messages: [] })
      }
      parEvent.get(m.eventId).messages.push(m)
    }
    const liste = [...parEvent.values()]
    for (const c of liste) {
      c.messages.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
      c.parHeure = new Map()
      for (const m of c.messages) {
        const cle = heurePleine(new Date(m.createdAt).getTime())
        if (!c.parHeure.has(cle)) c.parHeure.set(cle, [])
        c.parHeure.get(cle).push(m)
      }
    }
    liste.sort((a, b) => new Date(a.messages[0].createdAt) - new Date(b.messages[0].createdAt))
    return liste
  }, [messages])

  if (erreur) {
    return (
      <div className="mct-vue-synoptique">
        <p className="erreur">{erreur}</p>
      </div>
    )
  }
  if (colonnes.length === 0) {
    return (
      <div className="mct-vue-synoptique">
        <p className="aide">{chargement ? 'Chargement…' : 'Aucune intervention à afficher sur cette période.'}</p>
      </div>
    )
  }

  const instants = colonnes.flatMap((c) => c.messages.map((m) => new Date(m.createdAt).getTime()))
  const debut = heurePleine(Math.min(...instants))
  const dernier = estAujourdhui ? Math.max(...instants, Date.now()) : Math.max(...instants)
  const fin = heurePleine(dernier)
  const heures = []
  for (let h = debut; h <= fin; h += 3600000) heures.push(h)

  return (
    <div className="mct-vue-synoptique">
      <div className="mct-grille-synoptique" style={{ gridTemplateColumns: `4rem repeat(${colonnes.length}, 12rem)` }}>
        <div className="mct-cellule-coin-synoptique">Heure</div>
        {colonnes.map((c) => (
          <div key={c.eventId} className="mct-entete-colonne-synoptique" style={{ borderTopColor: STATUTS_SECOURS[c.statut] }}>
            <span className="mct-badge-colonne-synoptique" style={{ background: couleurFilIntervention(c.eventId, teintes) }}>
              n°{c.localId ?? '—'}
            </span>
            <span className="mct-lieu-colonne-synoptique">{sansCodePostal(c.com) || 'sans titre'}</span>
            {c.activity && <span className="mct-activite-colonne-synoptique">{c.activity}</span>}
          </div>
        ))}
        {heures.map((h, i) => (
          <Fragment key={h}>
            <div className={`mct-repere-heure-synoptique ${i % 2 ? 'impair' : ''}`}>
              {new Date(h).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
            </div>
            {colonnes.map((c) => (
              <div key={c.eventId} className={`mct-cellule-synoptique ${i % 2 ? 'impair' : ''}`}>
                {(c.parHeure.get(h) ?? []).map((m) => (
                  <CarteSynoptique key={m.idStatus} m={m} />
                ))}
              </div>
            ))}
          </Fragment>
        ))}
      </div>
    </div>
  )
}

function CarteSynoptique({ m }) {
  if (m.origin === 'Système') {
    return (
      <div className="mct-carte-synoptique mct-carte-synoptique-systeme">
        <time>{formatHeure(m.createdAt)}</time>
        <ContenuNouvelleAlerte content={m.content} moyensEngages={m.moyensEngages} />
      </div>
    )
  }
  return (
    <div className="mct-carte-synoptique">
      <time>{formatHeure(m.createdAt)}</time>
      <span className={classeContenu(m)}>{texteLigneMc(m)}</span>
    </div>
  )
}
