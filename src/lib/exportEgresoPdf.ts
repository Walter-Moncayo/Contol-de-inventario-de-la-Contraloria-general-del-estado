import jsPDF from 'jspdf';
import type { Salida } from '../types';
import { CONTRALORIA_SEAL_PNG_DATA_URL } from './contraloriaSealDataUrl';

export interface EgresoVoucherItem {
  codigo: string;
  articulo: string;
  medida: string;
  cantidad: number;
}

export interface EgresoVoucherData {
  numeroEgreso: string;
  fechaEgreso: string; // YYYY-MM-DD
  direccionProvincial: string;
  requirente: string;
  solicitudNumero: string;
  fechaSolicitud: string; // YYYY-MM-DD or empty
  entregaNombre: string;
  recibeNombre: string;
  observaciones: string;
  items: EgresoVoucherItem[];
}

export function extractMedida(descripcion?: string): string {
  if (!descripcion) return 'UNIDAD';
  const match = descripcion.match(/Unidad:\s*([^·]+)/i);
  return match ? match[1].trim().toUpperCase() : 'UNIDAD';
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
  const logoSize = Math.min(boxW - 22, boxH - 12); // 58x58 pt inside 82x70 pt cell
  const x = boxLeft + (boxW - logoSize) / 2;
  const y = boxTop + (boxH - logoSize) / 2;
  doc.addImage(CONTRALORIA_SEAL_PNG_DATA_URL, 'PNG', x, y, logoSize, logoSize);
}

