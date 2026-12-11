import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import forge from 'node-forge';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFInvalidObject,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib';
import { pdflibAddPlaceholder } from '@signpdf/placeholder-pdf-lib';
import { DEFAULT_BYTE_RANGE_PLACEHOLDER, Signer, SUBFILTER_ADOBE_PKCS7_DETACHED } from '@signpdf/utils';
import QRCode from 'qrcode';

const qrCodeLib = (QRCode as unknown as { default?: typeof QRCode }).default ?? QRCode;

// Note: pdflibAddPlaceholder allocates signatureLength characters inside <...>, where 2 hex chars = 1 DER byte.
// 65536 hex chars = 32,768 bytes DER capacity (plus dynamic expansion up to 262,144 hex chars / 128 KB if needed).
const SIGNATURE_PLACEHOLDER_HEX_CHARS = 65536;
const MAX_SIGNATURE_PLACEHOLDER_HEX_CHARS = 262144;

export interface CertificateMetadata {
  titular: string;
  emisor: string;
  serie: string;
  validaDesde: string;
  validaHasta: string;
  huellaCertSha256: string;
  firmadoEn: string;
  algoritmo?: string;
}

export interface SignPdfResult {
  signedPdfBuffer: Buffer;
  pdfSha256: string;
  metadata: CertificateMetadata;
}

export interface VerifiedPdfSignatureItem {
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
  signingTime?: string;
}

export interface VerifySignedPdfResult {
  hasSignature: boolean;
  integrityOk: boolean;
  coversEntireDocument: boolean;
  digestMatches: boolean;
  cryptographicSignatureValid: boolean;
  pdfSha256: string;
  titular: string;
  emisor: string;
  serie: string;
  validaHasta: string;
  signatureCount?: number;
  signatures?: VerifiedPdfSignatureItem[];
  error?: string;
}

export interface P12StructureCheckResult {
  validStructure: boolean;
  hasMac: boolean;
}

interface ExtractedSigningMaterial {
  kind: 'RSA' | 'ECDSA';
  forgeKey: forge.pki.rsa.PrivateKey | null;
  forgeLeafCert: forge.pki.Certificate | null;
  forgeCaCerts: forge.pki.Certificate[];
  privateKeyPem: string;
  leafCertPem: string;
  caCertsPem: string[];
  titular: string;
  emisor: string;
  serie: string;
  validaDesde: Date;
  validaHasta: Date;
  huellaCertSha256: string;
  algoritmo: string;
}

/**
 * Decodes forge Latin-1 binary strings that actually hold UTF-8 text (e.g. Spanish accents in CN/O).
 */
function decodeUtf8IfMojibake(raw: string): string {
  if (!raw) return '';
  let normalized = raw.trim();
  // Decode Node X509Certificate escaped hex bytes (e.g. \xC3\x91 -> Ñ)
  if (/\\x[0-9a-fA-F]{2}/.test(normalized)) {
    try {
      const bytes: number[] = [];
      let i = 0;
      while (i < normalized.length) {
        if (
          normalized[i] === '\\' &&
          normalized[i + 1] === 'x' &&
          /^[0-9a-fA-F]{2}$/.test(normalized.slice(i + 2, i + 4))
        ) {
          bytes.push(parseInt(normalized.slice(i + 2, i + 4), 16));
          i += 4;
        } else {
          const chBuf = Buffer.from(normalized[i], 'utf8');
          for (const b of chBuf) bytes.push(b);
          i++;
        }
      }
      const decodedHex = Buffer.from(bytes).toString('utf8').trim();
      if (decodedHex && !decodedHex.includes('\uFFFD')) {
        normalized = decodedHex;
      }
    } catch {
      // Keep original string
    }
  }
  if (!/[\x80-\xFF]/.test(normalized)) return normalized;
  try {
    const decoded = Buffer.from(normalized, 'latin1').toString('utf8');
    if (decoded && !decoded.includes('\uFFFD')) {
      return decoded.trim();
    }
  } catch {
    // Keep original string
  }
  return normalized;
}

const AUTHORITY_NAME_REGEX =
  /banco\s+central|ecibce|entidad\s+de\s+certificaci|autoridad\s+certificadora|security\s+data|uanataca|anf\s+ac|consejo\s+de\s+la\s+judicatura|subdirecci[oó]n\s+de\s+certificaci|ac\s+banco/i;

function isAuthorityName(value: string): boolean {
  const clean = value.trim();
  if (!clean) return false;
  return AUTHORITY_NAME_REGEX.test(clean);
}

export function sanitizeSignerHolderName(raw: string, fallback = ''): string {
  const clean = decodeUtf8IfMojibake(raw || '');
  if (clean && !isAuthorityName(clean)) {
    return clean;
  }
  const cleanFallback = decodeUtf8IfMojibake(fallback || '');
  return cleanFallback && !isAuthorityName(cleanFallback) ? cleanFallback : '';
}

function getAttrValue(attributes: forge.pki.CertificateField[], keyOrOid: string): string {
  for (const a of attributes) {
    if (a.shortName === keyOrOid || a.name === keyOrOid || a.type === keyOrOid) {
      if (typeof a.value === 'string' && a.value.trim()) {
        return decodeUtf8IfMojibake(a.value);
      }
    }
  }
  return '';
}

function getAllAttrValues(attributes: forge.pki.CertificateField[], keysOrOids: string[]): string[] {
  const out: string[] = [];
  for (const a of attributes) {
    if (
      (a.shortName && keysOrOids.includes(a.shortName)) ||
      (a.name && keysOrOids.includes(a.name)) ||
      (a.type && keysOrOids.includes(a.type))
    ) {
      if (typeof a.value === 'string' && a.value.trim()) {
        out.push(decodeUtf8IfMojibake(a.value));
      }
    }
  }
  return out;
}

function extractDnField(dn: string, keys: string[]): string {
  const lines = dn.split(/\r?\n/);
  for (const line of lines) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      if (keys.includes(k)) {
        const val = decodeUtf8IfMojibake(line.slice(idx + 1).trim());
        if (val) return val;
      }
    }
  }
  return '';
}

function extractHolderNameFromForgeCert(cert: forge.pki.Certificate, fallback: string): string {
  const attrs = cert.subject?.attributes ?? [];
  const cnValues = getAllAttrValues(attrs, ['CN', 'commonName', '2.5.4.3']);
  for (const cn of cnValues) {
    if (cn && !isAuthorityName(cn)) {
      return cn;
    }
  }
  const givenName = getAttrValue(attrs, 'GN') || getAttrValue(attrs, 'givenName') || getAttrValue(attrs, '2.5.4.42');
  const surname = getAttrValue(attrs, 'SN') || getAttrValue(attrs, 'surname') || getAttrValue(attrs, '2.5.4.4');
  const fullFromParts = [givenName, surname].filter(Boolean).join(' ').trim();
  if (fullFromParts && !isAuthorityName(fullFromParts)) {
    return fullFromParts;
  }
  return sanitizeSignerHolderName('', fallback);
}

function extractHolderNameFromX509(x509: crypto.X509Certificate, fallback: string): string {
  const cn = extractDnField(x509.subject, ['CN', 'commonName']);
  if (cn && !isAuthorityName(cn)) {
    return cn;
  }
  const givenName = extractDnField(x509.subject, ['GN', 'givenName']);
  const surname = extractDnField(x509.subject, ['SN', 'surname']);
  const fullFromParts = [givenName, surname].filter(Boolean).join(' ').trim();
  if (fullFromParts && !isAuthorityName(fullFromParts)) {
    return fullFromParts;
  }
  try {
    const forgeCert = forge.pki.certificateFromPem(x509.toString());
    const fromForge = extractHolderNameFromForgeCert(forgeCert, '');
    if (fromForge) return fromForge;
  } catch {
    // Ignore forge fallback parse failure
  }
  return sanitizeSignerHolderName('', fallback);
}

function formatReadableEcDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function normalizeAsciiForPdfLib(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ñ/g, 'n')
    .replace(/Ñ/g, 'N')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeForWinAnsi(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class P12SigningError extends Error {
  code: string;
  statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function looksLikeNonPkcs12Format(bytes: Buffer): boolean {
  if (bytes.length < 4) return false;
  const asciiStart = bytes.subarray(0, 64).toString('utf8').trimStart();
  if (
    asciiStart.startsWith('%PDF-') ||
    asciiStart.startsWith('-----BEGIN ') ||
    asciiStart.startsWith('{') ||
    asciiStart.startsWith('<')
  ) {
    return true;
  }
  // ZIP / XLSX / DOCX (PK\x03\x04)
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return true;
  }
  // PNG (\x89PNG)
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return true;
  }
  // JPEG (\xFF\xD8\xFF)
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  return false;
}

function encodeDerLength(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  const octets: number[] = [];
  let tmp = len;
  while (tmp > 0) {
    octets.unshift(tmp & 0xff);
    tmp >>= 8;
  }
  return Buffer.from([0x80 | octets.length, ...octets]);
}

