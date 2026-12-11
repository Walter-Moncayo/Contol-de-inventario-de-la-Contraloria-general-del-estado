import * as XLSX from 'xlsx';
import { db, withTransaction } from './db.ts';

const xlsxLib: typeof XLSX =
  (XLSX as unknown as { default?: typeof XLSX }).default ?? XLSX;

export interface ParsedImpresionRow {
  usuario_id: number | null;
  usuario_reporte: string;
  cedula_reporte: string;
  correo_reporte: string;
  impresora: string;
  documento: string;
  paginas: number;
  copias: number;
  fecha: string;
}

export interface ImpresionesParseResult {
  rows: ParsedImpresionRow[];
  totalPaginas: number;
  filasVinculadas: number;
  impresorasDetectadas: string[];
}

interface SystemUserLookup {
  id: number;
  nombre_completo: string;
  username: string;
  email: string;
  cedula: string;
  normName: string;
  nameTokens: string[];
  adAliases: Set<string>;
}

function normalizeText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ñ/g, 'n')
    .replace(/[^a-z0-9@._\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeNameTokens(value: string): string[] {
  return normalizeText(value)
    .replace(/[@._-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function normalizeSingleWordTokens(value: string): string[] {
  return normalizeText(value)
    .replace(/[@._-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 1);
}

function normalizeDigits(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\D/g, '');
}

function stripDomainPrefix(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const slashIdx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1).trim() : trimmed;
}

function buildAdAliasesForUser(row: {
  username: string;
  email: string;
  nombre_completo: string;
  serv_nombres?: string | null;
  serv_apellidos?: string | null;
}): Set<string> {
  const aliases = new Set<string>();
  const cleanUsername = stripDomainPrefix(row.username || '');
  if (cleanUsername) aliases.add(cleanUsername);

  const cleanEmail = (row.email || '').trim().toLowerCase();
  if (cleanEmail) {
    aliases.add(cleanEmail);
    const localPart = cleanEmail.split('@')[0]?.trim() || '';
    if (localPart) {
      aliases.add(localPart);
      const emailParts = localPart.split(/[._-]+/).filter(Boolean);
      if (emailParts.length >= 2) {
        const first = emailParts[0];
        const last = emailParts[1];
        if (first && last) {
          aliases.add(`${first[0]}${last}`);
          aliases.add(`${first}${last}`);
          aliases.add(`${first}.${last}`);
        }
      }
    }
  }

  const servNombres = normalizeSingleWordTokens(row.serv_nombres || '').filter((t) => t.length >= 2);
  const servApellidos = normalizeSingleWordTokens(row.serv_apellidos || '').filter((t) => t.length >= 2);

  if (servNombres.length >= 1 && servApellidos.length >= 1) {
    const n1 = servNombres[0];
    const n2 = servNombres[1] || '';
    const a1 = servApellidos[0];
    aliases.add(`${n1[0]}${a1}`);
    aliases.add(`${n1}.${a1}`);
    aliases.add(`${n1}${a1}`);
    if (n2) {
      aliases.add(`${n1[0]}${n2[0]}${a1}`);
      aliases.add(`${n1[0]}${n2[0]}.${a1}`);
    }
  } else {
    const tokens = normalizeSingleWordTokens(row.nombre_completo || '').filter((t) => t.length >= 2);
    if (tokens.length >= 4) {
      const n1 = tokens[0];
      const n2 = tokens[1];
      const a1 = tokens[2];
      aliases.add(`${n1[0]}${a1}`);
      aliases.add(`${n1[0]}${n2[0]}${a1}`);
      aliases.add(`${n1}.${a1}`);
      aliases.add(`${n1}${a1}`);
    } else if (tokens.length === 3) {
      const [t0, t1, t2] = tokens;
      aliases.add(`${t0[0]}${t1}`);
      aliases.add(`${t0[0]}${t2}`);
      aliases.add(`${t0[0]}${t1[0]}${t2}`);
      aliases.add(`${t0}.${t1}`);
      aliases.add(`${t0}.${t2}`);
    } else if (tokens.length === 2) {
      const [t0, t1] = tokens;
      aliases.add(`${t0[0]}${t1}`);
      aliases.add(`${t0}.${t1}`);
      aliases.add(`${t0}${t1}`);
    }
  }

  return aliases;
}

function excelSerialToIsoDate(serial: number, isDate1904 = false): string {
  if (!Number.isFinite(serial) || serial <= 0) return '';
  const wholeDays = Math.floor(serial);
  let utcMs: number;
  if (isDate1904) {
    utcMs = Date.UTC(1904, 0, 1) + wholeDays * 86400000;
  } else if (wholeDays < 60) {
    utcMs = Date.UTC(1899, 11, 31) + wholeDays * 86400000;
  } else {
    // Accounts for Excel's intentional 1900-02-29 leap year bug (serial 60)
    utcMs = Date.UTC(1899, 11, 30) + wholeDays * 86400000;
  }
  const d = new Date(utcMs);
  if (Number.isNaN(d.getTime())) return '';
  const year = d.getUTCFullYear();
  if (year < 1990 || year > 2100) return '';
  return d.toISOString().slice(0, 10);
}

function formatExcelDate(raw: unknown, isDate1904 = false): string {
  if (raw === null || raw === undefined || raw === '') return '';

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return '';
    return raw.toISOString().slice(0, 10);
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1 && raw < 120000) {
    const ssfParser = (xlsxLib as unknown as { SSF?: { parse_date_code?: (v: number) => { y?: number; m?: number; d?: number } | null } })?.SSF?.parse_date_code;
    if (typeof ssfParser === 'function' && !isDate1904) {
      try {
        const parsed = ssfParser(raw);
        if (parsed && parsed.y && parsed.m && parsed.d) {
          return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
        }
      } catch {
        // Fallback to pure-JS calculation below
      }
    }
    const isoFromSerial = excelSerialToIsoDate(raw, isDate1904);
    if (isoFromSerial) return isoFromSerial;
  }

  const str = String(raw).trim();
  if (!str) return '';

  // Numeric string representing Excel serial date
  if (/^\d{5}(\.\d+)?$/.test(str)) {
    const num = Number(str);
    const isoFromNum = excelSerialToIsoDate(num, isDate1904);
    if (isoFromNum) return isoFromNum;
  }

  // ISO YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY or MM/DD/YYYY
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    const year = dmyMatch[3];
    if (second > 12 && first >= 1 && first <= 12) {
      // MM/DD/YYYY format
      return `${year}-${String(first).padStart(2, '0')}-${String(second).padStart(2, '0')}`;
    }
    if (first >= 1 && first <= 31 && second >= 1 && second <= 12) {
      return `${year}-${String(second).padStart(2, '0')}-${String(first).padStart(2, '0')}`;
    }
  }

  // DD/MM/YY
  const shortYearMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})(?:\s|$)/);
  if (shortYearMatch) {
    const day = Number(shortYearMatch[1]);
    const month = Number(shortYearMatch[2]);
    const year = 2000 + Number(shortYearMatch[3]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  return str.slice(0, 40);
}

function parseIntSafe(raw: unknown, fallback = 0): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw));
  }
  const str = String(raw ?? '').replace(/,/g, '').trim();
  if (!str) return fallback;
  const num = Number(str);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : fallback;
}

