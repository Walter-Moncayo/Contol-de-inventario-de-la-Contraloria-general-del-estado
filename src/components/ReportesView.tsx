import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Layers,
  Pencil,
  Plus,
  Printer,
  Save,
  Search,
  ShieldCheck,
  Table2,
  Upload,
  X,
} from 'lucide-react';
import { apiDownload, apiFetchBytes, apiRequest, downloadBytesAsFile, formatCurrency } from '../lib/api';
import { CONTRALORIA_SEAL_PNG_DATA_URL } from '../lib/contraloriaSealDataUrl';
import { exportToExcel, exportToPdf, type ExportColumn } from '../lib/exportReports';
import { PdfCanvasViewer } from './PdfCanvasViewer';
import type {
  CloudArchiveResponse,
  CloudObjectCategory,
  CloudStorageObjectItem,
  ImpresionesAdminResponse,
  MisImpresionesResponse,
  MonthlyGeneratedReportRow,
  MonthlyItemRow,
  MonthlyItemUpdateInput,
  MonthlyReportPayload,
  MonthlySectionRow,
  MonthlySummaryPayload,
  PedidoEstado,
  ReporteAgotadoRow,
  ReporteGeneralRow,
  ReporteMasVendidoRow,
  ReporteMovimientoRow,
  ReportePedidoRow,
  ReporteStockBajoRow,
  UnifiedExcelPreviewInfo,
  UserRole,
} from '../types';

type ReportTab =
  | 'general'
  | 'mensual'
  | 'excel-unificado'
  | 'mas-vendidos'
  | 'agotados'
  | 'stock-bajo'
  | 'movimientos'
  | 'pedidos'
  | 'impresiones'
  | 'mis-impresiones'
  | 'respaldo-nube';

const MESES_ANIO: { value: string; label: string }[] = [
  { value: '01', label: 'Enero' },
  { value: '02', label: 'Febrero' },
  { value: '03', label: 'Marzo' },
  { value: '04', label: 'Abril' },
  { value: '05', label: 'Mayo' },
  { value: '06', label: 'Junio' },
  { value: '07', label: 'Julio' },
  { value: '08', label: 'Agosto' },
  { value: '09', label: 'Septiembre' },
  { value: '10', label: 'Octubre' },
  { value: '11', label: 'Noviembre' },
  { value: '12', label: 'Diciembre' },
];

const ANIOS_DISPONIBLES = ['2025', '2026', '2027', '2028'];

