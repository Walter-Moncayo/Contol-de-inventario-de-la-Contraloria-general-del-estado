import jsPDF from 'jspdf';
import { CONTRALORIA_SEAL_PNG_DATA_URL } from './contraloriaSealDataUrl';

export interface SolicitudPdfItem {
  codigo: string;
  articulo: string;
  descripcion?: string;
  medida: string;
  cantidad: number;
}

export interface SolicitudPdfData {
  direccionProvincial: string;
  requirente: string;
  recibeNombre?: string;
  entregaNombre?: string;
  solicitudNumero: string;
  fechaSolicitud: string;
  observaciones: string;
  items: SolicitudPdfItem[];
  estadoFirma?: 'PENDIENTE' | 'FIRMADA';
}

function formatDateShort(isoDate?: string): string {
  if (!isoDate) return '';
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  const day = parseInt(m[3], 10);
  const month = parseInt(m[2], 10);
  return `${day}/${month}/${m[1]}`;
}

function formatDatePadded(isoDate?: string): string {
  if (!isoDate) return '';
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function drawContraloriaSeal(
  doc: jsPDF,
  boxLeft: number,
  boxTop: number,
  boxRight: number,
  boxBottom: number
): void {
  const boxW = boxRight - boxLeft;
  const boxH = boxBottom - boxTop;
  // Maintain exact 1:1 aspect ratio matching 225x225 PNG with generous breathing room
  const logoSize = Math.min(boxW - 22, boxH - 12); // 58x58 pt inside 82x70 pt cell
  const x = boxLeft + (boxW - logoSize) / 2;
  const y = boxTop + (boxH - logoSize) / 2;
  doc.addImage(CONTRALORIA_SEAL_PNG_DATA_URL, 'PNG', x, y, logoSize, logoSize);
}

interface PreparedRow {
  codigo: string;
  artLines: string[];
  descLines: string[];
  medida: string;
  cantidad: number;
  rowHeight: number;
}

function sanitizeDescription(desc: string | undefined, articleName: string): string {
  if (!desc) return '';
  const clean = desc.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.toUpperCase() === articleName.trim().toUpperCase()) return '';
  return clean;
}

