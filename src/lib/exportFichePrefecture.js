/**
 * Exports de la fiche préfecture (Fiche A « Accidents en montagne », voir fichePrefecture.js) :
 * PDF à envoyer tel quel, et Excel modifiable (Priscilla peut corriger une case avant l'envoi —
 * les totaux y sont des formules, ils suivent).
 */
import { jsPDF } from 'jspdf'
import { autoTable } from 'jspdf-autotable'
import { ACTIVITES_DECES, CIRCONSTANCES_DECES, COLONNES, INDEX_RECHERCHE_AVALANCHE } from './fichePrefecture'
import { enregistrerPdf } from './exportRegistrePdf'

const NOIR = [23, 23, 28]
const GRIS_FONCE = [90, 90, 96]
const FOND_GRIS = [217, 217, 217]
const MARGE = 10

export const TITRE_FICHE = 'ACCIDENTS EN MONTAGNE'
export const SOUS_TITRE_FICHE = 'Bilan mensuel, hors domaines skiables'
export const PIED_FICHE = 'FICHE A, à adresser à votre préfecture - SIDPC'

/** En-tête du tableau sur 3 lignes, cellules fusionnées comme sur le formulaire papier. */
export const ENTETE = [
  [
    { content: 'Activités', rowSpan: 3 },
    { content: "Nombre d'interventions", colSpan: 7 },
    { content: 'Renseignements sur les victimes', colSpan: 14 },
  ],
  [
    { content: 'par hélicoptère', colSpan: 3 },
    { content: 'terrestres', rowSpan: 2 },
    { content: 'Total', rowSpan: 2 },
    { content: 'Dont : recherche hors avalanches', rowSpan: 2 },
    { content: 'Dont : recherche en avalanches', rowSpan: 2 },
    { content: 'Décédés', colSpan: 2 },
    { content: 'Blessés', rowSpan: 2 },
    { content: 'Disparus', rowSpan: 2 },
    { content: 'Malades', rowSpan: 2 },
    { content: 'Indemnes ou assistés', rowSpan: 2 },
    { content: 'Nationalité', colSpan: 2 },
    { content: 'Âge', colSpan: 4 },
    { content: 'Sexe', colSpan: 2 },
  ],
  [
    'Gendarmerie nationale', 'Sécurité civile', 'Société privée',
    'Traumatiques', 'Non traumatiques',
    'Français', 'Étrangers',
    '< 15 ans', '15 à 30 ans', '31 à 50 ans', '> 50 ans',
    'Masculin', 'Féminin',
  ],
]

const vide = (n) => (n ? String(n) : '')

