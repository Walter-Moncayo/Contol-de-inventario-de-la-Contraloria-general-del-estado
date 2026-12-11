import ExcelJS from 'exceljs';
import { db, withTransaction } from './db.ts';
import { getEcuadorDate, getEcuadorDateTimeSql } from './ecuadorTime.ts';
import { CONTRALORIA_SEAL_PNG_DATA_URL } from '../src/lib/contraloriaSealDataUrl.ts';

export interface MonthlyColHeaders {
  saldoAnterior: string;
  ingresos: string;
  egresos: string;
  saldoItemsFin: string;
  saldoContableFin: string;
  consumo: string;
}

export interface MonthlyPeriodMetaRow {
  periodo: string;
  titulo_linea_1: string;
  titulo_linea_2: string;
  titulo_linea_3: string;
  fuente_pdf: string;
  total_items: number;
  actualizado_en: string;
  col_headers_json?: string;
  col_headers?: MonthlyColHeaders;
  es_respaldo_oficial?: boolean;
}

export interface MonthlySectionRow {
  id: number;
  periodo: string;
  orden: number;
  seccion_key: string;
  categoria_nombre: string;
  titulo_banner: string;
  tiene_total: number;
  total_merge_cols: string;
  tiene_barra_naranja: number;
  total_saldo_contable: number | null;
  total_valor_ingresos: number | null;
  total_valor_contable: number | null;
  total_valor_egresos: number | null;
  total_saldo_contable_oct: number | null;
  total_consumo_precio_total: number | null;
  cell_overrides?: string;
}

export interface MonthlyItemRow {
  id: number;
  periodo: string;
  orden: number;
  seccion_key: string;
  categoria_nombre: string;
  producto_id: number | null;
  numero_fila: string;
  cta_mayor: string;
  codigo_producto: string;
  descripcion: string;
  unidad: string;
  saldo_sept: number;
  precio_unitario: number;
  precio_unitario_decimales: number;
  saldo_contable: number;
  ingresos_oct: number;
  precio_ingreso: number;
  precio_ingreso_decimales: number;
  total_existencias: number;
  valor_total_ingresos: number;
  total_valor_contable: number;
  precio_real: number;
  egresos_oct: number;
  valor_total_egresos: number;
  saldo_items_oct: number;
  saldo_contable_oct: number;
  num_egreso_nota: string;
  consumo_enero: number | null;
  consumo_precio_unit: number | null;
  consumo_precio_total: number | null;
  row_highlight: string;
  yellow_cols: string;
  green_egreso: number;
  green_nota: number;
  cell_overrides?: string;
}

export interface MonthlyReportPayload {
  meta: MonthlyPeriodMetaRow;
  periodos: string[];
  secciones: MonthlySectionRow[];
  items: MonthlyItemRow[];
}

const SPANISH_MONTHS_UPPER = [
  'ENERO',
  'FEBRERO',
  'MARZO',
  'ABRIL',
  'MAYO',
  'JUNIO',
  'JULIO',
  'AGOSTO',
  'SEPTIEMBRE',
  'OCTUBRE',
  'NOVIEMBRE',
  'DICIEMBRE',
];

function getDaysInMonth(year: number, month1to12: number): number {
  return new Date(year, month1to12, 0).getDate();
}

function getPreviousMonth(year: number, month1to12: number): { year: number; month: number; days: number } {
  if (month1to12 === 1) {
    return { year: year - 1, month: 12, days: 31 };
  }
  const prevMonth = month1to12 - 1;
  return { year, month: prevMonth, days: getDaysInMonth(year, prevMonth) };
}

function addOneMonthToPeriodo(periodo: string): string {
  const [yStr, mStr] = periodo.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (month === 12) {
    return `${year + 1}-01`;
  }
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

function nextNumeroFilaForSection(
  items: Pick<MonthlyItemRow, 'seccion_key' | 'numero_fila'>[],
  secKey: string
): string {
  let maxNum = 0;
  let countInSec = 0;
  for (const it of items) {
    if (it.seccion_key !== secKey) continue;
    countInSec++;
    const parsed = parseInt(it.numero_fila, 10);
    if (Number.isFinite(parsed) && parsed > maxNum) {
      maxNum = parsed;
    }
  }
  return String((maxNum > 0 ? maxNum : countInSec) + 1);
}

export function buildColHeadersForPeriodo(periodo: string): MonthlyColHeaders {
  const [yStr, mStr] = periodo.split('-');
  const year = Number(yStr) || 2026;
  const month = Number(mStr) || 10;
  const monthName = SPANISH_MONTHS_UPPER[month - 1] ?? 'OCTUBRE';
  const lastDay = String(getDaysInMonth(year, month)).padStart(2, '0');
  const prev = getPreviousMonth(year, month);
  const prevMonthName = SPANISH_MONTHS_UPPER[prev.month - 1] ?? 'SEPTIEMBRE';
  const prevLastDay = String(prev.days).padStart(2, '0');

  return {
    saldoAnterior: `SALDO AL\n${prevLastDay} DE\n${prevMonthName}\nDE ${prev.year}`,
    ingresos: `INGRESOS DEL\n01 DE\n${monthName} AL\n${lastDay} DE\n${monthName} DE\n${year}`,
    egresos: `EGRESOS\nDEL 01 DE\n${monthName} AL\n${lastDay} DE\n${monthName} DE\n${year}`,
    saldoItemsFin: `SALDO\nITEMS AL\n${lastDay} DE\n${monthName}\nDE ${year}`,
    saldoContableFin: `SALDO\nCONTABLE\nAL ${lastDay} DE\n${monthName} DE\n${year}`,
    consumo: `CONSUMO\n${monthName}\n${year}`,
  };
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function parseOverrides(raw?: string): Record<string, string> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

function detectPriceDecimals(val: number, fallback = 2): number {
  if (!Number.isFinite(val) || val <= 0) return Math.max(2, Math.min(4, fallback));
  if (Math.abs(val * 1000 - Math.round(val * 1000)) > 0.00005) return 4;
  if (Math.abs(val * 100 - Math.round(val * 100)) > 0.00005) return 3;
  return Math.max(2, Math.min(4, fallback));
}

interface MonthlyEntradaAgg {
  qty: number;
  val: number;
  lastPrice: number;
  distinctPrices: number;
}

interface MonthlySalidaAgg {
  qty: number;
  notas: string;
}

function getMonthlyMovementsByPeriodo(periodo: string): {
  entradasMap: Map<number, MonthlyEntradaAgg>;
  salidasMap: Map<number, MonthlySalidaAgg>;
} {
  const [yStr, mStr] = periodo.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const lastDay = String(getDaysInMonth(year, month)).padStart(2, '0');
  const monthStart = `${periodo}-01`;
  const monthEnd = `${periodo}-${lastDay}`;

  // Ingresos: from Movimientos -> Entradas (by fecha_entrada)
  const entradasRows = db
    .prepare(
      `SELECT producto_id, cantidad, precio_unitario
       FROM entradas
       WHERE fecha_entrada >= ? AND fecha_entrada <= ?
       ORDER BY id ASC`
    )
    .all(monthStart, monthEnd) as {
    producto_id: number;
    cantidad: number;
    precio_unitario: number;
  }[];

  const entradasAcc = new Map<
    number,
    { qty: number; val: number; lastPrice: number; prices: Set<number> }
  >();
  for (const r of entradasRows) {
    const cur = entradasAcc.get(r.producto_id) ?? {
      qty: 0,
      val: 0,
      lastPrice: r.precio_unitario,
      prices: new Set<number>(),
    };
    cur.qty += Number(r.cantidad) || 0;
    cur.val += (Number(r.cantidad) || 0) * (Number(r.precio_unitario) || 0);
    cur.lastPrice = Number(r.precio_unitario) || 0;
    cur.prices.add(cur.lastPrice);
    entradasAcc.set(r.producto_id, cur);
  }

  const entradasMap = new Map<number, MonthlyEntradaAgg>();
  for (const [pid, acc] of entradasAcc.entries()) {
    entradasMap.set(pid, {
      qty: acc.qty,
      val: acc.val,
      lastPrice: acc.lastPrice,
      distinctPrices: acc.prices.size,
    });
  }

  // Egresos: from approved & dispatched Pedidos (salidas) using fecha_solicitud (falling back to fecha_salida)
  const salidasRows = db
    .prepare(
      `SELECT id, producto_id, cantidad, numero_egreso
       FROM salidas
       WHERE COALESCE(NULLIF(TRIM(fecha_solicitud), ''), fecha_salida) >= ?
         AND COALESCE(NULLIF(TRIM(fecha_solicitud), ''), fecha_salida) <= ?
       ORDER BY id ASC`
    )
    .all(monthStart, monthEnd) as {
    id: number;
    producto_id: number;
    cantidad: number;
    numero_egreso: string;
  }[];

  const salidasAcc = new Map<number, { qty: number; notes: string[] }>();
  for (const s of salidasRows) {
    const cur = salidasAcc.get(s.producto_id) ?? { qty: 0, notes: [] };
    const qty = Number(s.cantidad) || 0;
    cur.qty += qty;
    const tag = s.numero_egreso
      ? `(#${s.numero_egreso}/${qty})`
      : `(E-${s.id}/${qty})`;
    cur.notes.push(tag);
    salidasAcc.set(s.producto_id, cur);
  }

  const salidasMap = new Map<number, MonthlySalidaAgg>();
  for (const [pid, acc] of salidasAcc.entries()) {
    salidasMap.set(pid, {
      qty: acc.qty,
      notas: acc.notes.join('; '),
    });
  }

  return { entradasMap, salidasMap };
}

function sectionKeyForCategoryName(catName: string): string {
  const up = catName.toUpperCase();
  if (up.includes('IMPRESI')) return 'IMPRESION';
  if (up.includes('ASEO')) return 'ASEO';
  if (up.includes('CONTROL')) return 'CONTROL_ADMINISTRATIVO';
  return 'OFICINA';
}

function recomputeSectionsTotals(
  sections: MonthlySectionRow[],
  items: MonthlyItemRow[],
  periodo: string
): MonthlySectionRow[] {
  return sections.map((sec) => {
    const secItems = items.filter((it) => it.seccion_key === sec.seccion_key);
    if (sec.tiene_total !== 1) {
      return { ...sec, periodo };
    }
    return {
      ...sec,
      periodo,
      total_saldo_contable: round2(secItems.reduce((a, b) => a + b.saldo_contable, 0)),
      total_valor_ingresos: round2(secItems.reduce((a, b) => a + b.valor_total_ingresos, 0)),
      total_valor_contable: round2(secItems.reduce((a, b) => a + b.total_valor_contable, 0)),
      total_valor_egresos: round2(secItems.reduce((a, b) => a + b.valor_total_egresos, 0)),
      total_saldo_contable_oct: round2(secItems.reduce((a, b) => a + b.saldo_contable_oct, 0)),
      total_consumo_precio_total: round2(secItems.reduce((a, b) => a + (b.consumo_precio_total ?? 0), 0)),
    };
  });
}

function computeDynamicMonthlyReport(
  requestedPeriodo: string,
  visited: Set<string> = new Set<string>()
): MonthlyReportPayload | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedPeriodo)) {
    return null;
  }
  if (visited.has(requestedPeriodo) || visited.size >= 15) {
    return null;
  }

  const [yStr, mStr] = requestedPeriodo.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const lastDay = String(getDaysInMonth(year, month)).padStart(2, '0');
  const monthName = SPANISH_MONTHS_UPPER[month - 1];
  const prev = getPreviousMonth(year, month);
  const prevPeriodo = `${prev.year}-${String(prev.month).padStart(2, '0')}`;
  const prevEnd = `${prev.year}-${String(prev.month).padStart(2, '0')}-${String(prev.days).padStart(2, '0')}`;

  // Chain forward from previous period if any stored period exists at or before prevPeriodo
  const hasStoredBefore = db
    .prepare('SELECT periodo FROM reporte_mensual_periodos WHERE periodo <= ? ORDER BY periodo DESC LIMIT 1')
    .get(prevPeriodo) as { periodo: string } | undefined;

  const nextVisited = new Set(visited);
  nextVisited.add(requestedPeriodo);
  const chainedPrevPayload = hasStoredBefore
    ? getMonthlyReportFromDbInternal(prevPeriodo, nextVisited)
    : null;

  // Use stored '2026-10' or '2025-12' (or chained prev) as structural template
  const templatePeriodo = year <= 2025 ? '2025-12' : '2026-10';
  const templateSections = (
    chainedPrevPayload?.secciones?.length
      ? chainedPrevPayload.secciones
      : (db
          .prepare('SELECT * FROM reporte_mensual_secciones WHERE periodo = ? ORDER BY orden ASC')
          .all(templatePeriodo) as unknown as MonthlySectionRow[])
  );
  const templateItems = (
    chainedPrevPayload?.items?.length
      ? chainedPrevPayload.items
      : (db
          .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? ORDER BY orden ASC')
          .all(templatePeriodo) as unknown as MonthlyItemRow[])
  );

  const productos = db
    .prepare(
      `SELECT p.id, p.codigo, p.nombre, p.descripcion, p.precio, p.precio_compra, p.stock_actual,
              c.nombre AS categoria_nombre
       FROM productos p
       JOIN categorias c ON c.id = p.categoria_id
       ORDER BY p.id ASC`
    )
    .all() as {
    id: number;
    codigo: string;
    nombre: string;
    descripcion: string;
    precio: number;
    precio_compra: number;
    stock_actual: number;
    categoria_nombre: string;
  }[];

  const prodById = new Map(productos.map((p) => [p.id, p]));
  const templateByProdId = new Map<number, MonthlyItemRow>();
  for (const t of templateItems) {
    if (t.producto_id) templateByProdId.set(t.producto_id, t);
  }

  const { entradasMap, salidasMap } = getMonthlyMovementsByPeriodo(requestedPeriodo);

  // Only needed if there is NO stored previous period to chain forward from
  const entradasAfterPrevMap = new Map<number, number>();
  const salidasAfterPrevMap = new Map<number, number>();
  const ajustesAfterPrevMap = new Map<number, number>();
  if (!chainedPrevPayload) {
    const entradasAfterPrev = db
      .prepare(
        `SELECT producto_id, COALESCE(SUM(cantidad), 0) AS qty
         FROM entradas
         WHERE fecha_entrada > ?
         GROUP BY producto_id`
      )
      .all(prevEnd) as { producto_id: number; qty: number }[];
    for (const e of entradasAfterPrev) entradasAfterPrevMap.set(e.producto_id, e.qty);

    const salidasAfterPrev = db
      .prepare(
        `SELECT producto_id, COALESCE(SUM(cantidad), 0) AS qty
         FROM salidas
         WHERE COALESCE(NULLIF(TRIM(fecha_solicitud), ''), fecha_salida) > ?
         GROUP BY producto_id`
      )
      .all(prevEnd) as { producto_id: number; qty: number }[];
    for (const s of salidasAfterPrev) salidasAfterPrevMap.set(s.producto_id, s.qty);

    const ajustesAfterPrev = db
      .prepare(
        `SELECT producto_id,
                COALESCE(SUM(cantidad_nueva - cantidad_anterior), 0) AS delta
         FROM ajustes
         WHERE fecha_ajuste > ?
         GROUP BY producto_id`
      )
      .all(prevEnd) as { producto_id: number; delta: number }[];
    for (const a of ajustesAfterPrev) ajustesAfterPrevMap.set(a.producto_id, a.delta);
  }

  const builtItems: MonthlyItemRow[] = [];
  const usedProdIds = new Set<number>();
  let nextOrder = 1;

  for (const tmpl of templateItems) {
    const prod = tmpl.producto_id ? prodById.get(tmpl.producto_id) : undefined;
    if (prod) usedProdIds.add(prod.id);

    const pid = prod?.id ?? tmpl.producto_id;
    let openingQty = Number(tmpl.saldo_items_oct) || 0;
    let openingBookValue = openingQty > 0 ? round2(Number(tmpl.saldo_contable_oct) || 0) : 0;
    let precioUnit =
      tmpl.precio_real > 0
        ? tmpl.precio_real
        : tmpl.precio_unitario > 0
          ? tmpl.precio_unitario
          : openingQty > 0
            ? round2(openingBookValue / openingQty)
            : prod?.precio ?? 0;

    if (!chainedPrevPayload && pid) {
      const currentStock = prod ? prod.stock_actual : tmpl.saldo_items_oct;
      const inAfter = entradasAfterPrevMap.get(pid) ?? 0;
      const outAfter = salidasAfterPrevMap.get(pid) ?? 0;
      const adjAfter = ajustesAfterPrevMap.get(pid) ?? 0;
      openingQty = currentStock - inAfter + outAfter - adjAfter;
      precioUnit = tmpl.precio_unitario > 0 ? tmpl.precio_unitario : prod?.precio ?? 0;
      openingBookValue = round2(openingQty * precioUnit);
    }

    const ent = pid ? entradasMap.get(pid) : undefined;
    const sal = pid ? salidasMap.get(pid) : undefined;

    const ingQty = ent?.qty ?? 0;
    const egrQty = sal?.qty ?? 0;
    const saldoContable = openingBookValue;
    const precioIngreso =
      ent && ent.qty > 0
        ? ent.distinctPrices === 1
          ? round4(ent.lastPrice)
          : round4(ent.val / ent.qty)
        : tmpl.precio_ingreso || 0;
    const precioIngresoDecimales = detectPriceDecimals(precioIngreso, tmpl.precio_ingreso_decimales || 2);
    const valorTotalIngresos = ent && ent.qty > 0 ? round2(ent.val) : 0;
    const totalExistencias = openingQty + ingQty;
    const totalValorContable = round2(saldoContable + valorTotalIngresos);
    const precioReal =
      totalExistencias > 0
        ? round2(totalValorContable / totalExistencias)
        : precioUnit > 0
          ? precioUnit
          : tmpl.precio_real > 0
            ? tmpl.precio_real
            : prod?.precio ?? 0;
    const valorTotalEgresos = round2(egrQty * precioReal);
    const saldoItemsFin = totalExistencias - egrQty;
    const saldoContableFin = round2(totalValorContable - valorTotalEgresos);
    const notas = sal?.notas ? sal.notas : '';

    const hasNullConsumo = tmpl.consumo_enero === null;

    const liveCatNombre = prod ? prod.categoria_nombre : tmpl.categoria_nombre;
    const liveSecKey = prod ? sectionKeyForCategoryName(liveCatNombre) : tmpl.seccion_key;

    builtItems.push({
      ...tmpl,
      id: nextOrder,
      periodo: requestedPeriodo,
      orden: nextOrder++,
      seccion_key: liveSecKey,
      categoria_nombre: liveCatNombre,
      descripcion: prod ? prod.nombre : tmpl.descripcion,
      saldo_sept: openingQty,
      precio_unitario: precioUnit,
      saldo_contable: saldoContable,
      ingresos_oct: ingQty,
      precio_ingreso: precioIngreso,
      precio_ingreso_decimales: precioIngresoDecimales,
      total_existencias: totalExistencias,
      valor_total_ingresos: valorTotalIngresos,
      total_valor_contable: totalValorContable,
      precio_real: precioReal,
      egresos_oct: egrQty,
      valor_total_egresos: valorTotalEgresos,
      saldo_items_oct: saldoItemsFin,
      saldo_contable_oct: saldoContableFin,
      num_egreso_nota: notas,
      consumo_enero: hasNullConsumo ? null : egrQty > 0 ? egrQty : 0,
      consumo_precio_unit: hasNullConsumo ? null : precioReal,
      consumo_precio_total: hasNullConsumo ? null : valorTotalEgresos,
      row_highlight: tmpl.row_highlight || '',
      yellow_cols:
        tmpl.yellow_cols ||
        (liveSecKey === 'CONTROL_ADMINISTRATIVO' ? '["descripcion","saldoSept"]' : '[]'),
      green_egreso: egrQty > 0 ? 1 : 0,
      green_nota: notas ? 1 : 0,
      cell_overrides: '{}',
    });
  }

  for (const prod of productos) {
    if (usedProdIds.has(prod.id) || templateByProdId.has(prod.id)) continue;
    const secKey = sectionKeyForCategoryName(prod.categoria_nombre);
    const ent = entradasMap.get(prod.id);
    const sal = salidasMap.get(prod.id);
    const openingQty = chainedPrevPayload
      ? 0
      : prod.stock_actual -
        (entradasAfterPrevMap.get(prod.id) ?? 0) +
        (salidasAfterPrevMap.get(prod.id) ?? 0) -
        (ajustesAfterPrevMap.get(prod.id) ?? 0);

    const ingQty = ent?.qty ?? 0;
    const egrQty = sal?.qty ?? 0;
    const precioUnit = prod.precio_compra > 0 ? prod.precio_compra : prod.precio;
    const saldoContable = round2(openingQty * precioUnit);
    const precioIngreso =
      ent && ent.qty > 0
        ? ent.distinctPrices === 1
          ? round4(ent.lastPrice)
          : round4(ent.val / ent.qty)
        : 0;
    const precioIngresoDecimales = detectPriceDecimals(precioIngreso, 2);
    const valorTotalIngresos = ent && ent.qty > 0 ? round2(ent.val) : 0;
    const totalExistencias = openingQty + ingQty;
    const totalValorContable = round2(saldoContable + valorTotalIngresos);
    const precioReal = totalExistencias > 0 ? round2(totalValorContable / totalExistencias) : precioUnit;
    const valorTotalEgresos = round2(egrQty * precioReal);
    const saldoItemsFin = totalExistencias - egrQty;
    const saldoContableFin = round2(totalValorContable - valorTotalEgresos);
    const notas = sal?.notas ?? '';

    const numeroFila = nextNumeroFilaForSection(builtItems, secKey);

    builtItems.push({
      id: nextOrder,
      periodo: requestedPeriodo,
      orden: nextOrder++,
      seccion_key: secKey,
      categoria_nombre: prod.categoria_nombre,
      producto_id: prod.id,
      numero_fila: numeroFila,
      cta_mayor:
        secKey === 'IMPRESION'
          ? '1310107'
          : secKey === 'ASEO'
            ? '1310105'
            : '1310104',
      codigo_producto: prod.codigo,
      descripcion: prod.nombre,
      unidad: 'UNIDAD',
      saldo_sept: openingQty,
      precio_unitario: precioUnit,
      precio_unitario_decimales: 2,
      saldo_contable: saldoContable,
      ingresos_oct: ingQty,
      precio_ingreso: precioIngreso,
      precio_ingreso_decimales: precioIngresoDecimales,
      total_existencias: totalExistencias,
      valor_total_ingresos: valorTotalIngresos,
      total_valor_contable: totalValorContable,
      precio_real: precioReal,
      egresos_oct: egrQty,
      valor_total_egresos: valorTotalEgresos,
      saldo_items_oct: saldoItemsFin,
      saldo_contable_oct: saldoContableFin,
      num_egreso_nota: notas,
      consumo_enero: egrQty,
      consumo_precio_unit: precioReal,
      consumo_precio_total: valorTotalEgresos,
      row_highlight: '',
      yellow_cols: '[]',
      green_egreso: egrQty > 0 ? 1 : 0,
      green_nota: notas ? 1 : 0,
      cell_overrides: '{}',
    });
  }

  const secciones = recomputeSectionsTotals(
    templateSections.map((s) => ({ ...s, cell_overrides: '{}' })),
    builtItems,
    requestedPeriodo
  );

  const storedPeriodos = (
    db.prepare('SELECT periodo FROM reporte_mensual_periodos ORDER BY periodo DESC').all() as { periodo: string }[]
  ).map((r) => r.periodo);

  const colHeaders = buildColHeadersForPeriodo(requestedPeriodo);

  return {
    meta: {
      periodo: requestedPeriodo,
      titulo_linea_1: 'DELEGACIÓN PROVINCIAL DE LOS RÍOS',
      titulo_linea_2: 'EXISTENCIAS',
      titulo_linea_3: `SALDOS AL ${lastDay} DE ${monthName} DE ${year}`,
      fuente_pdf: '',
      total_items: builtItems.length,
      actualizado_en: getEcuadorDateTimeSql(),
      col_headers: colHeaders,
      es_respaldo_oficial: false,
    },
    periodos: Array.from(new Set([requestedPeriodo, ...storedPeriodos])).sort().reverse(),
    secciones,
    items: builtItems,
  };
}

