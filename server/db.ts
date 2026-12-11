import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  LOS_RIOS_CATEGORIES,
  LOS_RIOS_ITEMS,
  LOS_RIOS_REPORTE_META,
  LOS_RIOS_SECTIONS,
} from './los_rios_data.ts';
import {
  LOS_RIOS_DEC2025_ITEMS,
  LOS_RIOS_DEC2025_META,
  LOS_RIOS_DEC2025_SECTIONS,
} from './los_rios_dec2025_data.ts';
import { LOS_RIOS_2026_MONTHS } from './los_rios_2026_months_data.ts';
import { SERVIDORES_DIC_2026 } from './servidores_data.ts';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'inventario_db.sqlite');

function openHealthyDatabase(filePath: string): DatabaseSync {
  let candidate = new DatabaseSync(filePath);
  let needsRebuild = false;
  try {
    const check = candidate.prepare('PRAGMA quick_check(1);').get() as { quick_check?: string } | undefined;
    if (!check || String(check.quick_check || '').toLowerCase() !== 'ok') {
      needsRebuild = true;
    }
  } catch {
    needsRebuild = true;
  }

  if (needsRebuild) {
    console.warn('[DB] Se detectó corrupción en SQLite; reconstruyendo base limpia desde respaldo en la nube...');
    try {
      candidate.close();
    } catch {
      // Ignore close error on malformed handle
    }
    const stamp = Date.now();
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const target = `${filePath}${suffix}`;
      if (fs.existsSync(target)) {
        try {
          fs.renameSync(target, `${filePath}.corrupt_${stamp}${suffix}`);
        } catch {
          try {
            fs.rmSync(target, { force: true });
          } catch {
            // Ignore cleanup failure
          }
        }
      }
    }
    candidate = new DatabaseSync(filePath);
  }
  return candidate;
}

export const db = openHealthyDatabase(dbPath);

const uploadsDir = path.join(dataDir, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
const cloudVaultDir = path.join(dataDir, 'cloud_vault');
if (!fs.existsSync(cloudVaultDir)) {
  fs.mkdirSync(cloudVaultDir, { recursive: true });
}
export { uploadsDir, cloudVaultDir };

db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = DELETE;');
db.exec('PRAGMA synchronous = FULL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS usuarios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre_completo TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    rol TEXT NOT NULL CHECK (rol IN ('ADMIN', 'EMPLEADO')),
    activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS categorias (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL UNIQUE,
    descripcion TEXT NOT NULL DEFAULT '',
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS proveedores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    razon_social TEXT NOT NULL,
    ruc TEXT NOT NULL UNIQUE,
    telefono TEXT NOT NULL,
    correo TEXT NOT NULL,
    direccion TEXT NOT NULL,
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS productos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo TEXT NOT NULL UNIQUE,
    nombre TEXT NOT NULL,
    descripcion TEXT NOT NULL DEFAULT '',
    precio REAL NOT NULL CHECK (precio >= 0),
    stock_actual INTEGER NOT NULL DEFAULT 0 CHECK (stock_actual >= 0),
    stock_minimo INTEGER NOT NULL DEFAULT 5 CHECK (stock_minimo >= 0),
    categoria_id INTEGER NOT NULL,
    proveedor_id INTEGER NOT NULL,
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    actualizado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE RESTRICT,
    FOREIGN KEY (proveedor_id) REFERENCES proveedores(id) ON DELETE RESTRICT
  );

  CREATE TABLE IF NOT EXISTS entradas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    producto_id INTEGER NOT NULL,
    proveedor_id INTEGER NOT NULL,
    usuario_id INTEGER,
    cantidad INTEGER NOT NULL CHECK (cantidad > 0),
    precio_unitario REAL NOT NULL CHECK (precio_unitario >= 0),
    fecha_entrada TEXT NOT NULL,
    observacion TEXT NOT NULL DEFAULT '',
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE RESTRICT,
    FOREIGN KEY (proveedor_id) REFERENCES proveedores(id) ON DELETE RESTRICT,
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS salidas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    producto_id INTEGER NOT NULL,
    usuario_id INTEGER,
    cantidad INTEGER NOT NULL CHECK (cantidad > 0),
    motivo TEXT NOT NULL,
    destino TEXT NOT NULL DEFAULT '',
    fecha_salida TEXT NOT NULL,
    observacion TEXT NOT NULL DEFAULT '',
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE RESTRICT,
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS pedidos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    numero_pedido TEXT NOT NULL UNIQUE,
    usuario_id INTEGER NOT NULL,
    direccion_provincial TEXT NOT NULL DEFAULT 'DIRECCIÓN PROVINCIAL DE LOS RÍOS',
    requirente TEXT NOT NULL,
    solicitud_numero TEXT NOT NULL DEFAULT '',
    fecha_solicitud TEXT NOT NULL,
    observacion TEXT NOT NULL DEFAULT '',
    archivo_nombre TEXT NOT NULL DEFAULT '',
    archivo_ruta TEXT NOT NULL DEFAULT '',
    archivo_mime TEXT NOT NULL DEFAULT '',
    estado TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'DESPACHADO', 'RECHAZADO')),
    motivo_rechazo TEXT NOT NULL DEFAULT '',
    numero_egreso TEXT NOT NULL DEFAULT '',
    atendido_por INTEGER,
    atendido_en TEXT,
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE RESTRICT,
    FOREIGN KEY (atendido_por) REFERENCES usuarios(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS pedido_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pedido_id INTEGER NOT NULL,
    producto_id INTEGER NOT NULL,
    cantidad INTEGER NOT NULL CHECK (cantidad > 0),
    FOREIGN KEY (pedido_id) REFERENCES pedidos(id) ON DELETE CASCADE,
    FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE RESTRICT
  );