function formatBytesReadable(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseJsonOverrides(raw?: string): Record<string, string> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

function formatCommaDecimal(value: number | null | undefined, decimals: number, override?: string): string {
  if (override) return override;
  if (value === null || value === undefined || Number.isNaN(value)) return '';
  if (decimals === 0) return String(Math.round(value));
  return value.toFixed(decimals).replace('.', ',');
}

interface ReportesViewProps {
  currentUserId?: number;
  currentUserName: string;
  currentUsername?: string;
  userRole: UserRole;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function ReportesView({
  currentUserId,
  currentUserName,
  currentUsername,
  userRole,
  onNotify,
}: ReportesViewProps) {
  const isAdmin = userRole === 'ADMIN';
  const isEmpleado = userRole === 'EMPLEADO';

  const [tab, setTab] = useState<ReportTab>('general');
  const [loading, setLoading] = useState(true);

  const [generalRows, setGeneralRows] = useState<ReporteGeneralRow[]>([]);
  const [monthlyReport, setMonthlyReport] = useState<MonthlyReportPayload | null>(null);
  const [monthlySummary, setMonthlySummary] = useState<MonthlySummaryPayload | null>(null);
  const [mensualAnio, setMensualAnio] = useState('2026');
  const [mensualMes, setMensualMes] = useState('10');
  const mensualPeriodo = `${mensualAnio}-${mensualMes}`;
  const summaryAnio = mensualAnio === '2025' ? '2026' : mensualAnio;
  const [mensualSeccion, setMensualSeccion] = useState('TODAS');
  const [mensualQuery, setMensualQuery] = useState('');
  const [downloadingMensual, setDownloadingMensual] = useState(false);
  const [generatingMensualPdf, setGeneratingMensualPdf] = useState(false);
  const [downloadingSummaryExcel, setDownloadingSummaryExcel] = useState(false);
  const [generatingSummaryPdf, setGeneratingSummaryPdf] = useState(false);
  const [mensualPdfBytes, setMensualPdfBytes] = useState<Uint8Array | null>(null);
  const [activeGeneratedPdf, setActiveGeneratedPdf] = useState<MonthlyGeneratedReportRow | null>(null);
  const [mensualGenerados, setMensualGenerados] = useState<MonthlyGeneratedReportRow[]>([]);
  const [unificadoAnio, setUnificadoAnio] = useState<string>('TODOS');
  const [unificadoIncluirResumen, setUnificadoIncluirResumen] = useState(true);
  const [unificadoPreview, setUnificadoPreview] = useState<UnifiedExcelPreviewInfo | null>(null);
  const [downloadingUnificado, setDownloadingUnificado] = useState(false);
  const [createMonthOpen, setCreateMonthOpen] = useState(false);
  const [newMonthAnio, setNewMonthAnio] = useState('2026');
  const [newMonthMes, setNewMonthMes] = useState('11');
  const [sourceMonthPeriodo, setSourceMonthPeriodo] = useState('2026-10');
  const [creatingNewMonth, setCreatingNewMonth] = useState(false);
  const [editingItem, setEditingItem] = useState<MonthlyItemRow | null>(null);
  const [editForm, setEditForm] = useState<{
    cta_mayor: string;
    codigo_producto: string;
    descripcion: string;
    unidad: string;
    saldo_sept: string;
    precio_unitario: string;
    ingresos_oct: string;
    precio_ingreso: string;
    egresos_oct: string;
    num_egreso_nota: string;
    consumo_enero: string;
    consumo_precio_unit: string;
  } | null>(null);
  const [savingEditItem, setSavingEditItem] = useState(false);
  const [cloudArchive, setCloudArchive] = useState<CloudArchiveResponse | null>(null);
  const [cloudCategoria, setCloudCategoria] = useState<'TODAS' | CloudObjectCategory>('TODAS');
  const [cloudQuery, setCloudQuery] = useState('');
  const [creatingFullBackup, setCreatingFullBackup] = useState(false);
  const [cloudPreviewObj, setCloudPreviewObj] = useState<CloudStorageObjectItem | null>(null);
  const [cloudPreviewBytes, setCloudPreviewBytes] = useState<Uint8Array | null>(null);
  const [loadingCloudPreview, setLoadingCloudPreview] = useState(false);
  const [masVendidosRows, setMasVendidosRows] = useState<ReporteMasVendidoRow[]>([]);
  const [agotadosRows, setAgotadosRows] = useState<ReporteAgotadoRow[]>([]);
  const [stockBajoRows, setStockBajoRows] = useState<ReporteStockBajoRow[]>([]);
  const [movimientoRows, setMovimientoRows] = useState<ReporteMovimientoRow[]>([]);
  const [pedidoRows, setPedidoRows] = useState<ReportePedidoRow[]>([]);

  // Impresiones state (ADMIN & EMPLEADO)
  const [impresionesAdmin, setImpresionesAdmin] = useState<ImpresionesAdminResponse | null>(null);
  const [misImpresiones, setMisImpresiones] = useState<MisImpresionesResponse | null>(null);
  const [selectedImpresora, setSelectedImpresora] = useState('TODAS');
  const [selectedLoteId, setSelectedLoteId] = useState<'TODOS' | number>('TODOS');
  const [impresionQuery, setImpresionQuery] = useState('');
  const [uploadingExcel, setUploadingExcel] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{
    archivo_nombre: string;
    total_filas: number;
    total_paginas: number;
    filas_vinculadas: number;
    filas_sin_vincular: number;
    impresoras_detectadas: string[];
  } | null>(null);
  const [excelImportError, setExcelImportError] = useState<string | null>(null);
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const hasAutoSelectedMensualRef = useRef(false);

  const [movTipo, setMovTipo] = useState<'TODOS' | 'ENTRADA' | 'SALIDA' | 'AJUSTE'>('TODOS');
  const [pedEstado, setPedEstado] = useState<'TODOS' | PedidoEstado>('TODOS');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');

  const [page, setPage] = useState(1);
  const pageSize = 15;

  async function loadMisImpresionesSummary() {
    if (!isEmpleado) return;
    try {
      const params = new URLSearchParams();
      if (selectedImpresora !== 'TODAS') params.set('impresora', selectedImpresora);
      if (selectedLoteId !== 'TODOS') params.set('lote_id', String(selectedLoteId));
      if (impresionQuery.trim()) params.set('q', impresionQuery.trim());
      if (desde) params.set('desde', desde);
      if (hasta) params.set('hasta', hasta);
      const data = await apiRequest<MisImpresionesResponse>(`/api/reportes/mis-impresiones?${params.toString()}`);
      setMisImpresiones(data);
    } catch {
      // Non-blocking summary refresh
    }
  }

  async function loadMensualGenerados() {
    try {
      const rows = await apiRequest<MonthlyGeneratedReportRow[]>('/api/reportes/mensual/generados');
      setMensualGenerados(rows);
    } catch {
      // Non-blocking archive list refresh
    }
  }

  async function loadReport() {
    setLoading(true);
    try {
      if (tab === 'general') {
        const rows = await apiRequest<ReporteGeneralRow[]>('/api/reportes/general');
        setGeneralRows(rows);
      } else if (tab === 'mensual') {
        const [payload, generados, summaryPayload] = await Promise.all([
          apiRequest<MonthlyReportPayload>(
            `/api/reportes/mensual?periodo=${encodeURIComponent(mensualPeriodo)}`
          ),
          apiRequest<MonthlyGeneratedReportRow[]>('/api/reportes/mensual/generados'),
          apiRequest<MonthlySummaryPayload>(
            `/api/reportes/mensual/resumen?anio=${encodeURIComponent(summaryAnio)}`
          ),
        ]);
        const latestStored = payload.periodos?.[0];
        if (!hasAutoSelectedMensualRef.current) {
          hasAutoSelectedMensualRef.current = true;
          if (latestStored && latestStored > mensualPeriodo) {
            const [latestY, latestM] = latestStored.split('-');
            if (latestY && latestM) {
              setMensualAnio(latestY);
              setMensualMes(latestM);
            }
          }
        }
        setMonthlyReport(payload);
        setMensualGenerados(generados);
        setMonthlySummary(summaryPayload);
      } else if (tab === 'excel-unificado') {
        const [preview, generados] = await Promise.all([
          apiRequest<UnifiedExcelPreviewInfo>(
            `/api/reportes/mensual/excel-unificado/preview?anio=${encodeURIComponent(unificadoAnio)}`
          ),
          apiRequest<MonthlyGeneratedReportRow[]>('/api/reportes/mensual/generados'),
        ]);
        setUnificadoPreview(preview);
        setMensualGenerados(generados);
      } else if (tab === 'respaldo-nube') {
        const params = new URLSearchParams();
        if (cloudCategoria !== 'TODAS') params.set('categoria', cloudCategoria);
        if (cloudQuery.trim()) params.set('q', cloudQuery.trim());
        const archive = await apiRequest<CloudArchiveResponse>(`/api/cloud/objetos?${params.toString()}`);
        setCloudArchive(archive);
      } else if (tab === 'mas-vendidos') {
        const rows = await apiRequest<ReporteMasVendidoRow[]>('/api/reportes/mas-vendidos');
        setMasVendidosRows(rows);
      } else if (tab === 'agotados') {
        const rows = await apiRequest<ReporteAgotadoRow[]>('/api/reportes/agotados');
        setAgotadosRows(rows);
      } else if (tab === 'stock-bajo') {
        const rows = await apiRequest<ReporteStockBajoRow[]>('/api/reportes/stock-bajo');
        setStockBajoRows(rows);
      } else if (tab === 'movimientos' && isAdmin) {
        const params = new URLSearchParams();
        params.set('tipo', movTipo);
        if (desde) params.set('desde', desde);
        if (hasta) params.set('hasta', hasta);
        const rows = await apiRequest<ReporteMovimientoRow[]>(`/api/reportes/movimientos?${params.toString()}`);
        setMovimientoRows(rows);
      } else if (tab === 'impresiones' && isAdmin) {
        const params = new URLSearchParams();
        if (selectedImpresora !== 'TODAS') params.set('impresora', selectedImpresora);
        if (selectedLoteId !== 'TODOS') params.set('lote_id', String(selectedLoteId));
        if (impresionQuery.trim()) params.set('q', impresionQuery.trim());
        if (desde) params.set('desde', desde);
        if (hasta) params.set('hasta', hasta);
        const data = await apiRequest<ImpresionesAdminResponse>(`/api/reportes/impresiones?${params.toString()}`);
        setImpresionesAdmin(data);
      } else if (tab === 'mis-impresiones' && isEmpleado) {
        const params = new URLSearchParams();
        if (selectedImpresora !== 'TODAS') params.set('impresora', selectedImpresora);
        if (selectedLoteId !== 'TODOS') params.set('lote_id', String(selectedLoteId));
        if (impresionQuery.trim()) params.set('q', impresionQuery.trim());
        if (desde) params.set('desde', desde);
        if (hasta) params.set('hasta', hasta);
        const data = await apiRequest<MisImpresionesResponse>(`/api/reportes/mis-impresiones?${params.toString()}`);
        setMisImpresiones(data);
      } else {
        const params = new URLSearchParams();
        if (pedEstado !== 'TODOS') params.set('estado', pedEstado);
        if (desde) params.set('desde', desde);
        if (hasta) params.set('hasta', hasta);
        const rows = await apiRequest<ReportePedidoRow[]>(`/api/reportes/pedidos?${params.toString()}`);
        setPedidoRows(rows);
      }
      setPage(1);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al generar el reporte.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadReport();
  }, [
    tab,
    mensualPeriodo,
    unificadoAnio,
    movTipo,
    pedEstado,
    desde,
    hasta,
    selectedImpresora,
    selectedLoteId,
    impresionQuery,
    cloudCategoria,
    cloudQuery,
    currentUserId,
  ]);

  // Keep EMPLEADO "Mis impresiones" summary box updated immediately upon opening Reportes or switching user
  useEffect(() => {
    if (isEmpleado && tab !== 'mis-impresiones') {
      void loadMisImpresionesSummary();
    }
  }, [isEmpleado, currentUserId]);

  async function handleUploadImpresionesExcel(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setExcelImportError(null);
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.xlsx') && !lower.endsWith('.xls') && !lower.endsWith('.csv')) {
      const msg = 'Formato no compatible. Selecciona un archivo Excel válido (.xlsx, .xls o .csv).';
      setExcelImportError(msg);
      onNotify('error', msg);
      return;
    }
    if (file.size === 0) {
      const msg = 'El archivo Excel seleccionado está vacío (0 bytes).';
      setExcelImportError(msg);
      onNotify('error', msg);
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      const msg = 'El archivo Excel supera el límite máximo permitido de 10 MB.';
      setExcelImportError(msg);
      onNotify('error', msg);
      return;
    }

    setUploadingExcel(true);
    try {
      const buffer = await file.arrayBuffer();
      const base64 = uint8ArrayToBase64(new Uint8Array(buffer));
      const res = await apiRequest<{
        lote_id: number;
        archivo_nombre: string;
        total_filas: number;
        total_paginas: number;
        filas_vinculadas: number;
        filas_sin_vincular: number;
        impresoras_detectadas: string[];
      }>('/api/reportes/impresiones/importar', {
        method: 'POST',
        body: JSON.stringify({
          filename: file.name,
          base64,
        }),
      });
      setImportFeedback(res);
      setExcelImportError(null);
      setSelectedImpresora('TODAS');
      setSelectedLoteId(res.lote_id);
      onNotify(
        'success',
        `Excel guardado permanentemente: ${res.total_filas} registro(s), ${res.total_paginas} página(s) y ${res.impresoras_detectadas.length} impresora(s).`
      );
      await loadReport();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'No se pudo leer el archivo Excel. Verifica que no esté dañado o mal formateado.';
      setExcelImportError(msg);
      setImportFeedback(null);
      onNotify('error', msg);
    } finally {
      setUploadingExcel(false);
    }
  }

  async function handleDownloadMonthlyExcel(targetPeriodo = mensualPeriodo) {
    setDownloadingMensual(true);
    try {
      await apiDownload(
        `/api/reportes/mensual/excel?periodo=${encodeURIComponent(targetPeriodo)}`,
        `REPORTE_MENSUAL_EXISTENCIAS_LOS_RIOS_${targetPeriodo}.xlsx`
      );
      await loadMensualGenerados();
      onNotify('success', `Excel mensual (${targetPeriodo}) descargado y respaldado en la nube.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo descargar el Excel mensual.');
    } finally {
      setDownloadingMensual(false);
    }
  }

  async function handleGenerateMonthlyPdf(downloadAfter: boolean) {
    setGeneratingMensualPdf(true);
    try {
      const res = await apiRequest<{ report: MonthlyGeneratedReportRow }>('/api/reportes/mensual/pdf', {
        method: 'POST',
        body: JSON.stringify({ periodo: mensualPeriodo }),
      });
      const bytes = await apiFetchBytes(`/api/reportes/mensual/archivo/${res.report.id}`);
      setActiveGeneratedPdf(res.report);
      setMensualPdfBytes(bytes);
      await loadMensualGenerados();

      if (downloadAfter) {
        downloadBytesAsFile(bytes, res.report.nombre_archivo, 'application/pdf');
        onNotify('success', `PDF mensual (${mensualPeriodo}) generado, descargado y almacenado en la nube.`);
      } else {
        onNotify('success', `PDF mensual (${mensualPeriodo}) generado y almacenado en la nube.`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo generar el PDF del reporte mensual.');
    } finally {
      setGeneratingMensualPdf(false);
    }
  }

  async function handleOpenArchivedReportPdf(item: MonthlyGeneratedReportRow) {
    if (item.formato !== 'PDF') {
      await apiDownload(`/api/reportes/mensual/archivo/${item.id}?download=1`, item.nombre_archivo);
      return;
    }
    setGeneratingMensualPdf(true);
    try {
      const bytes = await apiFetchBytes(`/api/reportes/mensual/archivo/${item.id}`);
      setActiveGeneratedPdf(item);
      setMensualPdfBytes(bytes);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo abrir el PDF respaldado.');
    } finally {
      setGeneratingMensualPdf(false);
    }
  }

  async function handleDownloadSummaryExcel(targetAnio = summaryAnio) {
    setDownloadingSummaryExcel(true);
    try {
      await apiDownload(
        `/api/reportes/mensual/resumen/excel?anio=${encodeURIComponent(targetAnio)}`,
        `REPORTE_RESUMEN_CONSOLIDADO_LOS_RIOS_${targetAnio}.xlsx`
      );
      await loadMensualGenerados();
      onNotify('success', `Excel del Resumen Consolidado (${targetAnio}) descargado y respaldado.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo descargar el Excel del resumen.');
    } finally {
      setDownloadingSummaryExcel(false);
    }
  }

  async function handleGenerateSummaryPdf(downloadAfter: boolean, targetAnio = summaryAnio) {
    setGeneratingSummaryPdf(true);
    try {
      const res = await apiRequest<{ report: MonthlyGeneratedReportRow }>('/api/reportes/mensual/resumen/pdf', {
        method: 'POST',
        body: JSON.stringify({ anio: targetAnio }),
      });
      const bytes = await apiFetchBytes(`/api/reportes/mensual/archivo/${res.report.id}`);
      setActiveGeneratedPdf(res.report);
      setMensualPdfBytes(bytes);
      await loadMensualGenerados();
      if (downloadAfter) {
        downloadBytesAsFile(bytes, res.report.nombre_archivo, 'application/pdf');
        onNotify('success', `PDF del Resumen Consolidado (${targetAnio}) generado y descargado.`);
      } else {
        onNotify('success', `PDF del Resumen Consolidado (${targetAnio}) generado y listo para visualizar.`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo generar el PDF del resumen.');
    } finally {
      setGeneratingSummaryPdf(false);
    }
  }

  async function handleDownloadUnifiedExcel() {
    setDownloadingUnificado(true);
    try {
      const qs = new URLSearchParams({
        anio: unificadoAnio,
        incluirResumen: unificadoIncluirResumen ? '1' : '0',
      });
      const fallbackName =
        unificadoAnio === 'TODOS'
          ? 'LIBRO_UNIFICADO_REPORTES_MENSUALES_LOS_RIOS.xlsx'
          : `LIBRO_UNIFICADO_REPORTES_MENSUALES_LOS_RIOS_${unificadoAnio}.xlsx`;
      await apiDownload(`/api/reportes/mensual/excel-unificado?${qs.toString()}`, fallbackName);
      await loadMensualGenerados();
      onNotify(
        'success',
        'Libro Excel unificado descargado con todos los meses creados y respaldado en la nube.'
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'No se pudo generar el libro Excel unificado.'
      );
    } finally {
      setDownloadingUnificado(false);
    }
  }

  function handleOpenEditItemModal(item: MonthlyItemRow) {
    if (!isAdmin) return;
    setEditingItem(item);
    setEditForm({
      cta_mayor: item.cta_mayor,
      codigo_producto: item.codigo_producto,
      descripcion: item.descripcion,
      unidad: item.unidad,
      saldo_sept: String(item.saldo_sept),
      precio_unitario: String(item.precio_unitario),
      ingresos_oct: String(item.ingresos_oct),
      precio_ingreso: String(item.precio_ingreso),
      egresos_oct: String(item.egresos_oct),
      num_egreso_nota: item.num_egreso_nota || '',
      consumo_enero: item.consumo_enero === null ? '' : String(item.consumo_enero),
      consumo_precio_unit: item.consumo_precio_unit === null ? '' : String(item.consumo_precio_unit),
    });
  }

  async function handleSaveEditItem() {
    if (!editingItem || !editForm) return;
    const toNum = (s: string) => Number(s.replace(',', '.'));
    const saldoSept = toNum(editForm.saldo_sept);
    const precioUnit = toNum(editForm.precio_unitario);
    const ingresos = toNum(editForm.ingresos_oct);
    const precioIng = toNum(editForm.precio_ingreso);
    const egresos = toNum(editForm.egresos_oct);

    if (
      !Number.isFinite(saldoSept) ||
      saldoSept < 0 ||
      !Number.isFinite(precioUnit) ||
      precioUnit < 0 ||
      !Number.isFinite(ingresos) ||
      ingresos < 0 ||
      !Number.isFinite(precioIng) ||
      precioIng < 0 ||
      !Number.isFinite(egresos) ||
      egresos < 0
    ) {
      onNotify('error', 'Todos los valores numéricos deben ser mayores o iguales a 0.');
      return;
    }

    if (egresos > saldoSept + ingresos) {
      onNotify('error', 'Los egresos no pueden superar el total de existencias (Saldo inicial + Ingresos).');
      return;
    }

    const updates: MonthlyItemUpdateInput = {
      cta_mayor: editForm.cta_mayor.trim(),
      codigo_producto: editForm.codigo_producto.trim(),
      descripcion: editForm.descripcion.trim(),
      unidad: editForm.unidad.trim(),
      saldo_sept: saldoSept,
      precio_unitario: precioUnit,
      ingresos_oct: ingresos,
      precio_ingreso: precioIng,
      egresos_oct: egresos,
      num_egreso_nota: editForm.num_egreso_nota.trim(),
    };

    if (editingItem.consumo_enero !== null && editForm.consumo_enero.trim() !== '') {
      const c = toNum(editForm.consumo_enero);
      if (Number.isFinite(c) && c >= 0) updates.consumo_enero = c;
    }
    if (editingItem.consumo_precio_unit !== null && editForm.consumo_precio_unit.trim() !== '') {
      const cu = toNum(editForm.consumo_precio_unit);
      if (Number.isFinite(cu) && cu >= 0) updates.consumo_precio_unit = cu;
    }

    setSavingEditItem(true);
    try {
      const res = await apiRequest<{
        report: MonthlyReportPayload;
        updatedItem: MonthlyItemRow;
        summary: MonthlySummaryPayload;
        cascadedPeriods?: string[];
      }>('/api/reportes/mensual/item', {
        method: 'PATCH',
        body: JSON.stringify({
          periodo: mensualPeriodo,
          orden: editingItem.orden,
          updates,
        }),
      });
      setMonthlyReport(res.report);
      setMonthlySummary(res.summary);
      setEditingItem(null);
      setEditForm(null);
      const cascaded = res.cascadedPeriods ?? [];
      onNotify(
        'success',
        cascaded.length > 0
          ? `Ítem ${res.updatedItem.codigo_producto} actualizado en ${mensualPeriodo}. Se recalcularon automáticamente ${cascaded.length} mes(es) posteriores (${cascaded.join(', ')}) y el Resumen Consolidado.`
          : `Ítem ${res.updatedItem.codigo_producto} actualizado en ${mensualPeriodo} y sincronizado con el catálogo y el Resumen Consolidado.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo guardar el cambio del ítem.');
    } finally {
      setSavingEditItem(false);
    }
  }

  function handleOpenCreateMonthModal() {
    const sorted = [...(monthlyReport?.periodos ?? ['2026-10'])].sort();
    const latest = sorted[sorted.length - 1] ?? mensualPeriodo;
    const [yrStr, moStr] = latest.split('-');
    const yr = Number(yrStr) || 2026;
    const mo = Number(moStr) || 10;
    const nextYr = mo === 12 ? yr + 1 : yr;
    const nextMo = mo === 12 ? 1 : mo + 1;
    setNewMonthAnio(String(nextYr));
    setNewMonthMes(String(nextMo).padStart(2, '0'));
    setSourceMonthPeriodo(latest);
    setCreateMonthOpen(true);
  }

  async function handleCreateNewMonth() {
    const newPeriodo = `${newMonthAnio}-${newMonthMes}`;
    setCreatingNewMonth(true);
    try {
      const res = await apiRequest<{ report: MonthlyReportPayload }>('/api/reportes/mensual/crear-mes', {
        method: 'POST',
        body: JSON.stringify({
          periodo_nuevo: newPeriodo,
          periodo_origen: sourceMonthPeriodo,
        }),
      });
      setCreateMonthOpen(false);
      setMensualAnio(newMonthAnio);
      setMensualMes(newMonthMes);
      setMensualSeccion('TODAS');
      setMensualQuery('');
      setMonthlyReport(res.report);
      const updatedSummary = await apiRequest<MonthlySummaryPayload>(
        `/api/reportes/mensual/resumen?anio=${encodeURIComponent(newMonthAnio === '2025' ? '2026' : newMonthAnio)}`
      );
      setMonthlySummary(updatedSummary);
      onNotify(
        'success',
        `Mes ${newPeriodo} creado con ${res.report.items.length} ítem(s) copiados desde ${sourceMonthPeriodo} y cálculos automáticos de entradas y egresos.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo crear el nuevo mes.');
    } finally {
      setCreatingNewMonth(false);
    }
  }

  async function handleCreateFullCloudBackup() {
    setCreatingFullBackup(true);
    try {
      const res = await apiRequest<{ object: CloudStorageObjectItem }>('/api/cloud/respaldo-completo', {
        method: 'POST',
      });
      onNotify('success', `Respaldo integral guardado en la nube: ${res.object.nombre_archivo}`);
      await loadReport();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo crear el respaldo integral.');
    } finally {
      setCreatingFullBackup(false);
    }
  }

  async function handlePreviewCloudPdf(obj: CloudStorageObjectItem) {
    setLoadingCloudPreview(true);
    setCloudPreviewObj(obj);
    setCloudPreviewBytes(null);
    try {
      const bytes = await apiFetchBytes(`/api/cloud/objetos/${obj.id}/descargar?inline=1`);
      setCloudPreviewBytes(bytes);
    } catch (err) {
      setCloudPreviewObj(null);
      onNotify('error', err instanceof Error ? err.message : 'No se pudo visualizar el documento PDF.');
    } finally {
      setLoadingCloudPreview(false);
    }
  }

  function handleExport(format: 'pdf' | 'excel') {
    const todayStamp = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Guayaquil',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    if (tab === 'mensual') {
      if (format === 'pdf') {
        void handleGenerateMonthlyPdf(true);
      } else {
        void handleDownloadMonthlyExcel();
      }
      return;
    }

    if (tab === 'general') {
      if (generalRows.length === 0) return onNotify('error', 'No hay datos para exportar.');
      const cols: ExportColumn<ReporteGeneralRow>[] = [
        { header: 'Código', accessor: (r) => r.codigo },
        { header: 'Producto', accessor: (r) => r.nombre },
        { header: 'Categoría', accessor: (r) => r.categoria },
        { header: 'Proveedor', accessor: (r) => r.proveedor },
        { header: 'Precio Unit.', accessor: (r) => Number(r.precio.toFixed(2)) },
        { header: 'Stock Actual', accessor: (r) => r.stock_actual },
        { header: 'Valor Total', accessor: (r) => Number(r.valor_total.toFixed(2)) },
        { header: 'Estado', accessor: (r) => r.estado },
      ];
      const totalVal = generalRows.reduce((acc, r) => acc + r.valor_total, 0);
      if (format === 'excel') {
        exportToExcel('Inventario General', `reporte_inventario_general_${todayStamp}`, cols, generalRows);
      } else {
        exportToPdf(
          'Reporte General de Inventario',
          'Listado consolidado de productos, existencias y valorización actual.',
          `reporte_inventario_general_${todayStamp}`,
          currentUserName,
          cols,
          generalRows,
          `Total productos: ${generalRows.length}   |   Valorización total: ${formatCurrency(totalVal)}`
        );
      }
      onNotify('success', `Reporte general exportado a ${format.toUpperCase()}.`);
    } else if (tab === 'mas-vendidos') {
      if (masVendidosRows.length === 0) return onNotify('error', 'No hay datos de salidas/ventas para exportar.');
      const cols: ExportColumn<ReporteMasVendidoRow>[] = [
        { header: 'Código', accessor: (r) => r.codigo },
        { header: 'Producto', accessor: (r) => r.nombre },
        { header: 'Categoría', accessor: (r) => r.categoria },
        { header: 'Unidades Egresadas', accessor: (r) => r.total_egresado },
        { header: 'Operaciones', accessor: (r) => r.total_operaciones },
        { header: 'Stock Actual', accessor: (r) => r.stock_actual },
        { header: 'Valor Egresado', accessor: (r) => Number(r.valor_estimado.toFixed(2)) },
        { header: 'Última Salida', accessor: (r) => r.ultima_salida || '—' },
      ];
      const totalUnidades = masVendidosRows.reduce((acc, r) => acc + r.total_egresado, 0);
      if (format === 'excel') {
        exportToExcel('Mas Vendidos', `reporte_productos_mas_egresados_${todayStamp}`, cols, masVendidosRows);
      } else {
        exportToPdf(
          'Reporte de Productos con Mayor Rotación',
          'Artículos ordenados por volumen total de unidades egresadas o despachadas.',
          `reporte_productos_mas_egresados_${todayStamp}`,
          currentUserName,
          cols,
          masVendidosRows,
          `Artículos con salidas: ${masVendidosRows.length}   |   Total egresado: ${totalUnidades} unid.`
        );
      }
      onNotify('success', `Reporte de mayor rotación exportado a ${format.toUpperCase()}.`);
    } else if (tab === 'agotados') {
      if (agotadosRows.length === 0) return onNotify('error', 'No hay productos agotados para exportar.');
      const cols: ExportColumn<ReporteAgotadoRow>[] = [
        { header: 'Código', accessor: (r) => r.codigo },
        { header: 'Producto', accessor: (r) => r.nombre },
        { header: 'Categoría', accessor: (r) => r.categoria },
        { header: 'Proveedor', accessor: (r) => r.proveedor },
        { header: 'Teléfono Proveedor', accessor: (r) => r.proveedor_telefono },
        { header: 'Stock Mínimo', accessor: (r) => r.stock_minimo },
        { header: 'Stock Actual', accessor: (r) => r.stock_actual },
      ];
      if (format === 'excel') {
        exportToExcel('Productos Agotados', `reporte_agotados_${todayStamp}`, cols, agotadosRows);
      } else {
        exportToPdf(
          'Reporte de Productos Agotados',
          'Productos con existencia igual a cero que requieren reposición inmediata.',
          `reporte_agotados_${todayStamp}`,
          currentUserName,
          cols,
          agotadosRows,
          `Total de productos agotados: ${agotadosRows.length}`
        );
      }
      onNotify('success', `Reporte de agotados exportado a ${format.toUpperCase()}.`);
    } else if (tab === 'stock-bajo') {
      if (stockBajoRows.length === 0) return onNotify('error', 'No hay productos con stock bajo para exportar.');
      const cols: ExportColumn<ReporteStockBajoRow>[] = [
        { header: 'Código', accessor: (r) => r.codigo },
        { header: 'Producto', accessor: (r) => r.nombre },
        { header: 'Categoría', accessor: (r) => r.categoria },
        { header: 'Proveedor', accessor: (r) => r.proveedor },
        { header: 'Stock Actual', accessor: (r) => r.stock_actual },
        { header: 'Stock Mínimo', accessor: (r) => r.stock_minimo },
        { header: 'Déficit', accessor: (r) => r.deficit_minimo },
      ];
      if (format === 'excel') {
        exportToExcel('Stock Bajo', `reporte_stock_bajo_${todayStamp}`, cols, stockBajoRows);
      } else {
        exportToPdf(
          'Reporte de Stock Bajo',
          'Productos cuya existencia es igual o inferior al umbral mínimo definido.',
          `reporte_stock_bajo_${todayStamp}`,
          currentUserName,
          cols,
          stockBajoRows,
          `Productos en alerta de stock bajo: ${stockBajoRows.length}`
        );
      }
      onNotify('success', `Reporte de stock bajo exportado a ${format.toUpperCase()}.`);
    } else if (tab === 'movimientos' && isAdmin) {
      if (movimientoRows.length === 0) return onNotify('error', 'No hay movimientos para exportar.');
      const cols: ExportColumn<ReporteMovimientoRow>[] = [
        { header: 'Folio', accessor: (r) => r.folio },
        { header: 'Tipo', accessor: (r) => r.tipo },
        { header: 'Fecha', accessor: (r) => r.fecha },
        { header: 'Código', accessor: (r) => r.producto_codigo },
        { header: 'Producto', accessor: (r) => r.producto_nombre },
        { header: 'Cantidad', accessor: (r) => r.cantidad },
        { header: 'Contraparte', accessor: (r) => r.contraparte },
        { header: 'Responsable', accessor: (r) => r.responsable },
      ];
      if (format === 'excel') {
        exportToExcel('Historial Movimientos', `reporte_movimientos_${todayStamp}`, cols, movimientoRows);
      } else {
        exportToPdf(
          'Historial de Entradas, Salidas y Ajustes',
          'Trazabilidad consolidada de movimientos de inventario.',
          `reporte_movimientos_${todayStamp}`,
          currentUserName,
          cols,
          movimientoRows,
          `Total movimientos listados: ${movimientoRows.length}`
        );
      }
      onNotify('success', `Historial exportado a ${format.toUpperCase()}.`);
    } else if (tab === 'impresiones' && isAdmin) {
      const rows = impresionesAdmin?.rows ?? [];
      if (rows.length === 0) return onNotify('error', 'No hay registros de impresiones para exportar.');
      const cols: ExportColumn<(typeof rows)[number]>[] = [
        { header: 'Archivo Excel', accessor: (r) => r.archivo_nombre || `Lote #${r.lote_id}` },
        { header: 'Usuario Reporte', accessor: (r) => r.usuario_reporte },
        { header: 'Usuario Sistema', accessor: (r) => r.sistema_usuario_nombre || 'Sin vincular' },
        { header: 'Impresora', accessor: (r) => r.impresora },
        { header: 'Documento', accessor: (r) => r.documento || '—' },
        { header: 'Páginas', accessor: (r) => r.paginas },
        { header: 'Copias', accessor: (r) => r.copias },
        { header: 'Fecha', accessor: (r) => r.fecha || '—' },
      ];
      const totalPags = rows.reduce((acc, r) => acc + r.paginas, 0);
      if (format === 'excel') {
        exportToExcel('Impresiones', `reporte_impresiones_${todayStamp}`, cols, rows);
      } else {
        exportToPdf(
          'Reporte Consolidado de Impresiones',
          'Detalle por impresora y usuario institucional cargado desde archivo Excel.',
          `reporte_impresiones_${todayStamp}`,
          currentUserName,
          cols,
          rows,
          `Trabajos: ${rows.length}   |   Total páginas: ${totalPags}`
        );
      }
      onNotify('success', `Reporte de impresiones exportado a ${format.toUpperCase()}.`);
    } else if (tab === 'mis-impresiones' && isEmpleado) {
      const rows = misImpresiones?.rows ?? [];
      if (rows.length === 0) return onNotify('error', 'No tienes registros de impresiones para exportar.');
      const cols: ExportColumn<(typeof rows)[number]>[] = [
        { header: 'Archivo Excel', accessor: (r) => r.archivo_nombre || `Lote #${r.lote_id}` },
        { header: 'Impresora', accessor: (r) => r.impresora },
        { header: 'Documento', accessor: (r) => r.documento || '—' },
        { header: 'Páginas', accessor: (r) => r.paginas },
        { header: 'Copias', accessor: (r) => r.copias },
        { header: 'Fecha', accessor: (r) => r.fecha || '—' },
      ];
      const totalPags = rows.reduce((acc, r) => acc + r.paginas, 0);
      if (format === 'excel') {
        exportToExcel('Mis Impresiones', `mis_impresiones_${todayStamp}`, cols, rows);
      } else {
        exportToPdf(
          'Mis Impresiones Institucionales',
          `Historial individual de impresiones registradas para ${currentUserName}.`,
          `mis_impresiones_${todayStamp}`,
          currentUserName,
          cols,
          rows,
          `Trabajos: ${rows.length}   |   Total páginas: ${totalPags}`
        );
      }
      onNotify('success', `Tus impresiones fueron exportadas a ${format.toUpperCase()}.`);
    } else {
      if (pedidoRows.length === 0) return onNotify('error', 'No hay pedidos para exportar.');
      const cols: ExportColumn<ReportePedidoRow>[] = [
        { header: 'N° Pedido', accessor: (r) => r.numero_pedido },
        { header: 'Fecha', accessor: (r) => r.fecha_solicitud },
        { header: 'Solicitante', accessor: (r) => r.solicitante },
        { header: 'Requirente', accessor: (r) => r.requirente },
        { header: 'Solicitud N°', accessor: (r) => r.solicitud_numero || '—' },
        { header: 'Artículos', accessor: (r) => r.resumen_articulos },
        { header: 'Unidades', accessor: (r) => r.total_unidades },
        { header: 'Estado', accessor: (r) => r.estado },
        { header: 'Egreso N°', accessor: (r) => r.numero_egreso || '—' },
        { header: 'Atendido por', accessor: (r) => r.atendido_por || '—' },
      ];
      const totalUnidades = pedidoRows.reduce((acc, r) => acc + r.total_unidades, 0);
      if (format === 'excel') {
        exportToExcel('Pedidos de Egreso', `reporte_pedidos_${todayStamp}`, cols, pedidoRows);
      } else {
        exportToPdf(
          'Reporte de Pedidos de Egreso',
          !isAdmin
            ? 'Historial de pedidos realizados desde su cuenta institucional.'
            : 'Control consolidado de pedidos de egreso recibidos, pendientes y despachados.',
          `reporte_pedidos_${todayStamp}`,
          currentUserName,
          cols,
          pedidoRows,
          `Total pedidos: ${pedidoRows.length}   |   Total unidades solicitadas: ${totalUnidades}`
        );
      }
      onNotify('success', `Reporte de pedidos exportado a ${format.toUpperCase()}.`);
    }
  }

  const availableTabs: { id: ReportTab; label: string }[] = [
    { id: 'general', label: 'Inventario general' },
    { id: 'mensual', label: 'Reporte mensual (12 meses / PDF / Excel)' },
    { id: 'excel-unificado', label: 'Libro Excel Unificado' },
    { id: 'mas-vendidos', label: 'Más vendidos / egresados' },
    { id: 'stock-bajo', label: 'Stock bajo' },
    { id: 'agotados', label: 'Productos agotados' },
    ...(isAdmin ? [{ id: 'movimientos' as ReportTab, label: 'Entradas y salidas' }] : []),
    { id: 'pedidos', label: isAdmin ? 'Pedidos de egreso' : 'Mis pedidos' },
    ...(isAdmin ? [{ id: 'impresiones' as ReportTab, label: 'Impresiones' }] : []),
    ...(isEmpleado ? [{ id: 'mis-impresiones' as ReportTab, label: 'Mis impresiones' }] : []),
    { id: 'respaldo-nube', label: 'Respaldo en la nube' },
  ];

  const activeListLength =
    tab === 'general'
      ? generalRows.length
      : tab === 'mensual' || tab === 'excel-unificado'
        ? 0
        : tab === 'respaldo-nube'
          ? (cloudArchive?.rows.length ?? 0)
          : tab === 'mas-vendidos'
            ? masVendidosRows.length
            : tab === 'agotados'
              ? agotadosRows.length
              : tab === 'stock-bajo'
                ? stockBajoRows.length
                : tab === 'movimientos'
                  ? movimientoRows.length
                  : tab === 'impresiones'
                    ? (impresionesAdmin?.rows.length ?? 0)
                    : tab === 'mis-impresiones'
                      ? (misImpresiones?.rows.length ?? 0)
                      : pedidoRows.length;

  const totalPages = Math.max(1, Math.ceil(activeListLength / pageSize));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * pageSize;

  return (
    <div className="space-y-5">
      {/* EMPLEADO Dedicated "Mis impresiones" Highlight Card */}
      {isEmpleado && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="p-2.5 rounded-xl bg-[#0B1426] text-emerald-400 shrink-0">
              <Printer className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">Mis impresiones</h2>
                <span className="px-2 py-0.5 text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md">
                  Cuenta: {misImpresiones?.propietario?.nombre_completo || currentUserName}
                  {currentUsername ? ` · ${currentUsername}` : ''}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                Consulta únicamente las impresiones asociadas a tu usuario detectado al iniciar sesión. Nunca se
                muestra información de otras personas.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-4 text-xs font-mono text-slate-700 tabular-nums">
                <span>
                  <strong className="text-slate-900">{misImpresiones?.resumen.total_paginas ?? 0}</strong> páginas
                </span>
                <span className="text-slate-300">·</span>
                <span>
                  <strong className="text-slate-900">{misImpresiones?.resumen.total_trabajos ?? 0}</strong> trabajos
                </span>
                <span className="text-slate-300">·</span>
                <span>
                  <strong className="text-slate-900">{misImpresiones?.resumen.impresoras_usadas ?? 0}</strong>{' '}
                  impresora(s)
                </span>
                <span className="text-slate-300">·</span>
                <span>
                  <strong className="text-slate-900">{misImpresiones?.resumen.total_archivos ?? 0}</strong> archivo(s)
                  Excel
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setTab('mis-impresiones')}
            className={`inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'mis-impresiones'
                ? 'bg-emerald-700 text-white'
                : 'bg-[#0B1426] hover:bg-blue-900 text-white'
            }`}
          >
            <Printer className="w-4 h-4" />
            <span>{tab === 'mis-impresiones' ? 'Viendo Mis impresiones' : 'Ver Mis impresiones'}</span>
          </button>
        </div>
      )}

      {/* Tabs & Export Controls */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl w-full xl:w-auto">
          {availableTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setSelectedImpresora('TODAS');
                setSelectedLoteId('TODOS');
                setImpresionQuery('');
              }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                tab === item.id ? 'bg-[#0B1426] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab !== 'respaldo-nube' && tab !== 'excel-unificado' && (
          <div className="flex flex-wrap items-center gap-2">
            {tab === 'mensual' && (
              <>
                <button
                  type="button"
                  onClick={() => setTab('excel-unificado')}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Layers className="w-4 h-4" />
                  <span>Unificar meses en Excel</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenCreateMonthModal}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Crear nuevo mes</span>
                </button>
                <button
                  type="button"
                  disabled={generatingMensualPdf}
                  onClick={() => void handleGenerateMonthlyPdf(false)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
                >
                  <Eye className="w-4 h-4" />
                  <span>{generatingMensualPdf ? 'Generando PDF...' : 'Generar y Ver PDF'}</span>
                </button>
              </>
            )}
            <button
              type="button"
              disabled={tab === 'mensual' && generatingMensualPdf}
              onClick={() => handleExport('pdf')}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-[#0B1426] hover:bg-blue-900 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              <span>
                {tab === 'mensual'
                  ? generatingMensualPdf
                    ? 'Generando...'
                    : 'Descargar PDF'
                  : 'Exportar PDF'}
              </span>
            </button>
            <button
              type="button"
              disabled={tab === 'mensual' && downloadingMensual}
              onClick={() => handleExport('excel')}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>
                {tab === 'mensual'
                  ? downloadingMensual
                    ? 'Generando Excel...'
                    : 'Descargar Excel (.xlsx)'
                  : 'Exportar Excel'}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Filters & 12-Month Selector for Mensual */}
      {tab === 'mensual' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <img
                  src={CONTRALORIA_SEAL_PNG_DATA_URL}
                  alt="Contraloría General del Estado"
                  className="w-11 h-11 object-contain shrink-0"
                />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm sm:text-base font-bold text-slate-900">
                      {monthlyReport
                        ? `${monthlyReport.meta.titulo_linea_1} — ${monthlyReport.meta.titulo_linea_2}`
                        : `Reporte Mensual de Existencias (${mensualPeriodo})`}
                    </h2>
                    {monthlyReport && (
                      <span
                        className={`px-2 py-0.5 text-[10px] font-semibold rounded-md ${
                          monthlyReport.meta.es_respaldo_oficial
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-blue-100 text-blue-800'
                        }`}
                      >
                        {monthlyReport.meta.es_respaldo_oficial
                          ? 'Respaldo oficial PDF exacto'
                          : 'Cálculo automático (Entradas y Pedidos despachados)'}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {monthlyReport?.meta.titulo_linea_3 ?? `Período ${mensualPeriodo}`} ·{' '}
                    <strong className="text-slate-900">{monthlyReport?.items.length ?? 0}</strong> ítems en{' '}
                    <strong className="text-slate-900">{monthlyReport?.secciones.length ?? 0}</strong> secciones ·
                    Almacenamiento automático en la nube.
                  </p>
                </div>
              </div>

              {/* Quick jump to imported official PDF snapshots */}
              <div className="flex flex-wrap items-center gap-1.5">
                {[...(monthlyReport?.periodos ?? ['2025-12', '2026-10'])]
                  .sort()
                  .map((p) => {
                    const [yr, mo] = p.split('-');
                    const mLabel = MESES_ANIO.find((m) => m.value === mo)?.label.slice(0, 3) ?? mo;
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          setMensualAnio(yr);
                          setMensualMes(mo);
                        }}
                        className={`px-2 py-1 text-[11px] font-semibold rounded-lg border cursor-pointer transition-colors ${
                          mensualPeriodo === p
                            ? 'bg-[#0B1426] text-white border-[#0B1426]'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {mLabel} {yr.slice(-2)}
                      </button>
                    );
                  })}
              </div>
            </div>

            {/* 12-Month Dropdown + Year + Section + Search + Confirm Action */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Mes del año (12 meses)</label>
                <select
                  aria-label="Seleccionar mes del año"
                  value={mensualMes}
                  onChange={(e) => setMensualMes(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                >
                  {MESES_ANIO.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.value} — {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Año fiscal</label>
                <select
                  aria-label="Seleccionar año"
                  value={mensualAnio}
                  onChange={(e) => setMensualAnio(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                >
                  {ANIOS_DISPONIBLES.map((yr) => (
                    <option key={yr} value={yr}>
                      Año {yr}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Sección</label>
                <select
                  value={mensualSeccion}
                  onChange={(e) => setMensualSeccion(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white"
                >
                  <option value="TODAS">Todas ({monthlyReport?.items.length ?? 0} ítems)</option>
                  {(monthlyReport?.secciones ?? []).map((sec) => (
                    <option key={sec.seccion_key} value={sec.seccion_key}>
                      {sec.titulo_banner}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Buscar ítem</label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={mensualQuery}
                    onChange={(e) => setMensualQuery(e.target.value)}
                    placeholder="Código o descripción..."
                    className="w-full pl-8 pr-7 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                  {mensualQuery && (
                    <button
                      type="button"
                      onClick={() => setMensualQuery('')}
                      aria-label="Limpiar filtro"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-end">
                <button
                  type="button"
                  disabled={generatingMensualPdf}
                  onClick={() => void handleGenerateMonthlyPdf(false)}
                  className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 bg-[#0B1426] hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <FileText className="w-4 h-4 shrink-0" />
                  <span>{generatingMensualPdf ? 'Generando...' : 'Confirmar y Generar PDF'}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Inline PDF Viewer when generated or selected */}
          {mensualPdfBytes && activeGeneratedPdf && (
            <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="p-2 rounded-xl bg-emerald-50 text-emerald-700 shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Vista en línea — {activeGeneratedPdf.nombre_archivo}
                    </h3>
                    <p className="text-[11px] text-slate-600 mt-0.5 font-mono">
                      Período {activeGeneratedPdf.periodo} · Generado (Ecuador): {activeGeneratedPdf.creado_en} ·{' '}
                      {formatBytesReadable(activeGeneratedPdf.tamano_bytes)} · SHA-256:{' '}
                      {activeGeneratedPdf.sha256.slice(0, 16)}… · Almacenado en nube (
                      {activeGeneratedPdf.cloud_provider || 'LOCAL_VAULT'})
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      downloadBytesAsFile(
                        mensualPdfBytes,
                        activeGeneratedPdf.nombre_archivo,
                        'application/pdf'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Descargar PDF</span>
                  </button>
                  <button
                    type="button"
                    disabled={downloadingMensual}
                    onClick={() => void handleDownloadMonthlyExcel(activeGeneratedPdf.periodo)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0B1426] hover:bg-blue-900 text-white text-xs font-semibold rounded-xl disabled:opacity-60 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>{downloadingMensual ? 'Generando Excel...' : 'Descargar Excel'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMensualPdfBytes(null);
                      setActiveGeneratedPdf(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 text-slate-600 hover:text-slate-900 text-xs font-medium rounded-xl cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Cerrar vista</span>
                  </button>
                </div>
              </div>
              <PdfCanvasViewer pdfBytes={mensualPdfBytes} heightClassName="h-[400px] sm:h-[540px] lg:h-[66vh]" />
            </div>
          )}

          {createMonthOpen && (
            <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
              <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-xl">
                <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Plus className="w-4 h-4 text-amber-600" />
                    <h3 className="text-sm font-bold text-slate-900">Crear nuevo mes en Reportes</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreateMonthOpen(false)}
                    aria-label="Cerrar"
                    className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-4 sm:p-5 space-y-4">
                  <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-950 leading-relaxed">
                    Se copiarán todos los ítems del mes anterior (incluidos los que quedaron con saldo 0), conservando
                    sus precios y datos de catálogo. Los ingresos se calcularán automáticamente desde{' '}
                    <strong>Movimientos (Entradas)</strong> y los egresos desde <strong>Pedir ítems</strong> al aprobar
                    y despachar según su <strong>fecha de solicitud</strong>.
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Nuevo mes</label>
                      <select
                        value={newMonthMes}
                        onChange={(e) => setNewMonthMes(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white"
                      >
                        {MESES_ANIO.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.value} — {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Año</label>
                      <select
                        value={newMonthAnio}
                        onChange={(e) => setNewMonthAnio(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white"
                      >
                        {['2025', '2026', '2027', '2028'].map((yr) => (
                          <option key={yr} value={yr}>
                            {yr}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Copiar saldos desde el mes anterior
                    </label>
                    <select
                      value={sourceMonthPeriodo}
                      onChange={(e) => setSourceMonthPeriodo(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white"
                    >
                      {[...(monthlyReport?.periodos ?? ['2026-10'])].sort().reverse().map((p) => (
                        <option key={p} value={p}>
                          Período {p}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setCreateMonthOpen(false)}
                      className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={creatingNewMonth}
                      onClick={() => void handleCreateNewMonth()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0B1426] hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl disabled:opacity-60 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{creatingNewMonth ? 'Creando mes...' : `Crear ${newMonthAnio}-${newMonthMes}`}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {editingItem && editForm && isAdmin && (() => {
            const p = (s: string) => {
              const n = Number(s.replace(',', '.'));
              return Number.isFinite(n) ? n : 0;
            };
            const sInit = Math.max(0, Math.round(p(editForm.saldo_sept)));
            const pUnit = Math.max(0, p(editForm.precio_unitario));
            const ing = Math.max(0, Math.round(p(editForm.ingresos_oct)));
            const pIng = Math.max(0, p(editForm.precio_ingreso));
            const egr = Math.max(0, Math.round(p(editForm.egresos_oct)));
            const totalEx = sInit + ing;
            const sCont = Math.round(sInit * pUnit * 100) / 100;
            const vIng = Math.round(ing * pIng * 100) / 100;
            const tValCont = Math.round((sCont + vIng) * 100) / 100;
            const pReal = totalEx > 0 ? Math.round((tValCont / totalEx) * 100) / 100 : pIng > 0 ? pIng : pUnit;
            const vEgr = Math.round(egr * pReal * 100) / 100;
            const sFin = totalEx - egr;
            const sContFin = Math.round((tValCont - vEgr) * 100) / 100;

            return (
              <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
                <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl max-h-[92vh] overflow-y-auto shadow-xl">
                  <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Editar ítem #{editingItem.numero_fila} ({editingItem.codigo_producto}) — {mensualPeriodo}
                      </h3>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Los cambios se guardan en el mes y se reflejan automáticamente en el Resumen Consolidado.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingItem(null);
                        setEditForm(null);
                      }}
                      aria-label="Cerrar"
                      className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="p-4 sm:p-5 space-y-4 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Cta. Mayor</label>
                        <input
                          type="text"
                          value={editForm.cta_mayor}
                          onChange={(e) => setEditForm({ ...editForm, cta_mayor: e.target.value })}
                          className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Código</label>
                        <input
                          type="text"
                          value={editForm.codigo_producto}
                          onChange={(e) => setEditForm({ ...editForm, codigo_producto: e.target.value })}
                          className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Unidad</label>
                        <input
                          type="text"
                          value={editForm.unidad}
                          onChange={(e) => setEditForm({ ...editForm, unidad: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-200 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">No. Egreso / Nota</label>
                        <input
                          type="text"
                          value={editForm.num_egreso_nota}
                          onChange={(e) => setEditForm({ ...editForm, num_egreso_nota: e.target.value })}
                          placeholder="Ej: (#003/8)"
                          className="w-full px-3 py-2 border border-slate-200 rounded-xl"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Descripción</label>
                      <input
                        type="text"
                        value={editForm.descripcion}
                        onChange={(e) => setEditForm({ ...editForm, descripcion: e.target.value })}
                        className="w-full px-3 py-2 border border-slate-200 rounded-xl"
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Saldo inicial</label>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          value={editForm.saldo_sept}
                          onChange={(e) => setEditForm({ ...editForm, saldo_sept: e.target.value })}
                          className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Precio unit.</label>
                        <input
                          type="number"
                          min={0}
                          step="0.0001"
                          value={editForm.precio_unitario}
                          onChange={(e) => setEditForm({ ...editForm, precio_unitario: e.target.value })}
                          className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Ingresos</label>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          value={editForm.ingresos_oct}
                          onChange={(e) => setEditForm({ ...editForm, ingresos_oct: e.target.value })}
                          className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Precio ingreso</label>
                        <input
                          type="number"
                          min={0}
                          step="0.0001"
                          value={editForm.precio_ingreso}
                          onChange={(e) => setEditForm({ ...editForm, precio_ingreso: e.target.value })}
                          className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Egresos</label>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          value={editForm.egresos_oct}
                          onChange={(e) => setEditForm({ ...editForm, egresos_oct: e.target.value })}
                          className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                        />
                      </div>
                    </div>

                    {editingItem.consumo_enero !== null && (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">Consumo</label>
                          <input
                            type="number"
                            min={0}
                            step={1}
                            value={editForm.consumo_enero}
                            onChange={(e) => setEditForm({ ...editForm, consumo_enero: e.target.value })}
                            className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Precio unit. consumo
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={editForm.consumo_precio_unit}
                            onChange={(e) => setEditForm({ ...editForm, consumo_precio_unit: e.target.value })}
                            className="w-full px-3 py-2 font-mono border border-slate-200 rounded-xl"
                          />
                        </div>
                      </div>
                    )}

                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                      <div>
                        <span className="text-slate-500 block">Total Existencias</span>
                        <span className="font-mono font-bold text-slate-900">{totalEx}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Saldo Final Ítems</span>
                        <span className={`font-mono font-bold ${sFin < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                          {sFin}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Precio Real</span>
                        <span className="font-mono font-bold text-slate-900">{pReal.toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Saldo Contable Final</span>
                        <span className="font-mono font-bold text-slate-900">$ {sContFin.toFixed(2)}</span>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingItem(null);
                          setEditForm(null);
                        }}
                        className="px-3.5 py-2 font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={savingEditItem}
                        onClick={() => void handleSaveEditItem()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0B1426] hover:bg-emerald-700 text-white font-semibold rounded-xl disabled:opacity-60 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{savingEditItem ? 'Guardando...' : 'Guardar cambios'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Cloud Vault Controls */}
      {tab === 'respaldo-nube' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="p-2.5 rounded-xl bg-[#0B1426] text-emerald-400 shrink-0">
                  <Cloud className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">Archivo y Respaldo en la Nube</h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Todos los reportes PDF/Excel generados, pedidos firmados, adjuntos, ítems y acciones se
                    respaldan automáticamente con verificación de integridad SHA-256.
                  </p>
                </div>
              </div>

              {isAdmin && (
                <button
                  type="button"
                  disabled={creatingFullBackup}
                  onClick={() => void handleCreateFullCloudBackup()}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#0B1426] hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors disabled:opacity-60 cursor-pointer shrink-0"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>{creatingFullBackup ? 'Creando respaldo...' : 'Crear respaldo integral'}</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <p className="text-[11px] text-slate-500">Objetos respaldados</p>
                <p className="text-lg font-bold font-mono text-slate-900 tabular-nums mt-0.5">
                  {cloudArchive?.resumen.respaldados ?? 0} / {cloudArchive?.resumen.total_objetos ?? 0}
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <p className="text-[11px] text-slate-500">Volumen almacenado</p>
                <p className="text-lg font-bold font-mono text-emerald-700 tabular-nums mt-0.5">
                  {formatBytesReadable(cloudArchive?.resumen.total_bytes ?? 0)}
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <p className="text-[11px] text-slate-500">Destino de almacenamiento</p>
                <p className="text-sm font-bold font-mono text-blue-900 mt-1">
                  {cloudArchive?.resumen.provider === 'AWS_S3'
                    ? 'Amazon S3 + Bóveda local'
                    : cloudArchive?.resumen.provider === 'GCS'
                      ? 'Google Cloud Storage + Bóveda local'
                      : cloudArchive?.resumen.provider === 'AZURE_BLOB'
                        ? 'Azure Blob Storage + Bóveda local'
                        : 'Bóveda Institucional Segura'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <select
                value={cloudCategoria}
                onChange={(e) => setCloudCategoria(e.target.value as 'TODAS' | CloudObjectCategory)}
                className="w-full sm:w-auto px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white"
              >
                <option value="TODAS">Todas las categorías</option>
                <option value="ACCION_SISTEMA">Ingresos, egresos y acciones (inmutable)</option>
                <option value="REPORTE_PDF">Reportes mensuales PDF</option>
                <option value="REPORTE_EXCEL">Reportes Excel (.xlsx)</option>
                {isAdmin && (
                  <option value="IMPRESIONES_EXCEL">Excels de impresiones cargados (permanente)</option>
                )}
                <option value="PEDIDO_FIRMADO">Pedidos firmados (.pdf)</option>
                <option value="PEDIDO_ADJUNTO">Adjuntos de pedidos</option>
                <option value="REGISTRO_PEDIDO">Registros de pedidos</option>
                <option value="REGISTRO_ITEM">Registros de ítems</option>
                <option value="RESPALDO_DB">Respaldos integrales</option>
              </select>

              <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[220px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={cloudQuery}
                  onChange={(e) => setCloudQuery(e.target.value)}
                  placeholder="Buscar por archivo, pedido, usuario o período..."
                  className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
                {cloudQuery && (
                  <button
                    type="button"
                    onClick={() => setCloudQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {cloudPreviewObj && (
            <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 truncate">{cloudPreviewObj.nombre_archivo}</h3>
                  <p className="text-[11px] font-mono text-slate-500 truncate">
                    SHA-256: {cloudPreviewObj.sha256.slice(0, 20)}… · {cloudPreviewObj.cloud_uri}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      void apiDownload(
                        `/api/cloud/objetos/${cloudPreviewObj.id}/descargar`,
                        cloudPreviewObj.nombre_archivo
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Descargar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCloudPreviewObj(null);
                      setCloudPreviewBytes(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 text-slate-600 text-xs font-medium rounded-xl cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Cerrar</span>
                  </button>
                </div>
              </div>
              {loadingCloudPreview ? (
                <div className="h-64 bg-slate-100 rounded-xl animate-pulse" />
              ) : (
                <PdfCanvasViewer pdfBytes={cloudPreviewBytes} heightClassName="h-[400px] sm:h-[520px] lg:h-[64vh]" />
              )}
            </div>
          )}
        </div>
      )}

      {/* Filters for Movimientos or Pedidos */}
      {(tab === 'movimientos' || tab === 'pedidos') && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 flex flex-wrap items-center gap-3 shadow-xs">
          {tab === 'movimientos' ? (
            <select
              value={movTipo}
              onChange={(e) => setMovTipo(e.target.value as 'TODOS' | 'ENTRADA' | 'SALIDA' | 'AJUSTE')}
              className="w-full sm:w-auto px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white"
            >
              <option value="TODOS">Todos los movimientos</option>
              <option value="ENTRADA">Solo entradas</option>
              <option value="SALIDA">Solo salidas</option>
              <option value="AJUSTE">Solo ajustes</option>
            </select>
          ) : (
            <select
              value={pedEstado}
              onChange={(e) => setPedEstado(e.target.value as 'TODOS' | PedidoEstado)}
              className="w-full sm:w-auto px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white"
            >
              <option value="TODOS">Todos los estados</option>
              <option value="PENDIENTE">Pendientes</option>
              <option value="DESPACHADO">Despachados</option>
              <option value="RECHAZADO">Rechazados</option>
            </select>
          )}

          <div className="flex items-center gap-2 text-xs text-slate-600 w-full sm:w-auto">
            <span className="shrink-0">Desde:</span>
            <input
              type="date"
              value={desde}
              onChange={(e) => setDesde(e.target.value)}
              className="flex-1 sm:flex-none px-2.5 py-1.5 font-mono border border-slate-200 rounded-xl"
            />
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-600 w-full sm:w-auto">
            <span className="shrink-0">Hasta:</span>
            <input
              type="date"
              value={hasta}
              onChange={(e) => setHasta(e.target.value)}
              className="flex-1 sm:flex-none px-2.5 py-1.5 font-mono border border-slate-200 rounded-xl"
            />
          </div>
        </div>
      )}

      {/* ADMIN Excel Upload + Permanent Uploaded Files List + Printer Menu + Search for Impresiones */}
      {tab === 'impresiones' && isAdmin && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900">Carga de reporte Excel de impresiones</h2>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Archivo histórico permanente
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  Todos los archivos Excel subidos se guardan de forma permanente y nunca se eliminan. El sistema
                  detecta automáticamente Usuario, Impresora, Páginas y Fecha y vincula cada impresión con su dueño.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <input
                  ref={excelInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleUploadImpresionesExcel}
                  className="hidden"
                />

                <button
                  type="button"
                  disabled={uploadingExcel}
                  onClick={() => excelInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-[#0B1426] hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>{uploadingExcel ? 'Procesando Excel...' : 'Subir archivo Excel (.xlsx / .csv)'}</span>
                </button>
              </div>
            </div>

            {excelImportError && (
              <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-900 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-red-950">Error al leer el archivo Excel de impresiones</p>
                    <p className="mt-0.5 text-red-800">{excelImportError}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setExcelImportError(null)}
                  className="text-red-600 hover:text-red-900 cursor-pointer shrink-0"
                  aria-label="Cerrar error de importación"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {importFeedback && (
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Importación guardada permanentemente ({importFeedback.archivo_nombre}):{' '}
                  <strong>{importFeedback.total_filas}</strong> registros ·{' '}
                  <strong>{importFeedback.total_paginas}</strong> páginas ·{' '}
                  <strong>{importFeedback.filas_vinculadas}</strong> vinculados a usuarios del sistema ·{' '}
                  <strong>{importFeedback.impresoras_detectadas.length}</strong> impresora(s).
                </span>
                <button
                  type="button"
                  onClick={() => setImportFeedback(null)}
                  className="text-emerald-800 hover:text-emerald-950 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* KPIs */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <p className="text-[11px] text-slate-500">Archivos Excel guardados</p>
                <p className="text-lg font-bold font-mono text-emerald-700 tabular-nums mt-0.5">
                  {impresionesAdmin?.lotes.length ?? 0}
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <p className="text-[11px] text-slate-500">Trabajos filtrados</p>
                <p className="text-lg font-bold font-mono text-slate-900 tabular-nums mt-0.5">
                  {impresionesAdmin?.resumen.total_trabajos ?? 0}
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <p className="text-[11px] text-slate-500">Total páginas</p>
                <p className="text-lg font-bold font-mono text-emerald-700 tabular-nums mt-0.5">
                  {impresionesAdmin?.resumen.total_paginas ?? 0}
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <p className="text-[11px] text-slate-500">Impresoras detectadas</p>
                <p className="text-lg font-bold font-mono text-slate-900 tabular-nums mt-0.5">
                  {impresionesAdmin?.resumen.total_impresoras ?? 0}
                </p>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl col-span-2 sm:col-span-1">
                <p className="text-[11px] text-slate-500">Usuarios / Vinculados</p>
                <p className="text-lg font-bold font-mono text-blue-900 tabular-nums mt-0.5">
                  {impresionesAdmin?.resumen.usuarios_unicos ?? 0} · {impresionesAdmin?.resumen.filas_vinculadas ?? 0}
                </p>
              </div>
            </div>
          </div>

          {/* Permanent list of ALL uploaded Excel files */}
          <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Todos los archivos Excel subidos ({impresionesAdmin?.lotes.length ?? 0})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Historial permanente e inmutable. Filtra por un archivo específico o descárgalo en cualquier momento.
                  </p>
                </div>
              </div>
              {selectedLoteId !== 'TODOS' && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedLoteId('TODOS');
                    setSelectedImpresora('TODAS');
                  }}
                  className="px-3 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl cursor-pointer"
                >
                  Mostrar todos los archivos Excel
                </button>
              )}
            </div>

            {(impresionesAdmin?.lotes.length ?? 0) === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Aún no se han subido archivos Excel de impresiones. Todos los que subas aparecerán aquí permanentemente.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                      <th className="py-2.5 px-4">Lote</th>
                      <th className="py-2.5 px-4">Archivo Excel</th>
                      <th className="py-2.5 px-4">Subido por</th>
                      <th className="py-2.5 px-4 text-right">Registros</th>
                      <th className="py-2.5 px-4 text-right">Vinculados</th>
                      <th className="py-2.5 px-4 text-right">Páginas</th>
                      <th className="py-2.5 px-4 text-right">Tamaño</th>
                      <th className="py-2.5 px-4">Fecha de carga</th>
                      <th className="py-2.5 px-4 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {(impresionesAdmin?.lotes ?? []).map((lote) => {
                      const isSelected = selectedLoteId === lote.id;
                      return (
                        <tr key={lote.id} className={isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50/80'}>
                          <td className="py-2.5 px-4 font-mono font-bold text-slate-700">#{lote.id}</td>
                          <td className="py-2.5 px-4 font-semibold text-slate-900 max-w-xs truncate">
                            {lote.archivo_nombre}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{lote.subido_por_nombre}</td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                            {lote.total_filas}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                            {lote.filas_vinculadas} / {lote.total_filas}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                            {lote.total_paginas}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                            {formatBytesReadable(lote.tamano_bytes ?? 0)}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">{lote.creado_en}</td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedLoteId(isSelected ? 'TODOS' : lote.id);
                                setSelectedImpresora('TODAS');
                              }}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg cursor-pointer ${
                                isSelected
                                  ? 'bg-[#0B1426] text-white'
                                  : 'bg-blue-50 hover:bg-blue-100 text-blue-900'
                              }`}
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>{isSelected ? 'Filtrado' : 'Ver registros'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void apiDownload(
                                  `/api/reportes/impresiones/lotes/${lote.id}/descargar`,
                                  lote.archivo_nombre
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold rounded-lg cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Descargar</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Search & Date Filter + Available Printers Menu */}
          <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[220px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={impresionQuery}
                  onChange={(e) => setImpresionQuery(e.target.value)}
                  placeholder="Buscar por impresora, nombre de usuario, cédula, correo o archivo Excel..."
                  className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
                {impresionQuery && (
                  <button
                    type="button"
                    onClick={() => setImpresionQuery('')}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs text-slate-600 w-full sm:w-auto">
                <span className="shrink-0">Desde:</span>
                <input
                  type="date"
                  value={desde}
                  onChange={(e) => setDesde(e.target.value)}
                  className="flex-1 sm:flex-none px-2.5 py-1.5 font-mono border border-slate-200 rounded-xl"
                />
              </div>

              <div className="flex items-center gap-2 text-xs text-slate-600 w-full sm:w-auto">
                <span className="shrink-0">Hasta:</span>
                <input
                  type="date"
                  value={hasta}
                  onChange={(e) => setHasta(e.target.value)}
                  className="flex-1 sm:flex-none px-2.5 py-1.5 font-mono border border-slate-200 rounded-xl"
                />
              </div>
            </div>

            {/* Menu of all available printers */}
            {(impresionesAdmin?.impresoras.length ?? 0) > 0 && (
              <div className="space-y-2">
                <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                  Menú de impresoras disponibles
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedImpresora('TODAS')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      selectedImpresora === 'TODAS'
                        ? 'bg-[#0B1426] text-white border-[#0B1426]'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    Todas las impresoras ({impresionesAdmin?.impresoras.length ?? 0})
                  </button>
                  {impresionesAdmin?.impresoras.map((imp) => (
                    <button
                      key={imp.nombre}
                      type="button"
                      onClick={() => setSelectedImpresora(imp.nombre)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer flex items-center gap-2 ${
                        selectedImpresora === imp.nombre
                          ? 'bg-blue-900 text-white border-blue-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Printer className="w-3.5 h-3.5 shrink-0" />
                      <span>{imp.nombre}</span>
                      <span
                        className={`font-mono text-[11px] tabular-nums ${
                          selectedImpresora === imp.nombre ? 'text-emerald-300' : 'text-slate-500'
                        }`}
                      >
                        {imp.total_paginas} pág. · {imp.total_trabajos}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* EMPLEADO Filters, Uploaded Excel Files (scoped to owner) & Printer Menu for Mis Impresiones */}
      {tab === 'mis-impresiones' && isEmpleado && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={impresionQuery}
                onChange={(e) => setImpresionQuery(e.target.value)}
                placeholder="Buscar por impresora, archivo Excel o nombre de documento..."
                className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
              {impresionQuery && (
                <button
                  type="button"
                  onClick={() => setImpresionQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-600 w-full sm:w-auto">
              <span className="shrink-0">Desde:</span>
              <input
                type="date"
                value={desde}
                onChange={(e) => setDesde(e.target.value)}
                className="flex-1 sm:flex-none px-2.5 py-1.5 font-mono border border-slate-200 rounded-xl"
              />
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-600 w-full sm:w-auto">
              <span className="shrink-0">Hasta:</span>
              <input
                type="date"
                value={hasta}
                onChange={(e) => setHasta(e.target.value)}
                className="flex-1 sm:flex-none px-2.5 py-1.5 font-mono border border-slate-200 rounded-xl"
              />
            </div>
          </div>

          {(misImpresiones?.archivos?.length ?? 0) > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                Archivos Excel con registros tuyos
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedLoteId('TODOS')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                    selectedLoteId === 'TODOS'
                      ? 'bg-[#0B1426] text-white border-[#0B1426]'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Todos los archivos ({misImpresiones?.archivos?.length ?? 0})
                </button>
                {misImpresiones?.archivos?.map((arch) => (
                  <button
                    key={arch.id}
                    type="button"
                    onClick={() => setSelectedLoteId(arch.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer flex items-center gap-2 ${
                      selectedLoteId === arch.id
                        ? 'bg-emerald-800 text-white border-emerald-800'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
                    <span className="max-w-[200px] truncate">{arch.archivo_nombre}</span>
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        selectedLoteId === arch.id ? 'text-emerald-200' : 'text-slate-500'
                      }`}
                    >
                      {arch.mis_paginas} pág. · {arch.mis_trabajos}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {(misImpresiones?.impresoras.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSelectedImpresora('TODAS')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  selectedImpresora === 'TODAS'
                    ? 'bg-[#0B1426] text-white border-[#0B1426]'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                Todas mis impresoras ({misImpresiones?.impresoras.length ?? 0})
              </button>
              {misImpresiones?.impresoras.map((imp) => (
                <button
                  key={imp.nombre}
                  type="button"
                  onClick={() => setSelectedImpresora(imp.nombre)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer flex items-center gap-2 ${
                    selectedImpresora === imp.nombre
                      ? 'bg-blue-900 text-white border-blue-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <Printer className="w-3.5 h-3.5 shrink-0" />
                  <span>{imp.nombre}</span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      selectedImpresora === imp.nombre ? 'text-emerald-300' : 'text-slate-500'
                    }`}
                  >
                    {imp.total_paginas} pág.
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Libro Excel Unificado de Todos los Meses */}
      {tab === 'excel-unificado' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <img
                  src={CONTRALORIA_SEAL_PNG_DATA_URL}
                  alt="Contraloría General del Estado"
                  className="w-11 h-11 object-contain shrink-0"
                />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-bold text-slate-900">
                      Libro Excel Unificado de Reportes Mensuales
                    </h2>
                    <span className="px-2 py-0.5 text-[10px] font-semibold rounded-md bg-emerald-100 text-emerald-800">
                      Todos los meses en un mismo archivo .xlsx
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    Consolida todos los reportes mensuales creados en un solo libro de Excel con una pestaña
                    independiente y formateada por cada mes, manteniendo totales, precios y saldos cuadrados.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setTab('mensual')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-xl cursor-pointer"
                >
                  <Table2 className="w-4 h-4" />
                  <span>Ir al Reporte Mensual</span>
                </button>
                <button
                  type="button"
                  disabled={downloadingUnificado || (unificadoPreview?.hojas.length ?? 0) === 0}
                  onClick={() => void handleDownloadUnifiedExcel()}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>
                    {downloadingUnificado
                      ? 'Generando Libro Excel...'
                      : 'Descargar Libro Excel Unificado (.xlsx)'}
                  </span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-slate-100 items-end">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  Alcance de meses a unificar
                </label>
                <select
                  aria-label="Seleccionar alcance de años para el libro unificado"
                  value={unificadoAnio}
                  onChange={(e) => setUnificadoAnio(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                >
                  <option value="TODOS">Todos los meses creados (Todos los años)</option>
                  {(unificadoPreview?.aniosDisponibles ?? []).map((yr) => (
                    <option key={yr} value={yr}>
                      Solo año {yr}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-2.5 px-3 py-2 border border-slate-200 rounded-xl bg-slate-50/70 cursor-pointer">
                <input
                  type="checkbox"
                  checked={unificadoIncluirResumen}
                  onChange={(e) => setUnificadoIncluirResumen(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                />
                <span className="text-xs font-semibold text-slate-700">
                  Incluir hoja(s) de Resumen Anual Consolidado
                </span>
              </label>

              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-semibold text-slate-500 uppercase">Meses</p>
                  <p className="text-sm font-bold font-mono text-slate-900 tabular-nums">
                    {unificadoPreview?.totalHojasMensuales ?? 0}
                  </p>
                </div>
                <div className="px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-semibold text-slate-500 uppercase">Resúmenes</p>
                  <p className="text-sm font-bold font-mono text-slate-900 tabular-nums">
                    {unificadoIncluirResumen ? (unificadoPreview?.totalHojasResumen ?? 0) : 0}
                  </p>
                </div>
                <div className="px-2.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200">
                  <p className="text-[10px] font-semibold text-emerald-700 uppercase">Total hojas</p>
                  <p className="text-sm font-bold font-mono text-emerald-900 tabular-nums">
                    {(unificadoPreview?.totalHojasMensuales ?? 0) +
                      (unificadoIncluirResumen ? (unificadoPreview?.totalHojasResumen ?? 0) : 0)}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Hojas incluidas en el libro Excel unificado
                </h3>
                <p className="text-xs text-slate-500">
                  Cada fila representa una pestaña dentro del archivo descargado en orden cronológico.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {(unificadoPreview?.hojas.length ?? 0) +
                  (unificadoIncluirResumen ? (unificadoPreview?.resumenesAnios.length ?? 0) : 0)}{' '}
                pestaña(s)
              </span>
            </div>

            {loading ? (
              <div className="p-8 space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                ))}
              </div>
            ) : (unificadoPreview?.hojas.length ?? 0) === 0 ? (
              <div className="p-12 text-center space-y-2">
                <Layers className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="text-sm font-semibold text-slate-800">
                  No hay reportes mensuales disponibles para este filtro
                </p>
                <p className="text-xs text-slate-500">
                  Crea o abre un período en la pestaña Reporte mensual para incluirlo aquí.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                      <th className="py-3 px-4 w-14 text-center">#</th>
                      <th className="py-3 px-4">Pestaña en Excel</th>
                      <th className="py-3 px-4">Período</th>
                      <th className="py-3 px-4">Título del reporte</th>
                      <th className="py-3 px-4 text-right">Ítems</th>
                      <th className="py-3 px-4">Origen</th>
                      <th className="py-3 px-4 text-right">Detalle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {unificadoPreview?.hojas.map((hoja, idx) => {
                      const [yr, mo] = hoja.periodo.split('-');
                      return (
                        <tr key={hoja.periodo} className="hover:bg-slate-50/80">
                          <td className="py-2.5 px-4 text-center font-mono text-slate-500">{idx + 1}</td>
                          <td className="py-2.5 px-4">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 font-mono font-bold text-emerald-900">
                              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                              {hoja.sheetName}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 font-mono font-semibold text-slate-800">
                            {hoja.periodo}
                          </td>
                          <td className="py-2.5 px-4 font-medium text-slate-800">{hoja.titulo}</td>
                          <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                            {hoja.totalItems}
                          </td>
                          <td className="py-2.5 px-4">
                            <span
                              className={`px-2 py-0.5 text-[10px] font-semibold rounded-md ${
                                hoja.esOficial
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-blue-100 text-blue-800'
                              }`}
                            >
                              {hoja.esOficial ? 'Respaldo oficial' : 'Mes sincronizado'}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                if (yr && mo) {
                                  setMensualAnio(yr);
                                  setMensualMes(mo);
                                }
                                setTab('mensual');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold rounded-lg cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Abrir mes</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {unificadoIncluirResumen &&
                      unificadoPreview?.resumenesAnios.map((yr, idx) => (
                        <tr key={`resumen-${yr}`} className="bg-amber-50/40 hover:bg-amber-50/70">
                          <td className="py-2.5 px-4 text-center font-mono text-slate-500">
                            {(unificadoPreview?.hojas.length ?? 0) + idx + 1}
                          </td>
                          <td className="py-2.5 px-4">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-100 border border-amber-300 font-mono font-bold text-amber-900">
                              <Table2 className="w-3.5 h-3.5 text-amber-800" />
                              RESUMEN {yr}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 font-mono font-semibold text-slate-800">{yr}</td>
                          <td className="py-2.5 px-4 font-medium text-slate-800">
                            CUADRO DE RESUMEN CONSOLIDADO {yr}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-600">—</td>
                          <td className="py-2.5 px-4">
                            <span className="px-2 py-0.5 text-[10px] font-semibold rounded-md bg-amber-100 text-amber-900">
                              Consolidado anual
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-right text-slate-400 font-mono">—</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {mensualGenerados.filter((rep) => rep.periodo.startsWith('UNIFICADO')).length > 0 && (
            <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Libros Excel Unificados Generados Anteriormente
                  </h3>
                  <p className="text-xs text-slate-500">
                    Archivos unificados respaldados automáticamente en el historial de la nube.
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                      <th className="py-3 px-4">Alcance</th>
                      <th className="py-3 px-4">Archivo</th>
                      <th className="py-3 px-4">Generado por</th>
                      <th className="py-3 px-4 text-right">Tamaño</th>
                      <th className="py-3 px-4">Fecha</th>
                      <th className="py-3 px-4 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {mensualGenerados
                      .filter((rep) => rep.periodo.startsWith('UNIFICADO'))
                      .slice(0, 10)
                      .map((rep) => (
                        <tr key={rep.id} className="hover:bg-slate-50/80">
                          <td className="py-2.5 px-4 font-mono font-bold text-slate-900">{rep.periodo}</td>
                          <td className="py-2.5 px-4 font-medium text-slate-800 max-w-xs truncate">
                            {rep.nombre_archivo}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600">{rep.generado_por_nombre}</td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                            {formatBytesReadable(rep.tamano_bytes)}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                            {rep.creado_en}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                void apiDownload(
                                  `/api/reportes/mensual/archivo/${rep.id}?download=1`,
                                  rep.nombre_archivo
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold rounded-lg cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Descargar</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Report Data Table */}
      {tab !== 'excel-unificado' && (
      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
        {loading ? (
          <div className="p-8 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : tab === 'general' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-3.5 px-4">Código</th>
                  <th className="py-3.5 px-4">Producto</th>
                  <th className="py-3.5 px-4">Categoría</th>
                  <th className="py-3.5 px-4">Proveedor</th>
                  <th className="py-3.5 px-4 text-right">Precio</th>
                  <th className="py-3.5 px-4 text-right">Stock</th>
                  <th className="py-3.5 px-4 text-right">Valor total</th>
                  <th className="py-3.5 px-4">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {generalRows.slice(start, start + pageSize).map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">{r.codigo}</td>
                    <td className="py-3 px-4 font-medium text-slate-900">{r.nombre}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">{r.categoria}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">{r.proveedor}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {formatCurrency(r.precio)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs font-semibold tabular-nums">
                      {r.stock_actual}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs font-semibold tabular-nums">
                      {formatCurrency(r.valor_total)}
                    </td>
                    <td
                      className={`py-3 px-4 text-xs font-semibold whitespace-nowrap ${
                        r.estado === 'Agotado'
                          ? 'text-red-700'
                          : r.estado === 'Stock Bajo'
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {r.estado}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : tab === 'mensual' ? (
          !monthlyReport ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No se encontró información del reporte mensual para el período seleccionado.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[65vh] sm:max-h-[72vh] overflow-y-auto">
              <table className="w-max min-w-full text-left border-collapse text-[11px] font-sans text-black">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      No.
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      CTA.
                      <br />
                      MAYOR
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      CÓDIGO
                      <br />
                      DE
                      <br />
                      PRODUCTO
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-2 py-2 text-center font-bold align-middle min-w-[260px]">
                      DESCRIPCION
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      UNIDAD
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle max-w-[115px] whitespace-pre-line leading-tight">
                      {monthlyReport.meta.col_headers?.saldoAnterior ?? 'SALDO AL 31 DE SEPTIEMBRE DE 2026'}
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      PRECIO
                      <br />
                      UNITARIO
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      SALDO
                      <br />
                      CONTABLE
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle max-w-[125px] whitespace-pre-line leading-tight">
                      {monthlyReport.meta.col_headers?.ingresos ?? 'INGRESOS DEL 01 DE OCTUBRE AL 31 DE OCTUBRE DE 2026'}
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      PRECIO
                      <br />
                      INGRESO
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      TOTAL
                      <br />
                      EXISTENCIAS
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      VALOR TOTAL
                      <br />
                      DE INGRESOS
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      TOTAL VALOR
                      <br />
                      CONTABLE
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      PRECIO
                      <br />
                      REAL
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle max-w-[125px] whitespace-pre-line leading-tight">
                      {monthlyReport.meta.col_headers?.egresos ?? 'EGRESOS DEL 01 DE OCTUBRE AL 31 DE OCTUBRE DE 2026'}
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle">
                      VALOR
                      <br />
                      TOTAL DE
                      <br />
                      EGRESOS
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle max-w-[115px] whitespace-pre-line leading-tight">
                      {monthlyReport.meta.col_headers?.saldoItemsFin ?? 'SALDO ITEMS AL 31 DE OCTUBRE DE 2026'}
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-1.5 py-2 text-center font-bold align-middle max-w-[125px] whitespace-pre-line leading-tight">
                      {monthlyReport.meta.col_headers?.saldoContableFin ?? 'SALDO CONTABLE AL 31 DE OCTUBRE DE 2026'}
                    </th>
                    <th className="border border-black bg-[#A9D08E] px-2 py-2 text-center font-bold align-middle min-w-[140px]">
                      No.EGRESO DE BODEGA /
                      <br />
                      UNIDADES EGRESADAS
                    </th>
                    <th className="bg-white w-4" aria-hidden="true" />
                    <th className="border border-black bg-white px-1.5 py-2 text-center font-bold align-middle max-w-[100px] whitespace-pre-line leading-tight">
                      {monthlyReport.meta.col_headers?.consumo ?? 'CONSUMO'}
                    </th>
                    <th className="border border-black bg-white px-1.5 py-2 text-center font-bold align-middle">
                      PRECIO
                      <br />
                      UNITARIO
                    </th>
                    <th className="border border-black bg-white px-1.5 py-2 text-center font-bold align-middle">
                      PRECIO
                      <br />
                      TOTAL
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {monthlyReport.secciones
                    .filter((sec) => mensualSeccion === 'TODAS' || sec.seccion_key === mensualSeccion)
                    .map((sec) => {
                      const q = mensualQuery.trim().toLowerCase();
                      const secItems = monthlyReport.items.filter(
                        (it) =>
                          it.seccion_key === sec.seccion_key &&
                          (!q ||
                            it.codigo_producto.toLowerCase().includes(q) ||
                            it.descripcion.toLowerCase().includes(q) ||
                            it.cta_mayor.toLowerCase().includes(q) ||
                            it.num_egreso_nota.toLowerCase().includes(q))
                      );
                      if (q && secItems.length === 0) return null;
                      const isAdminControl = sec.seccion_key === 'CONTROL_ADMINISTRATIVO';

                      return (
                        <FragmentSection
                          key={sec.seccion_key}
                          sec={sec}
                          secItems={secItems}
                          isAdminControl={isAdminControl}
                          showSectionTotals={!q}
                          isAdmin={isAdmin}
                          onEditItem={handleOpenEditItemModal}
                        />
                      );
                    })}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'respaldo-nube' ? (
          (cloudArchive?.rows.length ?? 0) === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Cloud className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">Sin objetos respaldados con este filtro</p>
              <p className="text-xs text-slate-500">
                Cada reporte mensual, pedido, adjunto o movimiento registrado se archiva automáticamente aquí.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-3.5 px-4">Archivo / Objeto</th>
                    <th className="py-3.5 px-4">Categoría</th>
                    <th className="py-3.5 px-4">Entidad</th>
                    <th className="py-3.5 px-4">Responsable</th>
                    <th className="py-3.5 px-4 text-right">Tamaño</th>
                    <th className="py-3.5 px-4">SHA-256 / URI</th>
                    <th className="py-3.5 px-4">Fecha</th>
                    <th className="py-3.5 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {(cloudArchive?.rows ?? []).slice(start, start + pageSize).map((obj) => (
                    <tr key={obj.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 text-xs font-semibold text-slate-900 max-w-xs truncate">
                        {obj.nombre_archivo}
                      </td>
                      <td className="py-3 px-4 text-[11px] font-mono text-blue-900 whitespace-nowrap">
                        {obj.categoria}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {obj.entidad_tipo} #{obj.entidad_id}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">{obj.usuario_nombre}</td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {formatBytesReadable(obj.tamano_bytes)}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-500 max-w-[200px] truncate">
                        {obj.sha256.slice(0, 12)}… · {obj.cloud_provider}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {obj.creado_en}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                        {obj.mime_type === 'application/pdf' && (
                          <button
                            type="button"
                            onClick={() => void handlePreviewCloudPdf(obj)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-900 text-xs font-semibold rounded-lg cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Ver</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void apiDownload(`/api/cloud/objetos/${obj.id}/descargar`, obj.nombre_archivo)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-lg cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Descargar</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'mas-vendidos' ? (
          masVendidosRows.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              Aún no hay egresos suficientes para calcular rotación de productos.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-3.5 px-4">Código</th>
                    <th className="py-3.5 px-4">Producto</th>
                    <th className="py-3.5 px-4">Categoría</th>
                    <th className="py-3.5 px-4 text-right">Unidades egresadas</th>
                    <th className="py-3.5 px-4 text-right">Operaciones</th>
                    <th className="py-3.5 px-4 text-right">Stock actual</th>
                    <th className="py-3.5 px-4 text-right">Valor estimado</th>
                    <th className="py-3.5 px-4">Última salida</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {masVendidosRows.slice(start, start + pageSize).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">{r.codigo}</td>
                      <td className="py-3 px-4 font-semibold text-slate-900">{r.nombre}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">{r.categoria}</td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-bold text-emerald-700 tabular-nums">
                        {r.total_egresado}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-slate-600 tabular-nums">
                        {r.total_operaciones}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                        {r.stock_actual}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                        {formatCurrency(r.valor_estimado)}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {r.ultima_salida || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'agotados' ? (
          agotadosRows.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">No hay productos agotados en este momento.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-3.5 px-4">Código</th>
                    <th className="py-3.5 px-4">Producto</th>
                    <th className="py-3.5 px-4">Categoría</th>
                    <th className="py-3.5 px-4">Proveedor</th>
                    <th className="py-3.5 px-4">Teléfono</th>
                    <th className="py-3.5 px-4 text-right">Mín. requerido</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {agotadosRows.slice(start, start + pageSize).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">{r.codigo}</td>
                      <td className="py-3 px-4 font-medium text-slate-900">{r.nombre}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">{r.categoria}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">{r.proveedor}</td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600">{r.proveedor_telefono}</td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-red-700 tabular-nums">
                        0 / {r.stock_minimo}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'stock-bajo' ? (
          stockBajoRows.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">No hay productos en umbral de stock bajo.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-3.5 px-4">Código</th>
                    <th className="py-3.5 px-4">Producto</th>
                    <th className="py-3.5 px-4">Categoría</th>
                    <th className="py-3.5 px-4">Proveedor</th>
                    <th className="py-3.5 px-4 text-right">Stock actual</th>
                    <th className="py-3.5 px-4 text-right">Stock mínimo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {stockBajoRows.slice(start, start + pageSize).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">{r.codigo}</td>
                      <td className="py-3 px-4 font-medium text-slate-900">{r.nombre}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">{r.categoria}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">{r.proveedor}</td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-amber-700 tabular-nums">
                        {r.stock_actual}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums">
                        {r.stock_minimo}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'movimientos' && isAdmin ? (
          movimientoRows.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No se encontraron movimientos con los filtros seleccionados.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-3.5 px-4">Folio</th>
                    <th className="py-3.5 px-4">Tipo</th>
                    <th className="py-3.5 px-4">Fecha</th>
                    <th className="py-3.5 px-4">Producto</th>
                    <th className="py-3.5 px-4 text-right">Cantidad</th>
                    <th className="py-3.5 px-4">Contraparte / Detalle</th>
                    <th className="py-3.5 px-4">Responsable</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {movimientoRows.slice(start, start + pageSize).map((m) => (
                    <tr key={m.folio} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums">{m.folio}</td>
                      <td
                        className={`py-3 px-4 text-xs font-semibold whitespace-nowrap ${
                          m.tipo === 'ENTRADA'
                            ? 'text-emerald-700'
                            : m.tipo === 'SALIDA'
                              ? 'text-red-700'
                              : 'text-blue-700'
                        }`}
                      >
                        {m.tipo}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {m.fecha}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-900">{m.producto_nombre}</p>
                        <p className="text-xs text-slate-500 font-mono">{m.producto_codigo}</p>
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono text-xs font-semibold tabular-nums ${
                          m.tipo === 'ENTRADA'
                            ? 'text-emerald-700'
                            : m.tipo === 'SALIDA'
                              ? 'text-red-700'
                              : 'text-blue-700'
                        }`}
                      >
                        {m.tipo === 'ENTRADA' ? `+${m.cantidad}` : m.tipo === 'SALIDA' ? `-${m.cantidad}` : m.cantidad}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        <p className="font-medium text-slate-800">{m.contraparte}</p>
                        {m.detalle && <p className="text-slate-500 truncate max-w-xs">{m.detalle}</p>}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">{m.responsable}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'impresiones' && isAdmin ? (
          (impresionesAdmin?.rows.length ?? 0) === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Printer className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">Sin registros de impresiones disponibles</p>
              <p className="text-xs text-slate-500">
                Sube un archivo Excel (.xlsx, .xls o .csv) para conservarlo permanentemente, poblar el menú de
                impresoras y vincular cada impresión con su empleado correspondiente.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-3.5 px-4">Archivo Excel</th>
                    <th className="py-3.5 px-4">Usuario en reporte</th>
                    <th className="py-3.5 px-4">Usuario del sistema</th>
                    <th className="py-3.5 px-4">Impresora</th>
                    <th className="py-3.5 px-4">Documento</th>
                    <th className="py-3.5 px-4 text-right">Páginas</th>
                    <th className="py-3.5 px-4 text-right">Copias</th>
                    <th className="py-3.5 px-4">Fecha</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {(impresionesAdmin?.rows ?? []).slice(start, start + pageSize).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 text-xs text-slate-600 max-w-[180px] truncate">
                        {r.archivo_nombre || `Lote #${r.lote_id}`}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <p className="font-semibold text-slate-900">{r.usuario_reporte}</p>
                        {(r.cedula_reporte || r.correo_reporte) && (
                          <p className="text-[11px] text-slate-500 font-mono">
                            {[r.cedula_reporte, r.correo_reporte].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        {r.usuario_id ? (
                          <div>
                            <p className="font-medium text-emerald-700">{r.sistema_usuario_nombre}</p>
                            <p className="text-[11px] text-slate-500">
                              @{r.sistema_username}
                              {r.sistema_unidad ? ` · ${r.sistema_unidad}` : ''}
                            </p>
                          </div>
                        ) : (
                          <span className="text-amber-700 font-medium">Sin vincular</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-800 whitespace-nowrap">{r.impresora}</td>
                      <td className="py-3 px-4 text-xs text-slate-600 max-w-xs truncate">{r.documento || '—'}</td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-bold text-slate-900 tabular-nums">
                        {r.paginas}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-slate-600 tabular-nums">
                        {r.copias}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {r.fecha || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === 'mis-impresiones' && isEmpleado ? (
          (misImpresiones?.rows.length ?? 0) === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Printer className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">No tienes impresiones registradas</p>
              <p className="text-xs text-slate-500">
                Aquí aparecerán únicamente las impresiones asociadas a tu cuenta cuando Administración cargue el reporte.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    <th className="py-3.5 px-4">Archivo Excel</th>
                    <th className="py-3.5 px-4">Impresora</th>
                    <th className="py-3.5 px-4">Documento</th>
                    <th className="py-3.5 px-4 text-right">Páginas</th>
                    <th className="py-3.5 px-4 text-right">Copias</th>
                    <th className="py-3.5 px-4">Fecha</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {(misImpresiones?.rows ?? []).slice(start, start + pageSize).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 text-xs text-slate-600 max-w-[180px] truncate">
                        {r.archivo_nombre || `Lote #${r.lote_id}`}
                      </td>
                      <td className="py-3 px-4 text-xs font-semibold text-slate-900 whitespace-nowrap">{r.impresora}</td>
                      <td className="py-3 px-4 text-xs text-slate-700 max-w-md truncate">{r.documento || '—'}</td>
                      <td className="py-3 px-4 text-right font-mono text-xs font-bold text-emerald-700 tabular-nums">
                        {r.paginas}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-slate-600 tabular-nums">
                        {r.copias}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {r.fecha || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : pedidoRows.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            No se encontraron pedidos con los filtros seleccionados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-3.5 px-4">N° Pedido</th>
                  <th className="py-3.5 px-4">Fecha</th>
                  <th className="py-3.5 px-4">Solicitante / Requirente</th>
                  <th className="py-3.5 px-4">Solicitud N°</th>
                  <th className="py-3.5 px-4">Artículos solicitados</th>
                  <th className="py-3.5 px-4 text-right">Unidades</th>
                  <th className="py-3.5 px-4">Estado</th>
                  <th className="py-3.5 px-4">Egreso / Atención</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {pedidoRows.slice(start, start + pageSize).map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {p.numero_pedido}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {p.fecha_solicitud}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <p className="font-medium text-slate-900">{p.requirente}</p>
                      <p className="text-slate-500">{p.solicitante}</p>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {p.solicitud_numero || '—'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 max-w-sm">
                      <p className="line-clamp-2">{p.resumen_articulos}</p>
                      {p.archivo_nombre && (
                        <p className="text-[11px] text-blue-800 mt-0.5 truncate">Adjunto: {p.archivo_nombre}</p>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {p.total_unidades}
                    </td>
                    <td
                      className={`py-3 px-4 text-xs font-semibold whitespace-nowrap ${
                        p.estado === 'DESPACHADO'
                          ? 'text-emerald-700'
                          : p.estado === 'RECHAZADO'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {p.estado}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {p.numero_egreso ? (
                        <span className="font-mono font-semibold text-slate-900">N° {p.numero_egreso}</span>
                      ) : (
                        '—'
                      )}
                      {p.atendido_por && <p className="text-[11px] text-slate-500">{p.atendido_por}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!loading && activeListLength > pageSize && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
            <span className="tabular-nums">
              Mostrando <strong className="text-slate-900">{start + 1}</strong>–
              <strong className="text-slate-900">{Math.min(start + pageSize, activeListLength)}</strong> de{' '}
              <strong className="text-slate-900">{activeListLength}</strong> registros
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 bg-white hover:bg-slate-100 rounded-lg disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Anterior</span>
              </button>
              <span className="font-mono tabular-nums">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 bg-white hover:bg-slate-100 rounded-lg disabled:opacity-40 cursor-pointer"
              >
                <span>Siguiente</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      {/* Cuadro de Resumen Anual Consolidado (Conectado con cada mes) */}
      {tab === 'mensual' && monthlySummary && (
        <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-amber-100 text-amber-800 shrink-0">
                <Table2 className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    Cuadro de Resumen Consolidado — {monthlySummary.anio}
                  </h3>
                  <span className="px-2 py-0.5 text-[10px] font-semibold rounded-md bg-emerald-100 text-emerald-800">
                    Conectado en vivo con cada mes
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Muestra SALDO {monthlySummary.prevAnio} e Ingresos, Egresos y Saldo de todos los meses. Haz clic en el encabezado amarillo de cualquier mes para abrirlo y editarlo arriba.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={generatingSummaryPdf}
                onClick={() => void handleGenerateSummaryPdf(false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold rounded-xl disabled:opacity-60 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>{generatingSummaryPdf ? 'Generando...' : 'Ver Resumen PDF'}</span>
              </button>
              <button
                type="button"
                disabled={generatingSummaryPdf}
                onClick={() => void handleGenerateSummaryPdf(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0B1426] hover:bg-blue-900 text-white text-xs font-semibold rounded-xl disabled:opacity-60 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Descargar Resumen PDF</span>
              </button>
              <button
                type="button"
                disabled={downloadingSummaryExcel}
                onClick={() => void handleDownloadSummaryExcel()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-xl disabled:opacity-60 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>{downloadingSummaryExcel ? 'Generando...' : 'Exportar Resumen Excel'}</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[60vh] overflow-y-auto">
            <table className="w-max min-w-full text-left border-collapse text-[10.5px] font-sans text-black">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th
                    rowSpan={2}
                    className="border border-black bg-[#D9D9D9] px-1.5 py-1.5 text-center font-bold align-middle"
                  >
                    CÓDIGO DE
                    <br />
                    PRODUCTO
                  </th>
                  <th
                    rowSpan={2}
                    className="border border-black bg-[#D9D9D9] px-2 py-1.5 text-center font-bold align-middle min-w-[230px]"
                  >
                    DESCRIPCION
                  </th>
                  <th
                    rowSpan={2}
                    className="border border-black bg-[#D9D9D9] px-1.5 py-1.5 text-center font-bold align-middle"
                  >
                    UNIDAD
                  </th>
                  <th
                    rowSpan={2}
                    className="border border-black bg-[#D9D9D9] px-1.5 py-1.5 text-center font-bold align-middle"
                  >
                    SALDO {monthlySummary.prevAnio}
                  </th>
                  {monthlySummary.meses.map((m) => {
                    const isActive = m.periodo === mensualPeriodo;
                    const [yr, mo] = m.periodo.split('-');
                    return (
                      <th
                        key={m.periodo}
                        colSpan={3}
                        onClick={() => {
                          setMensualAnio(yr);
                          setMensualMes(mo);
                        }}
                        title={`Abrir detalle de ${m.label}`}
                        className={`border border-black px-1.5 py-1 text-center font-bold cursor-pointer transition-colors ${
                          isActive
                            ? 'bg-amber-400 underline decoration-black'
                            : 'bg-[#FFFF00] hover:bg-amber-300'
                        }`}
                      >
                        {m.label}
                      </th>
                    );
                  })}
                </tr>
                <tr>
                  {monthlySummary.meses.map((m) => {
                    const isActive = m.periodo === mensualPeriodo;
                    const subBg = isActive ? 'bg-amber-100' : 'bg-[#F2F2F2]';
                    return (
                      <FragmentSummarySubhead key={`${m.periodo}-sub`} subBg={subBg} />
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {monthlySummary.secciones
                  .filter((sec) => mensualSeccion === 'TODAS' || sec.seccion_key === mensualSeccion)
                  .map((sec, secIdx, filteredSecs) => {
                    const q = mensualQuery.trim().toLowerCase();
                    const rows = sec.rows.filter(
                      (r) =>
                        !q ||
                        r.codigo_producto.toLowerCase().includes(q) ||
                        r.descripcion.toLowerCase().includes(q)
                    );
                    if (q && rows.length === 0) return null;

                    return (
                      <FragmentSummarySection
                        key={sec.seccion_key}
                        rows={rows}
                        meses={monthlySummary.meses}
                        activePeriodo={mensualPeriodo}
                        showDivider={!q && secIdx < filteredSecs.length - 1}
                      />
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Historial de Reportes Mensuales Respaldados en la Nube */}
      {tab === 'mensual' && mensualGenerados.length > 0 && (
        <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Reportes Mensuales Generados y Respaldados en la Nube
              </h3>
              <p className="text-xs text-slate-500">
                Visualiza en línea o descarga cualquiera de los archivos PDF y Excel generados.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500">{mensualGenerados.length} archivo(s)</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-3 px-4">Período</th>
                  <th className="py-3 px-4">Formato</th>
                  <th className="py-3 px-4">Archivo</th>
                  <th className="py-3 px-4">Generado por</th>
                  <th className="py-3 px-4 text-right">Tamaño</th>
                  <th className="py-3 px-4">Fecha</th>
                  <th className="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {mensualGenerados.slice(0, 15).map((rep) => (
                  <tr key={rep.id} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-4 font-mono font-bold text-slate-900">{rep.periodo}</td>
                    <td className="py-2.5 px-4 font-mono font-semibold text-blue-900">{rep.formato}</td>
                    <td className="py-2.5 px-4 font-medium text-slate-800 max-w-xs truncate">{rep.nombre_archivo}</td>
                    <td className="py-2.5 px-4 text-slate-600">{rep.generado_por_nombre}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                      {formatBytesReadable(rep.tamano_bytes)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">{rep.creado_en}</td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1.5">
                      {rep.formato === 'PDF' && (
                        <button
                          type="button"
                          onClick={() => void handleOpenArchivedReportPdf(rep)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-900 font-semibold rounded-lg cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Ver en línea</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void apiDownload(`/api/reportes/mensual/archivo/${rep.id}?download=1`, rep.nombre_archivo)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold rounded-lg cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Descargar</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

interface FragmentSectionProps {
  sec: MonthlySectionRow;
  secItems: MonthlyItemRow[];
  isAdminControl: boolean;
  showSectionTotals: boolean;
  isAdmin: boolean;
  onEditItem: (item: MonthlyItemRow) => void;
}

function FragmentSection({
  sec,
  secItems,
  isAdminControl,
  showSectionTotals,
  isAdmin,
  onEditItem,
}: FragmentSectionProps) {
  const totalMergeCols = sec.total_merge_cols === 'A:F' ? 6 : 7;
  const secOverrides = parseJsonOverrides(sec.cell_overrides);

  return (
    <>
      <tr>
        {isAdminControl ? (
          <td colSpan={19} className="border border-black px-2 py-1.5 text-center font-bold bg-white">
            {sec.titulo_banner}
          </td>
        ) : (
          <>
            <td colSpan={4} className="border border-black px-2 py-1 text-center font-bold bg-white">
              {sec.titulo_banner}
            </td>
            {Array.from({ length: 15 }).map((_, idx) => (
              <td key={`sec-pad-${idx}`} className="border border-black bg-white" />
            ))}
          </>
        )}
        <td className="bg-white" />
        <td className="border border-black bg-white" />
        <td className="border border-black bg-white" />
        <td className="border border-black bg-white" />
      </tr>

      {secItems.map((item) => {
        const isRowYellow = item.row_highlight === '#ffff00';
        const isRowGreen = item.row_highlight === '#92d050';
        const itemOverrides = parseJsonOverrides(item.cell_overrides);
        let yellowCols: string[] = [];
        try {
          yellowCols = JSON.parse(item.yellow_cols || '[]') as string[];
        } catch {
          yellowCols = [];
        }
        const rowBg = isRowGreen ? 'bg-[#92D050]' : isRowYellow ? 'bg-[#FFFF00]' : 'bg-white';
        const ctaBg = isRowGreen
          ? 'bg-[#92D050]'
          : isRowYellow || yellowCols.includes('ctaMayor')
            ? 'bg-[#FFFF00]'
            : 'bg-white';
        const codeBg = isRowGreen
          ? 'bg-[#92D050]'
          : isRowYellow || yellowCols.includes('codigoProducto')
            ? 'bg-[#FFFF00]'
            : 'bg-white';
        const descBg = isRowGreen
          ? 'bg-[#92D050]'
          : yellowCols.includes('green:descripcion')
            ? 'bg-[#92D050]'
            : isRowYellow || yellowCols.includes('descripcion')
              ? 'bg-[#FFFF00]'
              : 'bg-white';
        const saldoSeptBg = isRowGreen
          ? 'bg-[#92D050]'
          : isRowYellow || yellowCols.includes('saldoSept')
            ? 'bg-[#FFFF00]'
            : 'bg-white';
        const egresoBg = item.green_egreso === 1 ? 'bg-[#92D050]' : rowBg;
        const notaBg = item.green_nota === 1 ? 'bg-[#92D050]' : 'bg-white';

        return (
          <tr key={`${item.periodo}-${item.orden}`} className="hover:brightness-95 group">
            <td className="border border-black px-1.5 py-1 text-center bg-white tabular-nums">
              <div className="inline-flex items-center justify-center gap-1">
                <span>{item.numero_fila}</span>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => onEditItem(item)}
                    title={`Editar ítem ${item.codigo_producto}`}
                    className="p-0.5 text-slate-400 hover:text-blue-800 rounded cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                )}
              </div>
            </td>
            <td className={`border border-black px-1.5 py-1 text-center tabular-nums whitespace-nowrap ${ctaBg}`}>
              {item.cta_mayor}
            </td>
            <td className={`border border-black px-1.5 py-1 text-center tabular-nums whitespace-nowrap ${codeBg}`}>
              {item.codigo_producto}
            </td>
            <td className={`border border-black px-2 py-1 text-left ${descBg}`}>{item.descripcion}</td>
            <td className={`border border-black px-1.5 py-1 text-center whitespace-nowrap ${rowBg}`}>
              {item.unidad}
            </td>
            <td className={`border border-black px-1.5 py-1 text-center tabular-nums ${saldoSeptBg}`}>
              {formatCommaDecimal(item.saldo_sept, 0)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-right tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.precio_unitario, item.precio_unitario_decimales)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-right tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.saldo_contable, 2)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-center tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.ingresos_oct, 0)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-right tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.precio_ingreso, item.precio_ingreso_decimales)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-center tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.total_existencias, 0)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-right tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.valor_total_ingresos, 2)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-right tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.total_valor_contable, 2)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-right tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.precio_real, 2, itemOverrides.precioReal)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-center tabular-nums ${egresoBg}`}>
              {formatCommaDecimal(item.egresos_oct, 0)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-right tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.valor_total_egresos, 2, itemOverrides.valorTotalEgresos)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-center tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.saldo_items_oct, 0)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-right tabular-nums ${rowBg}`}>
              {formatCommaDecimal(item.saldo_contable_oct, 2, itemOverrides.saldoContableOct)}
            </td>
            <td className={`border border-black px-1.5 py-1 text-left ${notaBg}`}>{item.num_egreso_nota}</td>
            <td className="bg-white" />
            <td className="border border-black px-1.5 py-1 text-center tabular-nums bg-white">
              {formatCommaDecimal(item.consumo_enero, 0)}
            </td>
            <td className="border border-black px-1.5 py-1 text-right tabular-nums bg-white">
              {formatCommaDecimal(item.consumo_precio_unit, 2, itemOverrides.consumoPrecioUnit)}
            </td>
            <td className="border border-black px-1.5 py-1 text-right tabular-nums bg-white">
              {formatCommaDecimal(item.consumo_precio_total, 2, itemOverrides.consumoPrecioTotal)}
            </td>
          </tr>
        );
      })}

      {sec.tiene_total === 1 && showSectionTotals && (
        <tr className="font-bold bg-white">
          <td colSpan={totalMergeCols} className="border border-black px-2 py-1 text-right">
            TOTAL
          </td>
          {totalMergeCols === 6 && <td className="border border-black px-1.5 py-1" />}
          <td className="border border-black px-1.5 py-1 text-right tabular-nums">
            {formatCommaDecimal(sec.total_saldo_contable, 2)}
          </td>
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1 text-right tabular-nums">
            {formatCommaDecimal(sec.total_valor_ingresos, 2)}
          </td>
          <td className="border border-black px-1.5 py-1 text-right tabular-nums">
            {formatCommaDecimal(sec.total_valor_contable, 2)}
          </td>
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1 text-right tabular-nums">
            {formatCommaDecimal(sec.total_valor_egresos, 2, secOverrides.valorTotalEgresos)}
          </td>
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1 text-right tabular-nums">
            {formatCommaDecimal(sec.total_saldo_contable_oct, 2, secOverrides.saldoContableOct)}
          </td>
          <td className="border border-black px-1.5 py-1" />
          <td className="bg-white" />
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1 text-right tabular-nums">
            {formatCommaDecimal(sec.total_consumo_precio_total, 2, secOverrides.consumoPrecioTotal)}
          </td>
        </tr>
      )}

      {sec.tiene_barra_naranja === 1 && showSectionTotals && (
        <tr>
          <td colSpan={19} className="border border-black bg-[#FFC000] h-3.5" />
          <td className="bg-white" />
          <td className="bg-white" />
          <td className="bg-white" />
          <td className="bg-white" />
        </tr>
      )}
    </>
  );
}

function FragmentSummarySubhead({ subBg }: { subBg: string }) {
  return (
    <>
      <th className={`border border-black ${subBg} px-1 py-1 text-center font-bold text-[9.5px]`}>INGRESOS</th>
      <th className={`border border-black ${subBg} px-1 py-1 text-center font-bold text-[9.5px]`}>EGRESOS</th>
      <th className={`border border-black ${subBg} px-1 py-1 text-center font-bold text-[9.5px]`}>SALDO</th>
    </>
  );
}

function FragmentSummarySection({
  rows,
  meses,
  activePeriodo,
  showDivider,
}: {
  rows: MonthlySummaryPayload['rows'];
  meses: MonthlySummaryPayload['meses'];
  activePeriodo: string;
  showDivider: boolean;
}) {
  return (
    <>
      {rows.map((row) => (
        <tr key={`${row.seccion_key}-${row.orden}`} className="hover:brightness-95">
          <td
            className={`border border-black px-1.5 py-1 text-center tabular-nums whitespace-nowrap ${
              row.yellow_code ? 'bg-[#FFFF00]' : 'bg-white'
            }`}
          >
            {row.codigo_producto}
          </td>
          <td
            className={`border border-black px-2 py-1 text-left ${
              row.yellow_desc ? 'bg-[#FFFF00]' : 'bg-white'
            }`}
          >
            {row.descripcion}
          </td>
          <td className="border border-black px-1.5 py-1 text-center whitespace-nowrap bg-white">{row.unidad}</td>
          <td className="border border-black px-1.5 py-1 text-center tabular-nums bg-white">
            {row.saldo_anterior_anio}
          </td>
          {meses.map((m) => {
            const vals = row.meses[m.periodo] ?? { ingresos: 0, egresos: 0, saldo: 0 };
            const isActive = m.periodo === activePeriodo;
            const cellBg = isActive ? 'bg-amber-50/70' : 'bg-white';
            return (
              <FragmentSummaryMonthCells
                key={`${row.orden}-${m.periodo}`}
                vals={vals}
                cellBg={cellBg}
              />
            );
          })}
        </tr>
      ))}
      {showDivider && (
        <tr className="bg-[#D9D9D9] font-bold">
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-2 py-1" />
          <td className="border border-black px-1.5 py-1" />
          <td className="border border-black px-1.5 py-1 text-center tabular-nums">0</td>
          {meses.map((m) => (
            <FragmentSummaryMonthCells
              key={`div-${m.periodo}`}
              vals={{ ingresos: 0, egresos: 0, saldo: 0 }}
              cellBg="bg-[#D9D9D9]"
            />
          ))}
        </tr>
      )}
    </>
  );
}

function FragmentSummaryMonthCells({
  vals,
  cellBg,
}: {
  vals: { ingresos: number; egresos: number; saldo: number };
  cellBg: string;
}) {
  return (
    <>
      <td className={`border border-black px-1 py-1 text-center tabular-nums ${cellBg}`}>{vals.ingresos}</td>
      <td className={`border border-black px-1 py-1 text-center tabular-nums ${cellBg}`}>{vals.egresos}</td>
      <td className={`border border-black px-1 py-1 text-center tabular-nums font-medium ${cellBg}`}>{vals.saldo}</td>
    </>
  );
}