function getMonthlyReportFromDbInternal(
  requestedPeriodo: string,
  visited: Set<string>
): MonthlyReportPayload | null {
  const periodos = (
    db.prepare('SELECT periodo FROM reporte_mensual_periodos ORDER BY periodo DESC').all() as { periodo: string }[]
  ).map((r) => r.periodo);

  const meta = db
    .prepare('SELECT * FROM reporte_mensual_periodos WHERE periodo = ?')
    .get(requestedPeriodo) as MonthlyPeriodMetaRow | undefined;

  if (!meta) {
    return computeDynamicMonthlyReport(requestedPeriodo, visited);
  }

  let colHeaders = buildColHeadersForPeriodo(requestedPeriodo);
  if (meta.col_headers_json) {
    try {
      const parsed = JSON.parse(meta.col_headers_json) as Partial<MonthlyColHeaders>;
      if (parsed && parsed.saldoAnterior) {
        colHeaders = {
          saldoAnterior: parsed.saldoAnterior,
          ingresos: parsed.ingresos ?? colHeaders.ingresos,
          egresos: parsed.egresos ?? colHeaders.egresos,
          saldoItemsFin: parsed.saldoItemsFin ?? colHeaders.saldoItemsFin,
          saldoContableFin: parsed.saldoContableFin ?? colHeaders.saldoContableFin,
          consumo: parsed.consumo ?? colHeaders.consumo,
        };
      }
    } catch {
      // Fallback to computed headers
    }
  }

  const rawSecciones = db
    .prepare('SELECT * FROM reporte_mensual_secciones WHERE periodo = ? ORDER BY orden ASC')
    .all(requestedPeriodo) as unknown as MonthlySectionRow[];

  const rawItems = db
    .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? ORDER BY orden ASC')
    .all(requestedPeriodo) as unknown as MonthlyItemRow[];

  const isOfficialPdfSnapshot = Boolean(meta.fuente_pdf && meta.fuente_pdf.toLowerCase().endsWith('.pdf'));
  if (isOfficialPdfSnapshot) {
    return {
      meta: {
        ...meta,
        col_headers: colHeaders,
        es_respaldo_oficial: true,
      },
      periodos,
      secciones: rawSecciones,
      items: rawItems,
    };
  }

  // Created/live period: refresh opening balances from chained source period if present,
  // include any newly created catalog items, and automatically apply Entradas + approved/dispatched Pedidos (by fecha_solicitud),
  // while preserving any row explicitly marked with __manual = '1'.
  const nextVisited = new Set(visited);
  nextVisited.add(requestedPeriodo);

  const sourceMatch = meta.fuente_pdf?.match(/Creado desde (\d{4}-\d{2})/);
  const sourcePeriodo = sourceMatch?.[1];
  const liveSourceByProdId = new Map<number, MonthlyItemRow>();
  const liveSourceByOrder = new Map<number, MonthlyItemRow>();
  if (sourcePeriodo && !nextVisited.has(sourcePeriodo)) {
    const sourcePayload = getMonthlyReportFromDbInternal(sourcePeriodo, nextVisited);
    if (sourcePayload) {
      for (const sItem of sourcePayload.items) {
        if (sItem.producto_id) liveSourceByProdId.set(sItem.producto_id, sItem);
        liveSourceByOrder.set(sItem.orden, sItem);
      }
    }
  }

  const allProducts = db
    .prepare(
      `SELECT p.id, p.codigo, p.nombre, p.precio, p.precio_compra, c.nombre AS categoria_nombre
       FROM productos p
       JOIN categorias c ON c.id = p.categoria_id
       ORDER BY p.id ASC`
    )
    .all() as {
    id: number;
    codigo: string;
    nombre: string;
    precio: number;
    precio_compra: number;
    categoria_nombre: string;
  }[];
  const liveProdById = new Map(allProducts.map((p) => [p.id, p]));

  const { entradasMap, salidasMap } = getMonthlyMovementsByPeriodo(requestedPeriodo);
  const existingProdIds = new Set<number>();
  const computedItems: MonthlyItemRow[] = [];

  for (const it of rawItems) {
    if (it.producto_id) existingProdIds.add(it.producto_id);
    const overrides = parseOverrides(it.cell_overrides);
    if (overrides.__manual === '1') {
      computedItems.push(it);
      continue;
    }

    const liveProd = it.producto_id ? liveProdById.get(it.producto_id) : undefined;
    const liveCatNombre = liveProd ? liveProd.categoria_nombre : it.categoria_nombre;
    const liveSecKey = liveProd ? sectionKeyForCategoryName(liveCatNombre) : it.seccion_key;

    const srcItem =
      (it.producto_id ? liveSourceByProdId.get(it.producto_id) : undefined) ??
      liveSourceByOrder.get(it.orden);

    const openingQty = srcItem ? Number(srcItem.saldo_items_oct) || 0 : Number(it.saldo_sept) || 0;
    const carryUnitPrice = srcItem
      ? srcItem.precio_real > 0
        ? srcItem.precio_real
        : srcItem.precio_unitario > 0
          ? srcItem.precio_unitario
          : openingQty > 0
            ? round2(Number(srcItem.saldo_contable_oct) / openingQty)
            : Number(it.precio_unitario) || 0
      : Number(it.precio_unitario) || 0;
    const openingBookValue = srcItem
      ? openingQty > 0
        ? round2(Number(srcItem.saldo_contable_oct))
        : 0
      : openingQty > 0
        ? round2(Number(it.saldo_contable))
        : 0;

    const ent = it.producto_id ? entradasMap.get(it.producto_id) : undefined;
    const sal = it.producto_id ? salidasMap.get(it.producto_id) : undefined;

    const ingQty = ent?.qty ?? 0;
    const precioIngreso =
      ent && ent.qty > 0
        ? ent.distinctPrices === 1
          ? round4(ent.lastPrice)
          : round4(ent.val / ent.qty)
        : 0;
    const precioIngresoDecimales = detectPriceDecimals(precioIngreso, it.precio_ingreso_decimales || 2);
    const valorTotalIngresos = ent && ent.qty > 0 ? round2(ent.val) : 0;
    const totalExistencias = openingQty + ingQty;
    const totalValorContable = round2(openingBookValue + valorTotalIngresos);
    const precioReal =
      totalExistencias > 0
        ? round2(totalValorContable / totalExistencias)
        : carryUnitPrice > 0
          ? carryUnitPrice
          : Number(it.precio_real) || 0;
    const egrQty = sal?.qty ?? 0;
    const valorTotalEgresos = round2(egrQty * precioReal);
    const saldoItemsFin = totalExistencias - egrQty;
    const saldoContableFin = round2(totalValorContable - valorTotalEgresos);
    const notas = sal?.notas ?? '';

    computedItems.push({
      ...it,
      seccion_key: liveSecKey,
      categoria_nombre: liveCatNombre,
      codigo_producto: it.codigo_producto,
      descripcion: liveProd ? liveProd.nombre : it.descripcion,
      saldo_sept: openingQty,
      precio_unitario: carryUnitPrice,
      saldo_contable: openingBookValue,
      ingresos_oct: ingQty,
      precio_ingreso: precioIngreso,
      precio_ingreso_decimales: precioIngresoDecimales,
      total_existencias: totalExistencias,
      valor_total_ingresos: valorTotalIngresos,
      total_valor_contable: totalValorContable,
      precio_real: precioReal,
      egresos_oct: egrQty,
      valor_total_egresos: valorTotalEgresos,
      saldo_items_oct: saldoItemsFin,
      saldo_contable_oct: saldoContableFin,
      num_egreso_nota: notas,
      consumo_enero: it.consumo_enero === null ? null : egrQty,
      consumo_precio_unit: it.consumo_precio_unit === null ? null : precioReal,
      consumo_precio_total: it.consumo_precio_total === null ? null : valorTotalEgresos,
      green_egreso: egrQty > 0 ? 1 : 0,
      green_nota: notas ? 1 : 0,
    });
  }

  // Append any catalog products added after the period was created
  let nextOrder = computedItems.reduce((m, r) => Math.max(m, r.orden), 0) + 1;
  for (const prod of allProducts) {
    if (existingProdIds.has(prod.id)) continue;
    const secKey = sectionKeyForCategoryName(prod.categoria_nombre);
    const srcItem = liveSourceByProdId.get(prod.id);
    const openingQty = srcItem ? Number(srcItem.saldo_items_oct) || 0 : 0;
    const defaultProdPrice = prod.precio_compra > 0 ? prod.precio_compra : prod.precio;
    const carryUnitPrice = srcItem
      ? srcItem.precio_real > 0
        ? srcItem.precio_real
        : srcItem.precio_unitario > 0
          ? srcItem.precio_unitario
          : openingQty > 0
            ? round2(Number(srcItem.saldo_contable_oct) / openingQty)
            : defaultProdPrice
      : defaultProdPrice;
    const openingBookValue = srcItem && openingQty > 0 ? round2(Number(srcItem.saldo_contable_oct)) : 0;

    const ent = entradasMap.get(prod.id);
    const sal = salidasMap.get(prod.id);
    const ingQty = ent?.qty ?? 0;
    const precioIngreso =
      ent && ent.qty > 0
        ? ent.distinctPrices === 1
          ? round4(ent.lastPrice)
          : round4(ent.val / ent.qty)
        : 0;
    const precioIngresoDecimales = detectPriceDecimals(precioIngreso, 2);
    const valorTotalIngresos = ent && ent.qty > 0 ? round2(ent.val) : 0;
    const totalExistencias = openingQty + ingQty;
    const totalValorContable = round2(openingBookValue + valorTotalIngresos);
    const precioReal =
      totalExistencias > 0 ? round2(totalValorContable / totalExistencias) : carryUnitPrice;
    const egrQty = sal?.qty ?? 0;
    const valorTotalEgresos = round2(egrQty * precioReal);
    const saldoItemsFin = totalExistencias - egrQty;
    const saldoContableFin = round2(totalValorContable - valorTotalEgresos);
    const notas = sal?.notas ?? '';
    const numeroFila = nextNumeroFilaForSection(computedItems, secKey);

    computedItems.push({
      id: nextOrder,
      periodo: requestedPeriodo,
      orden: nextOrder++,
      seccion_key: secKey,
      categoria_nombre: prod.categoria_nombre,
      producto_id: prod.id,
      numero_fila: numeroFila,
      cta_mayor:
        secKey === 'IMPRESION' ? '1310107' : secKey === 'ASEO' ? '1310105' : '1310104',
      codigo_producto: prod.codigo,
      descripcion: prod.nombre,
      unidad: 'UNIDAD',
      saldo_sept: openingQty,
      precio_unitario: carryUnitPrice,
      precio_unitario_decimales: 2,
      saldo_contable: openingBookValue,
      ingresos_oct: ingQty,
      precio_ingreso: precioIngreso,
      precio_ingreso_decimales: precioIngresoDecimales,
      total_existencias: totalExistencias,
      valor_total_ingresos: valorTotalIngresos,
      total_valor_contable: totalValorContable,
      precio_real: precioReal,
      egresos_oct: egrQty,
      valor_total_egresos: valorTotalEgresos,
      saldo_items_oct: saldoItemsFin,
      saldo_contable_oct: saldoContableFin,
      num_egreso_nota: notas,
      consumo_enero: egrQty,
      consumo_precio_unit: precioReal,
      consumo_precio_total: valorTotalEgresos,
      row_highlight: '',
      yellow_cols: '[]',
      green_egreso: egrQty > 0 ? 1 : 0,
      green_nota: notas ? 1 : 0,
      cell_overrides: '{}',
    });
  }

  const secciones = recomputeSectionsTotals(rawSecciones, computedItems, requestedPeriodo);

  return {
    meta: {
      ...meta,
      total_items: computedItems.length,
      col_headers: colHeaders,
      es_respaldo_oficial: false,
    },
    periodos,
    secciones,
    items: computedItems,
  };
}

export function getMonthlyReportFromDb(requestedPeriodo = '2026-10'): MonthlyReportPayload | null {
  return getMonthlyReportFromDbInternal(requestedPeriodo, new Set<string>());
}