function parseBerNodeToDer(buf: Buffer, offset: number): { der: Buffer; nextOffset: number } {
  if (offset >= buf.length) {
    throw new Error('Unexpected end of BER data');
  }

  let cursor = offset;
  const firstTagByte = buf[cursor++];
  const tagBytes: number[] = [firstTagByte];
  const isConstructed = (firstTagByte & 0x20) !== 0;

  if ((firstTagByte & 0x1f) === 0x1f) {
    while (cursor < buf.length) {
      const b = buf[cursor++];
      tagBytes.push(b);
      if ((b & 0x80) === 0) break;
    }
  }

  if (cursor >= buf.length) {
    throw new Error('Truncated BER length');
  }

  const lenByte = buf[cursor++];
  if (lenByte === 0x80) {
    // Indefinite length: read child TLVs until EOC (0x00 0x00)
    if (!isConstructed) {
      throw new Error('Indefinite length on primitive BER node');
    }
    const children: Buffer[] = [];
    while (cursor + 1 < buf.length) {
      if (buf[cursor] === 0x00 && buf[cursor + 1] === 0x00) {
        cursor += 2;
        const inner = Buffer.concat(children);
        return {
          der: Buffer.concat([Buffer.from(tagBytes), encodeDerLength(inner.length), inner]),
          nextOffset: cursor,
        };
      }
      const child = parseBerNodeToDer(buf, cursor);
      children.push(child.der);
      cursor = child.nextOffset;
    }
    throw new Error('Missing BER EOC marker');
  }

  let contentLen = 0;
  if ((lenByte & 0x80) === 0) {
    contentLen = lenByte;
  } else {
    const count = lenByte & 0x7f;
    if (count === 0 || count > 4 || cursor + count > buf.length) {
      throw new Error('Invalid BER length octets');
    }
    for (let i = 0; i < count; i++) {
      contentLen = (contentLen << 8) | buf[cursor++];
    }
  }

  if (cursor + contentLen > buf.length) {
    throw new Error('BER content exceeds buffer');
  }

  if (!isConstructed) {
    const body = buf.subarray(cursor, cursor + contentLen);
    return {
      der: Buffer.concat([Buffer.from(tagBytes), encodeDerLength(body.length), body]),
      nextOffset: cursor + contentLen,
    };
  }

  const end = cursor + contentLen;
  const children: Buffer[] = [];
  let childCursor = cursor;
  while (childCursor < end) {
    const child = parseBerNodeToDer(buf, childCursor);
    children.push(child.der);
    childCursor = child.nextOffset;
  }
  const inner = Buffer.concat(children);
  return {
    der: Buffer.concat([Buffer.from(tagBytes), encodeDerLength(inner.length), inner]),
    nextOffset: end,
  };
}

/**
 * Converts BER (including indefinite-length 0x80 encodings used by Java/FirmaEC/BouncyCastle)
 * to strict definite-length DER so node-forge parses all standard PKCS#12 containers cleanly.
 */
function normalizeBerToDerIfNeeded(p12Bytes: Buffer): Buffer {
  try {
    return parseBerNodeToDer(p12Bytes, 0).der;
  } catch {
    return p12Bytes;
  }
}

/**
 * Validates the outer ASN.1 / PKCS#12 PFX structure without decrypting or requiring the password.
 */
export function validateP12Structure(p12Bytes: Buffer): P12StructureCheckResult {
  if (!Buffer.isBuffer(p12Bytes) || p12Bytes.length < 24) {
    throw new P12SigningError(
      'CORRUPTED_P12',
      'Archivo P12 dañado o con estructura incorrecta.'
    );
  }

  if (looksLikeNonPkcs12Format(p12Bytes)) {
    throw new P12SigningError(
      'UNSUPPORTED_FILE',
      'Archivo no compatible. Selecciona un certificado digital PKCS#12 válido (.p12 o .pfx).'
    );
  }

  if (p12Bytes[0] !== 0x30) {
    throw new P12SigningError(
      'CORRUPTED_P12',
      'Archivo P12 dañado o con estructura incorrecta.'
    );
  }

  const normalized = normalizeBerToDerIfNeeded(p12Bytes);

  try {
    const p12Der = forge.util.createBuffer(normalized.toString('binary'));
    const asn1 = forge.asn1.fromDer(p12Der, false);
    if (
      !asn1 ||
      asn1.tagClass !== forge.asn1.Class.UNIVERSAL ||
      asn1.type !== forge.asn1.Type.SEQUENCE ||
      !asn1.constructed ||
      !Array.isArray(asn1.value) ||
      asn1.value.length < 2
    ) {
      throw new P12SigningError(
        'CORRUPTED_P12',
        'Archivo P12 dañado o con estructura incorrecta.'
      );
    }

    const versionNode = asn1.value[0];
    const authSafeNode = asn1.value[1];
    if (
      !versionNode ||
      versionNode.type !== forge.asn1.Type.INTEGER ||
      typeof versionNode.value !== 'string' ||
      versionNode.value.charCodeAt(0) !== 3 ||
      !authSafeNode ||
      authSafeNode.type !== forge.asn1.Type.SEQUENCE ||
      !Array.isArray(authSafeNode.value) ||
      authSafeNode.value.length < 1 ||
      authSafeNode.value[0]?.type !== forge.asn1.Type.OID
    ) {
      throw new P12SigningError(
        'CORRUPTED_P12',
        'Archivo P12 dañado o con estructura incorrecta.'
      );
    }

    const authSafeOid =
      typeof authSafeNode.value[0].value === 'string'
        ? forge.asn1.derToOid(authSafeNode.value[0].value)
        : '';
    if (authSafeOid !== forge.pki.oids.data && authSafeOid !== forge.pki.oids.signedData) {
      throw new P12SigningError(
        'CORRUPTED_P12',
        'Archivo P12 dañado o con estructura incorrecta.'
      );
    }

    return {
      validStructure: true,
      hasMac: asn1.value.length >= 3,
    };
  } catch (err) {
    if (err instanceof P12SigningError) throw err;
    throw new P12SigningError(
      'CORRUPTED_P12',
      'Archivo P12 dañado o con estructura incorrecta.'
    );
  }
}

function parseSubjectCnOrOrg(x509: crypto.X509Certificate, fallback: string): {
  titular: string;
  emisor: string;
} {
  const titular = extractHolderNameFromX509(x509, fallback) || fallback;
  const issuerCn = extractDnField(x509.issuer, ['CN', 'commonName']);
  const issuerOrg = extractDnField(x509.issuer, ['O', 'organizationName']);
  const rawEmisor = [issuerCn, issuerOrg].filter(Boolean).join(' · ');
  const emisor = rawEmisor && !isAuthorityName(rawEmisor) ? rawEmisor : 'Certificado Digital Autorizado';

  return { titular, emisor };
}

function scoreCertificateUsability(certPem: string): {
  canSign: boolean;
  isCa: boolean;
  inValidityWindow: boolean;
  hasDigitalSigUsage: boolean;
  notBefore: Date;
  notAfter: Date;
  reasonIfBlocked?: string;
} {
  const x509 = new crypto.X509Certificate(certPem);
  const now = new Date();
  const notBefore = new Date(x509.validFrom);
  const notAfter = new Date(x509.validTo);
  const inValidityWindow = now >= notBefore && now <= notAfter;

  let isCa = x509.ca;
  let hasKeyUsageExt = false;
  let hasDigitalSigUsage = true;

  try {
    const forgeCert = forge.pki.certificateFromPem(certPem);
    const bc = forgeCert.getExtension('basicConstraints') as { cA?: boolean } | undefined;
    if (bc && typeof bc.cA === 'boolean') {
      isCa = bc.cA;
    }
    const ku = forgeCert.getExtension('keyUsage') as
      | { digitalSignature?: boolean; nonRepudiation?: boolean }
      | undefined;
    if (ku) {
      hasKeyUsageExt = true;
      hasDigitalSigUsage = Boolean(ku.digitalSignature || ku.nonRepudiation);
    }
  } catch {
    isCa = x509.ca;
  }

  if (now < notBefore) {
    return {
      canSign: false,
      isCa,
      inValidityWindow: false,
      hasDigitalSigUsage,
      notBefore,
      notAfter,
      reasonIfBlocked: `Certificado vencido o no válido para el uso requerido (vigente a partir del ${notBefore
        .toISOString()
        .slice(0, 10)}).`,
    };
  }
  if (now > notAfter) {
    return {
      canSign: false,
      isCa,
      inValidityWindow: false,
      hasDigitalSigUsage,
      notBefore,
      notAfter,
      reasonIfBlocked: `Certificado vencido o no válido para el uso requerido (expiró el ${notAfter
        .toISOString()
        .slice(0, 10)}).`,
    };
  }
  if (isCa) {
    return {
      canSign: false,
      isCa: true,
      inValidityWindow,
      hasDigitalSigUsage: false,
      notBefore,
      notAfter,
      reasonIfBlocked:
        'Certificado vencido o no válido para el uso requerido (pertenece a una Autoridad Certificadora, no a un firmante final).',
    };
  }
  if (hasKeyUsageExt && !hasDigitalSigUsage) {
    return {
      canSign: false,
      isCa: false,
      inValidityWindow,
      hasDigitalSigUsage: false,
      notBefore,
      notAfter,
      reasonIfBlocked:
        'Certificado vencido o no válido para el uso requerido (no está habilitado para firma digital).',
    };
  }

  return {
    canSign: true,
    isCa,
    inValidityWindow,
    hasDigitalSigUsage,
    notBefore,
    notAfter,
  };
}