/** PDF A4 paysage, à la manière du formulaire. */
export function exporterFichePrefecturePdf(fiche, { departement, unite, moisAnnee }) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const largeur = doc.internal.pageSize.getWidth()

  // Cartouches du haut : département / unité à gauche, titre au centre, mois à droite.
  doc.setDrawColor(...NOIR)
  doc.setLineWidth(0.3)
  doc.setTextColor(...NOIR)
  doc.setFont('times', 'bolditalic')
  doc.setFontSize(9)
  doc.rect(MARGE, 8, 80, 8)
  doc.text('DÉPARTEMENT :', MARGE + 2, 13.2)
  doc.setFont('times', 'normal')
  doc.text(departement || '', MARGE + 31, 13.2)
  doc.setFont('times', 'bolditalic')
  doc.rect(MARGE, 18, 80, 11)
  doc.text('Unité de secours en montagne :', MARGE + 2, 22.5)
  doc.setFont('times', 'normal')
  doc.text(doc.splitTextToSize(unite || '', 76)[0] ?? '', MARGE + 2, 27)

  doc.setFillColor(...FOND_GRIS)
  doc.roundedRect(largeur / 2 - 55, 8, 110, 10, 2, 2, 'FD')
  doc.setFont('times', 'bolditalic')
  doc.setFontSize(15)
  doc.setTextColor(...GRIS_FONCE)
  doc.text(TITRE_FICHE, largeur / 2, 15, { align: 'center' })
  doc.setDrawColor(...NOIR)
  doc.roundedRect(largeur / 2 - 35, 20, 70, 9, 2, 2)
  doc.setFontSize(9)
  doc.text(SOUS_TITRE_FICHE, largeur / 2, 25.6, { align: 'center' })

  doc.setFillColor(...FOND_GRIS)
  doc.roundedRect(largeur - MARGE - 62, 10, 62, 13, 2, 2, 'FD')
  doc.setTextColor(...NOIR)
  doc.setFont('times', 'bolditalic')
  doc.text('MOIS, ANNÉE :', largeur - MARGE - 31, 15, { align: 'center' })
  doc.setFont('times', 'normal')
  doc.text(moisAnnee.toUpperCase(), largeur - MARGE - 31, 20, { align: 'center' })

  const largeurLibelle = 30
  // Colonnes aux intitulés longs (« Gendarmerie », « Traumatiques », « avalanches ») un peu plus larges, pour ne pas couper les mots.
  const larges = new Set(['gendarmerie', 'rechercheHorsAvalanche', 'rechercheAvalanche', 'decedeTraumatique', 'decedeNonTraumatique'])
  const largeurLarge = 13
  const largeurCase = (largeur - 2 * MARGE - largeurLibelle - larges.size * largeurLarge) / (COLONNES.length - larges.size)
  const columnStyles = { 0: { cellWidth: largeurLibelle, halign: 'center', fontStyle: 'bold' } }
  COLONNES.forEach((c, j) => (columnStyles[j + 1] = { cellWidth: larges.has(c) ? largeurLarge : largeurCase }))
  const styles = {
    font: 'times',
    fontSize: 9,
    halign: 'center',
    valign: 'middle',
    textColor: NOIR,
    lineColor: NOIR,
    lineWidth: 0.25,
    cellPadding: 0.8,
  }
  // Lignes alternées grises comme sur le formulaire ; case « recherche en avalanches » noircie là où elle ne s'applique pas.
  const colorer = (lignesNoires) => (data) => {
    if (data.section !== 'body') return
    if (data.row.index % 2 === 0) data.cell.styles.fillColor = FOND_GRIS
    if (lignesNoires[data.row.index] && data.column.index === INDEX_RECHERCHE_AVALANCHE + 1) {
      data.cell.styles.fillColor = NOIR
      data.cell.text = ['']
    }
  }

  autoTable(doc, {
    startY: 33,
    margin: { left: MARGE, right: MARGE, bottom: 12 },
    head: ENTETE,
    body: fiche.lignes.map((l) => [l.label, ...COLONNES.map((c) => vide(l.valeurs[c]))]),
    foot: [['TOTAUX', ...COLONNES.map((c) => String(fiche.totaux[c]))]],
    theme: 'grid',
    styles,
    headStyles: { fillColor: 255, textColor: NOIR, fontStyle: 'normal', fontSize: 6, cellPadding: 0.6, minCellHeight: 6 },
    bodyStyles: { minCellHeight: 9.6, fontSize: 9 },
    footStyles: { fillColor: 255, textColor: NOIR, fontStyle: 'bold', minCellHeight: 8 },
    columnStyles,
    didParseCell: (data) => {
      if (data.section === 'head' && data.row.index === 0) {
        data.cell.styles.fontSize = 10
        data.cell.styles.fontStyle = 'italic'
      }
      if (data.section === 'foot' && data.column.index === 0) data.cell.styles.fontStyle = 'bolditalic'
      colorer(fiche.lignes.map((l) => l.noir))(data)
    },
  })

  // Ligne à part : aéronef / ULM / planeur, jamais dans les cases ni dans les totaux.
  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 4,
    margin: { left: MARGE, right: MARGE, bottom: 12 },
    body: [[fiche.sater.label, ...COLONNES.map((c) => vide(fiche.sater.valeurs[c]))]],
    theme: 'grid',
    styles,
    bodyStyles: { minCellHeight: 8 },
    columnStyles,
  })

  doc.setFont('times', 'bolditalic')
  doc.setFontSize(8)
  doc.text(PIED_FICHE, MARGE, doc.lastAutoTable.finalY + 5)

  enregistrerPdf(doc, `Fiche prefecture ${unite ?? ''} ${moisAnnee}`)
}