interface ColumnMapping {
  headerRowIndex: number;
  usuarioIdx: number;
  cedulaIdx: number;
  correoIdx: number;
  impresoraIdx: number;
  paginasIdx: number;
  paginasBnIdx: number;
  paginasColorIdx: number;
  copiasIdx: number;
  fechaIdx: number;
  documentoIdx: number;
}

function matchHeader(norm: string, patterns: string[]): boolean {
  return patterns.some((p) => norm === p || norm.includes(p));
}

function detectColumns(matrix: unknown[][]): ColumnMapping | null {
  const maxScan = Math.min(matrix.length, 20);
  let bestMapping: ColumnMapping | null = null;
  let bestScore = 0;

  for (let r = 0; r < maxScan; r++) {
    const row = matrix[r];
    if (!Array.isArray(row) || row.length < 2) continue;

    let usuarioIdx = -1;
    let cedulaIdx = -1;
    let correoIdx = -1;
    let impresoraIdx = -1;
    let paginasIdx = -1;
    let paginasBnIdx = -1;
    let paginasColorIdx = -1;
    let copiasIdx = -1;
    let fechaIdx = -1;
    let documentoIdx = -1;

    for (let c = 0; c < row.length; c++) {
      const norm = normalizeText(row[c]);
      if (!norm) continue;

      if (
        usuarioIdx === -1 &&
        matchHeader(norm, [
          'usuario',
          'user name',
          'username',
          'user',
          'servidor',
          'empleado',
          'solicitante',
          'propietario',
          'owner',
          'nombre completo',
          'nombre y apellido',
          'apellidos y nombres',
          'nombre',
        ])
      ) {
        usuarioIdx = c;
      } else if (
        cedulaIdx === -1 &&
        matchHeader(norm, ['cedula', 'identificacion', 'dni', 'ci'])
      ) {
        cedulaIdx = c;
      } else if (
        correoIdx === -1 &&
        matchHeader(norm, ['correo', 'email', 'e-mail', 'mail'])
      ) {
        correoIdx = c;
      } else if (
        impresoraIdx === -1 &&
        matchHeader(norm, [
          'impresora',
          'printer name',
          'printer',
          'equipo',
          'dispositivo',
          'cola',
          'queue',
        ])
      ) {
        impresoraIdx = c;
      } else if (
        paginasIdx === -1 &&
        matchHeader(norm, [
          'total paginas',
          'paginas',
          'total pages',
          'pages',
          'impresiones',
          'total impresiones',
          'hojas',
          'cant paginas',
        ])
      ) {
        paginasIdx = c;
      } else if (
        paginasBnIdx === -1 &&
        matchHeader(norm, ['blanco y negro', 'b n', 'b/n', 'mono', 'grayscale'])
      ) {
        paginasBnIdx = c;
      } else if (
        paginasColorIdx === -1 &&
        matchHeader(norm, ['color'])
      ) {
        paginasColorIdx = c;
      } else if (
        copiasIdx === -1 &&
        matchHeader(norm, ['copias', 'copies', 'juegos'])
      ) {
        copiasIdx = c;
      } else if (
        fechaIdx === -1 &&
        matchHeader(norm, ['fecha', 'date', 'timestamp', 'fecha/hora', 'fecha impresion'])
      ) {
        fechaIdx = c;
      } else if (
        documentoIdx === -1 &&
        matchHeader(norm, ['documento', 'document', 'archivo', 'trabajo', 'job', 'titulo', 'detalle'])
      ) {
        documentoIdx = c;
      }
    }

    // Fallback: a generic "total" or "cantidad" column as pages if no specific paginas column was found
    if (paginasIdx === -1) {
      for (let c = 0; c < row.length; c++) {
        const norm = normalizeText(row[c]);
        if (norm === 'total' || norm === 'cantidad' || norm === 'pag') {
          paginasIdx = c;
          break;
        }
      }
    }

    const score =
      (impresoraIdx !== -1 ? 3 : 0) +
      (usuarioIdx !== -1 || cedulaIdx !== -1 || correoIdx !== -1 ? 3 : 0) +
      (paginasIdx !== -1 || paginasBnIdx !== -1 || paginasColorIdx !== -1 ? 2 : 0) +
      (fechaIdx !== -1 ? 1 : 0);

    if (score > bestScore && impresoraIdx !== -1 && (usuarioIdx !== -1 || cedulaIdx !== -1 || correoIdx !== -1)) {
      bestScore = score;
      bestMapping = {
        headerRowIndex: r,
        usuarioIdx,
        cedulaIdx,
        correoIdx,
        impresoraIdx,
        paginasIdx,
        paginasBnIdx,
        paginasColorIdx,
        copiasIdx,
        fechaIdx,
        documentoIdx,
      };
    }
  }

  return bestMapping;
}