function selectBestPairFromPems(
  keyPems: string[],
  certPems: string[],
  signerFallbackName: string
): ExtractedSigningMaterial {
  if (keyPems.length === 0) {
    throw new P12SigningError(
      'NO_PRIVATE_KEY',
      'Certificado sin clave privada disponible para firmar.'
    );
  }
  if (certPems.length === 0) {
    throw new P12SigningError(
      'CORRUPTED_P12',
      'El archivo PKCS#12 no contiene ningún certificado X.509 válido.'
    );
  }

  interface CandidatePair {
    keyPem: string;
    certPem: string;
    keyObj: crypto.KeyObject;
    x509: crypto.X509Certificate;
    usability: ReturnType<typeof scoreCertificateUsability>;
    score: number;
  }

  const pairs: CandidatePair[] = [];
  for (const keyPem of keyPems) {
    let keyObj: crypto.KeyObject;
    try {
      keyObj = crypto.createPrivateKey(keyPem);
    } catch {
      continue;
    }
    for (const certPem of certPems) {
      let x509: crypto.X509Certificate;
      try {
        x509 = new crypto.X509Certificate(certPem);
      } catch {
        continue;
      }
      if (x509.checkPrivateKey(keyObj)) {
        const usability = scoreCertificateUsability(certPem);
        let score = 0;
        if (!usability.isCa) score += 10;
        if (usability.inValidityWindow) score += 5;
        if (usability.hasDigitalSigUsage) score += 4;
        if (keyObj.asymmetricKeyType === 'rsa') score += 1;
        pairs.push({ keyPem, certPem, keyObj, x509, usability, score });
      }
    }
  }

  if (pairs.length === 0) {
    throw new P12SigningError(
      'KEY_CERT_MISMATCH',
      'Certificado sin clave privada disponible o la clave privada no corresponde al certificado.'
    );
  }

  pairs.sort((a, b) => b.score - a.score);
  const chosen = pairs[0];

  if (!chosen.usability.canSign) {
    throw new P12SigningError(
      'CERT_INVALID_USAGE',
      chosen.usability.reasonIfBlocked ||
        'Certificado vencido o no válido para el uso requerido.'
    );
  }

  const keyType = chosen.keyObj.asymmetricKeyType;
  if (keyType !== 'rsa' && keyType !== 'ec') {
    throw new P12SigningError(
      'UNSUPPORTED_FILE',
      'Archivo no compatible. El algoritmo criptográfico de la clave no es compatible para firma PDF.'
    );
  }

  const caCertsPem = certPems.filter((pem) => pem !== chosen.certPem);
  const { titular, emisor } = parseSubjectCnOrOrg(chosen.x509, signerFallbackName);
  const serie = (chosen.x509.serialNumber || '').toUpperCase();
  const huellaCertSha256 = crypto
    .createHash('sha256')
    .update(chosen.x509.raw)
    .digest('hex');

  let forgeKey: forge.pki.rsa.PrivateKey | null = null;
  let forgeLeafCert: forge.pki.Certificate | null = null;
  const forgeCaCerts: forge.pki.Certificate[] = [];

  if (keyType === 'rsa') {
    try {
      // Export canonical PKCS#1 / PKCS#8 PEM via Node crypto in case input was PKCS#8 with exotic parameters
      const canonicalKeyPem = chosen.keyObj.export({ type: 'pkcs1', format: 'pem' }).toString();
      forgeKey = forge.pki.privateKeyFromPem(canonicalKeyPem) as forge.pki.rsa.PrivateKey;
      forgeLeafCert = forge.pki.certificateFromPem(chosen.certPem);
      for (const caPem of caCertsPem) {
        try {
          forgeCaCerts.push(forge.pki.certificateFromPem(caPem));
        } catch {
          // Skip CA certificates with extensions/curves unsupported by forge
        }
      }
    } catch {
      forgeKey = null;
      forgeLeafCert = null;
    }
  }

  return {
    kind: keyType === 'rsa' && forgeKey && forgeLeafCert ? 'RSA' : 'ECDSA',
    forgeKey,
    forgeLeafCert,
    forgeCaCerts,
    privateKeyPem: chosen.keyObj.export({ type: 'pkcs8', format: 'pem' }).toString(),
    leafCertPem: chosen.certPem,
    caCertsPem,
    titular,
    emisor,
    serie,
    validaDesde: chosen.usability.notBefore,
    validaHasta: chosen.usability.notAfter,
    huellaCertSha256,
    algoritmo: keyType === 'rsa' ? 'RSA-SHA256' : 'ECDSA-SHA256',
  };
}

function runOpenSslPkcs12(p12Bytes: Buffer, password: string, useLegacyFlag: boolean) {
  const args = ['pkcs12', '-nodes', '-passin', 'env:OSSL_P12_PASS'];
  if (useLegacyFlag) args.push('-legacy');
  return spawnSync('openssl', args, {
    input: p12Bytes,
    env: { ...process.env, OSSL_P12_PASS: password },
    maxBuffer: 12 * 1024 * 1024,
  });
}

function extractUsingOpenSslFallback(
  p12Bytes: Buffer,
  password: string,
  signerFallbackName: string
): ExtractedSigningMaterial {
  let res = runOpenSslPkcs12(p12Bytes, password, false);
  let stdoutStr = res.stdout ? res.stdout.toString('utf8') : '';
  let stderrLower = (res.stderr ? res.stderr.toString('utf8') : '').toLowerCase();

  if (res.status !== 0 && (stderrLower.includes('unsupported') || stderrLower.includes('digital envelope'))) {
    const legacyRes = runOpenSslPkcs12(p12Bytes, password, true);
    if (legacyRes.status === 0) {
      res = legacyRes;
      stdoutStr = res.stdout ? res.stdout.toString('utf8') : '';
      stderrLower = '';
    }
  }

  if (res.status !== 0) {
    if (
      stderrLower.includes('mac verify error') ||
      stderrLower.includes('invalid password') ||
      stderrLower.includes('bad decrypt')
    ) {
      throw new P12SigningError(
        'INVALID_P12_PASSWORD',
        'Contraseña incorrecta. Verifica la clave de tu certificado digital e inténtalo nuevamente.'
      );
    }
    if (stderrLower.includes('unsupported')) {
      throw new P12SigningError(
        'UNSUPPORTED_FILE',
        'Archivo no compatible. El algoritmo de cifrado del certificado PKCS#12 no es compatible.'
      );
    }
    throw new P12SigningError(
      'CORRUPTED_P12',
      'Archivo P12 dañado o con estructura incorrecta.'
    );
  }

  const certMatches = stdoutStr.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  const keyMatches =
    stdoutStr.match(
      /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC )?PRIVATE KEY-----/g
    ) ?? [];

  try {
    return selectBestPairFromPems(keyMatches, certMatches, signerFallbackName);
  } finally {
    if (res.stdout) res.stdout.fill(0);
  }
}

function tryForgePkcs12Decode(derBytes: Buffer, password: string): { keyPems: string[]; certPems: string[] } {
  const p12Der = forge.util.createBuffer(derBytes.toString('binary'));
  const p12Asn1 = forge.asn1.fromDer(p12Der, false);
  const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, password);

  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  const shroudedKeyBags =
    p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? [];
  const plainKeyBags = p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? [];
  const allKeyBags = [...shroudedKeyBags, ...plainKeyBags];

  const keyPems: string[] = [];
  for (const bag of allKeyBags) {
    if (bag.key) {
      keyPems.push(forge.pki.privateKeyToPem(bag.key));
    } else if (bag.asn1) {
      const der = Buffer.from(forge.asn1.toDer(bag.asn1).getBytes(), 'binary');
      const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n');
      keyPems.push(`-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`);
    }
  }

  const certPems: string[] = [];
  for (const bag of certBags) {
    if (bag.cert) {
      certPems.push(forge.pki.certificateToPem(bag.cert));
    } else if (bag.asn1) {
      const der = Buffer.from(forge.asn1.toDer(bag.asn1).getBytes(), 'binary');
      const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n');
      certPems.push(`-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----`);
    }
  }

  return { keyPems, certPems };
}

function extractSigningMaterialFromP12(
  p12Bytes: Buffer,
  password: string,
  signerFallbackName: string
): ExtractedSigningMaterial {
  validateP12Structure(p12Bytes);
  const normalizedDer = normalizeBerToDerIfNeeded(p12Bytes);

  let forgeError: unknown = null;
  try {
    const { keyPems, certPems } = tryForgePkcs12Decode(normalizedDer, password);
    if (keyPems.length > 0 || certPems.length > 0) {
      return selectBestPairFromPems(keyPems, certPems, signerFallbackName);
    }
  } catch (err) {
    if (err instanceof P12SigningError) {
      throw err;
    }
    forgeError = err;
  }

  const forgeMsg = forgeError instanceof Error ? forgeError.message.toLowerCase() : '';
  const isClearForgePasswordError =
    forgeMsg.includes('mac could not be verified') ||
    forgeMsg.includes('unable to decrypt pkcs#8') ||
    forgeMsg.includes('failed to decrypt pkcs#12');

  if (isClearForgePasswordError) {
    try {
      return extractUsingOpenSslFallback(p12Bytes, password, signerFallbackName);
    } catch (osslErr) {
      if (osslErr instanceof P12SigningError && osslErr.code === 'UNSUPPORTED_FILE') {
        throw new P12SigningError(
          'INVALID_P12_PASSWORD',
          'Contraseña incorrecta. Verifica la clave de tu certificado digital e inténtalo nuevamente.'
        );
      }
      throw osslErr;
    }
  }

  return extractUsingOpenSslFallback(p12Bytes, password, signerFallbackName);
}

/**
 * Verifies a PKCS#12 (.p12/.pfx) certificate and password without signing a PDF or persisting secrets.
 */
export function inspectP12Certificate(params: {
  p12Bytes: Buffer;
  password: string;
  signerFallbackName: string;
}): CertificateMetadata {
  const material = extractSigningMaterialFromP12(
    params.p12Bytes,
    params.password,
    params.signerFallbackName
  );
  try {
    return {
      titular: material.titular,
      emisor: material.emisor,
      serie: material.serie,
      validaDesde: material.validaDesde.toISOString(),
      validaHasta: material.validaHasta.toISOString(),
      huellaCertSha256: material.huellaCertSha256,
      firmadoEn: new Date().toISOString(),
      algoritmo: material.algoritmo,
    };
  } finally {
    material.privateKeyPem = '';
    material.forgeKey = null;
  }
}

class RobustPkcs7Signer extends Signer {
  private material: ExtractedSigningMaterial;

  constructor(material: ExtractedSigningMaterial) {
    super();
    this.material = material;
  }