`);

// Safe migration: convert any legacy SOLICITANTE role to EMPLEADO and enforce CHECK (rol IN ('ADMIN', 'EMPLEADO'))
db.exec("UPDATE usuarios SET rol = 'EMPLEADO' WHERE rol NOT IN ('ADMIN', 'EMPLEADO');");
const userTableSql = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'usuarios'")
  .get() as { sql: string } | undefined;

if (userTableSql && userTableSql.sql.includes('SOLICITANTE')) {
  const existingUserCols = (db.prepare('PRAGMA table_info(usuarios)').all() as { name: string }[]).map(
    (c) => c.name
  );
  const optionalColDefs: [string, string][] = [
    ['cedula', "TEXT NOT NULL DEFAULT ''"],
    ['cargo', "TEXT NOT NULL DEFAULT ''"],
    ['unidad', "TEXT NOT NULL DEFAULT ''"],
    ['pendiente_activacion', 'INTEGER NOT NULL DEFAULT 0'],
    ['password_actualizada_en', "TEXT NOT NULL DEFAULT ''"],
    ['must_change_password', 'INTEGER NOT NULL DEFAULT 0'],
    ['firma_p12_ruta', "TEXT NOT NULL DEFAULT ''"],
    ['firma_p12_nombre', "TEXT NOT NULL DEFAULT ''"],
    ['firma_p12_actualizada_en', "TEXT NOT NULL DEFAULT ''"],
  ];
  const extraColsSql = optionalColDefs
    .filter(([col]) => existingUserCols.includes(col))
    .map(([col, def]) => `,\n      ${col} ${def}`)
    .join('');
  const copyCols = [
    'id',
    'nombre_completo',
    'username',
    'email',
    'password_hash',
    'rol',
    'activo',
    'creado_en',
    ...optionalColDefs.map(([col]) => col).filter((col) => existingUserCols.includes(col)),
  ].join(', ');

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE usuarios_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre_completo TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      rol TEXT NOT NULL CHECK (rol IN ('ADMIN', 'EMPLEADO')),
      activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
      creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))${extraColsSql}
    );
    INSERT INTO usuarios_new (${copyCols}) SELECT ${copyCols} FROM usuarios;
    DROP TABLE usuarios;
    ALTER TABLE usuarios_new RENAME TO usuarios;
    COMMIT;
  `);
  db.exec('PRAGMA foreign_keys = ON;');
}

// Idempotent column migrations for official Egreso voucher metadata
const salidasCols = db.prepare('PRAGMA table_info(salidas)').all() as { name: string }[];
const existingSalidaCols = new Set(salidasCols.map((c) => c.name));
const extraSalidaCols: [string, string][] = [
  ['numero_egreso', "TEXT NOT NULL DEFAULT ''"],
  ['direccion_provincial', "TEXT NOT NULL DEFAULT 'DIRECCIÓN PROVINCIAL DE LOS RÍOS'"],
  ['requirente', "TEXT NOT NULL DEFAULT ''"],
  ['recibe_nombre', "TEXT NOT NULL DEFAULT ''"],
  ['solicitud_numero', "TEXT NOT NULL DEFAULT ''"],
  ['fecha_solicitud', "TEXT NOT NULL DEFAULT ''"],
  ['entrega_nombre', "TEXT NOT NULL DEFAULT ''"],
];
for (const [col, def] of extraSalidaCols) {
  if (!existingSalidaCols.has(col)) {
    db.exec(`ALTER TABLE salidas ADD COLUMN ${col} ${def};`);
  }
}

// Idempotent column migrations for servidores / empleados metadata on usuarios
const usuariosCols = db.prepare('PRAGMA table_info(usuarios)').all() as { name: string }[];
const existingUsuarioCols = new Set(usuariosCols.map((c) => c.name));
const hadPendienteActivacion = existingUsuarioCols.has('pendiente_activacion');
const extraUsuarioCols: [string, string][] = [
  ['cedula', "TEXT NOT NULL DEFAULT ''"],
  ['cargo', "TEXT NOT NULL DEFAULT ''"],
  ['unidad', "TEXT NOT NULL DEFAULT ''"],
  ['pendiente_activacion', 'INTEGER NOT NULL DEFAULT 0'],
  ['password_actualizada_en', "TEXT NOT NULL DEFAULT ''"],
  ['must_change_password', 'INTEGER NOT NULL DEFAULT 0'],
  ['firma_p12_ruta', "TEXT NOT NULL DEFAULT ''"],
  ['firma_p12_nombre', "TEXT NOT NULL DEFAULT ''"],
  ['firma_p12_actualizada_en', "TEXT NOT NULL DEFAULT ''"],
  ['actualizado_en', "TEXT NOT NULL DEFAULT ''"],
];
for (const [col, def] of extraUsuarioCols) {
  if (!existingUsuarioCols.has(col)) {
    db.exec(`ALTER TABLE usuarios ADD COLUMN ${col} ${def};`);
  }
}

// Idempotent column migrations for productos (precio_compra, imagen_url)
const productosCols = db.prepare('PRAGMA table_info(productos)').all() as { name: string }[];
const existingProdCols = new Set(productosCols.map((c) => c.name));
if (!existingProdCols.has('precio_compra')) {
  db.exec('ALTER TABLE productos ADD COLUMN precio_compra REAL NOT NULL DEFAULT 0;');
  db.exec('UPDATE productos SET precio_compra = precio WHERE precio_compra = 0 AND precio > 0;');
}
if (!existingProdCols.has('imagen_url')) {
  db.exec("ALTER TABLE productos ADD COLUMN imagen_url TEXT NOT NULL DEFAULT '';");
}

// Stock adjustments audit table
db.exec(`
  CREATE TABLE IF NOT EXISTS ajustes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    producto_id INTEGER NOT NULL,
    usuario_id INTEGER,
    tipo TEXT NOT NULL CHECK (tipo IN ('INCREMENTO', 'DISMINUCION', 'CONTEO')),
    cantidad_anterior INTEGER NOT NULL,
    cantidad_ajuste INTEGER NOT NULL,
    cantidad_nueva INTEGER NOT NULL CHECK (cantidad_nueva >= 0),
    motivo TEXT NOT NULL,
    fecha_ajuste TEXT NOT NULL,
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE RESTRICT,
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
  );
`);

