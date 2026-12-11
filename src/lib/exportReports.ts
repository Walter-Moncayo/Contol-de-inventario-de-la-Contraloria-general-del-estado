import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';

export interface ExportColumn<T> {
  header: string;
  accessor: (row: T) => string | number;
}

export function exportToExcel<T>(
  title: string,
  fileName: string,
  columns: ExportColumn<T>[],
  rows: T[]
): void {
  const sheetData = rows.map((row) => {
    const record: Record<string, string | number> = {};
    for (const col of columns) {
      record[col.header] = col.accessor(row);
    }
    return record;
  });

  const worksheet = XLSX.utils.json_to_sheet(sheetData);
  const workbook = XLSX.utils.book_new();
  const safeSheetName = title.slice(0, 30).replace(/[\\/?*[\]]/g, '');
  XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetName || 'Reporte');
  XLSX.writeFile(workbook, `${fileName}.xlsx`);
}

export function exportToPdf<T>(
  title: string,
  subtitle: string,
  fileName: string,
  generatedBy: string,
  columns: ExportColumn<T>[],
  rows: T[],
  summaryLine?: string
): void {
  const doc = new jsPDF({ orientation: columns.length > 6 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Header band
  doc.setFillColor(11, 20, 38);
  doc.rect(0, 0, pageWidth, 68, 'F');

  // Official circular seal on header
  const cx = 56;
  const cy = 34;
  doc.setFillColor(255, 255, 255);
  doc.circle(cx, cy, 21, 'F');
  doc.setDrawColor(23, 58, 128);
  doc.setLineWidth(1.2);
  doc.circle(cx, cy, 20, 'S');
  doc.setFillColor(23, 58, 128);
  doc.circle(cx, cy, 14, 'F');
  doc.setFillColor(217, 167, 42);
  doc.circle(cx - 4.5, cy, 2.8, 'F');
  doc.setFillColor(23, 58, 128);
  doc.circle(cx - 4.5, cy, 1.2, 'F');
  doc.setFillColor(217, 167, 42);
  doc.rect(cx - 2, cy - 0.9, 10, 1.8, 'F');
  doc.rect(cx + 5, cy + 0.9, 1.3, 2.2, 'F');
  doc.rect(cx + 6.9, cy + 0.9, 1.3, 1.8, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('Contraloría General del Estado', 88, 28);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(203, 213, 225);
  doc.text(`Inventarios · ${title}`, 88, 48);

  const dateStr = new Date().toLocaleString('es-EC', {
    timeZone: 'America/Guayaquil',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  doc.setFontSize(9);
  doc.text(`Emitido: ${dateStr}`, pageWidth - 36, 28, { align: 'right' });
  doc.text(`Responsable: ${generatedBy}`, pageWidth - 36, 44, { align: 'right' });

  doc.setTextColor(51, 65, 85);
  doc.setFontSize(10);
  doc.text(subtitle, 36, 92);

  if (summaryLine) {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(summaryLine, 36, 108);
  }

  autoTable(doc, {
    startY: summaryLine ? 122 : 106,
    head: [columns.map((c) => c.header)],
    body: rows.map((row) => columns.map((c) => String(c.accessor(row)))),
    styles: {
      fontSize: 8.5,
      cellPadding: 6,
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [30, 58, 138],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    margin: { left: 36, right: 36, bottom: 44 },
    didDrawPage: (data) => {
      const pageHeight = doc.internal.pageSize.getHeight();
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(
        'Por favor, considere la política de austeridad y de restricción del gasto institucional así como su responsabilidad ambiental antes de imprimir este documento.',
        36,
        pageHeight - 20,
        { maxWidth: pageWidth - 110 }
      );
      doc.text(`Pág. ${data.pageNumber}`, pageWidth - 36, pageHeight - 20, { align: 'right' });
    },
  });

  doc.save(`${fileName}.pdf`);
}