export function createMonthlyReportPeriodFromPrevious(
  newPeriodo: string,
  requestedSourcePeriodo?: string
): MonthlyReportPayload {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(newPeriodo)) {
    throw new Error('Selecciona un período válido en formato YYYY-MM.');
  }

  const existingPeriod = db
    .prepare('SELECT periodo FROM reporte_mensual_periodos WHERE periodo = ?')
    .get(newPeriodo) as { periodo: string } | undefined;
  if (existingPeriod) {
    throw new Error(`El período ${newPeriodo} ya existe en el módulo de reportes.`);
  }

  const [yStr, mStr] = newPeriodo.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const prev = getPreviousMonth(year, month);
  const defaultSource = `${prev.year}-${String(prev.month).padStart(2, '0')}`;
  const sourcePeriodo =
    requestedSourcePeriodo && /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedSourcePeriodo)
      ? requestedSourcePeriodo
      : defaultSource;

  if (sourcePeriodo === newPeriodo) {
    throw new Error('El mes de origen debe ser distinto al nuevo mes a crear.');
  }

  const sourcePayload = getMonthlyReportFromDb(sourcePeriodo);
  if (!sourcePayload) {
    throw new Error(`No se encontró información del período anterior (${sourcePeriodo}).`);
  }

  // Copy ALL items from the previous month (including those with 0 ending balance),
  // preserving their prices and catalog data as opening balances for the new month.
  const carryItems = [...sourcePayload.items].sort((a, b) => a.orden - b.orden);
  const copiedProdIds = new Set<number>();

  const builtItems: MonthlyItemRow[] = carryItems.map((it, idx) => {
    if (it.producto_id) copiedProdIds.add(it.producto_id);
    const orden = idx + 1;
    const openingQty = Number(it.saldo_items_oct) || 0;
    const openingBookValue = openingQty > 0 ? round2(Number(it.saldo_contable_oct)) : 0;
    const carryUnitPrice =
      it.precio_real > 0
        ? it.precio_real
        : it.precio_unitario > 0
          ? it.precio_unitario
          : openingQty > 0
            ? round2(openingBookValue / openingQty)
            : 0;
    const carryPriceDecimals =
      it.precio_real > 0 && Math.abs(it.precio_real - it.precio_unitario) > 0.0001
        ? 2
        : it.precio_unitario_decimales || 2;
    const precioReal = openingQty > 0 ? round2(openingBookValue / openingQty) : carryUnitPrice;

    return {
      ...it,
      id: orden,
      periodo: newPeriodo,
      orden,
      saldo_sept: openingQty,
      precio_unitario: carryUnitPrice,
      precio_unitario_decimales: carryPriceDecimals,
      saldo_contable: openingBookValue,
      ingresos_oct: 0,
      precio_ingreso: 0,
      precio_ingreso_decimales: it.precio_ingreso_decimales || 2,
      total_existencias: openingQty,
      valor_total_ingresos: 0,
      total_valor_contable: openingBookValue,
      precio_real: precioReal,
      egresos_oct: 0,
      valor_total_egresos: 0,
      saldo_items_oct: openingQty,
      saldo_contable_oct: openingBookValue,
      num_egreso_nota: '',
      consumo_enero: 0,
      consumo_precio_unit: precioReal,
      consumo_precio_total: 0,
      row_highlight: '',
      yellow_cols: it.seccion_key === 'CONTROL_ADMINISTRATIVO' ? '["descripcion","saldoSept"]' : '[]',
      green_egreso: 0,
      green_nota: 0,
      cell_overrides: '{}',
    };
  });

  // Also include any newly added catalog products not yet in sourcePayload
  const extraProducts = db
    .prepare(
      `SELECT p.id, p.codigo, p.nombre, p.precio, p.precio_compra, c.nombre AS categoria_nombre
       FROM productos p
       JOIN categorias c ON c.id = p.categoria_id
       ORDER BY p.id ASC`
    )
    .all() as {
    id: number;
    codigo: string;
    nombre: string;
    precio: number;
    precio_compra: number;
    categoria_nombre: string;
  }[];

  for (const prod of extraProducts) {
    if (copiedProdIds.has(prod.id)) continue;
    const secKey = sectionKeyForCategoryName(prod.categoria_nombre);
    const numeroFila = nextNumeroFilaForSection(builtItems, secKey);
    const basePrice = prod.precio_compra > 0 ? prod.precio_compra : prod.precio;
    const orden = builtItems.length + 1;
    builtItems.push({
      id: orden,
      periodo: newPeriodo,
      orden,
      seccion_key: secKey,
      categoria_nombre: prod.categoria_nombre,
      producto_id: prod.id,
      numero_fila: numeroFila,
      cta_mayor:
        secKey === 'IMPRESION' ? '1310107' : secKey === 'ASEO' ? '1310105' : '1310104',
      codigo_producto: prod.codigo,
      descripcion: prod.nombre,
      unidad: 'UNIDAD',
      saldo_sept: 0,
      precio_unitario: basePrice,
      precio_unitario_decimales: 2,
      saldo_contable: 0,
      ingresos_oct: 0,
      precio_ingreso: 0,
      precio_ingreso_decimales: 2,
      total_existencias: 0,
      valor_total_ingresos: 0,
      total_valor_contable: 0,
      precio_real: basePrice,
      egresos_oct: 0,
      valor_total_egresos: 0,
      saldo_items_oct: 0,
      saldo_contable_oct: 0,
      num_egreso_nota: '',
      consumo_enero: 0,
      consumo_precio_unit: basePrice,
      consumo_precio_total: 0,
      row_highlight: '',
      yellow_cols: '[]',
      green_egreso: 0,
      green_nota: 0,
      cell_overrides: '{}',
    });
  }

  const lastDay = String(getDaysInMonth(year, month)).padStart(2, '0');
  const monthName = SPANISH_MONTHS_UPPER[month - 1] ?? 'MES';
  const colHeaders = buildColHeadersForPeriodo(newPeriodo);

  const builtSections: MonthlySectionRow[] = sourcePayload.secciones.map((sec) => {
    const secItems = builtItems.filter((it) => it.seccion_key === sec.seccion_key);
    const totalOpening = round2(secItems.reduce((acc, row) => acc + row.saldo_contable, 0));
    if (sec.tiene_total !== 1) {
      return {
        ...sec,
        periodo: newPeriodo,
        total_saldo_contable: null,
        total_valor_ingresos: null,
        total_valor_contable: null,
        total_valor_egresos: null,
        total_saldo_contable_oct: null,
        total_consumo_precio_total: null,
        cell_overrides: '{}',
      };
    }
    return {
      ...sec,
      periodo: newPeriodo,
      total_saldo_contable: totalOpening,
      total_valor_ingresos: 0,
      total_valor_contable: totalOpening,
      total_valor_egresos: 0,
      total_saldo_contable_oct: totalOpening,
      total_consumo_precio_total: 0,
      cell_overrides: '{}',
    };
  });

  withTransaction(() => {
    db.prepare(`
      INSERT INTO reporte_mensual_periodos (
        periodo, titulo_linea_1, titulo_linea_2, titulo_linea_3, fuente_pdf, total_items, col_headers_json, actualizado_en
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      newPeriodo,
      sourcePayload.meta.titulo_linea_1 || 'DELEGACIÓN PROVINCIAL DE LOS RÍOS',
      sourcePayload.meta.titulo_linea_2 || 'EXISTENCIAS',
      `SALDOS AL ${lastDay} DE ${monthName} DE ${year}`,
      `Creado desde ${sourcePeriodo} (todos los ítems)`,
      builtItems.length,
      JSON.stringify(colHeaders),
      getEcuadorDateTimeSql()
    );

    const insertSec = db.prepare(`
      INSERT INTO reporte_mensual_secciones (
        periodo, orden, seccion_key, categoria_nombre, titulo_banner,
        tiene_total, total_merge_cols, tiene_barra_naranja,
        total_saldo_contable, total_valor_ingresos, total_valor_contable,
        total_valor_egresos, total_saldo_contable_oct, total_consumo_precio_total,
        cell_overrides
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const sec of builtSections) {
      insertSec.run(
        newPeriodo,
        sec.orden,
        sec.seccion_key,
        sec.categoria_nombre,
        sec.titulo_banner,
        sec.tiene_total,
        sec.total_merge_cols,
        sec.tiene_barra_naranja,
        sec.total_saldo_contable,
        sec.total_valor_ingresos,
        sec.total_valor_contable,
        sec.total_valor_egresos,
        sec.total_saldo_contable_oct,
        sec.total_consumo_precio_total,
        sec.cell_overrides ?? '{}'
      );
    }

    const insertItem = db.prepare(`
      INSERT INTO reporte_mensual_items (
        periodo, orden, seccion_key, categoria_nombre, producto_id,
        numero_fila, cta_mayor, codigo_producto, descripcion, unidad,
        saldo_sept, precio_unitario, precio_unitario_decimales, saldo_contable,
        ingresos_oct, precio_ingreso, precio_ingreso_decimales,
        total_existencias, valor_total_ingresos, total_valor_contable, precio_real,
        egresos_oct, valor_total_egresos, saldo_items_oct, saldo_contable_oct,
        num_egreso_nota, consumo_enero, consumo_precio_unit, consumo_precio_total,
        row_highlight, yellow_cols, green_egreso, green_nota, cell_overrides
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const it of builtItems) {
      insertItem.run(
        newPeriodo,
        it.orden,
        it.seccion_key,
        it.categoria_nombre,
        it.producto_id,
        it.numero_fila,
        it.cta_mayor,
        it.codigo_producto,
        it.descripcion,
        it.unidad,
        it.saldo_sept,
        it.precio_unitario,
        it.precio_unitario_decimales,
        it.saldo_contable,
        it.ingresos_oct,
        it.precio_ingreso,
        it.precio_ingreso_decimales,
        it.total_existencias,
        it.valor_total_ingresos,
        it.total_valor_contable,
        it.precio_real,
        it.egresos_oct,
        it.valor_total_egresos,
        it.saldo_items_oct,
        it.saldo_contable_oct,
        it.num_egreso_nota,
        it.consumo_enero,
        it.consumo_precio_unit,
        it.consumo_precio_total,
        it.row_highlight,
        it.yellow_cols,
        it.green_egreso,
        it.green_nota,
        it.cell_overrides ?? '{}'
      );
    }
  });

  const created = getMonthlyReportFromDb(newPeriodo);
  if (!created) {
    throw new Error('No se pudo recuperar el nuevo período mensual creado.');
  }
  return created;
}

function refreshLivePeriodRowsInDb(periodo: string): void {
  const payload = getMonthlyReportFromDb(periodo);
  if (!payload || payload.meta.es_respaldo_oficial) return;

  withTransaction(() => {
    const existingRows = db
      .prepare('SELECT id, orden, producto_id, cell_overrides FROM reporte_mensual_items WHERE periodo = ?')
      .all(periodo) as {
      id: number;
      orden: number;
      producto_id: number | null;
      cell_overrides: string;
    }[];

    const byOrden = new Map<number, { id: number; cell_overrides: string }>();
    const byProdId = new Map<number, { id: number; orden: number; cell_overrides: string }>();
    for (const r of existingRows) {
      byOrden.set(r.orden, { id: r.id, cell_overrides: r.cell_overrides });
      if (r.producto_id) {
        byProdId.set(r.producto_id, { id: r.id, orden: r.orden, cell_overrides: r.cell_overrides });
      }
    }

    const insertItem = db.prepare(`
      INSERT INTO reporte_mensual_items (
        periodo, orden, seccion_key, categoria_nombre, producto_id,
        numero_fila, cta_mayor, codigo_producto, descripcion, unidad,
        saldo_sept, precio_unitario, precio_unitario_decimales, saldo_contable,
        ingresos_oct, precio_ingreso, precio_ingreso_decimales,
        total_existencias, valor_total_ingresos, total_valor_contable, precio_real,
        egresos_oct, valor_total_egresos, saldo_items_oct, saldo_contable_oct,
        num_egreso_nota, consumo_enero, consumo_precio_unit, consumo_precio_total,
        row_highlight, yellow_cols, green_egreso, green_nota, cell_overrides
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const updateItem = db.prepare(`
      UPDATE reporte_mensual_items SET
        seccion_key = ?,
        categoria_nombre = ?,
        codigo_producto = ?,
        descripcion = ?,
        saldo_sept = ?,
        precio_unitario = ?,
        saldo_contable = ?,
        ingresos_oct = ?,
        precio_ingreso = ?,
        precio_ingreso_decimales = ?,
        total_existencias = ?,
        valor_total_ingresos = ?,
        total_valor_contable = ?,
        precio_real = ?,
        egresos_oct = ?,
        valor_total_egresos = ?,
        saldo_items_oct = ?,
        saldo_contable_oct = ?,
        num_egreso_nota = ?,
        consumo_enero = ?,
        consumo_precio_unit = ?,
        consumo_precio_total = ?,
        green_egreso = ?,
        green_nota = ?
      WHERE id = ?
    `);

    for (const it of payload.items) {
      const existingByProd = it.producto_id ? byProdId.get(it.producto_id) : undefined;
      const existing = existingByProd ?? byOrden.get(it.orden);
      if (!existing) {
        insertItem.run(
          periodo,
          it.orden,
          it.seccion_key,
          it.categoria_nombre,
          it.producto_id,
          it.numero_fila,
          it.cta_mayor,
          it.codigo_producto,
          it.descripcion,
          it.unidad,
          it.saldo_sept,
          it.precio_unitario,
          it.precio_unitario_decimales,
          it.saldo_contable,
          it.ingresos_oct,
          it.precio_ingreso,
          it.precio_ingreso_decimales,
          it.total_existencias,
          it.valor_total_ingresos,
          it.total_valor_contable,
          it.precio_real,
          it.egresos_oct,
          it.valor_total_egresos,
          it.saldo_items_oct,
          it.saldo_contable_oct,
          it.num_egreso_nota,
          it.consumo_enero,
          it.consumo_precio_unit,
          it.consumo_precio_total,
          it.row_highlight,
          it.yellow_cols,
          it.green_egreso,
          it.green_nota,
          it.cell_overrides ?? '{}'
        );
      } else if (parseOverrides(existing.cell_overrides).__manual !== '1') {
        updateItem.run(
          it.seccion_key,
          it.categoria_nombre,
          it.codigo_producto,
          it.descripcion,
          it.saldo_sept,
          it.precio_unitario,
          it.saldo_contable,
          it.ingresos_oct,
          it.precio_ingreso,
          it.precio_ingreso_decimales,
          it.total_existencias,
          it.valor_total_ingresos,
          it.total_valor_contable,
          it.precio_real,
          it.egresos_oct,
          it.valor_total_egresos,
          it.saldo_items_oct,
          it.saldo_contable_oct,
          it.num_egreso_nota,
          it.consumo_enero,
          it.consumo_precio_unit,
          it.consumo_precio_total,
          it.green_egreso,
          it.green_nota,
          existing.id
        );
      }
    }

    const updateSec = db.prepare(`
      UPDATE reporte_mensual_secciones SET
        total_saldo_contable = ?,
        total_valor_ingresos = ?,
        total_valor_contable = ?,
        total_valor_egresos = ?,
        total_saldo_contable_oct = ?,
        total_consumo_precio_total = ?
      WHERE periodo = ? AND seccion_key = ?
    `);
    for (const sec of payload.secciones) {
      updateSec.run(
        sec.total_saldo_contable,
        sec.total_valor_ingresos,
        sec.total_valor_contable,
        sec.total_valor_egresos,
        sec.total_saldo_contable_oct,
        sec.total_consumo_precio_total,
        periodo,
        sec.seccion_key
      );
    }

    db.prepare(
      'UPDATE reporte_mensual_periodos SET total_items = ?, actualizado_en = ? WHERE periodo = ?'
    ).run(payload.items.length, getEcuadorDateTimeSql(), periodo);
  });
}

export function ensureLiveMonthlyPeriodsUpTo(targetPeriodo: string): string[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetPeriodo)) {
    return [];
  }

  const maxRow = db
    .prepare('SELECT MAX(periodo) AS max_p FROM reporte_mensual_periodos')
    .get() as { max_p: string | null } | undefined;
  const maxStored = maxRow?.max_p;
  if (!maxStored || targetPeriodo <= maxStored) {
    return [];
  }

  const created: string[] = [];
  let cursor = maxStored;
  let steps = 0;
  while (cursor < targetPeriodo && steps < 24) {
    const nextPeriodo = addOneMonthToPeriodo(cursor);
    const exists = db
      .prepare('SELECT periodo FROM reporte_mensual_periodos WHERE periodo = ?')
      .get(nextPeriodo) as { periodo: string } | undefined;
    if (!exists) {
      createMonthlyReportPeriodFromPrevious(nextPeriodo, cursor);
      refreshLivePeriodRowsInDb(nextPeriodo);
      created.push(nextPeriodo);
    }
    cursor = nextPeriodo;
    steps++;
  }
  return created;
}

export function syncCatalogProductToLivePeriods(
  _productoId: number,
  targetPeriodo?: string
): void {
  const currentPeriodo = getEcuadorDate().slice(0, 7);
  const effectiveTarget =
    targetPeriodo && /^\d{4}-(0[1-9]|1[0-2])$/.test(targetPeriodo)
      ? targetPeriodo
      : currentPeriodo;

  ensureLiveMonthlyPeriodsUpTo(effectiveTarget);

  const livePeriods = (
    db
      .prepare(
        `SELECT periodo
         FROM reporte_mensual_periodos
         WHERE LOWER(fuente_pdf) NOT LIKE '%.pdf'
           AND periodo >= ?
         ORDER BY periodo ASC`
      )
      .all(effectiveTarget) as { periodo: string }[]
  ).map((r) => r.periodo);

  for (const p of livePeriods) {
    refreshLivePeriodRowsInDb(p);
  }
}

export function syncExistingLiveMonthlyPeriods(): void {
  const livePeriods = (
    db
      .prepare(
        `SELECT periodo
         FROM reporte_mensual_periodos
         WHERE LOWER(fuente_pdf) NOT LIKE '%.pdf'
         ORDER BY periodo ASC`
      )
      .all() as { periodo: string }[]
  ).map((r) => r.periodo);

  for (const p of livePeriods) {
    refreshLivePeriodRowsInDb(p);
  }
}

function applyManualRowDeltaToSection(
  periodo: string,
  seccionKey: string,
  deltas: {
    dSaldoContable: number;
    dValorIngresos: number;
    dTotalValorContable: number;
    dValorEgresos: number;
    dSaldoContableOct: number;
    dConsumoTotal: number;
  }
): void {
  const secRow = db
    .prepare('SELECT * FROM reporte_mensual_secciones WHERE periodo = ? AND seccion_key = ?')
    .get(periodo, seccionKey) as unknown as MonthlySectionRow | undefined;

  if (!secRow || secRow.tiene_total !== 1) return;

  db.prepare(`
    UPDATE reporte_mensual_secciones SET
      total_saldo_contable = ?,
      total_valor_ingresos = ?,
      total_valor_contable = ?,
      total_valor_egresos = ?,
      total_saldo_contable_oct = ?,
      total_consumo_precio_total = ?
    WHERE periodo = ? AND seccion_key = ?
  `).run(
    round2((secRow.total_saldo_contable ?? 0) + deltas.dSaldoContable),
    round2((secRow.total_valor_ingresos ?? 0) + deltas.dValorIngresos),
    round2((secRow.total_valor_contable ?? 0) + deltas.dTotalValorContable),
    round2((secRow.total_valor_egresos ?? 0) + deltas.dValorEgresos),
    round2((secRow.total_saldo_contable_oct ?? 0) + deltas.dSaldoContableOct),
    round2((secRow.total_consumo_precio_total ?? 0) + deltas.dConsumoTotal),
    periodo,
    seccionKey
  );
}

export interface CatalogProductSnapshot {
  id: number;
  codigo: string;
  nombre: string;
  descripcion: string;
  precio: number;
  precio_compra: number;
  stock_actual: number;
  categoria_id: number;
  categoria_nombre: string;
}

function extractUnidadFromProductDescripcion(desc: string, fallback: string): string {
  const match = desc.match(/Unidad:\s*([^·|\n]+)/i);
  if (match && match[1]) {
    const cleaned = match[1].trim().toUpperCase();
    if (cleaned) return cleaned;
  }
  return fallback;
}