export function buildSolicitudPdfBytes(data: SolicitudPdfData): Uint8Array {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });

  // Exact Formulario N° 05023 geometry (matching EGRESO_003-2026-PLANIFICACION)
  const left = 22;
  const right = 573;
  const totalW = right - left; // 551 pt

  const logoRight = 104;
  const cantLeft = 492;

  const colCodigoRight = 104;
  const colArticuloRight = 418;
  const colMedidaRight = 492;

  const sigSplitX = 279;

  const yTop = 52;
  const yHeaderBottom = 122;
  const yMetaBottom = 176;
  const yTableHeaderBottom = 192;
  const yItemsBottom = 588;
  const yItemsSummaryTop = 570;
  const yContItemsBottom = 746;
  const ySigHeaderBottom = 606;
  const ySigBodyBottom = 697;
  const ySigRoleBottom = 711;
  const yBottom = 772;

  const rightBoxCenterX = (cantLeft + right) / 2;
  const colTextWidth = colArticuloRight - colCodigoRight - 14;

  const preparedRows: PreparedRow[] = data.items.map((item) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const artLines = doc.splitTextToSize((item.articulo || '').toUpperCase(), colTextWidth) as string[];

    const cleanDesc = sanitizeDescription(item.descripcion, item.articulo || '');
    let descLines: string[] = [];
    if (cleanDesc) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.6);
      descLines = (doc.splitTextToSize(cleanDesc, colTextWidth) as string[]).slice(0, 2);
    }

    const artBlockH = artLines.length * 9.5;
    const descBlockH = descLines.length > 0 ? descLines.length * 7.8 + 1.5 : 0;
    const rowHeight = Math.max(14, artBlockH + descBlockH + 4);

    return {
      codigo: item.codigo,
      artLines,
      descLines,
      medida: (item.medida || 'UNIDAD').toUpperCase(),
      cantidad: item.cantidad,
      rowHeight,
    };
  });

  function drawHeaderAndMetadata(): void {
    doc.setDrawColor(0, 0, 0);
    doc.setTextColor(0, 0, 0);
    doc.setLineWidth(1.2);

    // Outer frame
    doc.rect(left, yTop, totalW, yBottom - yTop);

    // 1. HEADER SECTION
    doc.line(left, yHeaderBottom, right, yHeaderBottom);
    doc.line(logoRight, yTop, logoRight, yHeaderBottom);
    doc.line(cantLeft, yTop, cantLeft, yHeaderBottom);

    drawContraloriaSeal(doc, left, yTop, logoRight, yHeaderBottom);

    const centerTitleX = (logoRight + cantLeft) / 2;
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text('CONTRALORÍA GENERAL DEL ESTADO', centerTitleX, yTop + 18, { align: 'center' });

    doc.setFontSize(9.2);
    doc.text((data.direccionProvincial || 'DIRECCIÓN PROVINCIAL DE LOS RÍOS').toUpperCase(), centerTitleX, yTop + 32, {
      align: 'center',
    });
    doc.text('BODEGA DE INVENTARIOS', centerTitleX, yTop + 49, { align: 'center' });
    doc.setFontSize(10);
    doc.text('SOLICITUD DE EGRESO', centerTitleX, yTop + 64, { align: 'center' });

    const rawSolCode = data.solicitudNumero.trim();
    let folioLabel = 'BORRADOR';
    if (rawSolCode) {
      const leadingDigits = rawSolCode.match(/^(\d+)/);
      if (leadingDigits) {
        const digits = leadingDigits[1];
        folioLabel = digits.length >= 3 ? digits.slice(0, 3) : digits.padStart(3, '0');
      } else {
        const anyDigits = rawSolCode.match(/(\d+)/);
        if (anyDigits) {
          const digits = anyDigits[1];
          folioLabel = digits.length >= 3 ? digits.slice(0, 3) : digits.padStart(3, '0');
        } else {
          folioLabel = rawSolCode.slice(0, 3).toUpperCase();
        }
      }
    }
    doc.setFontSize(9.5);
    doc.text(`N° ${folioLabel}`, rightBoxCenterX, yTop + 30, { align: 'center', maxWidth: right - cantLeft - 6 });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(formatDateShort(data.fechaSolicitud) || '—', rightBoxCenterX, yTop + 50, { align: 'center' });

    // 2. METADATA SECTION
    doc.line(left, yMetaBottom, right, yMetaBottom);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('EQUIPO DE TRABAJO REQUIRENTE:', left + 4, yHeaderBottom + 14);
    doc.text('SOLICITUD DE PROVEEDURÍA N°:', left + 4, yHeaderBottom + 31);
    doc.text('FECHA SOLICITUD DE PROVEEDURÍA:', left + 4, yHeaderBottom + 47);

    const metaValX = left + 186;
    doc.setFont('helvetica', 'bold');
    doc.text((data.requirente || '—').toUpperCase(), metaValX, yHeaderBottom + 14, {
      maxWidth: right - metaValX - 6,
    });
    doc.setFont('helvetica', 'normal');
    doc.text(data.solicitudNumero.trim() || 'Asignación automática al aprobar', metaValX, yHeaderBottom + 31, {
      maxWidth: right - metaValX - 6,
    });
    doc.text(formatDateShort(data.fechaSolicitud) || '—', metaValX, yHeaderBottom + 47);

    // 3. TABLE HEADER
    doc.line(left, yTableHeaderBottom, right, yTableHeaderBottom);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('CODIGO', (left + colCodigoRight) / 2, yMetaBottom + 11.5, { align: 'center' });
    doc.text('ARTICULO', (colCodigoRight + colArticuloRight) / 2, yMetaBottom + 11.5, { align: 'center' });
    doc.text('MEDIDA', (colArticuloRight + colMedidaRight) / 2, yMetaBottom + 11.5, { align: 'center' });
    doc.text('CANTIDAD', (colMedidaRight + right) / 2, yMetaBottom + 11.5, { align: 'center' });
  }

  function drawTableColumnLines(bottomY: number): void {
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(1.2);
    doc.line(colCodigoRight, yMetaBottom, colCodigoRight, bottomY);
    doc.line(colArticuloRight, yMetaBottom, colArticuloRight, bottomY);
    doc.line(colMedidaRight, yMetaBottom, colMedidaRight, bottomY);
    doc.line(left, bottomY, right, bottomY);
  }

  function drawFinalFooterSections(): void {
    const totalUnidades = data.items.reduce((acc, it) => acc + it.cantidad, 0);

    // Totals bar at bottom of items section
    doc.setDrawColor(160, 168, 178);
    doc.setLineWidth(0.6);
    doc.line(left, yItemsSummaryTop, right, yItemsSummaryTop);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(0, 0, 0);
    doc.text(`Total artículos: ${data.items.length}`, colCodigoRight + 8, yItemsBottom - 5.5);
    doc.text(`Total unidades: ${totalUnidades}`, right - 8, yItemsBottom - 5.5, { align: 'right' });

    // Column dividers + bottom border of items section
    drawTableColumnLines(yItemsBottom);

    // 4. SIGNATURES SECTION (ENTREGUÉ CONFORME | RECIBÍ CONFORME)
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(1.2);
    doc.line(left, ySigHeaderBottom, right, ySigHeaderBottom);
    doc.line(sigSplitX, yItemsBottom, sigSplitX, ySigRoleBottom);
    doc.line(left, ySigBodyBottom, right, ySigBodyBottom);
    doc.line(left, ySigRoleBottom, right, ySigRoleBottom);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(0, 0, 0);
    doc.text('ENTREGUÉ CONFORME', (left + sigSplitX) / 2, yItemsBottom + 12.5, { align: 'center' });
    doc.text('RECIBÍ CONFORME', (sigSplitX + right) / 2, yItemsBottom + 12.5, { align: 'center' });

    // Left signature area: reserved for Administrator "ENTREGUÉ CONFORME" electronic signature
    // Matches server/pdfSigner.ts boxX=26, boxY=173..233 (topDown y=609, w=248, h=59)
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.6);
    doc.rect(26, 609, 248, 59);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.1);
    doc.setTextColor(100, 116, 139);
    doc.text('Espacio reservado para firma electrónica', 26 + 124, 635, { align: 'center' });
    doc.text('Entregué Conforme (Administrador)', 26 + 124, 647, { align: 'center' });
    doc.setDrawColor(0, 0, 0);

    // Right signature area: matches server/pdfSigner.ts boxX=288, boxY=173..233 (topDown 608.89..668.89)
    if (data.estadoFirma !== 'FIRMADA') {
      doc.setDrawColor(148, 163, 184);
      doc.setLineWidth(0.6);
      doc.rect(288, 609, 274, 59);
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.2);
      doc.setTextColor(100, 116, 139);
      doc.text('Espacio reservado para firma electrónica (FirmaEC / .p12)', 288 + 137, 636, { align: 'center' });
      doc.text('Recibí Conforme — Se estampará al firmar solicitud', 288 + 137, 648, { align: 'center' });
      doc.setDrawColor(0, 0, 0);
    }

    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const fechaPadded = formatDatePadded(data.fechaSolicitud);
    const entregaLabel = data.entregaNombre?.trim() || 'Responsable de Inventarios';
    const recibeLabel = (data.recibeNombre || data.requirente || '').trim() || '_______________________';

    doc.text(`NOMBRE: ${entregaLabel}`, left + 4, ySigBodyBottom - 15, { maxWidth: sigSplitX - left - 10 });
    doc.text('FECHA: _______________', left + 4, ySigBodyBottom - 4);

    doc.text(`NOMBRE: ${recibeLabel}`, sigSplitX + 4, ySigBodyBottom - 15, { maxWidth: right - sigSplitX - 10 });
    doc.text(`FECHA: ${fechaPadded || '—'}`, sigSplitX + 4, ySigBodyBottom - 4);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Responsable de Inventarios', (left + sigSplitX) / 2, ySigRoleBottom - 4, { align: 'center' });

    // 5. BOTTOM OBSERVACIONES & FORMULARIO N° 05023 SECTION
    doc.setLineWidth(1.2);
    doc.line(cantLeft, ySigRoleBottom, cantLeft, yBottom);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('Observaciones:', left + 4, ySigRoleBottom + 10);
    const obsLabelW = doc.getTextWidth('Observaciones:');
    doc.setLineWidth(0.6);
    doc.line(left + 4, ySigRoleBottom + 11.5, left + 4 + obsLabelW, ySigRoleBottom + 11.5);

    if (data.observaciones.trim()) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      const obsLines = doc.splitTextToSize(data.observaciones.trim(), cantLeft - left - 12) as string[];
      doc.text(obsLines.slice(0, 3), left + 4, ySigRoleBottom + 23);
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.text('Formulario N° 05023', rightBoxCenterX, ySigRoleBottom + 26, { align: 'center' });
    doc.text('Emisión: 01/02/2015', rightBoxCenterX, ySigRoleBottom + 37, { align: 'center' });
  }

  // Render Page 1
  drawHeaderAndMetadata();

  if (preparedRows.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.2);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'Sin artículos agregados. Selecciona artículos en el panel izquierdo.',
      (colCodigoRight + colArticuloRight) / 2,
      yTableHeaderBottom + 30,
      { align: 'center' }
    );
    doc.setTextColor(0, 0, 0);
    drawFinalFooterSections();
  } else {
    let cursorY = yTableHeaderBottom + 12;

    for (let idx = 0; idx < preparedRows.length; idx++) {
      const row = preparedRows[idx];
      const isLastItem = idx === preparedRows.length - 1;
      const limitY = isLastItem ? yItemsSummaryTop - 4 : yContItemsBottom - 6;

      if (cursorY + row.rowHeight > limitY) {
        // Close current page as continuation page and open a new page
        drawTableColumnLines(yContItemsBottom);
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(7.5);
        doc.setTextColor(71, 85, 105);
        doc.text('Continúa en la página siguiente...', right - 8, yContItemsBottom + 15, { align: 'right' });
        doc.setTextColor(0, 0, 0);

        doc.addPage();
        drawHeaderAndMetadata();
        cursorY = yTableHeaderBottom + 12;
      }

      doc.setTextColor(0, 0, 0);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text(row.codigo, (left + colCodigoRight) / 2, cursorY, { align: 'center' });
      doc.text(row.artLines, colCodigoRight + 7, cursorY);

      if (row.descLines.length > 0) {
        const descStartY = cursorY + row.artLines.length * 9.5 + 0.5;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.6);
        doc.setTextColor(71, 85, 105);
        doc.text(row.descLines, colCodigoRight + 7, descStartY);
        doc.setTextColor(0, 0, 0);
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text(row.medida, (colArticuloRight + colMedidaRight) / 2, cursorY, { align: 'center' });
      doc.setFont('helvetica', 'bold');
      doc.text(String(row.cantidad), (colMedidaRight + right) / 2, cursorY, { align: 'center' });

      cursorY += row.rowHeight;
      doc.setDrawColor(225, 229, 235);
      doc.setLineWidth(0.4);
      doc.line(left + 1, cursorY - 5, right - 1, cursorY - 5);
    }

    // If the final cursor overflowed the final-page items limit (e.g. page has items up to 680),
    // add a dedicated closing page so signatures + Formulario N° 05023 never collide with items.
    if (cursorY > yItemsSummaryTop - 2) {
      drawTableColumnLines(yContItemsBottom);
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text('Continúa cierre y firmas en la página siguiente...', right - 8, yContItemsBottom + 15, {
        align: 'right',
      });
      doc.setTextColor(0, 0, 0);

      doc.addPage();
      drawHeaderAndMetadata();
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text(
        '(Cierre del comprobante — detalle completo de artículos en páginas anteriores)',
        (colCodigoRight + colArticuloRight) / 2,
        yTableHeaderBottom + 24,
        { align: 'center' }
      );
      doc.setTextColor(0, 0, 0);
    }

    drawFinalFooterSections();
  }

  // Subtle page numbering when multi-page
  const totalPages = doc.getNumberOfPages();
  if (totalPages > 1) {
    for (let p = 1; p <= totalPages; p++) {
      doc.setPage(p);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(71, 85, 105);
      doc.text(`Página ${p} de ${totalPages}`, right, yTop - 6, { align: 'right' });
    }
  }

  const arrayBuffer = doc.output('arraybuffer');
  return new Uint8Array(arrayBuffer);
}
