import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cloudVaultDir, db, dbWasFreshlySeeded, uploadsDir, withTransaction } from './db.ts';
import { getEcuadorDateTimeSql, getEcuadorFileStamp, getEcuadorIsoString } from './ecuadorTime.ts';
import { parseImpresionesExcel, relinkImpresionesRegistrosToUsers } from './impresionesService.ts';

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
  | 'RESPALDO_DB'
  | 'USUARIOS_CREDENCIALES';

export type CloudProviderKind = 'LOCAL_VAULT' | 'AWS_S3' | 'GCS' | 'AZURE_BLOB';

export interface CloudStorageObjectRow {
  id: number;
  object_key: string;
  categoria: CloudObjectCategory;
  entidad_tipo: string;
  entidad_id: string;
  nombre_archivo: string;
  mime_type: string;
  tamano_bytes: number;
  sha256: string;
  local_vault_path: string;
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

export interface ArchiveObjectInput {
  objectKey: string;
  buffer: Buffer;
  categoria: CloudObjectCategory;
  entidadTipo: string;
  entidadId: string | number;
  nombreArchivo: string;
  mimeType: string;
  usuarioId?: number | null;
  usuarioNombre?: string;
  metadata?: Record<string, unknown>;
}

function sanitizeObjectKey(rawKey: string): string {
  const normalized = rawKey
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim().replace(/[^a-zA-Z0-9._-]/g, '_'))
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
  if (!normalized) {
    throw new Error('Clave de objeto en la nube inválida.');
  }
  return normalized;
}

function resolveVaultFilePath(safeKey: string): string {
  const target = path.resolve(cloudVaultDir, safeKey);
  if (!target.startsWith(cloudVaultDir + path.sep)) {
    throw new Error('Ruta de bóveda fuera del directorio autorizado.');
  }
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return target;
}

export function getConfiguredCloudProvider(): CloudProviderKind {
  const mode = (process.env.CLOUD_STORAGE_PROVIDER || 'local').trim().toLowerCase();
  if (mode === 's3' && process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY) {
    return 'AWS_S3';
  }
  if (mode === 'gcs' && process.env.GCS_BUCKET) {
    return 'GCS';
  }
  if (
    mode === 'azure' &&
    process.env.AZURE_STORAGE_ACCOUNT &&
    process.env.AZURE_STORAGE_KEY &&
    process.env.AZURE_STORAGE_CONTAINER
  ) {
    return 'AZURE_BLOB';
  }
  return 'LOCAL_VAULT';
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

async function getGcsAccessToken(): Promise<string> {
  if (process.env.GCS_ACCESS_TOKEN?.trim()) {
    return process.env.GCS_ACCESS_TOKEN.trim();
  }
  const resp = await fetch(
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
    { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(3000) }
  );
  if (!resp.ok) {
    throw new Error(`No se pudo obtener token de Google Cloud Storage (${resp.status}).`);
  }
  const json = (await resp.json()) as { access_token?: string };
  if (!json.access_token) {
    throw new Error('Respuesta de token GCS sin access_token.');
  }
  return json.access_token;
}

async function uploadToAwsS3(safeKey: string, buffer: Buffer, mimeType: string): Promise<string> {
  const bucket = process.env.S3_BUCKET!.trim();
  const region = (process.env.S3_REGION || 'us-east-1').trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID!.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY!.trim();
  const customEndpoint = (process.env.S3_ENDPOINT || '').trim();

  const host = customEndpoint
    ? new URL(customEndpoint).host
    : `${bucket}.s3.${region}.amazonaws.com`;
  const protocol = customEndpoint ? new URL(customEndpoint).protocol : 'https:';
  const canonicalUri = customEndpoint
    ? `/${bucket}/${safeKey.split('/').map(encodeURIComponent).join('/')}`
    : `/${safeKey.split('/').map(encodeURIComponent).join('/')}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(buffer);

  const canonicalHeaders =
    `content-type:${mimeType}\n` +
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    'PUT',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256(kSigning, stringToSign).toString('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const url = `${protocol}//${host}${canonicalUri}`;

  const resp = await fetch(url, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    },
    body: new Uint8Array(buffer),
    signal: AbortSignal.timeout(15000),
  });

  if (!resp.ok) {
    throw new Error(`AWS S3 respondió HTTP ${resp.status}`);
  }
  return `s3://${bucket}/${safeKey}`;
}

async function uploadToGcs(safeKey: string, buffer: Buffer, mimeType: string): Promise<string> {
  const bucket = process.env.GCS_BUCKET!.trim();
  const token = await getGcsAccessToken();
  const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(safeKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': mimeType,
    },
    body: new Uint8Array(buffer),
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) {
    throw new Error(`Google Cloud Storage respondió HTTP ${resp.status}`);
  }
  return `gs://${bucket}/${safeKey}`;
}

async function uploadToAzureBlob(safeKey: string, buffer: Buffer, mimeType: string): Promise<string> {
  const account = process.env.AZURE_STORAGE_ACCOUNT!.trim();
  const keyB64 = process.env.AZURE_STORAGE_KEY!.trim();
  const container = process.env.AZURE_STORAGE_CONTAINER!.trim();
  const xMsDate = new Date().toUTCString();
  const xMsVersion = '2021-08-06';
  const canonicalResource = `/${account}/${container}/${safeKey}`;
  const canonicalHeaders = `x-ms-blob-type:BlockBlob\nx-ms-date:${xMsDate}\nx-ms-version:${xMsVersion}\n`;
  const stringToSign = [
    'PUT',
    '',
    '',
    String(buffer.length),
    '',
    mimeType,
    '',
    '',
    '',
    '',
    '',
    '',
    canonicalHeaders + canonicalResource,
  ].join('\n');

  const sig = crypto
    .createHmac('sha256', Buffer.from(keyB64, 'base64'))
    .update(stringToSign, 'utf8')
    .digest('base64');

  const url = `https://${account}.blob.core.windows.net/${encodeURIComponent(container)}/${safeKey
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  const resp = await fetch(url, {
    method: 'PUT',
    headers: {
      'x-ms-blob-type': 'BlockBlob',
      'x-ms-date': xMsDate,
      'x-ms-version': xMsVersion,
      'Content-Type': mimeType,
      Authorization: `SharedKey ${account}:${sig}`,
    },
    body: new Uint8Array(buffer),
    signal: AbortSignal.timeout(15000),
  });

  if (!resp.ok) {
    throw new Error(`Azure Blob Storage respondió HTTP ${resp.status}`);
  }
  return `https://${account}.blob.core.windows.net/${container}/${safeKey}`;
}

async function replicateToExternalCloud(
  provider: CloudProviderKind,
  safeKey: string,
  buffer: Buffer,
  mimeType: string
): Promise<{ cloudUri: string; synced: number; error: string }> {
  if (provider === 'LOCAL_VAULT') {
    return { cloudUri: `vault://${safeKey}`, synced: 1, error: '' };
  }
  try {
    if (provider === 'AWS_S3') {
      const uri = await uploadToAwsS3(safeKey, buffer, mimeType);
      return { cloudUri: uri, synced: 1, error: '' };
    }
    if (provider === 'GCS') {
      const uri = await uploadToGcs(safeKey, buffer, mimeType);
      return { cloudUri: uri, synced: 1, error: '' };
    }
    if (provider === 'AZURE_BLOB') {
      const uri = await uploadToAzureBlob(safeKey, buffer, mimeType);
      return { cloudUri: uri, synced: 1, error: '' };
    }
    return { cloudUri: `vault://${safeKey}`, synced: 1, error: '' };
  } catch (err) {
    return {
      cloudUri: `vault://${safeKey}`,
      synced: 0,
      error: err instanceof Error ? err.message.slice(0, 240) : 'Error de replicación en nube externa',
    };
  }
}

async function downloadFromAwsS3(safeKey: string): Promise<Buffer> {
  const bucket = process.env.S3_BUCKET!.trim();
  const region = (process.env.S3_REGION || 'us-east-1').trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID!.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY!.trim();
  const customEndpoint = (process.env.S3_ENDPOINT || '').trim();

  const host = customEndpoint
    ? new URL(customEndpoint).host
    : `${bucket}.s3.${region}.amazonaws.com`;
  const protocol = customEndpoint ? new URL(customEndpoint).protocol : 'https:';
  const canonicalUri = customEndpoint
    ? `/${bucket}/${safeKey.split('/').map(encodeURIComponent).join('/')}`
    : `/${safeKey.split('/').map(encodeURIComponent).join('/')}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex('');

  const canonicalHeaders =
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    'GET',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256(kSigning, stringToSign).toString('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const url = `${protocol}//${host}${canonicalUri}`;

  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) {
    throw new Error(`AWS S3 GET respondió HTTP ${resp.status}`);
  }
  return Buffer.from(await resp.arrayBuffer());
}

async function downloadFromGcs(safeKey: string): Promise<Buffer> {
  const bucket = process.env.GCS_BUCKET!.trim();
  const token = await getGcsAccessToken();
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(safeKey)}?alt=media`;
  const resp = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) {
    throw new Error(`GCS GET respondió HTTP ${resp.status}`);
  }
  return Buffer.from(await resp.arrayBuffer());
}

async function downloadFromAzureBlob(safeKey: string): Promise<Buffer> {
  const account = process.env.AZURE_STORAGE_ACCOUNT!.trim();
  const keyB64 = process.env.AZURE_STORAGE_KEY!.trim();
  const container = process.env.AZURE_STORAGE_CONTAINER!.trim();
  const xMsDate = new Date().toUTCString();
  const xMsVersion = '2021-08-06';
  const canonicalResource = `/${account}/${container}/${safeKey}`;
  const canonicalHeaders = `x-ms-date:${xMsDate}\nx-ms-version:${xMsVersion}\n`;
  const stringToSign = [
    'GET',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    canonicalHeaders + canonicalResource,
  ].join('\n');

  const sig = crypto
    .createHmac('sha256', Buffer.from(keyB64, 'base64'))
    .update(stringToSign, 'utf8')
    .digest('base64');

  const url = `https://${account}.blob.core.windows.net/${encodeURIComponent(container)}/${safeKey
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      'x-ms-date': xMsDate,
      'x-ms-version': xMsVersion,
      Authorization: `SharedKey ${account}:${sig}`,
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) {
    throw new Error(`Azure Blob GET respondió HTTP ${resp.status}`);
  }
  return Buffer.from(await resp.arrayBuffer());
}

async function downloadFromExternalCloud(provider: CloudProviderKind, safeKey: string): Promise<Buffer | null> {
  if (provider === 'LOCAL_VAULT') return null;
  try {
    if (provider === 'AWS_S3') return await downloadFromAwsS3(safeKey);
    if (provider === 'GCS') return await downloadFromGcs(safeKey);
    if (provider === 'AZURE_BLOB') return await downloadFromAzureBlob(safeKey);
    return null;
  } catch {
    return null;
  }
}