// Idempotent column migrations for digital signature & anti-duplicate metadata on pedidos
const pedidosCols = db.prepare('PRAGMA table_info(pedidos)').all() as { name: string }[];
const existingPedidoCols = new Set(pedidosCols.map((c) => c.name));
const extraPedidoCols: [string, string][] = [
  ['pdf_firmado_ruta', "TEXT NOT NULL DEFAULT ''"],
  ['pdf_recibi_ruta', "TEXT NOT NULL DEFAULT ''"],
  ['pdf_firmado_nombre', "TEXT NOT NULL DEFAULT ''"],
  ['pdf_sha256', "TEXT NOT NULL DEFAULT ''"],
  ['firma_titular', "TEXT NOT NULL DEFAULT ''"],
  ['firma_emisor', "TEXT NOT NULL DEFAULT ''"],
  ['firma_serie', "TEXT NOT NULL DEFAULT ''"],
  ['firma_valida_hasta', "TEXT NOT NULL DEFAULT ''"],
  ['firmado_en', "TEXT NOT NULL DEFAULT ''"],
  ['firma_entrega_titular', "TEXT NOT NULL DEFAULT ''"],
  ['firma_entrega_emisor', "TEXT NOT NULL DEFAULT ''"],
  ['firma_entrega_serie', "TEXT NOT NULL DEFAULT ''"],
  ['firma_entrega_valida_hasta', "TEXT NOT NULL DEFAULT ''"],
  ['firma_entrega_en', "TEXT NOT NULL DEFAULT ''"],
  ['request_nonce', "TEXT NOT NULL DEFAULT ''"],
];
for (const [col, def] of extraPedidoCols) {
  if (!existingPedidoCols.has(col)) {
    db.exec(`ALTER TABLE pedidos ADD COLUMN ${col} ${def};`);
  }
}

