/**
 * Extracción y validación de object keys para uploads DrinkQuest (MinIO/R2).
 *
 * Carpetas personales (URL scrape seguro): avatars / feed / chat.
 * Carpetas de cuenta (outbox de eliminación): también drinks / promotions / medals
 * cuando la titularidad viene de `UploadAsset.ownerUserId`, no de parseo de URL ajena.
 */

export const PERSONAL_FOLDER_PREFIXES = ['avatars/', 'feed/', 'chat/'] as const;

/** Prefijos permitidos en StorageDeletionJob / deleteObject (titularidad vía outbox). */
export const ACCOUNT_DELETION_FOLDER_PREFIXES = [
  'avatars/',
  'feed/',
  'chat/',
  'drinks/',
  'promotions/',
  'medals/',
] as const;

/**
 * Extrae la object key de una URL pública conocida (avatars/..., feed/..., chat/...).
 * No inventa keys ajenas: solo acepta prefijos de carpetas personales por defecto.
 */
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

/** Key segura para borrado diferido post-eliminación de cuenta (todas las carpetas de upload). */
export function isAccountDeletionObjectKey(key: string): boolean {
  const normalized = key.replace(/^\//, '').trim();
  if (!normalized || normalized.includes('..') || normalized.includes('://')) return false;
  return ACCOUNT_DELETION_FOLDER_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** True si urlOrKey apunta al mismo objectKey (key relativa o URL que la contiene). */
export function urlReferencesObjectKey(
  urlOrKey: string | null | undefined,
  objectKey: string,
): boolean {
  if (!urlOrKey || !objectKey) return false;
  const raw = urlOrKey.trim();
  const key = objectKey.replace(/^\//, '').trim();
  if (!raw || !key) return false;
  if (raw === key) return true;
  if (raw.includes(key)) return true;
  const extracted = extractOwnedObjectKey(raw, ACCOUNT_DELETION_FOLDER_PREFIXES);
  return extracted === key;
}

/**
 * Segmento de dueño en keys canónicas `{folder}/{userId}/{uuid}.ext`.
 * Keys legacy de 2 segmentos → null (no se puede afirmar ownership por path).
 */
export function objectKeyOwnerSegment(objectKey: string): string | null {
  const parts = objectKey.replace(/^\//, '').trim().split('/').filter(Boolean);
  if (parts.length < 3) return null;
  return parts[1] || null;
}

/**
 * Si la key es canónica, exige que el segmento coincida con formerUserId.
 * Legacy sin segmento → no bloquea (titularidad debe venir del outbox + rechequeo de refs).
 */
export function isObjectKeyScopedToFormerUser(
  objectKey: string,
  formerUserId: string | null | undefined,
): boolean {
  if (!formerUserId) return true;
  const owner = objectKeyOwnerSegment(objectKey);
  if (!owner) return true;
  return owner === formerUserId;
}