/**
 * Fiche décès (complément de la fiche B du SNOSM) en PDF A4 paysage, à joindre à la fiche A quand
 * il y a eu des décès dans le mois. Même mise en page que le formulaire papier, sans l'exemple.
 */
export function exporterFicheDecesPdf(lignes, { unite, moisAnnee }) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const largeur = doc.internal.pageSize.getWidth()
  const [mois, annee] = moisAnnee.toUpperCase().split(' ')
  doc.setTextColor(...NOIR)
  doc.setFont('times', 'bold')
  doc.setFontSize(12)
  doc.text("Fiche d'information complémentaire de la fiche B du Système National d'Observation de la Sécurité en Montagne", largeur / 2, 14, { align: 'center' })
  doc.setFontSize(13)
  doc.text("DÉCÈS AU COURS D'ACCIDENTS EN MONTAGNE", largeur / 2, 23, { align: 'center' })
  doc.setFont('times', 'italic')
  doc.setFontSize(11)
  doc.text(`MOIS DE : ${mois ?? ''}`, largeur / 2 - 50, 31)
  doc.text(`ANNÉE : ${annee ?? ''}`, largeur / 2 + 30, 31)

  const styles = { font: 'times', fontSize: 10, halign: 'center', valign: 'middle', textColor: NOIR, lineColor: NOIR, lineWidth: 0.25, cellPadding: 1.2 }
  const date = (iso) => {
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' })
  }
  const corps = lignes.map((l) => [
    l.ordre ?? '', date(l.date), l.commune, l.lieu, l.activite ?? '', l.circonstance ?? '', l.age ?? '', l.sexe, l.nationalite,
    l.traumatique ? 'X' : '', l.traumatique ? '' : 'X',
  ])
  // Quelques lignes vides en plus, comme sur le formulaire (pour compléter à la main au besoin).
  while (corps.length < 6) corps.push(Array(11).fill(''))
  autoTable(doc, {
    startY: 36,
    margin: { left: MARGE, right: MARGE },
    head: [['N° ordre', 'Date', 'Commune', "Lieu de l'accident", 'Activité', 'Circonstances', 'Âge', 'Sexe', 'Nationalité', 'Décédé traumatique', 'Décédé non traumatique']],
    body: corps,
    theme: 'grid',
    styles,
    headStyles: { fillColor: 255, textColor: NOIR, fontStyle: 'normal' },
    bodyStyles: { minCellHeight: 8 },
    columnStyles: { 0: { cellWidth: 15 }, 1: { cellWidth: 20 }, 2: { cellWidth: 35, halign: 'left' }, 3: { cellWidth: 52, halign: 'left' }, 4: { cellWidth: 17 }, 5: { cellWidth: 24 }, 6: { cellWidth: 13 }, 7: { cellWidth: 13 }, 8: { cellWidth: 21 } },
  })

  let y = doc.lastAutoTable.finalY + 5
  doc.setFont('times', 'normal')
  doc.setFontSize(9)
  doc.text("Le N° d'ordre correspond à un évènement prenant en compte une ou plusieurs victimes.", MARGE, y)
  doc.text('Nationalité : F (Français), E (Étrangers).', MARGE, y + 4.5)
  y += 9

  // Légendes : types d'activité (2 colonnes) et circonstances (2 colonnes), côte à côte.
  const legende = (titre, items, x, w) => {
    const moitie = Math.ceil(items.length / 2)
    const body = Array.from({ length: moitie }, (_, i) => [i + 1, items[i], i + moitie + 1 <= items.length ? i + moitie + 1 : '', items[i + moitie] ?? ''])
    autoTable(doc, {
      startY: y,
      margin: { left: x },
      tableWidth: w,
      head: [[{ content: titre, colSpan: 4 }]],
      body,
      theme: 'grid',
      styles: { ...styles, fontSize: 9, cellPadding: 0.8 },
      headStyles: { fillColor: 255, textColor: NOIR, fontStyle: 'bold' },
      columnStyles: { 0: { cellWidth: 9, fontStyle: 'bold' }, 1: { halign: 'left' }, 2: { cellWidth: 9, fontStyle: 'bold' }, 3: { halign: 'left' } },
    })
    return doc.lastAutoTable.finalY
  }
  const bas = Math.max(
    legende("Types d'activité", ACTIVITES_DECES, MARGE, 110),
    legende('Circonstances', CIRCONSTANCES_DECES, MARGE + 125, largeur - 2 * MARGE - 125)
  )
  doc.setFont('times', 'bold')
  doc.setFontSize(9)
  doc.text('Adresser à : SNOSM – ENSA – BP 24   74401 CHAMONIX Cedex     E-mail : snosm@ensa.jeunesse-sports.fr', MARGE, bas + 6)

  enregistrerPdf(doc, `Fiche deces ${unite ?? ''} ${moisAnnee}`)
}