  private signWithOpenSslCms(pdfBuffer: Buffer): Buffer {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-sign-'));
    try {
      fs.chmodSync(tmpDir, 0o700);
      const certPath = path.join(tmpDir, 'signer.pem');
      const keyPath = path.join(tmpDir, 'key.pem');
      const chainPath = path.join(tmpDir, 'chain.pem');

      fs.writeFileSync(certPath, this.material.leafCertPem, { mode: 0o600 });
      fs.writeFileSync(keyPath, this.material.privateKeyPem, { mode: 0o600 });

      const baseArgs = [
        'cms',
        '-sign',
        '-binary',
        '-md',
        'sha256',
        '-signer',
        certPath,
        '-inkey',
        keyPath,
        '-outform',
        'DER',
      ];

      let cms: ReturnType<typeof spawnSync>;
      if (this.material.caCertsPem.length > 0) {
        fs.writeFileSync(chainPath, this.material.caCertsPem.join('\n'), { mode: 0o600 });
        cms = spawnSync('openssl', [...baseArgs, '-certfile', chainPath], {
          input: pdfBuffer,
          maxBuffer: 12 * 1024 * 1024,
        });
        if (cms.status !== 0 || !cms.stdout || cms.stdout.length === 0) {
          // Retry with only leaf cert if an extra CA certificate in the .p12 causes OpenSSL chain rejection
          cms = spawnSync('openssl', baseArgs, {
            input: pdfBuffer,
            maxBuffer: 12 * 1024 * 1024,
          });
        }
      } else {
        cms = spawnSync('openssl', baseArgs, {
          input: pdfBuffer,
          maxBuffer: 12 * 1024 * 1024,
        });
      }

      if (cms.status !== 0 || !cms.stdout || cms.stdout.length === 0) {
        const stderrMsg = cms.stderr ? cms.stderr.toString('utf8').trim() : '';
        console.error('[pdfSigner] OpenSSL cms -sign failed:', stderrMsg || `exit ${cms.status}`);
        throw new P12SigningError(
          'CERTIFICATE_PROCESSING_ERROR',
          'Error al procesar el certificado digital durante la firma criptográfica del PDF.'
        );
      }

      return Buffer.from(cms.stdout);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  async sign(pdfBuffer: Buffer, signingTime?: Date): Promise<Buffer> {
    if (this.material.kind === 'RSA' && this.material.forgeKey && this.material.forgeLeafCert) {
      try {
        const p7 = forge.pkcs7.createSignedData();
        p7.content = forge.util.createBuffer(pdfBuffer.toString('binary'));

        p7.addCertificate(this.material.forgeLeafCert);
        for (const caCert of this.material.forgeCaCerts) {
          p7.addCertificate(caCert);
        }

        p7.addSigner({
          key: this.material.forgeKey,
          certificate: this.material.forgeLeafCert,
          digestAlgorithm: forge.pki.oids.sha256,
          authenticatedAttributes: [
            {
              type: forge.pki.oids.contentType,
              value: forge.pki.oids.data,
            },
            {
              type: forge.pki.oids.signingTime,
              value: (signingTime ?? new Date()) as unknown as string,
            },
            {
              type: forge.pki.oids.messageDigest,
            },
          ],
        });

        p7.sign({ detached: true });
        return Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), 'binary');
      } catch {
        // Fallback to OpenSSL CMS if node-forge fails on specific certificate extensions/chains
        return this.signWithOpenSslCms(pdfBuffer);
      }
    }

    return this.signWithOpenSslCms(pdfBuffer);
  }
}

async function stampDetachedPkcs7IntoPlaceholderPdf(
  pdfWithPlaceholderInput: Buffer,
  signer: RobustPkcs7Signer,
  signingTime: Date
): Promise<{ ok: true; signedPdfBuffer: Buffer } | { ok: false; neededHexLen: number }> {
  let trimmedEnd = pdfWithPlaceholderInput.length;
  while (
    trimmedEnd > 0 &&
    (pdfWithPlaceholderInput[trimmedEnd - 1] === 0x0a || pdfWithPlaceholderInput[trimmedEnd - 1] === 0x0d)
  ) {
    trimmedEnd--;
  }
  const pdf = Buffer.from(pdfWithPlaceholderInput.subarray(0, trimmedEnd));
  const ascii = pdf.toString('latin1');

  const placeholderRegex = /\/ByteRange\s*\[\s*0\s+\/\*{10}\s+\/\*{10}\s+\/\*{10}\s*\]/g;
  const brMatches = [...ascii.matchAll(placeholderRegex)];
  if (brMatches.length === 0) {
    throw new P12SigningError(
      'INVALID_PDF',
      'No se encontró el marcador ByteRange para estampar la firma criptográfica en el PDF.'
    );
  }

  // Always target the newest appended placeholder ByteRange
  const brMatch = brMatches[brMatches.length - 1];
  const byteRangePos = brMatch.index ?? -1;
  const byteRangePlaceholder = brMatch[0];
  if (byteRangePos < 0) {
    throw new P12SigningError('INVALID_PDF', 'Posición ByteRange inválida en el PDF.');
  }
  const byteRangeEnd = byteRangePos + byteRangePlaceholder.length;

  const afterBr = ascii.slice(byteRangeEnd);
  const contentsMatch = afterBr.match(/\/Contents\s*</);
  if (!contentsMatch || contentsMatch.index === undefined) {
    throw new P12SigningError(
      'INVALID_PDF',
      'No se encontró el campo /Contents para incrustar la firma criptográfica.'
    );
  }

  const placeholderPos = byteRangeEnd + contentsMatch.index + contentsMatch[0].length - 1;
  const placeholderEnd = pdf.indexOf(0x3e, placeholderPos + 1); // '>'
  if (placeholderEnd <= placeholderPos) {
    throw new P12SigningError('INVALID_PDF', 'El marcador /Contents del PDF está incompleto.');
  }

  const placeholderLengthWithBrackets = placeholderEnd + 1 - placeholderPos;
  const placeholderHexLen = placeholderLengthWithBrackets - 2;
  if (placeholderHexLen <= 0 || placeholderHexLen % 2 !== 0) {
    throw new P12SigningError('INVALID_PDF', 'Longitud de marcador /Contents inválida en el PDF.');
  }

  const byteRange = [0, placeholderPos, placeholderEnd + 1, pdf.length - (placeholderEnd + 1)];
  const actualByteRangeRaw = `/ByteRange [${byteRange.join(' ')}]`;
  if (actualByteRangeRaw.length > byteRangePlaceholder.length) {
    throw new P12SigningError(
      'INVALID_PDF',
      'El tamaño del documento excede el espacio reservado para el marcador ByteRange.'
    );
  }
  const actualByteRange =
    actualByteRangeRaw + ' '.repeat(byteRangePlaceholder.length - actualByteRangeRaw.length);

  Buffer.from(actualByteRange, 'latin1').copy(pdf, byteRangePos);

  const bytesToSign = Buffer.concat([
    pdf.subarray(0, byteRange[1]),
    pdf.subarray(byteRange[2], byteRange[2] + byteRange[3]),
  ]);

  const rawDer = await signer.sign(bytesToSign, signingTime);
  if (rawDer.length * 2 > placeholderHexLen) {
    const needed = rawDer.length * 2 + 8192;
    return { ok: false, neededHexLen: needed % 2 === 0 ? needed : needed + 1 };
  }

  const hexSig = rawDer.toString('hex').padEnd(placeholderHexLen, '0');
  const signedPdfBuffer = Buffer.concat([
    pdf.subarray(0, byteRange[1]),
    Buffer.from(`<${hexSig}>`, 'latin1'),
    pdf.subarray(byteRange[2]),
  ]);

  return { ok: true, signedPdfBuffer };
}