function buildUserLookupIndex(): SystemUserLookup[] {
  const rows = db
    .prepare(
      `SELECT u.id, u.nombre_completo, u.username, u.email, u.cedula,
              s.nombres AS serv_nombres, s.apellidos AS serv_apellidos
       FROM usuarios u
       LEFT JOIN servidores s ON s.cedula != '' AND s.cedula = u.cedula`
    )
    .all() as {
    id: number;
    nombre_completo: string;
    username: string;
    email: string;
    cedula: string;
    serv_nombres?: string | null;
    serv_apellidos?: string | null;
  }[];

  return rows.map((u) => {
    const fullForTokens = [u.nombre_completo, u.serv_nombres, u.serv_apellidos].filter(Boolean).join(' ');
    return {
      id: u.id,
      nombre_completo: u.nombre_completo,
      username: u.username.trim().toLowerCase(),
      email: u.email.trim().toLowerCase(),
      cedula: normalizeDigits(u.cedula),
      normName: normalizeText(u.nombre_completo),
      nameTokens: normalizeNameTokens(fullForTokens),
      adAliases: buildAdAliasesForUser(u),
    };
  });
}

function findMatchingUserId(
  users: SystemUserLookup[],
  input: { usuario: string; cedula: string; correo: string }
): number | null {
  const cedDigits = normalizeDigits(input.cedula || input.usuario);
  if (cedDigits.length >= 8) {
    const byCedula = users.filter((u) => u.cedula && u.cedula === cedDigits);
    if (byCedula.length === 1) return byCedula[0].id;
  }

  const rawUserLower = stripDomainPrefix(input.usuario || '');
  const rawCorreoLower = (input.correo || '').trim().toLowerCase();

  if (rawCorreoLower) {
    const byEmail = users.filter((u) => u.email === rawCorreoLower);
    if (byEmail.length === 1) return byEmail[0].id;
  }

  if (rawUserLower) {
    const byUsername = users.filter((u) => u.username === rawUserLower);
    if (byUsername.length === 1) return byUsername[0].id;

    const byUserAsEmail = users.filter((u) => u.email === rawUserLower);
    if (byUserAsEmail.length === 1) return byUserAsEmail[0].id;

    // Match local part of email (e.g., "cynthia.vera" matches "cynthia.vera@contraloria.gob.ec")
    const byEmailPrefix = users.filter((u) => u.email.split('@')[0] === rawUserLower);
    if (byEmailPrefix.length === 1) return byEmailPrefix[0].id;

    // Match institutional AD aliases (e.g., "zllerena", "jdmorejon", "natorres", "civera")
    const normAliasCandidate = normalizeText(rawUserLower).replace(/\s+/g, '');
    const byAdAlias = users.filter(
      (u) => u.adAliases.has(rawUserLower) || (normAliasCandidate && u.adAliases.has(normAliasCandidate))
    );
    if (byAdAlias.length === 1) return byAdAlias[0].id;
  }

  const normInput = normalizeText(input.usuario);
  if (normInput) {
    const byExactName = users.filter((u) => u.normName === normInput);
    if (byExactName.length === 1) return byExactName[0].id;

    // Token-set match (handles "APELLIDOS NOMBRES" vs "NOMBRES APELLIDOS")
    const inputTokens = normalizeNameTokens(input.usuario);
    if (inputTokens.length >= 2) {
      const candidates = users.filter((u) => {
        if (u.nameTokens.length < 2) return false;
        const matched = inputTokens.filter((tok) => u.nameTokens.includes(tok));
        const minRequired = Math.min(inputTokens.length, u.nameTokens.length);
        return matched.length >= minRequired && matched.length >= 2;
      });
      if (candidates.length === 1) return candidates[0].id;
    } else if (inputTokens.length === 1 && inputTokens[0].length >= 4) {
      const tok = inputTokens[0];
      const byUniqueToken = users.filter((u) => u.nameTokens.includes(tok));
      if (byUniqueToken.length === 1) return byUniqueToken[0].id;
    }
  }

  return null;
}