/** Lettre de colonne Excel (1 -> A). */
const lettre = (n) => {
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/** Excel modifiable — mêmes cases que le PDF ; Total et TOTAUX en formules. */
export async function exporterFichePrefectureExcel(fiche, { departement, unite, moisAnnee }) {
  const { default: ExcelJS } = await import('exceljs')
  const classeur = new ExcelJS.Workbook()
  const feuille = classeur.addWorksheet('Fiche A', {
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 1 },
  })
  const nbCol = COLONNES.length + 1
  const der = lettre(nbCol)
  feuille.getColumn(1).width = 26
  for (let i = 2; i <= nbCol; i++) feuille.getColumn(i).width = 10

  const bordure = { style: 'thin', color: { argb: 'FF000000' } }
  const encadrer = (cell) => {
    cell.border = { top: bordure, left: bordure, bottom: bordure, right: bordure }
  }
  const gris = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } }
  const noir = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF000000' } }
  const centre = { horizontal: 'center', vertical: 'middle', wrapText: true }

  // En-tête du formulaire.
  feuille.getCell('A1').value = `DÉPARTEMENT : ${departement ?? ''}`
  feuille.getCell('A2').value = `Unité de secours en montagne : ${unite ?? ''}`
  feuille.mergeCells('A2:E2')
  feuille.mergeCells('H1:O1')
  feuille.getCell('H1').value = TITRE_FICHE
  feuille.getCell('H1').font = { bold: true, italic: true, size: 16 }
  feuille.getCell('H1').alignment = centre
  feuille.mergeCells('H2:O2')
  feuille.getCell('H2').value = SOUS_TITRE_FICHE
  feuille.getCell('H2').font = { bold: true, italic: true }
  feuille.getCell('H2').alignment = centre
  feuille.mergeCells(`R1:${der}1`)
  feuille.getCell('R1').value = 'MOIS, ANNÉE :'
  feuille.getCell('R1').alignment = centre
  feuille.getCell('R1').font = { bold: true, italic: true }
  feuille.mergeCells(`R2:${der}2`)
  feuille.getCell('R2').value = moisAnnee.toUpperCase()
  feuille.getCell('R2').alignment = centre
  for (const a of ['A1', 'A2']) feuille.getCell(a).font = { bold: true }

  // En-tête du tableau (lignes 4 à 6), fusions reprises de ENTETE.
  const L0 = 4
  const occupe = new Set()
  ENTETE.forEach((ligne, r) => {
    let c = 1
    for (const cellule of ligne) {
      while (occupe.has(`${L0 + r}:${c}`)) c++
      const { content, rowSpan = 1, colSpan = 1 } = typeof cellule === 'string' ? { content: cellule } : cellule
      for (let dr = 0; dr < rowSpan; dr++) for (let dc = 0; dc < colSpan; dc++) occupe.add(`${L0 + r + dr}:${c + dc}`)
      if (rowSpan > 1 || colSpan > 1) feuille.mergeCells(L0 + r, c, L0 + r + rowSpan - 1, c + colSpan - 1)
      const cell = feuille.getCell(L0 + r, c)
      cell.value = content
      cell.alignment = centre
      cell.font = r === 0 ? { italic: true, size: 12 } : { size: 9 }
      c += colSpan
    }
  })
  feuille.getRow(L0 + 2).height = 32
  for (let r = L0; r < L0 + 3; r++) for (let c = 1; c <= nbCol; c++) encadrer(feuille.getCell(r, c))

  // Corps : une ligne par activité.
  const iTotal = COLONNES.indexOf('total') + 2
  const premiere = L0 + 3
  fiche.lignes.forEach((l, i) => {
    const r = premiere + i
    const row = feuille.getRow(r)
    row.height = 26
    row.getCell(1).value = l.label
    COLONNES.forEach((col, j) => {
      const cell = row.getCell(j + 2)
      if (j + 2 === iTotal) cell.value = { formula: `SUM(B${r}:E${r})`, result: l.valeurs.total }
      else if (l.noir && j === INDEX_RECHERCHE_AVALANCHE) cell.fill = noir
      else cell.value = l.valeurs[col] || null
    })
    for (let c = 1; c <= nbCol; c++) {
      const cell = row.getCell(c)
      cell.alignment = centre
      encadrer(cell)
      if (i % 2 === 0 && !(l.noir && c === INDEX_RECHERCHE_AVALANCHE + 2)) cell.fill = gris
    }
    row.getCell(1).font = { bold: true, size: 9 }
  })
  const derniere = premiere + fiche.lignes.length - 1

  // TOTAUX en formules.
  const rTot = derniere + 1
  const rowTot = feuille.getRow(rTot)
  rowTot.height = 24
  rowTot.getCell(1).value = 'TOTAUX'
  COLONNES.forEach((col, j) => {
    const L = lettre(j + 2)
    rowTot.getCell(j + 2).value = { formula: `SUM(${L}${premiere}:${L}${derniere})`, result: fiche.totaux[col] }
  })
  for (let c = 1; c <= nbCol; c++) {
    const cell = rowTot.getCell(c)
    cell.alignment = centre
    cell.font = { bold: true, italic: c === 1 }
    cell.border = { top: { style: 'medium' }, left: bordure, bottom: bordure, right: bordure }
  }

  // Ligne à part : ULM (plan SATER), hors totaux.
  const rSater = rTot + 2
  const rowSater = feuille.getRow(rSater)
  rowSater.height = 24
  rowSater.getCell(1).value = fiche.sater.label
  COLONNES.forEach((col, j) => {
    const r = rSater
    rowSater.getCell(j + 2).value =
      j + 2 === iTotal ? { formula: `SUM(B${r}:E${r})`, result: fiche.sater.valeurs.total } : fiche.sater.valeurs[col] || null
  })
  for (let c = 1; c <= nbCol; c++) {
    const cell = rowSater.getCell(c)
    cell.alignment = centre
    encadrer(cell)
  }
  rowSater.getCell(1).font = { bold: true, size: 9 }

  feuille.getCell(`A${rSater + 2}`).value = PIED_FICHE
  feuille.getCell(`A${rSater + 2}`).font = { bold: true, italic: true, size: 9 }

  const tampon = await classeur.xlsx.writeBuffer()
  const blob = new Blob([tampon], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `Fiche prefecture ${unite ?? ''} ${moisAnnee}.xlsx`.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ')
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