export function writeAtomicBuffer(destPath: string, buffer: Buffer): void {
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpFile = `${destPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmpFile, 'w');
  try {
    let offset = 0;
    while (offset < buffer.length) {
      offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
    }
    try {
      fs.fsyncSync(fd);
    } catch {
      // Some virtual filesystems do not support fsync; ignore non-fatal fsync errors
    }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpFile, destPath);
}

const pendingCloudWrites = new Set<Promise<unknown>>();
let autoBackupTimer: ReturnType<typeof setTimeout> | null = null;
let autoBackupRunning: Promise<void> | null = null;
let lastAutoBackupActor: { usuarioId: number | null; usuarioNombre: string } = {
  usuarioId: null,
  usuarioNombre: 'Sistema',
};

function trackCloudWrite<T>(promise: Promise<T>): Promise<T> {
  pendingCloudWrites.add(promise);
  void promise.finally(() => {
    pendingCloudWrites.delete(promise);
  });
  return promise;
}

export async function archiveObjectToCloud(input: ArchiveObjectInput): Promise<CloudStorageObjectRow> {
  const safeKey = sanitizeObjectKey(input.objectKey);
  const vaultFile = resolveVaultFilePath(safeKey);
  const relativeVaultPath = path.relative(cloudVaultDir, vaultFile);
  const digest = sha256Hex(input.buffer);

  // Atomic durable write into local replicated vault
  writeAtomicBuffer(vaultFile, input.buffer);

  const provider = getConfiguredCloudProvider();
  const replication = await replicateToExternalCloud(provider, safeKey, input.buffer, input.mimeType);

  const metadataJson = JSON.stringify(input.metadata ?? {});
  const safeFilename = path.basename(input.nombreArchivo || safeKey).slice(0, 220);
  const ecuadorNow = getEcuadorDateTimeSql();

  db.prepare(`
    INSERT INTO cloud_storage_objects (
      object_key, categoria, entidad_tipo, entidad_id, nombre_archivo, mime_type,
      tamano_bytes, sha256, local_vault_path, cloud_provider, cloud_uri, cloud_synced, cloud_error,
      usuario_id, usuario_nombre, metadata_json, creado_en, actualizado_en
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(object_key) DO UPDATE SET
      categoria = excluded.categoria,
      entidad_tipo = excluded.entidad_tipo,
      entidad_id = excluded.entidad_id,
      nombre_archivo = excluded.nombre_archivo,
      mime_type = excluded.mime_type,
      tamano_bytes = excluded.tamano_bytes,
      sha256 = excluded.sha256,
      local_vault_path = excluded.local_vault_path,
      cloud_provider = excluded.cloud_provider,
      cloud_uri = excluded.cloud_uri,
      cloud_synced = excluded.cloud_synced,
      cloud_error = excluded.cloud_error,
      usuario_id = excluded.usuario_id,
      usuario_nombre = excluded.usuario_nombre,
      metadata_json = excluded.metadata_json,
      actualizado_en = excluded.actualizado_en
  `).run(
    safeKey,
    input.categoria,
    input.entidadTipo,
    String(input.entidadId),
    safeFilename,
    input.mimeType,
    input.buffer.byteLength,
    digest,
    relativeVaultPath,
    provider,
    replication.cloudUri,
    replication.synced,
    replication.error,
    input.usuarioId ?? null,
    input.usuarioNombre || 'Sistema',
    metadataJson,
    ecuadorNow,
    ecuadorNow
  );

  return db
    .prepare('SELECT * FROM cloud_storage_objects WHERE object_key = ?')
    .get(safeKey) as unknown as CloudStorageObjectRow;
}

export function archiveObjectInBackground(input: ArchiveObjectInput): void {
  const p = archiveObjectToCloud(input).catch(() => {
    // Non-blocking archival guarantee; errors recorded in DB when reachable
  });
  void trackCloudWrite(p);
}

export interface ArchiveJsonRecordInput {
  objectKey: string;
  categoria: CloudObjectCategory;
  entidadTipo: string;
  entidadId: string | number;
  nombreArchivo: string;
  payload: unknown;
  usuarioId?: number | null;
  usuarioNombre?: string;
  metadata?: Record<string, unknown>;
}

function buildJsonRecordBuffer(params: ArchiveJsonRecordInput): Buffer {
  return Buffer.from(
    JSON.stringify(
      {
        archivedAt: getEcuadorIsoString(),
        entidadTipo: params.entidadTipo,
        entidadId: params.entidadId,
        data: params.payload,
      },
      null,
      2
    ),
    'utf8'
  );
}

export async function archiveJsonRecordImmediate(params: ArchiveJsonRecordInput): Promise<CloudStorageObjectRow> {
  const jsonBuf = buildJsonRecordBuffer(params);
  return archiveObjectToCloud({
    objectKey: params.objectKey,
    buffer: jsonBuf,
    categoria: params.categoria,
    entidadTipo: params.entidadTipo,
    entidadId: params.entidadId,
    nombreArchivo: params.nombreArchivo,
    mimeType: 'application/json',
    usuarioId: params.usuarioId ?? null,
    usuarioNombre: params.usuarioNombre || 'Sistema',
    metadata: params.metadata,
  });
}

export function archiveJsonRecordToCloud(params: ArchiveJsonRecordInput): void {
  const jsonBuf = buildJsonRecordBuffer(params);
  archiveObjectInBackground({
    objectKey: params.objectKey,
    buffer: jsonBuf,
    categoria: params.categoria,
    entidadTipo: params.entidadTipo,
    entidadId: params.entidadId,
    nombreArchivo: params.nombreArchivo,
    mimeType: 'application/json',
    usuarioId: params.usuarioId ?? null,
    usuarioNombre: params.usuarioNombre || 'Sistema',
    metadata: params.metadata,
  });
}

export function readCloudObjectBuffer(obj: CloudStorageObjectRow): Buffer {
  const resolved = path.resolve(cloudVaultDir, obj.local_vault_path);
  if (!resolved.startsWith(cloudVaultDir + path.sep) || !fs.existsSync(resolved)) {
    throw new Error('El archivo respaldado no se encuentra disponible en la bóveda.');
  }
  const buf = fs.readFileSync(resolved);
  const actualHash = sha256Hex(buf);
  if (obj.sha256 && actualHash !== obj.sha256) {
    throw new Error('Error de integridad SHA-256 al recuperar el archivo respaldado.');
  }
  return buf;
}

export async function readCloudObjectBufferWithFallback(obj: CloudStorageObjectRow): Promise<Buffer> {
  const resolved = path.resolve(cloudVaultDir, obj.local_vault_path || obj.object_key);
  if (resolved.startsWith(cloudVaultDir + path.sep) && fs.existsSync(resolved)) {
    const buf = fs.readFileSync(resolved);
    const actualHash = sha256Hex(buf);
    if (!obj.sha256 || actualHash === obj.sha256) {
      return buf;
    }
  }

  const provider =
    obj.cloud_provider && obj.cloud_provider !== 'LOCAL_VAULT'
      ? obj.cloud_provider
      : getConfiguredCloudProvider();
  if (provider !== 'LOCAL_VAULT') {
    const remoteBuf = await downloadFromExternalCloud(provider, obj.object_key);
    if (remoteBuf) {
      const actualHash = sha256Hex(remoteBuf);
      if (obj.sha256 && actualHash !== obj.sha256) {
        throw new Error('Error de integridad SHA-256 al recuperar el archivo desde la nube externa.');
      }
      if (resolved.startsWith(cloudVaultDir + path.sep)) {
        writeAtomicBuffer(resolved, remoteBuf);
      }
      return remoteBuf;
    }
  }

  throw new Error('El archivo respaldado no se encuentra disponible en la bóveda.');
}

export async function ensurePedidoUploadFileAvailable(params: {
  relativePath: string;
  pedidoId: number;
  numeroPedido: string;
  categoria?: CloudObjectCategory;
}): Promise<string | null> {
  const rel = (params.relativePath || '').trim();
  if (!rel) return null;

  const destPath = path.resolve(uploadsDir, rel);
  if (!destPath.startsWith(uploadsDir + path.sep)) {
    return null;
  }
  if (fs.existsSync(destPath)) {
    return destPath;
  }

  const baseName = path.basename(rel);
  const candidates = db
    .prepare(
      `SELECT * FROM cloud_storage_objects
       WHERE entidad_tipo = 'PEDIDO' AND entidad_id = ?
       ORDER BY id DESC`
    )
    .all(String(params.pedidoId)) as unknown as CloudStorageObjectRow[];

  const matched =
    candidates.find((c) => c.object_key.endsWith(`_${baseName}`) || c.object_key.endsWith(`/${baseName}`)) ??
    candidates.find((c) => params.categoria && c.categoria === params.categoria) ??
    undefined;

  if (matched) {
    try {
      const buf = await readCloudObjectBufferWithFallback(matched);
      writeAtomicBuffer(destPath, buf);
      return destPath;
    } catch {
      // Fallback to vault directory scan below
    }
  }

  const pedVaultDir = path.resolve(cloudVaultDir, 'pedidos', sanitizeObjectKey(params.numeroPedido));
  if (pedVaultDir.startsWith(cloudVaultDir + path.sep) && fs.existsSync(pedVaultDir)) {
    const files = fs.readdirSync(pedVaultDir);
    const matchDisk = files.find((f) => f.endsWith(`_${baseName}`) || f === baseName);
    if (matchDisk) {
      const fullVault = path.resolve(pedVaultDir, matchDisk);
      if (fullVault.startsWith(pedVaultDir + path.sep) && fs.statSync(fullVault).isFile()) {
        writeAtomicBuffer(destPath, fs.readFileSync(fullVault));
        return destPath;
      }
    }
  }

  return null;
}

function buildFullSystemSnapshot(usuarioId: number | null, usuarioNombre: string) {
  return {
    backupVersion: 2,
    migrationVersion: 'los_rios_pdf_v3_sync',
    createdAt: getEcuadorIsoString(),
    generatedBy: { usuarioId, usuarioNombre },
    categorias: db.prepare('SELECT * FROM categorias ORDER BY id ASC').all(),
    proveedores: db.prepare('SELECT * FROM proveedores ORDER BY id ASC').all(),
    productos: db.prepare('SELECT * FROM productos ORDER BY id ASC').all(),
    servidores: db.prepare('SELECT * FROM servidores ORDER BY id ASC').all(),
    entradas: db.prepare('SELECT * FROM entradas ORDER BY id DESC').all(),
    salidas: db.prepare('SELECT * FROM salidas ORDER BY id DESC').all(),
    ajustes: db.prepare('SELECT * FROM ajustes ORDER BY id DESC').all(),
    pedidos: db
      .prepare(
        `SELECT id, numero_pedido, usuario_id, direccion_provincial, requirente, solicitud_numero,
                fecha_solicitud, observacion, archivo_nombre, archivo_ruta, archivo_mime,
                pdf_firmado_ruta, pdf_recibi_ruta, pdf_firmado_nombre, pdf_sha256,
                firma_titular, firma_emisor, firma_serie, firma_valida_hasta, firmado_en,
                firma_entrega_titular, firma_entrega_emisor, firma_entrega_serie,
                firma_entrega_valida_hasta, firma_entrega_en, request_nonce,
                estado, motivo_rechazo, numero_egreso, atendido_por, atendido_en, creado_en
         FROM pedidos ORDER BY id DESC`
      )
      .all(),
    pedido_items: db.prepare('SELECT * FROM pedido_items ORDER BY id ASC').all(),
    pedido_auditoria: db.prepare('SELECT * FROM pedido_auditoria ORDER BY id DESC').all(),
    solicitud_secuencias: db.prepare('SELECT * FROM solicitud_secuencias ORDER BY anio ASC').all(),
    notificaciones: db.prepare('SELECT * FROM notificaciones ORDER BY id DESC').all(),
    auth_auditoria: db.prepare('SELECT * FROM auth_auditoria ORDER BY id DESC').all(),
    reporte_mensual_periodos: db.prepare('SELECT * FROM reporte_mensual_periodos ORDER BY periodo DESC').all(),
    reporte_mensual_secciones: db.prepare('SELECT * FROM reporte_mensual_secciones ORDER BY periodo DESC, orden ASC').all(),
    reporte_mensual_items: db.prepare('SELECT * FROM reporte_mensual_items ORDER BY periodo DESC, orden ASC').all(),
    reportes_mensuales_generados: db.prepare('SELECT * FROM reportes_mensuales_generados ORDER BY id DESC').all(),
    impresiones_lotes: db.prepare('SELECT * FROM impresiones_lotes ORDER BY id DESC').all(),
    impresiones_registros: db.prepare('SELECT * FROM impresiones_registros ORDER BY id DESC').all(),
    usuarios_resumen: db
      .prepare(
        'SELECT id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad, creado_en, actualizado_en FROM usuarios ORDER BY id ASC'
      )
      .all(),
    usuarios_credenciales: db
      .prepare(
        `SELECT id, nombre_completo, username, email, password_hash, rol, activo,
                cedula, cargo, unidad, pendiente_activacion, must_change_password,
                password_actualizada_en, creado_en, actualizado_en
         FROM usuarios
         ORDER BY id ASC`
      )
      .all(),
  };
}

function writeIndependentBackupMirrorAndDaily(buffer: Buffer): void {
  try {
    const mirrorPath = resolveVaultFilePath(sanitizeObjectKey('respaldos/mirror/RESPALDO_AUTOMATICO_MIRROR.json'));
    writeAtomicBuffer(mirrorPath, buffer);

    const ecuadorDate = getEcuadorIsoString().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(ecuadorDate)) {
      const dailyDir = path.resolve(cloudVaultDir, 'respaldos', 'diarios');
      const dailyPath = path.resolve(dailyDir, `RESPALDO_DIARIO_${ecuadorDate}.json`);
      if (dailyPath.startsWith(cloudVaultDir + path.sep) && !fs.existsSync(dailyPath)) {
        writeAtomicBuffer(dailyPath, buffer);
        // Keep last 30 daily backups
        try {
          const allDaily = fs
            .readdirSync(dailyDir)
            .filter((f) => /^RESPALDO_DIARIO_\d{4}-\d{2}-\d{2}\.json$/.test(f))
            .sort();
          while (allDaily.length > 30) {
            const oldest = allDaily.shift();
            if (oldest) {
              fs.rmSync(path.resolve(dailyDir, oldest), { force: true });
            }
          }
        } catch {
          // Ignore retention cleanup error
        }
      }
    }
  } catch {
    // Non-blocking secondary mirror error
  }
}

export async function createFullSystemCloudBackup(
  usuarioId: number | null,
  usuarioNombre: string
): Promise<CloudStorageObjectRow> {
  const snapshot = buildFullSystemSnapshot(usuarioId, usuarioNombre);
  const stamp = getEcuadorFileStamp();
  const filename = `RESPALDO_INTEGRAL_SISTEMA_${stamp}.json`;
  const buf = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
  writeIndependentBackupMirrorAndDaily(buf);
  return archiveObjectToCloud({
    objectKey: `respaldos/${stamp}/${filename}`,
    buffer: buf,
    categoria: 'RESPALDO_DB',
    entidadTipo: 'SISTEMA',
    entidadId: stamp,
    nombreArchivo: filename,
    mimeType: 'application/json',
    usuarioId,
    usuarioNombre,
    metadata: {
      productos: snapshot.productos.length,
      pedidos: snapshot.pedidos.length,
      entradas: snapshot.entradas.length,
      salidas: snapshot.salidas.length,
      ajustes: snapshot.ajustes.length,
      impresiones_lotes: snapshot.impresiones_lotes.length,
    },
  });
}

export async function syncRollingSystemBackupToCloudVault(
  usuarioId: number | null = null,
  usuarioNombre = 'Sistema'
): Promise<CloudStorageObjectRow> {
  const snapshot = buildFullSystemSnapshot(usuarioId, usuarioNombre);
  const filename = 'RESPALDO_AUTOMATICO_ACTUAL.json';
  const buf = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
  const row = await archiveObjectToCloud({
    objectKey: `respaldos/actual/${filename}`,
    buffer: buf,
    categoria: 'RESPALDO_DB',
    entidadTipo: 'SISTEMA',
    entidadId: 'AUTO_ACTUAL',
    nombreArchivo: filename,
    mimeType: 'application/json',
    usuarioId,
    usuarioNombre,
    metadata: {
      auto: true,
      productos: snapshot.productos.length,
      pedidos: snapshot.pedidos.length,
      entradas: snapshot.entradas.length,
      salidas: snapshot.salidas.length,
      ajustes: snapshot.ajustes.length,
      impresiones_lotes: snapshot.impresiones_lotes.length,
    },
  });
  writeIndependentBackupMirrorAndDaily(buf);
  return row;
}

let rollingSyncDirty = false;
let rollingSyncPendingActor: { usuarioId: number | null; usuarioNombre: string } = {
  usuarioId: null,
  usuarioNombre: 'Sistema',
};

async function runSerializedRollingBackup(usuarioId: number | null, usuarioNombre: string): Promise<void> {
  rollingSyncPendingActor = { usuarioId, usuarioNombre: usuarioNombre || 'Sistema' };
  rollingSyncDirty = true;

  if (autoBackupRunning) {
    await autoBackupRunning;
    if (!rollingSyncDirty) return;
  }

  while (rollingSyncDirty) {
    rollingSyncDirty = false;
    const actor = rollingSyncPendingActor;
    const runPromise = syncRollingSystemBackupToCloudVault(actor.usuarioId, actor.usuarioNombre)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        if (autoBackupRunning === runPromise) {
          autoBackupRunning = null;
        }
      });
    autoBackupRunning = runPromise;
    void trackCloudWrite(runPromise);
    await runPromise;
  }
}

export async function syncRollingBackupImmediate(
  usuarioId: number | null = null,
  usuarioNombre = 'Sistema'
): Promise<void> {
  if (autoBackupTimer) {
    clearTimeout(autoBackupTimer);
    autoBackupTimer = null;
  }
  await runSerializedRollingBackup(usuarioId, usuarioNombre);
}

export function scheduleAutoBackup(usuarioId: number | null = null, usuarioNombre = 'Sistema'): void {
  lastAutoBackupActor = { usuarioId, usuarioNombre: usuarioNombre || 'Sistema' };
  if (autoBackupTimer) {
    clearTimeout(autoBackupTimer);
  }
  autoBackupTimer = setTimeout(() => {
    autoBackupTimer = null;
    void runSerializedRollingBackup(lastAutoBackupActor.usuarioId, lastAutoBackupActor.usuarioNombre);
  }, 400);
}

export async function flushPendingCloudArchives(timeoutMs = 5000): Promise<void> {
  if (autoBackupTimer) {
    clearTimeout(autoBackupTimer);
    autoBackupTimer = null;
    try {
      await Promise.race([
        syncRollingSystemBackupToCloudVault(lastAutoBackupActor.usuarioId, lastAutoBackupActor.usuarioNombre),
        new Promise((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    } catch {
      // Ignore shutdown flush errors
    }
  }
  if (pendingCloudWrites.size > 0) {
    await Promise.race([
      Promise.allSettled(Array.from(pendingCloudWrites)),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }
}

async function retryPendingExternalCloudObjects(): Promise<void> {
  const provider = getConfiguredCloudProvider();
  if (provider === 'LOCAL_VAULT') return;
  try {
    const pending = db
      .prepare('SELECT * FROM cloud_storage_objects WHERE cloud_synced = 0 ORDER BY id ASC LIMIT 200')
      .all() as unknown as CloudStorageObjectRow[];
    for (const row of pending) {
      const resolved = path.resolve(cloudVaultDir, row.local_vault_path || row.object_key);
      if (!resolved.startsWith(cloudVaultDir + path.sep) || !fs.existsSync(resolved)) continue;
      const buf = fs.readFileSync(resolved);
      const rep = await replicateToExternalCloud(provider, row.object_key, buf, row.mime_type || 'application/octet-stream');
      if (rep.synced === 1) {
        db.prepare(
          `UPDATE cloud_storage_objects
           SET cloud_provider = ?, cloud_uri = ?, cloud_synced = 1, cloud_error = '',
               actualizado_en = ?
           WHERE id = ?`
        ).run(provider, rep.cloudUri, getEcuadorDateTimeSql(), row.id);
      }
    }
  } catch {
    // Non-blocking retry
  }
}

// Idempotently backfill any existing local uploads / records into cloud_storage_objects
export function syncExistingRecordsToCloudVault(): void {
  try {
    const pedidos = db
      .prepare('SELECT * FROM pedidos ORDER BY id ASC')
      .all() as Record<string, unknown>[];
    for (const ped of pedidos) {
      const pedId = Number(ped.id);
      const numero = String(ped.numero_pedido || `PED-${pedId}`);
      const recordKey = `registros/pedidos/${numero}_estado_${String(ped.estado || 'PENDIENTE')}.json`;
      const existsRec = db.prepare('SELECT id FROM cloud_storage_objects WHERE object_key = ?').get(recordKey);
      if (!existsRec) {
        const items = db.prepare('SELECT * FROM pedido_items WHERE pedido_id = ?').all(pedId);
        archiveJsonRecordToCloud({
          objectKey: recordKey,
          categoria: 'REGISTRO_PEDIDO',
          entidadTipo: 'PEDIDO',
          entidadId: pedId,
          nombreArchivo: `${numero}.json`,
          payload: { pedido: ped, items },
          usuarioId: typeof ped.usuario_id === 'number' ? ped.usuario_id : null,
          usuarioNombre: String(ped.requirente || 'Sistema'),
        });
      }

      const fileCols: [string, CloudObjectCategory, string][] = [
        ['archivo_ruta', 'PEDIDO_ADJUNTO', String(ped.archivo_nombre || 'adjunto.pdf')],
        ['pdf_firmado_ruta', 'PEDIDO_FIRMADO', String(ped.pdf_firmado_nombre || 'firmado.pdf')],
        ['pdf_recibi_ruta', 'PEDIDO_RECIBI', `${numero}_recibi.pdf`],
      ];
      for (const [col, cat, name] of fileCols) {
        const rel = typeof ped[col] === 'string' ? (ped[col] as string).trim() : '';
        if (!rel) continue;
        const abs = path.resolve(uploadsDir, rel);
        if (!abs.startsWith(uploadsDir + path.sep) || !fs.existsSync(abs)) continue;
        const objKey = `pedidos/${numero}/${col}_${path.basename(rel)}`;
        const already = db.prepare('SELECT id FROM cloud_storage_objects WHERE object_key = ?').get(objKey);
        if (!already) {
          const buf = fs.readFileSync(abs);
          archiveObjectInBackground({
            objectKey: objKey,
            buffer: buf,
            categoria: cat,
            entidadTipo: 'PEDIDO',
            entidadId: pedId,
            nombreArchivo: name,
            mimeType: 'application/pdf',
            usuarioId: typeof ped.usuario_id === 'number' ? ped.usuario_id : null,
            usuarioNombre: String(ped.requirente || 'Sistema'),
          });
        }
      }
    }

    // Backfill every ingreso (entrada) into immutable cloud vault
    const entradas = db
      .prepare(`
        SELECT e.*, p.codigo AS producto_codigo, p.nombre AS producto_nombre,
               pr.razon_social AS proveedor_nombre,
               COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre
        FROM entradas e
        JOIN productos p ON p.id = e.producto_id
        JOIN proveedores pr ON pr.id = e.proveedor_id
        LEFT JOIN usuarios u ON u.id = e.usuario_id
        ORDER BY e.id ASC
      `)
      .all() as Record<string, unknown>[];

    for (const ent of entradas) {
      const entId = Number(ent.id);
      const existsEnt = db
        .prepare("SELECT id FROM cloud_storage_objects WHERE entidad_tipo = 'ENTRADA' AND entidad_id = ? LIMIT 1")
        .get(String(entId));
      if (!existsEnt) {
        const codigo = String(ent.producto_codigo || entId).replace(/[^a-zA-Z0-9_-]/g, '_');
        archiveJsonRecordToCloud({
          objectKey: `registros/entradas/ENT-${entId}.json`,
          categoria: 'ACCION_SISTEMA',
          entidadTipo: 'ENTRADA',
          entidadId: entId,
          nombreArchivo: `ingreso_${entId}_${codigo}.json`,
          payload: {
            accion: 'REGISTRO_INMUTABLE_INGRESO',
            entrada: ent,
          },
          usuarioId: typeof ent.usuario_id === 'number' ? ent.usuario_id : null,
          usuarioNombre: String(ent.usuario_nombre || 'Sistema'),
          metadata: {
            producto_codigo: String(ent.producto_codigo || ''),
            fecha_entrada: String(ent.fecha_entrada || ''),
            cantidad: Number(ent.cantidad || 0),
          },
        });
      }
    }

    // Backfill every egreso (salida) into immutable cloud vault
    const salidas = db
      .prepare(`
        SELECT s.*, p.codigo AS producto_codigo, p.nombre AS producto_nombre,
               p.descripcion AS producto_descripcion,
               COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre
        FROM salidas s
        JOIN productos p ON p.id = s.producto_id
        LEFT JOIN usuarios u ON u.id = s.usuario_id
        ORDER BY s.id ASC
      `)
      .all() as Record<string, unknown>[];

    for (const sal of salidas) {
      const salId = Number(sal.id);
      const numEgreso = String(sal.numero_egreso || '').trim();
      const objKey = `registros/salidas/SAL-${salId}.json`;
      const existsSal = db
        .prepare(
          "SELECT id FROM cloud_storage_objects WHERE object_key = ? OR (entidad_tipo = 'SALIDA' AND entidad_id = ?) LIMIT 1"
        )
        .get(objKey, String(salId));
      if (!existsSal) {
        const codigo = String(sal.producto_codigo || salId).replace(/[^a-zA-Z0-9_-]/g, '_');
        const label = numEgreso || String(salId);
        archiveJsonRecordToCloud({
          objectKey: objKey,
          categoria: 'ACCION_SISTEMA',
          entidadTipo: 'SALIDA',
          entidadId: salId,
          nombreArchivo: `egreso_${label}_${codigo}.json`,
          payload: {
            accion: 'REGISTRO_INMUTABLE_EGRESO',
            numero_egreso: numEgreso,
            salida: sal,
          },
          usuarioId: typeof sal.usuario_id === 'number' ? sal.usuario_id : null,
          usuarioNombre: String(sal.usuario_nombre || 'Sistema'),
          metadata: {
            numero_egreso: numEgreso,
            producto_codigo: String(sal.producto_codigo || ''),
            fecha_salida: String(sal.fecha_salida || ''),
            cantidad: Number(sal.cantidad || 0),
          },
        });
      }
    }

    // Backfill every ajuste into cloud vault
    const ajustes = db
      .prepare(`
        SELECT a.*, p.codigo AS producto_codigo, p.nombre AS producto_nombre,
               COALESCE(u.nombre_completo, 'Administrador') AS usuario_nombre
        FROM ajustes a
        JOIN productos p ON p.id = a.producto_id
        LEFT JOIN usuarios u ON u.id = a.usuario_id
        ORDER BY a.id ASC
      `)
      .all() as Record<string, unknown>[];

    for (const aj of ajustes) {
      const ajId = Number(aj.id);
      const existsAj = db
        .prepare("SELECT id FROM cloud_storage_objects WHERE entidad_tipo = 'AJUSTE' AND entidad_id = ? LIMIT 1")
        .get(String(ajId));
      if (!existsAj) {
        archiveJsonRecordToCloud({
          objectKey: `registros/ajustes/AJ-${ajId}.json`,
          categoria: 'ACCION_SISTEMA',
          entidadTipo: 'AJUSTE',
          entidadId: ajId,
          nombreArchivo: `ajuste_${ajId}.json`,
          payload: { accion: 'REGISTRO_INMUTABLE_AJUSTE', ajuste: aj },
          usuarioId: typeof aj.usuario_id === 'number' ? aj.usuario_id : null,
          usuarioNombre: String(aj.usuario_nombre || 'Administrador'),
        });
      }
    }

    // Backfill user-created monthly report periods
    const customPeriods = db
      .prepare(
        `SELECT * FROM reporte_mensual_periodos
         WHERE LOWER(fuente_pdf) NOT LIKE '%.pdf'
         ORDER BY periodo ASC`
      )
      .all() as Record<string, unknown>[];
    for (const per of customPeriods) {
      const pCode = String(per.periodo || '');
      if (!pCode) continue;
      const existsPer = db
        .prepare(
          "SELECT id FROM cloud_storage_objects WHERE entidad_tipo = 'REPORTE_MENSUAL_PERIODO' AND entidad_id = ? LIMIT 1"
        )
        .get(pCode);
      if (!existsPer) {
        archiveJsonRecordToCloud({
          objectKey: `reportes/periodos/${pCode}_INICIAL.json`,
          categoria: 'ACCION_SISTEMA',
          entidadTipo: 'REPORTE_MENSUAL_PERIODO',
          entidadId: pCode,
          nombreArchivo: `apertura_mes_${pCode}.json`,
          payload: { accion: 'PERIODO_MENSUAL', periodo: per },
          usuarioId: null,
          usuarioNombre: 'Sistema',
        });
      }
    }

    // Backfill user credentials into cloud vault ONLY if neither DB record nor vault file exists yet
    const credKey = 'usuarios/credenciales_usuarios.json';
    const credFilePath = path.resolve(cloudVaultDir, 'usuarios', 'credenciales_usuarios.json');
    const existsCreds = db.prepare('SELECT id FROM cloud_storage_objects WHERE object_key = ?').get(credKey);
    if (!existsCreds && !fs.existsSync(credFilePath)) {
      void trackCloudWrite(syncUsersCredentialsToCloudVault(null, 'Sistema').catch(() => {}));
    }

    // Ensure rolling automatic system snapshot exists in cloud vault and is indexed in DB
    const rollingKey = 'respaldos/actual/RESPALDO_AUTOMATICO_ACTUAL.json';
    const rollingFilePath = path.resolve(cloudVaultDir, 'respaldos', 'actual', 'RESPALDO_AUTOMATICO_ACTUAL.json');
    const existsRolling = db
      .prepare('SELECT id FROM cloud_storage_objects WHERE object_key = ?')
      .get(rollingKey);
    let rollingIsStale = false;
    if (fs.existsSync(rollingFilePath)) {
      try {
        const parsedRolling = JSON.parse(fs.readFileSync(rollingFilePath, 'utf8')) as {
          migrationVersion?: string;
        };
        if (parsedRolling?.migrationVersion !== 'los_rios_pdf_v3_sync') {
          rollingIsStale = true;
        }
      } catch {
        rollingIsStale = true;
      }
    }
    if (!fs.existsSync(rollingFilePath) || rollingIsStale) {
      void trackCloudWrite(syncRollingSystemBackupToCloudVault(null, 'Sistema').catch(() => {}));
    } else if (!existsRolling) {
      const existingBuf = fs.readFileSync(rollingFilePath);
      const digest = sha256Hex(existingBuf);
      const provider = getConfiguredCloudProvider();
      const ecuadorNow = getEcuadorDateTimeSql();
      db.prepare(`
        INSERT OR IGNORE INTO cloud_storage_objects (
          object_key, categoria, entidad_tipo, entidad_id, nombre_archivo, mime_type,
          tamano_bytes, sha256, local_vault_path, cloud_provider, cloud_uri, cloud_synced, cloud_error,
          usuario_id, usuario_nombre, metadata_json, creado_en, actualizado_en
        ) VALUES (?, 'RESPALDO_DB', 'SISTEMA', 'AUTO_ACTUAL', 'RESPALDO_AUTOMATICO_ACTUAL.json', 'application/json',
                  ?, ?, ?, ?, '', ?, '', NULL, 'Sistema', '{"auto":true,"reindexed":true}', ?, ?)
      `).run(
        rollingKey,
        existingBuf.byteLength,
        digest,
        path.relative(cloudVaultDir, rollingFilePath),
        provider,
        provider === 'LOCAL_VAULT' ? 1 : 0,
        ecuadorNow,
        ecuadorNow
      );
    }

    // Backfill & recover any uploaded printing Excel files from cloud_vault/impresiones
    restoreImpresionesExcelVault();
    relinkImpresionesRegistrosToUsers();

    // Retry any failed external cloud uploads (e.g. after temporary network outage)
    void trackCloudWrite(retryPendingExternalCloudObjects());
  } catch {
    // Non-blocking startup sync
  }
}

function getExcelMimeFromExt(ext: string): string {
  if (ext === '.csv') return 'text/csv; charset=utf-8';
  if (ext === '.xls') return 'application/vnd.ms-excel';
  return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

export function restoreImpresionesExcelVault(): void {
  try {
    const impresionesDir = path.resolve(cloudVaultDir, 'impresiones');
    if (!impresionesDir.startsWith(cloudVaultDir + path.sep) || !fs.existsSync(impresionesDir)) {
      return;
    }

    const files = fs
      .readdirSync(impresionesDir)
      .filter((f) => /\.(xlsx|xls|csv)$/i.test(f))
      .sort();

    for (const diskFile of files) {
      const fullPath = path.resolve(impresionesDir, diskFile);
      if (!fullPath.startsWith(impresionesDir + path.sep) || !fs.statSync(fullPath).isFile()) continue;

      const buf = fs.readFileSync(fullPath);
      if (buf.byteLength === 0) continue;

      const digest = sha256Hex(buf);
      const ext = path.extname(diskFile).toLowerCase();
      const mimeType = getExcelMimeFromExt(ext);
      const safeKey = sanitizeObjectKey(`impresiones/${diskFile}`);
      const relVaultPath = path.relative(cloudVaultDir, fullPath);
      const cleanMatch = diskFile.match(/^lote_\d+_\d+_(.+)$/);
      const originalName = (cleanMatch ? cleanMatch[1] : diskFile).slice(0, 180);

      let lote = db
        .prepare('SELECT id, cloud_object_id, object_key, sha256, tamano_bytes FROM impresiones_lotes WHERE sha256 = ? LIMIT 1')
        .get(digest) as
        | { id: number; cloud_object_id: number | null; object_key: string; sha256: string; tamano_bytes: number }
        | undefined;

      if (!lote) {
        try {
          const parsed = parseImpresionesExcel(buf);
          const newLoteId = withTransaction(() => {
            const info = db
              .prepare(
                `INSERT INTO impresiones_lotes (
                   archivo_nombre, subido_por, total_filas, total_paginas, filas_vinculadas,
                   object_key, sha256, tamano_bytes
                 ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                originalName,
                parsed.rows.length,
                parsed.totalPaginas,
                parsed.filasVinculadas,
                safeKey,
                digest,
                buf.byteLength
              );
            const insertedId = Number(info.lastInsertRowid);
            const insertReg = db.prepare(`
              INSERT INTO impresiones_registros (
                lote_id, usuario_id, usuario_reporte, cedula_reporte, correo_reporte,
                impresora, documento, paginas, copias, fecha
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const r of parsed.rows) {
              insertReg.run(
                insertedId,
                r.usuario_id,
                r.usuario_reporte,
                r.cedula_reporte,
                r.correo_reporte,
                r.impresora,
                r.documento,
                r.paginas,
                r.copias,
                r.fecha
              );
            }
            return insertedId;
          });
          lote = {
            id: newLoteId,
            cloud_object_id: null,
            object_key: safeKey,
            sha256: digest,
            tamano_bytes: buf.byteLength,
          };
        } catch {
          continue;
        }
      }

      let cloudRow = db
        .prepare('SELECT id, object_key FROM cloud_storage_objects WHERE object_key = ? OR (sha256 = ? AND entidad_tipo = ?) LIMIT 1')
        .get(safeKey, digest, 'IMPRESIONES_LOTE') as { id: number; object_key: string } | undefined;

      if (!cloudRow) {
        const provider = getConfiguredCloudProvider();
        const ecuadorNow = getEcuadorDateTimeSql();
        db.prepare(`
          INSERT INTO cloud_storage_objects (
            object_key, categoria, entidad_tipo, entidad_id, nombre_archivo, mime_type,
            tamano_bytes, sha256, local_vault_path, cloud_provider, cloud_uri, cloud_synced, cloud_error,
            usuario_id, usuario_nombre, metadata_json, creado_en, actualizado_en
          ) VALUES (?, 'IMPRESIONES_EXCEL', 'IMPRESIONES_LOTE', ?, ?, ?, ?, ?, ?, ?, ?, 1, '', NULL, 'Administrador', ?, ?, ?)
          ON CONFLICT(object_key) DO NOTHING
        `).run(
          safeKey,
          String(lote.id),
          originalName,
          mimeType,
          buf.byteLength,
          digest,
          relVaultPath,
          provider,
          `vault://${safeKey}`,
          JSON.stringify({ loteId: lote.id }),
          ecuadorNow,
          ecuadorNow
        );
        cloudRow = db
          .prepare('SELECT id, object_key FROM cloud_storage_objects WHERE object_key = ? LIMIT 1')
          .get(safeKey) as { id: number; object_key: string } | undefined;
      }

      if (cloudRow && (!lote.cloud_object_id || !lote.object_key)) {
        db.prepare(
          `UPDATE impresiones_lotes
           SET cloud_object_id = ?, object_key = ?, sha256 = ?, tamano_bytes = ?
           WHERE id = ?`
        ).run(cloudRow.id, cloudRow.object_key, digest, buf.byteLength, lote.id);
      }
    }
  } catch {
    // Non-blocking recovery
  }
}

