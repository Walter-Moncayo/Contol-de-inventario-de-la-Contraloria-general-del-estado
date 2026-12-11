import {
  hashPassword,
  signClaimToken,
  signToken,
  validateStrongPassword,
  verifyClaimToken,
  verifyPassword,
  type AuthUser,
  type ClaimMode,
  type UserRole,
} from './auth.ts';
import { db, withTransaction } from './db.ts';

export interface IdentityCheckInput {
  cedula?: unknown;
  username?: unknown;
  email?: unknown;
  nombre_completo?: unknown;
}

export interface IdentityMatchResult {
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

interface UnifiedCandidate {
  uid: number | null;
  sid: number | null;
  nombre_completo: string;
  username: string;
  email: string;
  servidor_correo: string;
  cedula: string;
  cargo: string;
  unidad: string;
  rol: UserRole;
  activo: number;
  pendiente_activacion: number;
}

const NAME_STOP_WORDS = new Set(['de', 'del', 'la', 'las', 'los', 'y']);

export function normalizeCedulaDigits(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\D/g, '').trim();
}

export function normalizeUsername(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}

export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}

export function normalizeFullName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ñ/g, 'n')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getSignificantNameTokens(normalizedName: string): string[] {
  return normalizedName
    .split(' ')
    .filter((token) => token.length >= 2 && !NAME_STOP_WORDS.has(token));
}

export function namesCorroborate(inputRaw: string, recordRaw: string): boolean {
  const inputNorm = normalizeFullName(inputRaw);
  const recordNorm = normalizeFullName(recordRaw);
  if (!inputNorm || !recordNorm) return false;
  if (inputNorm === recordNorm) return true;

  const inputTokens = getSignificantNameTokens(inputNorm);
  const recordTokens = new Set(getSignificantNameTokens(recordNorm));
  if (inputTokens.length < 2 || recordTokens.size < 2) return false;

  const uniqueInputTokens = Array.from(new Set(inputTokens));
  let matched = 0;
  for (const token of uniqueInputTokens) {
    if (!recordTokens.has(token)) {
      return false;
    }
    matched += 1;
  }

  return matched >= 2;
}

export function maskEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  if (local.length <= 2) {
    return `${local[0]}***@${domain}`;
  }
  return `${local[0]}${'*'.repeat(Math.min(5, local.length - 2))}${local[local.length - 1]}@${domain}`;
}

export function maskUsername(username: string): string {
  const clean = username.trim();
  if (clean.length <= 3) return `${clean[0] ?? '*'}**`;
  if (/^\d{8,13}$/.test(clean)) {
    return `${clean.slice(0, 3)}****${clean.slice(-3)}`;
  }
  return `${clean.slice(0, 2)}***${clean.slice(-1)}`;
}

function loadUnifiedCandidates(): UnifiedCandidate[] {
  const userRows = db
    .prepare(
      `SELECT id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad, pendiente_activacion
       FROM usuarios`
    )
    .all() as {
    id: number;
    nombre_completo: string;
    username: string;
    email: string;
    rol: UserRole;
    activo: number;
    cedula: string;
    cargo: string;
    unidad: string;
    pendiente_activacion: number;
  }[];

  const servidorRows = db
    .prepare(
      `SELECT id, cedula, nombre_completo, cargo, unidad, correo, activo
       FROM servidores`
    )
    .all() as {
    id: number;
    cedula: string;
    nombre_completo: string;
    cargo: string;
    unidad: string;
    correo: string;
    activo: number;
  }[];

  const servidorByCedula = new Map<string, (typeof servidorRows)[number]>();
  for (const s of servidorRows) {
    servidorByCedula.set(normalizeCedulaDigits(s.cedula), s);
  }

  const candidates: UnifiedCandidate[] = [];
  const linkedServidorIds = new Set<number>();

  for (const u of userRows) {
    const cedDigits = normalizeCedulaDigits(u.cedula || u.username);
    const linkedServ = cedDigits ? servidorByCedula.get(cedDigits) : undefined;
    if (linkedServ) {
      linkedServidorIds.add(linkedServ.id);
    }
    candidates.push({
      uid: u.id,
      sid: linkedServ ? linkedServ.id : null,
      nombre_completo: u.nombre_completo,
      username: u.username,
      email: u.email,
      servidor_correo: linkedServ ? linkedServ.correo : '',
      cedula: u.cedula || (linkedServ ? linkedServ.cedula : ''),
      cargo: u.cargo || (linkedServ ? linkedServ.cargo : ''),
      unidad: u.unidad || (linkedServ ? linkedServ.unidad : ''),
      rol: u.rol,
      activo: u.activo,
      pendiente_activacion: u.pendiente_activacion ?? 0,
    });
  }

  for (const s of servidorRows) {
    if (linkedServidorIds.has(s.id)) continue;
    candidates.push({
      uid: null,
      sid: s.id,
      nombre_completo: s.nombre_completo,
      username: s.cedula,
      email: s.correo,
      servidor_correo: s.correo,
      cedula: s.cedula,
      cargo: s.cargo,
      unidad: s.unidad,
      rol: 'EMPLEADO',
      activo: s.activo,
      pendiente_activacion: 1,
    });
  }

  return candidates;
}

