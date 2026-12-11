import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { cloudVaultDir, db, uploadsDir, withTransaction } from './server/db.ts';
import {
  checkRateLimit,
  getClientIp,
  hashPassword,
  requireAuth,
  requireRole,
  signToken,
  validateStrongPassword,
  verifyPassword,
  type AuthenticatedRequest,
  type AuthUser,
} from './server/auth.ts';
import {
  normalizeCedulaDigits,
  recordAuthAudit,
} from './server/accountClaimService.ts';
import { parseImpresionesExcel, relinkImpresionesRegistrosToUsers } from './server/impresionesService.ts';
import {
  applyEntradaToMonthlyReports,
  createMonthlyReportPeriodFromPrevious,
  generateMonthlyReportExcelBuffer,
  generateMonthlySummaryExcelBuffer,
  generateUnifiedAllMonthsExcelBuffer,
  getMonthlyReportFromDb,
  getMonthlySummaryConsolidadoFromDb,
  getUnifiedMonthlyWorkbookPreview,
  syncCatalogProductEditToAllMonthlyReports,
  syncCatalogProductToLivePeriods,
  syncExistingLiveMonthlyPeriods,
  syncSalidaToMonthlyReports,
  updateEntradaInMonthlyReports,
  updateMonthlyReportItemInDb,
  type CatalogProductSnapshot,
  type MonthlyItemUpdateInput,
} from './server/monthlyReportExcelService.ts';
import {
  generateMonthlyReportPdfBuffer,
  generateMonthlySummaryPdfBuffer,
} from './server/monthlyReportPdfService.ts';
import { getEcuadorDate, getEcuadorDateTimeSql, getEcuadorFileStamp } from './server/ecuadorTime.ts';
import {
  archiveJsonRecordImmediate,
  archiveObjectToCloud,
  createFullSystemCloudBackup,
  ensurePedidoUploadFileAvailable,
  flushPendingCloudArchives,
  getConfiguredCloudProvider,
  readCloudObjectBufferWithFallback,
  restoreSystemFromCloudVaultIfNeeded,
  restoreUsersFromCloudVault,
  syncExistingRecordsToCloudVault,
  syncRollingBackupImmediate,
  syncUsersCredentialsToCloudVault,
  writeAtomicBuffer,
  type CloudStorageObjectRow,
} from './server/cloudStorageService.ts';

import {
  inspectAndSignPdfWithP12,
  inspectP12Certificate,
  P12SigningError,
  sanitizeSignerHolderName,
  signExistingPdfIncrementalWithP12,
  validateP12Structure,
  verifySignedPdf,
  type CertificateMetadata,
} from './server/pdfSigner.ts';

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '16mb' }));

const inFlightIdempotencyKeys = new Set<string>();

app.use((req: Request, res: Response, next) => {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method) || !req.path.startsWith('/api/')) {
    next();
    return;
  }
  const rawKey = req.headers['x-idempotency-key'];
  const headerKey = typeof rawKey === 'string' ? rawKey.trim().slice(0, 128) : '';
  if (!headerKey) {
    next();
    return;
  }

  const scopedKey = `${req.method}:${req.path}:${headerKey}`;
  try {
    const existing = db
      .prepare('SELECT status_code, response_json FROM idempotency_keys WHERE idempotency_key = ?')
      .get(scopedKey) as { status_code: number; response_json: string } | undefined;
    if (existing) {
      res.status(existing.status_code).json(JSON.parse(existing.response_json));
      return;
    }
  } catch {
    // Proceed cleanly if idempotency lookup encounters invalid JSON
  }

  if (inFlightIdempotencyKeys.has(scopedKey)) {
    res.status(409).json({
      error: 'Esta operación ya se está procesando. Espera la confirmación del servidor.',
    });
    return;
  }

  inFlightIdempotencyKeys.add(scopedKey);
  const originalJson = res.json.bind(res);
  let settled = false;

  res.json = ((body?: unknown) => {
    if (!settled) {
      settled = true;
      inFlightIdempotencyKeys.delete(scopedKey);
      if (res.statusCode >= 200 && res.statusCode < 300) {
        try {
          const authReq = req as AuthenticatedRequest;
          db.prepare(`
            INSERT OR IGNORE INTO idempotency_keys (idempotency_key, method, path, usuario_id, status_code, response_json)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(
            scopedKey,
            req.method,
            req.path,
            authReq.user?.id ?? null,
            res.statusCode,
            JSON.stringify(body ?? {})
          );
          db.exec("DELETE FROM idempotency_keys WHERE creado_en < datetime('now', '-7 days', 'localtime');");
        } catch {
          // Non-fatal idempotency record failure
        }
      }
    }
    return originalJson(body);
  }) as Response['json'];

  res.on('close', () => {
    if (!settled) {
      settled = true;
      inFlightIdempotencyKeys.delete(scopedKey);
    }
  });

  next();
});

async function persistOperationAndBackup(
  usuarioId: number | null = null,
  usuarioNombre = 'Sistema'
): Promise<void> {
  await syncRollingBackupImmediate(usuarioId, usuarioNombre);
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidRuc(ruc: string): boolean {
  return /^\d{10,13}$/.test(ruc);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function parseDecimal4(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round((value + Number.EPSILON) * 10000) / 10000 : NaN;
  }
  if (typeof value !== 'string') return NaN;
  const raw = value.trim().replace(/\s+/g, '');
  if (!raw) return NaN;
  let normalized = raw;
  const hasComma = raw.includes(',');
  const hasDot = raw.includes('.');
  if (hasComma && hasDot) {
    normalized =
      raw.lastIndexOf(',') > raw.lastIndexOf('.')
        ? raw.replace(/\./g, '').replace(',', '.')
        : raw.replace(/,/g, '');
  } else if (hasComma) {
    normalized = raw.replace(',', '.');
  }
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return NaN;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.round((parsed + Number.EPSILON) * 10000) / 10000 : NaN;
}

function sanitizeImageUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > 1_800_000) return '';
  if (trimmed.startsWith('/assets/')) return trimmed;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

// ==================== AUTH & USERS ROUTES ====================

function maskEmailAddress(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  if (local.length <= 2) return `${local[0] || '*'}*@${domain}`;
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

app.get('/api/auth/status', (_req: Request, res: Response) => {
  const adminRow = db
    .prepare("SELECT COUNT(*) as total FROM usuarios WHERE rol = 'ADMIN' AND activo = 1")
    .get() as { total: number };
  res.json({
    hasAdmin: adminRow.total > 0,
    envAdminConfigured: Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim().length > 0),
  });
});

app.post('/api/auth/bootstrap', (_req: Request, res: Response) => {
  res.status(403).json({
    error: 'La creación pública de cuentas está deshabilitada. Utiliza únicamente el formulario de Iniciar sesión.',
  });
});

const AUTH_USER_SELECT = `
  SELECT
    id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad,
    pendiente_activacion, password_actualizada_en, must_change_password,
    CASE WHEN firma_p12_ruta != '' THEN 1 ELSE 0 END AS tiene_firma_p12,
    firma_p12_nombre, firma_p12_actualizada_en
  FROM usuarios
`;

app.post('/api/auth/check-identity', (_req: Request, res: Response) => {
  res.status(403).json({
    error: 'La creación y gestión de cuentas está habilitada únicamente para el Administrador del sistema.',
  });
});

app.post('/api/auth/claim-password', (_req: Request, res: Response) => {
  res.status(403).json({
    error: 'La creación y activación pública de cuentas está deshabilitada. Inicia sesión con la clave temporal asignada por el Administrador.',
  });
});

app.post('/api/auth/register', (_req: Request, res: Response) => {
  res.status(403).json({
    error: 'La opción de crear nuevas cuentas está restringida exclusivamente al rol Administrador.',
  });
});

type LoginDbRow = AuthUser & { password_hash: string; firma_p12_ruta?: string };

function findUserForLogin(cleanId: string, cleanIdDigits: string): LoginDbRow | undefined {
  const exact = db
    .prepare(
      `SELECT id, nombre_completo, username, email, password_hash, rol, activo, cedula, cargo, unidad,
              pendiente_activacion, password_actualizada_en, must_change_password,
              firma_p12_ruta, firma_p12_nombre, firma_p12_actualizada_en
       FROM usuarios
       WHERE LOWER(username) = ? OR LOWER(email) = ? OR (? != '' AND cedula = ?)
       LIMIT 1`
    )
    .get(cleanId, cleanId, cleanIdDigits, cleanIdDigits) as LoginDbRow | undefined;

  if (exact) return exact;

  if (!cleanId.includes('@') && cleanId.length >= 3) {
    const byLocal = db
      .prepare(
        `SELECT id, nombre_completo, username, email, password_hash, rol, activo, cedula, cargo, unidad,
                pendiente_activacion, password_actualizada_en, must_change_password,
                firma_p12_ruta, firma_p12_nombre, firma_p12_actualizada_en
         FROM usuarios
         WHERE INSTR(email, '@') > 1 AND LOWER(SUBSTR(email, 1, INSTR(email, '@') - 1)) = ?
         LIMIT 2`
      )
      .all(cleanId) as unknown as LoginDbRow[];
    if (byLocal.length === 1) {
      return byLocal[0];
    }
  }

  return undefined;
}

function formatAuthUserFromRow(row: LoginDbRow): AuthUser {
  return {
    id: row.id,
    nombre_completo: row.nombre_completo,
    username: row.username,
    email: row.email,
    rol: row.rol,
    activo: row.activo,
    cedula: row.cedula || '',
    cargo: row.cargo || '',
    unidad: row.unidad || '',
    pendiente_activacion: 0,
    password_actualizada_en: row.password_actualizada_en || '',
    must_change_password: row.must_change_password ?? 0,
    tiene_firma_p12: row.firma_p12_ruta ? 1 : 0,
    firma_p12_nombre: row.firma_p12_nombre || '',
    firma_p12_actualizada_en: row.firma_p12_actualizada_en || '',
  };
}

app.post('/api/auth/login', async (req: Request, res: Response) => {
  const clientIp = getClientIp(req);
  const limit = checkRateLimit('login', clientIp, 20, 10 * 60 * 1000);
  if (!limit.allowed) {
    res.status(429).json({
      error: `Demasiados intentos de inicio de sesión. Espera ${limit.retryAfterSec} segundos.`,
    });
    return;
  }

  const { identifier, password } = req.body ?? {};
  const cleanId = typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';
  const cleanIdDigits = normalizeCedulaDigits(identifier);
  const cleanPass = typeof password === 'string' ? password : '';

  if (!cleanId || !cleanPass) {
    res.status(400).json({ error: 'Ingresa tu usuario, cédula o correo y contraseña.' });
    return;
  }

  let row = findUserForLogin(cleanId, cleanIdDigits);

  // 1. Standard credential verification against persisted scrypt hashes
  if (row && verifyPassword(cleanPass, row.password_hash)) {
    if (row.activo !== 1) {
      res.status(403).json({ error: 'Tu cuenta está desactivada. Contacta al administrador.' });
      return;
    }

    if (row.pendiente_activacion === 1 || !row.password_actualizada_en) {
      db.prepare(
        `UPDATE usuarios
         SET pendiente_activacion = 0,
             password_actualizada_en = COALESCE(NULLIF(password_actualizada_en, ''), datetime('now', 'localtime')),
             actualizado_en = datetime('now', 'localtime')
         WHERE id = ?`
      ).run(row.id);
      row = findUserForLogin(cleanId, cleanIdDigits) ?? row;
      await syncUsersCredentialsToCloudVault(row.id, row.nombre_completo);
      await persistOperationAndBackup(row.id, row.nombre_completo);
    }

    const user = formatAuthUserFromRow(row);
    const token = signToken(user);
    res.json({ token, user });
    return;
  }

  const configuredPass = process.env.ADMIN_PASSWORD?.trim() || '';
  const activeAdminRow = db
    .prepare("SELECT COUNT(*) as total FROM usuarios WHERE rol = 'ADMIN' AND activo = 1")
    .get() as { total: number };

  // 2. Server-configured ADMIN_PASSWORD secret support (timing-safe verified)
  if (configuredPass && timingSafeStringEqual(cleanPass, configuredPass)) {
    if (row && row.rol === 'ADMIN') {
      if (row.activo !== 1) {
        res.status(403).json({ error: 'Tu cuenta está desactivada. Contacta al administrador.' });
        return;
      }
      const freshHash = hashPassword(cleanPass);
      db.prepare(
        `UPDATE usuarios
         SET password_hash = ?, pendiente_activacion = 0, must_change_password = 0,
             password_actualizada_en = datetime('now', 'localtime'),
             actualizado_en = datetime('now', 'localtime')
         WHERE id = ?`
      ).run(freshHash, row.id);
      const updated = db.prepare(`${AUTH_USER_SELECT} WHERE id = ?`).get(row.id) as unknown as AuthUser;
      await syncUsersCredentialsToCloudVault(updated.id, updated.nombre_completo);
      await persistOperationAndBackup(updated.id, updated.nombre_completo);
      res.json({ token: signToken(updated), user: updated });
      return;
    }

    if (activeAdminRow.total === 0) {
      try {
        const adminId = withTransaction(() => {
          const check = db
            .prepare("SELECT COUNT(*) as total FROM usuarios WHERE rol = 'ADMIN' AND activo = 1")
            .get() as { total: number };
          if (check.total > 0) throw new Error('ADMIN_EXISTS');

          const freshHash = hashPassword(cleanPass);
          if (row && row.pendiente_activacion === 1 && !row.password_actualizada_en) {
            db.prepare(
              `UPDATE usuarios
               SET password_hash = ?, rol = 'ADMIN', activo = 1,
                   pendiente_activacion = 0, must_change_password = 0,
                   password_actualizada_en = datetime('now', 'localtime')
               WHERE id = ?`
            ).run(freshHash, row.id);
            return row.id;
          }

          const newEmail =
            cleanId.includes('@') && isValidEmail(cleanId)
              ? cleanId
              : `${cleanId.replace(/[^a-z0-9._-]/g, '_') || 'admin'}@contraloria.gob.ec`;
          const newUser = cleanId.includes('@') ? cleanId.split('@')[0] || 'admin' : cleanId;
          const displayName = newUser.replace(/[._-]+/g, ' ').toUpperCase();
          const info = db
            .prepare(
              `INSERT INTO usuarios (
                 nombre_completo, username, email, password_hash, rol, activo,
                 pendiente_activacion, must_change_password, password_actualizada_en
               ) VALUES (?, ?, ?, ?, 'ADMIN', 1, 0, 0, datetime('now', 'localtime'))`
            )
            .run(displayName, newUser, newEmail, freshHash);
          return Number(info.lastInsertRowid);
        });

        relinkImpresionesRegistrosToUsers();
        const adminUser = db.prepare(`${AUTH_USER_SELECT} WHERE id = ?`).get(adminId) as unknown as AuthUser;
        await syncUsersCredentialsToCloudVault(adminUser.id, adminUser.nombre_completo);
        await persistOperationAndBackup(adminUser.id, adminUser.nombre_completo);
        res.json({ token: signToken(adminUser), user: adminUser });
        return;
      } catch {
        // Fall through to standard 401 below
      }
    }
  }

  // 3. Atomic one-time first-run admin claim when NO active ADMIN exists yet and ADMIN_PASSWORD is unset
  if (activeAdminRow.total === 0 && !configuredPass) {
    if (cleanId.length < 3 || cleanPass.length < 6) {
      res.status(400).json({
        error: 'Ingresa un usuario o correo válido (mín. 3 caracteres) y contraseña (mín. 6 caracteres).',
      });
      return;
    }

    if (row && (row.pendiente_activacion === 0 || Boolean(row.password_actualizada_en))) {
      res.status(401).json({ error: 'Credenciales incorrectas.' });
      return;
    }

    try {
      const claimedAdminId = withTransaction(() => {
        const check = db
          .prepare("SELECT COUNT(*) as total FROM usuarios WHERE rol = 'ADMIN' AND activo = 1")
          .get() as { total: number };
        if (check.total > 0) throw new Error('ADMIN_EXISTS');

        const freshHash = hashPassword(cleanPass);
        if (row) {
          db.prepare(
            `UPDATE usuarios
             SET password_hash = ?, rol = 'ADMIN', activo = 1,
                 pendiente_activacion = 0, must_change_password = 0,
                 password_actualizada_en = datetime('now', 'localtime')
             WHERE id = ?`
          ).run(freshHash, row.id);
          return row.id;
        }

        const newEmail =
          cleanId.includes('@') && isValidEmail(cleanId)
            ? cleanId
            : `${cleanId.replace(/[^a-z0-9._-]/g, '_') || 'admin'}@contraloria.gob.ec`;
        const newUser = cleanId.includes('@') ? cleanId.split('@')[0] || 'admin' : cleanId;
        const displayName = newUser.replace(/[._-]+/g, ' ').toUpperCase();
        const info = db
          .prepare(
            `INSERT INTO usuarios (
               nombre_completo, username, email, password_hash, rol, activo,
               pendiente_activacion, must_change_password, password_actualizada_en
             ) VALUES (?, ?, ?, ?, 'ADMIN', 1, 0, 0, datetime('now', 'localtime'))`
          )
          .run(displayName, newUser, newEmail, freshHash);
        return Number(info.lastInsertRowid);
      });

      recordAuthAudit({
        usuario_id: claimedAdminId,
        accion: 'ADMIN_INICIAL_GUARDADO',
        detalle: 'Credenciales de administrador guardadas en base de datos y bóveda en la nube.',
        estado: 'EXITO',
        ip_origen: clientIp,
      });

      relinkImpresionesRegistrosToUsers();
      const adminUser = db.prepare(`${AUTH_USER_SELECT} WHERE id = ?`).get(claimedAdminId) as unknown as AuthUser;
      await syncUsersCredentialsToCloudVault(adminUser.id, adminUser.nombre_completo);
      await persistOperationAndBackup(adminUser.id, adminUser.nombre_completo);
      res.json({ token: signToken(adminUser), user: adminUser });
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg !== 'ADMIN_EXISTS') {
        res.status(400).json({ error: 'No se pudo validar las credenciales ingresadas.' });
        return;
      }
    }
  }

  res.status(401).json({ error: 'Credenciales incorrectas.' });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({ user: req.user });
});

app.post('/api/auth/change-password', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const clientIp = getClientIp(req);
  const { current_password, new_password } = req.body ?? {};
  const currentPwd = typeof current_password === 'string' ? current_password : '';
  const newPwd = typeof new_password === 'string' ? new_password : '';

  if (!currentPwd || !newPwd) {
    res.status(400).json({ error: 'Ingresa tu contraseña actual/temporal y la nueva contraseña.' });
    return;
  }

  const row = db
    .prepare('SELECT id, password_hash, must_change_password FROM usuarios WHERE id = ?')
    .get(req.user!.id) as { id: number; password_hash: string; must_change_password: number } | undefined;

  if (!row || !verifyPassword(currentPwd, row.password_hash)) {
    res.status(401).json({ error: 'La contraseña actual o temporal es incorrecta.' });
    return;
  }

  const strength = validateStrongPassword(newPwd);
  if (!strength.valid) {
    res.status(400).json({ error: strength.error });
    return;
  }

  if (verifyPassword(newPwd, row.password_hash)) {
    res.status(400).json({ error: 'La nueva contraseña debe ser diferente a la contraseña actual o temporal.' });
    return;
  }

  const newHash = hashPassword(newPwd);
  withTransaction(() => {
    db.prepare(
      `UPDATE usuarios
       SET password_hash = ?,
           must_change_password = 0,
           pendiente_activacion = 0,
           password_actualizada_en = datetime('now', 'localtime'),
           actualizado_en = datetime('now', 'localtime')
       WHERE id = ?`
    ).run(newHash, req.user!.id);

    recordAuthAudit({
      usuario_id: req.user!.id,
      accion: row.must_change_password === 1 ? 'CAMBIO_CLAVE_TEMPORAL' : 'CAMBIO_CLAVE',
      detalle:
        row.must_change_password === 1
          ? 'Usuario reemplazó su clave temporal en primer ingreso.'
          : 'Usuario actualizó su contraseña desde el menú de perfil.',
      estado: 'EXITO',
      ip_origen: clientIp,
    });
  });

  const updatedUser = db
    .prepare(`${AUTH_USER_SELECT} WHERE id = ?`)
    .get(req.user!.id) as unknown as AuthUser;

  await syncUsersCredentialsToCloudVault(req.user!.id, updatedUser.nombre_completo);
  await persistOperationAndBackup(req.user!.id, updatedUser.nombre_completo);
  const token = signToken(updatedUser);
  res.json({ token, user: updatedUser });
});

// Admin-only Users Management & Auth Audit
app.get('/api/auth/auditoria', requireAuth, requireRole('ADMIN'), (_req: Request, res: Response) => {
  const rows = db
    .prepare(
      `SELECT
         a.id,
         a.usuario_id,
         a.servidor_id,
         a.accion,
         a.detalle,
         a.estado,
         a.ip_origen,
         a.creado_en,
         COALESCE(u.nombre_completo, s.nombre_completo, '') AS afectado_nombre,
         COALESCE(u.username, s.cedula, '') AS afectado_identificador
       FROM auth_auditoria a
       LEFT JOIN usuarios u ON u.id = a.usuario_id
       LEFT JOIN servidores s ON s.id = a.servidor_id
       ORDER BY a.id DESC
       LIMIT 60`
    )
    .all();
  res.json(rows);
});

app.get('/api/usuarios', requireAuth, requireRole('ADMIN'), (_req: Request, res: Response) => {
  const usuarios = db
    .prepare(
      `SELECT
         id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad,
         pendiente_activacion, password_actualizada_en, must_change_password,
         CASE WHEN firma_p12_ruta != '' THEN 1 ELSE 0 END AS tiene_firma_p12,
         firma_p12_nombre, firma_p12_actualizada_en, creado_en
       FROM usuarios
       ORDER BY id ASC`
    )
    .all();
  res.json(usuarios);
});

app.get('/api/servidores', requireAuth, (_req: Request, res: Response) => {
  const rows = db
    .prepare(
      'SELECT id, item_num, cedula, nombres, apellidos, nombre_completo, cargo, unidad, correo FROM servidores WHERE activo = 1 ORDER BY item_num ASC'
    )
    .all();
  res.json(rows);
});

app.post('/api/usuarios', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const { nombre_completo, username, email, password, rol, cedula, cargo, unidad, clave_temporal } = req.body ?? {};
  const cleanName = typeof nombre_completo === 'string' ? nombre_completo.trim() : '';
  const cleanUser = typeof username === 'string' ? username.trim().toLowerCase() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanPass = typeof password === 'string' ? password : '';
  const cleanCedula = typeof cedula === 'string' ? cedula.trim() : '';
  const cleanCargo = typeof cargo === 'string' ? cargo.trim() : '';
  const cleanUnidad = typeof unidad === 'string' ? unidad.trim() : '';
  const isTempPassword = clave_temporal === false ? 0 : 1;
  if (rol !== undefined && rol !== 'ADMIN' && rol !== 'EMPLEADO') {
    res.status(400).json({ error: 'Rol inválido. Solo se permiten Administrador o Empleado.' });
    return;
  }
  const cleanRole: 'ADMIN' | 'EMPLEADO' = rol === 'ADMIN' ? 'ADMIN' : 'EMPLEADO';

  if (cleanName.length < 3 || cleanUser.length < 3 || !isValidEmail(cleanEmail) || cleanPass.length < 6) {
    res.status(400).json({
      error: 'Datos inválidos. Verifica nombre, usuario, correo y contraseña (mín. 6 caracteres).',
    });
    return;
  }

  try {
    const hash = hashPassword(cleanPass);
    const newId = withTransaction(() => {
      const info = db
        .prepare(
          `INSERT INTO usuarios (
             nombre_completo, username, email, password_hash, rol, activo,
             cedula, cargo, unidad, pendiente_activacion, must_change_password,
             password_actualizada_en, actualizado_en
           )
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 0, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))`
        )
        .run(cleanName, cleanUser, cleanEmail, hash, cleanRole, cleanCedula, cleanCargo, cleanUnidad, isTempPassword);

      const insertedId = Number(info.lastInsertRowid);
      recordAuthAudit({
        usuario_id: insertedId,
        accion: isTempPassword === 1 ? 'ADMIN_CREA_CUENTA_TEMPORAL' : 'ADMIN_CREA_CUENTA',
        detalle: `Cuenta creada por ${req.user?.nombre_completo ?? 'ADMIN'} (${cleanRole}).`,
        estado: 'EXITO',
        ip_origen: getClientIp(req),
      });
      return insertedId;
    });

    relinkImpresionesRegistrosToUsers();
    await syncUsersCredentialsToCloudVault(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');

    const created = db
      .prepare(
        `SELECT
           id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad,
           pendiente_activacion, password_actualizada_en, must_change_password,
           CASE WHEN firma_p12_ruta != '' THEN 1 ELSE 0 END AS tiene_firma_p12,
           firma_p12_nombre, firma_p12_actualizada_en, creado_en
         FROM usuarios WHERE id = ?`
      )
      .get(newId);
    res.status(201).json(created);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Ya existe un usuario con ese username o correo.' });
      return;
    }
    res.status(500).json({ error: 'Error al crear el usuario.' });
  }
});

app.put('/api/usuarios/:id', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de usuario inválido.' });
    return;
  }

  const existing = db.prepare('SELECT id, rol FROM usuarios WHERE id = ?').get(id) as
    | { id: number; rol: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }

  const { nombre_completo, email, rol, activo, password, cedula, cargo, unidad, clave_temporal } = req.body ?? {};
  const cleanName = typeof nombre_completo === 'string' ? nombre_completo.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (rol !== undefined && rol !== 'ADMIN' && rol !== 'EMPLEADO') {
    res.status(400).json({ error: 'Rol inválido. Solo se permiten Administrador o Empleado.' });
    return;
  }
  const cleanRole: 'ADMIN' | 'EMPLEADO' = rol === 'ADMIN' ? 'ADMIN' : 'EMPLEADO';
  const cleanActivo = activo === 0 || activo === false ? 0 : 1;
  const cleanCedula = typeof cedula === 'string' ? cedula.trim() : undefined;
  const cleanCargo = typeof cargo === 'string' ? cargo.trim() : undefined;
  const cleanUnidad = typeof unidad === 'string' ? unidad.trim() : undefined;
  const isTempPassword = clave_temporal === false ? 0 : 1;

  if (cleanName.length < 3 || !isValidEmail(cleanEmail)) {
    res.status(400).json({ error: 'Nombre completo y correo válido son obligatorios.' });
    return;
  }

  if (req.user?.id === id && (cleanActivo === 0 || cleanRole !== 'ADMIN')) {
    res.status(400).json({ error: 'No puedes desactivar ni degradar tu propia cuenta de administrador activa.' });
    return;
  }

  try {
    withTransaction(() => {
      if (typeof password === 'string' && password.length > 0) {
        if (password.length < 6) {
          throw new Error('PASSWORD_TOO_SHORT');
        }
        const hash = hashPassword(password);
        db.prepare(
          `UPDATE usuarios
           SET nombre_completo = ?, email = ?, rol = ?, activo = ?, password_hash = ?,
               pendiente_activacion = 0,
               must_change_password = ?,
               password_actualizada_en = datetime('now', 'localtime'),
               actualizado_en = datetime('now', 'localtime'),
               cedula = COALESCE(?, cedula), cargo = COALESCE(?, cargo), unidad = COALESCE(?, unidad)
           WHERE id = ?`
        ).run(
          cleanName,
          cleanEmail,
          cleanRole,
          cleanActivo,
          hash,
          isTempPassword,
          cleanCedula ?? null,
          cleanCargo ?? null,
          cleanUnidad ?? null,
          id
        );

        recordAuthAudit({
          usuario_id: id,
          accion: isTempPassword === 1 ? 'ADMIN_ASIGNA_CLAVE_TEMPORAL' : 'ADMIN_ACTUALIZA_CLAVE',
          detalle: `Contraseña asignada por ${req.user?.nombre_completo ?? 'ADMIN'}.`,
          estado: 'EXITO',
          ip_origen: getClientIp(req),
        });
      } else {
        db.prepare(
          `UPDATE usuarios
           SET nombre_completo = ?, email = ?, rol = ?, activo = ?,
               actualizado_en = datetime('now', 'localtime'),
               cedula = COALESCE(?, cedula), cargo = COALESCE(?, cargo), unidad = COALESCE(?, unidad)
           WHERE id = ?`
        ).run(cleanName, cleanEmail, cleanRole, cleanActivo, cleanCedula ?? null, cleanCargo ?? null, cleanUnidad ?? null, id);

        recordAuthAudit({
          usuario_id: id,
          accion: 'ADMIN_ACTUALIZA_USUARIO',
          detalle: `Perfil/estado actualizado por ${req.user?.nombre_completo ?? 'ADMIN'} (Rol: ${cleanRole}, Activo: ${cleanActivo === 1 ? 'Sí' : 'No'}).`,
          estado: 'EXITO',
          ip_origen: getClientIp(req),
        });
      }
    });

    relinkImpresionesRegistrosToUsers();
    await syncUsersCredentialsToCloudVault(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');

    const updated = db
      .prepare(
        `SELECT
           id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad,
           pendiente_activacion, password_actualizada_en, must_change_password,
           CASE WHEN firma_p12_ruta != '' THEN 1 ELSE 0 END AS tiene_firma_p12,
           firma_p12_nombre, firma_p12_actualizada_en, creado_en
         FROM usuarios WHERE id = ?`
      )
      .get(id);
    res.json(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'PASSWORD_TOO_SHORT') {
      res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres.' });
      return;
    }
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'El correo electrónico ya pertenece a otro usuario.' });
      return;
    }
    res.status(500).json({ error: 'Error al actualizar el usuario.' });
  }
});

// ==================== PERFIL DE USUARIO: FIRMA DIGITAL .P12 (DESHABILITADO) ====================

app.get('/api/profile/firma-p12', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.status(410).json({ error: 'La carga de firma digital desde el perfil de usuario está deshabilitada.' });
});

app.post('/api/profile/firma-p12', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.status(410).json({ error: 'La carga de firma digital desde el perfil de usuario está deshabilitada.' });
});

app.delete('/api/profile/firma-p12', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.status(410).json({ error: 'La gestión de firma digital desde el perfil de usuario está deshabilitada.' });
});

// ==================== DASHBOARD ROUTES ====================

app.get('/api/dashboard', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (req: AuthenticatedRequest, res: Response) => {
  const kpis = db
    .prepare(`
      SELECT
        COUNT(*) AS total_productos,
        COALESCE(SUM(CASE WHEN stock_actual > stock_minimo THEN 1 ELSE 0 END), 0) AS disponibles,
        COALESCE(SUM(CASE WHEN stock_actual > 0 AND stock_actual <= stock_minimo THEN 1 ELSE 0 END), 0) AS stock_bajo,
        COALESCE(SUM(CASE WHEN stock_actual = 0 THEN 1 ELSE 0 END), 0) AS agotados,
        COALESCE(SUM(stock_actual), 0) AS unidades_totales,
        COALESCE(SUM(precio * stock_actual), 0) AS valor_inventario
      FROM productos
    `)
    .get();

  const totalCategorias = (
    db.prepare('SELECT COUNT(*) AS total FROM categorias').get() as { total: number }
  ).total;
  const totalProveedores = (
    db.prepare('SELECT COUNT(*) AS total FROM proveedores').get() as { total: number }
  ).total;

  const stockPorCategoria = db
    .prepare(`
      SELECT
        c.id,
        c.nombre AS categoria,
        COUNT(p.id) AS cantidad_productos,
        COALESCE(SUM(p.stock_actual), 0) AS unidades,
        COALESCE(SUM(p.precio * p.stock_actual), 0) AS valor
      FROM categorias c
      LEFT JOIN productos p ON p.categoria_id = c.id
      GROUP BY c.id, c.nombre
      ORDER BY unidades DESC
    `)
    .all();

  const movimientosRecientesPorFecha = db
    .prepare(`
      SELECT
        fecha,
        SUM(entradas) AS entradas,
        SUM(salidas) AS salidas
      FROM (
        SELECT fecha_entrada AS fecha, cantidad AS entradas, 0 AS salidas FROM entradas
        UNION ALL
        SELECT fecha_salida AS fecha, 0 AS entradas, cantidad AS salidas FROM salidas
      )
      GROUP BY fecha
      ORDER BY fecha DESC
      LIMIT 10
    `)
    .all()
    .reverse();

  const topProductosEgresados = db
    .prepare(`
      SELECT
        p.id,
        p.codigo,
        p.nombre,
        c.nombre AS categoria,
        COALESCE(SUM(s.cantidad), 0) AS unidades_egresadas,
        p.stock_actual
      FROM salidas s
      JOIN productos p ON p.id = s.producto_id
      JOIN categorias c ON c.id = p.categoria_id
      GROUP BY p.id, p.codigo, p.nombre, c.nombre, p.stock_actual
      ORDER BY unidades_egresadas DESC, p.nombre ASC
      LIMIT 7
    `)
    .all();

  const isAdmin = req.user?.rol === 'ADMIN';
  const alertas = isAdmin
    ? db
        .prepare(`
          SELECT
            p.id,
            p.codigo,
            p.nombre,
            p.stock_actual,
            p.stock_minimo,
            p.precio,
            c.nombre AS categoria_nombre,
            pr.razon_social AS proveedor_nombre
          FROM productos p
          JOIN categorias c ON c.id = p.categoria_id
          JOIN proveedores pr ON pr.id = p.proveedor_id
          WHERE p.stock_actual <= p.stock_minimo
          ORDER BY p.stock_actual ASC, p.nombre ASC
          LIMIT 12
        `)
        .all()
    : [];

  res.json({
    kpis: {
      ...(kpis as Record<string, number>),
      total_categorias: totalCategorias,
      total_proveedores: totalProveedores,
    },
    stockPorCategoria,
    movimientosRecientesPorFecha,
    topProductosEgresados,
    alertas,
  });
});

app.get('/api/notifications', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const rol = req.user?.rol ?? 'EMPLEADO';
  const items: {
    id: string;
    notifId?: number;
    tipo:
      | 'STOCK_AGOTADO'
      | 'STOCK_BAJO'
      | 'PEDIDO_PENDIENTE'
      | 'PEDIDO_ESTADO'
      | 'ENTREGA_FIRMADA'
      | 'PEDIDO_DESPACHADO'
      | 'PEDIDO_RECHAZADO';
    titulo: string;
    detalle: string;
    targetModule: string;
    productId?: number;
    pedidoId?: number;
    numeroEgreso?: string;
    leida?: boolean;
    creadoEn?: string;
  }[] = [];

  let stockBajo = 0;
  let agotados = 0;
  let pedidosPendientes = 0;
  let unreadAlertas = 0;

  // Stock alerts (out-of-stock / low-stock) are strictly visible to ADMIN only
  if (rol === 'ADMIN') {
    const counts = db
      .prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN stock_actual = 0 THEN 1 ELSE 0 END), 0) AS agotados,
          COALESCE(SUM(CASE WHEN stock_actual > 0 AND stock_actual <= stock_minimo THEN 1 ELSE 0 END), 0) AS stock_bajo
        FROM productos
      `)
      .get() as { agotados: number; stock_bajo: number };
    agotados = counts.agotados;
    stockBajo = counts.stock_bajo;

    const alertProds = db
      .prepare(`
        SELECT id, codigo, nombre, stock_actual, stock_minimo
        FROM productos
        WHERE stock_actual <= stock_minimo
        ORDER BY stock_actual ASC, nombre ASC
        LIMIT 5
      `)
      .all() as { id: number; codigo: string; nombre: string; stock_actual: number; stock_minimo: number }[];

    for (const p of alertProds) {
      items.push({
        id: `stock-${p.id}`,
        tipo: p.stock_actual === 0 ? 'STOCK_AGOTADO' : 'STOCK_BAJO',
        titulo: p.stock_actual === 0 ? `Agotado: ${p.nombre}` : `Stock bajo: ${p.nombre}`,
        detalle: `Código ${p.codigo} · Existencia: ${p.stock_actual} / mín. ${p.stock_minimo}`,
        targetModule: 'movimientos',
        productId: p.id,
      });
    }
  }

  if (rol === 'ADMIN') {
    const pedCount = (
      db.prepare("SELECT COUNT(*) AS total FROM pedidos WHERE estado = 'PENDIENTE'").get() as { total: number }
    ).total;
    pedidosPendientes = pedCount;

    const pendingPeds = db
      .prepare(`
        SELECT id, numero_pedido, requirente, fecha_solicitud
        FROM pedidos
        WHERE estado = 'PENDIENTE'
        ORDER BY id DESC
        LIMIT 5
      `)
      .all() as { id: number; numero_pedido: string; requirente: string; fecha_solicitud: string }[];

    for (const ped of pendingPeds) {
      items.unshift({
        id: `ped-${ped.id}`,
        tipo: 'PEDIDO_PENDIENTE',
        titulo: `Pedido pendiente ${ped.numero_pedido}`,
        detalle: `${ped.requirente} · ${ped.fecha_solicitud}`,
        targetModule: 'pedidos',
        pedidoId: ped.id,
      });
    }
  } else {
    const myPending = (
      db
        .prepare("SELECT COUNT(*) AS total FROM pedidos WHERE usuario_id = ? AND estado = 'PENDIENTE'")
        .get(req.user!.id) as { total: number }
    ).total;
    pedidosPendientes = myPending;

    unreadAlertas = (
      db
        .prepare('SELECT COUNT(*) AS total FROM notificaciones WHERE usuario_id = ? AND leida = 0')
        .get(req.user!.id) as { total: number }
    ).total;

    const userNotifs = db
      .prepare(`
        SELECT id, pedido_id, tipo, titulo, detalle, numero_egreso, leida, creado_en
        FROM notificaciones
        WHERE usuario_id = ?
        ORDER BY leida ASC, id DESC
        LIMIT 10
      `)
      .all(req.user!.id) as {
      id: number;
      pedido_id: number | null;
      tipo: 'ENTREGA_FIRMADA' | 'PEDIDO_DESPACHADO' | 'PEDIDO_RECHAZADO';
      titulo: string;
      detalle: string;
      numero_egreso: string;
      leida: number;
      creado_en: string;
    }[];

    const coveredPedidoIds = new Set<number>();
    for (const n of userNotifs) {
      if (n.pedido_id) coveredPedidoIds.add(n.pedido_id);
      items.push({
        id: `notif-${n.id}`,
        notifId: n.id,
        tipo: n.tipo,
        titulo: n.titulo,
        detalle: n.detalle,
        targetModule: 'pedidos',
        pedidoId: n.pedido_id ?? undefined,
        numeroEgreso: n.numero_egreso || undefined,
        leida: n.leida === 1,
        creadoEn: n.creado_en,
      });
    }

    const myRecent = db
      .prepare(`
        SELECT id, numero_pedido, estado, numero_egreso, fecha_solicitud
        FROM pedidos
        WHERE usuario_id = ?
        ORDER BY id DESC
        LIMIT 4
      `)
      .all(req.user!.id) as {
      id: number;
      numero_pedido: string;
      estado: string;
      numero_egreso: string;
      fecha_solicitud: string;
    }[];

    for (const ped of myRecent) {
      if (coveredPedidoIds.has(ped.id) && ped.estado !== 'PENDIENTE') continue;
      items.push({
        id: `myped-${ped.id}`,
        tipo: 'PEDIDO_ESTADO',
        titulo: `Pedido ${ped.numero_pedido}: ${ped.estado}`,
        detalle: ped.numero_egreso ? `Egreso N° ${ped.numero_egreso} · ${ped.fecha_solicitud}` : ped.fecha_solicitud,
        targetModule: 'pedidos',
        pedidoId: ped.id,
        numeroEgreso: ped.numero_egreso || undefined,
        leida: true,
      });
    }
  }

  res.json({
    total_alertas: rol === 'ADMIN' ? stockBajo + agotados + pedidosPendientes : unreadAlertas,
    unread_alertas: unreadAlertas,
    stock_bajo: stockBajo,
    agotados,
    pedidos_pendientes: pedidosPendientes,
    items,
  });
});