export function syncCatalogProductEditToAllMonthlyReports(
  oldProd: CatalogProductSnapshot,
  newProd: CatalogProductSnapshot
): void {
  const codeChanged = oldProd.codigo.trim() !== newProd.codigo.trim();
  const nameChanged = oldProd.nombre.trim() !== newProd.nombre.trim();
  const descChanged = oldProd.descripcion.trim() !== newProd.descripcion.trim();
  const catChanged = oldProd.categoria_id !== newProd.categoria_id;
  const precioChanged = Math.abs(Number(oldProd.precio) - Number(newProd.precio)) > 0.00001;
  const precioCompraChanged = Math.abs(Number(oldProd.precio_compra) - Number(newProd.precio_compra)) > 0.00001;
  const stockChanged = Number(oldProd.stock_actual) !== Number(newProd.stock_actual);

  if (
    !codeChanged &&
    !nameChanged &&
    !descChanged &&
    !catChanged &&
    !precioChanged &&
    !precioCompraChanged &&
    !stockChanged
  ) {
    return;
  }

  let storedPeriods = db
    .prepare('SELECT periodo, fuente_pdf FROM reporte_mensual_periodos ORDER BY periodo ASC')
    .all() as { periodo: string; fuente_pdf: string }[];

  if (storedPeriods.length === 0) return;

  // Ensure the product exists in live periods if it was newly added or missing from the latest stored period
  const latestStoredBefore = storedPeriods[storedPeriods.length - 1].periodo;
  const existsInLatest = Boolean(
    db
      .prepare('SELECT id FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
      .get(latestStoredBefore, newProd.id)
  );
  if (!existsInLatest) {
    syncCatalogProductToLivePeriods(newProd.id, getEcuadorDate().slice(0, 7));
    storedPeriods = db
      .prepare('SELECT periodo, fuente_pdf FROM reporte_mensual_periodos ORDER BY periodo ASC')
      .all() as { periodo: string; fuente_pdf: string }[];
  }

  let targetStockPeriodo = storedPeriods[storedPeriods.length - 1].periodo;
  let targetClosingForPeriod = newProd.stock_actual;

  if (stockChanged) {
    const [lyStr, lmStr] = targetStockPeriodo.split('-');
    const lLastDay = String(getDaysInMonth(Number(lyStr), Number(lmStr))).padStart(2, '0');
    const latestEnd = `${targetStockPeriodo}-${lLastDay}`;
    const inAfterLatest = (
      db
        .prepare('SELECT COALESCE(SUM(cantidad), 0) AS qty FROM entradas WHERE producto_id = ? AND fecha_entrada > ?')
        .get(newProd.id, latestEnd) as { qty: number }
    ).qty;
    const outAfterLatest = (
      db
        .prepare(
          "SELECT COALESCE(SUM(cantidad), 0) AS qty FROM salidas WHERE producto_id = ? AND COALESCE(NULLIF(TRIM(fecha_solicitud), ''), fecha_salida) > ?"
        )
        .get(newProd.id, latestEnd) as { qty: number }
    ).qty;

    const candidateClosing = Number(newProd.stock_actual) - inAfterLatest + outAfterLatest;
    if (candidateClosing < 0) {
      const currentPeriodo = getEcuadorDate().slice(0, 7);
      if (currentPeriodo > targetStockPeriodo) {
        ensureLiveMonthlyPeriodsUpTo(currentPeriodo);
        storedPeriods = db
          .prepare('SELECT periodo, fuente_pdf FROM reporte_mensual_periodos ORDER BY periodo ASC')
          .all() as { periodo: string; fuente_pdf: string }[];
        targetStockPeriodo = storedPeriods[storedPeriods.length - 1].periodo;
        const [cyStr, cmStr] = targetStockPeriodo.split('-');
        const cLastDay = String(getDaysInMonth(Number(cyStr), Number(cmStr))).padStart(2, '0');
        const curEnd = `${targetStockPeriodo}-${cLastDay}`;
        const inAfterCur = (
          db
            .prepare('SELECT COALESCE(SUM(cantidad), 0) AS qty FROM entradas WHERE producto_id = ? AND fecha_entrada > ?')
            .get(newProd.id, curEnd) as { qty: number }
        ).qty;
        const outAfterCur = (
          db
            .prepare(
              "SELECT COALESCE(SUM(cantidad), 0) AS qty FROM salidas WHERE producto_id = ? AND COALESCE(NULLIF(TRIM(fecha_solicitud), ''), fecha_salida) > ?"
            )
            .get(newProd.id, curEnd) as { qty: number }
        ).qty;
        targetClosingForPeriod = Math.max(0, Number(newProd.stock_actual) - inAfterCur + outAfterCur);
      } else {
        targetClosingForPeriod = Math.max(0, candidateClosing);
      }
    } else {
      targetClosingForPeriod = candidateClosing;
    }
  }

  withTransaction(() => {
    const newSecKeyFromCat = sectionKeyForCategoryName(newProd.categoria_nombre);
    const newCtaMayorFromCat =
      newSecKeyFromCat === 'IMPRESION'
        ? '1310107'
        : newSecKeyFromCat === 'ASEO'
          ? '1310105'
          : '1310104';

    const updateStmt = db.prepare(`
      UPDATE reporte_mensual_items SET
        seccion_key = ?,
        categoria_nombre = ?,
        cta_mayor = ?,
        codigo_producto = ?,
        descripcion = ?,
        unidad = ?,
        saldo_sept = ?,
        precio_unitario = ?,
        precio_unitario_decimales = ?,
        saldo_contable = ?,
        ingresos_oct = ?,
        precio_ingreso = ?,
        precio_ingreso_decimales = ?,
        total_existencias = ?,
        valor_total_ingresos = ?,
        total_valor_contable = ?,
        precio_real = ?,
        valor_total_egresos = ?,
        saldo_items_oct = ?,
        saldo_contable_oct = ?,
        consumo_enero = ?,
        consumo_precio_unit = ?,
        consumo_precio_total = ?,
        cell_overrides = ?
      WHERE id = ?
    `);

    const updPeriodoStamp = db.prepare(
      'UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?'
    );
    const ecuadorNow = getEcuadorDateTimeSql();

    for (const pInfo of storedPeriods) {
      const p = pInfo.periodo;
      const isOfficialPdf = Boolean(pInfo.fuente_pdf && pInfo.fuente_pdf.toLowerCase().endsWith('.pdf'));
      const row = db
        .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
        .get(p, newProd.id) as unknown as MonthlyItemRow | undefined;

      if (!row) continue;

      const newSecKey = catChanged ? newSecKeyFromCat : row.seccion_key;
      const newCatNombre = catChanged ? newProd.categoria_nombre : row.categoria_nombre;
      const newCtaMayor = catChanged && newSecKey !== row.seccion_key ? newCtaMayorFromCat : row.cta_mayor;
      const newCodigo = codeChanged ? newProd.codigo.trim() : row.codigo_producto;
      const newDesc = nameChanged ? newProd.nombre.trim() : row.descripcion;
      const newUnidad = descChanged
        ? extractUnidadFromProductDescripcion(newProd.descripcion, row.unidad)
        : row.unidad;

      let newPrecioUnit = Number(row.precio_unitario) || 0;
      let newPrecioUnitDec = row.precio_unitario_decimales || 2;
      let newPrecioIng = Number(row.precio_ingreso) || 0;
      let newPrecioIngDec = row.precio_ingreso_decimales || 2;

      if (precioChanged || precioCompraChanged) {
        const targetUnitPrice = precioChanged ? Number(newProd.precio) : Number(newProd.precio_compra);
        newPrecioUnit = targetUnitPrice;
        newPrecioUnitDec = detectPriceDecimals(newPrecioUnit, row.precio_unitario_decimales || 2);
        if ((Number(row.ingresos_oct) || 0) > 0) {
          newPrecioIng = precioCompraChanged
            ? Number(newProd.precio_compra)
            : (Number(row.precio_ingreso) || 0) > 0
              ? targetUnitPrice
              : 0;
        } else if (precioCompraChanged && (Number(row.precio_ingreso) || 0) > 0) {
          newPrecioIng = Number(newProd.precio_compra);
        }
        newPrecioIngDec = detectPriceDecimals(newPrecioIng, row.precio_ingreso_decimales || 2);
      }

      let newSaldoSept = Number(row.saldo_sept) || 0;
      let newIngresosOct = Number(row.ingresos_oct) || 0;
      const egrQty = Number(row.egresos_oct) || 0;

      if (stockChanged && p === targetStockPeriodo) {
        const desiredTotalExistencias = targetClosingForPeriod + egrQty;
        if (desiredTotalExistencias >= newIngresosOct) {
          newSaldoSept = desiredTotalExistencias - newIngresosOct;
        } else {
          newSaldoSept = 0;
          newIngresosOct = Math.max(0, desiredTotalExistencias);
        }
      }

      const newSaldoContable = round2(newSaldoSept * newPrecioUnit);
      const newValorIngresos = newIngresosOct > 0 ? round2(newIngresosOct * newPrecioIng) : 0;
      const newTotalExistencias = newSaldoSept + newIngresosOct;
      const newTotalValorContable = round2(newSaldoContable + newValorIngresos);
      const newPrecioReal =
        newTotalExistencias > 0
          ? round2(newTotalValorContable / newTotalExistencias)
          : round2(newPrecioIng > 0 ? newPrecioIng : newPrecioUnit);
      const newValorEgresos = round2(egrQty * newPrecioReal);
      const newSaldoItemsOct = newTotalExistencias - egrQty;
      const newSaldoContableOct = round2(newTotalValorContable - newValorEgresos);

      const newConsumoEnero = row.consumo_enero;
      const newConsumoPrecioUnit =
        row.consumo_precio_unit === null
          ? null
          : precioChanged || precioCompraChanged || (stockChanged && p === targetStockPeriodo)
            ? newPrecioReal
            : row.consumo_precio_unit;
      const newConsumoPrecioTotal =
        newConsumoEnero !== null && newConsumoPrecioUnit !== null
          ? round2(newConsumoEnero * newConsumoPrecioUnit)
          : row.consumo_precio_total;

      const overrides = parseOverrides(row.cell_overrides);
      if (precioChanged || precioCompraChanged || (stockChanged && p === targetStockPeriodo)) {
        delete overrides.precioReal;
        delete overrides.valorTotalEgresos;
        delete overrides.saldoContableOct;
        delete overrides.consumoPrecioUnit;
        delete overrides.consumoPrecioTotal;
      }
      if (!isOfficialPdf && (precioChanged || precioCompraChanged || (stockChanged && p === targetStockPeriodo))) {
        overrides.__manual = '1';
      }

      updateStmt.run(
        newSecKey,
        newCatNombre,
        newCtaMayor,
        newCodigo,
        newDesc,
        newUnidad,
        newSaldoSept,
        newPrecioUnit,
        newPrecioUnitDec,
        newSaldoContable,
        newIngresosOct,
        newPrecioIng,
        newPrecioIngDec,
        newTotalExistencias,
        newValorIngresos,
        newTotalValorContable,
        newPrecioReal,
        newValorEgresos,
        newSaldoItemsOct,
        newSaldoContableOct,
        newConsumoEnero,
        newConsumoPrecioUnit,
        newConsumoPrecioTotal,
        JSON.stringify(overrides),
        row.id
      );

      if (newSecKey !== row.seccion_key) {
        applyManualRowDeltaToSection(p, row.seccion_key, {
          dSaldoContable: -round2(Number(row.saldo_contable) || 0),
          dValorIngresos: -round2(Number(row.valor_total_ingresos) || 0),
          dTotalValorContable: -round2(Number(row.total_valor_contable) || 0),
          dValorEgresos: -round2(Number(row.valor_total_egresos) || 0),
          dSaldoContableOct: -round2(Number(row.saldo_contable_oct) || 0),
          dConsumoTotal: -round2(Number(row.consumo_precio_total) || 0),
        });
        applyManualRowDeltaToSection(p, newSecKey, {
          dSaldoContable: newSaldoContable,
          dValorIngresos: newValorIngresos,
          dTotalValorContable: newTotalValorContable,
          dValorEgresos: newValorEgresos,
          dSaldoContableOct: newSaldoContableOct,
          dConsumoTotal: round2(newConsumoPrecioTotal ?? 0),
        });
      } else {
        applyManualRowDeltaToSection(p, newSecKey, {
          dSaldoContable: round2(newSaldoContable - (Number(row.saldo_contable) || 0)),
          dValorIngresos: round2(newValorIngresos - (Number(row.valor_total_ingresos) || 0)),
          dTotalValorContable: round2(newTotalValorContable - (Number(row.total_valor_contable) || 0)),
          dValorEgresos: round2(newValorEgresos - (Number(row.valor_total_egresos) || 0)),
          dSaldoContableOct: round2(newSaldoContableOct - (Number(row.saldo_contable_oct) || 0)),
          dConsumoTotal: round2((newConsumoPrecioTotal ?? 0) - (Number(row.consumo_precio_total) || 0)),
        });
      }

      updPeriodoStamp.run(ecuadorNow, p);
    }
  });

  syncExistingLiveMonthlyPeriods();
}

export function applyEntradaToMonthlyReports(
  productoId: number,
  cantidad: number,
  precioUnitario: number,
  fechaEntrada: string
): void {
  const targetPeriodo = fechaEntrada.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetPeriodo) || cantidad <= 0) {
    return;
  }

  const storedMeta = db
    .prepare('SELECT * FROM reporte_mensual_periodos WHERE periodo = ?')
    .get(targetPeriodo) as MonthlyPeriodMetaRow | undefined;

  const isOfficialPdf = Boolean(
    storedMeta?.fuente_pdf && storedMeta.fuente_pdf.toLowerCase().endsWith('.pdf')
  );

  if (!isOfficialPdf) {
    ensureLiveMonthlyPeriodsUpTo(targetPeriodo);
    const livePeriods = (
      db
        .prepare(
          `SELECT periodo
           FROM reporte_mensual_periodos
           WHERE LOWER(fuente_pdf) NOT LIKE '%.pdf'
             AND periodo >= ?
           ORDER BY periodo ASC`
        )
        .all(targetPeriodo) as { periodo: string }[]
    ).map((r) => r.periodo);

    for (const p of livePeriods) {
      if (p === targetPeriodo) {
        const manualRow = db
          .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
          .get(p, productoId) as unknown as MonthlyItemRow | undefined;

        if (manualRow && parseOverrides(manualRow.cell_overrides).__manual === '1') {
          withTransaction(() => {
            const newIngresosOct = (Number(manualRow.ingresos_oct) || 0) + cantidad;
            const addedVal = round2(cantidad * precioUnitario);
            const newValorIngresos = round2((Number(manualRow.valor_total_ingresos) || 0) + addedVal);
            const newPrecioIngreso =
              (Number(manualRow.ingresos_oct) || 0) === 0
                ? round4(precioUnitario)
                : newIngresosOct > 0
                  ? round4(newValorIngresos / newIngresosOct)
                  : round4(precioUnitario);
            const newTotalExistencias = (Number(manualRow.saldo_sept) || 0) + newIngresosOct;
            const newTotalValorContable = round2((Number(manualRow.saldo_contable) || 0) + newValorIngresos);
            const newPrecioReal =
              newTotalExistencias > 0 ? round2(newTotalValorContable / newTotalExistencias) : round2(precioUnitario);
            const egresosQty = Number(manualRow.egresos_oct) || 0;
            const newValorEgresos = round2(egresosQty * newPrecioReal);
            const newSaldoItems = newTotalExistencias - egresosQty;
            const newSaldoContable = round2(newTotalValorContable - newValorEgresos);
            const precioIngDec = detectPriceDecimals(newPrecioIngreso, manualRow.precio_ingreso_decimales || 2);

            db.prepare(`
              UPDATE reporte_mensual_items SET
                ingresos_oct = ?,
                precio_ingreso = ?,
                precio_ingreso_decimales = ?,
                total_existencias = ?,
                valor_total_ingresos = ?,
                total_valor_contable = ?,
                precio_real = ?,
                valor_total_egresos = ?,
                saldo_items_oct = ?,
                saldo_contable_oct = ?
              WHERE id = ?
            `).run(
              newIngresosOct,
              newPrecioIngreso,
              precioIngDec,
              newTotalExistencias,
              newValorIngresos,
              newTotalValorContable,
              newPrecioReal,
              newValorEgresos,
              newSaldoItems,
              newSaldoContable,
              manualRow.id
            );

            applyManualRowDeltaToSection(p, manualRow.seccion_key, {
              dSaldoContable: 0,
              dValorIngresos: round2(newValorIngresos - (Number(manualRow.valor_total_ingresos) || 0)),
              dTotalValorContable: round2(newTotalValorContable - (Number(manualRow.total_valor_contable) || 0)),
              dValorEgresos: round2(newValorEgresos - (Number(manualRow.valor_total_egresos) || 0)),
              dSaldoContableOct: round2(newSaldoContable - (Number(manualRow.saldo_contable_oct) || 0)),
              dConsumoTotal: 0,
            });
            db.prepare('UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?').run(
              getEcuadorDateTimeSql(),
              p
            );
          });
          continue;
        }
      }
      refreshLivePeriodRowsInDb(p);
    }
    return;
  }

  // Official PDF snapshot period (e.g., back-dated entrada into <= 2026-10):
  // Insert or update product row inside targetPeriodo and cascade closing balances through subsequent PDF snapshots & live periods.
  const prod = db
    .prepare(
      `SELECT p.id, p.codigo, p.nombre, p.precio, p.precio_compra, c.nombre AS categoria_nombre
       FROM productos p
       JOIN categorias c ON c.id = p.categoria_id
       WHERE p.id = ?`
    )
    .get(productoId) as
    | {
        id: number;
        codigo: string;
        nombre: string;
        precio: number;
        precio_compra: number;
        categoria_nombre: string;
      }
    | undefined;
  if (!prod) return;

  withTransaction(() => {
    const addedVal = round2(cantidad * precioUnitario);
    let carrySaldoItems = 0;
    let carryPrecioReal = precioUnitario;
    let carrySaldoContable = 0;

    const existingTargetRow = db
      .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
      .get(targetPeriodo, productoId) as unknown as MonthlyItemRow | undefined;

    if (existingTargetRow) {
      const newIngresosOct = (Number(existingTargetRow.ingresos_oct) || 0) + cantidad;
      const newValorIngresos = round2((Number(existingTargetRow.valor_total_ingresos) || 0) + addedVal);
      const newPrecioIngreso =
        (Number(existingTargetRow.ingresos_oct) || 0) === 0
          ? round4(precioUnitario)
          : newIngresosOct > 0
            ? round4(newValorIngresos / newIngresosOct)
            : round4(precioUnitario);
      const newTotalExistencias = (Number(existingTargetRow.saldo_sept) || 0) + newIngresosOct;
      const newTotalValorContable = round2((Number(existingTargetRow.saldo_contable) || 0) + newValorIngresos);
      const newPrecioReal =
        newTotalExistencias > 0 ? round2(newTotalValorContable / newTotalExistencias) : round2(precioUnitario);
      const egresosQty = Number(existingTargetRow.egresos_oct) || 0;
      const newValorEgresos = round2(egresosQty * newPrecioReal);
      const newSaldoItems = newTotalExistencias - egresosQty;
      const newSaldoContable = round2(newTotalValorContable - newValorEgresos);
      const precioIngDec = detectPriceDecimals(
        newPrecioIngreso,
        existingTargetRow.precio_ingreso_decimales || 2
      );
      const overrides = parseOverrides(existingTargetRow.cell_overrides);
      delete overrides.precioReal;
      delete overrides.valorTotalEgresos;
      delete overrides.saldoContableOct;

      db.prepare(`
        UPDATE reporte_mensual_items SET
          ingresos_oct = ?,
          precio_ingreso = ?,
          precio_ingreso_decimales = ?,
          total_existencias = ?,
          valor_total_ingresos = ?,
          total_valor_contable = ?,
          precio_real = ?,
          valor_total_egresos = ?,
          saldo_items_oct = ?,
          saldo_contable_oct = ?,
          cell_overrides = ?
        WHERE id = ?
      `).run(
        newIngresosOct,
        newPrecioIngreso,
        precioIngDec,
        newTotalExistencias,
        newValorIngresos,
        newTotalValorContable,
        newPrecioReal,
        newValorEgresos,
        newSaldoItems,
        newSaldoContable,
        JSON.stringify(overrides),
        existingTargetRow.id
      );

      applyManualRowDeltaToSection(targetPeriodo, existingTargetRow.seccion_key, {
        dSaldoContable: 0,
        dValorIngresos: round2(newValorIngresos - (Number(existingTargetRow.valor_total_ingresos) || 0)),
        dTotalValorContable: round2(newTotalValorContable - (Number(existingTargetRow.total_valor_contable) || 0)),
        dValorEgresos: round2(newValorEgresos - (Number(existingTargetRow.valor_total_egresos) || 0)),
        dSaldoContableOct: round2(newSaldoContable - (Number(existingTargetRow.saldo_contable_oct) || 0)),
        dConsumoTotal: 0,
      });

      carrySaldoItems = newSaldoItems;
      carryPrecioReal = newPrecioReal;
      carrySaldoContable = newSaldoContable;
    } else {
      const targetItems = db
        .prepare('SELECT seccion_key, numero_fila, orden FROM reporte_mensual_items WHERE periodo = ?')
        .all(targetPeriodo) as { seccion_key: string; numero_fila: string; orden: number }[];
      const secKey = sectionKeyForCategoryName(prod.categoria_nombre);
      const nextOrden = targetItems.reduce((m, r) => Math.max(m, r.orden), 0) + 1;
      const numeroFila = nextNumeroFilaForSection(targetItems, secKey);
      const ctaMayor = secKey === 'IMPRESION' ? '1310107' : secKey === 'ASEO' ? '1310105' : '1310104';
      const precioIngDec = detectPriceDecimals(precioUnitario, 2);

      db.prepare(`
        INSERT INTO reporte_mensual_items (
          periodo, orden, seccion_key, categoria_nombre, producto_id,
          numero_fila, cta_mayor, codigo_producto, descripcion, unidad,
          saldo_sept, precio_unitario, precio_unitario_decimales, saldo_contable,
          ingresos_oct, precio_ingreso, precio_ingreso_decimales,
          total_existencias, valor_total_ingresos, total_valor_contable, precio_real,
          egresos_oct, valor_total_egresos, saldo_items_oct, saldo_contable_oct,
          num_egreso_nota, consumo_enero, consumo_precio_unit, consumo_precio_total,
          row_highlight, yellow_cols, green_egreso, green_nota, cell_overrides
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        targetPeriodo,
        nextOrden,
        secKey,
        prod.categoria_nombre,
        prod.id,
        numeroFila,
        ctaMayor,
        prod.codigo,
        prod.nombre,
        'UNIDAD',
        0,
        precioUnitario,
        2,
        0,
        cantidad,
        precioUnitario,
        precioIngDec,
        cantidad,
        addedVal,
        addedVal,
        precioUnitario,
        0,
        0,
        cantidad,
        addedVal,
        '',
        0,
        precioUnitario,
        0,
        '',
        '[]',
        0,
        0,
        '{}'
      );

      applyManualRowDeltaToSection(targetPeriodo, secKey, {
        dSaldoContable: 0,
        dValorIngresos: addedVal,
        dTotalValorContable: addedVal,
        dValorEgresos: 0,
        dSaldoContableOct: addedVal,
        dConsumoTotal: 0,
      });

      db.prepare(
        'UPDATE reporte_mensual_periodos SET total_items = ?, actualizado_en = ? WHERE periodo = ?'
      ).run(targetItems.length + 1, getEcuadorDateTimeSql(), targetPeriodo);

      carrySaldoItems = cantidad;
      carryPrecioReal = precioUnitario;
      carrySaldoContable = addedVal;
    }

    db.prepare('UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?').run(
      getEcuadorDateTimeSql(),
      targetPeriodo
    );

    const subsequentPdfPeriods = (
      db
        .prepare(
          `SELECT periodo
           FROM reporte_mensual_periodos
           WHERE periodo > ? AND LOWER(fuente_pdf) LIKE '%.pdf'
           ORDER BY periodo ASC`
        )
        .all(targetPeriodo) as { periodo: string }[]
    ).map((r) => r.periodo);

    for (const subP of subsequentPdfPeriods) {
      const subRow = db
        .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
        .get(subP, productoId) as unknown as MonthlyItemRow | undefined;

      if (subRow) {
        const newSaldoSept = carrySaldoItems;
        const newPrecioUnit = carryPrecioReal;
        const newSaldoContable = carrySaldoContable;
        const ingQty = Number(subRow.ingresos_oct) || 0;
        const valIng = Number(subRow.valor_total_ingresos) || 0;
        const newTotalExist = newSaldoSept + ingQty;
        const newTotalVal = round2(newSaldoContable + valIng);
        const newPrecioReal =
          newTotalExist > 0 ? round2(newTotalVal / newTotalExist) : newPrecioUnit;
        const egrQty = Number(subRow.egresos_oct) || 0;
        const newValEgr = round2(egrQty * newPrecioReal);
        const newSaldoItemsEnd = newTotalExist - egrQty;
        const newSaldoContableEnd = round2(newTotalVal - newValEgr);
        const overrides = parseOverrides(subRow.cell_overrides);
        delete overrides.precioReal;
        delete overrides.valorTotalEgresos;
        delete overrides.saldoContableOct;

        db.prepare(`
          UPDATE reporte_mensual_items SET
            saldo_sept = ?,
            precio_unitario = ?,
            saldo_contable = ?,
            total_existencias = ?,
            total_valor_contable = ?,
            precio_real = ?,
            valor_total_egresos = ?,
            saldo_items_oct = ?,
            saldo_contable_oct = ?,
            cell_overrides = ?
          WHERE id = ?
        `).run(
          newSaldoSept,
          newPrecioUnit,
          newSaldoContable,
          newTotalExist,
          newTotalVal,
          newPrecioReal,
          newValEgr,
          newSaldoItemsEnd,
          newSaldoContableEnd,
          JSON.stringify(overrides),
          subRow.id
        );

        applyManualRowDeltaToSection(subP, subRow.seccion_key, {
          dSaldoContable: round2(newSaldoContable - (Number(subRow.saldo_contable) || 0)),
          dValorIngresos: 0,
          dTotalValorContable: round2(newTotalVal - (Number(subRow.total_valor_contable) || 0)),
          dValorEgresos: round2(newValEgr - (Number(subRow.valor_total_egresos) || 0)),
          dSaldoContableOct: round2(newSaldoContableEnd - (Number(subRow.saldo_contable_oct) || 0)),
          dConsumoTotal: 0,
        });

        carrySaldoItems = newSaldoItemsEnd;
        carryPrecioReal = newPrecioReal;
        carrySaldoContable = newSaldoContableEnd;
      } else {
        const subItems = db
          .prepare('SELECT seccion_key, numero_fila, orden FROM reporte_mensual_items WHERE periodo = ?')
          .all(subP) as { seccion_key: string; numero_fila: string; orden: number }[];
        const secKey = sectionKeyForCategoryName(prod.categoria_nombre);
        const nextOrden = subItems.reduce((m, r) => Math.max(m, r.orden), 0) + 1;
        const numeroFila = nextNumeroFilaForSection(subItems, secKey);
        const ctaMayor = secKey === 'IMPRESION' ? '1310107' : secKey === 'ASEO' ? '1310105' : '1310104';

        db.prepare(`
          INSERT INTO reporte_mensual_items (
            periodo, orden, seccion_key, categoria_nombre, producto_id,
            numero_fila, cta_mayor, codigo_producto, descripcion, unidad,
            saldo_sept, precio_unitario, precio_unitario_decimales, saldo_contable,
            ingresos_oct, precio_ingreso, precio_ingreso_decimales,
            total_existencias, valor_total_ingresos, total_valor_contable, precio_real,
            egresos_oct, valor_total_egresos, saldo_items_oct, saldo_contable_oct,
            num_egreso_nota, consumo_enero, consumo_precio_unit, consumo_precio_total,
            row_highlight, yellow_cols, green_egreso, green_nota, cell_overrides
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          subP,
          nextOrden,
          secKey,
          prod.categoria_nombre,
          prod.id,
          numeroFila,
          ctaMayor,
          prod.codigo,
          prod.nombre,
          'UNIDAD',
          carrySaldoItems,
          carryPrecioReal,
          2,
          carrySaldoContable,
          0,
          0,
          2,
          carrySaldoItems,
          0,
          carrySaldoContable,
          carryPrecioReal,
          0,
          0,
          carrySaldoItems,
          carrySaldoContable,
          '',
          0,
          carryPrecioReal,
          0,
          '',
          '[]',
          0,
          0,
          '{}'
        );

        applyManualRowDeltaToSection(subP, secKey, {
          dSaldoContable: carrySaldoContable,
          dValorIngresos: 0,
          dTotalValorContable: carrySaldoContable,
          dValorEgresos: 0,
          dSaldoContableOct: carrySaldoContable,
          dConsumoTotal: 0,
        });

        db.prepare(
          'UPDATE reporte_mensual_periodos SET total_items = ?, actualizado_en = ? WHERE periodo = ?'
        ).run(subItems.length + 1, getEcuadorDateTimeSql(), subP);
      }

      db.prepare('UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?').run(
        getEcuadorDateTimeSql(),
        subP
      );
    }
  });

  syncExistingLiveMonthlyPeriods();
}

