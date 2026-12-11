export type UserRole = 'ADMIN' | 'EMPLEADO';

export interface User {
  id: number;
  nombre_completo: string;
  username: string;
  email: string;
  rol: UserRole;
  activo: number;
  cedula?: string;
  cargo?: string;
  unidad?: string;
  pendiente_activacion?: number;
  password_actualizada_en?: string;
  must_change_password?: number;
  tiene_firma_p12?: number;
  firma_p12_nombre?: string;
  firma_p12_actualizada_en?: string;
  creado_en?: string;
}

export type ClaimMode = 'ACTIVATE_PENDING' | 'VERIFY_CURRENT' | 'BLOCKED_ADMIN' | 'DISABLED';

export interface IdentityMatchResponse {
  matched: boolean;
  claim_token?: string;
  claim_mode?: ClaimMode;
  account?: {
    display_name: string;
    username_hint: string;
    email_masked: string;
    rol: UserRole;
    activo: number;
    pendiente_activacion: number;
    requires_current_password: boolean;
    unidad: string;
    cargo: string;
  };
}

export interface AuthAuditEvent {
  id: number;
  usuario_id: number | null;
  servidor_id: number | null;
  accion: string;
  detalle: string;
  estado: 'EXITO' | 'BLOQUEADO' | 'FALLIDO';
  ip_origen: string;
  creado_en: string;
  afectado_nombre: string;
  afectado_identificador: string;
}

export interface Servidor {
  id: number;
  item_num: number;
  cedula: string;
  nombres: string;
  apellidos: string;
  nombre_completo: string;
  cargo: string;
  unidad: string;
  correo: string;
}

export interface Categoria {
  id: number;
  nombre: string;
  descripcion: string;
  creado_en: string;
  total_productos?: number;
  total_unidades?: number;
}

export interface Proveedor {
  id: number;
  razon_social: string;
  ruc: string;
  telefono: string;
  correo: string;
  direccion: string;
  creado_en: string;
  total_productos?: number;
}

export interface Producto {
  id: number;
  codigo: string;
  nombre: string;
  descripcion: string;
  precio: number;
  precio_compra?: number;
  imagen_url?: string;
  stock_actual: number;
  stock_minimo: number;
  categoria_id: number;
  proveedor_id: number;
  categoria_nombre: string;
  proveedor_nombre: string;
  creado_en: string;
  actualizado_en: string;
}

export interface Entrada {
  id: number;
  producto_id: number;
  proveedor_id: number;
  usuario_id: number | null;
  cantidad: number;
  precio_unitario: number;
  fecha_entrada: string;
  observacion: string;
  creado_en: string;
  producto_codigo: string;
  producto_nombre: string;
  proveedor_nombre: string;
  usuario_nombre: string;
}

export interface Salida {
  id: number;
  producto_id: number;
  usuario_id: number | null;
  cantidad: number;
  motivo: string;
  destino: string;
  fecha_salida: string;
  observacion: string;
  creado_en: string;
  producto_codigo: string;
  producto_nombre: string;
  producto_descripcion?: string;
  usuario_nombre: string;
  numero_egreso?: string;
  direccion_provincial?: string;
  requirente?: string;
  recibe_nombre?: string;
  solicitud_numero?: string;
  fecha_solicitud?: string;
  entrega_nombre?: string;
}

export interface AjusteStock {
  id: number;
  producto_id: number;
  usuario_id: number | null;
  tipo: 'INCREMENTO' | 'DISMINUCION' | 'CONTEO';
  cantidad_anterior: number;
  cantidad_ajuste: number;
  cantidad_nueva: number;
  motivo: string;
  fecha_ajuste: string;
  creado_en: string;
  producto_codigo: string;
  producto_nombre: string;
  usuario_nombre: string;
}

export interface MovimientoUnificado {
  folio: string;
  tipo: 'ENTRADA' | 'SALIDA' | 'AJUSTE';
  subtipo?: string;
  fecha: string;
  producto_id: number;
  producto_codigo: string;
  producto_nombre: string;
  cantidad: number;
  contraparte: string;
  detalle: string;
  responsable: string;
  creado_en: string;
}

export interface ProveedorCompra {
  id: number;
  fecha_entrada: string;
  producto_codigo: string;
  producto_nombre: string;
  cantidad: number;
  precio_unitario: number;
  total: number;
  observacion: string;
  responsable: string;
}

export interface ProveedorComprasResponse {
  resumen: {
    total_ordenes: number;
    total_unidades: number;
    total_invertido: number;
  };
  compras: ProveedorCompra[];
}

export type NotificationItemType =
  | 'STOCK_AGOTADO'
  | 'STOCK_BAJO'
  | 'PEDIDO_PENDIENTE'
  | 'PEDIDO_ESTADO'
  | 'ENTREGA_FIRMADA'
  | 'PEDIDO_DESPACHADO'
  | 'PEDIDO_RECHAZADO';

