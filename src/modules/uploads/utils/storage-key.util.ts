/**
 * Extrae la object key de una URL pública conocida (avatars/..., feed/..., chat/...).
 * No inventa keys ajenas: solo acepta prefijos de carpetas personales.
 */
const PERSONAL_FOLDER_PREFIXES = ['avatars/', 'feed/', 'chat/'] as const;

export function extractOwnedObjectKey(
  urlOrKey: string | null | undefined,
  allowedFolders: readonly string[] = PERSONAL_FOLDER_PREFIXES,
): string | null {
  if (!urlOrKey) return null;
  const raw = urlOrKey.trim();
  if (!raw) return null;

  // Ya es una key relativa.
  for (const folder of allowedFolders) {
    if (raw.startsWith(folder) && !raw.includes('://')) {
      return raw.split('?')[0] ?? raw;
    }
  }

  try {
    const pathname = new URL(raw).pathname.replace(/^\/+/, '');
    for (const folder of allowedFolders) {
      const idx = pathname.indexOf(folder);
      if (idx >= 0) {
        const key = pathname.slice(idx).split('?')[0] ?? '';
        if (key.startsWith(folder)) return key;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function isPersonalObjectKey(key: string): boolean {
  return PERSONAL_FOLDER_PREFIXES.some((prefix) => key.startsWith(prefix));
}