export function evaluateIdentityMatch(input: IdentityCheckInput): IdentityMatchResult {
  const cedulaDigits = normalizeCedulaDigits(input.cedula);
  const usernameNorm = normalizeUsername(input.username);
  const usernameDigits = normalizeCedulaDigits(input.username);
  const emailNorm = normalizeEmail(input.email);
  const nombreRaw = typeof input.nombre_completo === 'string' ? input.nombre_completo : '';

  // Quick exit if caller hasn't provided enough fields to corroborate >= 2 distinct attributes
  const hasCodeCandidate = cedulaDigits.length >= 8 || usernameNorm.length >= 3;
  const hasEmailCandidate = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm);
  const hasNameCandidate = getSignificantNameTokens(normalizeFullName(nombreRaw)).length >= 2;

  const providedDimensions =
    (hasCodeCandidate ? 1 : 0) + (hasEmailCandidate ? 1 : 0) + (hasNameCandidate ? 1 : 0);
  if (providedDimensions < 2) {
    return { matched: false };
  }

  const candidates = loadUnifiedCandidates();
  let bestMatch: { candidate: UnifiedCandidate; score: number } | null = null;

  for (const candidate of candidates) {
    const candCedulaDigits = normalizeCedulaDigits(candidate.cedula);
    const candUserNorm = normalizeUsername(candidate.username);
    const candEmailNorm = normalizeEmail(candidate.email);
    const candServEmailNorm = normalizeEmail(candidate.servidor_correo);

    const cedulaHit =
      (cedulaDigits.length >= 8 &&
        ((candCedulaDigits.length >= 8 && cedulaDigits === candCedulaDigits) ||
          candUserNorm === cedulaDigits)) ||
      (usernameDigits.length >= 8 &&
        candCedulaDigits.length >= 8 &&
        usernameDigits === candCedulaDigits);

    const usernameHit = usernameNorm.length >= 3 && candUserNorm === usernameNorm;
    const idCodeHit = cedulaHit || usernameHit;

    const emailHit =
      hasEmailCandidate &&
      ((candEmailNorm !== '' && candEmailNorm === emailNorm) ||
        (candServEmailNorm !== '' && candServEmailNorm === emailNorm));

    const nameHit = hasNameCandidate && namesCorroborate(nombreRaw, candidate.nombre_completo);

    const corroborationCount = (idCodeHit ? 1 : 0) + (emailHit ? 1 : 0) + (nameHit ? 1 : 0);
    if (corroborationCount < 2) {
      continue;
    }

    const score =
      (cedulaHit ? 4 : 0) + (usernameHit ? 2 : 0) + (emailHit ? 3 : 0) + (nameHit ? 2 : 0);
    if (!bestMatch || score > bestMatch.score) {
      bestMatch = { candidate, score };
    }
  }

  if (!bestMatch) {
    return { matched: false };
  }

  const match = bestMatch.candidate;
  let claimMode: ClaimMode;
  if (match.activo !== 1) {
    claimMode = 'DISABLED';
  } else if (match.rol === 'ADMIN') {
    claimMode = 'BLOCKED_ADMIN';
  } else if (match.pendiente_activacion === 1 || match.uid === null) {
    claimMode = 'ACTIVATE_PENDING';
  } else {
    claimMode = 'VERIFY_CURRENT';
  }

  const claimToken = signClaimToken({
    uid: match.uid,
    sid: match.sid,
    mode: claimMode,
  });

  return {
    matched: true,
    claim_token: claimToken,
    claim_mode: claimMode,
    account: {
      display_name: match.nombre_completo,
      username_hint: maskUsername(match.username),
      email_masked: maskEmail(match.email || match.servidor_correo),
      rol: match.rol,
      activo: match.activo,
      pendiente_activacion: match.pendiente_activacion,
      requires_current_password: claimMode === 'VERIFY_CURRENT',
      unidad: match.unidad,
      cargo: match.cargo,
    },
  };
}