function adjustRowDeltaInStoredPeriod(
  periodo: string,
  productoId: number,
  deltaQty: number,
  deltaVal: number,
  fallbackUnitPrice: number,
  cascadePdf: boolean
): void {
  const row = db
    .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
    .get(periodo, productoId) as unknown as MonthlyItemRow | undefined;

  if (!row) {
    if (deltaQty > 0) {
      applyEntradaToMonthlyReports(productoId, deltaQty, fallbackUnitPrice, `${periodo}-01`);
    }
    return;
  }

  let carrySaldoItems = 0;
  let carryPrecioReal = round2(fallbackUnitPrice);
  let carrySaldoContable = 0;

  withTransaction(() => {
    const prevIng = Number(row.ingresos_oct) || 0;
    const prevValIng = Number(row.valor_total_ingresos) || 0;
    const newIngresosOct = Math.max(0, prevIng + deltaQty);
    const newValorIngresos =
      newIngresosOct === 0 ? 0 : Math.max(0, round2(prevValIng + deltaVal));
    const newPrecioIngreso =
      newIngresosOct === 0
        ? 0
        : prevIng === 0 && deltaQty > 0
          ? round4(fallbackUnitPrice)
          : round4(newValorIngresos / newIngresosOct);
    const precioIngDec =
      newIngresosOct === 0
        ? 2
        : detectPriceDecimals(newPrecioIngreso, row.precio_ingreso_decimales || 2);

    const newTotalExistencias = Math.max(0, (Number(row.saldo_sept) || 0) + newIngresosOct);
    const newTotalValorContable = round2((Number(row.saldo_contable) || 0) + newValorIngresos);
    const newPrecioReal =
      newTotalExistencias > 0
        ? round2(newTotalValorContable / newTotalExistencias)
        : round2(Number(row.precio_unitario) || fallbackUnitPrice);
    const egresosQty = Number(row.egresos_oct) || 0;
    const newValorEgresos = round2(egresosQty * newPrecioReal);
    const newSaldoItems = newTotalExistencias - egresosQty;
    const newSaldoContable = round2(newTotalValorContable - newValorEgresos);
    const overrides = parseOverrides(row.cell_overrides);
    delete overrides.precioReal;
    delete overrides.valorTotalEgresos;
    delete overrides.saldoContableOct;

    db.prepare(`
      UPDATE reporte_mensual_items SET
        ingresos_oct = ?,
        precio_ingreso = ?,
        precio_ingreso_decimales = ?,
        total_existencias = ?,
        valor_total_ingresos = ?,
        total_valor_contable = ?,
        precio_real = ?,
        valor_total_egresos = ?,
        saldo_items_oct = ?,
        saldo_contable_oct = ?,
        cell_overrides = ?
      WHERE id = ?
    `).run(
      newIngresosOct,
      newPrecioIngreso,
      precioIngDec,
      newTotalExistencias,
      newValorIngresos,
      newTotalValorContable,
      newPrecioReal,
      newValorEgresos,
      newSaldoItems,
      newSaldoContable,
      JSON.stringify(overrides),
      row.id
    );

    applyManualRowDeltaToSection(periodo, row.seccion_key, {
      dSaldoContable: 0,
      dValorIngresos: round2(newValorIngresos - prevValIng),
      dTotalValorContable: round2(newTotalValorContable - (Number(row.total_valor_contable) || 0)),
      dValorEgresos: round2(newValorEgresos - (Number(row.valor_total_egresos) || 0)),
      dSaldoContableOct: round2(newSaldoContable - (Number(row.saldo_contable_oct) || 0)),
      dConsumoTotal: 0,
    });

    db.prepare('UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?').run(
      getEcuadorDateTimeSql(),
      periodo
    );

    carrySaldoItems = newSaldoItems;
    carryPrecioReal = newPrecioReal;
    carrySaldoContable = newSaldoContable;

    if (cascadePdf) {
      const subsequentPdfPeriods = (
        db
          .prepare(
            `SELECT periodo
             FROM reporte_mensual_periodos
             WHERE periodo > ? AND LOWER(fuente_pdf) LIKE '%.pdf'
             ORDER BY periodo ASC`
          )
          .all(periodo) as { periodo: string }[]
      ).map((r) => r.periodo);

      for (const subP of subsequentPdfPeriods) {
        const subRow = db
          .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
          .get(subP, productoId) as unknown as MonthlyItemRow | undefined;
        if (!subRow) continue;

        const newSaldoSept = carrySaldoItems;
        const newPrecioUnit = carryPrecioReal;
        const newSaldoContableOpen = carrySaldoContable;
        const ingQty = Number(subRow.ingresos_oct) || 0;
        const valIng = Number(subRow.valor_total_ingresos) || 0;
        const newTotalExist = newSaldoSept + ingQty;
        const newTotalVal = round2(newSaldoContableOpen + valIng);
        const subPrecioReal =
          newTotalExist > 0 ? round2(newTotalVal / newTotalExist) : newPrecioUnit;
        const egrQty = Number(subRow.egresos_oct) || 0;
        const newValEgr = round2(egrQty * subPrecioReal);
        const newSaldoItemsEnd = newTotalExist - egrQty;
        const newSaldoContableEnd = round2(newTotalVal - newValEgr);
        const subOverrides = parseOverrides(subRow.cell_overrides);
        delete subOverrides.precioReal;
        delete subOverrides.valorTotalEgresos;
        delete subOverrides.saldoContableOct;

        db.prepare(`
          UPDATE reporte_mensual_items SET
            saldo_sept = ?,
            precio_unitario = ?,
            saldo_contable = ?,
            total_existencias = ?,
            total_valor_contable = ?,
            precio_real = ?,
            valor_total_egresos = ?,
            saldo_items_oct = ?,
            saldo_contable_oct = ?,
            cell_overrides = ?
          WHERE id = ?
        `).run(
          newSaldoSept,
          newPrecioUnit,
          newSaldoContableOpen,
          newTotalExist,
          newTotalVal,
          subPrecioReal,
          newValEgr,
          newSaldoItemsEnd,
          newSaldoContableEnd,
          JSON.stringify(subOverrides),
          subRow.id
        );

        applyManualRowDeltaToSection(subP, subRow.seccion_key, {
          dSaldoContable: round2(newSaldoContableOpen - (Number(subRow.saldo_contable) || 0)),
          dValorIngresos: 0,
          dTotalValorContable: round2(newTotalVal - (Number(subRow.total_valor_contable) || 0)),
          dValorEgresos: round2(newValEgr - (Number(subRow.valor_total_egresos) || 0)),
          dSaldoContableOct: round2(newSaldoContableEnd - (Number(subRow.saldo_contable_oct) || 0)),
          dConsumoTotal: 0,
        });

        db.prepare('UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?').run(
          getEcuadorDateTimeSql(),
          subP
        );

        carrySaldoItems = newSaldoItemsEnd;
        carryPrecioReal = subPrecioReal;
        carrySaldoContable = newSaldoContableEnd;
      }
    }
  });
}

export function updateEntradaInMonthlyReports(
  oldEntry: {
    productoId: number;
    cantidad: number;
    precioUnitario: number;
    fechaEntrada: string;
  },
  newEntry: {
    productoId: number;
    cantidad: number;
    precioUnitario: number;
    fechaEntrada: string;
  }
): void {
  const oldPeriodo = oldEntry.fechaEntrada.slice(0, 7);
  const newPeriodo = newEntry.fechaEntrada.slice(0, 7);
  const validOld = /^\d{4}-(0[1-9]|1[0-2])$/.test(oldPeriodo);
  const validNew = /^\d{4}-(0[1-9]|1[0-2])$/.test(newPeriodo);
  if (!validOld && !validNew) return;

  const isOfficial = (p: string) => {
    const meta = db
      .prepare('SELECT fuente_pdf FROM reporte_mensual_periodos WHERE periodo = ?')
      .get(p) as { fuente_pdf: string } | undefined;
    return Boolean(meta?.fuente_pdf && meta.fuente_pdf.toLowerCase().endsWith('.pdf'));
  };

  const oldIsPdf = validOld && isOfficial(oldPeriodo);
  const newIsPdf = validNew && isOfficial(newPeriodo);

  if (oldIsPdf && newIsPdf && oldPeriodo === newPeriodo && oldEntry.productoId === newEntry.productoId) {
    const deltaQty = newEntry.cantidad - oldEntry.cantidad;
    const deltaVal = round2(
      newEntry.cantidad * newEntry.precioUnitario - oldEntry.cantidad * oldEntry.precioUnitario
    );
    adjustRowDeltaInStoredPeriod(
      newPeriodo,
      newEntry.productoId,
      deltaQty,
      deltaVal,
      newEntry.precioUnitario,
      true
    );
    syncExistingLiveMonthlyPeriods();
    return;
  }

  if (validOld) {
    if (oldIsPdf) {
      adjustRowDeltaInStoredPeriod(
        oldPeriodo,
        oldEntry.productoId,
        -oldEntry.cantidad,
        -round2(oldEntry.cantidad * oldEntry.precioUnitario),
        oldEntry.precioUnitario,
        true
      );
    } else {
      const oldManual = db
        .prepare('SELECT cell_overrides FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
        .get(oldPeriodo, oldEntry.productoId) as { cell_overrides: string } | undefined;
      if (oldManual && parseOverrides(oldManual.cell_overrides).__manual === '1') {
        adjustRowDeltaInStoredPeriod(
          oldPeriodo,
          oldEntry.productoId,
          -oldEntry.cantidad,
          -round2(oldEntry.cantidad * oldEntry.precioUnitario),
          oldEntry.precioUnitario,
          false
        );
      }
    }
  }

  if (validNew) {
    if (newIsPdf) {
      adjustRowDeltaInStoredPeriod(
        newPeriodo,
        newEntry.productoId,
        newEntry.cantidad,
        round2(newEntry.cantidad * newEntry.precioUnitario),
        newEntry.precioUnitario,
        true
      );
    } else {
      ensureLiveMonthlyPeriodsUpTo(newPeriodo);
      const newManual = db
        .prepare('SELECT cell_overrides FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
        .get(newPeriodo, newEntry.productoId) as { cell_overrides: string } | undefined;
      if (newManual && parseOverrides(newManual.cell_overrides).__manual === '1') {
        adjustRowDeltaInStoredPeriod(
          newPeriodo,
          newEntry.productoId,
          newEntry.cantidad,
          round2(newEntry.cantidad * newEntry.precioUnitario),
          newEntry.precioUnitario,
          false
        );
      }
    }
  }

  syncExistingLiveMonthlyPeriods();
}

export function syncSalidaToMonthlyReports(
  fechaEfectiva: string,
  affectedProductoIds?: number[]
): void {
  const targetPeriodo = fechaEfectiva.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetPeriodo)) {
    return;
  }

  const storedMeta = db
    .prepare('SELECT fuente_pdf FROM reporte_mensual_periodos WHERE periodo = ?')
    .get(targetPeriodo) as { fuente_pdf: string } | undefined;

  if (storedMeta?.fuente_pdf?.toLowerCase().endsWith('.pdf')) {
    syncExistingLiveMonthlyPeriods();
    return;
  }

  ensureLiveMonthlyPeriodsUpTo(targetPeriodo);
  const livePeriods = (
    db
      .prepare(
        `SELECT periodo
         FROM reporte_mensual_periodos
         WHERE LOWER(fuente_pdf) NOT LIKE '%.pdf'
           AND periodo >= ?
         ORDER BY periodo ASC`
      )
      .all(targetPeriodo) as { periodo: string }[]
  ).map((r) => r.periodo);

  const affectedSet =
    affectedProductoIds && affectedProductoIds.length > 0 ? new Set(affectedProductoIds) : null;

  for (const p of livePeriods) {
    if (p === targetPeriodo && affectedSet) {
      const { salidasMap } = getMonthlyMovementsByPeriodo(p);
      withTransaction(() => {
        for (const pid of affectedSet) {
          const manualRow = db
            .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
            .get(p, pid) as unknown as MonthlyItemRow | undefined;
          if (!manualRow || parseOverrides(manualRow.cell_overrides).__manual !== '1') continue;

          const sal = salidasMap.get(pid);
          if (!sal) continue;

          const newEgresos = sal.qty;
          const newNotas = sal.notas;
          const totalEx = Number(manualRow.total_existencias) || 0;
          const totalVal = Number(manualRow.total_valor_contable) || 0;
          const precioReal = Number(manualRow.precio_real) || Number(manualRow.precio_unitario) || 0;
          const newValEgresos = round2(newEgresos * precioReal);
          const newSaldoItems = totalEx - newEgresos;
          const newSaldoCont = round2(totalVal - newValEgresos);
          const newConsumo = manualRow.consumo_enero === null ? null : newEgresos;
          const newConsumoUnit = manualRow.consumo_precio_unit === null ? null : precioReal;
          const newConsumoTotal =
            newConsumo !== null && newConsumoUnit !== null
              ? round2(newConsumo * newConsumoUnit)
              : manualRow.consumo_precio_total;

          db.prepare(`
            UPDATE reporte_mensual_items SET
              egresos_oct = ?,
              valor_total_egresos = ?,
              saldo_items_oct = ?,
              saldo_contable_oct = ?,
              num_egreso_nota = ?,
              consumo_enero = ?,
              consumo_precio_unit = ?,
              consumo_precio_total = ?,
              green_egreso = ?,
              green_nota = ?
            WHERE id = ?
          `).run(
            newEgresos,
            newValEgresos,
            newSaldoItems,
            newSaldoCont,
            newNotas,
            newConsumo,
            newConsumoUnit,
            newConsumoTotal,
            newEgresos > 0 ? 1 : 0,
            newNotas ? 1 : 0,
            manualRow.id
          );

          applyManualRowDeltaToSection(p, manualRow.seccion_key, {
            dSaldoContable: 0,
            dValorIngresos: 0,
            dTotalValorContable: 0,
            dValorEgresos: round2(newValEgresos - (Number(manualRow.valor_total_egresos) || 0)),
            dSaldoContableOct: round2(newSaldoCont - (Number(manualRow.saldo_contable_oct) || 0)),
            dConsumoTotal: round2((newConsumoTotal ?? 0) - (Number(manualRow.consumo_precio_total) || 0)),
          });

          db.prepare('UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?').run(
            getEcuadorDateTimeSql(),
            p
          );
        }
      });
    }
    refreshLivePeriodRowsInDb(p);
  }
}