export interface NotificationItem {
  id: string;
  notifId?: number;
  tipo: NotificationItemType;
  titulo: string;
  detalle: string;
  targetModule: ModuleKey;
  productId?: number;
  pedidoId?: number;
  numeroEgreso?: string;
  leida?: boolean;
  creadoEn?: string;
}

export interface NotificationSummary {
  total_alertas: number;
  unread_alertas?: number;
  stock_bajo: number;
  agotados: number;
  pedidos_pendientes: number;
  items: NotificationItem[];
}

export interface DashboardData {
  kpis: {
    total_productos: number;
    total_categorias: number;
    total_proveedores: number;
    disponibles: number;
    stock_bajo: number;
    agotados: number;
    unidades_totales: number;
    valor_inventario: number;
  };
  stockPorCategoria: {
    id: number;
    categoria: string;
    cantidad_productos: number;
    unidades: number;
    valor: number;
  }[];
  movimientosRecientesPorFecha: {
    fecha: string;
    entradas: number;
    salidas: number;
  }[];
  topProductosEgresados: {
    id: number;
    codigo: string;
    nombre: string;
    categoria: string;
    unidades_egresadas: number;
    stock_actual: number;
  }[];
  alertas: {
    id: number;
    codigo: string;
    nombre: string;
    stock_actual: number;
    stock_minimo: number;
    precio: number;
    categoria_nombre: string;
    proveedor_nombre: string;
  }[];
}

export interface ReporteGeneralRow {
  id: number;
  codigo: string;
  nombre: string;
  precio: number;
  precio_compra?: number;
  stock_actual: number;
  stock_minimo: number;
  valor_total: number;
  categoria: string;
  proveedor: string;
  estado: 'Disponible' | 'Stock Bajo' | 'Agotado';
}

export interface ReporteAgotadoRow {
  id: number;
  codigo: string;
  nombre: string;
  precio: number;
  stock_actual: number;
  stock_minimo: number;
  categoria: string;
  proveedor: string;
  proveedor_telefono: string;
}

export interface ReporteStockBajoRow {
  id: number;
  codigo: string;
  nombre: string;
  precio: number;
  stock_actual: number;
  stock_minimo: number;
  deficit_minimo: number;
  categoria: string;
  proveedor: string;
  proveedor_telefono: string;
}

export interface ReporteMovimientoRow {
  folio: string;
  tipo: 'ENTRADA' | 'SALIDA' | 'AJUSTE';
  fecha: string;
  producto_codigo: string;
  producto_nombre: string;
  cantidad: number;
  contraparte: string;
  detalle: string;
  responsable: string;
}

export interface ReporteMasVendidoRow {
  id: number;
  codigo: string;
  nombre: string;
  categoria: string;
  total_egresado: number;
  total_operaciones: number;
  stock_actual: number;
  valor_estimado: number;
  ultima_salida: string;
}

export type PedidoEstado = 'PENDIENTE' | 'DESPACHADO' | 'RECHAZADO';

export interface PedidoItem {
  id: number;
  producto_id: number;
  cantidad: number;
  producto_codigo: string;
  producto_nombre: string;
  producto_descripcion?: string;
  stock_actual: number;
}

export interface Pedido {
  id: number;
  numero_pedido: string;
  usuario_id: number;
  direccion_provincial: string;
  requirente: string;
  solicitud_numero: string;
  fecha_solicitud: string;
  observacion: string;
  archivo_nombre: string;
  archivo_mime: string;
  pdf_firmado_nombre?: string;
  tiene_pdf_firmado?: boolean;
  tiene_pdf_recibi?: boolean;
  pdf_sha256?: string;
  firma_titular?: string;
  firma_emisor?: string;
  firma_serie?: string;
  firma_valida_hasta?: string;
  firmado_en?: string;
  firma_entrega_titular?: string;
  firma_entrega_emisor?: string;
  firma_entrega_serie?: string;
  firma_entrega_valida_hasta?: string;
  firma_entrega_en?: string;
  tiene_firma_entrega?: boolean;
  estado: PedidoEstado;
  motivo_rechazo: string;
  numero_egreso: string;
  atendido_por: number | null;
  atendido_en: string | null;
  creado_en: string;
  solicitante_nombre: string;
  solicitante_username: string;
  atendido_por_nombre: string;
  items: PedidoItem[];
}

export interface PedidoAuditoriaEvent {
  id: number;
  pedido_id: number;
  usuario_id: number | null;
  accion: string;
  detalle: string;
  pdf_sha256: string;
  creado_en: string;
  usuario_nombre: string;
}

export interface VerifiedSignatureItem {
  index: number;
  coversEntireDocument: boolean;
  coversRevision: boolean;
  digestMatches: boolean;
  cryptographicSignatureValid: boolean;
  integrityOk: boolean;
  titular: string;
  emisor: string;
  serie: string;
  validaHasta: string;
  reason?: string;
}