interface CloudUserCredentialRecord {
  nombre_completo: string;
  username: string;
  email: string;
  password_hash: string;
  rol: 'ADMIN' | 'EMPLEADO';
  activo: number;
  cedula?: string;
  cargo?: string;
  unidad?: string;
  pendiente_activacion?: number;
  must_change_password?: number;
  password_actualizada_en?: string;
  creado_en?: string;
  actualizado_en?: string;
}

export async function syncUsersCredentialsToCloudVault(
  usuarioId?: number | null,
  usuarioNombre = 'Sistema'
): Promise<CloudStorageObjectRow> {
  const usuarios = db
    .prepare(
      `SELECT id, nombre_completo, username, email, password_hash, rol, activo,
              cedula, cargo, unidad, pendiente_activacion, must_change_password,
              password_actualizada_en, creado_en, actualizado_en
       FROM usuarios
       ORDER BY id ASC`
    )
    .all() as unknown as CloudUserCredentialRecord[];

  const payload = {
    version: 2,
    updatedAt: getEcuadorIsoString(),
    usuarios,
  };

  return archiveObjectToCloud({
    objectKey: 'usuarios/credenciales_usuarios.json',
    buffer: Buffer.from(JSON.stringify(payload, null, 2), 'utf8'),
    categoria: 'USUARIOS_CREDENCIALES',
    entidadTipo: 'USUARIOS',
    entidadId: 'ALL',
    nombreArchivo: 'credenciales_usuarios.json',
    mimeType: 'application/json',
    usuarioId: usuarioId ?? null,
    usuarioNombre: usuarioNombre || 'Sistema',
    metadata: {
      total_usuarios: usuarios.length,
      activos: usuarios.filter((u) => u.activo === 1).length,
    },
  });
}

