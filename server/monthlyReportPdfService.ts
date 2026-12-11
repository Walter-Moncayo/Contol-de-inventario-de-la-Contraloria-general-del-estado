import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { CONTRALORIA_SEAL_PNG_DATA_URL } from '../src/lib/contraloriaSealDataUrl.ts';
import { getEcuadorDateTimeShort } from './ecuadorTime.ts';
import {
  buildColHeadersForPeriodo,
  getMonthlyReportFromDb,
  getMonthlySummaryConsolidadoFromDb,
  type MonthlyItemRow,
  type MonthlySectionRow,
  type MonthlySummaryRow,
} from './monthlyReportExcelService.ts';

function parseOverrides(raw?: string): Record<string, string> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

function fmtNum(val: number | null | undefined, decimals: number, override?: string): string {
  if (override) return override;
  if (val === null || val === undefined || Number.isNaN(val)) return '';
  if (decimals === 0) return String(Math.round(val));
  return val.toFixed(decimals).replace('.', ',');
}

function formatTotalValue(val: number | null, override?: string): string {
  if (override) return override;
  if (val === null || val === undefined || Number.isNaN(val)) return '';
  return val.toFixed(2).replace('.', ',');
}

export function generateMonthlyReportPdfBuffer(
  periodo: string,
  generadoPorNombre: string
): { buffer: Buffer; titulo: string; totalItems: number; filename: string } {
  const payload = getMonthlyReportFromDb(periodo);
  if (!payload) {
    throw new Error(`No se pudo construir el reporte mensual para el período ${periodo}.`);
  }

  const colHeaders = payload.meta.col_headers ?? buildColHeadersForPeriodo(periodo);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 12;

  const drawInstitutionalHeader = (targetDoc: jsPDF) => {
    targetDoc.setDrawColor(15, 23, 42);
    targetDoc.setLineWidth(0.6);
    targetDoc.rect(marginX, 16, pageWidth - marginX * 2, 46);

    try {
      targetDoc.addImage(CONTRALORIA_SEAL_PNG_DATA_URL, 'PNG', marginX + 6, 20, 36, 36);
    } catch {
      // Non-fatal if image fallback needed
    }

    targetDoc.setTextColor(15, 23, 42);
    targetDoc.setFont('helvetica', 'bold');
    targetDoc.setFontSize(9.5);
    targetDoc.text(payload.meta.titulo_linea_1, pageWidth / 2, 29, { align: 'center' });
    targetDoc.setFontSize(9);
    targetDoc.text(payload.meta.titulo_linea_2, pageWidth / 2, 41, { align: 'center' });
    targetDoc.setFontSize(8.5);
    targetDoc.text(payload.meta.titulo_linea_3, pageWidth / 2, 53, { align: 'center' });

    targetDoc.setFont('helvetica', 'normal');
    targetDoc.setFontSize(6.5);
    targetDoc.setTextColor(71, 85, 105);
    targetDoc.text(`Período: ${periodo} | Ítems: ${payload.items.length}`, pageWidth - marginX - 6, 28, {
      align: 'right',
    });
    targetDoc.text(`Generado por: ${generadoPorNombre.slice(0, 32)}`, pageWidth - marginX - 6, 39, {
      align: 'right',
    });
    targetDoc.text(`Fecha emisión: ${getEcuadorDateTimeShort()}`, pageWidth - marginX - 6, 50, {
      align: 'right',
    });
  };

  drawInstitutionalHeader(doc);

  const headRow = [
    'No.',
    'CTA.\nMAYOR',
    'CÓDIGO\nPROD.',
    'DESCRIPCIÓN',
    'UNIDAD',
    colHeaders.saldoAnterior,
    'PRECIO\nUNIT.',
    'SALDO\nCONT.',
    colHeaders.ingresos,
    'PRECIO\nING.',
    'TOTAL\nEXIST.',
    'VALOR\nINGRESOS',
    'TOTAL\nV. CONT.',
    'PRECIO\nREAL',
    colHeaders.egresos,
    'VALOR\nEGRESOS',
    colHeaders.saldoItemsFin,
    colHeaders.saldoContableFin,
    'No. EGRESO /\nUNIDADES',
    colHeaders.consumo,
    'PRECIO\nUNIT.',
    'PRECIO\nTOTAL',
  ];

  type RowKind = 'banner' | 'item' | 'total' | 'orange';
  interface RowMeta {
    kind: RowKind;
    item?: MonthlyItemRow;
    sec?: MonthlySectionRow;
  }

  const body: (string | { content: string; colSpan?: number; styles?: Record<string, unknown> })[][] = [];
  const rowMetas: RowMeta[] = [];

  for (const sec of payload.secciones) {
    const secItems = payload.items.filter((it) => it.seccion_key === sec.seccion_key);
    const isAdminControl = sec.seccion_key === 'CONTROL_ADMINISTRATIVO';

    if (isAdminControl) {
      body.push([
        {
          content: sec.titulo_banner,
          colSpan: 19,
          styles: { halign: 'center', fontStyle: 'bold', fillColor: [241, 245, 249], fontSize: 6.2 },
        },
        { content: '', colSpan: 3, styles: { fillColor: [241, 245, 249] } },
      ]);
    } else {
      body.push([
        {
          content: sec.titulo_banner,
          colSpan: 4,
          styles: { halign: 'center', fontStyle: 'bold', fillColor: [241, 245, 249], fontSize: 6 },
        },
        { content: '', colSpan: 18, styles: { fillColor: [241, 245, 249] } },
      ]);
    }
    rowMetas.push({ kind: 'banner', sec });

    for (const item of secItems) {
      const ov = parseOverrides(item.cell_overrides);
      body.push([
        item.numero_fila,
        item.cta_mayor,
        item.codigo_producto,
        item.descripcion,
        item.unidad,
        fmtNum(item.saldo_sept, 0),
        fmtNum(item.precio_unitario, item.precio_unitario_decimales),
        fmtNum(item.saldo_contable, 2),
        fmtNum(item.ingresos_oct, 0),
        fmtNum(item.precio_ingreso, item.precio_ingreso_decimales),
        fmtNum(item.total_existencias, 0),
        fmtNum(item.valor_total_ingresos, 2),
        fmtNum(item.total_valor_contable, 2),
        fmtNum(item.precio_real, 2, ov.precioReal),
        fmtNum(item.egresos_oct, 0),
        fmtNum(item.valor_total_egresos, 2, ov.valorTotalEgresos),
        fmtNum(item.saldo_items_oct, 0),
        fmtNum(item.saldo_contable_oct, 2, ov.saldoContableOct),
        item.num_egreso_nota || '',
        fmtNum(item.consumo_enero, 0),
        fmtNum(item.consumo_precio_unit, 2, ov.consumoPrecioUnit),
        fmtNum(item.consumo_precio_total, 2, ov.consumoPrecioTotal),
      ]);
      rowMetas.push({ kind: 'item', item });
    }

    if (sec.tiene_total === 1) {
      const sov = parseOverrides(sec.cell_overrides);
      const mergeCols = sec.total_merge_cols === 'A:F' ? 6 : 7;
      const totalRow: (string | { content: string; colSpan?: number; styles?: Record<string, unknown> })[] = [
        { content: 'TOTAL', colSpan: mergeCols, styles: { halign: 'right', fontStyle: 'bold' } },
      ];
      if (mergeCols === 6) {
        totalRow.push('');
      }
      totalRow.push(
        formatTotalValue(sec.total_saldo_contable, sov.saldoContable),
        '',
        '',
        '',
        formatTotalValue(sec.total_valor_ingresos, sov.valorTotalIngresos),
        formatTotalValue(sec.total_valor_contable, sov.totalValorContable),
        '',
        '',
        formatTotalValue(sec.total_valor_egresos, sov.valorTotalEgresos),
        '',
        formatTotalValue(sec.total_saldo_contable_oct, sov.saldoContableOct),
        '',
        '',
        '',
        formatTotalValue(sec.total_consumo_precio_total, sov.consumoPrecioTotal)
      );
      body.push(totalRow);
      rowMetas.push({ kind: 'total', sec });
    }

    if (sec.tiene_barra_naranja === 1) {
      body.push([
        { content: '', colSpan: 19, styles: { fillColor: [255, 192, 0], minCellHeight: 6, cellPadding: 1 } },
        { content: '', colSpan: 3, styles: { fillColor: [255, 255, 255], minCellHeight: 6, cellPadding: 1 } },
      ]);
      rowMetas.push({ kind: 'orange', sec });
    }
  }

  autoTable(doc, {
    startY: 68,
    margin: { top: 68, right: marginX, bottom: 26, left: marginX },
    tableWidth: pageWidth - marginX * 2,
    head: [headRow],
    body,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 4.6,
      cellPadding: { top: 1.4, right: 1.0, bottom: 1.4, left: 1.0 },
      lineColor: [30, 41, 59],
      lineWidth: 0.35,
      textColor: [0, 0, 0],
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [169, 208, 142],
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      fontSize: 3.8,
      halign: 'center',
      valign: 'middle',
      cellPadding: 1.0,
    },
    columnStyles: {
      0: { cellWidth: 16, halign: 'center' },
      1: { cellWidth: 28, halign: 'center' },
      2: { cellWidth: 28, halign: 'center' },
      3: { cellWidth: 'auto', halign: 'left' },
      4: { cellWidth: 31, halign: 'center' },
      5: { cellWidth: 31, halign: 'center' },
      6: { cellWidth: 28, halign: 'right' },
      7: { cellWidth: 32, halign: 'right' },
      8: { cellWidth: 31, halign: 'center' },
      9: { cellWidth: 28, halign: 'right' },
      10: { cellWidth: 29, halign: 'center' },
      11: { cellWidth: 31, halign: 'right' },
      12: { cellWidth: 33, halign: 'right' },
      13: { cellWidth: 28, halign: 'right' },
      14: { cellWidth: 31, halign: 'center' },
      15: { cellWidth: 31, halign: 'right' },
      16: { cellWidth: 31, halign: 'center' },
      17: { cellWidth: 33, halign: 'right' },
      18: { cellWidth: 66, halign: 'left' },
      19: { cellWidth: 31, halign: 'center' },
      20: { cellWidth: 28, halign: 'right' },
      21: { cellWidth: 32, halign: 'right' },
    },
    didParseCell(data) {
      if (data.section === 'head') {
        if (data.column.index >= 19) {
          data.cell.styles.fillColor = [255, 255, 255];
        }
        return;
      }
      const meta = rowMetas[data.row.index];
      if (!meta) return;

      if (meta.kind === 'total') {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = [248, 250, 252];
        if (data.column.index >= 7) {
          data.cell.styles.halign = 'right';
        }
        return;
      }

      if (meta.kind === 'item' && meta.item) {
        const it = meta.item;
        let yellowCols: string[] = [];
        try {
          yellowCols = JSON.parse(it.yellow_cols || '[]') as string[];
        } catch {
          yellowCols = [];
        }

        if ((it.row_highlight === '#ffff00' || it.row_highlight === '#92d050') && data.column.index >= 1 && data.column.index <= 17) {
          data.cell.styles.fillColor = it.row_highlight === '#92d050' ? [146, 208, 80] : [255, 255, 0];
        } else {
          if (data.column.index === 1 && yellowCols.includes('ctaMayor')) {
            data.cell.styles.fillColor = [255, 255, 0];
          }
          if (data.column.index === 2 && yellowCols.includes('codigoProducto')) {
            data.cell.styles.fillColor = [255, 255, 0];
          }
          if (data.column.index === 3 && yellowCols.includes('green:descripcion')) {
            data.cell.styles.fillColor = [146, 208, 80];
          } else if (data.column.index === 3 && yellowCols.includes('descripcion')) {
            data.cell.styles.fillColor = [255, 255, 0];
          }
          if (data.column.index === 5 && yellowCols.includes('saldoSept')) {
            data.cell.styles.fillColor = [255, 255, 0];
          }
        }

        if (data.column.index === 14 && it.green_egreso === 1) {
          data.cell.styles.fillColor = [146, 208, 80];
        }
        if (data.column.index === 18 && it.green_nota === 1) {
          data.cell.styles.fillColor = [146, 208, 80];
        }
      }
    },
    didDrawPage() {
      drawInstitutionalHeader(doc);
    },
  });

  // Executive Summary Table after detailed ledger
  const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 70;
  const startSummaryY = finalY + 18 > pageHeight - 130 ? (doc.addPage(), 74) : finalY + 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('RESUMEN CONSOLIDADO POR CATEGORÍA / SECCIÓN', marginX, startSummaryY);

  const summaryRows = payload.secciones.map((sec) => {
    const count = payload.items.filter((it) => it.seccion_key === sec.seccion_key).length;
    const sov = parseOverrides(sec.cell_overrides);
    return [
      sec.titulo_banner,
      String(count),
      sec.tiene_total ? formatTotalValue(sec.total_saldo_contable, sov.saldoContable) : '0,00',
      sec.tiene_total ? formatTotalValue(sec.total_valor_ingresos, sov.valorTotalIngresos) : '0,00',
      sec.tiene_total ? formatTotalValue(sec.total_valor_contable, sov.totalValorContable) : '0,00',
      sec.tiene_total ? formatTotalValue(sec.total_valor_egresos, sov.valorTotalEgresos) : '0,00',
      sec.tiene_total ? formatTotalValue(sec.total_saldo_contable_oct, sov.saldoContableOct) : '0,00',
    ];
  });

  autoTable(doc, {
    startY: startSummaryY + 6,
    margin: { left: marginX, right: marginX, bottom: 26 },
    head: [
      [
        'Sección / Categoría',
        'Ítems',
        'Saldo Contable Inicial ($)',
        'Valor Ingresos ($)',
        'Total Valor Contable ($)',
        'Valor Egresos ($)',
        'Saldo Contable Final ($)',
      ],
    ],
    body: summaryRows,
    theme: 'grid',
    styles: { font: 'helvetica', fontSize: 7, cellPadding: 3, lineColor: [51, 65, 85], lineWidth: 0.4 },
    headStyles: { fillColor: [11, 20, 38], textColor: [255, 255, 255], fontStyle: 'bold' },
    columnStyles: {
      1: { halign: 'center' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
    },
  });

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      'Contraloría General del Estado — Sistema Institucional de Inventarios (Respaldo automático en la nube)',
      marginX,
      pageHeight - 10
    );
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - marginX, pageHeight - 10, { align: 'right' });
  }

  const ab = doc.output('arraybuffer');
  const titulo = `${payload.meta.titulo_linea_1} — ${payload.meta.titulo_linea_3}`;
  const filename = `REPORTE_MENSUAL_EXISTENCIAS_${periodo}.pdf`;

  return {
    buffer: Buffer.from(ab),
    titulo,
    totalItems: payload.items.length,
    filename,
  };
}