app.post('/api/notifications/mark-read', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const rawId = req.body?.notifId;
  if (rawId !== undefined && rawId !== null) {
    const notifId = Number(rawId);
    if (!Number.isInteger(notifId) || notifId <= 0) {
      res.status(400).json({ error: 'ID de notificación inválido.' });
      return;
    }
    db.prepare('UPDATE notificaciones SET leida = 1 WHERE id = ? AND usuario_id = ?').run(notifId, req.user!.id);
  } else {
    db.prepare('UPDATE notificaciones SET leida = 1 WHERE usuario_id = ? AND leida = 0').run(req.user!.id);
  }
  await persistOperationAndBackup(req.user!.id, req.user!.nombre_completo);
  res.json({ ok: true });
});

// ==================== CATEGORIAS ROUTES ====================

app.get('/api/categorias', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (_req: Request, res: Response) => {
  const rows = db
    .prepare(`
      SELECT
        c.id,
        c.nombre,
        c.descripcion,
        c.creado_en,
        COUNT(p.id) AS total_productos,
        COALESCE(SUM(p.stock_actual), 0) AS total_unidades
      FROM categorias c
      LEFT JOIN productos p ON p.categoria_id = c.id
      GROUP BY c.id
      ORDER BY c.nombre ASC
    `)
    .all();
  res.json(rows);
});

app.get('/api/categorias/:id/productos', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de categoría inválido.' });
    return;
  }

  const products = db
    .prepare(`
      SELECT
        p.*,
        c.nombre AS categoria_nombre,
        pr.razon_social AS proveedor_nombre
      FROM productos p
      JOIN categorias c ON c.id = p.categoria_id
      JOIN proveedores pr ON pr.id = p.proveedor_id
      WHERE p.categoria_id = ?
      ORDER BY p.nombre ASC
    `)
    .all(id);
  res.json(products);
});

app.post('/api/categorias', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const { nombre, descripcion } = req.body ?? {};
  const cleanNombre = typeof nombre === 'string' ? nombre.trim() : '';
  const cleanDesc = typeof descripcion === 'string' ? descripcion.trim() : '';

  if (cleanNombre.length < 2) {
    res.status(400).json({ error: 'El nombre de la categoría es obligatorio (mín. 2 caracteres).' });
    return;
  }

  try {
    const createdId = withTransaction(() => {
      const info = db
        .prepare('INSERT INTO categorias (nombre, descripcion) VALUES (?, ?)')
        .run(cleanNombre, cleanDesc);
      return Number(info.lastInsertRowid);
    });
    const created = db.prepare('SELECT * FROM categorias WHERE id = ?').get(createdId);
    await archiveJsonRecordImmediate({
      objectKey: `acciones/categorias/CAT-${createdId}_CREAR_${Date.now()}.json`,
      categoria: 'ACCION_SISTEMA',
      entidadTipo: 'CATEGORIA',
      entidadId: createdId,
      nombreArchivo: `categoria_${createdId}_creada.json`,
      payload: { accion: 'CREAR_CATEGORIA', categoria: created },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });
    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.status(201).json(created);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Ya existe una categoría con ese nombre.' });
      return;
    }
    res.status(500).json({ error: 'Error al registrar la categoría.' });
  }
});

app.put('/api/categorias/:id', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de categoría inválido.' });
    return;
  }

  const { nombre, descripcion } = req.body ?? {};
  const cleanNombre = typeof nombre === 'string' ? nombre.trim() : '';
  const cleanDesc = typeof descripcion === 'string' ? descripcion.trim() : '';

  if (cleanNombre.length < 2) {
    res.status(400).json({ error: 'El nombre de la categoría es obligatorio.' });
    return;
  }

  try {
    const previous = db.prepare('SELECT id, nombre FROM categorias WHERE id = ?').get(id) as
      | { id: number; nombre: string }
      | undefined;
    if (!previous) {
      res.status(404).json({ error: 'Categoría no encontrada.' });
      return;
    }

    withTransaction(() => {
      const result = db
        .prepare('UPDATE categorias SET nombre = ?, descripcion = ? WHERE id = ?')
        .run(cleanNombre, cleanDesc, id);
      if (result.changes === 0) {
        throw new Error('CATEGORY_NOT_FOUND');
      }
      if (previous.nombre.trim() !== cleanNombre) {
        db.prepare(`
          UPDATE reporte_mensual_items
          SET categoria_nombre = ?
          WHERE producto_id IN (SELECT id FROM productos WHERE categoria_id = ?)
             OR LOWER(TRIM(categoria_nombre)) = LOWER(TRIM(?))
        `).run(cleanNombre, id, previous.nombre);
        db.prepare(`
          UPDATE reporte_mensual_secciones
          SET categoria_nombre = ?
          WHERE LOWER(TRIM(categoria_nombre)) = LOWER(TRIM(?))
        `).run(cleanNombre, previous.nombre);
      }
    });

    const updated = db.prepare('SELECT * FROM categorias WHERE id = ?').get(id);
    await archiveJsonRecordImmediate({
      objectKey: `acciones/categorias/CAT-${id}_ACTUALIZAR_${Date.now()}.json`,
      categoria: 'ACCION_SISTEMA',
      entidadTipo: 'CATEGORIA',
      entidadId: id,
      nombreArchivo: `categoria_${id}_actualizada.json`,
      payload: { accion: 'ACTUALIZAR_CATEGORIA', antes: previous, categoria: updated },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });
    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.json(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'CATEGORY_NOT_FOUND') {
      res.status(404).json({ error: 'Categoría no encontrada.' });
      return;
    }
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Ya existe otra categoría con ese nombre.' });
      return;
    }
    res.status(500).json({ error: 'Error al actualizar la categoría.' });
  }
});

app.delete('/api/categorias/:id', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de categoría inválido.' });
    return;
  }

  const linked = (
    db.prepare('SELECT COUNT(*) AS total FROM productos WHERE categoria_id = ?').get(id) as { total: number }
  ).total;
  if (linked > 0) {
    res.status(409).json({
      error: `No se puede eliminar la categoría porque tiene ${linked} producto(s) asociado(s).`,
    });
    return;
  }

  const before = db.prepare('SELECT * FROM categorias WHERE id = ?').get(id);
  const result = db.prepare('DELETE FROM categorias WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Categoría no encontrada.' });
    return;
  }
  await archiveJsonRecordImmediate({
    objectKey: `acciones/categorias/CAT-${id}_ELIMINAR_${Date.now()}.json`,
    categoria: 'ACCION_SISTEMA',
    entidadTipo: 'CATEGORIA',
    entidadId: id,
    nombreArchivo: `categoria_${id}_eliminada.json`,
    payload: { accion: 'ELIMINAR_CATEGORIA', categoria: before },
    usuarioId: req.user?.id ?? null,
    usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
  });
  await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
  res.json({ ok: true });
});

// ==================== PROVEEDORES ROUTES ====================

app.get('/api/proveedores', requireAuth, requireRole('ADMIN'), (_req: Request, res: Response) => {
  const rows = db
    .prepare(`
      SELECT
        pr.*,
        COUNT(p.id) AS total_productos
      FROM proveedores pr
      LEFT JOIN productos p ON p.proveedor_id = pr.id
      GROUP BY pr.id
      ORDER BY pr.razon_social ASC
    `)
    .all();
  res.json(rows);
});

app.post('/api/proveedores', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const { razon_social, ruc, telefono, correo, direccion } = req.body ?? {};
  const cleanRazon = typeof razon_social === 'string' ? razon_social.trim() : '';
  const cleanRuc = typeof ruc === 'string' ? ruc.trim() : '';
  const cleanTel = typeof telefono === 'string' ? telefono.trim() : '';
  const cleanCorreo = typeof correo === 'string' ? correo.trim().toLowerCase() : '';
  const cleanDir = typeof direccion === 'string' ? direccion.trim() : '';

  if (
    cleanRazon.length < 3 ||
    !isValidRuc(cleanRuc) ||
    cleanTel.length < 6 ||
    !isValidEmail(cleanCorreo) ||
    cleanDir.length < 5
  ) {
    res.status(400).json({
      error: 'Datos inválidos. Verifica razón social, RUC (11 dígitos numéricos), teléfono, correo y dirección.',
    });
    return;
  }

  try {
    const createdId = withTransaction(() => {
      const info = db
        .prepare('INSERT INTO proveedores (razon_social, ruc, telefono, correo, direccion) VALUES (?, ?, ?, ?, ?)')
        .run(cleanRazon, cleanRuc, cleanTel, cleanCorreo, cleanDir);
      return Number(info.lastInsertRowid);
    });
    const created = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(createdId);
    await archiveJsonRecordImmediate({
      objectKey: `acciones/proveedores/PROV-${createdId}_CREAR_${Date.now()}.json`,
      categoria: 'ACCION_SISTEMA',
      entidadTipo: 'PROVEEDOR',
      entidadId: createdId,
      nombreArchivo: `proveedor_${createdId}_creado.json`,
      payload: { accion: 'CREAR_PROVEEDOR', proveedor: created },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });
    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.status(201).json(created);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Ya existe un proveedor registrado con ese RUC.' });
      return;
    }
    res.status(500).json({ error: 'Error al registrar el proveedor.' });
  }
});

app.put('/api/proveedores/:id', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de proveedor inválido.' });
    return;
  }

  const { razon_social, ruc, telefono, correo, direccion } = req.body ?? {};
  const cleanRazon = typeof razon_social === 'string' ? razon_social.trim() : '';
  const cleanRuc = typeof ruc === 'string' ? ruc.trim() : '';
  const cleanTel = typeof telefono === 'string' ? telefono.trim() : '';
  const cleanCorreo = typeof correo === 'string' ? correo.trim().toLowerCase() : '';
  const cleanDir = typeof direccion === 'string' ? direccion.trim() : '';

  if (
    cleanRazon.length < 3 ||
    !isValidRuc(cleanRuc) ||
    cleanTel.length < 6 ||
    !isValidEmail(cleanCorreo) ||
    cleanDir.length < 5
  ) {
    res.status(400).json({
      error: 'Verifica razón social, RUC (11 dígitos), teléfono, correo válido y dirección.',
    });
    return;
  }

  try {
    const result = db
      .prepare(
        'UPDATE proveedores SET razon_social = ?, ruc = ?, telefono = ?, correo = ?, direccion = ? WHERE id = ?'
      )
      .run(cleanRazon, cleanRuc, cleanTel, cleanCorreo, cleanDir, id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Proveedor no encontrado.' });
      return;
    }
    const updated = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(id);
    await archiveJsonRecordImmediate({
      objectKey: `acciones/proveedores/PROV-${id}_ACTUALIZAR_${Date.now()}.json`,
      categoria: 'ACCION_SISTEMA',
      entidadTipo: 'PROVEEDOR',
      entidadId: id,
      nombreArchivo: `proveedor_${id}_actualizado.json`,
      payload: { accion: 'ACTUALIZAR_PROVEEDOR', proveedor: updated },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });
    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.json(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Ya existe otro proveedor con ese RUC.' });
      return;
    }
    res.status(500).json({ error: 'Error al actualizar el proveedor.' });
  }
});

app.delete('/api/proveedores/:id', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de proveedor inválido.' });
    return;
  }

  const linkedProducts = (
    db.prepare('SELECT COUNT(*) AS total FROM productos WHERE proveedor_id = ?').get(id) as { total: number }
  ).total;
  const linkedEntries = (
    db.prepare('SELECT COUNT(*) AS total FROM entradas WHERE proveedor_id = ?').get(id) as { total: number }
  ).total;

  if (linkedProducts > 0 || linkedEntries > 0) {
    res.status(409).json({
      error: 'No se puede eliminar el proveedor porque tiene productos o ingresos históricos vinculados.',
    });
    return;
  }

  const before = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(id);
  const result = db.prepare('DELETE FROM proveedores WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Proveedor no encontrado.' });
    return;
  }
  await archiveJsonRecordImmediate({
    objectKey: `acciones/proveedores/PROV-${id}_ELIMINAR_${Date.now()}.json`,
    categoria: 'ACCION_SISTEMA',
    entidadTipo: 'PROVEEDOR',
    entidadId: id,
    nombreArchivo: `proveedor_${id}_eliminado.json`,
    payload: { accion: 'ELIMINAR_PROVEEDOR', proveedor: before },
    usuarioId: req.user?.id ?? null,
    usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
  });
  await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
  res.json({ ok: true });
});

app.get('/api/proveedores/:id/compras', requireAuth, requireRole('ADMIN'), (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de proveedor inválido.' });
    return;
  }

  const compras = db
    .prepare(`
      SELECT
        e.id,
        e.fecha_entrada,
        p.codigo AS producto_codigo,
        p.nombre AS producto_nombre,
        e.cantidad,
        e.precio_unitario,
        (e.cantidad * e.precio_unitario) AS total,
        e.observacion,
        COALESCE(u.nombre_completo, 'Sistema inicial') AS responsable
      FROM entradas e
      JOIN productos p ON p.id = e.producto_id
      LEFT JOIN usuarios u ON u.id = e.usuario_id
      WHERE e.proveedor_id = ?
      ORDER BY e.fecha_entrada DESC, e.id DESC
    `)
    .all(id) as { cantidad: number; total: number }[];

  const totalUnidades = compras.reduce((acc, c) => acc + c.cantidad, 0);
  const totalInvertido = compras.reduce((acc, c) => acc + c.total, 0);

  res.json({
    resumen: {
      total_ordenes: compras.length,
      total_unidades: totalUnidades,
      total_invertido: totalInvertido,
    },
    compras,
  });
});

// ==================== PRODUCTOS ROUTES ====================

