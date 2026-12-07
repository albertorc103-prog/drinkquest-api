import { ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import {
  hasAnyPermission,
  hasPermission,
} from '../auth/permissions/auth-context.util';

export const UPLOAD_FOLDERS = [
  'avatars',
  'chat',
  'feed',
  'drinks',
  'promotions',
  'medals',
] as const;

export type UploadFolder = (typeof UPLOAD_FOLDERS)[number];

export type UploadAuthSubject = {
  role: Role;
  permissions?: readonly string[];
};

/**
 * Matriz de autorización de carpetas `POST /uploads/direct` (SEC-7A-11).
 *
 * | Carpeta     | USER | BAR | ADMIN/SUPER_ADMIN (permisos efectivos) |
 * |-------------|------|-----|----------------------------------------|
 * | avatars     | sí   | sí  | sí                                     |
 * | chat        | sí   | sí  | sí                                     |
 * | feed        | sí   | sí  | sí                                     |
 * | drinks      | sí*  | sí  | MANAGE_BAR / MANAGE_BARS / *           |
 * | promotions  | no   | sí  | MANAGE_PROMOTIONS / *                  |
 * | medals      | no   | no  | MODERATE_CONTENT / MANAGE_BARS / *     |
 *
 * (*) `drinks` permanece abierto a `Role.USER` porque Android `2.0.6`
 * (`DrinkDetailSheetViewModel`) sube capturas personales a esa carpeta.
 * Las carpetas comerciales/administrativas restringidas son `promotions` y `medals`.
 */
export function isUploadFolder(value: string): value is UploadFolder {
  return (UPLOAD_FOLDERS as readonly string[]).includes(value);
}

export function canUploadToFolder(
  subject: UploadAuthSubject,
  folder: UploadFolder,
): boolean {
  switch (folder) {
    case 'avatars':
    case 'chat':
    case 'feed':
      return true;
    case 'drinks':
      if (subject.role === Role.USER || subject.role === Role.BAR) {
        return true;
      }
      return hasAnyPermission(subject, [
        AuthPermission.MANAGE_BAR,
        AuthPermission.MANAGE_BARS,
        AuthPermission.ALL,
      ]);
    case 'promotions':
      return (
        hasPermission(subject, AuthPermission.MANAGE_PROMOTIONS) ||
        hasPermission(subject, AuthPermission.ALL)
      );
    case 'medals':
      return hasAnyPermission(subject, [
        AuthPermission.MODERATE_CONTENT,
        AuthPermission.MANAGE_BARS,
        AuthPermission.ALL,
      ]);
    default:
      return false;
  }
}

export function assertUploadFolderAuthorized(
  subject: UploadAuthSubject,
  folder: UploadFolder,
): void {
  if (canUploadToFolder(subject, folder)) {
    return;
  }
  throw new ForbiddenException(
    `No tienes permiso para subir archivos a la carpeta "${folder}".`,
  );
}
