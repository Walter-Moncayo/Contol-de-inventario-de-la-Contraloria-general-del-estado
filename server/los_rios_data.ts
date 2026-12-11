import type { MonthlyColHeaders } from './monthlyReportExcelService.ts';

export type LosRiosSectionKey = 'OFICINA' | 'IMPRESION' | 'ASEO' | 'CONTROL_ADMINISTRATIVO';

export interface LosRiosItemRecord {
  orden: number;
  seccionKey: LosRiosSectionKey;
  categoria: string;
  no: string;
  ctaMayor: string;
  codigoOriginal: string;
  nombre: string;
  unidad: string;
  saldoSept: number;
  precioUnitario: number;
  precioUnitarioDecimales: number;
  saldoContable: number;
  ingresosOct: number;
  precioIngreso: number;
  precioIngresoDecimales: number;
  totalExistencias: number;
  valorTotalIngresos: number;
  totalValorContable: number;
  precioReal: number;
  egresosOct: number;
  valorTotalEgresos: number;
  saldoItemsOct: number;
  saldoContableOct: number;
  stockOct: number;
  numEgresoNota: string;
  nota: string;
  consumoEnero: number | null;
  consumoPrecioUnit: number | null;
  consumoPrecioTotal: number | null;
  rowHighlight: string;
  yellowCols: string[];
  greenEgreso: boolean;
  greenNota: boolean;
  cellOverrides: Record<string, string>;
}

export interface LosRiosSectionRecord {
  orden: number;
  key: LosRiosSectionKey;
  categoriaNombre: string;
  headerBanner: string;
  tieneTotal: boolean;
  totalMergeCols: string;
  tieneBarraNaranja: boolean;
  totales: {
    saldoContable: number;
    valorTotalIngresos: number;
    totalValorContable: number;
    valorTotalEgresos: number | null;
    saldoContableOct: number | null;
    consumoPrecioTotal: number | null;
  } | null;
  totalOverrides: Record<string, string>;
}

export const LOS_RIOS_CATEGORIES = [
  {
    nombre: '1.31.01.04 Materiales de Oficina',
    descripcion: 'Útiles de escritorio, papelería, archivadores, sobres, lápices y suministros de oficina',
  },
  {
    nombre: '1.31.01.07 Materiales de Impresión',
    descripcion: 'Tóneres láser, cartuchos de tinta y cintas de impresión matricial',
  },
  {
    nombre: '1.31.01.05 Materiales de Aseo',
    descripcion: 'Insumos de limpieza, desinfección, papel higiénico y mantenimiento',
  },
  {
    nombre: 'Control Administrativo',
    descripcion: 'Artículos bajo control administrativo de bodega (sobres membretados, cintas Zebra y consumibles)',
  },
];

export const LOS_RIOS_REPORTE_META: {
  periodo: string;
  tituloLinea1: string;
  tituloLinea2: string;
  tituloLinea3: string;
  fuentePdf: string;
  colHeaders: MonthlyColHeaders;
} = {
  periodo: '2026-10',
  tituloLinea1: 'DELEGACIÓN PROVINCIAL DE LOS RÍOS',
  tituloLinea2: 'EXISTENCIAS',
  tituloLinea3: 'SALDOS AL 31 DE OCTUBRE DE 2026',
  fuentePdf: 'REPORTE_RESUMEN_DP_LOS_R_OS_octubre_2026__Respaldo_de_la_ultima__151f7ef0.pdf',
  colHeaders: {
    saldoAnterior: 'SALDO AL\n31 DE\nSEPTIEMBRE\nDE 2026',
    ingresos: 'INGRESOS DEL\n01 DE\nOCTUBRE AL\n31 DE\nOCTUBRE DE\n2026',
    egresos: 'EGRESOS\nDEL 01 DE\nOCTUBRE AL\n31 DE\nOCTUBRE DE\n2026',
    saldoItemsFin: 'SALDO\nITEMS AL\n31 DE\nOCTUBRE\nDE 2026',
    saldoContableFin: 'SALDO\nCONTABLE\nAL 31 DE\nOCTUBRE DE\n2026',
    consumo: 'CONSUMO\nOCTUBRE\n2026',
  },
};