app.get('/api/productos', requireAuth, (req: Request, res: Response) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const categoriaId = Number(req.query.categoriaId || 0);
  const proveedorId = Number(req.query.proveedorId || 0);
  const estado = typeof req.query.estado === 'string' ? req.query.estado : '';

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (q) {
    conditions.push('(p.codigo LIKE ? OR p.nombre LIKE ? OR p.descripcion LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (categoriaId > 0) {
    conditions.push('p.categoria_id = ?');
    params.push(categoriaId);
  }
  if (proveedorId > 0) {
    conditions.push('p.proveedor_id = ?');
    params.push(proveedorId);
  }
  if (estado === 'DISPONIBLE') {
    conditions.push('p.stock_actual > p.stock_minimo');
  } else if (estado === 'STOCK_BAJO') {
    conditions.push('p.stock_actual > 0 AND p.stock_actual <= p.stock_minimo');
  } else if (estado === 'AGOTADO') {
    conditions.push('p.stock_actual = 0');
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `
    SELECT
      p.*,
      c.nombre AS categoria_nombre,
      pr.razon_social AS proveedor_nombre
    FROM productos p
    JOIN categorias c ON c.id = p.categoria_id
    JOIN proveedores pr ON pr.id = p.proveedor_id
    ${whereClause}
    ORDER BY p.id DESC
  `;

  const rows = db.prepare(sql).all(...params);
  res.json(rows);
});

app.post('/api/productos', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const {
    codigo,
    nombre,
    descripcion,
    precio,
    precio_compra,
    imagen_url,
    stock_actual,
    stock_minimo,
    categoria_id,
    proveedor_id,
  } = req.body ?? {};

  const cleanCodigo = typeof codigo === 'string' ? codigo.trim() : '';
  const cleanNombre = typeof nombre === 'string' ? nombre.trim() : '';
  const cleanDesc = typeof descripcion === 'string' ? descripcion.trim() : '';
  const numPrecio = parseDecimal4(precio);
  const numPrecioCompra =
    precio_compra !== undefined && precio_compra !== '' && Number.isFinite(parseDecimal4(precio_compra))
      ? parseDecimal4(precio_compra)
      : numPrecio;
  const cleanImg = sanitizeImageUrl(imagen_url);
  const numStock = Number(stock_actual);
  const numMin = Number(stock_minimo ?? 5);
  const numCat = Number(categoria_id);
  const numProv = Number(proveedor_id);

  if (
    cleanCodigo.length < 2 ||
    cleanNombre.length < 2 ||
    !Number.isFinite(numPrecio) ||
    numPrecio < 0 ||
    !Number.isFinite(numPrecioCompra) ||
    numPrecioCompra < 0 ||
    !isNonNegativeInt(numStock) ||
    !isNonNegativeInt(numMin) ||
    !isPositiveInt(numCat) ||
    !isPositiveInt(numProv)
  ) {
    res.status(400).json({
      error: 'Datos inválidos. Verifica código único, nombre, precios (>= 0), stock entero (>= 0), categoría y proveedor.',
    });
    return;
  }

  const dupName = db
    .prepare('SELECT id FROM productos WHERE LOWER(nombre) = LOWER(?)')
    .get(cleanNombre) as { id: number } | undefined;
  if (dupName) {
    res.status(409).json({ error: 'Ya existe un producto registrado con ese nombre exacto.' });
    return;
  }

  try {
    const fechaRegistro = getEcuadorDate();
    const { newProdId, initialEntradaId } = withTransaction(() => {
      const info = db
        .prepare(`
          INSERT INTO productos (codigo, nombre, descripcion, precio, precio_compra, imagen_url, stock_actual, stock_minimo, categoria_id, proveedor_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(cleanCodigo, cleanNombre, cleanDesc, numPrecio, numPrecioCompra, cleanImg, numStock, numMin, numCat, numProv);

      const prodId = Number(info.lastInsertRowid);
      let entId: number | null = null;
      if (numStock > 0) {
        const entryUnitPrice = numPrecioCompra > 0 ? numPrecioCompra : numPrecio;
        const entInfo = db
          .prepare(`
            INSERT INTO entradas (producto_id, proveedor_id, usuario_id, cantidad, precio_unitario, fecha_entrada, observacion)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            prodId,
            numProv,
            req.user?.id ?? null,
            numStock,
            entryUnitPrice,
            fechaRegistro,
            'Ingreso inicial por registro de nuevo ítem'
          );
        entId = Number(entInfo.lastInsertRowid);
      }

      syncCatalogProductToLivePeriods(prodId, fechaRegistro.slice(0, 7));

      return { newProdId: prodId, initialEntradaId: entId };
    });

    const created = db
      .prepare(`
        SELECT p.*, c.nombre AS categoria_nombre, pr.razon_social AS proveedor_nombre
        FROM productos p
        JOIN categorias c ON c.id = p.categoria_id
        JOIN proveedores pr ON pr.id = p.proveedor_id
        WHERE p.id = ?
      `)
      .get(newProdId);

    if (initialEntradaId) {
      const createdEntrada = db
        .prepare(`
          SELECT
            e.*,
            p.codigo AS producto_codigo,
            p.nombre AS producto_nombre,
            p.stock_actual AS nuevo_stock,
            pr.razon_social AS proveedor_nombre,
            COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre
          FROM entradas e
          JOIN productos p ON p.id = e.producto_id
          JOIN proveedores pr ON pr.id = e.proveedor_id
          LEFT JOIN usuarios u ON u.id = e.usuario_id
          WHERE e.id = ?
        `)
        .get(initialEntradaId);

      await archiveJsonRecordImmediate({
        objectKey: `acciones/entradas/ENT-${initialEntradaId}_${Date.now()}.json`,
        categoria: 'ACCION_SISTEMA',
        entidadTipo: 'ENTRADA',
        entidadId: initialEntradaId,
        nombreArchivo: `entrada_${initialEntradaId}.json`,
        payload: { accion: 'REGISTRAR_ENTRADA', entrada: createdEntrada },
        usuarioId: req.user?.id ?? null,
        usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
      });
    }

    await archiveJsonRecordImmediate({
      objectKey: `items/PROD-${newProdId}_CREAR_${Date.now()}.json`,
      categoria: 'REGISTRO_ITEM',
      entidadTipo: 'PRODUCTO',
      entidadId: newProdId,
      nombreArchivo: `item_${cleanCodigo}_${newProdId}.json`,
      payload: { accion: 'CREAR_ITEM', item: created },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });
    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.status(201).json(created);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'El código de barras o código único ya pertenece a otro producto.' });
      return;
    }
    if (msg.includes('FOREIGN KEY')) {
      res.status(400).json({ error: 'Categoría o proveedor seleccionado no existe.' });
      return;
    }
    res.status(500).json({ error: 'Error al registrar el producto.' });
  }
});

app.put('/api/productos/:id', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de producto inválido.' });
    return;
  }

  const {
    codigo,
    nombre,
    descripcion,
    precio,
    precio_compra,
    imagen_url,
    stock_actual,
    stock_minimo,
    categoria_id,
    proveedor_id,
  } = req.body ?? {};

  const cleanCodigo = typeof codigo === 'string' ? codigo.trim() : '';
  const cleanNombre = typeof nombre === 'string' ? nombre.trim() : '';
  const cleanDesc = typeof descripcion === 'string' ? descripcion.trim() : '';
  const numPrecio = parseDecimal4(precio);
  const numPrecioCompra =
    precio_compra !== undefined && precio_compra !== '' && Number.isFinite(parseDecimal4(precio_compra))
      ? parseDecimal4(precio_compra)
      : numPrecio;
  const cleanImg = sanitizeImageUrl(imagen_url);
  const numStock = Number(stock_actual);
  const numMin = Number(stock_minimo ?? 5);
  const numCat = Number(categoria_id);
  const numProv = Number(proveedor_id);

  if (
    cleanCodigo.length < 2 ||
    cleanNombre.length < 2 ||
    !Number.isFinite(numPrecio) ||
    numPrecio < 0 ||
    !Number.isFinite(numPrecioCompra) ||
    numPrecioCompra < 0 ||
    !isNonNegativeInt(numStock) ||
    !isNonNegativeInt(numMin) ||
    !isPositiveInt(numCat) ||
    !isPositiveInt(numProv)
  ) {
    res.status(400).json({ error: 'Datos inválidos para actualizar el producto.' });
    return;
  }

  const dupName = db
    .prepare('SELECT id FROM productos WHERE LOWER(nombre) = LOWER(?) AND id != ?')
    .get(cleanNombre, id) as { id: number } | undefined;
  if (dupName) {
    res.status(409).json({ error: 'Ya existe otro producto con ese nombre exacto.' });
    return;
  }

  try {
    const { oldProd, updated } = withTransaction(() => {
      const prev = db
        .prepare(`
          SELECT p.id, p.codigo, p.nombre, p.descripcion, p.precio, p.precio_compra, p.stock_actual,
                 p.categoria_id, c.nombre AS categoria_nombre
          FROM productos p
          JOIN categorias c ON c.id = p.categoria_id
          WHERE p.id = ?
        `)
        .get(id) as CatalogProductSnapshot | undefined;

      if (!prev) {
        throw new Error('PRODUCT_NOT_FOUND');
      }

      const ecuadorNow = getEcuadorDateTimeSql();
      const result = db
        .prepare(`
          UPDATE productos
          SET codigo = ?, nombre = ?, descripcion = ?, precio = ?, precio_compra = ?, imagen_url = ?,
              stock_actual = ?, stock_minimo = ?, categoria_id = ?, proveedor_id = ?,
              actualizado_en = ?
          WHERE id = ?
        `)
        .run(cleanCodigo, cleanNombre, cleanDesc, numPrecio, numPrecioCompra, cleanImg, numStock, numMin, numCat, numProv, ecuadorNow, id);

      if (result.changes === 0) {
        throw new Error('PRODUCT_NOT_FOUND');
      }

      const next = db
        .prepare(`
          SELECT p.*, c.nombre AS categoria_nombre, pr.razon_social AS proveedor_nombre
          FROM productos p
          JOIN categorias c ON c.id = p.categoria_id
          JOIN proveedores pr ON pr.id = p.proveedor_id
          WHERE p.id = ?
        `)
        .get(id) as CatalogProductSnapshot & Record<string, unknown>;

      syncCatalogProductEditToAllMonthlyReports(prev, next);
      return { oldProd: prev, updated: next };
    });

    await archiveJsonRecordImmediate({
      objectKey: `items/PROD-${id}_ACTUALIZAR_${Date.now()}.json`,
      categoria: 'REGISTRO_ITEM',
      entidadTipo: 'PRODUCTO',
      entidadId: id,
      nombreArchivo: `item_${cleanCodigo}_${id}_actualizado.json`,
      payload: { accion: 'ACTUALIZAR_ITEM', antes: oldProd, item: updated },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });
    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.json(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'PRODUCT_NOT_FOUND') {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'Ya existe otro producto con ese código único.' });
      return;
    }
    res.status(500).json({ error: 'Error al actualizar el producto.' });
  }
});

app.delete('/api/productos/:id', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de producto inválido.' });
    return;
  }

  const entradasCount = (
    db.prepare('SELECT COUNT(*) AS total FROM entradas WHERE producto_id = ?').get(id) as { total: number }
  ).total;
  const salidasCount = (
    db.prepare('SELECT COUNT(*) AS total FROM salidas WHERE producto_id = ?').get(id) as { total: number }
  ).total;
  const ajustesCount = (
    db.prepare('SELECT COUNT(*) AS total FROM ajustes WHERE producto_id = ?').get(id) as { total: number }
  ).total;
  const pedidoItemsCount = (
    db.prepare('SELECT COUNT(*) AS total FROM pedido_items WHERE producto_id = ?').get(id) as { total: number }
  ).total;

  if (entradasCount > 0 || salidasCount > 0 || ajustesCount > 0 || pedidoItemsCount > 0) {
    res.status(409).json({
      error: 'No se puede eliminar este producto porque posee historial de movimientos o solicitudes registradas.',
    });
    return;
  }

  const before = db.prepare('SELECT * FROM productos WHERE id = ?').get(id);
  const result = db.prepare('DELETE FROM productos WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Producto no encontrado.' });
    return;
  }
  await archiveJsonRecordImmediate({
    objectKey: `items/PROD-${id}_ELIMINAR_${Date.now()}.json`,
    categoria: 'REGISTRO_ITEM',
    entidadTipo: 'PRODUCTO',
    entidadId: id,
    nombreArchivo: `item_${id}_eliminado.json`,
    payload: { accion: 'ELIMINAR_ITEM', item: before },
    usuarioId: req.user?.id ?? null,
    usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
  });
  await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
  res.json({ ok: true });
});

app.get('/api/productos/:id/movimientos', requireAuth, requireRole('ADMIN'), (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de producto inválido.' });
    return;
  }

  const rows = db
    .prepare(`
      SELECT * FROM (
        SELECT
          ('E-' || e.id) AS folio,
          'ENTRADA' AS tipo,
          '' AS subtipo,
          e.fecha_entrada AS fecha,
          e.producto_id,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          e.cantidad,
          pr.razon_social AS contraparte,
          e.observacion AS detalle,
          COALESCE(u.nombre_completo, 'Sistema inicial') AS responsable,
          e.creado_en
        FROM entradas e
        JOIN productos p ON p.id = e.producto_id
        JOIN proveedores pr ON pr.id = e.proveedor_id
        LEFT JOIN usuarios u ON u.id = e.usuario_id
        WHERE e.producto_id = ?

        UNION ALL

        SELECT
          ('S-' || s.id) AS folio,
          'SALIDA' AS tipo,
          '' AS subtipo,
          s.fecha_salida AS fecha,
          s.producto_id,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          s.cantidad,
          CASE WHEN s.destino != '' THEN s.destino ELSE s.motivo END AS contraparte,
          CASE WHEN s.observacion != '' THEN (s.motivo || ' — ' || s.observacion) ELSE s.motivo END AS detalle,
          COALESCE(u.nombre_completo, 'Sistema inicial') AS responsable,
          s.creado_en
        FROM salidas s
        JOIN productos p ON p.id = s.producto_id
        LEFT JOIN usuarios u ON u.id = s.usuario_id
        WHERE s.producto_id = ?

        UNION ALL

        SELECT
          ('A-' || a.id) AS folio,
          'AJUSTE' AS tipo,
          a.tipo AS subtipo,
          a.fecha_ajuste AS fecha,
          a.producto_id,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          a.cantidad_ajuste AS cantidad,
          ('Stock: ' || a.cantidad_anterior || ' → ' || a.cantidad_nueva) AS contraparte,
          a.motivo AS detalle,
          COALESCE(u.nombre_completo, 'Administrador') AS responsable,
          a.creado_en
        FROM ajustes a
        JOIN productos p ON p.id = a.producto_id
        LEFT JOIN usuarios u ON u.id = a.usuario_id
        WHERE a.producto_id = ?
      )
      ORDER BY fecha DESC, creado_en DESC
      LIMIT 25
    `)
    .all(id, id, id);

  res.json(rows);
});

// ==================== ENTRADAS ROUTES ====================

app.get('/api/entradas', requireAuth, requireRole('ADMIN'), (req: Request, res: Response) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : '';
  const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : '';

  const conditions: string[] = [];
  const params: string[] = [];

  if (q) {
    conditions.push('(p.codigo LIKE ? OR p.nombre LIKE ? OR pr.razon_social LIKE ? OR e.observacion LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  if (desde) {
    conditions.push('e.fecha_entrada >= ?');
    params.push(desde);
  }
  if (hasta) {
    conditions.push('e.fecha_entrada <= ?');
    params.push(hasta);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT
        e.*,
        p.codigo AS producto_codigo,
        p.nombre AS producto_nombre,
        pr.razon_social AS proveedor_nombre,
        COALESCE(u.nombre_completo, 'Sistema inicial') AS usuario_nombre
      FROM entradas e
      JOIN productos p ON p.id = e.producto_id
      JOIN proveedores pr ON pr.id = e.proveedor_id
      LEFT JOIN usuarios u ON u.id = e.usuario_id
      ${whereClause}
      ORDER BY e.fecha_entrada DESC, e.id DESC
    `)
    .all(...params);
  res.json(rows);
});

app.post('/api/entradas', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const { producto_id, proveedor_id, cantidad, precio_unitario, fecha_entrada, observacion } = req.body ?? {};
  const numProd = Number(producto_id);
  const numProv = Number(proveedor_id);
  const numCant = Number(cantidad);
  const numPrecio = parseDecimal4(precio_unitario);
  const cleanFecha = typeof fecha_entrada === 'string' ? fecha_entrada.trim() : '';
  const cleanObs = typeof observacion === 'string' ? observacion.trim() : '';

  if (
    !isPositiveInt(numProd) ||
    !isPositiveInt(numProv) ||
    !isPositiveInt(numCant) ||
    !Number.isFinite(numPrecio) ||
    numPrecio < 0 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(cleanFecha)
  ) {
    res.status(400).json({
      error: 'Datos inválidos. Selecciona producto, proveedor, cantidad entera (> 0), precio (>= 0, hasta 4 decimales) y fecha válida.',
    });
    return;
  }

  try {
    const createdId = withTransaction(() => {
      const prod = db.prepare('SELECT id FROM productos WHERE id = ?').get(numProd);
      if (!prod) throw new Error('PRODUCT_NOT_FOUND');

      const prov = db.prepare('SELECT id FROM proveedores WHERE id = ?').get(numProv);
      if (!prov) throw new Error('PROVIDER_NOT_FOUND');

      const info = db
        .prepare(`
          INSERT INTO entradas (producto_id, proveedor_id, usuario_id, cantidad, precio_unitario, fecha_entrada, observacion)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(numProd, numProv, req.user?.id ?? null, numCant, numPrecio, cleanFecha, cleanObs);

      db.prepare(`
        UPDATE productos
        SET stock_actual = stock_actual + ?, actualizado_en = datetime('now', 'localtime')
        WHERE id = ?
      `).run(numCant, numProd);

      applyEntradaToMonthlyReports(numProd, numCant, numPrecio, cleanFecha);
      return Number(info.lastInsertRowid);
    });

    const created = db
      .prepare(`
        SELECT
          e.*,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          p.stock_actual AS nuevo_stock,
          pr.razon_social AS proveedor_nombre,
          COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre
        FROM entradas e
        JOIN productos p ON p.id = e.producto_id
        JOIN proveedores pr ON pr.id = e.proveedor_id
        LEFT JOIN usuarios u ON u.id = e.usuario_id
        WHERE e.id = ?
      `)
      .get(createdId);

    await archiveJsonRecordImmediate({
      objectKey: `acciones/entradas/ENT-${createdId}_${Date.now()}.json`,
      categoria: 'ACCION_SISTEMA',
      entidadTipo: 'ENTRADA',
      entidadId: createdId,
      nombreArchivo: `entrada_${createdId}.json`,
      payload: { accion: 'REGISTRAR_ENTRADA', entrada: created },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });

    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.status(201).json(created);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'PRODUCT_NOT_FOUND') {
      res.status(404).json({ error: 'El producto seleccionado no existe.' });
      return;
    }
    if (msg === 'PROVIDER_NOT_FOUND') {
      res.status(404).json({ error: 'El proveedor seleccionado no existe.' });
      return;
    }
    res.status(500).json({ error: 'Error al registrar la entrada de inventario.' });
  }
});

app.put('/api/entradas/:id', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de entrada inválido.' });
    return;
  }

  const { producto_id, proveedor_id, cantidad, precio_unitario, fecha_entrada, observacion } = req.body ?? {};
  const numProd = Number(producto_id);
  const numProv = Number(proveedor_id);
  const numCant = Number(cantidad);
  const numPrecio = parseDecimal4(precio_unitario);
  const cleanFecha = typeof fecha_entrada === 'string' ? fecha_entrada.trim() : '';
  const cleanObs = typeof observacion === 'string' ? observacion.trim() : '';

  if (
    !isPositiveInt(numProd) ||
    !isPositiveInt(numProv) ||
    !isPositiveInt(numCant) ||
    !Number.isFinite(numPrecio) ||
    numPrecio < 0 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(cleanFecha)
  ) {
    res.status(400).json({
      error: 'Datos inválidos. Verifica producto, proveedor, cantidad entera (> 0), costo unitario (>= 0, hasta 4 decimales) y fecha válida.',
    });
    return;
  }

  try {
    const oldEntry = withTransaction(() => {
      const existing = db
        .prepare('SELECT * FROM entradas WHERE id = ?')
        .get(id) as
        | {
            id: number;
            producto_id: number;
            proveedor_id: number;
            cantidad: number;
            precio_unitario: number;
            fecha_entrada: string;
            observacion: string;
          }
        | undefined;
      if (!existing) throw new Error('ENTRY_NOT_FOUND');

      const newProd = db
        .prepare('SELECT id, stock_actual, nombre FROM productos WHERE id = ?')
        .get(numProd) as { id: number; stock_actual: number; nombre: string } | undefined;
      if (!newProd) throw new Error('PRODUCT_NOT_FOUND');

      const newProv = db.prepare('SELECT id FROM proveedores WHERE id = ?').get(numProv);
      if (!newProv) throw new Error('PROVIDER_NOT_FOUND');

      if (existing.producto_id === numProd) {
        const delta = numCant - existing.cantidad;
        if (newProd.stock_actual + delta < 0) {
          throw new Error(`INSUFFICIENT_STOCK:${newProd.stock_actual}:${newProd.nombre}`);
        }
        if (delta !== 0) {
          db.prepare(`
            UPDATE productos
            SET stock_actual = stock_actual + ?, actualizado_en = datetime('now', 'localtime')
            WHERE id = ?
          `).run(delta, numProd);
        }
      } else {
        const oldProd = db
          .prepare('SELECT id, stock_actual, nombre FROM productos WHERE id = ?')
          .get(existing.producto_id) as { id: number; stock_actual: number; nombre: string } | undefined;
        if (!oldProd) throw new Error('PRODUCT_NOT_FOUND');
        if (oldProd.stock_actual < existing.cantidad) {
          throw new Error(`INSUFFICIENT_STOCK:${oldProd.stock_actual}:${oldProd.nombre}`);
        }
        db.prepare(`
          UPDATE productos
          SET stock_actual = stock_actual - ?, actualizado_en = datetime('now', 'localtime')
          WHERE id = ?
        `).run(existing.cantidad, existing.producto_id);
        db.prepare(`
          UPDATE productos
          SET stock_actual = stock_actual + ?, actualizado_en = datetime('now', 'localtime')
          WHERE id = ?
        `).run(numCant, numProd);
      }

      db.prepare(`
        UPDATE entradas
        SET producto_id = ?,
            proveedor_id = ?,
            cantidad = ?,
            precio_unitario = ?,
            fecha_entrada = ?,
            observacion = ?
        WHERE id = ?
      `).run(numProd, numProv, numCant, numPrecio, cleanFecha, cleanObs, id);

      updateEntradaInMonthlyReports(
        {
          productoId: existing.producto_id,
          cantidad: existing.cantidad,
          precioUnitario: existing.precio_unitario,
          fechaEntrada: existing.fecha_entrada,
        },
        {
          productoId: numProd,
          cantidad: numCant,
          precioUnitario: numPrecio,
          fechaEntrada: cleanFecha,
        }
      );

      return existing;
    });

    const updated = db
      .prepare(`
        SELECT
          e.*,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          p.stock_actual AS nuevo_stock,
          pr.razon_social AS proveedor_nombre,
          COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre
        FROM entradas e
        JOIN productos p ON p.id = e.producto_id
        JOIN proveedores pr ON pr.id = e.proveedor_id
        LEFT JOIN usuarios u ON u.id = e.usuario_id
        WHERE e.id = ?
      `)
      .get(id);

    await archiveJsonRecordImmediate({
      objectKey: `acciones/entradas/ENT-${id}_EDIT_${Date.now()}.json`,
      categoria: 'ACCION_SISTEMA',
      entidadTipo: 'ENTRADA',
      entidadId: id,
      nombreArchivo: `entrada_${id}_editada.json`,
      payload: { accion: 'MODIFICAR_ENTRADA', antes: oldEntry, despues: updated },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });

    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.json(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'ENTRY_NOT_FOUND') {
      res.status(404).json({ error: 'La entrada seleccionada no existe.' });
      return;
    }
    if (msg === 'PRODUCT_NOT_FOUND') {
      res.status(404).json({ error: 'El producto seleccionado no existe.' });
      return;
    }
    if (msg === 'PROVIDER_NOT_FOUND') {
      res.status(404).json({ error: 'El proveedor seleccionado no existe.' });
      return;
    }
    if (msg.startsWith('INSUFFICIENT_STOCK:')) {
      const [, avail, name] = msg.split(':');
      res.status(409).json({
        error: `No se puede reducir la entrada de "${name}" porque ya se consumió inventario (stock actual: ${avail}).`,
      });
      return;
    }
    res.status(500).json({ error: 'Error al modificar la entrada de inventario.' });
  }
});

// ==================== SALIDAS ROUTES ====================