export async function inspectAndSignPdfWithP12(params: {
  pdfBytes: Buffer;
  p12Bytes: Buffer;
  password: string;
  signerFallbackName: string;
  reason: string;
  location: string;
  contactInfo: string;
}): Promise<SignPdfResult> {
  const { pdfBytes, p12Bytes, password, signerFallbackName, reason, location, contactInfo } = params;

  if (pdfBytes.length < 100 || !pdfBytes.subarray(0, 5).toString('ascii').startsWith('%PDF-')) {
    throw new P12SigningError('INVALID_PDF', 'El documento PDF generado no es válido.');
  }

  const material = extractSigningMaterialFromP12(p12Bytes, password, signerFallbackName);
  const now = new Date();
  const signer = new RobustPkcs7Signer(material);

  const buildPlaceholderPdf = async (placeholderHexLen: number): Promise<Buffer> => {
    const pdfDoc = await PDFDocument.load(pdfBytes);
    const pages = pdfDoc.getPages();
    const targetPage = pages[pages.length - 1];
    if (!targetPage) {
      throw new P12SigningError('INVALID_PDF', 'El PDF de solicitud no contiene páginas.');
    }

    const courierBold = await pdfDoc.embedFont(StandardFonts.CourierBold);
    const courier = await pdfDoc.embedFont(StandardFonts.Courier);

    // Draw FirmaEC-style cryptographic QR signature stamp inside RECIBÍ CONFORME on the final page
    // Coordinates aligned with Formulario N° 05023 in src/lib/exportSolicitudPdf.ts (A4 595.28 x 841.89 pt, y from bottom)
    const boxX = 288;
    const boxY = 173;
    const boxW = 274;
    const boxH = 60;

    const qrPayload = buildSignatureQrPayload({
      titular: material.titular,
      emisor: material.emisor,
      serie: material.serie,
      fechaStr: formatReadableEcDate(now),
      reason,
      huellaCertSha256: material.huellaCertSha256,
    });

    // Opaque borderless white background erasing the draft placeholder text/border cleanly
    targetPage.drawRectangle({
      x: boxX - 0.8,
      y: boxY - 0.5,
      width: boxW + 1.6,
      height: boxH + 1.0,
      color: rgb(1, 1, 1),
    });

    const lineY = boxY + 10;
    targetPage.drawLine({
      start: { x: boxX + 4, y: lineY },
      end: { x: boxX + boxW - 4, y: lineY },
      thickness: 0.65,
      color: rgb(0.1, 0.1, 0.1),
    });

    const qrX = boxX + 14;
    const qrY = boxY + 5;
    const qrSize = 48;

    // White quiet-zone cutout behind QR so horizontal line stops cleanly around the QR
    targetPage.drawRectangle({
      x: qrX - 1.8,
      y: qrY - 1.5,
      width: qrSize + 3.6,
      height: qrSize + 3.0,
      color: rgb(1, 1, 1),
    });

    const qrRuns = computeMergedQrRuns(qrPayload, qrX, qrY, qrSize);
    for (const run of qrRuns) {
      targetPage.drawRectangle({
        x: run.x,
        y: run.y,
        width: run.w,
        height: run.h,
        color: rgb(0, 0, 0),
      });
    }

    const textX = qrX + qrSize + 5;
    const availableTextW = boxX + boxW - textX - 6;
    const titularLines = wrapUppercaseSignerName(material.titular, 20);
    const longestLineLen = Math.max(...titularLines.map((l) => l.length), 1);
    const nameFontSize = Number(
      Math.max(5.8, Math.min(titularLines.length > 1 ? 8.8 : 9.0, availableTextW / (longestLineLen * 0.6))).toFixed(2)
    );

    if (titularLines.length > 1) {
      targetPage.drawText('Firmado electrónicamente por:', {
        x: textX,
        y: boxY + 40.5,
        size: 5.5,
        font: courier,
        color: rgb(0.12, 0.14, 0.18),
      });
      targetPage.drawText(titularLines[0], {
        x: textX,
        y: boxY + 30.5,
        size: nameFontSize,
        font: courierBold,
        color: rgb(0, 0, 0),
      });
      targetPage.drawText(titularLines[1], {
        x: textX,
        y: boxY + 20.8,
        size: nameFontSize,
        font: courierBold,
        color: rgb(0, 0, 0),
      });
    } else {
      targetPage.drawText('Firmado electrónicamente por:', {
        x: textX,
        y: boxY + 34.5,
        size: 5.6,
        font: courier,
        color: rgb(0.12, 0.14, 0.18),
      });
      targetPage.drawText(titularLines[0], {
        x: textX,
        y: boxY + 23.0,
        size: nameFontSize,
        font: courierBold,
        color: rgb(0, 0, 0),
      });
    }

    targetPage.drawText('Validar únicamente con FirmaEC', {
      x: textX,
      y: lineY + 2.3,
      size: 5.3,
      font: courier,
      color: rgb(0.15, 0.17, 0.21),
    });

    pdflibAddPlaceholder({
      pdfDoc,
      pdfPage: targetPage,
      reason: normalizeAsciiForPdfLib(reason),
      contactInfo: normalizeAsciiForPdfLib(contactInfo),
      name: normalizeAsciiForPdfLib(material.titular),
      location: normalizeAsciiForPdfLib(location),
      signingTime: now,
      signatureLength: placeholderHexLen,
      widgetRect: [boxX, boxY, boxX + boxW, boxY + boxH],
      appName: 'Contraloria General del Estado - Inventarios',
    });

    const saved = await pdfDoc.save({ useObjectStreams: false });
    return Buffer.from(saved);
  };

  let signedPdfBuffer: Buffer | null = null;
  try {
    let placeholderHexLen = SIGNATURE_PLACEHOLDER_HEX_CHARS;
    for (let attempt = 0; attempt < 2; attempt++) {
      const pdfWithPlaceholder = await buildPlaceholderPdf(placeholderHexLen);
      const stamped = await stampDetachedPkcs7IntoPlaceholderPdf(pdfWithPlaceholder, signer, now);
      if (stamped.ok) {
        signedPdfBuffer = stamped.signedPdfBuffer;
        break;
      }
      if (stamped.neededHexLen > MAX_SIGNATURE_PLACEHOLDER_HEX_CHARS) {
        throw new P12SigningError(
          'CERTIFICATE_PROCESSING_ERROR',
          'La cadena de certificados del archivo .p12 supera el tamaño máximo soportado para firma PDF.'
        );
      }
      placeholderHexLen = stamped.neededHexLen;
    }

    if (!signedPdfBuffer) {
      throw new P12SigningError(
        'CERTIFICATE_PROCESSING_ERROR',
        'Error al procesar el certificado digital al estampar la firma criptográfica.'
      );
    }
  } catch (err) {
    if (err instanceof P12SigningError) throw err;
    console.error('[pdfSigner] Error inesperado al estampar firma criptográfica:', err);
    throw new P12SigningError(
      'CERTIFICATE_PROCESSING_ERROR',
      'Error al procesar el certificado digital al estampar la firma criptográfica.'
    );
  } finally {
    material.privateKeyPem = '';
    material.forgeKey = null;
  }

  const pdfSha256 = crypto.createHash('sha256').update(signedPdfBuffer).digest('hex');

  return {
    signedPdfBuffer,
    pdfSha256,
    metadata: {
      titular: material.titular,
      emisor: material.emisor,
      serie: material.serie,
      validaDesde: material.validaDesde.toISOString(),
      validaHasta: material.validaHasta.toISOString(),
      huellaCertSha256: material.huellaCertSha256,
      firmadoEn: now.toISOString(),
      algoritmo: material.algoritmo,
    },
  };
}