function scoreCredentialRecord(rec: CloudUserCredentialRecord): number {
  let score = 0;
  if (rec.rol === 'ADMIN') score += 100;
  if (rec.pendiente_activacion === 0) score += 20;
  if (rec.password_actualizada_en && rec.password_actualizada_en.trim() !== '') score += 50;
  if (rec.actualizado_en && rec.actualizado_en.trim() !== '') score += 10;
  return score;
}

function loadCredentialRecordsFromLatestBackup(): CloudUserCredentialRecord[] {
  const merged = new Map<string, CloudUserCredentialRecord>();
  const addRecords = (list: CloudUserCredentialRecord[]) => {
    for (const rec of list) {
      const hasValidHash =
        typeof rec?.password_hash === 'string' &&
        rec.password_hash.includes(':') &&
        rec.password_hash.length > 40;
      if (!hasValidHash) continue;
      const key =
        (rec.username || '').trim().toLowerCase() ||
        (rec.email || '').trim().toLowerCase() ||
        (rec.cedula || '').trim();
      if (!key) continue;
      const prev = merged.get(key);
      if (!prev) {
        merged.set(key, rec);
        continue;
      }
      const recScore = scoreCredentialRecord(rec);
      const prevScore = scoreCredentialRecord(prev);
      const recStamp = rec.actualizado_en || rec.password_actualizada_en || '';
      const prevStamp = prev.actualizado_en || prev.password_actualizada_en || '';
      if (recScore > prevScore || (recScore === prevScore && recStamp > prevStamp)) {
        merged.set(key, rec);
      }
    }
  };

  const credFile = path.resolve(cloudVaultDir, 'usuarios', 'credenciales_usuarios.json');
  if (credFile.startsWith(cloudVaultDir + path.sep) && fs.existsSync(credFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(credFile, 'utf8')) as {
        usuarios?: CloudUserCredentialRecord[];
      };
      if (Array.isArray(parsed?.usuarios)) {
        addRecords(parsed.usuarios);
      }
    } catch {
      // Fallback to full system backups
    }
  }

  const backupsDir = path.resolve(cloudVaultDir, 'respaldos');
  if (backupsDir.startsWith(cloudVaultDir + path.sep) && fs.existsSync(backupsDir)) {
    try {
      const folders = fs.readdirSync(backupsDir).sort().reverse();
      for (const folder of folders) {
        const folderPath = path.resolve(backupsDir, folder);
        if (!folderPath.startsWith(backupsDir + path.sep) || !fs.statSync(folderPath).isDirectory()) continue;
        const files = fs.readdirSync(folderPath).filter((f) => f.endsWith('.json'));
        for (const file of files) {
          const filePath = path.resolve(folderPath, file);
          if (!filePath.startsWith(folderPath + path.sep)) continue;
          try {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
              usuarios_credenciales?: CloudUserCredentialRecord[];
            };
            if (Array.isArray(parsed?.usuarios_credenciales) && parsed.usuarios_credenciales.length > 0) {
              addRecords(parsed.usuarios_credenciales);
            }
          } catch {
            // Ignore malformed backup
          }
        }
      }
    } catch {
      // Non-blocking scan
    }
  }
  return Array.from(merged.values());
}