app.get('/api/salidas', requireAuth, requireRole('ADMIN'), (req: Request, res: Response) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : '';
  const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : '';

  const conditions: string[] = [];
  const params: string[] = [];

  if (q) {
    conditions.push(
      '(p.codigo LIKE ? OR p.nombre LIKE ? OR s.motivo LIKE ? OR s.destino LIKE ? OR s.numero_egreso LIKE ? OR s.requirente LIKE ?)'
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like);
  }
  if (desde) {
    conditions.push('s.fecha_salida >= ?');
    params.push(desde);
  }
  if (hasta) {
    conditions.push('s.fecha_salida <= ?');
    params.push(hasta);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT
        s.*,
        p.codigo AS producto_codigo,
        p.nombre AS producto_nombre,
        p.descripcion AS producto_descripcion,
        COALESCE(u.nombre_completo, 'Sistema inicial') AS usuario_nombre
      FROM salidas s
      JOIN productos p ON p.id = s.producto_id
      LEFT JOIN usuarios u ON u.id = s.usuario_id
      ${whereClause}
      ORDER BY s.fecha_salida DESC, s.id DESC
    `)
    .all(...params);
  res.json(rows);
});

app.get('/api/salidas/siguiente-numero', requireAuth, requireRole('ADMIN'), (_req: Request, res: Response) => {
  const rows = db
    .prepare("SELECT numero_egreso FROM salidas WHERE numero_egreso != ''")
    .all() as { numero_egreso: string }[];
  let maxNum = 0;
  for (const r of rows) {
    const parsed = parseInt(r.numero_egreso, 10);
    if (Number.isFinite(parsed) && parsed > maxNum) {
      maxNum = parsed;
    }
  }
  const nextNum = String(maxNum + 1).padStart(3, '0');
  res.json({ siguiente: nextNum });
});

app.post('/api/salidas', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const {
    producto_id,
    cantidad,
    items,
    motivo,
    destino,
    fecha_salida,
    observacion,
    direccion_provincial,
    requirente,
    recibe_nombre,
    solicitud_numero,
    fecha_solicitud,
    entrega_nombre,
  } = req.body ?? {};

  const rawItems: { producto_id: number; cantidad: number }[] = Array.isArray(items) && items.length > 0
    ? items.map((it) => ({ producto_id: Number(it?.producto_id), cantidad: Number(it?.cantidad) }))
    : [{ producto_id: Number(producto_id), cantidad: Number(cantidad) }];

  const cleanMotivo = typeof motivo === 'string' && motivo.trim() ? motivo.trim() : 'Egreso de bodega';
  const cleanRequirente = typeof requirente === 'string' ? requirente.trim() : '';
  const cleanDestino =
    typeof destino === 'string' && destino.trim() ? destino.trim() : cleanRequirente;
  const cleanFecha = typeof fecha_salida === 'string' ? fecha_salida.trim() : '';
  const cleanObs = typeof observacion === 'string' ? observacion.trim() : '';
  const cleanDireccion =
    typeof direccion_provincial === 'string' && direccion_provincial.trim()
      ? direccion_provincial.trim()
      : 'DIRECCIÓN PROVINCIAL DE LOS RÍOS';
  const cleanRecibe = typeof recibe_nombre === 'string' ? recibe_nombre.trim() : '';
  const cleanSolicitud = typeof solicitud_numero === 'string' ? solicitud_numero.trim() : '';
  const cleanFechaSol = typeof fecha_solicitud === 'string' ? fecha_solicitud.trim() : '';
  const cleanEntrega =
    typeof entrega_nombre === 'string' && entrega_nombre.trim()
      ? entrega_nombre.trim()
      : req.user?.nombre_completo ?? 'Responsable de Inventarios';

  if (
    rawItems.length === 0 ||
    rawItems.some((it) => !isPositiveInt(it.producto_id) || !isPositiveInt(it.cantidad)) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(cleanFecha)
  ) {
    res.status(400).json({
      error: 'Datos inválidos. Verifica los productos, cantidades enteras (> 0) y la fecha de egreso.',
    });
    return;
  }

  // Merge duplicate product rows if user added same product twice in one voucher
  const aggregatedMap = new Map<number, number>();
  for (const it of rawItems) {
    aggregatedMap.set(it.producto_id, (aggregatedMap.get(it.producto_id) ?? 0) + it.cantidad);
  }
  const mergedItems = Array.from(aggregatedMap.entries()).map(([pid, qty]) => ({
    producto_id: pid,
    cantidad: qty,
  }));

  try {
    const resultData = withTransaction(() => {
      const existingNums = db
        .prepare("SELECT numero_egreso FROM salidas WHERE numero_egreso != ''")
        .all() as { numero_egreso: string }[];
      let maxNum = 0;
      for (const r of existingNums) {
        const n = parseInt(r.numero_egreso, 10);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
      const cleanNumEgreso = String(maxNum + 1).padStart(3, '0');

      const insertedIds: number[] = [];
      for (const item of mergedItems) {
        const prod = db
          .prepare('SELECT id, nombre, stock_actual FROM productos WHERE id = ?')
          .get(item.producto_id) as { id: number; nombre: string; stock_actual: number } | undefined;

        if (!prod) throw new Error('PRODUCT_NOT_FOUND');
        if (prod.stock_actual < item.cantidad) {
          throw new Error(`INSUFFICIENT_STOCK:${prod.stock_actual}:${prod.nombre}`);
        }

        const updateResult = db
          .prepare(`
            UPDATE productos
            SET stock_actual = stock_actual - ?, actualizado_en = datetime('now', 'localtime')
            WHERE id = ? AND stock_actual >= ?
          `)
          .run(item.cantidad, item.producto_id, item.cantidad);

        if (updateResult.changes === 0) {
          throw new Error(`INSUFFICIENT_STOCK:${prod.stock_actual}:${prod.nombre}`);
        }

        const info = db
          .prepare(`
            INSERT INTO salidas (
              producto_id, usuario_id, cantidad, motivo, destino, fecha_salida, observacion,
              numero_egreso, direccion_provincial, requirente, recibe_nombre,
              solicitud_numero, fecha_solicitud, entrega_nombre
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            item.producto_id,
            req.user?.id ?? null,
            item.cantidad,
            cleanMotivo,
            cleanDestino,
            cleanFecha,
            cleanObs,
            cleanNumEgreso,
            cleanDireccion,
            cleanRequirente,
            cleanRecibe,
            cleanSolicitud,
            cleanFechaSol,
            cleanEntrega
          );
        insertedIds.push(Number(info.lastInsertRowid));
      }

      syncSalidaToMonthlyReports(
        cleanFechaSol || cleanFecha,
        mergedItems.map((m) => m.producto_id)
      );

      return { insertedIds, numero_egreso: cleanNumEgreso };
    });

    const placeholders = resultData.insertedIds.map(() => '?').join(',');
    const createdRows = db
      .prepare(`
        SELECT
          s.*,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          p.descripcion AS producto_descripcion,
          p.stock_actual AS nuevo_stock,
          COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre
        FROM salidas s
        JOIN productos p ON p.id = s.producto_id
        LEFT JOIN usuarios u ON u.id = s.usuario_id
        WHERE s.id IN (${placeholders})
        ORDER BY s.id ASC
      `)
      .all(...resultData.insertedIds);

    await archiveJsonRecordImmediate({
      objectKey: `acciones/salidas/EGRESO-${resultData.numero_egreso}_${Date.now()}.json`,
      categoria: 'ACCION_SISTEMA',
      entidadTipo: 'SALIDA',
      entidadId: resultData.numero_egreso,
      nombreArchivo: `egreso_${resultData.numero_egreso}.json`,
      payload: {
        accion: 'REGISTRAR_SALIDA',
        numero_egreso: resultData.numero_egreso,
        items: createdRows,
      },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });

    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.status(201).json({
      numero_egreso: resultData.numero_egreso,
      items: createdRows,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'PRODUCT_NOT_FOUND') {
      res.status(404).json({ error: 'Uno de los productos seleccionados no existe.' });
      return;
    }
    if (msg.startsWith('INSUFFICIENT_STOCK:')) {
      const [, avail, name] = msg.split(':');
      res.status(400).json({
        error: `Stock insuficiente para "${name}". Disponible actual: ${avail} unidad(es).`,
      });
      return;
    }
    res.status(500).json({ error: 'Error al registrar la salida de inventario.' });
  }
});

// ==================== PEDIDOS DE EGRESO ROUTES ====================

const ALLOWED_UPLOAD_EXTS = new Set(['.pdf', '.xlsx', '.xls', '.png', '.jpg', '.jpeg']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_P12_BYTES = 5 * 1024 * 1024; // 5 MB
const PENDING_SIGN_TTL_MS = 15 * 60 * 1000; // 15 minutes

function isAllowedP12Filename(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith('.p12') || lower.endsWith('.pfx');
}

function decodeSafeBase64Payload(raw: string): Buffer {
  const trimmed = raw.includes(',') ? raw.split(',')[1].trim() : raw.trim();
  if (!trimmed) return Buffer.alloc(0);
  const normalized = trimmed.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(normalized)) return Buffer.alloc(0);
  return Buffer.from(normalized, 'base64');
}

interface PendingSignedRecord {
  userId: number;
  requestNonce: string;
  canonicalPayloadHash: string;
  signedPdfBuffer: Buffer;
  pdfSha256: string;
  metadata: CertificateMetadata;
  expiresAt: number;
}

const pendingSignedPdfs = new Map<string, PendingSignedRecord>();

function pruneExpiredPendingSignatures(): void {
  const now = Date.now();
  for (const [token, rec] of pendingSignedPdfs.entries()) {
    if (rec.expiresAt <= now) {
      pendingSignedPdfs.delete(token);
    }
  }
}

function computeCanonicalSolicitudHash(params: {
  userId: number;
  direccion: string;
  requirente: string;
  solicitudNumero: string;
  fechaSolicitud: string;
  observacion: string;
  items: { producto_id: number; cantidad: number }[];
}): string {
  const sortedItems = [...params.items]
    .sort((a, b) => a.producto_id - b.producto_id)
    .map((it) => ({ producto_id: it.producto_id, cantidad: it.cantidad }));
  const canonical = JSON.stringify({
    userId: params.userId,
    direccion: params.direccion,
    requirente: params.requirente,
    solicitudNumero: params.solicitudNumero,
    fechaSolicitud: params.fechaSolicitud,
    observacion: params.observacion,
    items: sortedItems,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function resolveLockedPedidoPayload(req: AuthenticatedRequest, body: Record<string, unknown>) {
  const actorRow = db
    .prepare('SELECT nombre_completo, username, email, unidad FROM usuarios WHERE id = ?')
    .get(req.user!.id) as { nombre_completo: string; username: string; email?: string; unidad?: string } | undefined;
  const actorName = actorRow?.nombre_completo || req.user!.nombre_completo;
  const actorUsername = actorRow?.username || req.user!.username;
  const actorEmail = actorRow?.email || req.user!.email;
  const actorUnidad = actorRow?.unidad?.trim() || '';
  const lockedRequirente = actorUnidad
    ? `${actorName} (${actorUsername}) - ${actorUnidad}`
    : `${actorName} (${actorUsername})`;

  const direccion_provincial = body.direccion_provincial;
  const requirente = body.requirente;
  const solicitud_numero = body.solicitud_numero;
  const fecha_solicitud = body.fecha_solicitud;
  const observacion = body.observacion;
  const items = body.items;

  const cleanDireccion =
    typeof direccion_provincial === 'string' && direccion_provincial.trim()
      ? direccion_provincial.trim()
      : 'DIRECCIÓN PROVINCIAL DE LOS RÍOS';
  const submittedRequirente = typeof requirente === 'string' ? requirente.trim() : '';
  const requirenteMismatch =
    submittedRequirente !== '' && submittedRequirente !== lockedRequirente;
  const cleanRequirente = lockedRequirente;
  const cleanSolicitud = typeof solicitud_numero === 'string' ? solicitud_numero.trim() : '';
  const cleanFechaSol =
    typeof fecha_solicitud === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fecha_solicitud.trim())
      ? fecha_solicitud.trim()
      : new Date().toISOString().slice(0, 10);
  const cleanObs = typeof observacion === 'string' ? observacion.trim() : '';

  const rawItems: { producto_id: number; cantidad: number }[] = Array.isArray(items)
    ? items.map((it: { producto_id?: unknown; cantidad?: unknown }) => ({
        producto_id: Number(it?.producto_id),
        cantidad: Number(it?.cantidad),
      }))
    : [];

  const mergedMap = new Map<number, number>();
  for (const it of rawItems) {
    if (isPositiveInt(it.producto_id) && isPositiveInt(it.cantidad)) {
      mergedMap.set(it.producto_id, (mergedMap.get(it.producto_id) ?? 0) + it.cantidad);
    }
  }
  const mergedItems = Array.from(mergedMap.entries()).map(([pid, qty]) => ({
    producto_id: pid,
    cantidad: qty,
  }));

  return {
    actorName,
    actorEmail,
    cleanDireccion,
    cleanRequirente,
    requirenteMismatch,
    cleanSolicitud,
    cleanFechaSol,
    cleanObs,
    rawItems,
    mergedItems,
  };
}

app.get('/api/pedidos', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const estado = typeof req.query.estado === 'string' ? req.query.estado.trim() : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : '';
  const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : '';

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (req.user?.rol !== 'ADMIN') {
    conditions.push('p.usuario_id = ?');
    params.push(req.user!.id);
  }
  if (estado && ['PENDIENTE', 'DESPACHADO', 'RECHAZADO'].includes(estado)) {
    conditions.push('p.estado = ?');
    params.push(estado);
  }
  if (q) {
    conditions.push('(p.numero_pedido LIKE ? OR p.requirente LIKE ? OR p.solicitud_numero LIKE ? OR u.nombre_completo LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  if (desde) {
    conditions.push('p.fecha_solicitud >= ?');
    params.push(desde);
  }
  if (hasta) {
    conditions.push('p.fecha_solicitud <= ?');
    params.push(hasta);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const pedidos = db
    .prepare(`
      SELECT
        p.id,
        p.numero_pedido,
        p.usuario_id,
        p.direccion_provincial,
        p.requirente,
        p.solicitud_numero,
        p.fecha_solicitud,
        p.observacion,
        p.archivo_nombre,
        p.archivo_mime,
        p.pdf_firmado_nombre,
        CASE WHEN p.pdf_firmado_ruta != '' THEN 1 ELSE 0 END AS tiene_pdf_firmado,
        CASE WHEN p.pdf_recibi_ruta != '' OR p.pdf_firmado_ruta != '' THEN 1 ELSE 0 END AS tiene_pdf_recibi,
        p.pdf_sha256,
        p.firma_titular,
        p.firma_emisor,
        p.firma_serie,
        p.firma_valida_hasta,
        p.firmado_en,
        p.firma_entrega_titular,
        p.firma_entrega_emisor,
        p.firma_entrega_serie,
        p.firma_entrega_valida_hasta,
        p.firma_entrega_en,
        CASE WHEN p.firma_entrega_titular != '' THEN 1 ELSE 0 END AS tiene_firma_entrega,
        p.estado,
        p.motivo_rechazo,
        p.numero_egreso,
        p.atendido_por,
        p.atendido_en,
        p.creado_en,
        u.nombre_completo AS solicitante_nombre,
        u.username AS solicitante_username,
        COALESCE(att.nombre_completo, '') AS atendido_por_nombre
      FROM pedidos p
      JOIN usuarios u ON u.id = p.usuario_id
      LEFT JOIN usuarios att ON att.id = p.atendido_por
      ${whereClause}
      ORDER BY p.id DESC
    `)
    .all(...params) as { id: number }[];

  const getItemsStmt = db.prepare(`
    SELECT
      pi.id,
      pi.producto_id,
      pi.cantidad,
      pr.codigo AS producto_codigo,
      pr.nombre AS producto_nombre,
      pr.descripcion AS producto_descripcion,
      pr.stock_actual
    FROM pedido_items pi
    JOIN productos pr ON pr.id = pi.producto_id
    WHERE pi.pedido_id = ?
    ORDER BY pi.id ASC
  `);

  const hydrated = pedidos.map((ped) => ({
    ...ped,
    tiene_pdf_firmado: Boolean((ped as unknown as { tiene_pdf_firmado: number }).tiene_pdf_firmado),
    tiene_pdf_recibi: Boolean((ped as unknown as { tiene_pdf_recibi: number }).tiene_pdf_recibi),
    tiene_firma_entrega: Boolean((ped as unknown as { tiene_firma_entrega: number }).tiene_firma_entrega),
    items: getItemsStmt.all(ped.id),
  }));

  res.json(hydrated);
});

function resolveSolicitudYear(fecha?: string): number {
  if (typeof fecha === 'string' && /^(\d{4})-\d{2}-\d{2}$/.test(fecha.trim())) {
    const yr = Number(fecha.trim().slice(0, 4));
    if (yr >= 2000 && yr <= 2100) return yr;
  }
  return new Date().getFullYear();
}

function getNextSolicitudProveeduria(year: number): { solicitud_numero: string; anio: number; siguiente_secuencia: number } {
  const suffix = `-DPLR-${year}`;
  const existingRows = db
    .prepare('SELECT solicitud_numero FROM pedidos WHERE solicitud_numero LIKE ?')
    .all(`%${suffix}`) as { solicitud_numero: string }[];

  let maxNum = 0;
  for (const r of existingRows) {
    const match = r.solicitud_numero.trim().match(/^(\d+)-DPLR-(\d{4})$/i);
    if (match && Number(match[2]) === year) {
      const n = parseInt(match[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }

  const seqRow = db
    .prepare('SELECT ultimo_numero FROM solicitud_secuencias WHERE anio = ?')
    .get(year) as { ultimo_numero: number } | undefined;
  if (seqRow && seqRow.ultimo_numero > maxNum) {
    maxNum = seqRow.ultimo_numero;
  }

  const nextSeq = maxNum + 1;
  return {
    solicitud_numero: `${String(nextSeq).padStart(3, '0')}-DPLR-${year}`,
    anio: year,
    siguiente_secuencia: nextSeq,
  };
}

function loadUserProfileP12Bytes(userId: number): { p12Bytes: Buffer; p12Filename: string } {
  const row = db
    .prepare('SELECT firma_p12_ruta, firma_p12_nombre FROM usuarios WHERE id = ?')
    .get(userId) as { firma_p12_ruta: string; firma_p12_nombre: string } | undefined;

  if (!row || !row.firma_p12_ruta) {
    throw new P12SigningError(
      'CORRUPTED_P12',
      'No tienes un certificado digital (.p12 / .pfx) guardado en tu perfil.'
    );
  }

  const resolvedPath = path.resolve(uploadsDir, row.firma_p12_ruta);
  if (!resolvedPath.startsWith(uploadsDir + path.sep) || !fs.existsSync(resolvedPath)) {
    throw new P12SigningError(
      'CORRUPTED_P12',
      'El certificado guardado en tu perfil ya no está disponible. Vuelve a subirlo en tu perfil.'
    );
  }

  return {
    p12Bytes: fs.readFileSync(resolvedPath),
    p12Filename: row.firma_p12_nombre || 'firma_perfil.p12',
  };
}

app.get('/api/pedidos/siguiente-solicitud', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const fecha = typeof req.query.fecha === 'string' ? req.query.fecha.trim() : undefined;
  const year = resolveSolicitudYear(fecha);
  res.json(getNextSolicitudProveeduria(year));
});

app.post('/api/pedidos/p12/validar-archivo', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const p12Filename = typeof body.p12_filename === 'string' ? path.basename(body.p12_filename.trim()) : '';
  const p12Base64Raw = typeof body.p12_base64 === 'string' ? body.p12_base64 : '';

  if (!p12Filename || !isAllowedP12Filename(p12Filename)) {
    res.status(400).json({
      error: 'Archivo no compatible. Selecciona un certificado digital PKCS#12 (.p12 o .pfx).',
      code: 'UNSUPPORTED_FILE',
    });
    return;
  }

  const p12Bytes = decodeSafeBase64Payload(p12Base64Raw);
  if (p12Bytes.length === 0) {
    res.status(400).json({
      error: 'Archivo P12 dañado o con estructura incorrecta.',
      code: 'CORRUPTED_P12',
    });
    return;
  }
  if (p12Bytes.length > MAX_P12_BYTES) {
    p12Bytes.fill(0);
    res.status(400).json({
      error: 'El certificado digital supera el límite máximo permitido de 5 MB.',
      code: 'UNSUPPORTED_FILE',
    });
    return;
  }

  try {
    const check = validateP12Structure(p12Bytes);
    res.json({ valid: check.validStructure, hasMac: check.hasMac });
  } catch (err) {
    if (err instanceof P12SigningError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({
      error: 'Error interno del servidor al validar el archivo del certificado.',
      code: 'INTERNAL_SERVER_ERROR',
    });
  } finally {
    p12Bytes.fill(0);
  }
});

app.post('/api/pedidos/p12/verificar', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const useProfileP12 = body.use_profile_p12 === true;
  const p12Password = typeof body.p12_password === 'string' ? body.p12_password : '';

  if (!p12Password) {
    res.status(400).json({
      error: 'Ingresa la contraseña de tu certificado digital (.p12 o .pfx).',
      code: 'INVALID_P12_PASSWORD',
    });
    return;
  }

  let p12Bytes: Buffer | null = null;
  try {
    if (useProfileP12) {
      const loaded = loadUserProfileP12Bytes(req.user!.id);
      p12Bytes = loaded.p12Bytes;
    } else {
      const p12Filename = typeof body.p12_filename === 'string' ? path.basename(body.p12_filename.trim()) : '';
      const p12Base64Raw = typeof body.p12_base64 === 'string' ? body.p12_base64 : '';

      if (!p12Filename || !isAllowedP12Filename(p12Filename)) {
        res.status(400).json({
          error: 'Archivo no compatible. Selecciona un certificado digital PKCS#12 (.p12 o .pfx).',
          code: 'UNSUPPORTED_FILE',
        });
        return;
      }

      p12Bytes = decodeSafeBase64Payload(p12Base64Raw);
      if (p12Bytes.length === 0) {
        res.status(400).json({
          error: 'Archivo P12 dañado o con estructura incorrecta.',
          code: 'CORRUPTED_P12',
        });
        return;
      }
      if (p12Bytes.length > MAX_P12_BYTES) {
        res.status(400).json({
          error: 'El certificado digital supera el límite máximo permitido de 5 MB.',
          code: 'UNSUPPORTED_FILE',
        });
        return;
      }
    }

    const actorRow = db
      .prepare('SELECT nombre_completo FROM usuarios WHERE id = ?')
      .get(req.user!.id) as { nombre_completo: string } | undefined;
    const signerFallbackName = actorRow?.nombre_completo || req.user!.nombre_completo;

    const metadata = inspectP12Certificate({
      p12Bytes,
      password: p12Password,
      signerFallbackName,
    });
    res.json({ valid: true, metadata });
  } catch (err) {
    if (err instanceof P12SigningError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({
      error: 'Error interno del servidor al procesar el certificado digital.',
      code: 'INTERNAL_SERVER_ERROR',
    });
  } finally {
    p12Bytes?.fill(0);
  }
});

app.post('/api/pedidos/firmar', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  pruneExpiredPendingSignatures();

  const body = (req.body ?? {}) as Record<string, unknown>;
  const resolved = resolveLockedPedidoPayload(req, body);

  if (resolved.requirenteMismatch) {
    res.status(403).json({
      error:
        'El usuario solicitante está bloqueado y vinculado exclusivamente a tu cuenta autenticada. No se permite solicitar ítems en nombre de otra persona.',
    });
    return;
  }

  if (
    resolved.cleanRequirente.length < 3 ||
    resolved.rawItems.length === 0 ||
    resolved.rawItems.some((it) => !isPositiveInt(it.producto_id) || !isPositiveInt(it.cantidad)) ||
    resolved.mergedItems.length === 0
  ) {
    res.status(400).json({
      error: 'Completa los datos del solicitante y agrega al menos un artículo con cantidad válida antes de firmar.',
    });
    return;
  }

  const requestNonce = typeof body.request_nonce === 'string' ? body.request_nonce.trim() : '';
  if (requestNonce.length < 8 || requestNonce.length > 100) {
    res.status(400).json({ error: 'Token de solicitud inválido.' });
    return;
  }

  const useProfileP12 = body.use_profile_p12 === true;
  const pdfBase64Raw = typeof body.pdf_base64 === 'string' ? body.pdf_base64 : '';
  const p12Password = typeof body.p12_password === 'string' ? body.p12_password : '';

  if (!pdfBase64Raw) {
    res.status(400).json({
      error: 'Falta el documento PDF de la solicitud.',
      code: 'INVALID_PDF',
    });
    return;
  }
  if (!p12Password) {
    res.status(400).json({
      error: 'Ingresa la contraseña de tu certificado digital (.p12 o .pfx).',
      code: 'INVALID_P12_PASSWORD',
    });
    return;
  }

  // Validate product existence and current available stock before signing
  for (const item of resolved.mergedItems) {
    const prod = db
      .prepare('SELECT id, nombre, stock_actual FROM productos WHERE id = ?')
      .get(item.producto_id) as { id: number; nombre: string; stock_actual: number } | undefined;
    if (!prod) {
      res.status(404).json({ error: 'Uno de los artículos solicitados no existe.' });
      return;
    }
    if (prod.stock_actual < item.cantidad) {
      res.status(400).json({
        error: `Stock disponible insuficiente para "${prod.nombre}" (disponible: ${prod.stock_actual}).`,
      });
      return;
    }
  }

  const pdfBytes = decodeSafeBase64Payload(pdfBase64Raw);
  if (pdfBytes.length === 0 || pdfBytes.length > MAX_UPLOAD_BYTES) {
    res.status(400).json({
      error: 'El comprobante PDF generado es inválido o supera el límite de 5 MB.',
      code: 'INVALID_PDF',
    });
    return;
  }

  let p12Bytes: Buffer | null = null;
  try {
    if (useProfileP12) {
      const loaded = loadUserProfileP12Bytes(req.user!.id);
      p12Bytes = loaded.p12Bytes;
    } else {
      const p12Filename = typeof body.p12_filename === 'string' ? path.basename(body.p12_filename.trim()) : '';
      const p12Base64Raw = typeof body.p12_base64 === 'string' ? body.p12_base64 : '';

      if (!p12Filename || !isAllowedP12Filename(p12Filename)) {
        res.status(400).json({
          error: 'Archivo no compatible. Selecciona un certificado digital PKCS#12 (.p12 o .pfx).',
          code: 'UNSUPPORTED_FILE',
        });
        return;
      }
      if (!p12Base64Raw) {
        res.status(400).json({
          error: 'Falta el certificado digital (.p12 / .pfx).',
          code: 'CORRUPTED_P12',
        });
        return;
      }

      p12Bytes = decodeSafeBase64Payload(p12Base64Raw);
      if (p12Bytes.length === 0) {
        res.status(400).json({
          error: 'Archivo P12 dañado o con estructura incorrecta.',
          code: 'CORRUPTED_P12',
        });
        return;
      }
      if (p12Bytes.length > MAX_P12_BYTES) {
        res.status(400).json({
          error: 'El certificado digital supera el límite máximo permitido de 5 MB.',
          code: 'UNSUPPORTED_FILE',
        });
        return;
      }
    }

    const signResult = await inspectAndSignPdfWithP12({
      pdfBytes,
      p12Bytes,
      password: p12Password,
      signerFallbackName: resolved.actorName,
      reason: 'Solicitud oficial de egreso de bodega - Contraloria General del Estado',
      location: resolved.cleanDireccion,
      contactInfo: resolved.actorEmail,
    });

    const selfVerify = verifySignedPdf(signResult.signedPdfBuffer);
    if (!selfVerify.integrityOk) {
      throw new P12SigningError(
        'CERTIFICATE_PROCESSING_ERROR',
        'Error al procesar el certificado: no se pudo verificar la firma digital incrustada en el PDF.'
      );
    }

    const canonicalPayloadHash = computeCanonicalSolicitudHash({
      userId: req.user!.id,
      direccion: resolved.cleanDireccion,
      requirente: resolved.cleanRequirente,
      solicitudNumero: resolved.cleanSolicitud,
      fechaSolicitud: resolved.cleanFechaSol,
      observacion: resolved.cleanObs,
      items: resolved.mergedItems,
    });

    const firmaToken = crypto.randomUUID();
    pendingSignedPdfs.set(firmaToken, {
      userId: req.user!.id,
      requestNonce,
      canonicalPayloadHash,
      signedPdfBuffer: signResult.signedPdfBuffer,
      pdfSha256: signResult.pdfSha256,
      metadata: signResult.metadata,
      expiresAt: Date.now() + PENDING_SIGN_TTL_MS,
    });

    res.json({
      firma_token: firmaToken,
      request_nonce: requestNonce,
      pdf_base64: signResult.signedPdfBuffer.toString('base64'),
      pdf_sha256: signResult.pdfSha256,
      metadata: signResult.metadata,
    });
  } catch (err) {
    if (err instanceof P12SigningError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({
      error: 'Error interno del servidor al procesar la firma digital.',
      code: 'INTERNAL_SERVER_ERROR',
    });
  } finally {
    // Discard sensitive certificate bytes from memory immediately
    p12Bytes?.fill(0);
  }
});

// Validate a PDF signed externally with the Ecuadorian FirmaEC desktop application
app.post('/api/pedidos/validar-pdf-firmado', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  pruneExpiredPendingSignatures();

  const body = (req.body ?? {}) as Record<string, unknown>;
  const resolved = resolveLockedPedidoPayload(req, body);

  if (resolved.requirenteMismatch) {
    res.status(403).json({
      error:
        'El usuario solicitante está bloqueado y vinculado exclusivamente a tu cuenta autenticada. No se permite solicitar ítems en nombre de otra persona.',
    });
    return;
  }

  if (
    resolved.cleanRequirente.length < 3 ||
    resolved.rawItems.length === 0 ||
    resolved.rawItems.some((it) => !isPositiveInt(it.producto_id) || !isPositiveInt(it.cantidad)) ||
    resolved.mergedItems.length === 0
  ) {
    res.status(400).json({
      error: 'Completa los datos del solicitante y agrega al menos un artículo antes de validar el PDF firmado.',
    });
    return;
  }

  const requestNonce = typeof body.request_nonce === 'string' ? body.request_nonce.trim() : '';
  if (requestNonce.length < 8 || requestNonce.length > 100) {
    res.status(400).json({ error: 'Token de solicitud inválido.' });
    return;
  }

  const pdfBase64Raw = typeof body.pdf_base64 === 'string' ? body.pdf_base64 : '';
  if (!pdfBase64Raw) {
    res.status(400).json({ error: 'Selecciona el archivo PDF firmado con FirmaEC.', code: 'INVALID_PDF' });
    return;
  }

  for (const item of resolved.mergedItems) {
    const prod = db
      .prepare('SELECT id, nombre, stock_actual FROM productos WHERE id = ?')
      .get(item.producto_id) as { id: number; nombre: string; stock_actual: number } | undefined;
    if (!prod) {
      res.status(404).json({ error: 'Uno de los artículos solicitados no existe.' });
      return;
    }
    if (prod.stock_actual < item.cantidad) {
      res.status(400).json({
        error: `Stock disponible insuficiente para "${prod.nombre}" (disponible: ${prod.stock_actual}).`,
      });
      return;
    }
  }

  const pdfBytes = decodeSafeBase64Payload(pdfBase64Raw);
  if (pdfBytes.length < 100 || pdfBytes.length > MAX_UPLOAD_BYTES) {
    res.status(400).json({
      error: 'El archivo PDF firmado es inválido o supera el límite máximo de 5 MB.',
      code: 'INVALID_PDF',
    });
    return;
  }
  if (!pdfBytes.subarray(0, 5).toString('ascii').startsWith('%PDF-')) {
    res.status(400).json({
      error: 'El archivo cargado no corresponde a un documento PDF válido.',
      code: 'INVALID_PDF',
    });
    return;
  }

  const verify = verifySignedPdf(pdfBytes);
  if (!verify.hasSignature || !verify.integrityOk) {
    res.status(400).json({
      error:
        verify.error ||
        'No se detectó una firma electrónica criptográfica válida (FirmaEC / PKCS#7) en el PDF cargado.',
      code: 'INVALID_SIGNATURE',
    });
    return;
  }

  const firstSig = (verify.signatures ?? [])[0];
  const nowIso = new Date().toISOString();
  const metadata: CertificateMetadata = {
    titular: sanitizeSignerHolderName(firstSig?.titular || verify.titular, resolved.actorName),
    emisor: 'Certificado Digital Autorizado',
    serie: firstSig?.serie || verify.serie || 'FIRMA-EC',
    validaDesde: nowIso,
    validaHasta: firstSig?.validaHasta || verify.validaHasta || nowIso,
    huellaCertSha256: verify.pdfSha256,
    firmadoEn: nowIso,
    algoritmo: 'FirmaEC / PKCS#7',
  };

  const canonicalPayloadHash = computeCanonicalSolicitudHash({
    userId: req.user!.id,
    direccion: resolved.cleanDireccion,
    requirente: resolved.cleanRequirente,
    solicitudNumero: resolved.cleanSolicitud,
    fechaSolicitud: resolved.cleanFechaSol,
    observacion: resolved.cleanObs,
    items: resolved.mergedItems,
  });

  const firmaToken = crypto.randomUUID();
  pendingSignedPdfs.set(firmaToken, {
    userId: req.user!.id,
    requestNonce,
    canonicalPayloadHash,
    signedPdfBuffer: pdfBytes,
    pdfSha256: verify.pdfSha256,
    metadata,
    expiresAt: Date.now() + PENDING_SIGN_TTL_MS,
  });

  res.json({
    firma_token: firmaToken,
    request_nonce: requestNonce,
    pdf_base64: pdfBytes.toString('base64'),
    pdf_sha256: verify.pdfSha256,
    metadata,
  });
});

app.post('/api/pedidos', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  pruneExpiredPendingSignatures();

  const body = (req.body ?? {}) as Record<string, unknown>;
  const resolved = resolveLockedPedidoPayload(req, body);
  if (resolved.requirenteMismatch) {
    res.status(403).json({
      error:
        'El usuario solicitante está bloqueado y vinculado exclusivamente a tu cuenta autenticada. No se permite solicitar ítems en nombre de otra persona.',
    });
    return;
  }

  const { archivo } = body as { archivo?: { name?: string; mime?: string; base64?: string } };
  const firmaToken = typeof body.firma_token === 'string' ? body.firma_token.trim() : '';
  const requestNonce = typeof body.request_nonce === 'string' ? body.request_nonce.trim() : '';

  if (
    resolved.cleanRequirente.length < 3 ||
    resolved.rawItems.length === 0 ||
    resolved.rawItems.some((it) => !isPositiveInt(it.producto_id) || !isPositiveInt(it.cantidad)) ||
    resolved.mergedItems.length === 0
  ) {
    res.status(400).json({
      error: 'Completa el equipo requirente y agrega al menos un artículo con cantidad válida (> 0).',
    });
    return;
  }

  if (!firmaToken || !requestNonce) {
    res.status(400).json({
      error: 'Debes firmar electrónicamente la solicitud con tu certificado .p12 antes de enviarla.',
    });
    return;
  }

  const pending = pendingSignedPdfs.get(firmaToken);
  if (!pending || pending.expiresAt <= Date.now()) {
    pendingSignedPdfs.delete(firmaToken);
    res.status(400).json({
      error: 'La sesión de firma digital expiró o no es válida. Vuelve a firmar la solicitud con tu certificado .p12.',
    });
    return;
  }

  if (pending.userId !== req.user!.id || pending.requestNonce !== requestNonce) {
    res.status(403).json({
      error: 'La firma digital no corresponde al usuario o solicitud actual.',
    });
    return;
  }

  const expectedHash = computeCanonicalSolicitudHash({
    userId: req.user!.id,
    direccion: resolved.cleanDireccion,
    requirente: resolved.cleanRequirente,
    solicitudNumero: resolved.cleanSolicitud,
    fechaSolicitud: resolved.cleanFechaSol,
    observacion: resolved.cleanObs,
    items: resolved.mergedItems,
  });

  if (expectedHash !== pending.canonicalPayloadHash) {
    res.status(400).json({
      error: 'Los datos o artículos de la solicitud cambiaron después de firmar. Vuelve a firmar el documento.',
    });
    return;
  }

  // Prevent duplicate submission with same request_nonce
  const existingDuplicate = db
    .prepare('SELECT id, numero_pedido FROM pedidos WHERE request_nonce = ?')
    .get(requestNonce) as { id: number; numero_pedido: string } | undefined;
  if (existingDuplicate) {
    res.status(409).json({
      error: `Esta solicitud ya fue registrada anteriormente (${existingDuplicate.numero_pedido}).`,
    });
    return;
  }

  // Verify the signed PDF bytes before saving
  const sigVerification = verifySignedPdf(pending.signedPdfBuffer);
  if (!sigVerification.integrityOk) {
    res.status(400).json({
      error: 'La verificación criptográfica del PDF firmado falló. Vuelve a generar y firmar el documento.',
    });
    return;
  }

  // Persist signed PDF to confined uploadsDir atomically
  const signedPdfFilename = `${crypto.randomUUID()}_signed.pdf`;
  const signedPdfDestPath = path.resolve(uploadsDir, signedPdfFilename);
  if (!signedPdfDestPath.startsWith(uploadsDir + path.sep)) {
    res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
    return;
  }
  writeAtomicBuffer(signedPdfDestPath, pending.signedPdfBuffer);

  // Handle optional extra attachment upload securely
  let savedFileName = '';
  let savedFilePath = '';
  let savedFileMime = '';
  let attachmentBuffer: Buffer | null = null;

  if (archivo && typeof archivo === 'object') {
    const origName = typeof archivo.name === 'string' ? path.basename(archivo.name.trim()) : '';
    const ext = path.extname(origName).toLowerCase();
    const mime = typeof archivo.mime === 'string' ? archivo.mime.trim().slice(0, 120) : 'application/octet-stream';
    const base64Data = typeof archivo.base64 === 'string' ? archivo.base64 : '';

    if (!origName || !ALLOWED_UPLOAD_EXTS.has(ext) || !base64Data) {
      if (fs.existsSync(signedPdfDestPath)) fs.unlinkSync(signedPdfDestPath);
      res.status(400).json({
        error: 'Formato de archivo no permitido. Solo se aceptan archivos PDF, Excel (.xlsx, .xls) o imagen (.png, .jpg).',
      });
      return;
    }

    const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
      if (fs.existsSync(signedPdfDestPath)) fs.unlinkSync(signedPdfDestPath);
      res.status(400).json({
        error: 'El archivo adjunto excede el límite máximo de 5 MB o está vacío.',
      });
      return;
    }

    const storedFilename = `${crypto.randomUUID()}${ext}`;
    const fullDestPath = path.resolve(uploadsDir, storedFilename);
    if (!fullDestPath.startsWith(uploadsDir + path.sep)) {
      if (fs.existsSync(signedPdfDestPath)) fs.unlinkSync(signedPdfDestPath);
      res.status(400).json({ error: 'Ruta de archivo inválida.' });
      return;
    }

    writeAtomicBuffer(fullDestPath, buffer);
    savedFileName = origName;
    savedFilePath = storedFilename;
    savedFileMime = mime;
    attachmentBuffer = buffer;
  }

  let txCommitted = false;
  try {
    const createdId = withTransaction(() => {
      for (const item of resolved.mergedItems) {
        const prod = db
          .prepare('SELECT id, nombre, stock_actual FROM productos WHERE id = ?')
          .get(item.producto_id) as { id: number; nombre: string; stock_actual: number } | undefined;
        if (!prod) throw new Error('PRODUCT_NOT_FOUND');
        if (prod.stock_actual < item.cantidad) {
          throw new Error(`INSUFFICIENT_STOCK:${prod.stock_actual}:${prod.nombre}`);
        }
      }

      const existingRows = db.prepare('SELECT numero_pedido FROM pedidos').all() as { numero_pedido: string }[];
      let maxPed = 0;
      for (const r of existingRows) {
        const m = r.numero_pedido.match(/(\d+)$/);
        if (m) {
          const n = parseInt(m[1], 10);
          if (Number.isFinite(n) && n > maxPed) maxPed = n;
        }
      }
      const nextNumPedido = `PED-${String(maxPed + 1).padStart(3, '0')}`;
      const signedPdfDisplayName = `SOLICITUD_${nextNumPedido}_FIRMADA.pdf`;

      const finalSolicitudNum = resolved.cleanSolicitud || getNextSolicitudProveeduria(resolveSolicitudYear(resolved.cleanFechaSol)).solicitud_numero;
      if (finalSolicitudNum) {
        const dupSol = db
          .prepare('SELECT id FROM pedidos WHERE solicitud_numero = ?')
          .get(finalSolicitudNum) as { id: number } | undefined;
        if (dupSol) {
          throw new Error('SOLICITUD_CONFLICT');
        }
        const finalMatch = finalSolicitudNum.match(/^(\d+)-DPLR-(\d{4})$/i);
        if (finalMatch) {
          const seqNum = parseInt(finalMatch[1], 10);
          const seqYear = parseInt(finalMatch[2], 10);
          db.prepare(
            `INSERT INTO solicitud_secuencias (anio, ultimo_numero)
             VALUES (?, ?)
             ON CONFLICT(anio) DO UPDATE SET ultimo_numero = MAX(solicitud_secuencias.ultimo_numero, excluded.ultimo_numero)`
          ).run(seqYear, seqNum);
        }
      }

      const info = db
        .prepare(`
          INSERT INTO pedidos (
            numero_pedido, usuario_id, direccion_provincial, requirente,
            solicitud_numero, fecha_solicitud, observacion,
            archivo_nombre, archivo_ruta, archivo_mime,
            pdf_firmado_ruta, pdf_recibi_ruta, pdf_firmado_nombre, pdf_sha256,
            firma_titular, firma_emisor, firma_serie, firma_valida_hasta, firmado_en,
            request_nonce, estado
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE')
        `)
        .run(
          nextNumPedido,
          req.user!.id,
          resolved.cleanDireccion,
          resolved.cleanRequirente,
          finalSolicitudNum,
          resolved.cleanFechaSol,
          resolved.cleanObs,
          savedFileName,
          savedFilePath,
          savedFileMime,
          signedPdfFilename,
          signedPdfFilename,
          signedPdfDisplayName,
          pending.pdfSha256,
          pending.metadata.titular,
          pending.metadata.emisor,
          pending.metadata.serie,
          pending.metadata.validaHasta,
          pending.metadata.firmadoEn,
          requestNonce
        );

      const pedidoId = Number(info.lastInsertRowid);
      const insertItem = db.prepare('INSERT INTO pedido_items (pedido_id, producto_id, cantidad) VALUES (?, ?, ?)');
      for (const item of resolved.mergedItems) {
        insertItem.run(pedidoId, item.producto_id, item.cantidad);
      }

      db.prepare(`
        INSERT INTO pedido_auditoria (pedido_id, usuario_id, accion, detalle, pdf_sha256)
        VALUES (?, ?, 'SOLICITUD_FIRMADA_Y_ENVIADA', ?, ?)
      `).run(
        pedidoId,
        req.user!.id,
        `Solicitud ${finalSolicitudNum} firmada electrónicamente por ${pending.metadata.titular} (Serie: ${pending.metadata.serie}) con ${resolved.mergedItems.length} ítem(s).`,
        pending.pdfSha256
      );

      return pedidoId;
    });
    txCommitted = true;

    // Keep copies before consuming token for cloud archival
    const signedBufferCopy = Buffer.from(pending.signedPdfBuffer);

    // Consume pending signature token (single-use)
    pendingSignedPdfs.delete(firmaToken);

    const created = db.prepare('SELECT * FROM pedidos WHERE id = ?').get(createdId) as Record<string, unknown>;
    const createdNumero = String(created.numero_pedido || `PED-${createdId}`);
    const createdItems = db.prepare('SELECT * FROM pedido_items WHERE pedido_id = ?').all(createdId);

    await archiveObjectToCloud({
      objectKey: `pedidos/${createdNumero}/firmado_${signedPdfFilename}`,
      buffer: signedBufferCopy,
      categoria: 'PEDIDO_FIRMADO',
      entidadTipo: 'PEDIDO',
      entidadId: createdId,
      nombreArchivo: String(created.pdf_firmado_nombre || `SOLICITUD_${createdNumero}_FIRMADA.pdf`),
      mimeType: 'application/pdf',
      usuarioId: req.user!.id,
      usuarioNombre: resolved.actorName,
      metadata: { numero_pedido: createdNumero, sha256: String(created.pdf_sha256 || '') },
    });

    if (savedFilePath && attachmentBuffer) {
      await archiveObjectToCloud({
        objectKey: `pedidos/${createdNumero}/adjunto_${savedFilePath}`,
        buffer: attachmentBuffer,
        categoria: 'PEDIDO_ADJUNTO',
        entidadTipo: 'PEDIDO',
        entidadId: createdId,
        nombreArchivo: savedFileName || savedFilePath,
        mimeType: savedFileMime || 'application/octet-stream',
        usuarioId: req.user!.id,
        usuarioNombre: resolved.actorName,
        metadata: { numero_pedido: createdNumero },
      });
    }

    await archiveJsonRecordImmediate({
      objectKey: `registros/pedidos/${createdNumero}_estado_PENDIENTE_${Date.now()}.json`,
      categoria: 'REGISTRO_PEDIDO',
      entidadTipo: 'PEDIDO',
      entidadId: createdId,
      nombreArchivo: `${createdNumero}_PENDIENTE.json`,
      payload: { accion: 'CREAR_PEDIDO', pedido: created, items: createdItems },
      usuarioId: req.user!.id,
      usuarioNombre: resolved.actorName,
    });

    await persistOperationAndBackup(req.user!.id, resolved.actorName);
    res.status(201).json(created);
  } catch (err) {
    if (!txCommitted) {
      if (fs.existsSync(signedPdfDestPath)) {
        fs.unlinkSync(signedPdfDestPath);
      }
      if (savedFilePath) {
        const cleanupPath = path.resolve(uploadsDir, savedFilePath);
        if (cleanupPath.startsWith(uploadsDir + path.sep) && fs.existsSync(cleanupPath)) {
          fs.unlinkSync(cleanupPath);
        }
      }
    }
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'SOLICITUD_CONFLICT') {
      res.status(409).json({
        error: 'El número de Solicitud de Proveeduría fue asignado a otro pedido concurrente. Actualiza el número y vuelve a firmar.',
      });
      return;
    }
    if (msg.includes('UNIQUE constraint failed: pedidos.request_nonce')) {
      res.status(409).json({ error: 'Esta solicitud ya fue enviada previamente.' });
      return;
    }
    if (msg === 'PRODUCT_NOT_FOUND') {
      res.status(404).json({ error: 'Uno de los artículos solicitados no existe.' });
      return;
    }
    if (msg.startsWith('INSUFFICIENT_STOCK:')) {
      const [, avail, name] = msg.split(':');
      res.status(400).json({
        error: `Stock disponible insuficiente para "${name}" (disponible: ${avail}).`,
      });
      return;
    }
    res.status(500).json({ error: 'No se pudo registrar el pedido.' });
  }
});

app.get('/api/pedidos/:id/pdf-firmado', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  const version = typeof req.query.version === 'string' ? req.query.version.trim() : 'actual';

  const pedido = db
    .prepare(
      'SELECT id, usuario_id, numero_pedido, pdf_firmado_ruta, pdf_recibi_ruta, pdf_firmado_nombre FROM pedidos WHERE id = ?'
    )
    .get(id) as
    | {
        id: number;
        usuario_id: number;
        numero_pedido: string;
        pdf_firmado_ruta: string;
        pdf_recibi_ruta: string;
        pdf_firmado_nombre: string;
      }
    | undefined;

  const targetRelativePath =
    version === 'recibi' ? pedido?.pdf_recibi_ruta || pedido?.pdf_firmado_ruta : pedido?.pdf_firmado_ruta;

  if (!pedido || !targetRelativePath) {
    res.status(404).json({ error: 'Este pedido no cuenta con un PDF firmado electrónicamente.' });
    return;
  }

  const canAccess = req.user?.rol === 'ADMIN' || pedido.usuario_id === req.user?.id;
  if (!canAccess) {
    res.status(403).json({ error: 'No tienes permisos para ver este documento firmado.' });
    return;
  }

  const resolvedPath = await ensurePedidoUploadFileAvailable({
    relativePath: targetRelativePath,
    pedidoId: pedido.id,
    numeroPedido: pedido.numero_pedido,
    categoria: 'PEDIDO_FIRMADO',
  });
  if (!resolvedPath) {
    res.status(404).json({ error: 'El PDF firmado ya no se encuentra disponible en el servidor.' });
    return;
  }

  const fallbackName =
    version === 'recibi'
      ? `SOLICITUD_${pedido.numero_pedido}_RECIBI_CONFORME.pdf`
      : pedido.pdf_firmado_nombre || `SOLICITUD_${pedido.numero_pedido}_FIRMADA.pdf`;
  const safeFilename = fallbackName.replace(/[^a-zA-Z0-9._-]/g, '_');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(resolvedPath);
});