function makeBaseItem(
  orden: number,
  seccionKey: LosRiosSectionKey,
  no: string,
  ctaMayor: string,
  codigoOriginal: string,
  nombre: string,
  unidad: string,
  saldoSept: number,
  precioUnitario: number,
  precioUnitarioDecimales: number,
  saldoContable: number,
  ingresosOct: number,
  precioIngreso: number,
  precioIngresoDecimales: number,
  totalExistencias: number,
  valorTotalIngresos: number,
  totalValorContable: number,
  precioReal: number,
  egresosOct: number,
  valorTotalEgresos: number,
  saldoItemsOct: number,
  saldoContableOct: number,
  opts?: {
    numEgresoNota?: string;
    consumoEnero?: number | null;
    consumoPrecioUnit?: number | null;
    consumoPrecioTotal?: number | null;
    rowHighlight?: string;
    yellowCols?: string[];
    greenEgreso?: boolean;
    greenNota?: boolean;
  }
): LosRiosItemRecord {
  const categoria =
    seccionKey === 'OFICINA'
      ? '1.31.01.04 Materiales de Oficina'
      : seccionKey === 'IMPRESION'
        ? '1.31.01.07 Materiales de Impresión'
        : seccionKey === 'ASEO'
          ? '1.31.01.05 Materiales de Aseo'
          : 'Control Administrativo';

  return {
    orden,
    seccionKey,
    categoria,
    no,
    ctaMayor,
    codigoOriginal,
    nombre,
    unidad,
    saldoSept,
    precioUnitario,
    precioUnitarioDecimales,
    saldoContable,
    ingresosOct,
    precioIngreso,
    precioIngresoDecimales,
    totalExistencias,
    valorTotalIngresos,
    totalValorContable,
    precioReal,
    egresosOct,
    valorTotalEgresos,
    saldoItemsOct,
    saldoContableOct,
    stockOct: saldoItemsOct,
    numEgresoNota: opts?.numEgresoNota ?? '',
    nota: opts?.numEgresoNota ?? '',
    consumoEnero: opts && 'consumoEnero' in opts ? (opts.consumoEnero ?? null) : 0,
    consumoPrecioUnit:
      opts && 'consumoPrecioUnit' in opts ? (opts.consumoPrecioUnit ?? null) : precioReal,
    consumoPrecioTotal:
      opts && 'consumoPrecioTotal' in opts ? (opts.consumoPrecioTotal ?? null) : 0,
    rowHighlight: opts?.rowHighlight ?? '',
    yellowCols: opts?.yellowCols ?? [],
    greenEgreso: opts?.greenEgreso ?? false,
    greenNota: opts?.greenNota ?? false,
    cellOverrides: {},
  };
}

