import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';

export type UserRole = 'ADMIN' | 'EMPLEADO';

export interface AuthUser {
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
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const CLAIM_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function validateStrongPassword(password: string): { valid: boolean; error?: string } {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return { valid: false, error: 'La contraseña debe tener entre 8 y 128 caracteres.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, error: 'La contraseña debe incluir al menos una letra mayúscula.' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, error: 'La contraseña debe incluir al menos una letra minúscula.' };
  }
  if (!/\d/.test(password)) {
    return { valid: false, error: 'La contraseña debe incluir al menos un número.' };
  }
  return { valid: true };
}

interface TokenPayload {
  uid: number;
  rol: UserRole;
  exp: number;
}

export type ClaimMode = 'ACTIVATE_PENDING' | 'VERIFY_CURRENT' | 'BLOCKED_ADMIN' | 'DISABLED';

export interface ClaimTokenPayload {
  purpose: 'ACCOUNT_CLAIM';
  uid: number | null;
  sid: number | null;
  mode: ClaimMode;
  exp: number;
}

export function signToken(user: AuthUser): string {
  const payload: TokenPayload = {
    uid: user.id,
    rol: user.rol,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed || typeof parsed.uid !== 'number' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function signClaimToken(input: {
  uid: number | null;
  sid: number | null;
  mode: ClaimMode;
}): string {
  const payload: ClaimTokenPayload = {
    purpose: 'ACCOUNT_CLAIM',
    uid: input.uid,
    sid: input.sid,
    mode: input.mode,
    exp: Date.now() + CLAIM_TOKEN_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`claim:${encodedPayload}`)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifyClaimToken(token: string): ClaimTokenPayload | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`claim:${encodedPayload}`)
    .digest('base64url');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as ClaimTokenPayload;
    if (
      !parsed ||
      parsed.purpose !== 'ACCOUNT_CLAIM' ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    if (parsed.uid !== null && typeof parsed.uid !== 'number') return null;
    if (parsed.sid !== null && typeof parsed.sid !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

const rateLimitStore = new Map<string, number[]>();

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

export function checkRateLimit(
  bucket: string,
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const compositeKey = `${bucket}:${key}`;
  const existing = rateLimitStore.get(compositeKey) ?? [];
  const validTimestamps = existing.filter((ts) => now - ts < windowMs);

  if (validTimestamps.length >= maxRequests) {
    const oldest = validTimestamps[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateLimitStore.set(compositeKey, validTimestamps);
    return { allowed: false, retryAfterSec };
  }

  validTimestamps.push(now);
  rateLimitStore.set(compositeKey, validTimestamps);

  // Opportunistic cleanup to keep memory bounded
  if (rateLimitStore.size > 2000) {
    for (const [k, list] of rateLimitStore.entries()) {
      const fresh = list.filter((ts) => now - ts < windowMs);
      if (fresh.length === 0) {
        rateLimitStore.delete(k);
      } else {
        rateLimitStore.set(k, fresh);
      }
    }
  }

  return { allowed: true, retryAfterSec: 0 };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sesión no autenticada. Inicia sesión para continuar.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'La sesión expiró o no es válida. Vuelve a iniciar sesión.' });
    return;
  }

  const user = db
    .prepare(
      `SELECT
         id, nombre_completo, username, email, rol, activo, cedula, cargo, unidad,
         pendiente_activacion, password_actualizada_en, must_change_password,
         CASE WHEN firma_p12_ruta != '' THEN 1 ELSE 0 END AS tiene_firma_p12,
         firma_p12_nombre, firma_p12_actualizada_en
       FROM usuarios
       WHERE id = ?`
    )
    .get(payload.uid) as AuthUser | undefined;

  if (!user || user.activo !== 1) {
    res.status(401).json({ error: 'Usuario deshabilitado o inexistente.' });
    return;
  }

  const allowedWhileTemp =
    req.path === '/api/auth/change-password' || req.path === '/api/auth/me';
  if (user.must_change_password === 1 && !allowedWhileTemp) {
    res.status(403).json({
      error: 'Debes cambiar tu contraseña temporal antes de acceder al sistema.',
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    return;
  }

  req.user = user;
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'No autenticado.' });
      return;
    }
    if (!roles.includes(req.user.rol)) {
      res.status(403).json({
        error: 'Acceso restringido. Tu rol no tiene permisos para realizar esta acción.',
      });
      return;
    }
    next();
  };
}