// Admin signs "ENTREGUÉ CONFORME" onto the same employee-signed PDF (preserving "RECIBÍ CONFORME")
app.post(
  '/api/pedidos/:id/firmar-entrega',
  requireAuth,
  requireRole('ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID de pedido inválido.' });
      return;
    }

    const pedido = db
      .prepare(`
        SELECT id, usuario_id, numero_pedido, direccion_provincial, pdf_firmado_ruta, pdf_recibi_ruta,
               firma_titular, firma_entrega_titular
        FROM pedidos WHERE id = ?
      `)
      .get(id) as
      | {
          id: number;
          usuario_id: number;
          numero_pedido: string;
          direccion_provincial: string;
          pdf_firmado_ruta: string;
          pdf_recibi_ruta: string;
          firma_titular: string;
          firma_entrega_titular: string;
        }
      | undefined;

    if (!pedido) {
      res.status(404).json({ error: 'Pedido no encontrado.' });
      return;
    }

    const basePdfRel = pedido.pdf_recibi_ruta || pedido.pdf_firmado_ruta;
    if (!basePdfRel) {
      res.status(400).json({
        error: 'Este pedido no cuenta con un PDF firmado por el empleado en Recibí Conforme.',
      });
      return;
    }

    const basePdfPath = await ensurePedidoUploadFileAvailable({
      relativePath: basePdfRel,
      pedidoId: pedido.id,
      numeroPedido: pedido.numero_pedido,
      categoria: 'PEDIDO_FIRMADO',
    });
    if (!basePdfPath) {
      res.status(404).json({ error: 'El PDF firmado del empleado ya no está disponible en el servidor.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const signedPdfBase64 = typeof body.signed_pdf_base64 === 'string' ? body.signed_pdf_base64 : '';

    // Mode B: Administrator uploaded PDF signed externally with FirmaEC desktop app (containing both signatures)
    if (signedPdfBase64) {
      const uploadedBytes = decodeSafeBase64Payload(signedPdfBase64);
      if (uploadedBytes.length < 100 || uploadedBytes.length > MAX_UPLOAD_BYTES * 2) {
        res.status(400).json({ error: 'El PDF firmado con FirmaEC es inválido o demasiado grande.' });
        return;
      }
      if (!uploadedBytes.subarray(0, 5).toString('ascii').startsWith('%PDF-')) {
        res.status(400).json({ error: 'El archivo cargado no es un documento PDF válido.' });
        return;
      }

      const verify = verifySignedPdf(uploadedBytes);
      const sigList = verify.signatures ?? [];
      const sigCount = verify.signatureCount ?? sigList.length;
      if (!verify.integrityOk || sigCount < 2) {
        res.status(400).json({
          error:
            sigCount < 2
              ? 'El PDF debe conservar la firma del empleado (Recibí Conforme) e incluir tu nueva firma en Entregué Conforme (2 firmas válidas).'
              : verify.error || 'La verificación criptográfica del PDF con doble firma falló.',
        });
        return;
      }

      const adminSig = sigList[sigList.length - 1];
      const newFilename = `${crypto.randomUUID()}_dual_signed.pdf`;
      const newDestPath = path.resolve(uploadsDir, newFilename);
      if (!newDestPath.startsWith(uploadsDir + path.sep)) {
        res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
        return;
      }

      writeAtomicBuffer(newDestPath, uploadedBytes);

      const oldCurrentRel = pedido.pdf_firmado_ruta;
      if (oldCurrentRel && oldCurrentRel !== basePdfRel) {
        const oldPath = path.resolve(uploadsDir, oldCurrentRel);
        if (oldPath.startsWith(uploadsDir + path.sep) && oldPath !== newDestPath && fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      }

      const displayName = `SOLICITUD_${pedido.numero_pedido}_FIRMADA_COMPLETA.pdf`;
      const signedAt = new Date().toISOString();
      const entregaTitular = sanitizeSignerHolderName(adminSig.titular, req.user!.nombre_completo);
      const entregaEmisor = 'Certificado Digital Autorizado';
      const entregaSerie = adminSig.serie || 'FIRMA-EC';
      const entregaValidaHasta = adminSig.validaHasta || signedAt;

      withTransaction(() => {
        db.prepare(`
          UPDATE pedidos
          SET pdf_recibi_ruta = CASE WHEN pdf_recibi_ruta = '' THEN ? ELSE pdf_recibi_ruta END,
              pdf_firmado_ruta = ?,
              pdf_firmado_nombre = ?,
              pdf_sha256 = ?,
              firma_entrega_titular = ?,
              firma_entrega_emisor = ?,
              firma_entrega_serie = ?,
              firma_entrega_valida_hasta = ?,
              firma_entrega_en = ?
          WHERE id = ?
        `).run(
          basePdfRel,
          newFilename,
          displayName,
          verify.pdfSha256,
          entregaTitular,
          entregaEmisor,
          entregaSerie,
          entregaValidaHasta,
          signedAt,
          id
        );

        db.prepare(`
          INSERT INTO pedido_auditoria (pedido_id, usuario_id, accion, detalle, pdf_sha256)
          VALUES (?, ?, 'ENTREGA_FIRMADA_ADMIN', ?, ?)
        `).run(
          id,
          req.user!.id,
          `Firma de Entregué Conforme aplicada por ${entregaTitular} (FirmaEC, ${sigCount} firmas válidas en el documento).`,
          verify.pdfSha256
        );

        db.prepare(`
          INSERT INTO notificaciones (usuario_id, pedido_id, tipo, titulo, detalle)
          VALUES (?, ?, 'ENTREGA_FIRMADA', ?, ?)
        `).run(
          pedido.usuario_id,
          id,
          `Entrega firmada · Pedido ${pedido.numero_pedido}`,
          `${entregaTitular} firmó "Entregué Conforme" en tu solicitud.`
        );
      });

      await archiveObjectToCloud({
        objectKey: `pedidos/${pedido.numero_pedido}/dual_${newFilename}`,
        buffer: uploadedBytes,
        categoria: 'PEDIDO_FIRMADO',
        entidadTipo: 'PEDIDO',
        entidadId: id,
        nombreArchivo: displayName,
        mimeType: 'application/pdf',
        usuarioId: req.user!.id,
        usuarioNombre: req.user!.nombre_completo,
        metadata: { numero_pedido: pedido.numero_pedido, mode: 'FirmaEC', sha256: verify.pdfSha256 },
      });

      const updatedPed = db.prepare('SELECT * FROM pedidos WHERE id = ?').get(id);
      await archiveJsonRecordImmediate({
        objectKey: `registros/pedidos/${pedido.numero_pedido}_ENTREGA_FIRMADA_${Date.now()}.json`,
        categoria: 'REGISTRO_PEDIDO',
        entidadTipo: 'PEDIDO',
        entidadId: id,
        nombreArchivo: `${pedido.numero_pedido}_ENTREGA_FIRMADA.json`,
        payload: { accion: 'ENTREGA_FIRMADA_ADMIN', pedido: updatedPed },
        usuarioId: req.user!.id,
        usuarioNombre: req.user!.nombre_completo,
      });

      await persistOperationAndBackup(req.user!.id, req.user!.nombre_completo);
      res.json({
        ok: true,
        pdf_sha256: verify.pdfSha256,
        signatureCount: sigCount,
        firma_entrega_titular: entregaTitular,
        firma_entrega_emisor: entregaEmisor,
        firma_entrega_serie: entregaSerie,
        firma_entrega_en: signedAt,
      });
      return;
    }

    // Mode A: Cryptographic PKCS#12 (.p12 / .pfx) incremental signature onto Entregué Conforme
    const useProfileP12 = body.use_profile_p12 === true;
    const p12Password = typeof body.p12_password === 'string' ? body.p12_password : '';
    if (!p12Password) {
      res.status(400).json({
        error: 'Ingresa la contraseña de tu certificado digital (.p12 o .pfx).',
        code: 'INVALID_P12_PASSWORD',
      });
      return;
    }

    let p12Bytes: Buffer | null = null;
    try {
      if (useProfileP12) {
        const loaded = loadUserProfileP12Bytes(req.user!.id);
        p12Bytes = loaded.p12Bytes;
      } else {
        const p12Filename = typeof body.p12_filename === 'string' ? path.basename(body.p12_filename.trim()) : '';
        const p12Base64Raw = typeof body.p12_base64 === 'string' ? body.p12_base64 : '';

        if (!p12Filename || !isAllowedP12Filename(p12Filename)) {
          res.status(400).json({
            error: 'Archivo no compatible. Selecciona un certificado digital PKCS#12 (.p12 o .pfx).',
            code: 'UNSUPPORTED_FILE',
          });
          return;
        }
        p12Bytes = decodeSafeBase64Payload(p12Base64Raw);
        if (p12Bytes.length === 0) {
          res.status(400).json({
            error: 'Archivo P12 dañado o con estructura incorrecta.',
            code: 'CORRUPTED_P12',
          });
          return;
        }
        if (p12Bytes.length > MAX_P12_BYTES) {
          res.status(400).json({
            error: 'El certificado digital supera el límite máximo permitido de 5 MB.',
            code: 'UNSUPPORTED_FILE',
          });
          return;
        }
      }

      const existingPdfBytes = fs.readFileSync(basePdfPath);
      const signResult = await signExistingPdfIncrementalWithP12({
        existingPdfBytes,
        p12Bytes,
        password: p12Password,
        signerFallbackName: req.user!.nombre_completo,
        reason: 'Entregue Conforme - Contraloria General del Estado',
        location: pedido.direccion_provincial || 'DIRECCIÓN PROVINCIAL DE LOS RÍOS',
        contactInfo: req.user!.email,
      });

      const dualVerify = verifySignedPdf(signResult.signedPdfBuffer);
      const dualSigCount = dualVerify.signatureCount ?? (dualVerify.signatures?.length ?? 0);
      if (!dualVerify.integrityOk || dualSigCount < 2) {
        throw new P12SigningError(
          'CERTIFICATE_PROCESSING_ERROR',
          'Error al validar ambas firmas en el PDF resultante (Recibí Conforme y Entregué Conforme).'
        );
      }

      const newFilename = `${crypto.randomUUID()}_dual_signed.pdf`;
      const newDestPath = path.resolve(uploadsDir, newFilename);
      if (!newDestPath.startsWith(uploadsDir + path.sep)) {
        res.status(400).json({ error: 'Ruta de almacenamiento inválida.' });
        return;
      }
      writeAtomicBuffer(newDestPath, signResult.signedPdfBuffer);

      const oldCurrentRel = pedido.pdf_firmado_ruta;
      if (oldCurrentRel && oldCurrentRel !== basePdfRel) {
        const oldPath = path.resolve(uploadsDir, oldCurrentRel);
        if (oldPath.startsWith(uploadsDir + path.sep) && oldPath !== newDestPath && fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      }

      const displayName = `SOLICITUD_${pedido.numero_pedido}_FIRMADA_COMPLETA.pdf`;
      withTransaction(() => {
        db.prepare(`
          UPDATE pedidos
          SET pdf_recibi_ruta = CASE WHEN pdf_recibi_ruta = '' THEN ? ELSE pdf_recibi_ruta END,
              pdf_firmado_ruta = ?,
              pdf_firmado_nombre = ?,
              pdf_sha256 = ?,
              firma_entrega_titular = ?,
              firma_entrega_emisor = ?,
              firma_entrega_serie = ?,
              firma_entrega_valida_hasta = ?,
              firma_entrega_en = ?
          WHERE id = ?
        `).run(
          basePdfRel,
          newFilename,
          displayName,
          signResult.pdfSha256,
          signResult.metadata.titular,
          signResult.metadata.emisor,
          signResult.metadata.serie,
          signResult.metadata.validaHasta,
          signResult.metadata.firmadoEn,
          id
        );

        db.prepare(`
          INSERT INTO pedido_auditoria (pedido_id, usuario_id, accion, detalle, pdf_sha256)
          VALUES (?, ?, 'ENTREGA_FIRMADA_ADMIN', ?, ?)
        `).run(
          id,
          req.user!.id,
          `Firma de Entregué Conforme aplicada por ${signResult.metadata.titular} (Serie: ${signResult.metadata.serie}). Documento cuenta con ${dualVerify.signatureCount} firmas electrónicas válidas.`,
          signResult.pdfSha256
        );

        db.prepare(`
          INSERT INTO notificaciones (usuario_id, pedido_id, tipo, titulo, detalle)
          VALUES (?, ?, 'ENTREGA_FIRMADA', ?, ?)
        `).run(
          pedido.usuario_id,
          id,
          `Entrega firmada · Pedido ${pedido.numero_pedido}`,
          `${signResult.metadata.titular} firmó "Entregué Conforme" en tu solicitud.`
        );
      });

      await archiveObjectToCloud({
        objectKey: `pedidos/${pedido.numero_pedido}/dual_${newFilename}`,
        buffer: signResult.signedPdfBuffer,
        categoria: 'PEDIDO_FIRMADO',
        entidadTipo: 'PEDIDO',
        entidadId: id,
        nombreArchivo: displayName,
        mimeType: 'application/pdf',
        usuarioId: req.user!.id,
        usuarioNombre: req.user!.nombre_completo,
        metadata: { numero_pedido: pedido.numero_pedido, mode: 'P12', sha256: signResult.pdfSha256 },
      });

      const updatedPed = db.prepare('SELECT * FROM pedidos WHERE id = ?').get(id);
      await archiveJsonRecordImmediate({
        objectKey: `registros/pedidos/${pedido.numero_pedido}_ENTREGA_FIRMADA_${Date.now()}.json`,
        categoria: 'REGISTRO_PEDIDO',
        entidadTipo: 'PEDIDO',
        entidadId: id,
        nombreArchivo: `${pedido.numero_pedido}_ENTREGA_FIRMADA.json`,
        payload: { accion: 'ENTREGA_FIRMADA_ADMIN', pedido: updatedPed },
        usuarioId: req.user!.id,
        usuarioNombre: req.user!.nombre_completo,
      });

      await persistOperationAndBackup(req.user!.id, req.user!.nombre_completo);
      res.json({
        ok: true,
        pdf_sha256: signResult.pdfSha256,
        signatureCount: dualVerify.signatureCount,
        firma_entrega_titular: signResult.metadata.titular,
        firma_entrega_emisor: signResult.metadata.emisor,
        firma_entrega_serie: signResult.metadata.serie,
        firma_entrega_en: signResult.metadata.firmadoEn,
      });
    } catch (err) {
      if (err instanceof P12SigningError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({
        error: 'Error interno del servidor al estampar la firma Entregué Conforme.',
        code: 'INTERNAL_SERVER_ERROR',
      });
    } finally {
      p12Bytes?.fill(0);
    }
  }
);

app.get('/api/pedidos/:id/verificar-firma', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  const pedido = db
    .prepare(`
      SELECT id, usuario_id, numero_pedido, pdf_firmado_ruta, pdf_sha256,
             firma_titular, firma_emisor, firma_serie, firma_valida_hasta, firmado_en,
             firma_entrega_titular, firma_entrega_emisor, firma_entrega_serie,
             firma_entrega_valida_hasta, firma_entrega_en
      FROM pedidos WHERE id = ?
    `)
    .get(id) as
    | {
        id: number;
        usuario_id: number;
        numero_pedido: string;
        pdf_firmado_ruta: string;
        pdf_sha256: string;
        firma_titular: string;
        firma_emisor: string;
        firma_serie: string;
        firma_valida_hasta: string;
        firmado_en: string;
        firma_entrega_titular: string;
        firma_entrega_emisor: string;
        firma_entrega_serie: string;
        firma_entrega_valida_hasta: string;
        firma_entrega_en: string;
      }
    | undefined;

  if (!pedido) {
    res.status(404).json({ error: 'Pedido no encontrado.' });
    return;
  }

  const canAccess = req.user?.rol === 'ADMIN' || pedido.usuario_id === req.user?.id;
  if (!canAccess) {
    res.status(403).json({ error: 'No tienes permisos para verificar este pedido.' });
    return;
  }

  if (!pedido.pdf_firmado_ruta) {
    res.json({
      hasSignature: false,
      integrityOk: false,
      matchesStoredSha256: false,
      signatureCount: 0,
      signatures: [],
      numero_pedido: pedido.numero_pedido,
      error: 'Este pedido fue registrado sin firma electrónica PKCS#12.',
    });
    return;
  }

  const resolvedPath = await ensurePedidoUploadFileAvailable({
    relativePath: pedido.pdf_firmado_ruta,
    pedidoId: pedido.id,
    numeroPedido: pedido.numero_pedido,
    categoria: 'PEDIDO_FIRMADO',
  });
  if (!resolvedPath) {
    res.status(404).json({ error: 'Archivo PDF firmado no encontrado en el servidor.' });
    return;
  }

  const pdfBuffer = fs.readFileSync(resolvedPath);
  const verify = verifySignedPdf(pdfBuffer);
  const matchesStoredSha256 = Boolean(pedido.pdf_sha256) && verify.pdfSha256 === pedido.pdf_sha256;
  const sanitizedSigs = (verify.signatures ?? []).map((sig, idx) => {
    const fallbackTitular = idx === 0 ? pedido.firma_titular : pedido.firma_entrega_titular || '';
    return {
      ...sig,
      titular: sanitizeSignerHolderName(sig.titular, fallbackTitular),
      emisor: 'Certificado Digital Autorizado',
    };
  });

  res.json({
    ...verify,
    titular: sanitizeSignerHolderName(verify.titular, pedido.firma_titular || ''),
    emisor: 'Certificado Digital Autorizado',
    signatures: sanitizedSigs,
    integrityOk: verify.integrityOk && matchesStoredSha256,
    matchesStoredSha256,
    storedSha256: pedido.pdf_sha256,
    firmadoEn: pedido.firmado_en,
    firmaEntregaTitular: sanitizeSignerHolderName(pedido.firma_entrega_titular || '', ''),
    firmaEntregaEmisor: pedido.firma_entrega_titular ? 'Certificado Digital Autorizado' : '',
    firmaEntregaSerie: pedido.firma_entrega_serie || '',
    firmaEntregaValidaHasta: pedido.firma_entrega_valida_hasta || '',
    firmaEntregaEn: pedido.firma_entrega_en || '',
    numero_pedido: pedido.numero_pedido,
  });
});

app.get('/api/pedidos/:id/auditoria', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  const pedido = db.prepare('SELECT id, usuario_id FROM pedidos WHERE id = ?').get(id) as
    | { id: number; usuario_id: number }
    | undefined;
  if (!pedido) {
    res.status(404).json({ error: 'Pedido no encontrado.' });
    return;
  }

  const canAccess = req.user?.rol === 'ADMIN' || pedido.usuario_id === req.user?.id;
  if (!canAccess) {
    res.status(403).json({ error: 'No tienes permisos para consultar el historial de auditoría.' });
    return;
  }

  const events = db
    .prepare(`
      SELECT
        a.id,
        a.pedido_id,
        a.usuario_id,
        a.accion,
        a.detalle,
        a.pdf_sha256,
        a.creado_en,
        COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre
      FROM pedido_auditoria a
      LEFT JOIN usuarios u ON u.id = a.usuario_id
      WHERE a.pedido_id = ?
      ORDER BY a.id ASC
    `)
    .all(id);

  res.json(events);
});

app.get('/api/pedidos/:id/archivo', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  const pedido = db
    .prepare('SELECT id, usuario_id, numero_pedido, archivo_nombre, archivo_ruta FROM pedidos WHERE id = ?')
    .get(id) as
    | { id: number; usuario_id: number; numero_pedido: string; archivo_nombre: string; archivo_ruta: string }
    | undefined;

  if (!pedido || !pedido.archivo_ruta) {
    res.status(404).json({ error: 'Archivo adjunto no encontrado.' });
    return;
  }

  const canAccess = req.user?.rol === 'ADMIN' || pedido.usuario_id === req.user?.id;
  if (!canAccess) {
    res.status(403).json({ error: 'No tienes permisos para descargar este documento.' });
    return;
  }

  const resolvedPath = await ensurePedidoUploadFileAvailable({
    relativePath: pedido.archivo_ruta,
    pedidoId: pedido.id,
    numeroPedido: pedido.numero_pedido,
    categoria: 'PEDIDO_ADJUNTO',
  });
  if (!resolvedPath) {
    res.status(404).json({ error: 'El archivo ya no se encuentra disponible en el servidor.' });
    return;
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.download(resolvedPath, pedido.archivo_nombre || 'respaldo_pedido');
});

app.get('/api/pedidos/:id/egreso', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  const pedido = db
    .prepare('SELECT id, usuario_id, numero_egreso, estado FROM pedidos WHERE id = ?')
    .get(id) as { id: number; usuario_id: number; numero_egreso: string; estado: string } | undefined;

  if (!pedido) {
    res.status(404).json({ error: 'Pedido no encontrado.' });
    return;
  }

  const canAccess = req.user?.rol === 'ADMIN' || pedido.usuario_id === req.user?.id;
  if (!canAccess) {
    res.status(403).json({ error: 'No tienes permisos para ver este comprobante.' });
    return;
  }

  if (pedido.estado !== 'DESPACHADO' || !pedido.numero_egreso) {
    res.status(400).json({ error: 'Este pedido aún no ha sido despachado.' });
    return;
  }

  const rows = db
    .prepare(`
      SELECT
        s.*,
        p.codigo AS producto_codigo,
        p.nombre AS producto_nombre,
        p.descripcion AS producto_descripcion,
        COALESCE(u.nombre_completo, 'Responsable de Inventarios') AS usuario_nombre
      FROM salidas s
      JOIN productos p ON p.id = s.producto_id
      LEFT JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.numero_egreso = ?
      ORDER BY s.id ASC
    `)
    .all(pedido.numero_egreso);

  res.json(rows);
});

app.post('/api/pedidos/:id/aprobar', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  try {
    const resultData = withTransaction(() => {
      const pedido = db
        .prepare(`
          SELECT p.*, u.nombre_completo AS solicitante_nombre
          FROM pedidos p
          JOIN usuarios u ON u.id = p.usuario_id
          WHERE p.id = ?
        `)
        .get(id) as
        | {
            id: number;
            numero_pedido: string;
            usuario_id: number;
            direccion_provincial: string;
            requirente: string;
            solicitud_numero: string;
            fecha_solicitud: string;
            observacion: string;
            estado: string;
            firma_entrega_titular?: string;
            solicitante_nombre: string;
          }
        | undefined;

      if (!pedido) throw new Error('PEDIDO_NOT_FOUND');
      if (pedido.estado !== 'PENDIENTE') throw new Error('PEDIDO_NOT_PENDING');

      const items = db
        .prepare('SELECT producto_id, cantidad FROM pedido_items WHERE pedido_id = ?')
        .all(id) as { producto_id: number; cantidad: number }[];

      if (items.length === 0) throw new Error('PEDIDO_EMPTY');

      const existingNums = db
        .prepare("SELECT numero_egreso FROM salidas WHERE numero_egreso != ''")
        .all() as { numero_egreso: string }[];
      let maxNum = 0;
      for (const r of existingNums) {
        const n = parseInt(r.numero_egreso, 10);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
      const cleanNumEgreso = String(maxNum + 1).padStart(3, '0');
      const fechaDespacho = getEcuadorDate();
      const entregaNombre = req.user!.nombre_completo;
      const obsEgreso = [pedido.numero_pedido, pedido.observacion].filter(Boolean).join(' · ');

      const insertedIds: number[] = [];
      for (const item of items) {
        const prod = db
          .prepare('SELECT id, nombre, stock_actual FROM productos WHERE id = ?')
          .get(item.producto_id) as { id: number; nombre: string; stock_actual: number } | undefined;

        if (!prod) throw new Error('PRODUCT_NOT_FOUND');
        if (prod.stock_actual < item.cantidad) {
          throw new Error(`INSUFFICIENT_STOCK:${prod.stock_actual}:${prod.nombre}`);
        }

        const upd = db
          .prepare(`
            UPDATE productos
            SET stock_actual = stock_actual - ?, actualizado_en = datetime('now', 'localtime')
            WHERE id = ? AND stock_actual >= ?
          `)
          .run(item.cantidad, item.producto_id, item.cantidad);

        if (upd.changes === 0) {
          throw new Error(`INSUFFICIENT_STOCK:${prod.stock_actual}:${prod.nombre}`);
        }

        const info = db
          .prepare(`
            INSERT INTO salidas (
              producto_id, usuario_id, cantidad, motivo, destino, fecha_salida, observacion,
              numero_egreso, direccion_provincial, requirente, recibe_nombre,
              solicitud_numero, fecha_solicitud, entrega_nombre
            )
            VALUES (?, ?, ?, 'Despacho de pedido', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            item.producto_id,
            req.user!.id,
            item.cantidad,
            pedido.requirente,
            fechaDespacho,
            obsEgreso,
            cleanNumEgreso,
            pedido.direccion_provincial,
            pedido.requirente,
            pedido.solicitante_nombre,
            pedido.solicitud_numero || pedido.numero_pedido,
            pedido.fecha_solicitud,
            entregaNombre
          );
        insertedIds.push(Number(info.lastInsertRowid));
      }

      db.prepare(`
        UPDATE pedidos
        SET estado = 'DESPACHADO',
            numero_egreso = ?,
            atendido_por = ?,
            atendido_en = datetime('now', 'localtime')
        WHERE id = ?
      `).run(cleanNumEgreso, req.user!.id, id);

      db.prepare(`
        INSERT INTO pedido_auditoria (pedido_id, usuario_id, accion, detalle, pdf_sha256)
        VALUES (?, ?, 'PEDIDO_APROBADO_Y_DESPACHADO', ?, COALESCE((SELECT pdf_sha256 FROM pedidos WHERE id = ?), ''))
      `).run(
        id,
        req.user!.id,
        `Pedido aprobado y despachado con Egreso N° ${cleanNumEgreso} por ${req.user!.nombre_completo}.`,
        id
      );

      db.prepare(`
        UPDATE notificaciones
        SET leida = 1
        WHERE usuario_id = ? AND pedido_id = ? AND tipo = 'ENTREGA_FIRMADA' AND leida = 0
      `).run(pedido.usuario_id, id);

      const actionLabel = pedido.firma_entrega_titular
        ? 'Firmado y aprobado'
        : 'Aprobado';

      db.prepare(`
        INSERT INTO notificaciones (usuario_id, pedido_id, tipo, titulo, detalle, numero_egreso)
        VALUES (?, ?, 'PEDIDO_DESPACHADO', ?, ?, ?)
      `).run(
        pedido.usuario_id,
        id,
        `Pedido ${pedido.numero_pedido} aprobado y egresado`,
        `${actionLabel} con Egreso N° ${cleanNumEgreso} por ${req.user!.nombre_completo}. Tu pedido ha sido despachado.`,
        cleanNumEgreso
      );

      const effectiveSalidaFecha = String(pedido.fecha_solicitud || fechaDespacho || getEcuadorDate());
      syncSalidaToMonthlyReports(
        effectiveSalidaFecha,
        items.map((it) => it.producto_id)
      );

      return { insertedIds, numero_egreso: cleanNumEgreso };
    });

    const placeholders = resultData.insertedIds.map(() => '?').join(',');
    const createdSalidas = db
      .prepare(`
        SELECT
          s.*,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          p.descripcion AS producto_descripcion,
          COALESCE(u.nombre_completo, 'Sistema') AS usuario_nombre
        FROM salidas s
        JOIN productos p ON p.id = s.producto_id
        LEFT JOIN usuarios u ON u.id = s.usuario_id
        WHERE s.id IN (${placeholders})
        ORDER BY s.id ASC
      `)
      .all(...resultData.insertedIds);

    const dispatchedPed = db.prepare('SELECT * FROM pedidos WHERE id = ?').get(id) as Record<string, unknown>;
    const pedNum = String(dispatchedPed?.numero_pedido || `PED-${id}`);
    await archiveJsonRecordImmediate({
      objectKey: `registros/pedidos/${pedNum}_DESPACHADO_${Date.now()}.json`,
      categoria: 'REGISTRO_PEDIDO',
      entidadTipo: 'PEDIDO',
      entidadId: id,
      nombreArchivo: `${pedNum}_DESPACHADO.json`,
      payload: {
        accion: 'PEDIDO_DESPACHADO',
        numero_egreso: resultData.numero_egreso,
        pedido: dispatchedPed,
        salidas: createdSalidas,
      },
      usuarioId: req.user!.id,
      usuarioNombre: req.user!.nombre_completo,
    });

    for (const salRow of createdSalidas as Record<string, unknown>[]) {
      const salId = Number(salRow.id);
      const cod = String(salRow.producto_codigo || salId).replace(/[^a-zA-Z0-9_-]/g, '_');
      await archiveJsonRecordImmediate({
        objectKey: `registros/salidas/SAL-${salId}.json`,
        categoria: 'ACCION_SISTEMA',
        entidadTipo: 'SALIDA',
        entidadId: salId,
        nombreArchivo: `egreso_${resultData.numero_egreso}_${cod}.json`,
        payload: {
          accion: 'REGISTRO_INMUTABLE_EGRESO',
          origen: 'PEDIDO_APROBADO',
          numero_pedido: pedNum,
          numero_egreso: resultData.numero_egreso,
          salida: salRow,
        },
        usuarioId: req.user!.id,
        usuarioNombre: req.user!.nombre_completo,
        metadata: {
          numero_egreso: resultData.numero_egreso,
          producto_codigo: String(salRow.producto_codigo || ''),
          fecha_salida: String(salRow.fecha_salida || ''),
          cantidad: Number(salRow.cantidad || 0),
        },
      });
    }

    await persistOperationAndBackup(req.user!.id, req.user!.nombre_completo);
    res.json({
      numero_egreso: resultData.numero_egreso,
      items: createdSalidas,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'PEDIDO_NOT_FOUND') {
      res.status(404).json({ error: 'Pedido no encontrado.' });
      return;
    }
    if (msg === 'PEDIDO_NOT_PENDING') {
      res.status(409).json({ error: 'Este pedido ya fue atendido anteriormente.' });
      return;
    }
    if (msg.startsWith('INSUFFICIENT_STOCK:')) {
      const [, avail, name] = msg.split(':');
      res.status(400).json({
        error: `No se puede aprobar: stock insuficiente para "${name}" (disponible: ${avail}).`,
      });
      return;
    }
    res.status(500).json({ error: 'Error al aprobar y despachar el pedido.' });
  }
});

app.post('/api/pedidos/:id/rechazar', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'ID de pedido inválido.' });
    return;
  }

  const motivoRechazo = typeof req.body?.motivo_rechazo === 'string' ? req.body.motivo_rechazo.trim() : '';
  if (motivoRechazo.length < 3) {
    res.status(400).json({ error: 'Indica el motivo del rechazo (mínimo 3 caracteres).' });
    return;
  }

  const targetPedido = db
    .prepare('SELECT id, usuario_id, numero_pedido, estado FROM pedidos WHERE id = ?')
    .get(id) as { id: number; usuario_id: number; numero_pedido: string; estado: string } | undefined;

  if (!targetPedido || targetPedido.estado !== 'PENDIENTE') {
    res.status(409).json({ error: 'El pedido no existe o ya fue atendido.' });
    return;
  }

  withTransaction(() => {
    const result = db
      .prepare(`
        UPDATE pedidos
        SET estado = 'RECHAZADO',
            motivo_rechazo = ?,
            atendido_por = ?,
            atendido_en = datetime('now', 'localtime')
        WHERE id = ? AND estado = 'PENDIENTE'
      `)
      .run(motivoRechazo, req.user!.id, id);

    if (result.changes === 0) {
      throw new Error('ALREADY_HANDLED');
    }

    db.prepare(`
      INSERT INTO pedido_auditoria (pedido_id, usuario_id, accion, detalle, pdf_sha256)
      VALUES (?, ?, 'PEDIDO_RECHAZADO', ?, COALESCE((SELECT pdf_sha256 FROM pedidos WHERE id = ?), ''))
    `).run(id, req.user!.id, `Pedido rechazado por ${req.user!.nombre_completo}: ${motivoRechazo}`, id);

    db.prepare(`
      INSERT INTO notificaciones (usuario_id, pedido_id, tipo, titulo, detalle)
      VALUES (?, ?, 'PEDIDO_RECHAZADO', ?, ?)
    `).run(
      targetPedido.usuario_id,
      id,
      `Pedido ${targetPedido.numero_pedido} rechazado`,
      `Motivo: ${motivoRechazo} (por ${req.user!.nombre_completo}).`
    );
  });

  const rejectedPed = db.prepare('SELECT * FROM pedidos WHERE id = ?').get(id) as Record<string, unknown>;
  const pedNum = String(rejectedPed?.numero_pedido || `PED-${id}`);
  await archiveJsonRecordImmediate({
    objectKey: `registros/pedidos/${pedNum}_RECHAZADO_${Date.now()}.json`,
    categoria: 'REGISTRO_PEDIDO',
    entidadTipo: 'PEDIDO',
    entidadId: id,
    nombreArchivo: `${pedNum}_RECHAZADO.json`,
    payload: { accion: 'PEDIDO_RECHAZADO', motivo_rechazo: motivoRechazo, pedido: rejectedPed },
    usuarioId: req.user!.id,
    usuarioNombre: req.user!.nombre_completo,
  });

  await persistOperationAndBackup(req.user!.id, req.user!.nombre_completo);
  res.json({ ok: true });
});

// ==================== REPORTES ROUTES ====================

app.get('/api/reportes/general', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (_req: Request, res: Response) => {
  const rows = db
    .prepare(`
      SELECT
        p.id,
        p.codigo,
        p.nombre,
        p.precio,
        p.stock_actual,
        p.stock_minimo,
        (p.precio * p.stock_actual) AS valor_total,
        c.nombre AS categoria,
        pr.razon_social AS proveedor,
        CASE
          WHEN p.stock_actual = 0 THEN 'Agotado'
          WHEN p.stock_actual <= p.stock_minimo THEN 'Stock Bajo'
          ELSE 'Disponible'
        END AS estado
      FROM productos p
      JOIN categorias c ON c.id = p.categoria_id
      JOIN proveedores pr ON pr.id = p.proveedor_id
      ORDER BY p.nombre ASC
    `)
    .all();
  res.json(rows);
});

app.get('/api/reportes/agotados', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (_req: Request, res: Response) => {
  const rows = db
    .prepare(`
      SELECT
        p.id,
        p.codigo,
        p.nombre,
        p.precio,
        p.stock_actual,
        p.stock_minimo,
        c.nombre AS categoria,
        pr.razon_social AS proveedor,
        pr.telefono AS proveedor_telefono
      FROM productos p
      JOIN categorias c ON c.id = p.categoria_id
      JOIN proveedores pr ON pr.id = p.proveedor_id
      WHERE p.stock_actual = 0
      ORDER BY p.nombre ASC
    `)
    .all();
  res.json(rows);
});

app.get('/api/reportes/stock-bajo', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (_req: Request, res: Response) => {
  const rows = db
    .prepare(`
      SELECT
        p.id,
        p.codigo,
        p.nombre,
        p.precio,
        p.stock_actual,
        p.stock_minimo,
        (p.stock_minimo - p.stock_actual) AS deficit_minimo,
        c.nombre AS categoria,
        pr.razon_social AS proveedor,
        pr.telefono AS proveedor_telefono
      FROM productos p
      JOIN categorias c ON c.id = p.categoria_id
      JOIN proveedores pr ON pr.id = p.proveedor_id
      WHERE p.stock_actual > 0 AND p.stock_actual <= p.stock_minimo
      ORDER BY p.stock_actual ASC, p.nombre ASC
    `)
    .all();
  res.json(rows);
});

app.get('/api/ajustes', requireAuth, requireRole('ADMIN'), (req: Request, res: Response) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const conditions: string[] = [];
  const params: string[] = [];
  if (q) {
    conditions.push('(p.codigo LIKE ? OR p.nombre LIKE ? OR a.motivo LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT
        a.*,
        p.codigo AS producto_codigo,
        p.nombre AS producto_nombre,
        COALESCE(u.nombre_completo, 'Administrador') AS usuario_nombre
      FROM ajustes a
      JOIN productos p ON p.id = a.producto_id
      LEFT JOIN usuarios u ON u.id = a.usuario_id
      ${whereClause}
      ORDER BY a.fecha_ajuste DESC, a.id DESC
    `)
    .all(...params);
  res.json(rows);
});

app.post('/api/ajustes', requireAuth, requireRole('ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  const { producto_id, tipo, cantidad, motivo, fecha_ajuste } = req.body ?? {};
  const numProd = Number(producto_id);
  const cleanTipo = tipo === 'INCREMENTO' || tipo === 'DISMINUCION' || tipo === 'CONTEO' ? tipo : '';
  const numCantidad = Number(cantidad);
  const cleanMotivo = typeof motivo === 'string' ? motivo.trim() : '';
  const cleanFecha =
    typeof fecha_ajuste === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fecha_ajuste.trim())
      ? fecha_ajuste.trim()
      : new Date().toISOString().slice(0, 10);

  if (
    !isPositiveInt(numProd) ||
    !cleanTipo ||
    !isNonNegativeInt(numCantidad) ||
    (cleanTipo !== 'CONTEO' && numCantidad <= 0) ||
    cleanMotivo.length < 3
  ) {
    res.status(400).json({
      error: 'Datos inválidos. Selecciona producto, tipo de ajuste, cantidad válida y motivo (mín. 3 caracteres).',
    });
    return;
  }

  try {
    const createdId = withTransaction(() => {
      const oldProd = db
        .prepare(`
          SELECT p.id, p.codigo, p.nombre, p.descripcion, p.precio, p.precio_compra, p.stock_actual,
                 p.categoria_id, c.nombre AS categoria_nombre
          FROM productos p
          JOIN categorias c ON c.id = p.categoria_id
          WHERE p.id = ?
        `)
        .get(numProd) as CatalogProductSnapshot | undefined;
      if (!oldProd) throw new Error('PRODUCT_NOT_FOUND');

      const anterior = oldProd.stock_actual;
      let nueva = anterior;
      let delta = numCantidad;

      if (cleanTipo === 'INCREMENTO') {
        nueva = anterior + numCantidad;
        delta = numCantidad;
      } else if (cleanTipo === 'DISMINUCION') {
        if (anterior < numCantidad) throw new Error(`INSUFFICIENT_STOCK:${anterior}`);
        nueva = anterior - numCantidad;
        delta = numCantidad;
      } else {
        nueva = numCantidad;
        delta = Math.abs(nueva - anterior);
      }

      db.prepare("UPDATE productos SET stock_actual = ?, actualizado_en = datetime('now', 'localtime') WHERE id = ?").run(
        nueva,
        numProd
      );

      const info = db
        .prepare(`
          INSERT INTO ajustes (producto_id, usuario_id, tipo, cantidad_anterior, cantidad_ajuste, cantidad_nueva, motivo, fecha_ajuste)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(numProd, req.user?.id ?? null, cleanTipo, anterior, delta, nueva, cleanMotivo, cleanFecha);

      const newProd: CatalogProductSnapshot = {
        ...oldProd,
        stock_actual: nueva,
      };
      syncCatalogProductEditToAllMonthlyReports(oldProd, newProd);

      return Number(info.lastInsertRowid);
    });

    const created = db
      .prepare(`
        SELECT a.*, p.codigo AS producto_codigo, p.nombre AS producto_nombre, COALESCE(u.nombre_completo, 'Administrador') AS usuario_nombre
        FROM ajustes a
        JOIN productos p ON p.id = a.producto_id
        LEFT JOIN usuarios u ON u.id = a.usuario_id
        WHERE a.id = ?
      `)
      .get(createdId);

    await archiveJsonRecordImmediate({
      objectKey: `acciones/ajustes/AJ-${createdId}_${Date.now()}.json`,
      categoria: 'ACCION_SISTEMA',
      entidadTipo: 'AJUSTE',
      entidadId: createdId,
      nombreArchivo: `ajuste_${createdId}.json`,
      payload: { accion: 'AJUSTE_STOCK', ajuste: created },
      usuarioId: req.user?.id ?? null,
      usuarioNombre: req.user?.nombre_completo ?? 'Administrador',
    });

    await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Administrador');
    res.status(201).json(created);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'PRODUCT_NOT_FOUND') {
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    if (msg.startsWith('INSUFFICIENT_STOCK:')) {
      const [, avail] = msg.split(':');
      res.status(400).json({ error: `No se puede disminuir más del stock actual (${avail} unid.).` });
      return;
    }
    res.status(500).json({ error: 'Error al registrar el ajuste de existencias.' });
  }
});

app.get('/api/movimientos', requireAuth, requireRole('ADMIN'), (req: Request, res: Response) => {
  const tipo = typeof req.query.tipo === 'string' ? req.query.tipo : 'TODOS';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : '';
  const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : '';

  const conditions: string[] = [];
  const params: string[] = [];

  if (tipo === 'ENTRADA' || tipo === 'SALIDA' || tipo === 'AJUSTE') {
    conditions.push('tipo = ?');
    params.push(tipo);
  }
  if (q) {
    conditions.push('(producto_codigo LIKE ? OR producto_nombre LIKE ? OR contraparte LIKE ? OR detalle LIKE ? OR responsable LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (desde) {
    conditions.push('fecha >= ?');
    params.push(desde);
  }
  if (hasta) {
    conditions.push('fecha <= ?');
    params.push(hasta);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT * FROM (
        SELECT
          ('E-' || e.id) AS folio,
          'ENTRADA' AS tipo,
          'Ingreso' AS subtipo,
          e.fecha_entrada AS fecha,
          e.producto_id,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          e.cantidad,
          pr.razon_social AS contraparte,
          e.observacion AS detalle,
          COALESCE(u.nombre_completo, 'Sistema inicial') AS responsable,
          e.creado_en
        FROM entradas e
        JOIN productos p ON p.id = e.producto_id
        JOIN proveedores pr ON pr.id = e.proveedor_id
        LEFT JOIN usuarios u ON u.id = e.usuario_id

        UNION ALL

        SELECT
          ('S-' || s.id) AS folio,
          'SALIDA' AS tipo,
          CASE WHEN s.numero_egreso != '' THEN ('Egreso N° ' || s.numero_egreso) ELSE 'Egreso' END AS subtipo,
          s.fecha_salida AS fecha,
          s.producto_id,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          s.cantidad,
          CASE WHEN s.requirente != '' THEN s.requirente WHEN s.destino != '' THEN s.destino ELSE s.motivo END AS contraparte,
          CASE WHEN s.observacion != '' THEN (s.motivo || ' — ' || s.observacion) ELSE s.motivo END AS detalle,
          COALESCE(u.nombre_completo, 'Sistema inicial') AS responsable,
          s.creado_en
        FROM salidas s
        JOIN productos p ON p.id = s.producto_id
        LEFT JOIN usuarios u ON u.id = s.usuario_id

        UNION ALL

        SELECT
          ('A-' || a.id) AS folio,
          'AJUSTE' AS tipo,
          a.tipo AS subtipo,
          a.fecha_ajuste AS fecha,
          a.producto_id,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          a.cantidad_ajuste AS cantidad,
          ('Stock: ' || a.cantidad_anterior || ' → ' || a.cantidad_nueva) AS contraparte,
          a.motivo AS detalle,
          COALESCE(u.nombre_completo, 'Administrador') AS responsable,
          a.creado_en
        FROM ajustes a
        JOIN productos p ON p.id = a.producto_id
        LEFT JOIN usuarios u ON u.id = a.usuario_id
      )
      ${whereClause}
      ORDER BY fecha DESC, creado_en DESC
    `)
    .all(...params);
  res.json(rows);
});

app.get('/api/reportes/movimientos', requireAuth, requireRole('ADMIN'), (req: Request, res: Response) => {
  const tipo = typeof req.query.tipo === 'string' ? req.query.tipo : 'TODOS';
  const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : '';
  const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : '';

  const conditions: string[] = [];
  const params: string[] = [];

  if (tipo === 'ENTRADA' || tipo === 'SALIDA' || tipo === 'AJUSTE') {
    conditions.push('tipo = ?');
    params.push(tipo);
  }
  if (desde) {
    conditions.push('fecha >= ?');
    params.push(desde);
  }
  if (hasta) {
    conditions.push('fecha <= ?');
    params.push(hasta);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT * FROM (
        SELECT
          ('E-' || e.id) AS folio,
          'ENTRADA' AS tipo,
          e.fecha_entrada AS fecha,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          e.cantidad,
          pr.razon_social AS contraparte,
          e.observacion AS detalle,
          COALESCE(u.nombre_completo, 'Sistema inicial') AS responsable,
          e.creado_en
        FROM entradas e
        JOIN productos p ON p.id = e.producto_id
        JOIN proveedores pr ON pr.id = e.proveedor_id
        LEFT JOIN usuarios u ON u.id = e.usuario_id

        UNION ALL

        SELECT
          ('S-' || s.id) AS folio,
          'SALIDA' AS tipo,
          s.fecha_salida AS fecha,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          s.cantidad,
          CASE WHEN s.destino != '' THEN s.destino ELSE s.motivo END AS contraparte,
          CASE WHEN s.observacion != '' THEN (s.motivo || ' — ' || s.observacion) ELSE s.motivo END AS detalle,
          COALESCE(u.nombre_completo, 'Sistema inicial') AS responsable,
          s.creado_en
        FROM salidas s
        JOIN productos p ON p.id = s.producto_id
        LEFT JOIN usuarios u ON u.id = s.usuario_id

        UNION ALL

        SELECT
          ('A-' || a.id) AS folio,
          'AJUSTE' AS tipo,
          a.fecha_ajuste AS fecha,
          p.codigo AS producto_codigo,
          p.nombre AS producto_nombre,
          a.cantidad_ajuste AS cantidad,
          ('Stock: ' || a.cantidad_anterior || ' → ' || a.cantidad_nueva) AS contraparte,
          a.motivo AS detalle,
          COALESCE(u.nombre_completo, 'Administrador') AS responsable,
          a.creado_en
        FROM ajustes a
        JOIN productos p ON p.id = a.producto_id
        LEFT JOIN usuarios u ON u.id = a.usuario_id
      )
      ${whereClause}
      ORDER BY fecha DESC, creado_en DESC
    `)
    .all(...params);
  res.json(rows);
});

app.get('/api/reportes/mas-vendidos', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (_req: Request, res: Response) => {
  const rows = db
    .prepare(`
      SELECT
        p.id,
        p.codigo,
        p.nombre,
        c.nombre AS categoria,
        COALESCE(SUM(s.cantidad), 0) AS total_egresado,
        COUNT(s.id) AS total_operaciones,
        p.stock_actual,
        COALESCE(SUM(s.cantidad * p.precio), 0) AS valor_estimado,
        MAX(s.fecha_salida) AS ultima_salida
      FROM salidas s
      JOIN productos p ON p.id = s.producto_id
      JOIN categorias c ON c.id = p.categoria_id
      GROUP BY p.id, p.codigo, p.nombre, c.nombre, p.stock_actual
      ORDER BY total_egresado DESC, p.nombre ASC
    `)
    .all();
  res.json(rows);
});

app.get('/api/reportes/pedidos', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const estado = typeof req.query.estado === 'string' ? req.query.estado.trim() : 'TODOS';
  const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : '';
  const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : '';

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (req.user?.rol !== 'ADMIN') {
    conditions.push('p.usuario_id = ?');
    params.push(req.user!.id);
  }
  if (estado && ['PENDIENTE', 'DESPACHADO', 'RECHAZADO'].includes(estado)) {
    conditions.push('p.estado = ?');
    params.push(estado);
  }
  if (desde) {
    conditions.push('p.fecha_solicitud >= ?');
    params.push(desde);
  }
  if (hasta) {
    conditions.push('p.fecha_solicitud <= ?');
    params.push(hasta);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT
        p.id,
        p.numero_pedido,
        p.fecha_solicitud,
        u.nombre_completo AS solicitante,
        p.requirente,
        p.solicitud_numero,
        p.archivo_nombre,
        p.estado,
        p.numero_egreso,
        COALESCE(SUM(pi.cantidad), 0) AS total_unidades,
        COUNT(pi.id) AS total_articulos,
        COALESCE(GROUP_CONCAT(pr.nombre || ' (x' || pi.cantidad || ')', '; '), '') AS resumen_articulos,
        COALESCE(att.nombre_completo, '') AS atendido_por
      FROM pedidos p
      JOIN usuarios u ON u.id = p.usuario_id
      LEFT JOIN pedido_items pi ON pi.pedido_id = p.id
      LEFT JOIN productos pr ON pr.id = pi.producto_id
      LEFT JOIN usuarios att ON att.id = p.atendido_por
      ${whereClause}
      GROUP BY p.id
      ORDER BY p.id DESC
    `)
    .all(...params);
  res.json(rows);
});

function parseYearMonth(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^(\d{4})-(0[1-9]|1[0-2])$/.test(trimmed)) return null;
  return trimmed;
}

app.get('/api/reportes/mensual', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (req: Request, res: Response) => {
  const periodo = parseYearMonth(req.query.periodo) ?? '2026-10';
  const payload = getMonthlyReportFromDb(periodo);
  if (!payload) {
    res.status(404).json({ error: `No existe reporte mensual registrado para el período ${periodo}.` });
    return;
  }
  res.json(payload);
});

app.patch(
  '/api/reportes/mensual/item',
  requireAuth,
  requireRole('ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body ?? {}) as {
      periodo?: unknown;
      orden?: unknown;
      updates?: Record<string, unknown>;
    };
    const periodo = parseYearMonth(body.periodo);
    const orden = Number(body.orden);

    if (!periodo) {
      res.status(400).json({ error: 'Período inválido (formato YYYY-MM).' });
      return;
    }
    if (!Number.isInteger(orden) || orden <= 0) {
      res.status(400).json({ error: 'Orden de ítem inválido.' });
      return;
    }

    const raw = body.updates ?? {};
    const updates: MonthlyItemUpdateInput = {};
    if (typeof raw.cta_mayor === 'string') updates.cta_mayor = raw.cta_mayor;
    if (typeof raw.codigo_producto === 'string') updates.codigo_producto = raw.codigo_producto;
    if (typeof raw.descripcion === 'string') updates.descripcion = raw.descripcion;
    if (typeof raw.unidad === 'string') updates.unidad = raw.unidad;
    if (raw.saldo_sept !== undefined && Number.isFinite(Number(raw.saldo_sept))) {
      updates.saldo_sept = Number(raw.saldo_sept);
    }
    if (raw.precio_unitario !== undefined && Number.isFinite(Number(raw.precio_unitario))) {
      updates.precio_unitario = Number(raw.precio_unitario);
    }
    if (raw.ingresos_oct !== undefined && Number.isFinite(Number(raw.ingresos_oct))) {
      updates.ingresos_oct = Number(raw.ingresos_oct);
    }
    if (raw.precio_ingreso !== undefined && Number.isFinite(Number(raw.precio_ingreso))) {
      updates.precio_ingreso = Number(raw.precio_ingreso);
    }
    if (raw.egresos_oct !== undefined && Number.isFinite(Number(raw.egresos_oct))) {
      updates.egresos_oct = Number(raw.egresos_oct);
    }
    if (typeof raw.num_egreso_nota === 'string') {
      updates.num_egreso_nota = raw.num_egreso_nota;
    }
    if (raw.consumo_enero === null) {
      updates.consumo_enero = null;
    } else if (raw.consumo_enero !== undefined && Number.isFinite(Number(raw.consumo_enero))) {
      updates.consumo_enero = Number(raw.consumo_enero);
    }
    if (raw.consumo_precio_unit === null) {
      updates.consumo_precio_unit = null;
    } else if (raw.consumo_precio_unit !== undefined && Number.isFinite(Number(raw.consumo_precio_unit))) {
      updates.consumo_precio_unit = Number(raw.consumo_precio_unit);
    }

    try {
      const { payload, updatedItem, cascadedPeriods } = updateMonthlyReportItemInDb(periodo, orden, updates);
      const summaryAnio = periodo.slice(0, 4);
      const summary = getMonthlySummaryConsolidadoFromDb(summaryAnio === '2025' ? '2026' : summaryAnio);
      await archiveJsonRecordImmediate({
        objectKey: `reportes/ediciones/${periodo}_item_${orden}_${getEcuadorFileStamp()}.json`,
        categoria: 'ACCION_SISTEMA',
        entidadTipo: 'REPORTE_MENSUAL_ITEM',
        entidadId: `${periodo}:${orden}`,
        nombreArchivo: `edicion_${periodo}_item_${orden}.json`,
        payload: {
          accion: 'EDITAR_ITEM_REPORTE_MENSUAL',
          periodo,
          orden,
          codigo_producto: updatedItem.codigo_producto,
          descripcion: updatedItem.descripcion,
          saldo_sept: updatedItem.saldo_sept,
          ingresos_oct: updatedItem.ingresos_oct,
          egresos_oct: updatedItem.egresos_oct,
          saldo_items_oct: updatedItem.saldo_items_oct,
          cascadedPeriods,
        },
        usuarioId: req.user?.id ?? null,
        usuarioNombre: req.user?.nombre_completo ?? 'Sistema',
      });
      await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Sistema');
      res.json({ report: payload, updatedItem, summary, cascadedPeriods });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo actualizar el ítem del reporte.';
      res.status(400).json({ error: msg });
    }
  }
);

app.get('/api/reportes/mensual/resumen', requireAuth, requireRole('ADMIN', 'EMPLEADO'), (req: Request, res: Response) => {
  const rawAnio = typeof req.query.anio === 'string' ? req.query.anio.trim() : '2026';
  const anio = /^\d{4}$/.test(rawAnio) ? rawAnio : '2026';
  try {
    const summary = getMonthlySummaryConsolidadoFromDb(anio);
    res.json(summary);
  } catch (err) {
    res.status(404).json({
      error: err instanceof Error ? err.message : 'No se pudo construir el resumen anual.',
    });
  }
});

app.get(
  '/api/reportes/mensual/resumen/excel',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawAnio = typeof req.query.anio === 'string' ? req.query.anio.trim() : '2026';
    const anio = /^\d{4}$/.test(rawAnio) ? rawAnio : '2026';
    try {
      const buffer = await generateMonthlySummaryExcelBuffer(anio);
      const summary = getMonthlySummaryConsolidadoFromDb(anio);
      const filename = `REPORTE_RESUMEN_CONSOLIDADO_LOS_RIOS_${anio}.xlsx`;
      const stamp = getEcuadorFileStamp();
      const ecuadorNow = getEcuadorDateTimeSql();

      const cloudObj = await archiveObjectToCloud({
        objectKey: `reportes/excel/resumen_${anio}/${stamp}_${filename}`,
        buffer,
        categoria: 'REPORTE_EXCEL',
        entidadTipo: 'REPORTE_RESUMEN',
        entidadId: anio,
        nombreArchivo: filename,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        usuarioId: req.user?.id ?? null,
        usuarioNombre: req.user?.nombre_completo ?? 'Sistema',
        metadata: { anio, totalItems: summary.rows.length, generadoEnEcuador: ecuadorNow },
      });

      db.prepare(`
        INSERT INTO reportes_mensuales_generados (
          periodo, anio, mes, formato, titulo, nombre_archivo, cloud_object_id,
          object_key, sha256, tamano_bytes, total_items, generado_por_id, generado_por_nombre, creado_en
        ) VALUES (?, ?, 0, 'EXCEL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `${anio}-RESUMEN`,
        Number(anio),
        summary.titulo,
        filename,
        cloudObj.id,
        cloudObj.object_key,
        cloudObj.sha256,
        cloudObj.tamano_bytes,
        summary.rows.length,
        req.user?.id ?? null,
        req.user?.nombre_completo ?? 'Sistema',
        ecuadorNow
      );

      await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Sistema');
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buffer);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'No se pudo generar el Excel de resumen.',
      });
    }
  }
);

app.post(
  '/api/reportes/mensual/resumen/pdf',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawAnio = (req.body as { anio?: unknown } | undefined)?.anio;
    const anioStr = typeof rawAnio === 'string' && /^\d{4}$/.test(rawAnio.trim()) ? rawAnio.trim() : '2026';
    try {
      const generadoPor = req.user?.nombre_completo || 'Sistema';
      const pdfResult = generateMonthlySummaryPdfBuffer(anioStr, generadoPor);
      const stamp = getEcuadorFileStamp();
      const ecuadorNow = getEcuadorDateTimeSql();

      const cloudObj = await archiveObjectToCloud({
        objectKey: `reportes/pdf/resumen_${anioStr}/${stamp}_${pdfResult.filename}`,
        buffer: pdfResult.buffer,
        categoria: 'REPORTE_PDF',
        entidadTipo: 'REPORTE_RESUMEN',
        entidadId: anioStr,
        nombreArchivo: pdfResult.filename,
        mimeType: 'application/pdf',
        usuarioId: req.user?.id ?? null,
        usuarioNombre: generadoPor,
        metadata: { anio: anioStr, totalItems: pdfResult.totalItems, formato: 'PDF', generadoEnEcuador: ecuadorNow },
      });

      const info = db
        .prepare(`
          INSERT INTO reportes_mensuales_generados (
            periodo, anio, mes, formato, titulo, nombre_archivo, cloud_object_id,
            object_key, sha256, tamano_bytes, total_items, generado_por_id, generado_por_nombre, creado_en
          ) VALUES (?, ?, 0, 'PDF', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          `${anioStr}-RESUMEN`,
          Number(anioStr),
          pdfResult.titulo,
          pdfResult.filename,
          cloudObj.id,
          cloudObj.object_key,
          cloudObj.sha256,
          cloudObj.tamano_bytes,
          pdfResult.totalItems,
          req.user?.id ?? null,
          generadoPor,
          ecuadorNow
        );

      const createdReport = db
        .prepare(`
          SELECT
            r.*,
            COALESCE(c.cloud_provider, 'LOCAL_VAULT') AS cloud_provider,
            COALESCE(c.cloud_uri, '') AS cloud_uri,
            COALESCE(c.cloud_synced, 1) AS cloud_synced
          FROM reportes_mensuales_generados r
          LEFT JOIN cloud_storage_objects c ON c.id = r.cloud_object_id
          WHERE r.id = ?
        `)
        .get(Number(info.lastInsertRowid));

      await persistOperationAndBackup(req.user?.id ?? null, generadoPor);
      res.status(201).json({ report: createdReport });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo generar el PDF del resumen anual.',
      });
    }
  }
);

app.post(
  '/api/reportes/mensual/crear-mes',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body ?? {}) as { periodo_nuevo?: unknown; periodo_origen?: unknown };
    const newPeriodo = parseYearMonth(body.periodo_nuevo);
    const sourcePeriodo = body.periodo_origen ? parseYearMonth(body.periodo_origen) : undefined;

    if (!newPeriodo) {
      res.status(400).json({ error: 'Selecciona un nuevo mes y año válido (formato YYYY-MM).' });
      return;
    }

    if (body.periodo_origen && !sourcePeriodo) {
      res.status(400).json({ error: 'El mes anterior de origen no tiene un formato válido (YYYY-MM).' });
      return;
    }

    try {
      const payload = createMonthlyReportPeriodFromPrevious(newPeriodo, sourcePeriodo ?? undefined);
      await archiveJsonRecordImmediate({
        objectKey: `reportes/periodos/${newPeriodo}_INICIAL_${getEcuadorFileStamp()}.json`,
        categoria: 'ACCION_SISTEMA',
        entidadTipo: 'REPORTE_MENSUAL_PERIODO',
        entidadId: newPeriodo,
        nombreArchivo: `apertura_mes_${newPeriodo}.json`,
        payload: {
          accion: 'CREAR_NUEVO_MES_REPORTE',
          periodo: newPeriodo,
          fuente: payload.meta.fuente_pdf,
          total_items: payload.items.length,
        },
        usuarioId: req.user?.id ?? null,
        usuarioNombre: req.user?.nombre_completo ?? 'Sistema',
      });
      await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Sistema');
      res.status(201).json({ report: payload });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo crear el nuevo mes.';
      const statusCode = msg.includes('ya existe') ? 409 : msg.includes('No se encontró') ? 404 : 400;
      res.status(statusCode).json({ error: msg });
    }
  }
);

app.get(
  '/api/reportes/mensual/excel',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  async (req: AuthenticatedRequest, res: Response) => {
    const periodo = parseYearMonth(req.query.periodo) ?? '2026-10';
    try {
      const buffer = await generateMonthlyReportExcelBuffer(periodo);
      const payload = getMonthlyReportFromDb(periodo);
      const filename = `REPORTE_MENSUAL_EXISTENCIAS_LOS_RIOS_${periodo}.xlsx`;
      const [anioStr, mesStr] = periodo.split('-');
      const stamp = getEcuadorFileStamp();
      const ecuadorNow = getEcuadorDateTimeSql();

      const cloudObj = await archiveObjectToCloud({
        objectKey: `reportes/excel/${periodo}/${stamp}_${filename}`,
        buffer,
        categoria: 'REPORTE_EXCEL',
        entidadTipo: 'REPORTE_MENSUAL',
        entidadId: periodo,
        nombreArchivo: filename,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        usuarioId: req.user?.id ?? null,
        usuarioNombre: req.user?.nombre_completo ?? 'Sistema',
        metadata: { periodo, totalItems: payload?.items.length ?? 0, generadoEnEcuador: ecuadorNow },
      });

      db.prepare(`
        INSERT INTO reportes_mensuales_generados (
          periodo, anio, mes, formato, titulo, nombre_archivo, cloud_object_id,
          object_key, sha256, tamano_bytes, total_items, generado_por_id, generado_por_nombre, creado_en
        ) VALUES (?, ?, ?, 'EXCEL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        periodo,
        Number(anioStr),
        Number(mesStr),
        payload?.meta.titulo_linea_3 ?? `REPORTE MENSUAL ${periodo}`,
        filename,
        cloudObj.id,
        cloudObj.object_key,
        cloudObj.sha256,
        cloudObj.tamano_bytes,
        payload?.items.length ?? 0,
        req.user?.id ?? null,
        req.user?.nombre_completo ?? 'Sistema',
        ecuadorNow
      );

      await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Sistema');
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}"`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buffer);
    } catch (err) {
      res.status(404).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo generar el archivo Excel del reporte mensual.',
      });
    }
  }
);