export function generateMonthlySummaryPdfBuffer(
  anio: string,
  generadoPorNombre: string
): { buffer: Buffer; titulo: string; totalItems: number; filename: string } {
  const summary = getMonthlySummaryConsolidadoFromDb(anio);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 10;

  const drawHeader = (targetDoc: jsPDF) => {
    targetDoc.setDrawColor(15, 23, 42);
    targetDoc.setLineWidth(0.5);
    targetDoc.rect(marginX, 10, pageWidth - marginX * 2, 34);

    try {
      targetDoc.addImage(CONTRALORIA_SEAL_PNG_DATA_URL, 'PNG', marginX + 5, 13, 28, 28);
    } catch {
      // Ignore if image fallback needed
    }

    targetDoc.setTextColor(15, 23, 42);
    targetDoc.setFont('helvetica', 'bold');
    targetDoc.setFontSize(8.5);
    targetDoc.text('DELEGACIÓN PROVINCIAL DE LOS RÍOS — EXISTENCIAS', pageWidth / 2, 23, { align: 'center' });
    targetDoc.setFontSize(7.5);
    targetDoc.text(summary.titulo, pageWidth / 2, 35, { align: 'center' });

    targetDoc.setFont('helvetica', 'normal');
    targetDoc.setFontSize(5.5);
    targetDoc.setTextColor(71, 85, 105);
    targetDoc.text(`Ítems: ${summary.rows.length} | Meses: ${summary.meses.length}`, pageWidth - marginX - 5, 21, {
      align: 'right',
    });
    targetDoc.text(
      `Generado por: ${generadoPorNombre.slice(0, 26)} · ${getEcuadorDateTimeShort()}`,
      pageWidth - marginX - 5,
      33,
      { align: 'right' }
    );
  };

  drawHeader(doc);

  type HeadCell = { content: string; colSpan?: number; rowSpan?: number; styles?: Record<string, unknown> };
  const headRow1: HeadCell[] = [
    { content: 'CÓDIGO DE\nPRODUCTO', rowSpan: 2, styles: { fillColor: [217, 217, 217] } },
    { content: 'DESCRIPCION', rowSpan: 2, styles: { fillColor: [217, 217, 217] } },
    { content: 'UNIDAD', rowSpan: 2, styles: { fillColor: [217, 217, 217] } },
    { content: `SALDO ${summary.prevAnio}`, rowSpan: 2, styles: { fillColor: [217, 217, 217] } },
    ...summary.meses.map((m) => ({
      content: m.label,
      colSpan: 3,
      styles: { fillColor: [255, 255, 0], textColor: [0, 0, 0] },
    })),
  ];

  const headRow2: HeadCell[] = [];
  for (let i = 0; i < summary.meses.length; i++) {
    headRow2.push(
      { content: 'INGRESOS', styles: { fillColor: [242, 242, 242] } },
      { content: 'EGRESOS', styles: { fillColor: [242, 242, 242] } },
      { content: 'SALDO', styles: { fillColor: [242, 242, 242] } }
    );
  }

  interface SummaryRowMeta {
    kind: 'item' | 'divider';
    item?: MonthlySummaryRow;
  }

  const body: (string | number)[][] = [];
  const rowMetas: SummaryRowMeta[] = [];

  summary.secciones.forEach((sec, secIdx) => {
    for (const item of sec.rows) {
      const row: (string | number)[] = [
        item.codigo_producto,
        item.descripcion,
        item.unidad,
        item.saldo_anterior_anio,
      ];
      for (const m of summary.meses) {
        const vals = item.meses[m.periodo] ?? { ingresos: 0, egresos: 0, saldo: 0 };
        row.push(vals.ingresos, vals.egresos, vals.saldo);
      }
      body.push(row);
      rowMetas.push({ kind: 'item', item });
    }

    if (secIdx < summary.secciones.length - 1) {
      const divRow: (string | number)[] = ['', '', '', 0];
      for (let i = 0; i < summary.meses.length * 3; i++) {
        divRow.push(0);
      }
      body.push(divRow);
      rowMetas.push({ kind: 'divider' });
    }
  });

  const totalCols = 4 + summary.meses.length * 3;
  const fixedWidths = { col0: 27, col1: 112, col2: 26, col3: 24 };
  const availForMonths = pageWidth - marginX * 2 - (fixedWidths.col0 + fixedWidths.col1 + fixedWidths.col2 + fixedWidths.col3);
  const subColW = Math.max(15, availForMonths / Math.max(1, summary.meses.length * 3));

  const columnStyles: Record<number, { cellWidth?: number; halign?: 'left' | 'center' | 'right' }> = {
    0: { cellWidth: fixedWidths.col0, halign: 'center' },
    1: { cellWidth: fixedWidths.col1, halign: 'left' },
    2: { cellWidth: fixedWidths.col2, halign: 'center' },
    3: { cellWidth: fixedWidths.col3, halign: 'center' },
  };
  for (let c = 4; c < totalCols; c++) {
    columnStyles[c] = { cellWidth: subColW, halign: 'center' };
  }

  autoTable(doc, {
    startY: 48,
    margin: { top: 48, right: marginX, bottom: 20, left: marginX },
    tableWidth: pageWidth - marginX * 2,
    head: [headRow1 as never, headRow2 as never],
    body,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 4.1,
      cellPadding: { top: 1.0, right: 0.7, bottom: 1.0, left: 0.7 },
      lineColor: [0, 0, 0],
      lineWidth: 0.3,
      textColor: [0, 0, 0],
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      fontSize: 3.6,
      halign: 'center',
      valign: 'middle',
      cellPadding: 0.9,
      lineColor: [0, 0, 0],
      lineWidth: 0.35,
    },
    columnStyles,
    didParseCell(data) {
      if (data.section !== 'body') return;
      const meta = rowMetas[data.row.index];
      if (!meta) return;

      if (meta.kind === 'divider') {
        data.cell.styles.fillColor = [217, 217, 217];
        data.cell.styles.fontStyle = 'bold';
        return;
      }

      if (meta.kind === 'item' && meta.item) {
        if (data.column.index === 0 && meta.item.yellow_code) {
          data.cell.styles.fillColor = [255, 255, 0];
        }
        if (data.column.index === 1 && meta.item.yellow_desc) {
          data.cell.styles.fillColor = [255, 255, 0];
        }
      }
    },
    didDrawPage() {
      drawHeader(doc);
    },
  });

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6);
    doc.setTextColor(71, 85, 105);
    doc.text(
      'Contraloría General del Estado — Resumen Consolidado de Existencias',
      marginX,
      pageHeight - 8
    );
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - marginX, pageHeight - 8, { align: 'right' });
  }

  const ab = doc.output('arraybuffer');
  return {
    buffer: Buffer.from(ab),
    titulo: summary.titulo,
    totalItems: summary.rows.length,
    filename: `REPORTE_RESUMEN_CONSOLIDADO_${summary.anio}.pdf`,
  };
}