// 59 base items shared across 2025-12 .. 2026-07 (with Papel Higiénico added at orden 53 from 2026-08 onward)
export const BASE_59_TEMPLATE_ITEMS: LosRiosItemRecord[] = [
  // 1.31.01.04 MATERIALES DE OFICINA (1..37)
  makeBaseItem(1, 'OFICINA', '1', '1310104', '5105', 'ALMOHADILLA PARA SELLO', 'UNIDAD', 1, 0.49, 2, 0.49, 0, 0, 3, 1, 0, 0.49, 0.49, 0, 0, 1, 0.49),
  makeBaseItem(2, 'OFICINA', '2', '1310104', '5110', 'BOLIGRAFO (LAPICERO) DE TINTA SECA PUNTA MEDIA COLOR ROJO', 'UNIDAD', 14, 0.1, 2, 1.36, 0, 0, 3, 14, 0, 1.36, 0.1, 0, 0, 14, 1.36),
  makeBaseItem(3, 'OFICINA', '3', '1310104', '5113', 'ARCHIVADOR DE CARTON NO 15 CON TAPA KRAFT', 'UNIDAD', 0, 1.53, 2, 0, 0, 1.534, 3, 0, 0, 0, 0, 0, 0, 0, 0, {
    numEgresoNota: '(#003/5)',
    rowHighlight: '#ffff00',
    consumoPrecioUnit: 0,
  }),
  makeBaseItem(4, 'OFICINA', '4', '1310104', '5122', 'FUNDAS DE LIGAS', 'FUNDA', 1, 0, 2, 0, 0, 0, 3, 1, 0, 0, 0, 0, 0, 1, 0),
  makeBaseItem(5, 'OFICINA', '5', '1310104', '5130', 'CARPETA FOLDER DE CARTULINA KRAFT (VINCHA INCLUIDA)', 'UNIDAD', 0, 0.07, 2, 0, 0, 0.067, 3, 0, 0, 0, 0, 0, 0, 0, 0),
  makeBaseItem(6, 'OFICINA', '6', '1310104', '5131', 'FOLDER TELEGRAMA', 'UNIDAD', 41, 1.21, 2, 49.59, 0, 0, 3, 41, 0, 49.59, 0, 0, 0, 41, 0),
  makeBaseItem(7, 'OFICINA', '7', '1310104', '5131', 'ARCHIVADORES TAMAÑO OFICIO LOMO 8', 'UNIDAD', 76, 0, 2, 0, 0, 0, 3, 76, 0, 0, 0, 0, 0, 76, 0),
  makeBaseItem(8, 'OFICINA', '8', '1310104', '5134', 'GRAPAS 26/6 X 5000', 'CAJA', 3, 0.53, 2, 1.6, 0, 0, 3, 3, 0, 1.6, 0.53, 0, 0, 3, 1.6, {
    numEgresoNota: '(#003/1)',
    greenNota: true,
  }),
  makeBaseItem(9, 'OFICINA', '9', '1310104', '5145', 'MOUSEPAD', 'UNIDAD', 2, 12.5, 2, 25, 0, 12.5, 2, 2, 0, 25, 12.5, 0, 0, 2, 25),
  makeBaseItem(10, 'OFICINA', '10', '1310104', '5147', 'PAPEL BOND 75 G TAMAÑO A4', 'RESMA', 0, 25963, 2, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, {
    numEgresoNota: '(#002/3)',
  }),
  makeBaseItem(11, 'OFICINA', '11', '1310104', '5149', 'PERFORADORA KW-TRIO', 'UNIDAD', 1, 4.88, 2, 4.88, 0, 4.48, 3, 1, 0, 4.88, 4.88, 0, 0, 1, 4.88),
  makeBaseItem(12, 'OFICINA', '12', '1310104', '5149', 'PERFORADORA FENIX TWO HOLE PUCNH', 'UNIDAD', 2, 5.9, 2, 11.8, 0, 5.898, 3, 2, 0, 11.8, 5.9, 0, 0, 2, 11.8),
  makeBaseItem(13, 'OFICINA', '13', '1310104', '5155', 'REGLA DE PLASTICO 30 CM', 'UNIDAD', 3, 0.39, 2, 1.17, 0, 0.39, 3, 3, 0, 1.17, 0, 0, 0, 3, 0),
  makeBaseItem(14, 'OFICINA', '14', '1310104', '5155', 'REGLA DE METAL 60 CM', 'UNIDAD', 8, 1.13, 2, 9.04, 0, 1.13, 3, 8, 0, 9.04, 0, 0, 0, 8, 0),
  makeBaseItem(15, 'OFICINA', '15', '1310104', '5158', 'SOBRE NARANJA PEQUEÑO MANILA F1 23X16 CM', 'UNIDAD', 6, 0.05, 2, 0.32, 0, 0.04, 3, 6, 0, 0.32, 0.05, 0, 0, 6, 0.32, {
    numEgresoNota: '(#002/12)',
  }),
  makeBaseItem(16, 'OFICINA', '16', '1310104', '5159', 'PAQUETE SOBRE MANILA F6 30X40 CM EXTRA OFICIO POR 100 UNIDADES', 'UNIDAD', 618, 0.06, 2, 37.42, 0, 0.06, 3, 618, 0, 37.42, 0.06, 0, 0, 618, 37.42, {
    numEgresoNota: '(#002/12);(#004/10)',
  }),
  makeBaseItem(17, 'OFICINA', '17', '1310104', '5166', 'SOBRE MANILA F5 25X37.9 CM', 'UNIDAD', 280, 0, 2, 0, 0, 0.101, 3, 280, 0, 0, 0, 0, 0, 280, 0),
  makeBaseItem(18, 'OFICINA', '18', '1310104', '5167', 'GRAPADORA NORMAL METALICA GRANDE GENMES', 'UNIDAD', 2, 4.47, 2, 8.93, 0, 3.976, 3, 2, 0, 8.93, 4.47, 0, 0, 2, 8.93),
  makeBaseItem(19, 'OFICINA', '19', '1310104', '7550188', 'GOMA DE CAUCHO', 'UNIDAD', 32, 0, 2, 0, 0, 1.028, 3, 32, 0, 0, 0, 0, 0, 32, 0, {
    yellowCols: ['green:descripcion'],
  }),
  makeBaseItem(20, 'OFICINA', '20', '1310104', '7362340', 'SOBRE MANILA CAFÉ MEDIANO F2', 'UNIDAD', 35, 0, 2, 0, 0, 0.04, 3, 35, 0, 0, 0, 0, 0, 35, 0),
  makeBaseItem(21, 'OFICINA', '21', '1310104', '7362339', 'SOBRE MANILA CAFÉ PEQUEÑO F1 23X16 CM', 'UNIDAD', 125, 0.02, 2, 2.5, 0, 0.02, 3, 125, 0, 2.5, 0.02, 0, 0, 125, 2.5),
  makeBaseItem(22, 'OFICINA', '22', '1310104', '7362732', 'ORDENADORES DE VINCHA CERPETE', 'UNIDAD', 122, 0, 2, 0, 0, 0.02, 3, 122, 0, 0, 0, 0, 0, 122, 0),
  makeBaseItem(23, 'OFICINA', '23', '1310104', '7362732', 'BINDER CLIPS POR 12 UNIDADES', 'PAQUETE', 24, 0, 2, 0, 0, 0, 3, 24, 0, 0, 0, 0, 0, 24, 0),
  makeBaseItem(24, 'OFICINA', '24', '1310104', '5111', 'BORRADOR PARA TINTA Y LAPIZ TAMAÑO MEDIANO', 'UNIDAD', 32, 0.11, 2, 3.54, 0, 0.131, 3, 32, 0, 3.54, 0.11, 0, 0, 32, 3.54),
  makeBaseItem(25, 'OFICINA', '25', '1310104', '7362732', 'BORRADORES BLANCO POR UNIDAD', 'UNIDAD', 21, 0.11, 2, 2.31, 0, 0, 3, 21, 0, 2.31, 0.11, 0, 0, 21, 2.31),
  makeBaseItem(26, 'OFICINA', '26', '1310104', '7362732', 'CLIPS JUMBO POR 100 UNIDADES', 'PAQUETE', 16, 0.18, 2, 2.88, 0, 0.18, 3, 16, 0, 2.88, 0.18, 0, 0, 16, 2.88),
  makeBaseItem(27, 'OFICINA', '27', '1310104', '7362732', 'CLIPS MARIPOSA POR 50 UNIDADES', 'PAQUETE', 7, 0.64, 2, 4.5, 0, 0.643, 3, 7, 0, 4.5, 0.64, 0, 0, 7, 4.5),
  makeBaseItem(28, 'OFICINA', '28', '1310104', '5135', 'GRAPAS GALVANIZADA SEMI-INDUSTRIAL 23/8', 'PAQUETE', 7, 0, 2, 0, 0, 0, 3, 7, 0, 0, 0, 0, 0, 7, 0),
  makeBaseItem(29, 'OFICINA', '29', '1310104', '5135', 'GRAPAS STAPLES KING 23/8', 'PAQUETE', 3, 0, 2, 0, 0, 0, 3, 3, 0, 0, 0, 0, 0, 3, 0),
  makeBaseItem(30, 'OFICINA', '30', '1310104', '5135', 'GRAPAS KW-TRIO 23/10', 'PAQUETE', 8, 0.54, 2, 4.32, 0, 0.54, 3, 8, 0, 4.32, 0.54, 0, 0, 8, 4.32),
  makeBaseItem(31, 'OFICINA', '31', '1310104', '5135', 'PAPEL CARBON', 'PAQUETE', 9, 3.21, 2, 28.89, 0, 3.21, 3, 9, 0, 28.89, 3.21, 0, 0, 9, 28.89),
  makeBaseItem(32, 'OFICINA', '32', '1310104', '7362342', 'SOBRE BOND TAMAÑO OFICIO', 'PAQUETE', 539, 0, 2, 0, 0, 0, 3, 539, 0, 0, 0, 0, 0, 539, 0),
  makeBaseItem(33, 'OFICINA', '33', '1310104', '7362342', 'VINCHAS CERPETE', 'UNIDAD', 210, 0, 2, 0, 0, 0, 3, 210, 0, 0, 0, 0, 0, 210, 0),
  makeBaseItem(34, 'OFICINA', '34', '1310104', '7362342', 'SOBRE BOND TAMAÑO OFICIO CON LOGOTIPO DE CONTRALORIA', 'UNIDAD', 1286, 0, 2, 0, 0, 0, 3, 1286, 0, 0, 0, 0, 0, 1286, 0),
  makeBaseItem(35, 'OFICINA', '35', '1310104', '7362342', 'SOBRE BOND TAMAÑO MEDIANO CON LOGOTIPO DE CONTRALORIA', 'UNIDAD', 290, 0, 2, 0, 0, 0, 3, 290, 0, 0, 0, 0, 0, 290, 0),
  makeBaseItem(36, 'OFICINA', '36', '1310104', '7362342', 'LAPICES BICOLOR POR 12 UNIDADES', 'PAQUETE', 1, 0.08, 2, 0.08, 0, 0.08, 3, 1, 0, 0.08, 0.08, 0, 0, 1, 0.08),
  makeBaseItem(37, 'OFICINA', '37', '1310104', '7362342', 'TINTE PARA SELLO', 'PAQUETE', 2, 0.27, 2, 0.55, 0, 0.274, 3, 2, 0, 0.55, 0.27, 0, 0, 2, 0.55),

  // 1.31.01.07 MATERIALES DE IMPRESIÓN (38..51)
  makeBaseItem(38, 'IMPRESION', '38', '1310107', '5384', 'CARTUCHO DE CINTA EPSON LX 350', 'UNIDAD', 12, 0, 2, 0, 0, 0, 2, 12, 0, 0, 0, 0, 0, 12, 0, {
    rowHighlight: '#92d050',
    consumoEnero: null,
    consumoPrecioUnit: null,
    consumoPrecioTotal: null,
  }),
  makeBaseItem(39, 'IMPRESION', '39', '1310107', '5385', 'CARTUCHO DE CINTA EPSON LX300', 'UNIDAD', 7, 5.2, 2, 36.38, 0, 5.6, 2, 7, 0, 36.38, 5.2, 0, 0, 7, 36.38, {
    rowHighlight: '#92d050',
    consumoEnero: null,
    consumoPrecioUnit: null,
    consumoPrecioTotal: null,
  }),
  makeBaseItem(40, 'IMPRESION', '40', '1310107', '5387', 'CARTUCHO EPSON FX890 S015329', 'UNIDAD', 24, 18.01, 2, 432.14, 0, 0, 3, 24, 0, 432.14, 18.01, 0, 0, 24, 432.14),
  makeBaseItem(41, 'IMPRESION', '41', '1310107', '8175899', 'HP LASERJET 2420dn TONER 11A Q6511A NEGRO', 'UNIDAD', 3, 173.6, 2, 520.8, 0, 173.6, 3, 3, 0, 520.8, 173.6, 0, 0, 3, 520.8, {
    consumoEnero: 0,
    consumoPrecioUnit: null,
    consumoPrecioTotal: null,
  }),
  makeBaseItem(42, 'IMPRESION', '42', '1310107', '8175899', 'HP LASERJET 2420dn TONER 12A Q6512A NEGRO', 'UNIDAD', 1, 89.936, 3, 89.94, 0, 89.936, 3, 1, 0, 89.94, 89.94, 0, 0, 1, 89.94, {
    consumoEnero: 0,
    consumoPrecioUnit: null,
    consumoPrecioTotal: null,
  }),
  makeBaseItem(43, 'IMPRESION', '43', '1310107', '8175899', 'HP / LASERJET CP2025TONER HP (304A CC531A BLANCO)', 'UNIDAD', 2, 0, 2, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 2, 0),
  makeBaseItem(44, 'IMPRESION', '44', '1310107', '8175899', 'HP CM2320NF MFP / LASERJET CP2025TONER HP (304A CC532A AMARILLO)', 'UNIDAD', 8, 130.43, 2, 1043.45, 0, 117.6, 3, 8, 0, 1043.45, 130.43, 0, 0, 8, 1043.45),
  makeBaseItem(45, 'IMPRESION', '45', '1310107', '8175899', 'HP CM2320NF MFP / LASERJET CP2025TONER HP (304A CC531A CYAN)', 'UNIDAD', 4, 120.96, 2, 483.84, 0, 118.72, 3, 4, 0, 483.84, 120.96, 0, 0, 4, 483.84),
  makeBaseItem(46, 'IMPRESION', '46', '1310107', '8175899', 'HP CM2320NF MFP / LASERJET CP2025TONER HP (304A CC533A MAGENTA)', 'UNIDAD', 6, 127.6, 2, 765.58, 0, 117.6, 3, 6, 0, 765.58, 127.6, 0, 0, 6, 765.58),
  makeBaseItem(47, 'IMPRESION', '47', '1310107', '8175899', 'HP CM2320NF MFP / LASERJET CP2025 TONER (304A CC530A NEGRO)', 'UNIDAD', 5, 123.83, 2, 619.17, 0, 114.24, 3, 5, 0, 619.17, 123.83, 0, 0, 5, 619.17),
  makeBaseItem(48, 'IMPRESION', '48', '1310107', '8175899', 'HP LASERJET P2015DN / M2727NF TONER 53A Q7535A NEGRO', 'UNIDAD', 5, 96.118, 3, 480.59, 0, 96.118, 3, 5, 0, 480.59, 96.12, 0, 0, 5, 480.59),
  makeBaseItem(49, 'IMPRESION', '49', '1310107', '8175899', 'LASERJET CARTUCHO DE IMPRESIÓN', 'UNIDAD', 2, 0, 3, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 2, 0),
  makeBaseItem(50, 'IMPRESION', '50', '1310107', '8175899', 'TONER TYPE 1170D/S15/LD015 RICOH', 'UNIDAD', 9, 0, 3, 0, 0, 0, 3, 9, 0, 0, 0, 0, 0, 9, 0),
  makeBaseItem(51, 'IMPRESION', '51', '1310107', '8175899', 'MASKIN DE 3/4 PULG. X 40 YARDAS MULTIUSO', 'UNIDAD', 9, 0, 3, 0, 0, 0, 3, 9, 0, 0, 0, 0, 0, 9, 0),

  // 1.31.01.05 MATERIALES DE ASEO (52)
  makeBaseItem(52, 'ASEO', '52', '1310105', '7549474', 'FRANELAS ROJAS', 'UNIDAD', 12, 1.58, 3, 18.96, 0, 0, 3, 12, 0, 18.96, 0, 0, 0, 12, 0),

  // CONTROL ADMINISTRATIVO (53..59 when 59 items)
  makeBaseItem(53, 'CONTROL_ADMINISTRATIVO', '1', '1310107', '7046', 'TONER HP CE 255X (MATRIZ)', 'UNIDAD', 1, 0, 2, 0, 0, 0, 3, 1, 0, 0, 0, 0, 0, 1, 0),
  makeBaseItem(54, 'CONTROL_ADMINISTRATIVO', '2', '1310104', '019', 'CLIP MARIPOSA DE METAL N° 1 X 25', 'CAJA 100', 17, 0, 2, 0, 0, 0, 3, 17, 0, 0, 0, 0, 0, 17, 0, {
    numEgresoNota: '(#004/2)',
    greenNota: true,
  }),
  makeBaseItem(55, 'CONTROL_ADMINISTRATIVO', '3', '1310104', '065', 'SOBRE BLANCO MEMBRETADO 75 G TAMAÑO CARTA', 'UNIDAD', 192, 0, 2, 0, 0, 0, 3, 192, 0, 0, 0, 0, 0, 192, 0),
  makeBaseItem(56, 'CONTROL_ADMINISTRATIVO', '4', '1310104', '066', 'SOBRE MANILA MEMBRETADO TAMAÑO MEDIO OFICIO', 'UNIDAD', 86, 0, 2, 0, 0, 0, 3, 86, 0, 0, 0, 0, 0, 86, 0),
  makeBaseItem(57, 'CONTROL_ADMINISTRATIVO', '5', '1310107', '004', 'CINTA RESINA ZEBRA GK420T 05095G906407 (CONTROL ADMINISTRATIVO)', 'UNIDAD', 1, 0, 2, 0, 0, 0, 3, 1, 0, 0, 0, 0, 0, 1, 0),
  makeBaseItem(58, 'CONTROL_ADMINISTRATIVO', '6', '1310106', 'F CA', 'FUNDA DE BASURA GRANDE (CONTROL ADMINISTRATIVO)', 'PAQUETE', 0, 0, 3, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, {
    yellowCols: ['ctaMayor', 'codigoProducto', 'descripcion'],
  }),
  makeBaseItem(59, 'CONTROL_ADMINISTRATIVO', '7', '1310105', '022', 'JABON DE TOCADOR LIQUIDO x 1 gal(CONTROL ADMINISTRATIVO)', 'GALON', 0, 0, 3, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, {
    yellowCols: ['ctaMayor', 'codigoProducto', 'descripcion'],
  }),
];