const THIN_BLACK_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF000000' } },
  left: { style: 'thin', color: { argb: 'FF000000' } },
  bottom: { style: 'thin', color: { argb: 'FF000000' } },
  right: { style: 'thin', color: { argb: 'FF000000' } },
};

function buildHeaders(colHeaders: MonthlyColHeaders): { col: number; label: string; greenBg: boolean }[] {
  return [
    { col: 1, label: 'No.', greenBg: true },
    { col: 2, label: 'CTA.\nMAYOR', greenBg: true },
    { col: 3, label: 'CÓDIGO\nDE\nPRODUCTO', greenBg: true },
    { col: 4, label: 'DESCRIPCION', greenBg: true },
    { col: 5, label: 'UNIDAD', greenBg: true },
    { col: 6, label: colHeaders.saldoAnterior, greenBg: true },
    { col: 7, label: 'PRECIO\nUNITARIO', greenBg: true },
    { col: 8, label: 'SALDO\nCONTABLE', greenBg: true },
    { col: 9, label: colHeaders.ingresos, greenBg: true },
    { col: 10, label: 'PRECIO\nINGRESO', greenBg: true },
    { col: 11, label: 'TOTAL\nEXISTENCIAS', greenBg: true },
    { col: 12, label: 'VALOR TOTAL\nDE INGRESOS', greenBg: true },
    { col: 13, label: 'TOTAL VALOR\nCONTABLE', greenBg: true },
    { col: 14, label: 'PRECIO\nREAL', greenBg: true },
    { col: 15, label: colHeaders.egresos, greenBg: true },
    { col: 16, label: 'VALOR\nTOTAL DE\nEGRESOS', greenBg: true },
    { col: 17, label: colHeaders.saldoItemsFin, greenBg: true },
    { col: 18, label: colHeaders.saldoContableFin, greenBg: true },
    { col: 19, label: 'No.EGRESO DE BODEGA /\nUNIDADES EGRESADAS', greenBg: true },
    { col: 21, label: colHeaders.consumo, greenBg: false },
    { col: 22, label: 'PRECIO\nUNITARIO', greenBg: false },
    { col: 23, label: 'PRECIO\nTOTAL', greenBg: false },
  ];
}

const COLUMN_WIDTHS: number[] = [
  4.8,
  9.5,
  10.0,
  48.0,
  12.0,
  13.0,
  10.5,
  12.5,
  14.5,
  11.0,
  11.5,
  13.5,
  13.5,
  10.0,
  13.5,
  12.0,
  11.5,
  14.0,
  24.5,
  3.2,
  11.5,
  11.0,
  11.5,
];

function applyDataColumnsBorders(row: ExcelJS.Row) {
  for (let c = 1; c <= 19; c++) {
    row.getCell(c).border = THIN_BLACK_BORDER;
  }
  for (let c = 21; c <= 23; c++) {
    row.getCell(c).border = THIN_BLACK_BORDER;
  }
}

function sanitizeExcelSheetName(workbook: ExcelJS.Workbook, desiredName: string): string {
  const cleaned = desiredName
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31) || 'HOJA';
  if (!workbook.getWorksheet(cleaned)) return cleaned;
  for (let i = 2; i < 100; i++) {
    const suffix = ` (${i})`;
    const candidate = `${cleaned.slice(0, 31 - suffix.length)}${suffix}`;
    if (!workbook.getWorksheet(candidate)) return candidate;
  }
  return `${cleaned.slice(0, 26)}_${Date.now().toString().slice(-4)}`;
}

function formatShortMonthTab(periodo: string): string {
  const [yr, mo] = periodo.split('-');
  const mName = SPANISH_MONTHS_UPPER[Number(mo) - 1];
  const abbr = mName ? mName.slice(0, 3) : mo;
  return `${abbr} ${yr}`;
}

export function appendMonthlyReportSheetToWorkbook(
  workbook: ExcelJS.Workbook,
  payload: MonthlyReportPayload,
  sheetName: string,
  sharedLogoId?: number
): void {
  const colHeaders = payload.meta.col_headers ?? buildColHeadersForPeriodo(payload.meta.periodo);
  const headers = buildHeaders(colHeaders);
  const safeSheetName = sanitizeExcelSheetName(workbook, sheetName);

  const sheet = workbook.addWorksheet(safeSheetName, {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: {
        left: 0.25,
        right: 0.25,
        top: 0.35,
        bottom: 0.35,
        header: 0.2,
        footer: 0.2,
      },
    },
  });

  COLUMN_WIDTHS.forEach((w, idx) => {
    sheet.getColumn(idx + 1).width = w;
  });

  const titleLines = [
    payload.meta.titulo_linea_1,
    payload.meta.titulo_linea_2,
    payload.meta.titulo_linea_3,
  ];
  titleLines.forEach((line, idx) => {
    const rowIdx = idx + 1;
    const row = sheet.getRow(rowIdx);
    row.height = 16;
    sheet.mergeCells(rowIdx, 1, rowIdx, 18);
    const cell = row.getCell(1);
    cell.value = line;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF000000' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };

    for (let c = 1; c <= 18; c++) {
      row.getCell(c).border = {
        top: rowIdx === 1 ? { style: 'thin', color: { argb: 'FF000000' } } : undefined,
        bottom: rowIdx === 3 ? { style: 'thin', color: { argb: 'FF000000' } } : undefined,
        left: c === 1 ? { style: 'thin', color: { argb: 'FF000000' } } : undefined,
        right: c === 18 ? { style: 'thin', color: { argb: 'FF000000' } } : undefined,
      };
    }
  });

  const logoId =
    sharedLogoId !== undefined
      ? sharedLogoId
      : workbook.addImage({
          base64: CONTRALORIA_SEAL_PNG_DATA_URL.replace(/^data:image\/png;base64,/, ''),
          extension: 'png',
        });
  sheet.addImage(logoId, {
    tl: { col: 0.2, row: 0.15 },
    ext: { width: 42, height: 42 },
  });

  const headerRow = sheet.getRow(4);
  headerRow.height = 68;
  for (const h of headers) {
    const cell = headerRow.getCell(h.col);
    cell.value = h.label;
    cell.font = { name: 'Arial', size: 8, bold: true, color: { argb: 'FF000000' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BLACK_BORDER;
    if (h.greenBg) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFA9D08E' } };
    }
  }

  let currentRowIdx = 5;

  for (const sec of payload.secciones) {
    const secItems = payload.items.filter((it) => it.seccion_key === sec.seccion_key);

    const secRow = sheet.getRow(currentRowIdx);
    const isAdminControl = sec.seccion_key === 'CONTROL_ADMINISTRATIVO';
    secRow.height = isAdminControl ? 20 : 15;
    applyDataColumnsBorders(secRow);

    if (isAdminControl) {
      sheet.mergeCells(currentRowIdx, 1, currentRowIdx, 19);
      const secCell = secRow.getCell(1);
      secCell.value = sec.titulo_banner;
      secCell.font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FF000000' } };
      secCell.alignment = { horizontal: 'center', vertical: 'middle' };
    } else {
      sheet.mergeCells(currentRowIdx, 1, currentRowIdx, 4);
      const secCell = secRow.getCell(1);
      secCell.value = sec.titulo_banner;
      secCell.font = { name: 'Arial', size: 8, bold: true, color: { argb: 'FF000000' } };
      secCell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    currentRowIdx++;

    for (const item of secItems) {
      const row = sheet.getRow(currentRowIdx);
      const descLen = item.descripcion.length;
      row.height = descLen > 45 ? 25 : 15;
      applyDataColumnsBorders(row);

      const baseFont: Partial<ExcelJS.Font> = { name: 'Arial', size: 8, color: { argb: 'FF000000' } };
      const yellowCols = (() => {
        try {
          return JSON.parse(item.yellow_cols || '[]') as string[];
        } catch {
          return [];
        }
      })();
      const overrides = parseOverrides(item.cell_overrides);

      const noNum = Number(item.numero_fila);
      row.getCell(1).value = Number.isFinite(noNum) ? noNum : item.numero_fila;
      row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(1).numFmt = '0';

      row.getCell(2).value = item.cta_mayor;
      row.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };

      row.getCell(3).value = item.codigo_producto;
      row.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };

      row.getCell(4).value = item.descripcion;
      row.getCell(4).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };

      row.getCell(5).value = item.unidad;
      row.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' };

      row.getCell(6).value = item.saldo_sept;
      row.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(6).numFmt = '0';

      row.getCell(7).value = item.precio_unitario;
      row.getCell(7).alignment = { horizontal: 'right', vertical: 'middle' };
      row.getCell(7).numFmt =
        item.precio_unitario_decimales >= 4
          ? '0.0000'
          : item.precio_unitario_decimales === 3
            ? '0.000'
            : '0.00';

      row.getCell(8).value = item.saldo_contable;
      row.getCell(8).alignment = { horizontal: 'right', vertical: 'middle' };
      row.getCell(8).numFmt = '0.00';

      row.getCell(9).value = item.ingresos_oct;
      row.getCell(9).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(9).numFmt = '0';

      row.getCell(10).value = item.precio_ingreso;
      row.getCell(10).alignment = { horizontal: 'right', vertical: 'middle' };
      row.getCell(10).numFmt =
        item.precio_ingreso_decimales >= 4
          ? '0.0000'
          : item.precio_ingreso_decimales === 3
            ? '0.000'
            : '0.00';

      row.getCell(11).value = item.total_existencias;
      row.getCell(11).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(11).numFmt = '0';

      row.getCell(12).value = item.valor_total_ingresos;
      row.getCell(12).alignment = { horizontal: 'right', vertical: 'middle' };
      row.getCell(12).numFmt = '0.00';

      row.getCell(13).value = item.total_valor_contable;
      row.getCell(13).alignment = { horizontal: 'right', vertical: 'middle' };
      row.getCell(13).numFmt = '0.00';

      if (overrides.precioReal) {
        row.getCell(14).value = overrides.precioReal;
        row.getCell(14).alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        row.getCell(14).value = item.precio_real;
        row.getCell(14).alignment = { horizontal: 'right', vertical: 'middle' };
        row.getCell(14).numFmt = '0.00';
      }

      row.getCell(15).value = item.egresos_oct;
      row.getCell(15).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(15).numFmt = '0';

      if (overrides.valorTotalEgresos) {
        row.getCell(16).value = overrides.valorTotalEgresos;
        row.getCell(16).alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        row.getCell(16).value = item.valor_total_egresos;
        row.getCell(16).alignment = { horizontal: 'right', vertical: 'middle' };
        row.getCell(16).numFmt = '0.00';
      }

      row.getCell(17).value = item.saldo_items_oct;
      row.getCell(17).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(17).numFmt = '0';

      if (overrides.saldoContableOct) {
        row.getCell(18).value = overrides.saldoContableOct;
        row.getCell(18).alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        row.getCell(18).value = item.saldo_contable_oct;
        row.getCell(18).alignment = { horizontal: 'right', vertical: 'middle' };
        row.getCell(18).numFmt = '0.00';
      }

      row.getCell(19).value = item.num_egreso_nota || '';
      row.getCell(19).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };

      if (item.consumo_enero !== null) {
        row.getCell(21).value = item.consumo_enero;
        row.getCell(21).alignment = { horizontal: 'center', vertical: 'middle' };
        row.getCell(21).numFmt = '0';
      }
      if (overrides.consumoPrecioUnit) {
        row.getCell(22).value = overrides.consumoPrecioUnit;
        row.getCell(22).alignment = { horizontal: 'right', vertical: 'middle' };
      } else if (item.consumo_precio_unit !== null) {
        row.getCell(22).value = item.consumo_precio_unit;
        row.getCell(22).alignment = { horizontal: 'right', vertical: 'middle' };
        row.getCell(22).numFmt = '0.00';
      }
      if (overrides.consumoPrecioTotal) {
        row.getCell(23).value = overrides.consumoPrecioTotal;
        row.getCell(23).alignment = { horizontal: 'right', vertical: 'middle' };
      } else if (item.consumo_precio_total !== null) {
        row.getCell(23).value = item.consumo_precio_total;
        row.getCell(23).alignment = { horizontal: 'right', vertical: 'middle' };
        row.getCell(23).numFmt = '0.00';
      }

      for (let c = 1; c <= 23; c++) {
        if (c === 20) continue;
        row.getCell(c).font = baseFont;
      }

      if (item.row_highlight === '#ffff00' || item.row_highlight === '#92d050') {
        const fillArgb = item.row_highlight === '#92d050' ? 'FF92D050' : 'FFFFFF00';
        for (let c = 2; c <= 18; c++) {
          row.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
        }
      } else {
        if (yellowCols.includes('ctaMayor')) {
          row.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
        }
        if (yellowCols.includes('codigoProducto')) {
          row.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
        }
        if (yellowCols.includes('green:descripcion')) {
          row.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF92D050' } };
        } else if (yellowCols.includes('descripcion')) {
          row.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
        }
        if (yellowCols.includes('saldoSept')) {
          row.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
        }
      }

      if (item.green_egreso === 1) {
        row.getCell(15).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF92D050' } };
      }
      if (item.green_nota === 1) {
        row.getCell(19).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF92D050' } };
      }

      currentRowIdx++;
    }

    if (sec.tiene_total === 1) {
      const totalRow = sheet.getRow(currentRowIdx);
      totalRow.height = 16;
      applyDataColumnsBorders(totalRow);

      const boldFont: Partial<ExcelJS.Font> = { name: 'Arial', size: 8, bold: true, color: { argb: 'FF000000' } };
      const mergeEndCol = sec.total_merge_cols === 'A:F' ? 6 : 7;
      sheet.mergeCells(currentRowIdx, 1, currentRowIdx, mergeEndCol);
      const totalLabelCell = totalRow.getCell(1);
      totalLabelCell.value = 'TOTAL';
      totalLabelCell.font = boldFont;
      totalLabelCell.alignment = { horizontal: 'right', vertical: 'middle' };

      const secOverrides = parseOverrides(sec.cell_overrides);
      const totalCols: [number, number | null, string][] = [
        [8, sec.total_saldo_contable, 'saldoContable'],
        [12, sec.total_valor_ingresos, 'valorTotalIngresos'],
        [13, sec.total_valor_contable, 'totalValorContable'],
        [16, sec.total_valor_egresos, 'valorTotalEgresos'],
        [18, sec.total_saldo_contable_oct, 'saldoContableOct'],
        [23, sec.total_consumo_precio_total, 'consumoPrecioTotal'],
      ];
      for (const [colIdx, val, ovKey] of totalCols) {
        const cell = totalRow.getCell(colIdx);
        if (secOverrides[ovKey]) {
          cell.value = secOverrides[ovKey];
          cell.font = boldFont;
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else if (val !== null) {
          cell.value = val;
          cell.font = boldFont;
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
          cell.numFmt = '0.00';
        }
      }
      currentRowIdx++;
    }

    if (sec.tiene_barra_naranja === 1) {
      const barRow = sheet.getRow(currentRowIdx);
      barRow.height = 14;
      for (let c = 1; c <= 19; c++) {
        const cell = barRow.getCell(c);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC000' } };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FF000000' } },
          bottom: { style: 'thin', color: { argb: 'FF000000' } },
          left: c === 1 ? { style: 'thin', color: { argb: 'FF000000' } } : undefined,
          right: c === 19 ? { style: 'thin', color: { argb: 'FF000000' } } : undefined,
        };
      }
      currentRowIdx++;
    }
  }
}