app.get(
  '/api/reportes/mensual/excel-unificado/preview',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  (req: Request, res: Response) => {
    const rawAnio = typeof req.query.anio === 'string' ? req.query.anio.trim() : 'TODOS';
    const anio = /^\d{4}$/.test(rawAnio) ? rawAnio : 'TODOS';
    try {
      const preview = getUnifiedMonthlyWorkbookPreview(anio);
      res.json(preview);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'No se pudo obtener la vista previa del libro unificado.',
      });
    }
  }
);

app.get(
  '/api/reportes/mensual/excel-unificado',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawAnio = typeof req.query.anio === 'string' ? req.query.anio.trim() : 'TODOS';
    const anio = /^\d{4}$/.test(rawAnio) ? rawAnio : 'TODOS';
    const incluirResumen = req.query.incluirResumen !== '0' && req.query.incluirResumen !== 'false';

    try {
      const result = await generateUnifiedAllMonthsExcelBuffer({ anio, incluirResumen });
      const stamp = getEcuadorFileStamp();
      const ecuadorNow = getEcuadorDateTimeSql();
      const periodTag = anio === 'TODOS' ? 'UNIFICADO' : `UNIFICADO-${anio}`;
      const anioNum = anio === 'TODOS' ? Number(ecuadorNow.slice(0, 4)) : Number(anio);

      const cloudObj = await archiveObjectToCloud({
        objectKey: `reportes/excel/unificado/${stamp}_${result.filename}`,
        buffer: result.buffer,
        categoria: 'REPORTE_EXCEL',
        entidadTipo: 'REPORTE_MENSUAL_UNIFICADO',
        entidadId: periodTag,
        nombreArchivo: result.filename,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        usuarioId: req.user?.id ?? null,
        usuarioNombre: req.user?.nombre_completo ?? 'Sistema',
        metadata: {
          anio,
          incluirResumen,
          sheetCount: result.sheetCount,
          totalItems: result.totalItems,
          resumenAnios: result.resumenAnios,
          generadoEnEcuador: ecuadorNow,
        },
      });

      db.prepare(`
        INSERT INTO reportes_mensuales_generados (
          periodo, anio, mes, formato, titulo, nombre_archivo, cloud_object_id,
          object_key, sha256, tamano_bytes, total_items, generado_por_id, generado_por_nombre, creado_en
        ) VALUES (?, ?, 0, 'EXCEL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        periodTag,
        anioNum,
        `LIBRO UNIFICADO DE REPORTES MENSUALES (${result.periodLabel}) — ${result.sheetCount} HOJAS`,
        result.filename,
        cloudObj.id,
        cloudObj.object_key,
        cloudObj.sha256,
        cloudObj.tamano_bytes,
        result.totalItems,
        req.user?.id ?? null,
        req.user?.nombre_completo ?? 'Sistema',
        ecuadorNow
      );

      await persistOperationAndBackup(req.user?.id ?? null, req.user?.nombre_completo ?? 'Sistema');
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(result.buffer);
    } catch (err) {
      res.status(404).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo generar el libro Excel unificado de los reportes mensuales.',
      });
    }
  }
);

app.post(
  '/api/reportes/mensual/pdf',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawPeriodo = (req.body as { periodo?: unknown } | undefined)?.periodo;
    const periodo = parseYearMonth(rawPeriodo);
    if (!periodo) {
      res.status(400).json({ error: 'Selecciona un período válido en formato YYYY-MM (12 meses del año).' });
      return;
    }

    try {
      const generadoPor = req.user?.nombre_completo || 'Sistema';
      const pdfResult = generateMonthlyReportPdfBuffer(periodo, generadoPor);
      const [anioStr, mesStr] = periodo.split('-');
      const stamp = getEcuadorFileStamp();
      const ecuadorNow = getEcuadorDateTimeSql();

      const cloudObj = await archiveObjectToCloud({
        objectKey: `reportes/pdf/${periodo}/${stamp}_${pdfResult.filename}`,
        buffer: pdfResult.buffer,
        categoria: 'REPORTE_PDF',
        entidadTipo: 'REPORTE_MENSUAL',
        entidadId: periodo,
        nombreArchivo: pdfResult.filename,
        mimeType: 'application/pdf',
        usuarioId: req.user?.id ?? null,
        usuarioNombre: generadoPor,
        metadata: { periodo, totalItems: pdfResult.totalItems, formato: 'PDF', generadoEnEcuador: ecuadorNow },
      });

      const info = db
        .prepare(`
          INSERT INTO reportes_mensuales_generados (
            periodo, anio, mes, formato, titulo, nombre_archivo, cloud_object_id,
            object_key, sha256, tamano_bytes, total_items, generado_por_id, generado_por_nombre, creado_en
          ) VALUES (?, ?, ?, 'PDF', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          periodo,
          Number(anioStr),
          Number(mesStr),
          pdfResult.titulo,
          pdfResult.filename,
          cloudObj.id,
          cloudObj.object_key,
          cloudObj.sha256,
          cloudObj.tamano_bytes,
          pdfResult.totalItems,
          req.user?.id ?? null,
          generadoPor,
          ecuadorNow
        );

      const createdReport = db
        .prepare(`
          SELECT
            r.*,
            COALESCE(c.cloud_provider, 'LOCAL_VAULT') AS cloud_provider,
            COALESCE(c.cloud_uri, '') AS cloud_uri,
            COALESCE(c.cloud_synced, 1) AS cloud_synced
          FROM reportes_mensuales_generados r
          LEFT JOIN cloud_storage_objects c ON c.id = r.cloud_object_id
          WHERE r.id = ?
        `)
        .get(Number(info.lastInsertRowid));

      await persistOperationAndBackup(req.user?.id ?? null, generadoPor);
      res.status(201).json({ report: createdReport });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo generar el reporte mensual en formato PDF.',
      });
    }
  }
);