export function generateEgresoPdf(voucher: EgresoVoucherData): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });

  const left = 22;
  const right = 573;
  const totalW = right - left; // 551 pt

  // Column x boundaries matching Formulario N° 05023
  const logoRight = 104;
  const cantLeft = 492;

  const colCodigoRight = 104;
  const colArticuloRight = 418;
  const colMedidaRight = 492;

  const sigSplitX = 279;

  // Vertical Y boundaries
  const yTop = 52;
  const yHeaderBottom = 122;
  const yMetaBottom = 176;
  const yTableHeaderBottom = 192;
  const yItemsBottom = 588;
  const ySigHeaderBottom = 606;
  const ySigBodyBottom = 697;
  const ySigRoleBottom = 711;
  const yBottom = 772;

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
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('CONTRALORÍA GENERAL DEL ESTADO', centerTitleX, yTop + 18, { align: 'center' });

  doc.setFontSize(9.2);
  doc.text(voucher.direccionProvincial.toUpperCase(), centerTitleX, yTop + 32, { align: 'center' });
  doc.text('BODEGA DE INVENTARIOS', centerTitleX, yTop + 49, { align: 'center' });
  doc.setFontSize(10);
  doc.text('EGRESO', centerTitleX, yTop + 64, { align: 'center' });

  const rightBoxCenterX = (cantLeft + right) / 2;
  doc.setFontSize(10);
  doc.text(`N° ${voucher.numeroEgreso}`, rightBoxCenterX, yTop + 30, { align: 'center' });
  doc.setFontSize(9.5);
  doc.text(formatDateShort(voucher.fechaEgreso), rightBoxCenterX, yTop + 50, { align: 'center' });

  // 2. METADATA SECTION
  doc.line(left, yMetaBottom, right, yMetaBottom);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('EQUIPO DE TRABAJO REQUIRENTE:', left + 4, yHeaderBottom + 14);
  doc.text('SOLICITUD DE PROVEEDURÍA N°:', left + 4, yHeaderBottom + 31);
  doc.text('FECHA SOLICITUD DE PROVEEDURÍA:', left + 4, yHeaderBottom + 47);

  const metaValX = left + 186;
  doc.setFont('helvetica', 'bold');
  doc.text((voucher.requirente || '—').toUpperCase(), metaValX, yHeaderBottom + 14, {
    maxWidth: right - metaValX - 6,
  });
  doc.setFont('helvetica', 'normal');
  doc.text(voucher.solicitudNumero || '—', metaValX, yHeaderBottom + 31);
  doc.text(formatDateShort(voucher.fechaSolicitud) || '—', metaValX, yHeaderBottom + 47);

  // 3. ITEMS TABLE SECTION
  doc.line(left, yTableHeaderBottom, right, yTableHeaderBottom);
  doc.line(colCodigoRight, yMetaBottom, colCodigoRight, yItemsBottom);
  doc.line(colArticuloRight, yMetaBottom, colArticuloRight, yItemsBottom);
  doc.line(colMedidaRight, yMetaBottom, colMedidaRight, yItemsBottom);
  doc.line(left, yItemsBottom, right, yItemsBottom);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('CODIGO', (left + colCodigoRight) / 2, yMetaBottom + 11.5, { align: 'center' });
  doc.text('ARTICULO', (colCodigoRight + colArticuloRight) / 2, yMetaBottom + 11.5, { align: 'center' });
  doc.text('MEDIDA', (colArticuloRight + colMedidaRight) / 2, yMetaBottom + 11.5, { align: 'center' });
  doc.text('CANTIDAD', (colMedidaRight + right) / 2, yMetaBottom + 11.5, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  let cursorY = yTableHeaderBottom + 12;

  for (const item of voucher.items) {
    if (cursorY > yItemsBottom - 12) break;
    const artLines = doc.splitTextToSize(item.articulo.toUpperCase(), colArticuloRight - colCodigoRight - 14) as string[];
    const rowHeight = Math.max(12, artLines.length * 10);

    doc.text(item.codigo, (left + colCodigoRight) / 2, cursorY, { align: 'center' });
    doc.text(artLines, (colCodigoRight + colArticuloRight) / 2, cursorY, { align: 'center' });
    doc.text(item.medida.toUpperCase(), colArticuloRight + 6, cursorY);
    doc.text(String(item.cantidad), (colMedidaRight + right) / 2, cursorY, { align: 'center' });

    cursorY += rowHeight + 2;
  }

  // 4. SIGNATURES SECTION
  doc.line(left, ySigHeaderBottom, right, ySigHeaderBottom);
  doc.line(sigSplitX, yItemsBottom, sigSplitX, ySigRoleBottom);
  doc.line(left, ySigBodyBottom, right, ySigBodyBottom);
  doc.line(left, ySigRoleBottom, right, ySigRoleBottom);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('ENTREGUÉ CONFORME', (left + sigSplitX) / 2, yItemsBottom + 12.5, { align: 'center' });
  doc.text('RECIBÍ CONFORME', (sigSplitX + right) / 2, yItemsBottom + 12.5, { align: 'center' });

  // Signature lines & names
  doc.setLineWidth(0.7);
  doc.line(left + 4, ySigBodyBottom - 28, sigSplitX - 18, ySigBodyBottom - 28);
  doc.line(sigSplitX + 4, ySigBodyBottom - 28, right - 18, ySigBodyBottom - 28);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const fechaPadded = formatDatePadded(voucher.fechaEgreso);

  doc.text(`NOMBRE: ${voucher.entregaNombre}`, left + 4, ySigBodyBottom - 15);
  doc.text(`FECHA: ${fechaPadded}`, left + 4, ySigBodyBottom - 4);

  doc.text(`NOMBRE: ${voucher.recibeNombre || '_______________________'}`, sigSplitX + 4, ySigBodyBottom - 15);
  doc.text(`FECHA: ${fechaPadded}`, sigSplitX + 4, ySigBodyBottom - 4);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('Responsable de Inventarios', (left + sigSplitX) / 2, ySigRoleBottom - 4, { align: 'center' });

  // 5. BOTTOM OBSERVACIONES & FORMULARIO SECTION
  doc.setLineWidth(1.2);
  doc.line(cantLeft, ySigRoleBottom, cantLeft, yBottom);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('Observaciones:', left + 4, ySigRoleBottom + 10);
  const obsLabelW = doc.getTextWidth('Observaciones:');
  doc.setLineWidth(0.6);
  doc.line(left + 4, ySigRoleBottom + 11.5, left + 4 + obsLabelW, ySigRoleBottom + 11.5);

  if (voucher.observaciones) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const obsLines = doc.splitTextToSize(voucher.observaciones, cantLeft - left - 12) as string[];
    doc.text(obsLines.slice(0, 3), left + 4, ySigRoleBottom + 23);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.text('Formulario N° 05023', rightBoxCenterX, ySigRoleBottom + 26, { align: 'center' });
  doc.text('Emisión: 01/02/2015', rightBoxCenterX, ySigRoleBottom + 37, { align: 'center' });

  const safeNum = voucher.numeroEgreso.replace(/[^a-zA-Z0-9_-]/g, '');
  doc.save(`EGRESO_${safeNum || '000'}.pdf`);
}

export function generateEgresoPdfFromSalidas(rows: Salida[]): void {
  if (rows.length === 0) return;
  const first = rows[0];
  generateEgresoPdf({
    numeroEgreso: first.numero_egreso || String(first.id).padStart(3, '0'),
    fechaEgreso: first.fecha_salida,
    direccionProvincial: first.direccion_provincial || 'DIRECCIÓN PROVINCIAL DE LOS RÍOS',
    requirente: first.requirente || first.destino || first.motivo,
    solicitudNumero: first.solicitud_numero || '',
    fechaSolicitud: first.fecha_solicitud || '',
    entregaNombre: first.entrega_nombre || first.usuario_nombre || 'Responsable de Inventarios',
    recibeNombre: first.recibe_nombre || first.destino || '',
    observaciones: first.observacion || '',
    items: rows.map((r) => ({
      codigo: r.producto_codigo,
      articulo: r.producto_nombre,
      medida: extractMedida(r.producto_descripcion),
      cantidad: r.cantidad,
    })),
  });
}