export const PAPEL_HIGIENICO_TEMPLATE: LosRiosItemRecord = makeBaseItem(
  53,
  'ASEO',
  '53',
  '1310105',
  '7549474',
  'PAPEL HIGIENICO JUMBO DOBLE HOJA BLANCO 250 METROS',
  'UNIDAD',
  0,
  1.5,
  3,
  0,
  0,
  1.5,
  3,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0
);

export interface MonthPatchSpec {
  includePapelHigienico?: boolean;
  item5113?: Partial<LosRiosItemRecord>;
  item5130?: Partial<LosRiosItemRecord>;
  item5147?: Partial<LosRiosItemRecord>;
  itemPapelHigienico?: Partial<LosRiosItemRecord>;
}

export function buildLosRiosMonthItems(spec: MonthPatchSpec): LosRiosItemRecord[] {
  const cloned = BASE_59_TEMPLATE_ITEMS.map((it) => ({
    ...it,
    yellowCols: [...it.yellowCols],
    cellOverrides: { ...it.cellOverrides },
  }));

  const byOrder = new Map<number, LosRiosItemRecord>(cloned.map((it) => [it.orden, it]));
  if (spec.item5113) Object.assign(byOrder.get(3)!, spec.item5113);
  if (spec.item5130) Object.assign(byOrder.get(5)!, spec.item5130);
  if (spec.item5147) Object.assign(byOrder.get(10)!, spec.item5147);

  if (spec.item5113 && 'saldoItemsOct' in spec.item5113) {
    byOrder.get(3)!.stockOct = byOrder.get(3)!.saldoItemsOct;
  }
  if (spec.item5130 && 'saldoItemsOct' in spec.item5130) {
    byOrder.get(5)!.stockOct = byOrder.get(5)!.saldoItemsOct;
  }
  if (spec.item5147 && 'saldoItemsOct' in spec.item5147) {
    byOrder.get(10)!.stockOct = byOrder.get(10)!.saldoItemsOct;
  }

  if (!spec.includePapelHigienico) {
    return cloned;
  }

  const papelItem: LosRiosItemRecord = {
    ...PAPEL_HIGIENICO_TEMPLATE,
    yellowCols: [],
    cellOverrides: {},
    ...(spec.itemPapelHigienico ?? {}),
  };
  papelItem.stockOct = papelItem.saldoItemsOct;

  const beforeControl = cloned.filter((it) => it.orden <= 52);
  const controlItems = cloned
    .filter((it) => it.orden >= 53)
    .map((it, idx) => ({
      ...it,
      orden: 54 + idx,
    }));

  return [...beforeControl, papelItem, ...controlItems];
}