export interface VerifyFirmaResponse {
  hasSignature: boolean;
  integrityOk: boolean;
  coversEntireDocument?: boolean;
  digestMatches?: boolean;
  cryptographicSignatureValid?: boolean;
  matchesStoredSha256?: boolean;
  pdfSha256?: string;
  storedSha256?: string;
  titular?: string;
  emisor?: string;
  serie?: string;
  validaHasta?: string;
  firmadoEn?: string;
  firmaEntregaTitular?: string;
  firmaEntregaEmisor?: string;
  firmaEntregaSerie?: string;
  firmaEntregaValidaHasta?: string;
  firmaEntregaEn?: string;
  signatureCount?: number;
  signatures?: VerifiedSignatureItem[];
  numero_pedido?: string;
  error?: string;
}

export interface ReportePedidoRow {
  id: number;
  numero_pedido: string;
  fecha_solicitud: string;
  solicitante: string;
  requirente: string;
  solicitud_numero: string;
  archivo_nombre: string;
  estado: PedidoEstado;
  numero_egreso: string;
  total_unidades: number;
  total_articulos: number;
  resumen_articulos: string;
  atendido_por: string;
}

export type ModuleKey =
  | 'dashboard'
  | 'productos'
  | 'categorias'
  | 'proveedores'
  | 'movimientos'
  | 'entradas'
  | 'salidas'
  | 'pedidos'
  | 'reportes'
  | 'usuarios';

export interface ImpresionPrinterStat {
  nombre: string;
  total_trabajos: number;
  total_paginas: number;
}

export interface ImpresionLote {
  id: number;
  archivo_nombre: string;
  subido_por: number | null;
  total_filas: number;
  total_paginas: number;
  filas_vinculadas: number;
  creado_en: string;
  subido_por_nombre: string;
  cloud_object_id?: number | null;
  object_key?: string;
  sha256?: string;
  tamano_bytes?: number;
}

export interface ImpresionRegistro {
  id: number;
  lote_id: number;
  usuario_id: number | null;
  usuario_reporte: string;
  cedula_reporte: string;
  correo_reporte: string;
  impresora: string;
  documento: string;
  paginas: number;
  copias: number;
  fecha: string;
  creado_en: string;
  archivo_nombre?: string;
  sistema_usuario_nombre?: string;
  sistema_username?: string;
  sistema_unidad?: string;
}

export interface ImpresionesAdminResponse {
  resumen: {
    total_trabajos: number;
    total_paginas: number;
    total_impresoras: number;
    usuarios_unicos: number;
    filas_vinculadas: number;
    total_archivos?: number;
  };
  ultimo_lote: ImpresionLote | null;
  lotes: ImpresionLote[];
  impresoras: ImpresionPrinterStat[];
  rows: ImpresionRegistro[];
}

export interface MisImpresionesArchivoResumen {
  id: number;
  archivo_nombre: string;
  creado_en: string;
  mis_trabajos: number;
  mis_paginas: number;
}

export interface MisImpresionesResponse {
  propietario?: {
    id: number;
    nombre_completo: string;
    username: string;
    cedula: string;
  };
  resumen: {
    total_trabajos: number;
    total_paginas: number;
    impresoras_usadas: number;
    total_archivos?: number;
  };
  archivos?: MisImpresionesArchivoResumen[];
  impresoras: ImpresionPrinterStat[];
  rows: ImpresionRegistro[];
}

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

export interface MonthlyGeneratedReportRow {
  id: number;
  periodo: string;
  anio: number;
  mes: number;
  formato: 'PDF' | 'EXCEL';
  titulo: string;
  nombre_archivo: string;
  cloud_object_id: number | null;
  object_key: string;
  sha256: string;
  tamano_bytes: number;
  total_items: number;
  generado_por_id: number | null;
  generado_por_nombre: string;
  creado_en: string;
  cloud_provider?: string;
  cloud_uri?: string;
  cloud_synced?: number;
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

export type CloudObjectCategory =
  | 'REPORTE_PDF'
  | 'REPORTE_EXCEL'
  | 'IMPRESIONES_EXCEL'
  | 'PEDIDO_ADJUNTO'
  | 'PEDIDO_FIRMADO'
  | 'PEDIDO_RECIBI'
  | 'REGISTRO_PEDIDO'
  | 'REGISTRO_ITEM'
  | 'ACCION_SISTEMA'
  | 'RESPALDO_DB';

export type CloudProviderKind = 'LOCAL_VAULT' | 'AWS_S3' | 'GCS' | 'AZURE_BLOB';

export interface CloudStorageObjectItem {
  id: number;
  object_key: string;
  categoria: CloudObjectCategory;
  entidad_tipo: string;
  entidad_id: string;
  nombre_archivo: string;
  mime_type: string;
  tamano_bytes: number;
  sha256: string;
  cloud_provider: CloudProviderKind;
  cloud_uri: string;
  cloud_synced: number;
  cloud_error: string;
  usuario_id: number | null;
  usuario_nombre: string;
  metadata_json: string;
  creado_en: string;
  actualizado_en: string;
}

export interface CloudArchiveResponse {
  resumen: {
    total_objetos: number;
    total_bytes: number;
    respaldados: number;
    provider: CloudProviderKind;
  };
  rows: CloudStorageObjectItem[];
}