export function hasUncorroboratedConflict(input: {
  username: string;
  email: string;
  cedula: string;
}): boolean {
  const cedulaDigits = normalizeCedulaDigits(input.cedula);
  const existingUser = db
    .prepare(
      `SELECT id FROM usuarios
       WHERE username = ? OR email = ? OR (? != '' AND cedula = ?)`
    )
    .get(input.username, input.email, cedulaDigits, cedulaDigits);
  if (existingUser) return true;

  if (cedulaDigits) {
    const existingServ = db
      .prepare('SELECT id FROM servidores WHERE cedula = ? OR LOWER(correo) = ?')
      .get(cedulaDigits, input.email);
    if (existingServ) return true;
  } else {
    const existingServ = db
      .prepare('SELECT id FROM servidores WHERE LOWER(correo) = ?')
      .get(input.email);
    if (existingServ) return true;
  }
  return false;
}

export function recordAuthAudit(params: {
  usuario_id?: number | null;
  servidor_id?: number | null;
  accion: string;
  detalle: string;
  estado: 'EXITO' | 'BLOQUEADO' | 'FALLIDO';
  ip_origen: string;
}): void {
  db.prepare(
    `INSERT INTO auth_auditoria (usuario_id, servidor_id, accion, detalle, estado, ip_origen)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    params.usuario_id ?? null,
    params.servidor_id ?? null,
    params.accion,
    params.detalle.slice(0, 300),
    params.estado,
    params.ip_origen.slice(0, 64)
  );
}

type AuditParams = Parameters<typeof recordAuthAudit>[0];

export class ClaimError extends Error {
  status: number;
  audit?: AuditParams;
  constructor(message: string, status: number, audit?: AuditParams) {
    super(message);
    this.status = status;
    this.audit = audit;
  }
}

export function claimOrUpdateAccountPassword(params: {
  claimToken: string;
  newPassword: string;
  currentPassword?: string;
  ipOrigen: string;
}): { token: string; user: AuthUser } {
  const verified = verifyClaimToken(params.claimToken);
  if (!verified) {
    recordAuthAudit({
      accion: 'INTENTO_TOKEN_INVALIDO',
      detalle: 'Token de verificación expirado o inválido en actualización de contraseña.',
      estado: 'FALLIDO',
      ip_origen: params.ipOrigen,
    });
    throw new ClaimError(
      'La verificación de tu cuenta expiró o no es válida. Vuelve a comprobar tus datos.',
      401
    );
  }

  const strength = validateStrongPassword(params.newPassword);
  if (!strength.valid) {
    throw new ClaimError(
      strength.error || 'La nueva contraseña no cumple los requisitos de seguridad.',
      400
    );
  }

  let user: AuthUser;
  try {
    user = withTransaction(() => {
      let targetUser:
        | (AuthUser & { password_hash: string; pendiente_activacion: number })
        | undefined;

      if (verified.uid !== null) {
        targetUser = db
          .prepare(
            `SELECT id, nombre_completo, username, email, password_hash, rol, activo, cedula, cargo, unidad, pendiente_activacion, password_actualizada_en
             FROM usuarios WHERE id = ?`
          )
          .get(verified.uid) as
          | (AuthUser & { password_hash: string; pendiente_activacion: number })
          | undefined;
      } else if (verified.sid !== null) {
        const serv = db
          .prepare(
            'SELECT id, cedula, nombre_completo, cargo, unidad, correo, activo FROM servidores WHERE id = ?'
          )
          .get(verified.sid) as
          | {
              id: number;
              cedula: string;
              nombre_completo: string;
              cargo: string;
              unidad: string;
              correo: string;
              activo: number;
            }
          | undefined;

        if (!serv) {
          throw new ClaimError('El registro de servidor ya no se encuentra disponible.', 404);
        }
        if (serv.activo !== 1) {
          throw new ClaimError(
            'Esta cuenta de servidor está desactivada. Contacta al Administrador.',
            403,
            {
              servidor_id: serv.id,
              accion: 'INTENTO_CUENTA_DESACTIVADA',
              detalle: `Intento de activación sobre servidor desactivado (${serv.cedula}).`,
              estado: 'BLOQUEADO',
              ip_origen: params.ipOrigen,
            }
          );
        }

        const existingByCedula = db
          .prepare(
            `SELECT id, nombre_completo, username, email, password_hash, rol, activo, cedula, cargo, unidad, pendiente_activacion, password_actualizada_en
             FROM usuarios WHERE cedula = ? OR username = ?`
          )
          .get(serv.cedula, serv.cedula) as
          | (AuthUser & { password_hash: string; pendiente_activacion: number })
          | undefined;

        if (existingByCedula) {
          targetUser = existingByCedula;
        } else {
          const hash = hashPassword(params.newPassword);
          const inserted = db
            .prepare(
              `INSERT INTO usuarios (nombre_completo, username, email, password_hash, rol, activo, cedula, cargo, unidad, pendiente_activacion, password_actualizada_en)
               VALUES (?, ?, ?, ?, 'EMPLEADO', 1, ?, ?, ?, 0, datetime('now', 'localtime'))`
            )
            .run(
              serv.nombre_completo,
              serv.cedula,
              serv.correo.toLowerCase(),
              hash,
              serv.cedula,
              serv.cargo,
              serv.unidad
            );

          const created = db
            .prepare(
              `SELECT id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad, pendiente_activacion, password_actualizada_en
               FROM usuarios WHERE id = ?`
            )
            .get(Number(inserted.lastInsertRowid)) as unknown as AuthUser;

          recordAuthAudit({
            usuario_id: created.id,
            servidor_id: serv.id,
            accion: 'CONTRASENA_ACTUALIZADA_ACTIVACION',
            detalle: `Cuenta creada y activada desde padrón de Servidores (${serv.cedula}, rol ${created.rol}).`,
            estado: 'EXITO',
            ip_origen: params.ipOrigen,
          });

          return created;
        }
      }

      if (!targetUser) {
        throw new ClaimError('No se encontró la cuenta asociada.', 404);
      }

      if (targetUser.activo !== 1) {
        throw new ClaimError('Tu cuenta está desactivada. Contacta al Administrador.', 403, {
          usuario_id: targetUser.id,
          servidor_id: verified.sid,
          accion: 'INTENTO_CUENTA_DESACTIVADA',
          detalle: `Intento de actualización de clave sobre cuenta desactivada (${targetUser.username}).`,
          estado: 'BLOQUEADO',
          ip_origen: params.ipOrigen,
        });
      }

      if (targetUser.rol === 'ADMIN' || verified.mode === 'BLOCKED_ADMIN') {
        throw new ClaimError(
          'Las cuentas de Administrador no pueden restablecer su contraseña desde el portal público. Inicia sesión o coordina con soporte administrativo.',
          403,
          {
            usuario_id: targetUser.id,
            servidor_id: verified.sid,
            accion: 'INTENTO_BLOQUEADO_ADMIN',
            detalle: `Bloqueado intento público de restablecimiento de clave para administrador (${targetUser.username}).`,
            estado: 'BLOQUEADO',
            ip_origen: params.ipOrigen,
          }
        );
      }

      const requiresCurrent = targetUser.pendiente_activacion !== 1;
      if (requiresCurrent) {
        const currentPwd = typeof params.currentPassword === 'string' ? params.currentPassword : '';
        if (!currentPwd) {
          throw new ClaimError(
            'Esta cuenta ya se encuentra activa. Ingresa tu contraseña actual para definir una nueva o inicia sesión.',
            400
          );
        }
        if (!verifyPassword(currentPwd, targetUser.password_hash)) {
          throw new ClaimError('La contraseña actual ingresada es incorrecta.', 401, {
            usuario_id: targetUser.id,
            servidor_id: verified.sid,
            accion: 'INTENTO_FALLIDO_ACTUALIZACION',
            detalle: `Contraseña actual incorrecta al actualizar clave de ${targetUser.username}.`,
            estado: 'FALLIDO',
            ip_origen: params.ipOrigen,
          });
        }
      }

      const newHash = hashPassword(params.newPassword);
      db.prepare(
        `UPDATE usuarios
         SET password_hash = ?,
             pendiente_activacion = 0,
             password_actualizada_en = datetime('now', 'localtime')
         WHERE id = ?`
      ).run(newHash, targetUser.id);

      const updatedUser = db
        .prepare(
          `SELECT id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad, pendiente_activacion, password_actualizada_en
           FROM usuarios WHERE id = ?`
        )
        .get(targetUser.id) as unknown as AuthUser;

      recordAuthAudit({
        usuario_id: updatedUser.id,
        servidor_id: verified.sid,
        accion: requiresCurrent ? 'CONTRASENA_ACTUALIZADA_USUARIO' : 'CONTRASENA_ACTUALIZADA_ACTIVACION',
        detalle: requiresCurrent
          ? `Usuario ${updatedUser.username} (${updatedUser.rol}) actualizó su contraseña desde el portal.`
          : `Servidor ${updatedUser.username} (${updatedUser.rol}) activó su acceso y definió contraseña inicial.`,
        estado: 'EXITO',
        ip_origen: params.ipOrigen,
      });

      return updatedUser;
    });
  } catch (err) {
    if (err instanceof ClaimError && err.audit) {
      recordAuthAudit(err.audit);
    }
    throw err;
  }

  const token = signToken(user);
  return { token, user };
}