db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_pedidos_request_nonce_unique
  ON pedidos(request_nonce)
  WHERE request_nonce != '';
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS pedido_auditoria (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pedido_id INTEGER NOT NULL,
    usuario_id INTEGER,
    accion TEXT NOT NULL,
    detalle TEXT NOT NULL DEFAULT '',
    pdf_sha256 TEXT NOT NULL DEFAULT '',
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (pedido_id) REFERENCES pedidos(id) ON DELETE CASCADE,
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS solicitud_secuencias (
    anio INTEGER PRIMARY KEY,
    ultimo_numero INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS impresiones_lotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    archivo_nombre TEXT NOT NULL,
    subido_por INTEGER,
    total_filas INTEGER NOT NULL DEFAULT 0,
    total_paginas INTEGER NOT NULL DEFAULT 0,
    filas_vinculadas INTEGER NOT NULL DEFAULT 0,
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (subido_por) REFERENCES usuarios(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS impresiones_registros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lote_id INTEGER NOT NULL,
    usuario_id INTEGER,
    usuario_reporte TEXT NOT NULL,
    cedula_reporte TEXT NOT NULL DEFAULT '',
    correo_reporte TEXT NOT NULL DEFAULT '',
    impresora TEXT NOT NULL,
    documento TEXT NOT NULL DEFAULT '',
    paginas INTEGER NOT NULL DEFAULT 1 CHECK (paginas >= 0),
    copias INTEGER NOT NULL DEFAULT 1 CHECK (copias >= 0),
    fecha TEXT NOT NULL DEFAULT '',
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (lote_id) REFERENCES impresiones_lotes(id) ON DELETE CASCADE,
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_impresiones_usuario_id ON impresiones_registros(usuario_id);
  CREATE INDEX IF NOT EXISTS idx_impresiones_impresora ON impresiones_registros(impresora);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS servidores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_num INTEGER NOT NULL,
    cedula TEXT NOT NULL UNIQUE,
    nombres TEXT NOT NULL,
    apellidos TEXT NOT NULL,
    nombre_completo TEXT NOT NULL,
    cargo TEXT NOT NULL,
    unidad TEXT NOT NULL,
    correo TEXT NOT NULL,
    activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS auth_auditoria (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER,
    servidor_id INTEGER,
    accion TEXT NOT NULL,
    detalle TEXT NOT NULL DEFAULT '',
    estado TEXT NOT NULL DEFAULT 'EXITO',
    ip_origen TEXT NOT NULL DEFAULT '',
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL,
    FOREIGN KEY (servidor_id) REFERENCES servidores(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS notificaciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    pedido_id INTEGER,
    tipo TEXT NOT NULL CHECK (tipo IN ('ENTREGA_FIRMADA', 'PEDIDO_DESPACHADO', 'PEDIDO_RECHAZADO')),
    titulo TEXT NOT NULL,
    detalle TEXT NOT NULL DEFAULT '',
    numero_egreso TEXT NOT NULL DEFAULT '',
    leida INTEGER NOT NULL DEFAULT 0 CHECK (leida IN (0, 1)),
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
    FOREIGN KEY (pedido_id) REFERENCES pedidos(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_notificaciones_usuario_leida
    ON notificaciones(usuario_id, leida, id DESC);

  CREATE TABLE IF NOT EXISTS idempotency_keys (
    idempotency_key TEXT PRIMARY KEY,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    usuario_id INTEGER,
    status_code INTEGER NOT NULL,
    response_json TEXT NOT NULL,
    creado_en TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE INDEX IF NOT EXISTS idx_idempotency_creado_en
    ON idempotency_keys(creado_en);
`);

let txDepth = 0;

export function withTransaction<T>(fn: () => T): T {
  if (txDepth === 0) {
    db.exec('BEGIN IMMEDIATE;');
    txDepth = 1;
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if transaction already aborted
      }
      throw err;
    } finally {
      txDepth = 0;
    }
  }

  const spName = `sp_tx_${txDepth}`;
  txDepth += 1;
  db.exec(`SAVEPOINT ${spName};`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${spName};`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${spName};`);
      db.exec(`RELEASE SAVEPOINT ${spName};`);
    } catch {
      // Ignore savepoint rollback errors
    }
    throw err;
  } finally {
    txDepth -= 1;
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS reporte_mensual_periodos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    periodo TEXT NOT NULL UNIQUE,
    titulo_linea_1 TEXT NOT NULL,
    titulo_linea_2 TEXT NOT NULL,
    titulo_linea_3 TEXT NOT NULL,
    fuente_pdf TEXT NOT NULL DEFAULT '',
    total_items INTEGER NOT NULL DEFAULT 0,
    actualizado_en TEXT NOT NULL DEFAULT (datetime('now', '-5 hours'))
  );

  CREATE TABLE IF NOT EXISTS reporte_mensual_secciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    periodo TEXT NOT NULL,
    orden INTEGER NOT NULL,
    seccion_key TEXT NOT NULL,
    categoria_nombre TEXT NOT NULL,
    titulo_banner TEXT NOT NULL,
    tiene_total INTEGER NOT NULL DEFAULT 1,
    total_merge_cols TEXT NOT NULL DEFAULT 'A:G',
    tiene_barra_naranja INTEGER NOT NULL DEFAULT 1,
    total_saldo_contable REAL,
    total_valor_ingresos REAL,
    total_valor_contable REAL,
    total_valor_egresos REAL,
    total_saldo_contable_oct REAL,
    total_consumo_precio_total REAL,
    UNIQUE(periodo, seccion_key)
  );

  CREATE TABLE IF NOT EXISTS reporte_mensual_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    periodo TEXT NOT NULL,
    orden INTEGER NOT NULL,
    seccion_key TEXT NOT NULL,
    categoria_nombre TEXT NOT NULL,
    producto_id INTEGER,
    numero_fila TEXT NOT NULL,
    cta_mayor TEXT NOT NULL,
    codigo_producto TEXT NOT NULL,
    descripcion TEXT NOT NULL,
    unidad TEXT NOT NULL,
    saldo_sept REAL NOT NULL,
    precio_unitario REAL NOT NULL,
    precio_unitario_decimales INTEGER NOT NULL DEFAULT 2,
    saldo_contable REAL NOT NULL,
    ingresos_oct REAL NOT NULL,
    precio_ingreso REAL NOT NULL,
    precio_ingreso_decimales INTEGER NOT NULL DEFAULT 3,
    total_existencias REAL NOT NULL,
    valor_total_ingresos REAL NOT NULL,
    total_valor_contable REAL NOT NULL,
    precio_real REAL NOT NULL,
    egresos_oct REAL NOT NULL,
    valor_total_egresos REAL NOT NULL,
    saldo_items_oct REAL NOT NULL,
    saldo_contable_oct REAL NOT NULL,
    num_egreso_nota TEXT NOT NULL DEFAULT '',
    consumo_enero REAL,
    consumo_precio_unit REAL,
    consumo_precio_total REAL,
    row_highlight TEXT NOT NULL DEFAULT '',
    yellow_cols TEXT NOT NULL DEFAULT '[]',
    green_egreso INTEGER NOT NULL DEFAULT 0,
    green_nota INTEGER NOT NULL DEFAULT 0,
    UNIQUE(periodo, orden),
    FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_reporte_mensual_items_periodo ON reporte_mensual_items(periodo, orden);

  CREATE TABLE IF NOT EXISTS cloud_storage_objects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    object_key TEXT NOT NULL UNIQUE,
    categoria TEXT NOT NULL,
    entidad_tipo TEXT NOT NULL DEFAULT '',
    entidad_id TEXT NOT NULL DEFAULT '',
    nombre_archivo TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    tamano_bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL,
    local_vault_path TEXT NOT NULL,
    cloud_provider TEXT NOT NULL DEFAULT 'LOCAL_VAULT',
    cloud_uri TEXT NOT NULL DEFAULT '',
    cloud_synced INTEGER NOT NULL DEFAULT 1,
    cloud_error TEXT NOT NULL DEFAULT '',
    usuario_id INTEGER,
    usuario_nombre TEXT NOT NULL DEFAULT 'Sistema',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    creado_en TEXT NOT NULL DEFAULT (datetime('now', '-5 hours')),
    actualizado_en TEXT NOT NULL DEFAULT (datetime('now', '-5 hours'))
  );

  CREATE INDEX IF NOT EXISTS idx_cloud_storage_categoria ON cloud_storage_objects(categoria, creado_en DESC);

  CREATE TABLE IF NOT EXISTS reportes_mensuales_generados (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    periodo TEXT NOT NULL,
    anio INTEGER NOT NULL,
    mes INTEGER NOT NULL,
    formato TEXT NOT NULL CHECK (formato IN ('PDF', 'EXCEL')),
    titulo TEXT NOT NULL,
    nombre_archivo TEXT NOT NULL,
    cloud_object_id INTEGER,
    object_key TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    tamano_bytes INTEGER NOT NULL DEFAULT 0,
    total_items INTEGER NOT NULL DEFAULT 0,
    generado_por_id INTEGER,
    generado_por_nombre TEXT NOT NULL DEFAULT 'Sistema',
    creado_en TEXT NOT NULL DEFAULT (datetime('now', '-5 hours')),
    FOREIGN KEY (cloud_object_id) REFERENCES cloud_storage_objects(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_reportes_generados_periodo ON reportes_mensuales_generados(periodo, creado_en DESC);
`);

function ensureTableColumn(tableName: string, columnName: string, alterSql: string): void {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${alterSql};`);
  }
}

ensureTableColumn('reporte_mensual_periodos', 'col_headers_json', "col_headers_json TEXT NOT NULL DEFAULT '{}'");
ensureTableColumn('reporte_mensual_secciones', 'cell_overrides', "cell_overrides TEXT NOT NULL DEFAULT '{}'");
ensureTableColumn('reporte_mensual_items', 'cell_overrides', "cell_overrides TEXT NOT NULL DEFAULT '{}'");
ensureTableColumn('impresiones_lotes', 'cloud_object_id', 'cloud_object_id INTEGER');
ensureTableColumn('impresiones_lotes', 'object_key', "object_key TEXT NOT NULL DEFAULT ''");
ensureTableColumn('impresiones_lotes', 'sha256', "sha256 TEXT NOT NULL DEFAULT ''");
ensureTableColumn('impresiones_lotes', 'tamano_bytes', 'tamano_bytes INTEGER NOT NULL DEFAULT 0');
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_impresiones_lote_id ON impresiones_registros(lote_id);
  CREATE INDEX IF NOT EXISTS idx_impresiones_lotes_sha256 ON impresiones_lotes(sha256) WHERE sha256 != '';
`);

const LOS_RIOS_RUC = '1260000140001';
const LEGACY_SANTA_ELENA_RUC = '2460000140001';

db.exec(`
  CREATE TABLE IF NOT EXISTS app_migrations (
    key TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now', '-5 hours'))
  );
`);

const MIGRATION_KEY_V3 = 'los_rios_pdf_v3_sync';
const v3Applied = Boolean(
  db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(MIGRATION_KEY_V3)
);

const allDatasets = [
  {
    meta: LOS_RIOS_DEC2025_META,
    sections: LOS_RIOS_DEC2025_SECTIONS,
    items: LOS_RIOS_DEC2025_ITEMS,
  },
  ...LOS_RIOS_2026_MONTHS,
  {
    meta: LOS_RIOS_REPORTE_META,
    sections: LOS_RIOS_SECTIONS,
    items: LOS_RIOS_ITEMS,
  },
];

// Load Delegación Provincial de Los Ríos inventory if not yet imported (preserves usuarios)
const alreadyImported = db
  .prepare('SELECT id FROM proveedores WHERE ruc IN (?, ?)')
  .get(LOS_RIOS_RUC, LEGACY_SANTA_ELENA_RUC) as { id: number } | undefined;

export const dbWasFreshlySeeded = !alreadyImported;

if (!alreadyImported) {
  withTransaction(() => {
    db.exec('DELETE FROM entradas;');
    db.exec('DELETE FROM salidas;');
    db.exec('DELETE FROM productos;');
    db.exec('DELETE FROM categorias;');
    db.exec('DELETE FROM proveedores;');

    const insertCat = db.prepare('INSERT INTO categorias (nombre, descripcion) VALUES (?, ?)');
    for (const cat of LOS_RIOS_CATEGORIES) {
      insertCat.run(cat.nombre, cat.descripcion);
    }

    db.prepare(
      'INSERT INTO proveedores (razon_social, ruc, telefono, correo, direccion) VALUES (?, ?, ?, ?, ?)'
    ).run(
      'Delegación Provincial de Los Ríos — Bodega Central',
      LOS_RIOS_RUC,
      '052730100',
      'bodega.losrios@contraloria.gob.ec',
      'Dirección Provincial de Los Ríos'
    );
  });
} else {
  // Idempotent migration: replace any remaining Santa Elena geographic references with Los Ríos
  withTransaction(() => {
    db.prepare(`
      UPDATE proveedores
      SET razon_social = 'Delegación Provincial de Los Ríos — Bodega Central',
          ruc = ?,
          telefono = '052730100',
          correo = 'bodega.losrios@contraloria.gob.ec',
          direccion = 'Dirección Provincial de Los Ríos'
      WHERE ruc = ? OR LOWER(razon_social) LIKE '%santa elena%' OR LOWER(direccion) LIKE '%santa elena%'
    `).run(LOS_RIOS_RUC, LEGACY_SANTA_ELENA_RUC);

    db.exec(`
      UPDATE entradas
      SET observacion = REPLACE(observacion, 'Santa Elena', 'Los Ríos')
      WHERE LOWER(observacion) LIKE '%santa elena%';

      UPDATE salidas
      SET destino = 'Dirección Provincial de Los Ríos'
      WHERE LOWER(destino) LIKE '%santa elena%';

      UPDATE salidas
      SET direccion_provincial = 'DIRECCIÓN PROVINCIAL DE LOS RÍOS'
      WHERE UPPER(direccion_provincial) LIKE '%SANTA ELENA%';

      UPDATE reporte_mensual_periodos
      SET titulo_linea_1 = 'DELEGACIÓN PROVINCIAL DE LOS RÍOS'
      WHERE UPPER(titulo_linea_1) LIKE '%SANTA ELENA%';

      UPDATE reportes_mensuales_generados
      SET titulo = REPLACE(titulo, 'SANTA ELENA', 'LOS RÍOS'),
          nombre_archivo = REPLACE(nombre_archivo, 'SANTA_ELENA', 'LOS_RIOS')
      WHERE UPPER(titulo) LIKE '%SANTA ELENA%' OR UPPER(nombre_archivo) LIKE '%SANTA_ELENA%';
    `);
  });
}

if (!v3Applied) {
  // Drop immutability triggers temporarily so obsolete seed movements/items can be pruned safely
  db.exec(`
    DROP TRIGGER IF EXISTS trg_entradas_no_delete;
    DROP TRIGGER IF EXISTS trg_salidas_no_delete;
  `);

  withTransaction(() => {
    const upsertCat = db.prepare(`
      INSERT INTO categorias (nombre, descripcion) VALUES (?, ?)
      ON CONFLICT(nombre) DO UPDATE SET descripcion = excluded.descripcion
    `);
    for (const cat of LOS_RIOS_CATEGORIES) {
      upsertCat.run(cat.nombre, cat.descripcion);
    }

    const catRows = db.prepare('SELECT id, nombre FROM categorias').all() as { id: number; nombre: string }[];
    const catIdByName = new Map(catRows.map((c) => [c.nombre, c.id]));

    let provRow = db.prepare('SELECT id FROM proveedores WHERE ruc = ?').get(LOS_RIOS_RUC) as { id: number } | undefined;
    if (!provRow) {
      const insertedProvId = Number(
        db
          .prepare(
            'INSERT INTO proveedores (razon_social, ruc, telefono, correo, direccion) VALUES (?, ?, ?, ?, ?)'
          )
          .run(
            'Delegación Provincial de Los Ríos — Bodega Central',
            LOS_RIOS_RUC,
            '052730100',
            'bodega.losrios@contraloria.gob.ec',
            'Dirección Provincial de Los Ríos'
          ).lastInsertRowid
      );
      provRow = { id: insertedProvId };
    }

    const octCodeUsageCount = new Map<string, number>();
    const validUniqueCodes: string[] = [];
    const uniqueCodeByOrden = new Map<number, string>();
    for (const item of LOS_RIOS_ITEMS) {
      const count = (octCodeUsageCount.get(item.codigoOriginal) ?? 0) + 1;
      octCodeUsageCount.set(item.codigoOriginal, count);
      const uniqueCode = count === 1 ? item.codigoOriginal : `${item.codigoOriginal}-${count}`;
      validUniqueCodes.push(uniqueCode);
      uniqueCodeByOrden.set(item.orden, uniqueCode);
    }

    const validCodesSet = new Set(validUniqueCodes);
    const placeholders = validUniqueCodes.map(() => '?').join(', ');

    // Remove legacy seed movements and any movements tied to removed items
    db.exec(`
      DELETE FROM entradas
      WHERE observacion LIKE '%Respaldo Los Ríos%'
         OR observacion LIKE '%Santa Elena%';
      DELETE FROM salidas
      WHERE motivo LIKE '%Egreso de bodega (Octubre 2026)%';
    `);

    if (validUniqueCodes.length > 0) {
      db.prepare(`
        DELETE FROM entradas
        WHERE producto_id IN (SELECT id FROM productos WHERE codigo NOT IN (${placeholders}))
      `).run(...validUniqueCodes);
      db.prepare(`
        DELETE FROM salidas
        WHERE producto_id IN (SELECT id FROM productos WHERE codigo NOT IN (${placeholders}))
      `).run(...validUniqueCodes);
      db.prepare(`
        DELETE FROM ajustes
        WHERE producto_id IN (SELECT id FROM productos WHERE codigo NOT IN (${placeholders}))
      `).run(...validUniqueCodes);
      db.prepare(`
        DELETE FROM pedido_items
        WHERE producto_id IN (SELECT id FROM productos WHERE codigo NOT IN (${placeholders}))
      `).run(...validUniqueCodes);
      db.prepare(`DELETE FROM productos WHERE codigo NOT IN (${placeholders})`).run(...validUniqueCodes);
    }

    // Check post-Oct-2026 real movements so real stock reflects closing Oct 2026 + subsequent activity
    const inAfterOct = new Map(
      (
        db
          .prepare(
            "SELECT producto_id, COALESCE(SUM(cantidad), 0) AS qty FROM entradas WHERE fecha_entrada > '2026-10-31' GROUP BY producto_id"
          )
          .all() as { producto_id: number; qty: number }[]
      ).map((r) => [r.producto_id, r.qty])
    );
    const outAfterOct = new Map(
      (
        db
          .prepare(
            "SELECT producto_id, COALESCE(SUM(cantidad), 0) AS qty FROM salidas WHERE COALESCE(NULLIF(TRIM(fecha_solicitud), ''), fecha_salida) > '2026-10-31' GROUP BY producto_id"
          )
          .all() as { producto_id: number; qty: number }[]
      ).map((r) => [r.producto_id, r.qty])
    );
    const adjAfterOct = new Map(
      (
        db
          .prepare(
            "SELECT producto_id, COALESCE(SUM(cantidad_nueva - cantidad_anterior), 0) AS delta FROM ajustes WHERE fecha_ajuste > '2026-10-31' GROUP BY producto_id"
          )
          .all() as { producto_id: number; delta: number }[]
      ).map((r) => [r.producto_id, r.delta])
    );

    const findProdByCodigo = db.prepare('SELECT id FROM productos WHERE codigo = ?');
    const insertProd = db.prepare(`
      INSERT INTO productos (codigo, nombre, descripcion, precio, precio_compra, stock_actual, stock_minimo, categoria_id, proveedor_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateProd = db.prepare(`
      UPDATE productos
      SET nombre = ?, descripcion = ?, precio = ?, precio_compra = ?, stock_actual = ?,
          stock_minimo = ?, categoria_id = ?, proveedor_id = ?, actualizado_en = datetime('now', 'localtime')
      WHERE id = ?
    `);

    const prodIdByCodigo = new Map<string, number>();
    for (const item of LOS_RIOS_ITEMS) {
      const uniqueCode = uniqueCodeByOrden.get(item.orden)!;
      if (!validCodesSet.has(uniqueCode)) continue;
      const catId = catIdByName.get(item.categoria);
      if (!catId) continue;

      const stockMinimo = item.categoria.toUpperCase().includes('IMPRESIÓN') ? 2 : 5;
      const descParts = [
        `Unidad: ${item.unidad}`,
        `Cta. Mayor: ${item.ctaMayor}`,
        uniqueCode !== item.codigoOriginal ? `Cód. original: ${item.codigoOriginal}` : '',
        item.nota ? item.nota : '',
      ].filter(Boolean);

      const precioCompra = item.precioIngreso > 0 ? item.precioIngreso : item.precioUnitario;
      const precioVenta = item.precioReal > 0 ? item.precioReal : item.precioUnitario;
      const existingProd = findProdByCodigo.get(uniqueCode) as { id: number } | undefined;

      if (existingProd) {
        const netStock = Math.max(
          0,
          item.stockOct +
            (inAfterOct.get(existingProd.id) ?? 0) -
            (outAfterOct.get(existingProd.id) ?? 0) +
            (adjAfterOct.get(existingProd.id) ?? 0)
        );
        updateProd.run(
          item.nombre,
          descParts.join(' · '),
          precioVenta,
          precioCompra,
          netStock,
          stockMinimo,
          catId,
          provRow.id,
          existingProd.id
        );
        prodIdByCodigo.set(uniqueCode, existingProd.id);
      } else {
        const insertedId = Number(
          insertProd.run(
            uniqueCode,
            item.nombre,
            descParts.join(' · '),
            precioVenta,
            precioCompra,
            item.stockOct,
            stockMinimo,
            catId,
            provRow.id
          ).lastInsertRowid
        );
        prodIdByCodigo.set(uniqueCode, insertedId);
      }
    }

    const upsertPeriod = db.prepare(`
      INSERT INTO reporte_mensual_periodos (
        periodo, titulo_linea_1, titulo_linea_2, titulo_linea_3, fuente_pdf, total_items, col_headers_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(periodo) DO UPDATE SET
        titulo_linea_1 = excluded.titulo_linea_1,
        titulo_linea_2 = excluded.titulo_linea_2,
        titulo_linea_3 = excluded.titulo_linea_3,
        fuente_pdf = excluded.fuente_pdf,
        total_items = excluded.total_items,
        col_headers_json = excluded.col_headers_json,
        actualizado_en = datetime('now', '-5 hours')
    `);

    const upsertSection = db.prepare(`
      INSERT INTO reporte_mensual_secciones (
        periodo, orden, seccion_key, categoria_nombre, titulo_banner,
        tiene_total, total_merge_cols, tiene_barra_naranja,
        total_saldo_contable, total_valor_ingresos, total_valor_contable,
        total_valor_egresos, total_saldo_contable_oct, total_consumo_precio_total,
        cell_overrides
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(periodo, seccion_key) DO UPDATE SET
        orden = excluded.orden,
        categoria_nombre = excluded.categoria_nombre,
        titulo_banner = excluded.titulo_banner,
        tiene_total = excluded.tiene_total,
        total_merge_cols = excluded.total_merge_cols,
        tiene_barra_naranja = excluded.tiene_barra_naranja,
        total_saldo_contable = excluded.total_saldo_contable,
        total_valor_ingresos = excluded.total_valor_ingresos,
        total_valor_contable = excluded.total_valor_contable,
        total_valor_egresos = excluded.total_valor_egresos,
        total_saldo_contable_oct = excluded.total_saldo_contable_oct,
        total_consumo_precio_total = excluded.total_consumo_precio_total,
        cell_overrides = excluded.cell_overrides
    `);

    const upsertMonthlyItem = db.prepare(`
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
      ON CONFLICT(periodo, orden) DO UPDATE SET
        seccion_key = excluded.seccion_key,
        categoria_nombre = excluded.categoria_nombre,
        producto_id = excluded.producto_id,
        numero_fila = excluded.numero_fila,
        cta_mayor = excluded.cta_mayor,
        codigo_producto = excluded.codigo_producto,
        descripcion = excluded.descripcion,
        unidad = excluded.unidad,
        saldo_sept = excluded.saldo_sept,
        precio_unitario = excluded.precio_unitario,
        precio_unitario_decimales = excluded.precio_unitario_decimales,
        saldo_contable = excluded.saldo_contable,
        ingresos_oct = excluded.ingresos_oct,
        precio_ingreso = excluded.precio_ingreso,
        precio_ingreso_decimales = excluded.precio_ingreso_decimales,
        total_existencias = excluded.total_existencias,
        valor_total_ingresos = excluded.valor_total_ingresos,
        total_valor_contable = excluded.total_valor_contable,
        precio_real = excluded.precio_real,
        egresos_oct = excluded.egresos_oct,
        valor_total_egresos = excluded.valor_total_egresos,
        saldo_items_oct = excluded.saldo_items_oct,
        saldo_contable_oct = excluded.saldo_contable_oct,
        num_egreso_nota = excluded.num_egreso_nota,
        consumo_enero = excluded.consumo_enero,
        consumo_precio_unit = excluded.consumo_precio_unit,
        consumo_precio_total = excluded.consumo_precio_total,
        row_highlight = excluded.row_highlight,
        yellow_cols = excluded.yellow_cols,
        green_egreso = excluded.green_egreso,
        green_nota = excluded.green_nota,
        cell_overrides = excluded.cell_overrides
    `);

    const pruneExtraItems = db.prepare('DELETE FROM reporte_mensual_items WHERE periodo = ? AND orden > ?');

    for (const ds of allDatasets) {
      const periodo = ds.meta.periodo;
      upsertPeriod.run(
        periodo,
        ds.meta.tituloLinea1,
        ds.meta.tituloLinea2,
        ds.meta.tituloLinea3,
        ds.meta.fuentePdf,
        ds.items.length,
        JSON.stringify(ds.meta.colHeaders ?? {})
      );

      for (const sec of ds.sections) {
        upsertSection.run(
          periodo,
          sec.orden,
          sec.key,
          sec.categoriaNombre,
          sec.headerBanner,
          sec.tieneTotal ? 1 : 0,
          sec.totalMergeCols,
          sec.tieneBarraNaranja ? 1 : 0,
          sec.totales ? sec.totales.saldoContable : null,
          sec.totales ? sec.totales.valorTotalIngresos : null,
          sec.totales ? sec.totales.totalValorContable : null,
          sec.totales ? sec.totales.valorTotalEgresos : null,
          sec.totales ? sec.totales.saldoContableOct : null,
          sec.totales ? sec.totales.consumoPrecioTotal : null,
          JSON.stringify(sec.totalOverrides ?? {})
        );
      }

      const codeCount = new Map<string, number>();
      for (const item of ds.items) {
        const count = (codeCount.get(item.codigoOriginal) ?? 0) + 1;
        codeCount.set(item.codigoOriginal, count);
        const uniqueCode = count === 1 ? item.codigoOriginal : `${item.codigoOriginal}-${count}`;
        const prodId = prodIdByCodigo.get(uniqueCode) ?? null;

        upsertMonthlyItem.run(
          periodo,
          item.orden,
          item.seccionKey,
          item.categoria,
          prodId,
          item.no,
          item.ctaMayor,
          item.codigoOriginal,
          item.nombre,
          item.unidad,
          item.saldoSept,
          item.precioUnitario,
          item.precioUnitarioDecimales,
          item.saldoContable,
          item.ingresosOct,
          item.precioIngreso,
          item.precioIngresoDecimales,
          item.totalExistencias,
          item.valorTotalIngresos,
          item.totalValorContable,
          item.precioReal,
          item.egresosOct,
          item.valorTotalEgresos,
          item.saldoItemsOct,
          item.saldoContableOct,
          item.numEgresoNota,
          item.consumoEnero,
          item.consumoPrecioUnit,
          item.consumoPrecioTotal,
          item.rowHighlight ?? '',
          JSON.stringify(item.yellowCols ?? []),
          item.greenEgreso ? 1 : 0,
          item.greenNota ? 1 : 0,
          JSON.stringify(item.cellOverrides ?? {})
        );
      }

      pruneExtraItems.run(periodo, ds.items.length);
    }

    // Also fix any user-created period headers whose CONSUMO still says ENERO from an earlier version
    const extraStoredPeriods = db
      .prepare('SELECT periodo, col_headers_json FROM reporte_mensual_periodos')
      .all() as { periodo: string; col_headers_json: string }[];
    const spanishMonths = [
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
    const updHeaders = db.prepare('UPDATE reporte_mensual_periodos SET col_headers_json = ? WHERE periodo = ?');
    for (const pRow of extraStoredPeriods) {
      if (allDatasets.some((ds) => ds.meta.periodo === pRow.periodo)) continue;
      const [yStr, mStr] = pRow.periodo.split('-');
      const mIdx = Number(mStr) - 1;
      const monthName = spanishMonths[mIdx];
      if (!monthName || !yStr) continue;
      try {
        const parsed = JSON.parse(pRow.col_headers_json || '{}') as Record<string, string>;
        parsed.consumo = `CONSUMO\n${monthName}\n${yStr}`;
        updHeaders.run(JSON.stringify(parsed), pRow.periodo);
      } catch {
        // Ignore malformed col_headers_json
      }
    }

    db.prepare('INSERT OR IGNORE INTO app_migrations (key) VALUES (?)').run(MIGRATION_KEY_V3);
  });
}

function normalizeEmailToken(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ñ/g, 'n')
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)[0] || 'servidor';
}

function hashSeedPassword(): string {
  const randomSecret = crypto.randomBytes(24).toString('hex');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(randomSecret, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

// Idempotently load all 29 Servidores Públicas / Empleados from LISTADO_DE_SERVIDORES_DIC_2026
withTransaction(() => {
  const findServidorByCedula = db.prepare('SELECT id FROM servidores WHERE cedula = ?');
  const insertServidor = db.prepare(`
    INSERT INTO servidores (item_num, cedula, nombres, apellidos, nombre_completo, cargo, unidad, correo, activo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const updateServidor = db.prepare(`
    UPDATE servidores
    SET item_num = ?,
        nombres = COALESCE(NULLIF(nombres, ''), ?),
        apellidos = COALESCE(NULLIF(apellidos, ''), ?),
        nombre_completo = COALESCE(NULLIF(nombre_completo, ''), ?),
        cargo = COALESCE(NULLIF(cargo, ''), ?),
        unidad = COALESCE(NULLIF(unidad, ''), ?)
    WHERE cedula = ?
  `);

  const findUserByUsernameOrEmail = db.prepare(
    'SELECT id FROM usuarios WHERE username = ? OR email = ? OR cedula = ?'
  );
  const updateUserMetadata = db.prepare(`
    UPDATE usuarios
    SET cedula = COALESCE(NULLIF(cedula, ''), ?),
        cargo = COALESCE(NULLIF(cargo, ''), ?),
        unidad = COALESCE(NULLIF(unidad, ''), ?)
    WHERE id = ?
  `);
  const insertUser = db.prepare(`
    INSERT INTO usuarios (nombre_completo, username, email, password_hash, rol, activo, cedula, cargo, unidad, pendiente_activacion)
    VALUES (?, ?, ?, ?, 'EMPLEADO', 1, ?, ?, ?, 1)
  `);

  for (const s of SERVIDORES_DIC_2026) {
    const fullName = `${s.nombres} ${s.apellidos}`.replace(/\s+/g, ' ').trim();
    const first = normalizeEmailToken(s.nombres);
    const last = normalizeEmailToken(s.apellidos);
    let candidateEmail = `${first}.${last}@contraloria.gob.ec`;
    const emailConflict = db
      .prepare('SELECT id, cedula FROM usuarios WHERE email = ? AND cedula != ?')
      .get(candidateEmail, s.cedula) as { id: number; cedula: string } | undefined;
    if (emailConflict) {
      candidateEmail = `${first}.${last}.${s.cedula.slice(-4)}@contraloria.gob.ec`;
    }

    const existingServ = findServidorByCedula.get(s.cedula) as { id: number } | undefined;
    if (!existingServ) {
      insertServidor.run(s.item, s.cedula, s.nombres, s.apellidos, fullName, s.cargo, s.unidad, candidateEmail);
    } else {
      updateServidor.run(s.item, s.nombres, s.apellidos, fullName, s.cargo, s.unidad, s.cedula);
    }

    const existingUser = findUserByUsernameOrEmail.get(s.cedula, candidateEmail, s.cedula) as
      | { id: number }
      | undefined;
    if (!existingUser) {
      insertUser.run(
        fullName,
        s.cedula,
        candidateEmail,
        hashSeedPassword(),
        s.cedula,
        s.cargo,
        s.unidad
      );
    } else {
      updateUserMetadata.run(s.cedula, s.cargo, s.unidad, existingUser.id);
    }
  }

  if (!hadPendienteActivacion) {
    db.exec(`
      UPDATE usuarios
      SET pendiente_activacion = 1
      WHERE rol = 'EMPLEADO'
        AND cedula != ''
        AND username = cedula
        AND password_actualizada_en = ''
        AND EXISTS (SELECT 1 FROM servidores s WHERE s.cedula = usuarios.cedula)
        AND NOT EXISTS (SELECT 1 FROM pedidos p WHERE p.usuario_id = usuarios.id);
    `);
  }
});

// Immutability triggers: permanent cloud and ingreso/egreso history cannot be deleted
db.exec(`
  CREATE TRIGGER IF NOT EXISTS trg_entradas_no_delete BEFORE DELETE ON entradas
  BEGIN
    SELECT RAISE(ABORT, 'Los registros de ingresos son permanentes y no pueden eliminarse.');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_salidas_no_delete BEFORE DELETE ON salidas
  BEGIN
    SELECT RAISE(ABORT, 'Los registros de egresos son permanentes y no pueden eliminarse.');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_cloud_objects_no_delete BEFORE DELETE ON cloud_storage_objects
  BEGIN
    SELECT RAISE(ABORT, 'Los registros almacenados en la nube son inmutables y no pueden eliminarse.');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_impresiones_lotes_no_delete BEFORE DELETE ON impresiones_lotes
  BEGIN
    SELECT RAISE(ABORT, 'Los archivos Excel de impresiones son permanentes y no pueden eliminarse.');
  END;

  CREATE TRIGGER IF NOT EXISTS trg_impresiones_registros_no_delete BEFORE DELETE ON impresiones_registros
  BEGIN
    SELECT RAISE(ABORT, 'Los registros de impresiones son permanentes y no pueden eliminarse.');
  END;
`);

const MIGRATION_KEY_MASKIN = 'rename_cinta_papel_maskin_v1';
const maskinApplied = Boolean(
  db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(MIGRATION_KEY_MASKIN)
);
if (!maskinApplied) {
  withTransaction(() => {
    db.prepare(
      `UPDATE productos
       SET nombre = 'MASKIN DE 3/4 PULG. X 40 YARDAS MULTIUSO',
           actualizado_en = datetime('now', 'localtime')
       WHERE UPPER(TRIM(nombre)) = 'CINTA DE PAPEL'`
    ).run();
    db.prepare(
      `UPDATE reporte_mensual_items
       SET descripcion = 'MASKIN DE 3/4 PULG. X 40 YARDAS MULTIUSO'
       WHERE UPPER(TRIM(descripcion)) = 'CINTA DE PAPEL'`
    ).run();
    db.prepare('INSERT OR IGNORE INTO app_migrations (key) VALUES (?)').run(MIGRATION_KEY_MASKIN);
  });
  db.exec('PRAGMA wal_checkpoint(PASSIVE);');
}