export function relinkImpresionesRegistrosToUsers(): { updated: number } {
  const unlinked = db
    .prepare(
      `SELECT id, lote_id, usuario_reporte, cedula_reporte, correo_reporte
       FROM impresiones_registros
       WHERE usuario_id IS NULL`
    )
    .all() as {
    id: number;
    lote_id: number;
    usuario_reporte: string;
    cedula_reporte: string;
    correo_reporte: string;
  }[];

  if (unlinked.length === 0) return { updated: 0 };

  const users = buildUserLookupIndex();
  const updateRow = db.prepare('UPDATE impresiones_registros SET usuario_id = ? WHERE id = ?');
  const touchedLotes = new Set<number>();
  let updated = 0;

  withTransaction(() => {
    for (const row of unlinked) {
      const matchedId = findMatchingUserId(users, {
        usuario: row.usuario_reporte,
        cedula: row.cedula_reporte,
        correo: row.correo_reporte,
      });
      if (matchedId !== null) {
        updateRow.run(matchedId, row.id);
        touchedLotes.add(row.lote_id);
        updated += 1;
      }
    }

    if (touchedLotes.size > 0) {
      const updateLoteCount = db.prepare(
        `UPDATE impresiones_lotes
         SET filas_vinculadas = (
           SELECT COUNT(*) FROM impresiones_registros
           WHERE lote_id = impresiones_lotes.id AND usuario_id IS NOT NULL
         )
         WHERE id = ?`
      );
      for (const loteId of touchedLotes) {
        updateLoteCount.run(loteId);
      }
    }
  });

  return { updated };
}