app.get(
  '/api/reportes/mensual/generados',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  (req: Request, res: Response) => {
    const periodo = parseYearMonth(req.query.periodo);
    const params: string[] = [];
    let where = '';
    if (periodo) {
      where = 'WHERE r.periodo = ?';
      params.push(periodo);
    }

    const rows = db
      .prepare(`
        SELECT
          r.*,
          COALESCE(c.cloud_provider, 'LOCAL_VAULT') AS cloud_provider,
          COALESCE(c.cloud_uri, '') AS cloud_uri,
          COALESCE(c.cloud_synced, 1) AS cloud_synced
        FROM reportes_mensuales_generados r
        LEFT JOIN cloud_storage_objects c ON c.id = r.cloud_object_id
        ${where}
        ORDER BY r.id DESC
        LIMIT 80
      `)
      .all(...params);

    res.json(rows);
  }
);

app.get(
  '/api/reportes/mensual/archivo/:id',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID de reporte mensual inválido.' });
      return;
    }

    const row = db
      .prepare(`
        SELECT
          r.id, r.formato, r.nombre_archivo, r.object_key,
          c.id AS c_id, c.object_key AS c_object_key, c.categoria, c.entidad_tipo, c.entidad_id,
          c.nombre_archivo AS c_nombre_archivo, c.mime_type, c.tamano_bytes, c.sha256,
          c.local_vault_path, c.cloud_provider, c.cloud_uri, c.cloud_synced, c.cloud_error,
          c.usuario_id, c.usuario_nombre, c.metadata_json, c.creado_en, c.actualizado_en
        FROM reportes_mensuales_generados r
        JOIN cloud_storage_objects c ON (c.id = r.cloud_object_id OR c.object_key = r.object_key)
        WHERE r.id = ?
        LIMIT 1
      `)
      .get(id) as (Record<string, unknown> & { formato: string; nombre_archivo: string }) | undefined;

    if (!row) {
      res.status(404).json({ error: 'El reporte mensual solicitado no existe o no fue respaldado.' });
      return;
    }

    try {
      const cloudRow = {
        id: Number(row.c_id),
        object_key: String(row.c_object_key),
        categoria: String(row.categoria),
        entidad_tipo: String(row.entidad_tipo),
        entidad_id: String(row.entidad_id),
        nombre_archivo: String(row.c_nombre_archivo),
        mime_type: String(row.mime_type),
        tamano_bytes: Number(row.tamano_bytes),
        sha256: String(row.sha256),
        local_vault_path: String(row.local_vault_path),
        cloud_provider: String(row.cloud_provider),
        cloud_uri: String(row.cloud_uri),
        cloud_synced: Number(row.cloud_synced),
        cloud_error: String(row.cloud_error),
        usuario_id: typeof row.usuario_id === 'number' ? row.usuario_id : null,
        usuario_nombre: String(row.usuario_nombre),
        metadata_json: String(row.metadata_json),
        creado_en: String(row.creado_en),
        actualizado_en: String(row.actualizado_en),
      } as CloudStorageObjectRow;

      const buffer = await readCloudObjectBufferWithFallback(cloudRow);
      const safeName = String(row.nombre_archivo || 'REPORTE_MENSUAL.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
      const isDownload = req.query.download === '1';

      res.setHeader('Content-Type', cloudRow.mime_type || 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(buffer);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'No se pudo recuperar el documento respaldado.',
      });
    }
  }
);