export function buildLosRiosSections(opts: {
  oficinaSaldoContable: number;
  oficinaValorIngresos: number;
  oficinaTotalValorContable: number;
  aseoTieneTotal?: boolean;
  aseoTotales?: {
    saldoContable: number;
    valorTotalIngresos: number;
    totalValorContable: number;
    valorTotalEgresos: number | null;
    saldoContableOct: number | null;
    consumoPrecioTotal: number | null;
  } | null;
}): LosRiosSectionRecord[] {
  return [
    {
      orden: 1,
      key: 'OFICINA',
      categoriaNombre: '1.31.01.04 Materiales de Oficina',
      headerBanner: '1.31.01.04 MATERIALES DE OFICINA',
      tieneTotal: true,
      totalMergeCols: 'A:G',
      tieneBarraNaranja: true,
      totales: {
        saldoContable: opts.oficinaSaldoContable,
        valorTotalIngresos: opts.oficinaValorIngresos,
        totalValorContable: opts.oficinaTotalValorContable,
        valorTotalEgresos: 0,
        saldoContableOct: 140.73,
        consumoPrecioTotal: 0,
      },
      totalOverrides: {},
    },
    {
      orden: 2,
      key: 'IMPRESION',
      categoriaNombre: '1.31.01.07 Materiales de Impresión',
      headerBanner: '1.31.01.07 MATERIALES DE IMPRESIÓN',
      tieneTotal: true,
      totalMergeCols: 'A:G',
      tieneBarraNaranja: true,
      totales: {
        saldoContable: 4471.89,
        valorTotalIngresos: 0,
        totalValorContable: 4435.52,
        valorTotalEgresos: 0,
        saldoContableOct: 4435.52,
        consumoPrecioTotal: 0,
      },
      totalOverrides: {},
    },
    {
      orden: 3,
      key: 'ASEO',
      categoriaNombre: '1.31.01.05 Materiales de Aseo',
      headerBanner: '1.31.01.05 MATERIALES DE ASEO',
      tieneTotal: opts.aseoTieneTotal ?? true,
      totalMergeCols: 'A:F',
      tieneBarraNaranja: true,
      totales:
        opts.aseoTieneTotal === false
          ? null
          : (opts.aseoTotales ?? {
              saldoContable: 18.96,
              valorTotalIngresos: 0,
              totalValorContable: 18.96,
              valorTotalEgresos: 0,
              saldoContableOct: 0,
              consumoPrecioTotal: 0,
            }),
      totalOverrides: {},
    },
    {
      orden: 4,
      key: 'CONTROL_ADMINISTRATIVO',
      categoriaNombre: 'Control Administrativo',
      headerBanner: 'CONTROL ADMINISTRATIVO',
      tieneTotal: false,
      totalMergeCols: '',
      tieneBarraNaranja: false,
      totales: null,
      totalOverrides: {},
    },
  ];
}