export async function generateMonthlyReportExcelBuffer(periodo = '2026-10'): Promise<Buffer> {
  const payload = getMonthlyReportFromDb(periodo);
  if (!payload) {
    throw new Error(`No existe información registrada para el período ${periodo}.`);
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Contraloría General del Estado';
  workbook.created = new Date();

  const sealBase64 = CONTRALORIA_SEAL_PNG_DATA_URL.replace(/^data:image\/png;base64,/, '');
  const logoId = workbook.addImage({
    base64: sealBase64,
    extension: 'png',
  });

  appendMonthlyReportSheetToWorkbook(workbook, payload, 'EXISTENCIAS', logoId);

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export interface MonthlyItemUpdateInput {
  cta_mayor?: string;
  codigo_producto?: string;
  descripcion?: string;
  unidad?: string;
  saldo_sept?: number;
  precio_unitario?: number;
  ingresos_oct?: number;
  precio_ingreso?: number;
  egresos_oct?: number;
  num_egreso_nota?: string;
  consumo_enero?: number | null;
  consumo_precio_unit?: number | null;
}

function materializeDynamicPeriodToDb(payload: MonthlyReportPayload, sourceTag: string): void {
  const existing = db
    .prepare('SELECT periodo FROM reporte_mensual_periodos WHERE periodo = ?')
    .get(payload.meta.periodo) as { periodo: string } | undefined;
  if (existing) return;

  const colHeaders = payload.meta.col_headers ?? buildColHeadersForPeriodo(payload.meta.periodo);
  db.prepare(`
    INSERT INTO reporte_mensual_periodos (
      periodo, titulo_linea_1, titulo_linea_2, titulo_linea_3, fuente_pdf, total_items, col_headers_json, actualizado_en
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    payload.meta.periodo,
    payload.meta.titulo_linea_1,
    payload.meta.titulo_linea_2,
    payload.meta.titulo_linea_3,
    sourceTag,
    payload.items.length,
    JSON.stringify(colHeaders),
    getEcuadorDateTimeSql()
  );

  const insertSec = db.prepare(`
    INSERT INTO reporte_mensual_secciones (
      periodo, orden, seccion_key, categoria_nombre, titulo_banner,
      tiene_total, total_merge_cols, tiene_barra_naranja,
      total_saldo_contable, total_valor_ingresos, total_valor_contable,
      total_valor_egresos, total_saldo_contable_oct, total_consumo_precio_total,
      cell_overrides
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const sec of payload.secciones) {
    insertSec.run(
      payload.meta.periodo,
      sec.orden,
      sec.seccion_key,
      sec.categoria_nombre,
      sec.titulo_banner,
      sec.tiene_total,
      sec.total_merge_cols,
      sec.tiene_barra_naranja,
      sec.total_saldo_contable,
      sec.total_valor_ingresos,
      sec.total_valor_contable,
      sec.total_valor_egresos,
      sec.total_saldo_contable_oct,
      sec.total_consumo_precio_total,
      sec.cell_overrides ?? '{}'
    );
  }

  const insertItem = db.prepare(`
    INSERT INTO reporte_mensual_items (
      periodo, orden, seccion_key, categoria_nombre, producto_id,
      numero_fila, cta_mayor, codigo_producto, descripcion, unidad,
      saldo_sept, precio_unitario, precio_unitario_decimales, saldo_contable,
      ingresos_oct, precio_ingreso, precio_ingreso_decimales,
      total_existencias, valor_total_ingresos, total_valor_contable, precio_real,
      egresos_oct, valor_total_egresos, saldo_items_oct, saldo_contable_oct,
      num_egreso_nota, consumo_enero, consumo_precio_unit, consumo_precio_total,
      row_highlight, yellow_cols, green_egreso, green_nota, cell_overrides
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const it of payload.items) {
    insertItem.run(
      payload.meta.periodo,
      it.orden,
      it.seccion_key,
      it.categoria_nombre,
      it.producto_id,
      it.numero_fila,
      it.cta_mayor,
      it.codigo_producto,
      it.descripcion,
      it.unidad,
      it.saldo_sept,
      it.precio_unitario,
      it.precio_unitario_decimales,
      it.saldo_contable,
      it.ingresos_oct,
      it.precio_ingreso,
      it.precio_ingreso_decimales,
      it.total_existencias,
      it.valor_total_ingresos,
      it.total_valor_contable,
      it.precio_real,
      it.egresos_oct,
      it.valor_total_egresos,
      it.saldo_items_oct,
      it.saldo_contable_oct,
      it.num_egreso_nota,
      it.consumo_enero,
      it.consumo_precio_unit,
      it.consumo_precio_total,
      it.row_highlight,
      it.yellow_cols,
      it.green_egreso,
      it.green_nota,
      it.cell_overrides ?? '{}'
    );
  }
}

export function updateMonthlyReportItemInDb(
  periodo: string,
  orden: number,
  updates: MonthlyItemUpdateInput
): { payload: MonthlyReportPayload; updatedItem: MonthlyItemRow; cascadedPeriods: string[] } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) {
    throw new Error('Período inválido (formato esperado YYYY-MM).');
  }
  if (!Number.isInteger(orden) || orden <= 0) {
    throw new Error('Orden de ítem inválido.');
  }

  const [yStr, mStr] = periodo.split('-');
  const yr = Number(yStr);
  const mo = Number(mStr);
  const prev = getPreviousMonth(yr, mo);
  const prevPeriodo = `${prev.year}-${String(prev.month).padStart(2, '0')}`;
  const cascadedPeriods: string[] = [];

  withTransaction(() => {
    const storedMeta = db
      .prepare('SELECT * FROM reporte_mensual_periodos WHERE periodo = ?')
      .get(periodo) as MonthlyPeriodMetaRow | undefined;

    if (!storedMeta) {
      const dynamicPayload = getMonthlyReportFromDb(periodo);
      if (!dynamicPayload) {
        throw new Error(`No existe información base para el período ${periodo}.`);
      }
      materializeDynamicPeriodToDb(
        dynamicPayload,
        `Creado desde ${prevPeriodo} (editado manualmente)`
      );
    }

    let existing = db
      .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND orden = ?')
      .get(periodo, orden) as unknown as MonthlyItemRow | undefined;

    if (!existing && storedMeta && !storedMeta.fuente_pdf.toLowerCase().endsWith('.pdf')) {
      const livePayload = getMonthlyReportFromDb(periodo);
      const missingItem = livePayload?.items.find((it) => it.orden === orden);
      if (missingItem) {
        db.prepare(`
          INSERT INTO reporte_mensual_items (
            periodo, orden, seccion_key, categoria_nombre, producto_id,
            numero_fila, cta_mayor, codigo_producto, descripcion, unidad,
            saldo_sept, precio_unitario, precio_unitario_decimales, saldo_contable,
            ingresos_oct, precio_ingreso, precio_ingreso_decimales,
            total_existencias, valor_total_ingresos, total_valor_contable, precio_real,
            egresos_oct, valor_total_egresos, saldo_items_oct, saldo_contable_oct,
            num_egreso_nota, consumo_enero, consumo_precio_unit, consumo_precio_total,
            row_highlight, yellow_cols, green_egreso, green_nota, cell_overrides
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          periodo,
          missingItem.orden,
          missingItem.seccion_key,
          missingItem.categoria_nombre,
          missingItem.producto_id,
          missingItem.numero_fila,
          missingItem.cta_mayor,
          missingItem.codigo_producto,
          missingItem.descripcion,
          missingItem.unidad,
          missingItem.saldo_sept,
          missingItem.precio_unitario,
          missingItem.precio_unitario_decimales,
          missingItem.saldo_contable,
          missingItem.ingresos_oct,
          missingItem.precio_ingreso,
          missingItem.precio_ingreso_decimales,
          missingItem.total_existencias,
          missingItem.valor_total_ingresos,
          missingItem.total_valor_contable,
          missingItem.precio_real,
          missingItem.egresos_oct,
          missingItem.valor_total_egresos,
          missingItem.saldo_items_oct,
          missingItem.saldo_contable_oct,
          missingItem.num_egreso_nota,
          missingItem.consumo_enero,
          missingItem.consumo_precio_unit,
          missingItem.consumo_precio_total,
          missingItem.row_highlight,
          missingItem.yellow_cols,
          missingItem.green_egreso,
          missingItem.green_nota,
          missingItem.cell_overrides ?? '{}'
        );
        existing = db
          .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND orden = ?')
          .get(periodo, orden) as unknown as MonthlyItemRow | undefined;
      }
    }

    if (!existing) {
      throw new Error(`No se encontró el ítem #${orden} en el período ${periodo}.`);
    }

    const ctaMayor =
      typeof updates.cta_mayor === 'string' && updates.cta_mayor.trim()
        ? updates.cta_mayor.trim()
        : existing.cta_mayor;
    const codigoProducto =
      typeof updates.codigo_producto === 'string' && updates.codigo_producto.trim()
        ? updates.codigo_producto.trim()
        : existing.codigo_producto;
    const descripcion =
      typeof updates.descripcion === 'string' && updates.descripcion.trim()
        ? updates.descripcion.trim()
        : existing.descripcion;
    const unidad =
      typeof updates.unidad === 'string' && updates.unidad.trim()
        ? updates.unidad.trim()
        : existing.unidad;

    const ctaChanged = ctaMayor !== existing.cta_mayor;
    const codeChanged = codigoProducto !== existing.codigo_producto;
    const descChanged = descripcion !== existing.descripcion;
    const unidadChanged = unidad !== existing.unidad;

    const saldoSept =
      typeof updates.saldo_sept === 'number' && Number.isFinite(updates.saldo_sept) && updates.saldo_sept >= 0
        ? Math.round(updates.saldo_sept)
        : existing.saldo_sept;
    const precioUnitario =
      typeof updates.precio_unitario === 'number' &&
      Number.isFinite(updates.precio_unitario) &&
      updates.precio_unitario >= 0
        ? updates.precio_unitario
        : existing.precio_unitario;
    const ingresosOct =
      typeof updates.ingresos_oct === 'number' && Number.isFinite(updates.ingresos_oct) && updates.ingresos_oct >= 0
        ? Math.round(updates.ingresos_oct)
        : existing.ingresos_oct;
    const precioIngreso =
      typeof updates.precio_ingreso === 'number' &&
      Number.isFinite(updates.precio_ingreso) &&
      updates.precio_ingreso >= 0
        ? updates.precio_ingreso
        : existing.precio_ingreso;
    const egresosOct =
      typeof updates.egresos_oct === 'number' && Number.isFinite(updates.egresos_oct) && updates.egresos_oct >= 0
        ? Math.round(updates.egresos_oct)
        : existing.egresos_oct;
    const numEgresoNota =
      typeof updates.num_egreso_nota === 'string'
        ? updates.num_egreso_nota.trim()
        : existing.num_egreso_nota;

    const totalExistencias = saldoSept + ingresosOct;
    if (egresosOct > totalExistencias) {
      throw new Error(
        `Los egresos (${egresosOct}) no pueden superar el total de existencias (${totalExistencias}).`
      );
    }

    const saldoContable = round2(saldoSept * precioUnitario);
    const valorTotalIngresos = round2(ingresosOct * precioIngreso);
    const totalValorContable = round2(saldoContable + valorTotalIngresos);
    const precioReal =
      totalExistencias > 0
        ? round2(totalValorContable / totalExistencias)
        : precioIngreso > 0
          ? round2(precioIngreso)
          : round2(precioUnitario);
    const valorTotalEgresos = round2(egresosOct * precioReal);
    const saldoItemsOct = totalExistencias - egresosOct;
    const saldoContableOct = round2(totalValorContable - valorTotalEgresos);

    const consumoEnero =
      updates.consumo_enero !== undefined
        ? updates.consumo_enero === null
          ? null
          : Math.max(0, Math.round(updates.consumo_enero))
        : existing.consumo_enero === null
          ? null
          : egresosOct !== existing.egresos_oct
            ? egresosOct
            : existing.consumo_enero;

    const consumoPrecioUnit =
      updates.consumo_precio_unit !== undefined
        ? updates.consumo_precio_unit === null
          ? null
          : round2(Math.max(0, updates.consumo_precio_unit))
        : existing.consumo_precio_unit === null
          ? null
          : precioReal > 0
            ? precioReal
            : existing.consumo_precio_unit;

    const consumoPrecioTotal =
      consumoEnero !== null && consumoPrecioUnit !== null
        ? round2(consumoEnero * consumoPrecioUnit)
        : existing.consumo_precio_total;

    const greenEgreso = egresosOct > 0 ? 1 : 0;
    const greenNota = numEgresoNota ? 1 : 0;

    const prevOverrides = parseOverrides(existing.cell_overrides);
    delete prevOverrides.precioReal;
    delete prevOverrides.valorTotalEgresos;
    delete prevOverrides.saldoContableOct;
    delete prevOverrides.consumoPrecioUnit;
    delete prevOverrides.consumoPrecioTotal;
    prevOverrides.__manual = '1';

    const precioUnitDec = detectPriceDecimals(precioUnitario, existing.precio_unitario_decimales || 2);
    const precioIngDec = detectPriceDecimals(precioIngreso, existing.precio_ingreso_decimales || 2);

    db.prepare(`
      UPDATE reporte_mensual_items SET
        cta_mayor = ?,
        codigo_producto = ?,
        descripcion = ?,
        unidad = ?,
        saldo_sept = ?,
        precio_unitario = ?,
        precio_unitario_decimales = ?,
        saldo_contable = ?,
        ingresos_oct = ?,
        precio_ingreso = ?,
        precio_ingreso_decimales = ?,
        total_existencias = ?,
        valor_total_ingresos = ?,
        total_valor_contable = ?,
        precio_real = ?,
        egresos_oct = ?,
        valor_total_egresos = ?,
        saldo_items_oct = ?,
        saldo_contable_oct = ?,
        num_egreso_nota = ?,
        consumo_enero = ?,
        consumo_precio_unit = ?,
        consumo_precio_total = ?,
        green_egreso = ?,
        green_nota = ?,
        cell_overrides = ?
      WHERE periodo = ? AND orden = ?
    `).run(
      ctaMayor,
      codigoProducto,
      descripcion,
      unidad,
      saldoSept,
      precioUnitario,
      precioUnitDec,
      saldoContable,
      ingresosOct,
      precioIngreso,
      precioIngDec,
      totalExistencias,
      valorTotalIngresos,
      totalValorContable,
      precioReal,
      egresosOct,
      valorTotalEgresos,
      saldoItemsOct,
      saldoContableOct,
      numEgresoNota,
      consumoEnero,
      consumoPrecioUnit,
      consumoPrecioTotal,
      greenEgreso,
      greenNota,
      JSON.stringify(prevOverrides),
      periodo,
      orden
    );

    applyManualRowDeltaToSection(periodo, existing.seccion_key, {
      dSaldoContable: round2(saldoContable - (existing.saldo_contable || 0)),
      dValorIngresos: round2(valorTotalIngresos - (existing.valor_total_ingresos || 0)),
      dTotalValorContable: round2(totalValorContable - (existing.total_valor_contable || 0)),
      dValorEgresos: round2(valorTotalEgresos - (existing.valor_total_egresos || 0)),
      dSaldoContableOct: round2(saldoContableOct - (existing.saldo_contable_oct || 0)),
      dConsumoTotal: round2((consumoPrecioTotal ?? 0) - (existing.consumo_precio_total ?? 0)),
    });

    const ecuadorNow = getEcuadorDateTimeSql();
    db.prepare('UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?').run(
      ecuadorNow,
      periodo
    );

    // Cascade forward automatically through all subsequent stored months so every month balances cleanly
    let carrySaldoItems = saldoItemsOct;
    let carryPrecioReal =
      precioReal > 0
        ? precioReal
        : precioUnitario > 0
          ? precioUnitario
          : saldoItemsOct > 0
            ? round2(saldoContableOct / saldoItemsOct)
            : 0;
    let carrySaldoContable = saldoItemsOct > 0 ? saldoContableOct : 0;
    let finalPeriodo = periodo;
    let finalSaldoItems = saldoItemsOct;

    const subsequentPeriods = (
      db
        .prepare('SELECT periodo FROM reporte_mensual_periodos WHERE periodo > ? ORDER BY periodo ASC')
        .all(periodo) as { periodo: string }[]
    ).map((r) => r.periodo);

    const updateSubStmt = db.prepare(`
      UPDATE reporte_mensual_items SET
        cta_mayor = ?,
        codigo_producto = ?,
        descripcion = ?,
        unidad = ?,
        saldo_sept = ?,
        precio_unitario = ?,
        precio_unitario_decimales = ?,
        saldo_contable = ?,
        total_existencias = ?,
        total_valor_contable = ?,
        precio_real = ?,
        valor_total_egresos = ?,
        saldo_items_oct = ?,
        saldo_contable_oct = ?,
        consumo_precio_unit = ?,
        consumo_precio_total = ?,
        cell_overrides = ?
      WHERE id = ?
    `);

    for (const subP of subsequentPeriods) {
      const subRow = (
        existing.producto_id
          ? db
              .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND producto_id = ?')
              .get(subP, existing.producto_id)
          : db
              .prepare('SELECT * FROM reporte_mensual_items WHERE periodo = ? AND orden = ?')
              .get(subP, orden)
      ) as unknown as MonthlyItemRow | undefined;

      if (!subRow) continue;

      const subCta = ctaChanged ? ctaMayor : subRow.cta_mayor;
      const subCodigo = codeChanged ? codigoProducto : subRow.codigo_producto;
      const subDesc = descChanged ? descripcion : subRow.descripcion;
      const subUnidad = unidadChanged ? unidad : subRow.unidad;

      const newSubSaldoSept = carrySaldoItems;
      const newSubPrecioUnit = carryPrecioReal;
      const newSubPrecioUnitDec = detectPriceDecimals(newSubPrecioUnit, subRow.precio_unitario_decimales || 2);
      const newSubSaldoContable = carrySaldoContable;

      const subIngQty = Number(subRow.ingresos_oct) || 0;
      const subValIng = Number(subRow.valor_total_ingresos) || 0;
      const newSubTotalExist = newSubSaldoSept + subIngQty;
      const newSubTotalVal = round2(newSubSaldoContable + subValIng);
      const newSubPrecioReal =
        newSubTotalExist > 0
          ? round2(newSubTotalVal / newSubTotalExist)
          : newSubPrecioUnit > 0
            ? newSubPrecioUnit
            : Number(subRow.precio_real) || 0;
      const subEgrQty = Number(subRow.egresos_oct) || 0;
      const newSubValEgr = round2(subEgrQty * newSubPrecioReal);
      const newSubSaldoItemsEnd = newSubTotalExist - subEgrQty;
      const newSubSaldoContableEnd = round2(newSubTotalVal - newSubValEgr);

      const newSubConsumoUnit =
        subRow.consumo_precio_unit === null ? null : newSubPrecioReal;
      const newSubConsumoTotal =
        subRow.consumo_enero !== null && newSubConsumoUnit !== null
          ? round2(subRow.consumo_enero * newSubConsumoUnit)
          : subRow.consumo_precio_total;

      const subOverrides = parseOverrides(subRow.cell_overrides);
      delete subOverrides.precioReal;
      delete subOverrides.valorTotalEgresos;
      delete subOverrides.saldoContableOct;
      delete subOverrides.consumoPrecioUnit;
      delete subOverrides.consumoPrecioTotal;

      updateSubStmt.run(
        subCta,
        subCodigo,
        subDesc,
        subUnidad,
        newSubSaldoSept,
        newSubPrecioUnit,
        newSubPrecioUnitDec,
        newSubSaldoContable,
        newSubTotalExist,
        newSubTotalVal,
        newSubPrecioReal,
        newSubValEgr,
        newSubSaldoItemsEnd,
        newSubSaldoContableEnd,
        newSubConsumoUnit,
        newSubConsumoTotal,
        JSON.stringify(subOverrides),
        subRow.id
      );

      applyManualRowDeltaToSection(subP, subRow.seccion_key, {
        dSaldoContable: round2(newSubSaldoContable - (Number(subRow.saldo_contable) || 0)),
        dValorIngresos: 0,
        dTotalValorContable: round2(newSubTotalVal - (Number(subRow.total_valor_contable) || 0)),
        dValorEgresos: round2(newSubValEgr - (Number(subRow.valor_total_egresos) || 0)),
        dSaldoContableOct: round2(newSubSaldoContableEnd - (Number(subRow.saldo_contable_oct) || 0)),
        dConsumoTotal: round2((newSubConsumoTotal ?? 0) - (Number(subRow.consumo_precio_total) || 0)),
      });

      db.prepare('UPDATE reporte_mensual_periodos SET actualizado_en = ? WHERE periodo = ?').run(
        ecuadorNow,
        subP
      );

      cascadedPeriods.push(subP);
      carrySaldoItems = newSubSaldoItemsEnd;
      carryPrecioReal =
        newSubPrecioReal > 0
          ? newSubPrecioReal
          : newSubPrecioUnit > 0
            ? newSubPrecioUnit
            : newSubSaldoItemsEnd > 0
              ? round2(newSubSaldoContableEnd / newSubSaldoItemsEnd)
              : 0;
      carrySaldoContable = newSubSaldoItemsEnd > 0 ? newSubSaldoContableEnd : 0;
      finalPeriodo = subP;
      finalSaldoItems = newSubSaldoItemsEnd;
    }

    // Reconcile productos.stock_actual (and optional nombre/precio) from the final stored period + post-period movements
    if (existing.producto_id) {
      const [fyStr, fmStr] = finalPeriodo.split('-');
      const fLastDay = String(getDaysInMonth(Number(fyStr), Number(fmStr))).padStart(2, '0');
      const finalEnd = `${finalPeriodo}-${fLastDay}`;
      const inAfter = (
        db
          .prepare('SELECT COALESCE(SUM(cantidad), 0) AS qty FROM entradas WHERE producto_id = ? AND fecha_entrada > ?')
          .get(existing.producto_id, finalEnd) as { qty: number }
      ).qty;
      const outAfter = (
        db
          .prepare(
            "SELECT COALESCE(SUM(cantidad), 0) AS qty FROM salidas WHERE producto_id = ? AND COALESCE(NULLIF(TRIM(fecha_solicitud), ''), fecha_salida) > ?"
          )
          .get(existing.producto_id, finalEnd) as { qty: number }
      ).qty;
      const netStock = Math.max(0, finalSaldoItems + inAfter - outAfter);
      db.prepare('UPDATE productos SET stock_actual = ?, actualizado_en = ? WHERE id = ?').run(
        netStock,
        ecuadorNow,
        existing.producto_id
      );

      if (descChanged) {
        const dupName = db
          .prepare('SELECT id FROM productos WHERE LOWER(nombre) = LOWER(?) AND id != ?')
          .get(descripcion, existing.producto_id);
        if (!dupName) {
          db.prepare('UPDATE productos SET nombre = ?, actualizado_en = ? WHERE id = ?').run(
            descripcion,
            ecuadorNow,
            existing.producto_id
          );
        }
      }
      if (updates.precio_unitario !== undefined || updates.precio_ingreso !== undefined) {
        if (carryPrecioReal >= 0) {
          db.prepare('UPDATE productos SET precio = ?, actualizado_en = ? WHERE id = ?').run(
            carryPrecioReal,
            ecuadorNow,
            existing.producto_id
          );
        }
      }
    }

  });

  const payload = getMonthlyReportFromDb(periodo);
  if (!payload) {
    throw new Error('No se pudo recargar el reporte mensual actualizado.');
  }
  const updatedItem = payload.items.find((it) => it.orden === orden);
  if (!updatedItem) {
    throw new Error('No se encontró el ítem actualizado.');
  }
  return { payload, updatedItem, cascadedPeriods };
}