// ==================== BÓVEDA EN LA NUBE ROUTES ====================

app.get(
  '/api/cloud/objetos',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  (req: AuthenticatedRequest, res: Response) => {
    const categoria = typeof req.query.categoria === 'string' ? req.query.categoria.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const conditions: string[] = ["categoria NOT IN ('P12', 'USUARIOS_CREDENCIALES')"];
    const params: (string | number)[] = [];

    if (req.user?.rol !== 'ADMIN') {
      conditions.push(
        "((categoria IN ('REPORTE_PDF', 'REPORTE_EXCEL') AND entidad_tipo != 'IMPRESIONES_LOTE') OR (usuario_id = ? AND categoria != 'IMPRESIONES_EXCEL'))"
      );
      params.push(req.user!.id);
    }

    if (categoria && categoria !== 'TODAS') {
      conditions.push('categoria = ?');
      params.push(categoria);
    }
    if (q) {
      conditions.push('(nombre_archivo LIKE ? OR entidad_id LIKE ? OR usuario_nombre LIKE ? OR object_key LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(`
        SELECT id, object_key, categoria, entidad_tipo, entidad_id, nombre_archivo, mime_type,
               tamano_bytes, sha256, cloud_provider, cloud_uri, cloud_synced, cloud_error,
               usuario_id, usuario_nombre, metadata_json, creado_en, actualizado_en
        FROM cloud_storage_objects
        ${where}
        ORDER BY id DESC
        LIMIT 1000
      `)
      .all(...params) as { tamano_bytes: number; cloud_synced: number }[];

    const totalBytes = rows.reduce((acc, r) => acc + (r.tamano_bytes || 0), 0);
    const respaldados = rows.filter((r) => r.cloud_synced === 1).length;

    res.json({
      resumen: {
        total_objetos: rows.length,
        total_bytes: totalBytes,
        respaldados,
        provider: getConfiguredCloudProvider(),
      },
      rows,
    });
  }
);

app.get(
  '/api/cloud/objetos/:id/descargar',
  requireAuth,
  requireRole('ADMIN', 'EMPLEADO'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID de objeto respaldado inválido.' });
      return;
    }

    const row = db.prepare('SELECT * FROM cloud_storage_objects WHERE id = ?').get(id) as
      | CloudStorageObjectRow
      | undefined;

    if (!row || row.categoria === 'USUARIOS_CREDENCIALES') {
      res.status(404).json({ error: 'Objeto respaldado no encontrado.' });
      return;
    }

    if (req.user?.rol !== 'ADMIN') {
      const isPublicInstitutionalReport =
        (row.categoria === 'REPORTE_PDF' || row.categoria === 'REPORTE_EXCEL') &&
        row.entidad_tipo !== 'IMPRESIONES_LOTE';
      if (
        row.categoria === 'IMPRESIONES_EXCEL' ||
        row.entidad_tipo === 'IMPRESIONES_LOTE' ||
        (!isPublicInstitutionalReport && row.usuario_id !== req.user?.id)
      ) {
        res.status(403).json({ error: 'No tienes permisos para acceder a este respaldo.' });
        return;
      }
    }

    try {
      const buffer = await readCloudObjectBufferWithFallback(row);
      const safeName = (row.nombre_archivo || 'respaldo').replace(/[^a-zA-Z0-9._-]/g, '_');
      const inline = req.query.inline === '1' && row.mime_type === 'application/pdf';

      res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(buffer);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'No se pudo recuperar el objeto desde el almacenamiento.',
      });
    }
  }
);

app.post(
  '/api/cloud/respaldo-completo',
  requireAuth,
  requireRole('ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const obj = await createFullSystemCloudBackup(
        req.user?.id ?? null,
        req.user?.nombre_completo ?? 'Administrador'
      );
      res.status(201).json({ object: obj });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo generar el respaldo integral en la nube.',
      });
    }
  }
);

// ==================== REPORTES DE IMPRESIONES ROUTES ====================

const MAX_IMPRESIONES_EXCEL_BYTES = 10 * 1024 * 1024; // 10 MB

function getImpresionesExcelMime(ext: string): string {
  if (ext === '.csv') return 'text/csv; charset=utf-8';
  if (ext === '.xls') return 'application/vnd.ms-excel';
  return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

app.post(
  '/api/reportes/impresiones/importar',
  requireAuth,
  requireRole('ADMIN'),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const filename = typeof body.filename === 'string' ? path.basename(body.filename.trim()) : '';
    const base64Raw = typeof body.base64 === 'string' ? body.base64 : '';

    const ext = path.extname(filename).toLowerCase();
    if (!filename || !['.xlsx', '.xls', '.csv'].includes(ext)) {
      res.status(400).json({ error: 'Selecciona un archivo Excel válido (.xlsx, .xls o .csv).' });
      return;
    }

    const buffer = decodeSafeBase64Payload(base64Raw);
    if (buffer.length === 0 || buffer.length > MAX_IMPRESIONES_EXCEL_BYTES) {
      res.status(400).json({ error: 'El archivo Excel está vacío o supera el límite permitido de 10 MB.' });
      return;
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const duplicateLote = db
      .prepare('SELECT id, archivo_nombre, creado_en FROM impresiones_lotes WHERE sha256 = ? LIMIT 1')
      .get(sha256) as { id: number; archivo_nombre: string; creado_en: string } | undefined;

    if (duplicateLote) {
      res.status(409).json({
        error: `Este archivo Excel ya fue subido y se encuentra guardado permanentemente como "${duplicateLote.archivo_nombre}" (Lote #${duplicateLote.id}, ${duplicateLote.creado_en}).`,
      });
      return;
    }

    try {
      const parsed = parseImpresionesExcel(buffer);
      const safeFilename = filename.slice(0, 180);
      const stamp = Date.now();

      const loteId = withTransaction(() => {
        const loteInfo = db
          .prepare(
            `INSERT INTO impresiones_lotes (
               archivo_nombre, subido_por, total_filas, total_paginas, filas_vinculadas,
               sha256, tamano_bytes
             )
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            safeFilename,
            req.user!.id,
            parsed.rows.length,
            parsed.totalPaginas,
            parsed.filasVinculadas,
            sha256,
            buffer.byteLength
          );

        const newLoteId = Number(loteInfo.lastInsertRowid);
        const insertReg = db.prepare(`
          INSERT INTO impresiones_registros (
            lote_id, usuario_id, usuario_reporte, cedula_reporte, correo_reporte,
            impresora, documento, paginas, copias, fecha
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const r of parsed.rows) {
          insertReg.run(
            newLoteId,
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

        return newLoteId;
      });

      const archivedObj = await archiveObjectToCloud({
        objectKey: `impresiones/lote_${loteId}_${stamp}_${safeFilename}`,
        buffer,
        categoria: 'IMPRESIONES_EXCEL',
        entidadTipo: 'IMPRESIONES_LOTE',
        entidadId: loteId,
        nombreArchivo: safeFilename,
        mimeType: getImpresionesExcelMime(ext),
        usuarioId: req.user!.id,
        usuarioNombre: req.user!.nombre_completo,
        metadata: {
          loteId,
          totalFilas: parsed.rows.length,
          totalPaginas: parsed.totalPaginas,
          filasVinculadas: parsed.filasVinculadas,
        },
      });

      db.prepare(
        `UPDATE impresiones_lotes
         SET cloud_object_id = ?, object_key = ?, sha256 = ?, tamano_bytes = ?
         WHERE id = ?`
      ).run(archivedObj.id, archivedObj.object_key, sha256, buffer.byteLength, loteId);

      await persistOperationAndBackup(req.user!.id, req.user!.nombre_completo);
      res.status(201).json({
        lote_id: loteId,
        archivo_nombre: safeFilename,
        total_filas: parsed.rows.length,
        total_paginas: parsed.totalPaginas,
        filas_vinculadas: parsed.filasVinculadas,
        filas_sin_vincular: parsed.rows.length - parsed.filasVinculadas,
        impresoras_detectadas: parsed.impresorasDetectadas,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'No se pudo procesar el archivo Excel de impresiones.',
      });
    }
  }
);

app.get('/api/reportes/impresiones', requireAuth, requireRole('ADMIN'), (req: Request, res: Response) => {
  relinkImpresionesRegistrosToUsers();

  const impresora = typeof req.query.impresora === 'string' ? req.query.impresora.trim() : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : '';
  const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : '';
  const loteIdRaw = typeof req.query.lote_id === 'string' ? Number(req.query.lote_id.trim()) : 0;
  const loteId = Number.isInteger(loteIdRaw) && loteIdRaw > 0 ? loteIdRaw : 0;

  const printerMenuConditions: string[] = [];
  const printerMenuParams: (string | number)[] = [];
  if (loteId > 0) {
    printerMenuConditions.push('r.lote_id = ?');
    printerMenuParams.push(loteId);
  }
  if (q) {
    printerMenuConditions.push(
      `(r.impresora LIKE ? OR r.usuario_reporte LIKE ? OR r.cedula_reporte LIKE ? OR r.correo_reporte LIKE ? OR COALESCE(u.nombre_completo, '') LIKE ? OR COALESCE(u.username, '') LIKE ? OR COALESCE(l.archivo_nombre, '') LIKE ?)`
    );
    const like = `%${q}%`;
    printerMenuParams.push(like, like, like, like, like, like, like);
  }
  if (desde) {
    printerMenuConditions.push("r.fecha != '' AND r.fecha >= ?");
    printerMenuParams.push(desde);
  }
  if (hasta) {
    printerMenuConditions.push("r.fecha != '' AND r.fecha <= ?");
    printerMenuParams.push(hasta);
  }
  const printerMenuWhere =
    printerMenuConditions.length > 0 ? `WHERE ${printerMenuConditions.join(' AND ')}` : '';

  const impresoras = db
    .prepare(`
      SELECT
        r.impresora AS nombre,
        COUNT(*) AS total_trabajos,
        COALESCE(SUM(r.paginas), 0) AS total_paginas
      FROM impresiones_registros r
      LEFT JOIN usuarios u ON u.id = r.usuario_id
      LEFT JOIN impresiones_lotes l ON l.id = r.lote_id
      ${printerMenuWhere}
      GROUP BY r.impresora
      ORDER BY total_paginas DESC, r.impresora ASC
    `)
    .all(...printerMenuParams) as { nombre: string; total_trabajos: number; total_paginas: number }[];

  const conditions = [...printerMenuConditions];
  const params = [...printerMenuParams];
  if (impresora && impresora !== 'TODAS') {
    conditions.push('r.impresora = ?');
    params.push(impresora);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(`
      SELECT
        r.id,
        r.lote_id,
        r.usuario_id,
        r.usuario_reporte,
        r.cedula_reporte,
        r.correo_reporte,
        r.impresora,
        r.documento,
        r.paginas,
        r.copias,
        r.fecha,
        r.creado_en,
        COALESCE(l.archivo_nombre, '') AS archivo_nombre,
        COALESCE(u.nombre_completo, '') AS sistema_usuario_nombre,
        COALESCE(u.username, '') AS sistema_username,
        COALESCE(u.unidad, '') AS sistema_unidad
      FROM impresiones_registros r
      LEFT JOIN usuarios u ON u.id = r.usuario_id
      LEFT JOIN impresiones_lotes l ON l.id = r.lote_id
      ${whereClause}
      ORDER BY r.fecha DESC, r.id DESC
    `)
    .all(...params) as {
    id: number;
    usuario_id: number | null;
    usuario_reporte: string;
    impresora: string;
    paginas: number;
  }[];

  const lotes = db
    .prepare(`
      SELECT l.*, COALESCE(u.nombre_completo, 'Administrador') AS subido_por_nombre
      FROM impresiones_lotes l
      LEFT JOIN usuarios u ON u.id = l.subido_por
      ORDER BY l.id DESC
    `)
    .all();

  const allPrintersCount = (
    db.prepare('SELECT COUNT(DISTINCT impresora) AS total FROM impresiones_registros').get() as { total: number }
  ).total;

  const uniqueUsers = new Set(rows.map((r) => (r.usuario_id ? `uid:${r.usuario_id}` : `raw:${r.usuario_reporte}`)));
  const totalPaginas = rows.reduce((acc, r) => acc + r.paginas, 0);
  const filasVinculadas = rows.filter((r) => r.usuario_id !== null).length;

  res.json({
    resumen: {
      total_trabajos: rows.length,
      total_paginas: totalPaginas,
      total_impresoras: allPrintersCount,
      usuarios_unicos: uniqueUsers.size,
      filas_vinculadas: filasVinculadas,
      total_archivos: lotes.length,
    },
    ultimo_lote: lotes[0] ?? null,
    lotes,
    impresoras,
    rows,
  });
});

app.get(
  '/api/reportes/impresiones/lotes/:id/descargar',
  requireAuth,
  requireRole('ADMIN'),
  async (req: Request, res: Response) => {
    const loteId = Number(req.params.id);
    if (!Number.isInteger(loteId) || loteId <= 0) {
      res.status(400).json({ error: 'ID de archivo Excel inválido.' });
      return;
    }

    const lote = db
      .prepare('SELECT * FROM impresiones_lotes WHERE id = ?')
      .get(loteId) as
      | {
          id: number;
          archivo_nombre: string;
          cloud_object_id: number | null;
          object_key: string;
          sha256: string;
        }
      | undefined;

    if (!lote) {
      res.status(404).json({ error: 'Archivo Excel no encontrado.' });
      return;
    }

    try {
      let buffer: Buffer | null = null;
      let mimeType = getImpresionesExcelMime(path.extname(lote.archivo_nombre).toLowerCase());

      if (lote.cloud_object_id) {
        const obj = db
          .prepare('SELECT * FROM cloud_storage_objects WHERE id = ?')
          .get(lote.cloud_object_id) as CloudStorageObjectRow | undefined;
        if (obj) {
          buffer = await readCloudObjectBufferWithFallback(obj);
          mimeType = obj.mime_type || mimeType;
        }
      }

      if (!buffer && lote.object_key) {
        const obj = db
          .prepare('SELECT * FROM cloud_storage_objects WHERE object_key = ?')
          .get(lote.object_key) as CloudStorageObjectRow | undefined;
        if (obj) {
          buffer = await readCloudObjectBufferWithFallback(obj);
          mimeType = obj.mime_type || mimeType;
        } else {
          const resolved = path.resolve(cloudVaultDir, lote.object_key);
          if (resolved.startsWith(cloudVaultDir + path.sep) && fs.existsSync(resolved)) {
            const raw = fs.readFileSync(resolved);
            if (lote.sha256) {
              const digest = crypto.createHash('sha256').update(raw).digest('hex');
              if (digest !== lote.sha256) {
                throw new Error('Error de integridad SHA-256 al recuperar el archivo Excel.');
              }
            }
            buffer = raw;
          }
        }
      }

      if (!buffer) {
        res.status(404).json({ error: 'El archivo Excel original no se encuentra disponible en la bóveda.' });
        return;
      }

      const safeName = (lote.archivo_nombre || `impresiones_lote_${lote.id}.xlsx`).replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(buffer);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'No se pudo descargar el archivo Excel.',
      });
    }
  }
);

app.delete('/api/reportes/impresiones', requireAuth, requireRole('ADMIN'), (_req: Request, res: Response) => {
  res.status(405).json({
    error: 'Los archivos Excel y registros de impresiones son permanentes e inmutables y no pueden eliminarse.',
  });
});

app.get('/api/reportes/mis-impresiones', requireAuth, requireRole('EMPLEADO', 'ADMIN'), (req: AuthenticatedRequest, res: Response) => {
  relinkImpresionesRegistrosToUsers();

  const impresora = typeof req.query.impresora === 'string' ? req.query.impresora.trim() : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : '';
  const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : '';
  const loteIdRaw = typeof req.query.lote_id === 'string' ? Number(req.query.lote_id.trim()) : 0;
  const loteId = Number.isInteger(loteIdRaw) && loteIdRaw > 0 ? loteIdRaw : 0;

  // Strictly bound every query to the authenticated account owner (req.user!.id)
  const ownerId = req.user!.id;

  const archivos = db
    .prepare(`
      SELECT
        l.id,
        l.archivo_nombre,
        l.creado_en,
        COUNT(r.id) AS mis_trabajos,
        COALESCE(SUM(r.paginas), 0) AS mis_paginas
      FROM impresiones_lotes l
      INNER JOIN impresiones_registros r ON r.lote_id = l.id AND r.usuario_id = ?
      GROUP BY l.id
      ORDER BY l.id DESC
    `)
    .all(ownerId) as {
    id: number;
    archivo_nombre: string;
    creado_en: string;
    mis_trabajos: number;
    mis_paginas: number;
  }[];

  const baseConditions: string[] = ['r.usuario_id = ?'];
  const baseParams: (string | number)[] = [ownerId];

  if (loteId > 0) {
    baseConditions.push('r.lote_id = ?');
    baseParams.push(loteId);
  }
  if (q) {
    baseConditions.push("(r.impresora LIKE ? OR r.documento LIKE ? OR COALESCE(l.archivo_nombre, '') LIKE ?)");
    const like = `%${q}%`;
    baseParams.push(like, like, like);
  }
  if (desde) {
    baseConditions.push("r.fecha != '' AND r.fecha >= ?");
    baseParams.push(desde);
  }
  if (hasta) {
    baseConditions.push("r.fecha != '' AND r.fecha <= ?");
    baseParams.push(hasta);
  }

  const baseWhere = `WHERE ${baseConditions.join(' AND ')}`;

  const impresoras = db
    .prepare(`
      SELECT
        r.impresora AS nombre,
        COUNT(*) AS total_trabajos,
        COALESCE(SUM(r.paginas), 0) AS total_paginas
      FROM impresiones_registros r
      LEFT JOIN impresiones_lotes l ON l.id = r.lote_id
      ${baseWhere}
      GROUP BY r.impresora
      ORDER BY total_paginas DESC, r.impresora ASC
    `)
    .all(...baseParams) as { nombre: string; total_trabajos: number; total_paginas: number }[];

  const rowConditions = [...baseConditions];
  const rowParams = [...baseParams];
  if (impresora && impresora !== 'TODAS') {
    rowConditions.push('r.impresora = ?');
    rowParams.push(impresora);
  }

  const rows = db
    .prepare(`
      SELECT
        r.id,
        r.lote_id,
        r.usuario_id,
        r.usuario_reporte,
        r.cedula_reporte,
        r.correo_reporte,
        r.impresora,
        r.documento,
        r.paginas,
        r.copias,
        r.fecha,
        r.creado_en,
        COALESCE(l.archivo_nombre, '') AS archivo_nombre
      FROM impresiones_registros r
      LEFT JOIN impresiones_lotes l ON l.id = r.lote_id
      WHERE ${rowConditions.join(' AND ')}
      ORDER BY r.fecha DESC, r.id DESC
    `)
    .all(...rowParams) as { id: number; paginas: number; impresora: string }[];

  const totalPaginas = rows.reduce((acc, r) => acc + r.paginas, 0);
  const distinctPrinters = new Set(rows.map((r) => r.impresora)).size;

  res.json({
    propietario: {
      id: req.user!.id,
      nombre_completo: req.user!.nombre_completo,
      username: req.user!.username,
      cedula: req.user!.cedula || '',
    },
    resumen: {
      total_trabajos: rows.length,
      total_paginas: totalPaginas,
      impresoras_usadas: distinctPrinters,
      total_archivos: archivos.length,
    },
    archivos,
    impresoras,
    rows,
  });
});

// ==================== SERVER STARTUP (VITE DEV / PROD) ====================

async function startServer() {
  restoreUsersFromCloudVault();
  restoreSystemFromCloudVaultIfNeeded();
  syncExistingRecordsToCloudVault();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Contraloría General del Estado — Servidor activo en http://localhost:${PORT}`);
  });

  const flushAndClose = async () => {
    try {
      await flushPendingCloudArchives(5000);
    } catch {
      // Ignore flush errors on shutdown
    }
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Ignore checkpoint errors on shutdown
    }
    server.close(() => process.exit(0));
  };

  process.once('SIGINT', () => {
    void flushAndClose();
  });
  process.once('SIGTERM', () => {
    void flushAndClose();
  });
}

startServer();