export function parseImpresionesExcel(buffer: Buffer): ImpresionesParseResult {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    throw new Error('El archivo Excel está vacío o no contiene datos válidos.');
  }

  const headText = buffer.subarray(0, 256).toString('utf8').trimStart();
  if (headText.startsWith('%PDF-')) {
    throw new Error('El archivo seleccionado es un PDF, no una hoja de cálculo Excel (.xlsx, .xls o .csv).');
  }
  if (/^<!doctype\s+html|^<html/i.test(headText)) {
    throw new Error(
      'El archivo parece ser una página HTML guardada con extensión Excel. Ábrelo y guárdalo como Libro de Excel (.xlsx) o CSV antes de subirlo.'
    );
  }
  if (headText.startsWith('{') && headText.includes('"')) {
    throw new Error('El archivo seleccionado contiene formato JSON y no es una hoja de cálculo Excel válida.');
  }

  let workbook: XLSX.WorkBook;
  try {
    workbook = xlsxLib.read(buffer, { type: 'buffer', cellDates: false });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message.toLowerCase() : '';
    if (rawMsg.includes('password') || rawMsg.includes('encrypt')) {
      throw new Error('El archivo Excel está protegido con contraseña. Retira la contraseña e intenta nuevamente.');
    }
    throw new Error(
      'No se pudo leer el archivo Excel porque está dañado, mal formateado o tiene un formato incompatible (.xlsx, .xls o .csv).'
    );
  }

  if (!workbook || !Array.isArray(workbook.SheetNames) || workbook.SheetNames.length === 0) {
    throw new Error('El archivo Excel no contiene hojas de cálculo válidas.');
  }

  const isDate1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  let selectedMatrix: unknown[][] | null = null;
  let mapping: ColumnMapping | null = null;
  let totalNonEmptyRows = 0;

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    let matrix: unknown[][];
    try {
      matrix = xlsxLib.utils.sheet_to_json(sheet, { header: 1, defval: '' }) as unknown[][];
    } catch {
      continue;
    }
    if (!Array.isArray(matrix)) continue;
    const nonEmpty = matrix.filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? '').trim() !== ''));
    totalNonEmptyRows += nonEmpty.length;
    const detected = detectColumns(matrix);
    if (detected) {
      selectedMatrix = matrix;
      mapping = detected;
      break;
    }
  }

  if (totalNonEmptyRows === 0) {
    throw new Error('El archivo Excel no contiene datos en ninguna de sus hojas.');
  }

  if (!selectedMatrix || !mapping) {
    throw new Error(
      'Estructura de Excel incompatible: no se encontraron las columnas requeridas (Usuario/Servidor e Impresora, además de Páginas y Fecha). Verifica que la primera tabla del archivo tenga encabezados claros.'
    );
  }

  const users = buildUserLookupIndex();
  const rows: ParsedImpresionRow[] = [];
  const printerSet = new Set<string>();
  let totalPaginas = 0;
  let filasVinculadas = 0;

  for (let r = mapping.headerRowIndex + 1; r < selectedMatrix.length; r++) {
    const row = selectedMatrix[r];
    if (!Array.isArray(row)) continue;

    const rawUsuario = mapping.usuarioIdx !== -1 ? String(row[mapping.usuarioIdx] ?? '').trim() : '';
    const rawCedula = mapping.cedulaIdx !== -1 ? String(row[mapping.cedulaIdx] ?? '').trim() : '';
    const rawCorreo = mapping.correoIdx !== -1 ? String(row[mapping.correoIdx] ?? '').trim() : '';
    const rawImpresora = mapping.impresoraIdx !== -1 ? String(row[mapping.impresoraIdx] ?? '').trim() : '';

    // Skip empty or summary total lines
    if (!rawImpresora && !rawUsuario && !rawCedula && !rawCorreo) continue;
    const normUserCheck = normalizeText(rawUsuario);
    if ((normUserCheck === 'total' || normUserCheck === 'subtotal' || normUserCheck === 'total general') && !rawImpresora) {
      continue;
    }

    const impresora = (rawImpresora || 'Impresora no especificada').slice(0, 120);
    const usuarioReporte = (rawUsuario || rawCorreo || rawCedula || 'Sin usuario').slice(0, 140);
    const cedulaReporte = normalizeDigits(rawCedula).slice(0, 20);
    const correoReporte = rawCorreo.slice(0, 140);
    const documento =
      mapping.documentoIdx !== -1 ? String(row[mapping.documentoIdx] ?? '').trim().slice(0, 220) : '';
    const fecha = mapping.fechaIdx !== -1 ? formatExcelDate(row[mapping.fechaIdx], isDate1904) : '';

    let paginas = 0;
    if (mapping.paginasIdx !== -1) {
      paginas = parseIntSafe(row[mapping.paginasIdx], 0);
    } else if (mapping.paginasBnIdx !== -1 || mapping.paginasColorIdx !== -1) {
      const bn = mapping.paginasBnIdx !== -1 ? parseIntSafe(row[mapping.paginasBnIdx], 0) : 0;
      const color = mapping.paginasColorIdx !== -1 ? parseIntSafe(row[mapping.paginasColorIdx], 0) : 0;
      paginas = bn + color;
    } else {
      paginas = 1;
    }

    const copias = mapping.copiasIdx !== -1 ? Math.max(1, parseIntSafe(row[mapping.copiasIdx], 1)) : 1;

    const usuarioId = findMatchingUserId(users, {
      usuario: usuarioReporte,
      cedula: cedulaReporte,
      correo: correoReporte,
    });

    if (usuarioId !== null) filasVinculadas += 1;
    totalPaginas += paginas;
    printerSet.add(impresora);

    rows.push({
      usuario_id: usuarioId,
      usuario_reporte: usuarioReporte,
      cedula_reporte: cedulaReporte,
      correo_reporte: correoReporte,
      impresora,
      documento,
      paginas,
      copias,
      fecha,
    });
  }

  if (rows.length === 0) {
    throw new Error('El archivo Excel no contiene filas de impresiones válidas debajo de los encabezados.');
  }

  return {
    rows,
    totalPaginas,
    filasVinculadas,
    impresorasDetectadas: Array.from(printerSet).sort((a, b) => a.localeCompare(b, 'es')),
  };
}
