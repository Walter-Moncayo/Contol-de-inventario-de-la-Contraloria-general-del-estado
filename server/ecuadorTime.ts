const ECUADOR_TZ = 'America/Guayaquil';

function getEcuadorParts(date: Date = new Date()): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: ECUADOR_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value;
    }
  }

  const hour = map.hour === '24' ? '00' : (map.hour ?? '00');
  return {
    year: map.year ?? '2026',
    month: map.month ?? '01',
    day: map.day ?? '01',
    hour,
    minute: map.minute ?? '00',
    second: map.second ?? '00',
  };
}

/** Returns 'YYYY-MM-DD HH:mm:ss' in Ecuador time (America/Guayaquil, UTC-5). */
export function getEcuadorDateTimeSql(date: Date = new Date()): string {
  const p = getEcuadorParts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** Returns 'YYYY-MM-DD HH:mm' in Ecuador time (America/Guayaquil, UTC-5). */
export function getEcuadorDateTimeShort(date: Date = new Date()): string {
  const p = getEcuadorParts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** Returns 'YYYY-MM-DD' in Ecuador time (America/Guayaquil, UTC-5). */
export function getEcuadorDate(date: Date = new Date()): string {
  const p = getEcuadorParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Returns 'YYYY-MM-DDTHH-mm-ss' in Ecuador time for safe file/object keys. */
export function getEcuadorFileStamp(date: Date = new Date()): string {
  const p = getEcuadorParts(date);
  return `${p.year}-${p.month}-${p.day}T${p.hour}-${p.minute}-${p.second}`;
}

/** Returns 'YYYY-MM-DDTHH:mm:ss-05:00' in Ecuador time. */
export function getEcuadorIsoString(date: Date = new Date()): string {
  const p = getEcuadorParts(date);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}-05:00`;
}