export function restoreUsersFromCloudVault(): void {
  try {
    const records = loadCredentialRecordsFromLatestBackup();
    if (records.length === 0) return;

    const findExisting = db.prepare(
      `SELECT id, nombre_completo, email, rol, activo, cedula, cargo, unidad, password_hash,
              pendiente_activacion, must_change_password, password_actualizada_en, actualizado_en
       FROM usuarios
       WHERE LOWER(username) = ? OR LOWER(email) = ? OR (? != '' AND cedula = ?)
       LIMIT 1`
    );
    const updateCreds = db.prepare(
      `UPDATE usuarios
       SET nombre_completo = ?,
           email = ?,
           password_hash = ?,
           pendiente_activacion = ?,
           must_change_password = ?,
           password_actualizada_en = ?,
           activo = ?,
           rol = ?,
           cargo = COALESCE(NULLIF(?, ''), cargo),
           unidad = COALESCE(NULLIF(?, ''), unidad),
           actualizado_en = ?
       WHERE id = ?`
    );
    const insertRestored = db.prepare(
      `INSERT INTO usuarios (
         nombre_completo, username, email, password_hash, rol, activo,
         cedula, cargo, unidad, pendiente_activacion, must_change_password,
         password_actualizada_en, creado_en, actualizado_en
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const rec of records) {
      const hasValidHash =
        typeof rec.password_hash === 'string' &&
        rec.password_hash.includes(':') &&
        rec.password_hash.length > 40;
      if (!hasValidHash) continue;

      const cleanUser = (rec.username || '').trim().toLowerCase();
      const cleanEmail = (rec.email || '').trim().toLowerCase();
      const cleanCedula = (rec.cedula || '').trim();
      if (!cleanUser || !cleanEmail) continue;

      const rol: 'ADMIN' | 'EMPLEADO' = rec.rol === 'ADMIN' ? 'ADMIN' : 'EMPLEADO';
      const activo = rec.activo === 0 ? 0 : 1;
      const pendienteAct = rec.pendiente_activacion === 1 ? 1 : 0;
      const mustChange = rec.must_change_password === 1 ? 1 : 0;
      const updatedStamp = rec.password_actualizada_en || '';
      const recActualizadoEn = rec.actualizado_en || updatedStamp || '';

      const existing = findExisting.get(cleanUser, cleanEmail, cleanCedula, cleanCedula) as
        | {
            id: number;
            nombre_completo: string;
            email: string;
            rol: string;
            activo: number;
            cedula: string;
            cargo: string;
            unidad: string;
            password_hash: string;
            pendiente_activacion: number;
            must_change_password: number;
            password_actualizada_en: string;
            actualizado_en: string;
          }
        | undefined;

      if (existing) {
        const dbStamp = existing.actualizado_en || existing.password_actualizada_en || '';
        const recIsNewer = Boolean(recActualizadoEn && (!dbStamp || recActualizadoEn > dbStamp));
        const dbNeedsRestore =
          dbWasFreshlySeeded ||
          (rec.rol === 'ADMIN' && existing.rol !== 'ADMIN') ||
          (rec.pendiente_activacion === 0 && existing.pendiente_activacion === 1) ||
          (!existing.password_actualizada_en && Boolean(updatedStamp)) ||
          recIsNewer;

        if (dbNeedsRestore) {
          updateCreds.run(
            rec.nombre_completo || existing.nombre_completo,
            cleanEmail || existing.email,
            rec.password_hash,
            pendienteAct,
            mustChange,
            updatedStamp || existing.password_actualizada_en || getEcuadorDateTimeSql(),
            activo,
            rol,
            rec.cargo || '',
            rec.unidad || '',
            recActualizadoEn || getEcuadorDateTimeSql(),
            existing.id
          );
        }
      } else {
        try {
          insertRestored.run(
            rec.nombre_completo || cleanUser,
            cleanUser,
            cleanEmail,
            rec.password_hash,
            rol,
            activo,
            cleanCedula,
            rec.cargo || '',
            rec.unidad || '',
            pendienteAct,
            mustChange,
            updatedStamp,
            rec.creado_en || getEcuadorDateTimeSql(),
            recActualizadoEn
          );
        } catch {
          // Ignore unique conflicts on restore
        }
      }
    }
  } catch {
    // Non-blocking startup restore
  }
}

interface SystemBackupPayload {
  backupVersion?: number;
  migrationVersion?: string;
  createdAt?: string;
  categorias?: Record<string, unknown>[];
  proveedores?: Record<string, unknown>[];
  productos?: Record<string, unknown>[];
  servidores?: Record<string, unknown>[];
  entradas?: Record<string, unknown>[];
  salidas?: Record<string, unknown>[];
  ajustes?: Record<string, unknown>[];
  pedidos?: Record<string, unknown>[];
  pedido_items?: Record<string, unknown>[];
  pedido_auditoria?: Record<string, unknown>[];
  solicitud_secuencias?: Record<string, unknown>[];
  notificaciones?: Record<string, unknown>[];
  auth_auditoria?: Record<string, unknown>[];
  reporte_mensual_periodos?: Record<string, unknown>[];
  reporte_mensual_secciones?: Record<string, unknown>[];
  reporte_mensual_items?: Record<string, unknown>[];
  reportes_mensuales_generados?: Record<string, unknown>[];
  impresiones_lotes?: Record<string, unknown>[];
  impresiones_registros?: Record<string, unknown>[];
}

function findNewestSystemBackupPayload(): SystemBackupPayload | null {
  const candidates: string[] = [];
  const rollingFile = path.resolve(cloudVaultDir, 'respaldos', 'actual', 'RESPALDO_AUTOMATICO_ACTUAL.json');
  if (rollingFile.startsWith(cloudVaultDir + path.sep) && fs.existsSync(rollingFile)) {
    candidates.push(rollingFile);
  }
  const mirrorFile = path.resolve(cloudVaultDir, 'respaldos', 'mirror', 'RESPALDO_AUTOMATICO_MIRROR.json');
  if (mirrorFile.startsWith(cloudVaultDir + path.sep) && fs.existsSync(mirrorFile)) {
    candidates.push(mirrorFile);
  }

  const backupsDir = path.resolve(cloudVaultDir, 'respaldos');
  if (backupsDir.startsWith(cloudVaultDir + path.sep) && fs.existsSync(backupsDir)) {
    const folders = fs
      .readdirSync(backupsDir)
      .filter((f) => f !== 'actual' && f !== 'mirror')
      .sort()
      .reverse();
    for (const folder of folders) {
      const folderPath = path.resolve(backupsDir, folder);
      if (!folderPath.startsWith(backupsDir + path.sep) || !fs.statSync(folderPath).isDirectory()) continue;
      const files = fs
        .readdirSync(folderPath)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .reverse();
      for (const file of files) {
        const fp = path.resolve(folderPath, file);
        if (fp.startsWith(folderPath + path.sep)) candidates.push(fp);
      }
    }
  }

  let best: SystemBackupPayload | null = null;
  for (const fp of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as SystemBackupPayload;
      if (!parsed || typeof parsed !== 'object') continue;
      if (!best || String(parsed.createdAt || '') > String(best.createdAt || '')) {
        best = parsed;
      }
    } catch {
      // Skip malformed backup file
    }
  }
  return best;
}

export function restoreSystemFromCloudVaultIfNeeded(): void {
  try {
    const snap = findNewestSystemBackupPayload();
    if (!snap) return;

    const dbCategorias = (db.prepare('SELECT COUNT(*) AS c FROM categorias').get() as { c: number }).c;
    const dbProveedores = (db.prepare('SELECT COUNT(*) AS c FROM proveedores').get() as { c: number }).c;
    const dbProductos = (db.prepare('SELECT COUNT(*) AS c FROM productos').get() as { c: number }).c;
    const dbUserEntries = (db.prepare('SELECT COUNT(*) AS c FROM entradas').get() as { c: number }).c;
    const dbUserSalidas = (db.prepare('SELECT COUNT(*) AS c FROM salidas').get() as { c: number }).c;
    const dbPedidos = (db.prepare('SELECT COUNT(*) AS c FROM pedidos').get() as { c: number }).c;
    const dbAjustes = (db.prepare('SELECT COUNT(*) AS c FROM ajustes').get() as { c: number }).c;

    const snapCategorias = Array.isArray(snap.categorias) ? snap.categorias.length : 0;
    const snapProveedores = Array.isArray(snap.proveedores) ? snap.proveedores.length : 0;
    const snapProductos = Array.isArray(snap.productos) ? snap.productos.length : 0;
    const snapEntries = Array.isArray(snap.entradas) ? snap.entradas.length : 0;
    const snapSalidas = Array.isArray(snap.salidas) ? snap.salidas.length : 0;
    const snapPedidos = Array.isArray(snap.pedidos) ? snap.pedidos.length : 0;
    const snapAjustes = Array.isArray(snap.ajustes) ? snap.ajustes.length : 0;

    const isPreV3Snapshot = snap.migrationVersion !== 'los_rios_pdf_v3_sync';

    const existingCatNames = new Set(
      (db.prepare('SELECT LOWER(TRIM(nombre)) AS n FROM categorias').all() as { n: string }[]).map((r) => r.n)
    );
    const hasMissingSnapCats =
      !isPreV3Snapshot &&
      Array.isArray(snap.categorias) &&
      snap.categorias.some((c) => {
        const n = String(c.nombre || '').trim().toLowerCase();
        return n.length > 0 && !existingCatNames.has(n);
      });

    const existingProvRucs = new Set(
      (db.prepare('SELECT TRIM(ruc) AS r FROM proveedores').all() as { r: string }[]).map((r) => r.r)
    );
    const hasMissingSnapProvs =
      !isPreV3Snapshot &&
      Array.isArray(snap.proveedores) &&
      snap.proveedores.some((pr) => {
        const ruc = String(pr.ruc || '').trim();
        return ruc.length > 0 && !existingProvRucs.has(ruc);
      });

    const existingProdCodes = new Set(
      (db.prepare('SELECT TRIM(codigo) AS c FROM productos').all() as { c: string }[]).map((r) => r.c)
    );
    const hasMissingSnapProducts =
      !isPreV3Snapshot &&
      Array.isArray(snap.productos) &&
      snap.productos.some((p) => {
        const code = String(p.codigo || '').trim();
        return code.length > 0 && !existingProdCodes.has(code);
      });

    // Detect if SQLite is missing user-created records present in the cloud vault snapshot.
    // Never let an outdated pre-v3 snapshot re-insert pruned legacy products or old seed movements into an active DB.
    const needsCatalogRecovery =
      dbProductos === 0 ||
      dbCategorias === 0 ||
      dbProveedores === 0 ||
      (snapPedidos > 0 && dbPedidos === 0) ||
      (snapAjustes > 0 && dbAjustes === 0) ||
      (dbWasFreshlySeeded && !isPreV3Snapshot) ||
      (!isPreV3Snapshot &&
        (snapEntries > dbUserEntries ||
          snapSalidas > dbUserSalidas ||
          snapProductos > dbProductos ||
          snapCategorias > dbCategorias ||
          snapProveedores > dbProveedores ||
          hasMissingSnapCats ||
          hasMissingSnapProvs ||
          hasMissingSnapProducts));

    const catMap = new Map<number, number>();
    if (Array.isArray(snap.categorias)) {
      const findCat = db.prepare('SELECT id FROM categorias WHERE LOWER(nombre) = LOWER(?) LIMIT 1');
      const insCat = db.prepare('INSERT INTO categorias (nombre, descripcion, creado_en) VALUES (?, ?, ?)');
      for (const c of snap.categorias) {
        const oldId = Number(c.id);
        const nombre = String(c.nombre || '').trim();
        if (!nombre) continue;
        let row = findCat.get(nombre) as { id: number } | undefined;
        if (!row && needsCatalogRecovery) {
          const info = insCat.run(nombre, String(c.descripcion || ''), String(c.creado_en || ''));
          row = { id: Number(info.lastInsertRowid) };
        }
        if (row && Number.isFinite(oldId)) catMap.set(oldId, row.id);
      }
    }

    const provMap = new Map<number, number>();
    if (Array.isArray(snap.proveedores)) {
      const findProv = db.prepare('SELECT id FROM proveedores WHERE ruc = ? LIMIT 1');
      const insProv = db.prepare(
        'INSERT INTO proveedores (razon_social, ruc, telefono, correo, direccion, creado_en) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const pr of snap.proveedores) {
        const oldId = Number(pr.id);
        const ruc = String(pr.ruc || '').trim();
        if (!ruc) continue;
        let row = findProv.get(ruc) as { id: number } | undefined;
        if (!row && needsCatalogRecovery) {
          const info = insProv.run(
            String(pr.razon_social || ''),
            ruc,
            String(pr.telefono || ''),
            String(pr.correo || ''),
            String(pr.direccion || ''),
            String(pr.creado_en || '')
          );
          row = { id: Number(info.lastInsertRowid) };
        }
        if (row && Number.isFinite(oldId)) provMap.set(oldId, row.id);
      }
    }

    const prodMap = new Map<number, number>();
    const snapStockByNewProdId = new Map<number, number>();
    if (Array.isArray(snap.productos)) {
      const findProd = db.prepare('SELECT id FROM productos WHERE codigo = ? LIMIT 1');
      const insProd = db.prepare(`
        INSERT INTO productos (
          codigo, nombre, descripcion, precio, precio_compra, imagen_url,
          stock_actual, stock_minimo, categoria_id, proveedor_id, creado_en, actualizado_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const updFreshSeededProd = db.prepare(`
        UPDATE productos
        SET nombre = ?, descripcion = ?, precio = ?, precio_compra = ?, imagen_url = ?,
            stock_actual = ?, stock_minimo = ?, categoria_id = ?, proveedor_id = ?, actualizado_en = ?
        WHERE id = ?
      `);
      for (const p of snap.productos) {
        const oldId = Number(p.id);
        const codigo = String(p.codigo || '').trim();
        if (!codigo) continue;
        const rawNombre = String(p.nombre || '').trim();
        const normalizedNombre =
          rawNombre.toUpperCase() === 'CINTA DE PAPEL'
            ? 'MASKIN DE 3/4 PULG. X 40 YARDAS MULTIUSO'
            : rawNombre;
        let row = findProd.get(codigo) as { id: number } | undefined;
        const newCat = catMap.get(Number(p.categoria_id));
        const newProv = provMap.get(Number(p.proveedor_id));
        if (!row && needsCatalogRecovery) {
          if (newCat && newProv) {
            const info = insProd.run(
              codigo,
              normalizedNombre,
              String(p.descripcion || ''),
              Number(p.precio || 0),
              Number(p.precio_compra ?? p.precio ?? 0),
              String(p.imagen_url || ''),
              Math.max(0, Number(p.stock_actual || 0)),
              Math.max(0, Number(p.stock_minimo ?? 5)),
              newCat,
              newProv,
              String(p.creado_en || ''),
              String(p.actualizado_en || p.creado_en || '')
            );
            row = { id: Number(info.lastInsertRowid) };
          }
        } else if (row && dbWasFreshlySeeded && !isPreV3Snapshot && newCat && newProv) {
          updFreshSeededProd.run(
            normalizedNombre,
            String(p.descripcion || ''),
            Number(p.precio || 0),
            Number(p.precio_compra ?? p.precio ?? 0),
            String(p.imagen_url || ''),
            Math.max(0, Number(p.stock_actual || 0)),
            Math.max(0, Number(p.stock_minimo ?? 5)),
            newCat,
            newProv,
            String(p.actualizado_en || p.creado_en || ''),
            row.id
          );
        }
        if (row && Number.isFinite(oldId)) {
          prodMap.set(oldId, row.id);
          snapStockByNewProdId.set(row.id, Math.max(0, Number(p.stock_actual || 0)));
        }
      }
    }

    // Restore immutable pedidos, pedido_items & pedido_auditoria missing from DB
    const pedMap = new Map<number, number>();
    if (Array.isArray(snap.pedidos) && snap.pedidos.length > 0) {
      const findPed = db.prepare('SELECT id FROM pedidos WHERE numero_pedido = ? LIMIT 1');
      const insPed = db.prepare(`
        INSERT INTO pedidos (
          numero_pedido, usuario_id, direccion_provincial, requirente, solicitud_numero,
          fecha_solicitud, observacion, archivo_nombre, archivo_ruta, archivo_mime,
          pdf_firmado_ruta, pdf_recibi_ruta, pdf_firmado_nombre, pdf_sha256,
          firma_titular, firma_emisor, firma_serie, firma_valida_hasta, firmado_en,
          firma_entrega_titular, firma_entrega_emisor, firma_entrega_serie,
          firma_entrega_valida_hasta, firma_entrega_en, request_nonce,
          estado, motivo_rechazo, numero_egreso, atendido_por, atendido_en, creado_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const itemsByOldPed = new Map<number, Record<string, unknown>[]>();
      if (Array.isArray(snap.pedido_items)) {
        for (const it of snap.pedido_items) {
          const pid = Number(it.pedido_id);
          if (!itemsByOldPed.has(pid)) itemsByOldPed.set(pid, []);
          itemsByOldPed.get(pid)!.push(it);
        }
      }
      const insPedItem = db.prepare('INSERT INTO pedido_items (pedido_id, producto_id, cantidad) VALUES (?, ?, ?)');
      const fallbackUser = db.prepare('SELECT id FROM usuarios ORDER BY id ASC LIMIT 1').get() as
        | { id: number }
        | undefined;

      for (const ped of snap.pedidos) {
        const oldPedId = Number(ped.id);
        const numPed = String(ped.numero_pedido || '').trim();
        if (!numPed) continue;
        const exists = findPed.get(numPed) as { id: number } | undefined;
        if (exists) {
          pedMap.set(oldPedId, exists.id);
          continue;
        }
        const uid =
          (db.prepare('SELECT id FROM usuarios WHERE id = ?').get(Number(ped.usuario_id)) as { id: number } | undefined)
            ?.id ?? fallbackUser?.id;
        if (!uid) continue;
        const att =
          typeof ped.atendido_por === 'number'
            ? ((db.prepare('SELECT id FROM usuarios WHERE id = ?').get(ped.atendido_por) as { id: number } | undefined)
                ?.id ?? null)
            : null;
        try {
          const info = insPed.run(
            numPed,
            uid,
            String(ped.direccion_provincial || 'DIRECCIÓN PROVINCIAL DE LOS RÍOS'),
            String(ped.requirente || ''),
            String(ped.solicitud_numero || ''),
            String(ped.fecha_solicitud || ''),
            String(ped.observacion || ''),
            String(ped.archivo_nombre || ''),
            String(ped.archivo_ruta || ''),
            String(ped.archivo_mime || ''),
            String(ped.pdf_firmado_ruta || ''),
            String(ped.pdf_recibi_ruta || ''),
            String(ped.pdf_firmado_nombre || ''),
            String(ped.pdf_sha256 || ''),
            String(ped.firma_titular || ''),
            String(ped.firma_emisor || ''),
            String(ped.firma_serie || ''),
            String(ped.firma_valida_hasta || ''),
            String(ped.firmado_en || ''),
            String(ped.firma_entrega_titular || ''),
            String(ped.firma_entrega_emisor || ''),
            String(ped.firma_entrega_serie || ''),
            String(ped.firma_entrega_valida_hasta || ''),
            String(ped.firma_entrega_en || ''),
            String(ped.request_nonce || ''),
            String(ped.estado || 'PENDIENTE'),
            String(ped.motivo_rechazo || ''),
            String(ped.numero_egreso || ''),
            att,
            typeof ped.atendido_en === 'string' ? ped.atendido_en : null,
            String(ped.creado_en || '')
          );
          const newPedId = Number(info.lastInsertRowid);
          pedMap.set(oldPedId, newPedId);
          for (const it of itemsByOldPed.get(oldPedId) ?? []) {
            const newProd = prodMap.get(Number(it.producto_id));
            if (newProd) {
              insPedItem.run(newPedId, newProd, Math.max(1, Number(it.cantidad || 1)));
            }
          }
        } catch {
          // Ignore duplicate nonce/pedido conflicts
        }
      }

      if (Array.isArray(snap.pedido_auditoria) && snap.pedido_auditoria.length > 0) {
        const countAudit = db.prepare('SELECT COUNT(*) AS c FROM pedido_auditoria WHERE pedido_id = ?');
        const insAudit = db.prepare(`
          INSERT INTO pedido_auditoria (pedido_id, usuario_id, accion, detalle, pdf_sha256, creado_en)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        const validUserStmt = db.prepare('SELECT id FROM usuarios WHERE id = ?');
        for (const aud of [...snap.pedido_auditoria].reverse()) {
          const newPedId = pedMap.get(Number(aud.pedido_id));
          if (!newPedId) continue;
          const existingCount = (countAudit.get(newPedId) as { c: number }).c;
          if (existingCount > 0 && !dbWasFreshlySeeded) continue;
          const uid =
            typeof aud.usuario_id === 'number'
              ? ((validUserStmt.get(aud.usuario_id) as { id: number } | undefined)?.id ?? null)
              : null;
          insAudit.run(
            newPedId,
            uid,
            String(aud.accion || 'EVENTO'),
            String(aud.detalle || ''),
            String(aud.pdf_sha256 || ''),
            String(aud.creado_en || getEcuadorDateTimeSql())
          );
        }
      }
    }

    // Restore immutable solicitud_secuencias
    if (Array.isArray(snap.solicitud_secuencias)) {
      const upsertSeq = db.prepare(`
        INSERT INTO solicitud_secuencias (anio, ultimo_numero)
        VALUES (?, ?)
        ON CONFLICT(anio) DO UPDATE SET ultimo_numero = MAX(solicitud_secuencias.ultimo_numero, excluded.ultimo_numero)
      `);
      for (const s of snap.solicitud_secuencias) {
        if (typeof s.anio === 'number' && typeof s.ultimo_numero === 'number') {
          upsertSeq.run(s.anio, s.ultimo_numero);
        }
      }
    }

    // Restore immutable entradas, salidas & ajustes missing from DB (deduplicated against seeded rows)
    const recoveredStockProdIds = new Set<number>();
    if (needsCatalogRecovery) {
      if (Array.isArray(snap.entradas) && snapEntries > dbUserEntries) {
        const existingEntRows = db
          .prepare('SELECT producto_id, proveedor_id, cantidad, precio_unitario, fecha_entrada, observacion FROM entradas')
          .all() as {
          producto_id: number;
          proveedor_id: number;
          cantidad: number;
          precio_unitario: number;
          fecha_entrada: string;
          observacion: string;
        }[];
        const existingEntCounts = new Map<string, number>();
        for (const r of existingEntRows) {
          const sig = `${r.producto_id}|${r.proveedor_id}|${r.cantidad}|${r.precio_unitario}|${r.fecha_entrada}|${r.observacion}`;
          existingEntCounts.set(sig, (existingEntCounts.get(sig) ?? 0) + 1);
        }

        const insEnt = db.prepare(`
          INSERT INTO entradas (producto_id, proveedor_id, usuario_id, cantidad, precio_unitario, fecha_entrada, observacion, creado_en)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const e of [...snap.entradas].reverse()) {
          const pid = prodMap.get(Number(e.producto_id));
          const prid = provMap.get(Number(e.proveedor_id));
          if (!pid || !prid) continue;
          const cant = Math.max(1, Number(e.cantidad || 1));
          const precioU = Math.max(0, Number(e.precio_unitario || 0));
          const fechaE = String(e.fecha_entrada || '');
          const obsE = String(e.observacion || '');
          const sig = `${pid}|${prid}|${cant}|${precioU}|${fechaE}|${obsE}`;
          const seen = existingEntCounts.get(sig) ?? 0;
          if (seen > 0) {
            existingEntCounts.set(sig, seen - 1);
            continue;
          }
          const uid =
            typeof e.usuario_id === 'number'
              ? ((db.prepare('SELECT id FROM usuarios WHERE id = ?').get(e.usuario_id) as { id: number } | undefined)
                  ?.id ?? null)
              : null;
          insEnt.run(pid, prid, uid, cant, precioU, fechaE, obsE, String(e.creado_en || ''));
          recoveredStockProdIds.add(pid);
        }
      }

      if (Array.isArray(snap.salidas) && snapSalidas > dbUserSalidas) {
        const existingSalRows = db
          .prepare('SELECT producto_id, cantidad, fecha_salida, numero_egreso, solicitud_numero, motivo FROM salidas')
          .all() as {
          producto_id: number;
          cantidad: number;
          fecha_salida: string;
          numero_egreso: string;
          solicitud_numero: string;
          motivo: string;
        }[];
        const existingSalCounts = new Map<string, number>();
        for (const r of existingSalRows) {
          const sig = `${r.producto_id}|${r.cantidad}|${r.fecha_salida}|${r.numero_egreso}|${r.solicitud_numero}|${r.motivo}`;
          existingSalCounts.set(sig, (existingSalCounts.get(sig) ?? 0) + 1);
        }

        const insSal = db.prepare(`
          INSERT INTO salidas (
            producto_id, usuario_id, cantidad, motivo, destino, fecha_salida, observacion,
            numero_egreso, direccion_provincial, requirente, recibe_nombre, solicitud_numero,
            fecha_solicitud, entrega_nombre, creado_en
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const s of [...snap.salidas].reverse()) {
          const pid = prodMap.get(Number(s.producto_id));
          if (!pid) continue;
          const cant = Math.max(1, Number(s.cantidad || 1));
          const motivo = String(s.motivo || 'Egreso de bodega');
          const fechaS = String(s.fecha_salida || '');
          const numEg = String(s.numero_egreso || '');
          const solNum = String(s.solicitud_numero || '');
          const sig = `${pid}|${cant}|${fechaS}|${numEg}|${solNum}|${motivo}`;
          const seen = existingSalCounts.get(sig) ?? 0;
          if (seen > 0) {
            existingSalCounts.set(sig, seen - 1);
            continue;
          }
          const uid =
            typeof s.usuario_id === 'number'
              ? ((db.prepare('SELECT id FROM usuarios WHERE id = ?').get(s.usuario_id) as { id: number } | undefined)
                  ?.id ?? null)
              : null;
          insSal.run(
            pid,
            uid,
            cant,
            motivo,
            String(s.destino || ''),
            fechaS,
            String(s.observacion || ''),
            numEg,
            String(s.direccion_provincial || 'DIRECCIÓN PROVINCIAL DE LOS RÍOS'),
            String(s.requirente || ''),
            String(s.recibe_nombre || ''),
            solNum,
            String(s.fecha_solicitud || ''),
            String(s.entrega_nombre || ''),
            String(s.creado_en || '')
          );
          recoveredStockProdIds.add(pid);
        }
      }

      if (Array.isArray(snap.ajustes) && dbAjustes === 0) {
        const insAj = db.prepare(`
          INSERT INTO ajustes (producto_id, usuario_id, tipo, cantidad_anterior, cantidad_ajuste, cantidad_nueva, motivo, fecha_ajuste, creado_en)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const a of [...snap.ajustes].reverse()) {
          const pid = prodMap.get(Number(a.producto_id));
          if (!pid) continue;
          const uid =
            typeof a.usuario_id === 'number'
              ? ((db.prepare('SELECT id FROM usuarios WHERE id = ?').get(a.usuario_id) as { id: number } | undefined)
                  ?.id ?? null)
              : null;
          insAj.run(
            pid,
            uid,
            String(a.tipo || 'INCREMENTO'),
            Number(a.cantidad_anterior || 0),
            Number(a.cantidad_ajuste || 0),
            Math.max(0, Number(a.cantidad_nueva || 0)),
            String(a.motivo || ''),
            String(a.fecha_ajuste || ''),
            String(a.creado_en || '')
          );
          recoveredStockProdIds.add(pid);
        }
      }

      if (recoveredStockProdIds.size > 0) {
        const updStock = db.prepare('UPDATE productos SET stock_actual = ? WHERE id = ?');
        for (const pid of recoveredStockProdIds) {
          const targetStock = snapStockByNewProdId.get(pid);
          if (typeof targetStock === 'number') {
            updStock.run(targetStock, pid);
          }
        }
      }
    }

    // Restore monthly report periods (missing periods, or all periods on fresh DB seed)
    if (Array.isArray(snap.reporte_mensual_periodos) && snap.reporte_mensual_periodos.length > 0) {
      const findPer = db.prepare('SELECT periodo FROM reporte_mensual_periodos WHERE periodo = ?');
      const insPer = db.prepare(`
        INSERT OR REPLACE INTO reporte_mensual_periodos (
          periodo, titulo_linea_1, titulo_linea_2, titulo_linea_3, fuente_pdf, total_items, col_headers_json, actualizado_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insSec = db.prepare(`
        INSERT OR REPLACE INTO reporte_mensual_secciones (
          periodo, orden, seccion_key, categoria_nombre, titulo_banner,
          tiene_total, total_merge_cols, tiene_barra_naranja,
          total_saldo_contable, total_valor_ingresos, total_valor_contable,
          total_valor_egresos, total_saldo_contable_oct, total_consumo_precio_total, cell_overrides
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insPerItem = db.prepare(`
        INSERT OR REPLACE INTO reporte_mensual_items (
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

      for (const per of snap.reporte_mensual_periodos) {
        const pCode = String(per.periodo || '').trim();
        if (!pCode) continue;
        const alreadyExists = Boolean(findPer.get(pCode));
        if (alreadyExists && !(dbWasFreshlySeeded && !isPreV3Snapshot)) continue;
        if (alreadyExists && dbWasFreshlySeeded && !isPreV3Snapshot) {
          db.prepare('DELETE FROM reporte_mensual_items WHERE periodo = ?').run(pCode);
          db.prepare('DELETE FROM reporte_mensual_secciones WHERE periodo = ?').run(pCode);
        }
        insPer.run(
          pCode,
          String(per.titulo_linea_1 || 'DELEGACIÓN PROVINCIAL DE LOS RÍOS'),
          String(per.titulo_linea_2 || 'EXISTENCIAS'),
          String(per.titulo_linea_3 || ''),
          String(per.fuente_pdf || ''),
          Number(per.total_items || 0),
          String(per.col_headers_json || '{}'),
          String(per.actualizado_en || '')
        );
        for (const s of (snap.reporte_mensual_secciones ?? []).filter((x) => String(x.periodo) === pCode)) {
          insSec.run(
            pCode,
            Number(s.orden || 0),
            String(s.seccion_key || 'OFICINA'),
            String(s.categoria_nombre || ''),
            String(s.titulo_banner || ''),
            Number(s.tiene_total ?? 1),
            String(s.total_merge_cols || 'A:G'),
            Number(s.tiene_barra_naranja ?? 1),
            s.total_saldo_contable === null ? null : Number(s.total_saldo_contable),
            s.total_valor_ingresos === null ? null : Number(s.total_valor_ingresos),
            s.total_valor_contable === null ? null : Number(s.total_valor_contable),
            s.total_valor_egresos === null ? null : Number(s.total_valor_egresos),
            s.total_saldo_contable_oct === null ? null : Number(s.total_saldo_contable_oct),
            s.total_consumo_precio_total === null ? null : Number(s.total_consumo_precio_total),
            String(s.cell_overrides || '{}')
          );
        }
        for (const it of (snap.reporte_mensual_items ?? []).filter((x) => String(x.periodo) === pCode)) {
          const oldPid = typeof it.producto_id === 'number' ? it.producto_id : null;
          const newPid = oldPid !== null ? (prodMap.get(oldPid) ?? null) : null;
          const rawDesc = String(it.descripcion || '').trim();
          const normalizedDesc =
            rawDesc.toUpperCase() === 'CINTA DE PAPEL'
              ? 'MASKIN DE 3/4 PULG. X 40 YARDAS MULTIUSO'
              : rawDesc;
          insPerItem.run(
            pCode,
            Number(it.orden || 0),
            String(it.seccion_key || 'OFICINA'),
            String(it.categoria_nombre || ''),
            newPid,
            String(it.numero_fila || ''),
            String(it.cta_mayor || ''),
            String(it.codigo_producto || ''),
            normalizedDesc,
            String(it.unidad || 'UNIDAD'),
            Number(it.saldo_sept || 0),
            Number(it.precio_unitario || 0),
            Number(it.precio_unitario_decimales ?? 2),
            Number(it.saldo_contable || 0),
            Number(it.ingresos_oct || 0),
            Number(it.precio_ingreso || 0),
            Number(it.precio_ingreso_decimales ?? 2),
            Number(it.total_existencias || 0),
            Number(it.valor_total_ingresos || 0),
            Number(it.total_valor_contable || 0),
            Number(it.precio_real || 0),
            Number(it.egresos_oct || 0),
            Number(it.valor_total_egresos || 0),
            Number(it.saldo_items_oct || 0),
            Number(it.saldo_contable_oct || 0),
            String(it.num_egreso_nota || ''),
            it.consumo_enero === null ? null : Number(it.consumo_enero),
            it.consumo_precio_unit === null ? null : Number(it.consumo_precio_unit),
            it.consumo_precio_total === null ? null : Number(it.consumo_precio_total),
            String(it.row_highlight || ''),
            String(it.yellow_cols || '[]'),
            Number(it.green_egreso ?? 0),
            Number(it.green_nota ?? 0),
            String(it.cell_overrides || '{}')
          );
        }
      }
    }

    // Restore impresiones_lotes and impresiones_registros if empty in DB
    const dbLotesCount = (db.prepare('SELECT COUNT(*) AS c FROM impresiones_lotes').get() as { c: number }).c;
    if (
      dbLotesCount === 0 &&
      Array.isArray(snap.impresiones_lotes) &&
      snap.impresiones_lotes.length > 0
    ) {
      const insLote = db.prepare(`
        INSERT INTO impresiones_lotes (
          archivo_nombre, subido_por, total_filas, total_paginas, filas_vinculadas,
          creado_en, cloud_object_id, object_key, sha256, tamano_bytes
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
      `);
      const insReg = db.prepare(`
        INSERT INTO impresiones_registros (
          lote_id, usuario_id, usuario_reporte, cedula_reporte, correo_reporte,
          impresora, documento, paginas, copias, fecha, creado_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const loteMap = new Map<number, number>();
      const validUserStmt = db.prepare('SELECT id FROM usuarios WHERE id = ?');

      for (const lote of [...snap.impresiones_lotes].reverse()) {
        const oldLoteId = Number(lote.id);
        const subPor =
          typeof lote.subido_por === 'number'
            ? ((validUserStmt.get(lote.subido_por) as { id: number } | undefined)?.id ?? null)
            : null;
        const info = insLote.run(
          String(lote.archivo_nombre || 'impresiones.xlsx'),
          subPor,
          Number(lote.total_filas || 0),
          Number(lote.total_paginas || 0),
          Number(lote.filas_vinculadas || 0),
          String(lote.creado_en || getEcuadorDateTimeSql()),
          String(lote.object_key || ''),
          String(lote.sha256 || ''),
          Number(lote.tamano_bytes || 0)
        );
        loteMap.set(oldLoteId, Number(info.lastInsertRowid));
      }

      if (Array.isArray(snap.impresiones_registros)) {
        for (const reg of [...snap.impresiones_registros].reverse()) {
          const newLoteId = loteMap.get(Number(reg.lote_id));
          if (!newLoteId) continue;
          const uid =
            typeof reg.usuario_id === 'number'
              ? ((validUserStmt.get(reg.usuario_id) as { id: number } | undefined)?.id ?? null)
              : null;
          insReg.run(
            newLoteId,
            uid,
            String(reg.usuario_reporte || ''),
            String(reg.cedula_reporte || ''),
            String(reg.correo_reporte || ''),
            String(reg.impresora || ''),
            String(reg.documento || ''),
            Number(reg.paginas || 0),
            Number(reg.copias || 1),
            String(reg.fecha || ''),
            String(reg.creado_en || getEcuadorDateTimeSql())
          );
        }
      }
    }

    // Restore notificaciones if empty in DB
    const dbNotifCount = (db.prepare('SELECT COUNT(*) AS c FROM notificaciones').get() as { c: number }).c;
    if (
      dbNotifCount === 0 &&
      Array.isArray(snap.notificaciones) &&
      snap.notificaciones.length > 0
    ) {
      const validUserStmt = db.prepare('SELECT id FROM usuarios WHERE id = ?');
      const insNotif = db.prepare(`
        INSERT INTO notificaciones (usuario_id, pedido_id, tipo, titulo, detalle, numero_egreso, leida, creado_en)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const n of [...snap.notificaciones].reverse()) {
        const uid = (validUserStmt.get(Number(n.usuario_id)) as { id: number } | undefined)?.id;
        if (!uid) continue;
        const oldPedId = typeof n.pedido_id === 'number' ? n.pedido_id : null;
        const newPedId = oldPedId !== null ? (pedMap.get(oldPedId) ?? null) : null;
        insNotif.run(
          uid,
          newPedId,
          String(n.tipo || 'PEDIDO_DESPACHADO'),
          String(n.titulo || ''),
          String(n.detalle || ''),
          String(n.numero_egreso || ''),
          Number(n.leida) === 1 ? 1 : 0,
          String(n.creado_en || getEcuadorDateTimeSql())
        );
      }
    }

    // Restore auth_auditoria if empty in DB
    const dbAuthAuditCount = (db.prepare('SELECT COUNT(*) AS c FROM auth_auditoria').get() as { c: number }).c;
    if (
      dbAuthAuditCount === 0 &&
      Array.isArray(snap.auth_auditoria) &&
      snap.auth_auditoria.length > 0
    ) {
      const validUserStmt = db.prepare('SELECT id FROM usuarios WHERE id = ?');
      const validServStmt = db.prepare('SELECT id FROM servidores WHERE id = ?');
      const insAuthAud = db.prepare(`
        INSERT INTO auth_auditoria (usuario_id, servidor_id, accion, detalle, estado, ip_origen, creado_en)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const a of [...snap.auth_auditoria].reverse()) {
        const uid =
          typeof a.usuario_id === 'number'
            ? ((validUserStmt.get(a.usuario_id) as { id: number } | undefined)?.id ?? null)
            : null;
        const sid =
          typeof a.servidor_id === 'number'
            ? ((validServStmt.get(a.servidor_id) as { id: number } | undefined)?.id ?? null)
            : null;
        insAuthAud.run(
          uid,
          sid,
          String(a.accion || ''),
          String(a.detalle || ''),
          String(a.estado || 'EXITO'),
          String(a.ip_origen || ''),
          String(a.creado_en || getEcuadorDateTimeSql())
        );
      }
    }

    // Restore reportes_mensuales_generados & reindex their archived files in cloud_storage_objects if missing
    const dbRepGenCount = (db.prepare('SELECT COUNT(*) AS c FROM reportes_mensuales_generados').get() as { c: number }).c;
    if (
      dbRepGenCount === 0 &&
      Array.isArray(snap.reportes_mensuales_generados) &&
      snap.reportes_mensuales_generados.length > 0
    ) {
      const insRepGen = db.prepare(`
        INSERT INTO reportes_mensuales_generados (
          periodo, anio, mes, formato, titulo, nombre_archivo, cloud_object_id,
          object_key, sha256, tamano_bytes, total_items, generado_por_id, generado_por_nombre, creado_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const findCloudObj = db.prepare('SELECT id FROM cloud_storage_objects WHERE object_key = ? LIMIT 1');
      const insCloudObj = db.prepare(`
        INSERT OR IGNORE INTO cloud_storage_objects (
          object_key, categoria, entidad_tipo, entidad_id, nombre_archivo, mime_type,
          tamano_bytes, sha256, local_vault_path, cloud_provider, cloud_uri, cloud_synced, cloud_error,
          usuario_id, usuario_nombre, metadata_json, creado_en, actualizado_en
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '', ?, ?, '{}', ?, ?)
      `);
      const provider = getConfiguredCloudProvider();

      for (const r of [...snap.reportes_mensuales_generados].reverse()) {
        const objKey = String(r.object_key || '').trim();
        let cloudObjId: number | null = null;
        if (objKey) {
          const existingCloud = findCloudObj.get(objKey) as { id: number } | undefined;
          if (existingCloud) {
            cloudObjId = existingCloud.id;
          } else {
            const safeKey = sanitizeObjectKey(objKey);
            const diskFile = path.resolve(cloudVaultDir, safeKey);
            if (diskFile.startsWith(cloudVaultDir + path.sep) && fs.existsSync(diskFile)) {
              const fmt = String(r.formato || 'PDF').toUpperCase() === 'EXCEL' ? 'EXCEL' : 'PDF';
              const cat = fmt === 'EXCEL' ? 'REPORTE_EXCEL' : 'REPORTE_PDF';
              const mime =
                fmt === 'EXCEL'
                  ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                  : 'application/pdf';
              const createdAt = String(r.creado_en || getEcuadorDateTimeSql());
              insCloudObj.run(
                safeKey,
                cat,
                'REPORTE_MENSUAL',
                String(r.periodo || ''),
                String(r.nombre_archivo || path.basename(safeKey)),
                mime,
                Number(r.tamano_bytes || fs.statSync(diskFile).size),
                String(r.sha256 || sha256Hex(fs.readFileSync(diskFile))),
                path.relative(cloudVaultDir, diskFile),
                provider,
                `vault://${safeKey}`,
                typeof r.generado_por_id === 'number' ? r.generado_por_id : null,
                String(r.generado_por_nombre || 'Sistema'),
                createdAt,
                createdAt
              );
              cloudObjId = (findCloudObj.get(safeKey) as { id: number } | undefined)?.id ?? null;
            }
          }
        }
        insRepGen.run(
          String(r.periodo || ''),
          Number(r.anio || 2026),
          Number(r.mes || 0),
          String(r.formato || 'PDF').toUpperCase() === 'EXCEL' ? 'EXCEL' : 'PDF',
          String(r.titulo || ''),
          String(r.nombre_archivo || ''),
          cloudObjId,
          objKey,
          String(r.sha256 || ''),
          Number(r.tamano_bytes || 0),
          Number(r.total_items || 0),
          typeof r.generado_por_id === 'number' ? r.generado_por_id : null,
          String(r.generado_por_nombre || 'Sistema'),
          String(r.creado_en || getEcuadorDateTimeSql())
        );
      }
    }
  } catch {
    // Non-blocking startup recovery
  }
}