function encodeWinAnsiPdfLiteral(text: string): string {
  const clean = sanitizeForWinAnsi(text);
  let out = '';
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const code = clean.charCodeAt(i);
    if (ch === '\\') {
      out += '\\\\';
    } else if (ch === '(') {
      out += '\\(';
    } else if (ch === ')') {
      out += '\\)';
    } else if (code >= 0x80 && code <= 0xff) {
      out += `\\${code.toString(8).padStart(3, '0')}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function serializePdfObjectBytes(obj: {
  sizeInBytes(): number;
  copyBytesInto(buffer: Uint8Array, offset: number): number;
}): Buffer {
  const arr = new Uint8Array(obj.sizeInBytes());
  obj.copyBytesInto(arr, 0);
  return Buffer.from(arr);
}

function buildSignatureQrPayload(params: {
  titular: string;
  emisor: string;
  serie: string;
  fechaStr: string;
  reason: string;
  huellaCertSha256: string;
}): string {
  return [
    `FIRMADO POR: ${normalizeAsciiForPdfLib(params.titular).toUpperCase()}`,
    `RAZON: ${normalizeAsciiForPdfLib(params.reason)}`,
    `SERIE: ${normalizeAsciiForPdfLib(params.serie)}`,
    `FECHA: ${params.fechaStr}`,
    `HUELLA: ${params.huellaCertSha256.slice(0, 24).toUpperCase()}`,
    'Validar unicamente con FirmaEC',
  ].join('\n');
}

function wrapUppercaseSignerName(rawName: string, preferredMaxCharsPerLine: number): string[] {
  const clean = sanitizeForWinAnsi(rawName).toUpperCase();
  if (!clean) return ['FIRMANTE VERIFICADO'];
  if (clean.length <= preferredMaxCharsPerLine) return [clean];

  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length <= 1) {
    return [clean];
  }

  // Keep full name intact across 2 balanced lines; expand line threshold only if total length needs it
  const effectiveMax = Math.max(preferredMaxCharsPerLine, Math.ceil(clean.length / 2) + 3);
  const lines: string[] = ['', ''];

  let idx = 0;
  for (let wIdx = 0; wIdx < words.length; wIdx++) {
    const word = words[wIdx];
    if (idx === 0) {
      if (!lines[0]) {
        lines[0] = word;
      } else if (lines[0].length + 1 + word.length <= effectiveMax) {
        lines[0] = `${lines[0]} ${word}`;
      } else {
        idx = 1;
        lines[1] = word;
      }
    } else {
      lines[1] = lines[1] ? `${lines[1]} ${word}` : word;
    }
  }

  return lines.filter(Boolean);
}

function computeMergedQrRuns(
  payload: string,
  qrX: number,
  qrY: number,
  qrSize: number
): Array<{ x: number; y: number; w: number; h: number }> {
  const qr = qrCodeLib.create(payload, { errorCorrectionLevel: 'M' });
  const count = qr.modules.size;
  const mod = qrSize / count;
  const topY = qrY + qrSize;
  const runs: Array<{ x: number; y: number; w: number; h: number }> = [];

  for (let r = 0; r < count; r++) {
    let c = 0;
    while (c < count) {
      if (!qr.modules.get(r, c)) {
        c++;
        continue;
      }
      const startCol = c;
      while (c < count && qr.modules.get(r, c)) {
        c++;
      }
      const span = c - startCol;
      runs.push({
        x: Number((qrX + startCol * mod).toFixed(3)),
        y: Number((topY - (r + 1) * mod).toFixed(3)),
        w: Number((span * mod + 0.04).toFixed(3)),
        h: Number((mod + 0.04).toFixed(3)),
      });
    }
  }
  return runs;
}

function buildEntregueConformeDrawOps(params: {
  x: number;
  y: number;
  w: number;
  h: number;
  coverMarginX?: number;
  coverMarginY?: number;
  titular: string;
  emisor: string;
  serie: string;
  fechaStr: string;
  reason: string;
  huellaCertSha256: string;
  regFontName: string;
  boldFontName: string;
}): string {
  const {
    x,
    y,
    w,
    h,
    coverMarginX = 0,
    coverMarginY = 0,
    titular,
    emisor,
    serie,
    fechaStr,
    reason,
    huellaCertSha256,
    regFontName,
    boldFontName,
  } = params;

  const qrPayload = buildSignatureQrPayload({
    titular,
    emisor,
    serie,
    fechaStr,
    reason,
    huellaCertSha256,
  });

  const lineY = y + 10;
  const qrX = x + 12;
  const qrY = y + 5;
  const qrSize = 48;
  const qrRuns = computeMergedQrRuns(qrPayload, qrX, qrY, qrSize);

  const textX = qrX + qrSize + 5;
  const availableTextW = x + w - textX - 6;
  const titularLines = wrapUppercaseSignerName(titular, 20);
  const longestLineLen = Math.max(...titularLines.map((l) => l.length), 1);
  const nameFontSize = Number(
    Math.max(5.6, Math.min(titularLines.length > 1 ? 8.8 : 9.0, availableTextW / (longestLineLen * 0.6))).toFixed(2)
  );

  const lines = [
    'q',
    // Borderless opaque white cover erasing the draft placeholder rect/text cleanly
    '1 1 1 rg',
    `${x - coverMarginX} ${y - coverMarginY} ${w + coverMarginX * 2} ${h + coverMarginY * 2} re f`,
    // Thin horizontal signature line across the stamp area
    '0.1 0.1 0.1 RG',
    '0.65 w',
    `${x + 4} ${lineY} m ${x + w - 4} ${lineY} l S`,
    // White quiet-zone cutout behind QR so horizontal line stops cleanly around the QR
    '1 1 1 rg',
    `${qrX - 1.8} ${qrY - 1.5} ${qrSize + 3.6} ${qrSize + 3.0} re f`,
    // Crisp black QR modules
    '0 0 0 rg',
    ...qrRuns.map((run) => `${run.x} ${run.y} ${run.w} ${run.h} re f`),
    'BT',
  ];

  if (titularLines.length > 1) {
    lines.push(
      `/${regFontName} 5.4 Tf`,
      '0.12 0.14 0.18 rg',
      `1 0 0 1 ${textX} ${y + 40.5} Tm (${encodeWinAnsiPdfLiteral('Firmado electrónicamente por:')}) Tj`,
      `/${boldFontName} ${nameFontSize} Tf`,
      '0 0 0 rg',
      `1 0 0 1 ${textX} ${y + 30.5} Tm (${encodeWinAnsiPdfLiteral(titularLines[0])}) Tj`,
      `1 0 0 1 ${textX} ${y + 20.8} Tm (${encodeWinAnsiPdfLiteral(titularLines[1])}) Tj`
    );
  } else {
    lines.push(
      `/${regFontName} 5.5 Tf`,
      '0.12 0.14 0.18 rg',
      `1 0 0 1 ${textX} ${y + 34.5} Tm (${encodeWinAnsiPdfLiteral('Firmado electrónicamente por:')}) Tj`,
      `/${boldFontName} ${nameFontSize} Tf`,
      '0 0 0 rg',
      `1 0 0 1 ${textX} ${y + 23.0} Tm (${encodeWinAnsiPdfLiteral(titularLines[0])}) Tj`
    );
  }

  lines.push(
    `/${regFontName} 5.2 Tf`,
    '0.15 0.17 0.21 rg',
    `1 0 0 1 ${textX} ${lineY + 2.3} Tm (${encodeWinAnsiPdfLiteral('Validar únicamente con FirmaEC')}) Tj`,
    'ET',
    'Q'
  );
  return lines.join('\n');
}

function buildIncrementalObjectRecord(objNum: number, body: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`${objNum} 0 obj\n`, 'ascii'),
    body,
    Buffer.from('\nendobj\n', 'ascii'),
  ]);
}

/**
 * Appends the Administrator's cryptographic signature ("ENTREGUÉ CONFORME") onto an
 * existing employee-signed PDF using a strict PDF incremental update (preserving the
 * employee's Revision 1 signature intact so BOTH signatures verify independently).
 */
export async function signExistingPdfIncrementalWithP12(params: {
  existingPdfBytes: Buffer;
  p12Bytes: Buffer;
  password: string;
  signerFallbackName: string;
  reason: string;
  location: string;
  contactInfo: string;
}): Promise<SignPdfResult> {
  const { existingPdfBytes, p12Bytes, password, signerFallbackName, reason, location, contactInfo } = params;

  if (existingPdfBytes.length < 100 || !existingPdfBytes.subarray(0, 5).toString('ascii').startsWith('%PDF-')) {
    throw new P12SigningError('INVALID_PDF', 'El documento PDF existente no es válido.');
  }

  const material = extractSigningMaterialFromP12(p12Bytes, password, signerFallbackName);
  const now = new Date();
  const fechaStr = formatReadableEcDate(now);

  // Locate previous xref offset from existing PDF tail
  const tailStr = existingPdfBytes.subarray(Math.max(0, existingPdfBytes.length - 4096)).toString('latin1');
  const startXrefMatches = [...tailStr.matchAll(/startxref\s+(\d+)\s*%%EOF/g)];
  if (startXrefMatches.length === 0) {
    throw new P12SigningError('INVALID_PDF', 'No se pudo localizar la tabla xref del PDF firmado existente.');
  }
  const prevXrefOffset = Number(startXrefMatches[startXrefMatches.length - 1][1]);

  const signer = new RobustPkcs7Signer(material);

  const buildIncrementalPlaceholderPdf = async (placeholderHexLen: number): Promise<Buffer> => {
    const pdfDoc = await PDFDocument.load(existingPdfBytes, { updateMetadata: false });
    const pages = pdfDoc.getPages();
    const targetPage = pages[pages.length - 1];
    if (!targetPage) {
      throw new P12SigningError('INVALID_PDF', 'El PDF no contiene páginas.');
    }

    const catalogRef = pdfDoc.context.trailerInfo.Root;
    if (!(catalogRef instanceof PDFRef)) {
      throw new P12SigningError('INVALID_PDF', 'Estructura Root inválida en el PDF.');
    }
    const targetPageRef = targetPage.ref;

    let nextObjNum = pdfDoc.context.largestObjectNumber + 1;
    const allocRef = () => PDFRef.of(nextObjNum++);

    const fontRegRef = allocRef();
    const fontBoldRef = allocRef();
    const apStreamRef = allocRef();
    const overlayStreamRef = allocRef();
    const sigDictRef = allocRef();
    const widgetRef = allocRef();

    // Coordinates inside ENTREGUÉ CONFORME on the final page (A4 595.28 x 841.89 pt, y from bottom)
    const boxX = 26;
    const boxY = 173;
    const boxW = 248;
    const boxH = 60;

    const fontRegDict = pdfDoc.context.obj({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Courier',
      Encoding: 'WinAnsiEncoding',
    });
    const fontBoldDict = pdfDoc.context.obj({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Courier-Bold',
      Encoding: 'WinAnsiEncoding',
    });

    const apOps = buildEntregueConformeDrawOps({
      x: 0,
      y: 0,
      w: boxW,
      h: boxH,
      titular: material.titular,
      emisor: material.emisor,
      serie: material.serie,
      fechaStr,
      reason,
      huellaCertSha256: material.huellaCertSha256,
      regFontName: 'F1',
      boldFontName: 'F2',
    });
    const apStream = pdfDoc.context.flateStream(apOps, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, boxW, boxH],
      Resources: {
        Font: {
          F1: fontRegRef,
          F2: fontBoldRef,
        },
      },
    });

    const pageOps = buildEntregueConformeDrawOps({
      x: boxX,
      y: boxY,
      w: boxW,
      h: boxH,
      coverMarginX: 0.8,
      coverMarginY: 0.5,
      titular: material.titular,
      emisor: material.emisor,
      serie: material.serie,
      fechaStr,
      reason,
      huellaCertSha256: material.huellaCertSha256,
      regFontName: 'F_EC_REG',
      boldFontName: 'F_EC_BOLD',
    });
    const overlayStream = pdfDoc.context.flateStream(pageOps);

    const byteRange = PDFArray.withContext(pdfDoc.context);
    byteRange.push(PDFNumber.of(0));
    byteRange.push(PDFName.of(DEFAULT_BYTE_RANGE_PLACEHOLDER));
    byteRange.push(PDFName.of(DEFAULT_BYTE_RANGE_PLACEHOLDER));
    byteRange.push(PDFName.of(DEFAULT_BYTE_RANGE_PLACEHOLDER));

    const contentsPlaceholder = PDFHexString.of(String.fromCharCode(0).repeat(placeholderHexLen));
    const createPdfStr = (t: string) => PDFString.of(normalizeAsciiForPdfLib(t));

    const signatureDict = pdfDoc.context.obj({
      Type: 'Sig',
      Filter: 'Adobe.PPKLite',
      SubFilter: SUBFILTER_ADOBE_PKCS7_DETACHED,
      ByteRange: byteRange,
      Contents: contentsPlaceholder,
      Reason: createPdfStr(reason),
      M: PDFString.fromDate(now),
      ContactInfo: createPdfStr(contactInfo),
      Name: createPdfStr(material.titular),
      Location: createPdfStr(location),
      Prop_Build: {
        Filter: { Name: 'Adobe.PPKLite' },
        App: { Name: 'Contraloria General del Estado - Inventarios' },
      },
    });
    const sigRaw = serializePdfObjectBytes(signatureDict);
    const sigInvalidObj = PDFInvalidObject.of(sigRaw);

    const widgetDict = pdfDoc.context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Sig',
      Rect: [boxX, boxY, boxX + boxW, boxY + boxH],
      V: sigDictRef,
      T: PDFString.of('Signature2_EntregueConforme'),
      F: 4,
      P: targetPageRef,
      AP: { N: apStreamRef },
    });

    let annotsArr = targetPage.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annotsArr) {
      annotsArr = pdfDoc.context.obj([]);
    }
    annotsArr.push(widgetRef);
    targetPage.node.set(PDFName.of('Annots'), annotsArr);

    const existingContents = targetPage.node.get(PDFName.of('Contents'));
    const newContentsArr = PDFArray.withContext(pdfDoc.context);
    if (existingContents instanceof PDFArray) {
      for (let i = 0; i < existingContents.size(); i++) {
        newContentsArr.push(existingContents.get(i));
      }
    } else if (existingContents) {
      newContentsArr.push(existingContents);
    }
    newContentsArr.push(overlayStreamRef);
    targetPage.node.set(PDFName.of('Contents'), newContentsArr);

    let pageResources = targetPage.node.lookupMaybe(PDFName.of('Resources'), PDFDict);
    if (!pageResources) {
      pageResources = pdfDoc.context.obj({});
      targetPage.node.set(PDFName.of('Resources'), pageResources);
    }
    let fontDict = pageResources.lookupMaybe(PDFName.of('Font'), PDFDict);
    if (!fontDict) {
      fontDict = pdfDoc.context.obj({});
      pageResources.set(PDFName.of('Font'), fontDict);
    }
    fontDict.set(PDFName.of('F_EC_REG'), fontRegRef);
    fontDict.set(PDFName.of('F_EC_BOLD'), fontBoldRef);

    const existingAcroRef = pdfDoc.catalog.get(PDFName.of('AcroForm'));
    let acroFormDict = pdfDoc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    if (!acroFormDict) {
      acroFormDict = pdfDoc.context.obj({ Fields: [] });
    }
    let fieldsArr = acroFormDict.lookupMaybe(PDFName.of('Fields'), PDFArray);
    if (!fieldsArr) {
      fieldsArr = pdfDoc.context.obj([]);
      acroFormDict.set(PDFName.of('Fields'), fieldsArr);
    }
    fieldsArr.push(widgetRef);
    acroFormDict.set(PDFName.of('SigFlags'), PDFNumber.of(3));

    const objectsToWrite: Array<{ objNum: number; body: Buffer }> = [
      { objNum: fontRegRef.objectNumber, body: serializePdfObjectBytes(fontRegDict) },
      { objNum: fontBoldRef.objectNumber, body: serializePdfObjectBytes(fontBoldDict) },
      { objNum: apStreamRef.objectNumber, body: serializePdfObjectBytes(apStream) },
      { objNum: overlayStreamRef.objectNumber, body: serializePdfObjectBytes(overlayStream) },
      { objNum: sigDictRef.objectNumber, body: serializePdfObjectBytes(sigInvalidObj) },
      { objNum: widgetRef.objectNumber, body: serializePdfObjectBytes(widgetDict) },
      { objNum: targetPageRef.objectNumber, body: serializePdfObjectBytes(targetPage.node) },
    ];

    if (existingAcroRef instanceof PDFRef) {
      objectsToWrite.push({ objNum: existingAcroRef.objectNumber, body: serializePdfObjectBytes(acroFormDict) });
    } else {
      const newAcroRef = allocRef();
      pdfDoc.catalog.set(PDFName.of('AcroForm'), newAcroRef);
      objectsToWrite.push({ objNum: newAcroRef.objectNumber, body: serializePdfObjectBytes(acroFormDict) });
      objectsToWrite.push({ objNum: catalogRef.objectNumber, body: serializePdfObjectBytes(pdfDoc.catalog) });
    }

    objectsToWrite.sort((a, b) => a.objNum - b.objNum);

    const prefix =
      existingPdfBytes[existingPdfBytes.length - 1] === 0x0a
        ? existingPdfBytes
        : Buffer.concat([existingPdfBytes, Buffer.from('\n', 'ascii')]);

    const chunks: Buffer[] = [prefix];
    let cursor = prefix.length;
    const xrefEntries: Array<{ objNum: number; offset: number }> = [];

    for (const item of objectsToWrite) {
      xrefEntries.push({ objNum: item.objNum, offset: cursor });
      const rec = buildIncrementalObjectRecord(item.objNum, item.body);
      chunks.push(rec);
      cursor += rec.length;
    }

    const newXrefOffset = cursor;
    const maxObjNum = Math.max(nextObjNum - 1, ...xrefEntries.map((e) => e.objNum));
    const xrefLines: string[] = ['xref'];

    let idx = 0;
    while (idx < xrefEntries.length) {
      const startObj = xrefEntries[idx].objNum;
      let endIdx = idx;
      while (endIdx + 1 < xrefEntries.length && xrefEntries[endIdx + 1].objNum === xrefEntries[endIdx].objNum + 1) {
        endIdx++;
      }
      const count = endIdx - idx + 1;
      xrefLines.push(`${startObj} ${count}`);
      for (let j = idx; j <= endIdx; j++) {
        xrefLines.push(`${String(xrefEntries[j].offset).padStart(10, '0')} 00000 n `);
      }
      idx = endIdx + 1;
    }

    const trailerLines = [
      ...xrefLines,
      'trailer',
      `<< /Size ${maxObjNum + 1} /Root ${catalogRef.objectNumber} 0 R /Prev ${prevXrefOffset} >>`,
      'startxref',
      String(newXrefOffset),
      '%%EOF',
    ];
    chunks.push(Buffer.from(trailerLines.join('\n') + '\n', 'ascii'));

    return Buffer.concat(chunks);
  };

  let dualSignedBuffer: Buffer | null = null;
  try {
    let placeholderHexLen = SIGNATURE_PLACEHOLDER_HEX_CHARS;
    for (let attempt = 0; attempt < 2; attempt++) {
      const pdfWithSecondPlaceholder = await buildIncrementalPlaceholderPdf(placeholderHexLen);
      const stamped = await stampDetachedPkcs7IntoPlaceholderPdf(pdfWithSecondPlaceholder, signer, now);
      if (stamped.ok) {
        dualSignedBuffer = stamped.signedPdfBuffer;
        break;
      }
      if (stamped.neededHexLen > MAX_SIGNATURE_PLACEHOLDER_HEX_CHARS) {
        throw new P12SigningError(
          'CERTIFICATE_PROCESSING_ERROR',
          'La cadena de certificados del archivo .p12 supera el tamaño máximo soportado para firma PDF.'
        );
      }
      placeholderHexLen = stamped.neededHexLen;
    }

    if (!dualSignedBuffer) {
      throw new P12SigningError(
        'CERTIFICATE_PROCESSING_ERROR',
        'Error al procesar el certificado digital al estampar la firma Entregué Conforme.'
      );
    }
  } catch (err) {
    if (err instanceof P12SigningError) throw err;
    console.error('[pdfSigner] Error inesperado al estampar firma Entregue Conforme:', err);
    throw new P12SigningError(
      'CERTIFICATE_PROCESSING_ERROR',
      'Error al procesar el certificado digital al estampar la firma Entregué Conforme.'
    );
  } finally {
    material.privateKeyPem = '';
    material.forgeKey = null;
  }

  const pdfSha256 = crypto.createHash('sha256').update(dualSignedBuffer).digest('hex');

  return {
    signedPdfBuffer: dualSignedBuffer,
    pdfSha256,
    metadata: {
      titular: material.titular,
      emisor: material.emisor,
      serie: material.serie,
      validaDesde: material.validaDesde.toISOString(),
      validaHasta: material.validaHasta.toISOString(),
      huellaCertSha256: material.huellaCertSha256,
      firmadoEn: now.toISOString(),
      algoritmo: material.algoritmo,
    },
  };
}

function verifySingleSignatureBlock(
  pdfBuffer: Buffer,
  index: number,
  a: number,
  b: number,
  c: number,
  d: number,
  hexPayload: string,
  extraMeta?: { reason?: string }
): VerifiedPdfSignatureItem {
  const coversRevision = a === 0 && b > 0 && c > b && d > 0 && c + d <= pdfBuffer.length;
  const coversEntireDocument = coversRevision && c + d === pdfBuffer.length;

  const signedBytes = Buffer.concat([
    pdfBuffer.subarray(a, Math.min(a + b, pdfBuffer.length)),
    pdfBuffer.subarray(c, Math.min(c + d, pdfBuffer.length)),
  ]);

  const derBufferRaw = Buffer.from(hexPayload, 'hex');
  let asn1DerLength = derBufferRaw.length;
  if (derBufferRaw.length >= 4 && derBufferRaw[0] === 0x30) {
    const lenByte = derBufferRaw[1];
    if ((lenByte & 0x80) === 0) {
      asn1DerLength = 2 + lenByte;
    } else if (lenByte !== 0x80) {
      const numBytes = lenByte & 0x7f;
      if (2 + numBytes <= derBufferRaw.length) {
        let contentLen = 0;
        for (let i = 0; i < numBytes; i++) {
          contentLen = (contentLen << 8) | derBufferRaw[2 + i];
        }
        asn1DerLength = 2 + numBytes + contentLen;
      }
    }
  }
  const derTrimmed = normalizeBerToDerIfNeeded(
    derBufferRaw.subarray(0, Math.min(asn1DerLength, derBufferRaw.length))
  );

  try {
    const p7Asn1 = forge.asn1.fromDer(forge.util.createBuffer(derTrimmed.toString('binary')));
    const p7 = forge.pkcs7.messageFromAsn1(p7Asn1) as unknown as {
      certificates: forge.pki.Certificate[];
      rawCapture: {
        digestAlgorithm?: string;
        authenticatedAttributes?: forge.asn1.Asn1[];
        signature?: string;
      };
    };

    let digestAlgo: 'sha1' | 'sha256' | 'sha384' | 'sha512' = 'sha256';
    const digestAlgOidBytes = p7.rawCapture?.digestAlgorithm;
    if (digestAlgOidBytes) {
      const oid = forge.asn1.derToOid(digestAlgOidBytes);
      if (oid === forge.pki.oids.sha1) digestAlgo = 'sha1';
      else if (oid === forge.pki.oids.sha256) digestAlgo = 'sha256';
      else if (oid === forge.pki.oids.sha384) digestAlgo = 'sha384';
      else if (oid === forge.pki.oids.sha512) digestAlgo = 'sha512';
    }

    const computedDocDigest = crypto.createHash(digestAlgo).update(signedBytes).digest();

    let digestMatches = false;
    let authAttrsSetDerBytes: string | null = null;
    const authAttrs = p7.rawCapture?.authenticatedAttributes;

    if (Array.isArray(authAttrs) && authAttrs.length > 0) {
      for (const attr of authAttrs) {
        const oidNode = attr.value?.[0] as forge.asn1.Asn1 | undefined;
        if (oidNode && typeof oidNode.value === 'string') {
          const oid = forge.asn1.derToOid(oidNode.value);
          if (oid === forge.pki.oids.messageDigest) {
            const setNode = attr.value?.[1] as forge.asn1.Asn1 | undefined;
            const octetNode = setNode?.value?.[0] as forge.asn1.Asn1 | undefined;
            if (octetNode && typeof octetNode.value === 'string') {
              const embeddedDigest = Buffer.from(octetNode.value, 'binary');
              digestMatches =
                embeddedDigest.length === computedDocDigest.length &&
                crypto.timingSafeEqual(embeddedDigest, computedDocDigest);
            }
          }
        }
      }

      const setAsn1 = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, authAttrs);
      authAttrsSetDerBytes = forge.asn1.toDer(setAsn1).getBytes();
    } else {
      digestMatches = true;
    }

    const signedDataBytes = authAttrsSetDerBytes
      ? Buffer.from(authAttrsSetDerBytes, 'binary')
      : signedBytes;

    const isForgeCertAuthority = (cert: forge.pki.Certificate): boolean => {
      try {
        const bc = cert.getExtension('basicConstraints') as { cA?: boolean } | undefined;
        if (bc && bc.cA === true) return true;
      } catch {
        // Ignore
      }
      const cn = getAttrValue(cert.subject.attributes, 'CN');
      if (cn && isAuthorityName(cn)) return true;
      return !extractHolderNameFromForgeCert(cert, '');
    };

    const rawCandidateCerts = Array.isArray(p7.certificates) ? p7.certificates.filter(Boolean) : [];
    const endEntityCerts = rawCandidateCerts.filter((c) => !isForgeCertAuthority(c));
    const orderedCandidateCerts = [
      ...endEntityCerts,
      ...rawCandidateCerts.filter((c) => isForgeCertAuthority(c)),
    ];
    const rawSig = p7.rawCapture?.signature;
    let matchedSignerCert: forge.pki.Certificate | undefined = endEntityCerts[0] ?? orderedCandidateCerts[0];
    let cryptographicSignatureValid = false;

    if (rawSig && orderedCandidateCerts.length > 0) {
      const sigBuf = Buffer.from(rawSig, 'binary');
      for (const cert of orderedCandidateCerts) {
        try {
          const certPem = forge.pki.certificateToPem(cert);
          const x509 = new crypto.X509Certificate(certPem);
          const verifier = crypto.createVerify(digestAlgo.toUpperCase());
          verifier.update(signedDataBytes);
          verifier.end();
          if (verifier.verify(x509.publicKey, sigBuf)) {
            cryptographicSignatureValid = true;
            matchedSignerCert = cert;
            break;
          }
        } catch {
          // Try next certificate in bag
        }
      }
    }

    if (!cryptographicSignatureValid) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-ver-'));
      try {
        fs.chmodSync(tmpDir, 0o700);
        const contentPath = path.join(tmpDir, 'content.bin');
        fs.writeFileSync(contentPath, signedBytes, { mode: 0o600 });
        const osslVer = spawnSync(
          'openssl',
          ['cms', '-verify', '-binary', '-inform', 'DER', '-content', contentPath, '-noverify', '-out', '/dev/null'],
          { input: derTrimmed, maxBuffer: 4 * 1024 * 1024 }
        );
        if (osslVer.status === 0) {
          cryptographicSignatureValid = true;
          digestMatches = true;
          if (endEntityCerts.length > 0) {
            matchedSignerCert = endEntityCerts[0];
          }
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    let titular = matchedSignerCert ? extractHolderNameFromForgeCert(matchedSignerCert, '') : '';
    if (!titular && endEntityCerts.length > 0) {
      titular = extractHolderNameFromForgeCert(endEntityCerts[0], '');
    }
    const serie = matchedSignerCert ? (matchedSignerCert.serialNumber || '').toUpperCase() : '';
    const validaHasta = matchedSignerCert ? matchedSignerCert.validity.notAfter.toISOString() : '';
    const emisor = titular ? 'Certificado Digital Autorizado' : '';

    const integrityOk = coversRevision && digestMatches && cryptographicSignatureValid;

    return {
      index,
      coversEntireDocument,
      coversRevision,
      digestMatches,
      cryptographicSignatureValid,
      integrityOk,
      titular,
      emisor,
      serie,
      validaHasta,
      reason: extraMeta?.reason,
    };
  } catch {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-ver-'));
    try {
      fs.chmodSync(tmpDir, 0o700);
      const contentPath = path.join(tmpDir, 'content.bin');
      fs.writeFileSync(contentPath, signedBytes, { mode: 0o600 });
      const osslVer = spawnSync(
        'openssl',
        ['cms', '-verify', '-binary', '-inform', 'DER', '-content', contentPath, '-noverify', '-out', '/dev/null'],
        { input: derTrimmed, maxBuffer: 4 * 1024 * 1024 }
      );
      if (osslVer.status === 0) {
        const certsRes = spawnSync(
          'openssl',
          ['pkcs7', '-inform', 'DER', '-print_certs'],
          { input: derTrimmed, maxBuffer: 4 * 1024 * 1024 }
        );
        const pemOut = certsRes.stdout ? certsRes.stdout.toString('utf8') : '';
        const allCertMatches =
          pemOut.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
        let titular = '';
        let emisor = '';
        let serie = '';
        let validaHasta = '';
        for (const pem of allCertMatches) {
          try {
            const x509 = new crypto.X509Certificate(pem);
            const candidateHolder = extractHolderNameFromX509(x509, '');
            if (!x509.ca && candidateHolder) {
              titular = candidateHolder;
              emisor = 'Certificado Digital Autorizado';
              serie = (x509.serialNumber || '').toUpperCase();
              validaHasta = new Date(x509.validTo).toISOString();
              break;
            }
            if (!titular && candidateHolder) {
              titular = candidateHolder;
              emisor = 'Certificado Digital Autorizado';
              serie = (x509.serialNumber || '').toUpperCase();
              validaHasta = new Date(x509.validTo).toISOString();
            }
          } catch {
            // Try next cert
          }
        }
        return {
          index,
          coversEntireDocument,
          coversRevision,
          digestMatches: true,
          cryptographicSignatureValid: true,
          integrityOk: coversRevision,
          titular,
          emisor,
          serie,
          validaHasta,
          reason: extraMeta?.reason,
        };
      }
    } catch {
      // Fall through
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    return {
      index,
      coversEntireDocument,
      coversRevision,
      digestMatches: false,
      cryptographicSignatureValid: false,
      integrityOk: false,
      titular: '',
      emisor: '',
      serie: '',
      validaHasta: '',
      reason: extraMeta?.reason,
    };
  }
}

export function verifySignedPdf(pdfBuffer: Buffer): VerifySignedPdfResult {
  const pdfSha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  const rawAscii = pdfBuffer.toString('latin1');

  // Scan every /ByteRange [a b c d] in the PDF; per ISO 32000, [b, c) directly brackets /Contents <hex>
  const byteRangeRegex = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  const brMatches = [...rawAscii.matchAll(byteRangeRegex)];

  const parsedEntries: Array<{ a: number; b: number; c: number; d: number; hex: string }> = [];
  for (const m of brMatches) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = Number(m[3]);
    const d = Number(m[4]);
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) continue;
    if (b >= c || c > pdfBuffer.length || b < 0) continue;

    let hex = '';
    const slice = pdfBuffer.subarray(b, c).toString('latin1').trim();
    if (slice.startsWith('<') && slice.endsWith('>')) {
      const inner = slice.slice(1, -1).replace(/\s+/g, '');
      if (/^[0-9a-fA-F]+$/.test(inner)) {
        hex = inner;
      }
    }
    if (!hex) {
      // Fallback: look near ByteRange for /Contents <hex>
      const startPos = Math.max(0, (m.index ?? 0) - 2000);
      const endPos = Math.min(rawAscii.length, (m.index ?? 0) + 280000);
      const near = rawAscii.slice(startPos, endPos);
      const cm = near.match(/\/Contents\s*<([0-9a-fA-F]+)>/);
      if (cm) hex = cm[1];
    }
    if (hex) {
      parsedEntries.push({ a, b, c, d, hex });
    }
  }

  if (parsedEntries.length === 0) {
    return {
      hasSignature: false,
      integrityOk: false,
      coversEntireDocument: false,
      digestMatches: false,
      cryptographicSignatureValid: false,
      pdfSha256,
      titular: '',
      emisor: '',
      serie: '',
      validaHasta: '',
      signatureCount: 0,
      signatures: [],
      error: 'El PDF no contiene ninguna firma digital PKCS#7 / CMS.',
    };
  }

  // Sort signatures by ByteRange end (c + d) ascending so index 1 is first revision, last is final revision
  parsedEntries.sort((x, y) => x.c + x.d - (y.c + y.d));

  const signatures: VerifiedPdfSignatureItem[] = parsedEntries.map((entry, idx) =>
    verifySingleSignatureBlock(pdfBuffer, idx + 1, entry.a, entry.b, entry.c, entry.d, entry.hex)
  );

  const lastSig = signatures[signatures.length - 1];
  const allSigsValid = signatures.every((s) => s.integrityOk);
  const integrityOk = allSigsValid && lastSig.coversEntireDocument;

  return {
    hasSignature: true,
    integrityOk,
    coversEntireDocument: lastSig.coversEntireDocument,
    digestMatches: signatures.every((s) => s.digestMatches),
    cryptographicSignatureValid: signatures.every((s) => s.cryptographicSignatureValid),
    pdfSha256,
    titular: signatures[0].titular || lastSig.titular,
    emisor: signatures[0].emisor || lastSig.emisor,
    serie: signatures[0].serie || lastSig.serie,
    validaHasta: signatures[0].validaHasta || lastSig.validaHasta,
    signatureCount: signatures.length,
    signatures,
    error: integrityOk
      ? undefined
      : 'Una o más firmas del PDF no pudieron validarse o el documento fue alterado después de firmarse.',
  };
}