export interface MonthlySummaryMonthMeta {
  periodo: string;
  label: string;
  mesNombre: string;
  esOficial: boolean;
}

export interface MonthlySummaryCellValues {
  ingresos: number;
  egresos: number;
  saldo: number;
}

export interface MonthlySummaryRow {
  orden: number;
  seccion_key: string;
  categoria_nombre: string;
  producto_id: number | null;
  codigo_producto: string;
  descripcion: string;
  unidad: string;
  saldo_anterior_anio: number;
  yellow_desc: boolean;
  yellow_code: boolean;
  meses: Record<string, MonthlySummaryCellValues>;
}

export interface MonthlySummarySectionGroup {
  seccion_key: string;
  titulo_banner: string;
  rows: MonthlySummaryRow[];
}

export interface MonthlySummaryPayload {
  anio: string;
  prevAnio: string;
  titulo: string;
  meses: MonthlySummaryMonthMeta[];
  secciones: MonthlySummarySectionGroup[];
  rows: MonthlySummaryRow[];
  totales: {
    saldo_anterior_anio: number;
    por_mes: Record<string, MonthlySummaryCellValues>;
  };
}

function indexItemsByCatalog(items: MonthlyItemRow[]): {
  byProdId: Map<number, MonthlyItemRow>;
  byComposite: Map<string, MonthlyItemRow>;
} {
  const byProdId = new Map<number, MonthlyItemRow>();
  const byComposite = new Map<string, MonthlyItemRow>();
  for (const it of items) {
    if (it.producto_id) {
      byProdId.set(it.producto_id, it);
    }
    const key = `${it.seccion_key}::${it.codigo_producto.trim().toUpperCase()}::${it.descripcion.trim().toUpperCase()}`;
    byComposite.set(key, it);
  }
  return { byProdId, byComposite };
}

function findMatchedItem(
  idx: { byProdId: Map<number, MonthlyItemRow>; byComposite: Map<string, MonthlyItemRow> },
  ref: MonthlyItemRow
): MonthlyItemRow | undefined {
  if (ref.producto_id && idx.byProdId.has(ref.producto_id)) {
    return idx.byProdId.get(ref.producto_id);
  }
  const key = `${ref.seccion_key}::${ref.codigo_producto.trim().toUpperCase()}::${ref.descripcion.trim().toUpperCase()}`;
  return idx.byComposite.get(key);
}

export function getMonthlySummaryConsolidadoFromDb(anio = '2026'): MonthlySummaryPayload {
  const safeYear = /^\d{4}$/.test(anio) ? anio : '2026';
  const prevAnio = String(Number(safeYear) - 1);

  const hasDecInDb = Boolean(
    db
      .prepare('SELECT periodo FROM reporte_mensual_periodos WHERE periodo = ?')
      .get(`${safeYear}-12`)
  );
  const monthNums =
    safeYear === '2026' && !hasDecInDb
      ? ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11']
      : ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];

  const mesesMeta: MonthlySummaryMonthMeta[] = monthNums.map((m) => {
    const periodo = `${safeYear}-${m}`;
    const mesNombre = SPANISH_MONTHS_UPPER[Number(m) - 1] ?? m;
    return {
      periodo,
      label: `${mesNombre} ${safeYear}`,
      mesNombre,
      esOficial: false,
    };
  });

  const prevYearClosePayload = getMonthlyReportFromDb(`${prevAnio}-12`);
  const prevYearIdx = indexItemsByCatalog(prevYearClosePayload?.items ?? []);

  const monthPayloads = new Map<string, MonthlyReportPayload>();
  const monthIdxMap = new Map<
    string,
    { byProdId: Map<number, MonthlyItemRow>; byComposite: Map<string, MonthlyItemRow> }
  >();

  for (const mMeta of mesesMeta) {
    const p = getMonthlyReportFromDb(mMeta.periodo);
    if (p) {
      mMeta.esOficial = Boolean(p.meta.es_respaldo_oficial);
      monthPayloads.set(mMeta.periodo, p);
      monthIdxMap.set(mMeta.periodo, indexItemsByCatalog(p.items));
    }
  }

  // Canonical catalog comes from the latest month in the range (so all 60+ items including Papel Higiénico and any new items are included)
  const canonicalPayload =
    monthPayloads.get(mesesMeta[mesesMeta.length - 1].periodo) ??
    getMonthlyReportFromDb(`${safeYear}-10`) ??
    prevYearClosePayload;

  if (!canonicalPayload) {
    throw new Error(`No existen datos de inventario para construir el resumen del año ${safeYear}.`);
  }

  const summaryRows: MonthlySummaryRow[] = [];
  const totalPorMes: Record<string, MonthlySummaryCellValues> = {};
  for (const mMeta of mesesMeta) {
    totalPorMes[mMeta.periodo] = { ingresos: 0, egresos: 0, saldo: 0 };
  }
  let totalSaldoPrevAnio = 0;

  for (const refItem of canonicalPayload.items) {
    const prevMatched = findMatchedItem(prevYearIdx, refItem);
    const saldoPrev = prevMatched ? Number(prevMatched.saldo_items_oct) || 0 : 0;
    totalSaldoPrevAnio += saldoPrev;

    const mesesCells: Record<string, MonthlySummaryCellValues> = {};
    for (const mMeta of mesesMeta) {
      const mIdx = monthIdxMap.get(mMeta.periodo);
      const matched = mIdx ? findMatchedItem(mIdx, refItem) : undefined;
      const cell: MonthlySummaryCellValues = {
        ingresos: matched ? Number(matched.ingresos_oct) || 0 : 0,
        egresos: matched ? Number(matched.egresos_oct) || 0 : 0,
        saldo: matched ? Number(matched.saldo_items_oct) || 0 : 0,
      };
      mesesCells[mMeta.periodo] = cell;
      totalPorMes[mMeta.periodo].ingresos += cell.ingresos;
      totalPorMes[mMeta.periodo].egresos += cell.egresos;
      totalPorMes[mMeta.periodo].saldo += cell.saldo;
    }

    let yellowCols: string[] = [];
    try {
      yellowCols = JSON.parse(refItem.yellow_cols || '[]') as string[];
    } catch {
      yellowCols = [];
    }

    summaryRows.push({
      orden: refItem.orden,
      seccion_key: refItem.seccion_key,
      categoria_nombre: refItem.categoria_nombre,
      producto_id: refItem.producto_id,
      codigo_producto: refItem.codigo_producto,
      descripcion: refItem.descripcion,
      unidad: refItem.unidad,
      saldo_anterior_anio: saldoPrev,
      yellow_desc:
        refItem.seccion_key === 'OFICINA' ||
        refItem.seccion_key === 'CONTROL_ADMINISTRATIVO' ||
        yellowCols.includes('descripcion'),
      yellow_code:
        yellowCols.includes('codigoProducto') ||
        refItem.codigo_producto === 'F CA' ||
        refItem.codigo_producto === '022',
      meses: mesesCells,
    });
  }

  const secciones: MonthlySummarySectionGroup[] = canonicalPayload.secciones.map((sec) => ({
    seccion_key: sec.seccion_key,
    titulo_banner: sec.titulo_banner,
    rows: summaryRows.filter((r) => r.seccion_key === sec.seccion_key),
  }));

  return {
    anio: safeYear,
    prevAnio,
    titulo: `RESUMEN CONSOLIDADO DE EXISTENCIAS — AÑO ${safeYear}`,
    meses: mesesMeta,
    secciones,
    rows: summaryRows,
    totales: {
      saldo_anterior_anio: totalSaldoPrevAnio,
      por_mes: totalPorMes,
    },
  };
}

export function appendMonthlySummarySheetToWorkbook(
  workbook: ExcelJS.Workbook,
  summary: MonthlySummaryPayload,
  sheetName = `RESUMEN ${summary.anio}`
): void {
  const safeSheetName = sanitizeExcelSheetName(workbook, sheetName);
  const sheet = workbook.addWorksheet(safeSheetName, {
    views: [{ showGridLines: true, state: 'frozen', xSplit: 4, ySplit: 2 }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 1,
      margins: { left: 0.2, right: 0.2, top: 0.25, bottom: 0.25, header: 0.1, footer: 0.1 },
    },
  });

  const totalCols = 4 + summary.meses.length * 3;
  sheet.getColumn(1).width = 11;
  sheet.getColumn(2).width = 44;
  sheet.getColumn(3).width = 10;
  sheet.getColumn(4).width = 11;
  for (let c = 5; c <= totalCols; c++) {
    sheet.getColumn(c).width = 8.5;
  }

  const headerRow1 = sheet.getRow(1);
  const headerRow2 = sheet.getRow(2);
  headerRow1.height = 18;
  headerRow2.height = 18;

  const fixedHeaders = ['CÓDIGO DE\nPRODUCTO', 'DESCRIPCION', 'UNIDAD', `SALDO ${summary.prevAnio}`];
  fixedHeaders.forEach((lbl, idx) => {
    const col = idx + 1;
    sheet.mergeCells(1, col, 2, col);
    const cell = headerRow1.getCell(col);
    cell.value = lbl;
    cell.font = { name: 'Arial', size: 8, bold: true, color: { argb: 'FF000000' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
    cell.border = THIN_BLACK_BORDER;
    headerRow2.getCell(col).border = THIN_BLACK_BORDER;
  });

  summary.meses.forEach((m, idx) => {
    const startCol = 5 + idx * 3;
    sheet.mergeCells(1, startCol, 1, startCol + 2);
    const monthCell = headerRow1.getCell(startCol);
    monthCell.value = m.label;
    monthCell.font = { name: 'Arial', size: 8, bold: true, color: { argb: 'FF000000' } };
    monthCell.alignment = { horizontal: 'center', vertical: 'middle' };
    for (let c = startCol; c <= startCol + 2; c++) {
      headerRow1.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
      headerRow1.getCell(c).border = THIN_BLACK_BORDER;
    }

    const subLabels = ['INGRESOS', 'EGRESOS', 'SALDO'];
    subLabels.forEach((sub, sIdx) => {
      const subCell = headerRow2.getCell(startCol + sIdx);
      subCell.value = sub;
      subCell.font = { name: 'Arial', size: 7.5, bold: true, color: { argb: 'FF000000' } };
      subCell.alignment = { horizontal: 'center', vertical: 'middle' };
      subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
      subCell.border = THIN_BLACK_BORDER;
    });
  });

  let rowIdx = 3;
  const baseFont: Partial<ExcelJS.Font> = { name: 'Arial', size: 8, color: { argb: 'FF000000' } };

  summary.secciones.forEach((sec, secIndex) => {
    for (const item of sec.rows) {
      const row = sheet.getRow(rowIdx);
      row.height = item.descripcion.length > 44 ? 24 : 15;

      row.getCell(1).value = item.codigo_producto;
      row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
      if (item.yellow_code) {
        row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
      }

      row.getCell(2).value = item.descripcion;
      row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
      if (item.yellow_desc) {
        row.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
      }

      row.getCell(3).value = item.unidad;
      row.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };

      row.getCell(4).value = item.saldo_anterior_anio;
      row.getCell(4).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(4).numFmt = '0';

      summary.meses.forEach((m, mIdx) => {
        const startCol = 5 + mIdx * 3;
        const vals = item.meses[m.periodo] ?? { ingresos: 0, egresos: 0, saldo: 0 };
        row.getCell(startCol).value = vals.ingresos;
        row.getCell(startCol).alignment = { horizontal: 'center', vertical: 'middle' };
        row.getCell(startCol).numFmt = '0';

        row.getCell(startCol + 1).value = vals.egresos;
        row.getCell(startCol + 1).alignment = { horizontal: 'center', vertical: 'middle' };
        row.getCell(startCol + 1).numFmt = '0';

        row.getCell(startCol + 2).value = vals.saldo;
        row.getCell(startCol + 2).alignment = { horizontal: 'center', vertical: 'middle' };
        row.getCell(startCol + 2).numFmt = '0';
      });

      for (let c = 1; c <= totalCols; c++) {
        row.getCell(c).font = baseFont;
        row.getCell(c).border = THIN_BLACK_BORDER;
      }
      rowIdx++;
    }

    if (secIndex < summary.secciones.length - 1) {
      const divRow = sheet.getRow(rowIdx);
      divRow.height = 14;
      for (let c = 1; c <= totalCols; c++) {
        const cell = divRow.getCell(c);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
        cell.border = THIN_BLACK_BORDER;
        cell.font = { name: 'Arial', size: 8, bold: true, color: { argb: 'FF000000' } };
        if (c >= 4) {
          cell.value = 0;
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.numFmt = '0';
        }
      }
      rowIdx++;
    }
  });
}

export async function generateMonthlySummaryExcelBuffer(anio = '2026'): Promise<Buffer> {
  const summary = getMonthlySummaryConsolidadoFromDb(anio);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Contraloría General del Estado';
  workbook.created = new Date();

  appendMonthlySummarySheetToWorkbook(workbook, summary, `RESUMEN ${summary.anio}`);

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export interface UnifiedExcelSheetInfo {
  periodo: string;
  sheetName: string;
  titulo: string;
  totalItems: number;
  esOficial: boolean;
}

export interface UnifiedExcelPreviewInfo {
  anio: string;
  totalHojasMensuales: number;
  totalHojasResumen: number;
  aniosDisponibles: string[];
  hojas: UnifiedExcelSheetInfo[];
  resumenesAnios: string[];
}

export function getUnifiedMonthlyWorkbookPreview(anio = 'TODOS'): UnifiedExcelPreviewInfo {
  const allPeriods = (
    db.prepare('SELECT periodo FROM reporte_mensual_periodos ORDER BY periodo ASC').all() as {
      periodo: string;
    }[]
  ).map((r) => r.periodo);

  const aniosDisponibles = Array.from(new Set(allPeriods.map((p) => p.slice(0, 4)))).sort();
  const safeAnio = /^\d{4}$/.test(anio) ? anio : 'TODOS';
  const filteredPeriods =
    safeAnio === 'TODOS' ? allPeriods : allPeriods.filter((p) => p.startsWith(`${safeAnio}-`));

  const hojas: UnifiedExcelSheetInfo[] = [];
  for (const p of filteredPeriods) {
    const payload = getMonthlyReportFromDb(p);
    if (!payload) continue;
    hojas.push({
      periodo: p,
      sheetName: formatShortMonthTab(p),
      titulo: payload.meta.titulo_linea_3 || `SALDOS ${p}`,
      totalItems: payload.items.length,
      esOficial: Boolean(payload.meta.es_respaldo_oficial),
    });
  }

  const candidateYears = Array.from(new Set(hojas.map((h) => h.periodo.slice(0, 4)))).sort();
  const resumenesAnios: string[] = [];
  for (const yr of candidateYears) {
    try {
      const sum = getMonthlySummaryConsolidadoFromDb(yr);
      if (sum && sum.rows.length > 0) {
        resumenesAnios.push(yr);
      }
    } catch {
      // Skip years without summary data
    }
  }

  return {
    anio: safeAnio,
    totalHojasMensuales: hojas.length,
    totalHojasResumen: resumenesAnios.length,
    aniosDisponibles,
    hojas,
    resumenesAnios,
  };
}

export async function generateUnifiedAllMonthsExcelBuffer(options?: {
  anio?: string;
  incluirResumen?: boolean;
}): Promise<{
  buffer: Buffer;
  filename: string;
  sheetCount: number;
  totalItems: number;
  periodLabel: string;
  resumenAnios: string[];
}> {
  const safeAnio = options?.anio && /^\d{4}$/.test(options.anio) ? options.anio : 'TODOS';
  const incluirResumen = options?.incluirResumen !== false;

  const allPeriods = (
    db.prepare('SELECT periodo FROM reporte_mensual_periodos ORDER BY periodo ASC').all() as {
      periodo: string;
    }[]
  ).map((r) => r.periodo);

  const selectedPeriods =
    safeAnio === 'TODOS' ? allPeriods : allPeriods.filter((p) => p.startsWith(`${safeAnio}-`));

  if (selectedPeriods.length === 0) {
    throw new Error(
      safeAnio === 'TODOS'
        ? 'No existen reportes mensuales creados para unificar.'
        : `No existen reportes mensuales creados para el año ${safeAnio}.`
    );
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Contraloría General del Estado';
  workbook.created = new Date();

  const sealBase64 = CONTRALORIA_SEAL_PNG_DATA_URL.replace(/^data:image\/png;base64,/, '');
  const logoId = workbook.addImage({
    base64: sealBase64,
    extension: 'png',
  });

  let totalItems = 0;
  for (const p of selectedPeriods) {
    const payload = getMonthlyReportFromDb(p);
    if (!payload) continue;
    appendMonthlyReportSheetToWorkbook(workbook, payload, formatShortMonthTab(p), logoId);
    totalItems += payload.items.length;
  }

  const resumenAnios: string[] = [];
  if (incluirResumen) {
    const coveredYears = Array.from(new Set(selectedPeriods.map((p) => p.slice(0, 4)))).sort();
    for (const yr of coveredYears) {
      try {
        const summary = getMonthlySummaryConsolidadoFromDb(yr);
        if (summary && summary.rows.length > 0) {
          appendMonthlySummarySheetToWorkbook(workbook, summary, `RESUMEN ${yr}`);
          resumenAnios.push(yr);
        }
      } catch {
        // Ignore year if summary cannot be built
      }
    }
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  const firstP = selectedPeriods[0];
  const lastP = selectedPeriods[selectedPeriods.length - 1];
  const filename =
    safeAnio === 'TODOS'
      ? `LIBRO_UNIFICADO_REPORTES_MENSUALES_LOS_RIOS_${firstP}_A_${lastP}.xlsx`
      : `LIBRO_UNIFICADO_REPORTES_MENSUALES_LOS_RIOS_${safeAnio}.xlsx`;

  return {
    buffer: Buffer.from(arrayBuffer),
    filename,
    sheetCount: workbook.worksheets.length,
    totalItems,
    periodLabel: safeAnio === 'TODOS' ? `${firstP} a ${lastP}` : `Año ${safeAnio}`,
    resumenAnios,
  };
}