// Octubre 2026 (2026-10) — exact match to REPORTE RESUMEN DP LOS RIOS octubre 2026.pdf (60 items)
export const LOS_RIOS_SECTIONS: LosRiosSectionRecord[] = buildLosRiosSections({
  oficinaSaldoContable: 1220469.35,
  oficinaValorIngresos: 0,
  oficinaTotalValorContable: 1220469.35,
  aseoTieneTotal: false,
  aseoTotales: null,
});

export const LOS_RIOS_ITEMS: LosRiosItemRecord[] = buildLosRiosMonthItems({
  includePapelHigienico: true,
  item5113: {
    saldoSept: 100,
    saldoContable: 0,
    ingresosOct: 0,
    totalExistencias: 100,
    valorTotalIngresos: 0,
    totalValorContable: 0,
    precioReal: 0,
    egresosOct: 0,
    valorTotalEgresos: 0,
    saldoItemsOct: 100,
    saldoContableOct: 0,
    consumoEnero: 0,
  },
  item5130: {
    saldoSept: 107,
    saldoContable: 7.19,
    totalExistencias: 107,
    totalValorContable: 7.19,
    saldoItemsOct: 107,
    consumoEnero: 0,
  },
  item5147: {
    saldoSept: 47,
    saldoContable: 1220261,
    totalExistencias: 47,
    totalValorContable: 1220261,
    saldoItemsOct: 47,
    consumoEnero: 0,
    greenEgreso: false,
  },
  itemPapelHigienico: {
    saldoSept: 70,
    saldoContable: 105,
    ingresosOct: 0,
    totalExistencias: 70,
    valorTotalIngresos: 0,
    totalValorContable: 105,
    egresosOct: 10,
    saldoItemsOct: 60,
    consumoEnero: 10,
    greenEgreso: false,
  },
});
