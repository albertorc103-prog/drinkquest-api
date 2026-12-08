import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuthPermission } from '../auth/permissions/auth-permission.enum';
import { detectUploadContent } from './upload-mime.util';
import {
  assertUploadFolderAuthorized,
  canUploadToFolder,
  UPLOAD_FOLDERS,
} from './upload-folder-auth.util';
import { UploadsController } from './uploads.controller';

const jpegBuf = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
]);

describe('Upload MIME FASE 4.1', () => {
  it('TEST 15: JPEG válido → PASS', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    const r = detectUploadContent(jpeg, 'image/jpeg', 'avatars');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.mime).toBe('image/jpeg');
  });

  it('TEST 16: MIME image/jpeg con contenido no imagen → FAIL', () => {
    const fake = Buffer.from('<html>not image</html>');
    const r = detectUploadContent(fake, 'image/jpeg', 'feed');
    expect(r.ok).toBe(false);
  });

  it('TEST 18: SVG/HTML → FAIL', () => {
    const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(detectUploadContent(svg, 'image/svg+xml', 'feed').ok).toBe(false);
  });
});

describe('Upload folder authorization matrix (SEC-7A-11)', () => {
  it('matriz rol × carpeta alineada con Android 2.0.6 y permisos efectivos', () => {
    const user = { role: Role.USER, permissions: [] as string[] };
    const bar = {
      role: Role.BAR,
      permissions: [AuthPermission.MANAGE_BAR, AuthPermission.MANAGE_PROMOTIONS],
    };
    const admin = {
      role: Role.ADMIN,
      permissions: [
        AuthPermission.MANAGE_USERS,
        AuthPermission.MANAGE_BARS,
        AuthPermission.MANAGE_PROMOTIONS,
        AuthPermission.MODERATE_CONTENT,
        AuthPermission.MANAGE_SUBSCRIPTIONS,
        AuthPermission.VIEW_ANALYTICS,
      ],
    };
    const superAdmin = { role: Role.SUPER_ADMIN, permissions: [AuthPermission.ALL] };

    for (const folder of ['avatars', 'chat', 'feed', 'drinks'] as const) {
      expect(canUploadToFolder(user, folder)).toBe(true);
      expect(canUploadToFolder(bar, folder)).toBe(true);
    }
    expect(canUploadToFolder(user, 'promotions')).toBe(false);
    expect(canUploadToFolder(user, 'medals')).toBe(false);
    expect(canUploadToFolder(bar, 'promotions')).toBe(true);
    expect(canUploadToFolder(bar, 'medals')).toBe(false);
    expect(canUploadToFolder(admin, 'promotions')).toBe(true);
    expect(canUploadToFolder(admin, 'medals')).toBe(true);
    expect(canUploadToFolder(admin, 'drinks')).toBe(true);
    expect(canUploadToFolder(superAdmin, 'medals')).toBe(true);

    expect(() => assertUploadFolderAuthorized(user, 'promotions')).toThrow(ForbiddenException);
    expect(() => assertUploadFolderAuthorized(user, 'medals')).toThrow(ForbiddenException);
    expect(() => assertUploadFolderAuthorized(bar, 'medals')).toThrow(ForbiddenException);
    expect(UPLOAD_FOLDERS).toEqual(['avatars', 'chat', 'feed', 'drinks', 'promotions', 'medals']);
  });

  it('ADMIN sin MODERATE_CONTENT/MANAGE_BARS no puede medals; sin MANAGE_PROMOTIONS no puede promotions', () => {
    const limitedAdmin = {
      role: Role.ADMIN,
      permissions: [AuthPermission.VIEW_ANALYTICS],
    };
    expect(canUploadToFolder(limitedAdmin, 'medals')).toBe(false);
    expect(canUploadToFolder(limitedAdmin, 'promotions')).toBe(false);
    expect(canUploadToFolder(limitedAdmin, 'avatars')).toBe(true);
  });
});

describe('UploadsController ownership + auth-before-storage', () => {
  function lifecycleMock() {
    return {
      ensureActiveOnUpload: jest.fn().mockResolvedValue(undefined),
      assertAttachable: jest.fn().mockResolvedValue(undefined),
    };
  }

  function deletionMock() {
    return {
      enqueueKeys: jest.fn().mockResolvedValue(1),
    };
  }

  function prismaWithTx(uploadAsset: Record<string, unknown>) {
    const prisma: any = { uploadAsset };
    prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
    return prisma;
  }

  it('TEST 19: objectKey cliente → rechazado', async () => {
    const ctrl = new UploadsController({} as any, {} as any, lifecycleMock() as any, deletionMock() as any);
    await expect(
      ctrl.direct(
        { sub: 'u1', role: Role.USER } as any,
        { buffer: jpegBuf, mimetype: 'image/jpeg' },
        'avatars',
        'evil/key.jpg',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('carpeta desconocida → 400 sin tocar storage', async () => {
    const storage = { uploadObject: jest.fn(), deleteObjectsBestEffort: jest.fn() };
    const prisma = { uploadAsset: { create: jest.fn() } };
    const ctrl = new UploadsController(storage as any, prisma as any, {} as any, {} as any);
    await expect(
      ctrl.direct(
        { sub: 'u1', role: Role.USER } as any,
        { buffer: jpegBuf, mimetype: 'image/jpeg' },
        'admin-secrets',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.uploadObject).not.toHaveBeenCalled();
    expect(prisma.uploadAsset.create).not.toHaveBeenCalled();
  });

  it('USER a promotions/medals → 403 y cero escrituras storage/uploadAsset', async () => {
    const storage = { uploadObject: jest.fn(), deleteObjectsBestEffort: jest.fn() };
    const prisma = { uploadAsset: { create: jest.fn() } };
    const ctrl = new UploadsController(storage as any, prisma as any, {} as any, {} as any);
    for (const folder of ['promotions', 'medals'] as const) {
      await expect(
        ctrl.direct(
          { sub: 'u1', role: Role.USER, permissions: [] } as any,
          { buffer: jpegBuf, mimetype: 'image/jpeg' },
          folder,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(storage.uploadObject).not.toHaveBeenCalled();
    expect(prisma.uploadAsset.create).not.toHaveBeenCalled();
  });

  it('BAR a medals → 403 sin storage; BAR a promotions/drinks → pasa autorización', async () => {
    const storage = {
      uploadObject: jest.fn(async () => ({
        key: 'promotions/b1/x.jpg',
        publicUrl: 'https://cdn.example/promotions/b1/x.jpg',
      })),
      deleteObjectsBestEffort: jest.fn(),
    };
    const prisma = prismaWithTx({
      create: jest.fn(async (args: any) => ({ id: 'up-1', ...args.data })),
    });
    const ctrl = new UploadsController(
      storage as any,
      prisma as any,
      lifecycleMock() as any,
      deletionMock() as any,
    );
    const barUser = {
      sub: 'b1',
      role: Role.BAR,
      permissions: [AuthPermission.MANAGE_BAR, AuthPermission.MANAGE_PROMOTIONS],
    } as any;

    await expect(
      ctrl.direct(barUser, { buffer: jpegBuf, mimetype: 'image/jpeg' }, 'medals'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.uploadObject).not.toHaveBeenCalled();

    await expect(
      ctrl.direct(barUser, { buffer: jpegBuf, mimetype: 'image/jpeg' }, 'promotions'),
    ).resolves.toMatchObject({ id: 'up-1' });
    expect(storage.uploadObject).toHaveBeenCalledTimes(1);
  });

  it('cargas legítimas USER avatars/feed/chat/drinks no generan rechazo de carpeta', async () => {
    const storage = {
      uploadObject: jest.fn(async (_folder: string) => ({
        key: 'avatars/u1/x.jpg',
        publicUrl: 'https://cdn.example/avatars/u1/x.jpg',
      })),
      deleteObjectsBestEffort: jest.fn(),
    };
    const prisma = prismaWithTx({
      create: jest.fn(async (args: any) => ({ id: 'up-legit', ...args.data })),
    });
    const ctrl = new UploadsController(
      storage as any,
      prisma as any,
      lifecycleMock() as any,
      deletionMock() as any,
    );
    for (const folder of ['avatars', 'feed', 'chat', 'drinks'] as const) {
      storage.uploadObject.mockClear();
      prisma.uploadAsset.create.mockClear();
      await expect(
        ctrl.direct(
          { sub: 'u1', role: Role.USER, permissions: [] } as any,
          { buffer: jpegBuf, mimetype: 'image/jpeg' },
          folder,
        ),
      ).resolves.toMatchObject({ id: 'up-legit' });
      expect(storage.uploadObject).toHaveBeenCalledTimes(1);
      expect(prisma.uploadAsset.create).toHaveBeenCalledTimes(1);
    }
  });

  it('vía alternativa objectKey/key manipulada no escribe en storage', async () => {
    const storage = { uploadObject: jest.fn(), deleteObjectsBestEffort: jest.fn() };
    const prisma = { uploadAsset: { create: jest.fn() } };
    const ctrl = new UploadsController(storage as any, prisma as any, {} as any, {} as any);
    await expect(
      ctrl.direct(
        { sub: 'u1', role: Role.USER } as any,
        { buffer: jpegBuf, mimetype: 'image/jpeg' },
        'avatars',
        undefined,
        'evil/key.jpg',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.uploadObject).not.toHaveBeenCalled();
  });

  it('si falla uploadAsset.create encola lifecycle/outbox (sin DeleteObject directo)', async () => {
    const storage = {
      uploadObject: jest.fn(async () => ({
        key: 'avatars/u1/orphan.jpg',
        publicUrl: 'https://cdn.example/avatars/u1/orphan.jpg',
      })),
      deleteObjectsBestEffort: jest.fn(async () => ({ deleted: 1, failed: 0 })),
    };
    const prisma = prismaWithTx({
      create: jest.fn(async () => {
        throw new Error('db unavailable');
      }),
    });
    const deletion = deletionMock();
    const ctrl = new UploadsController(
      storage as any,
      prisma as any,
      lifecycleMock() as any,
      deletion as any,
    );
    await expect(
      ctrl.direct(
        { sub: 'u1', role: Role.USER, permissions: [] } as any,
        { buffer: jpegBuf, mimetype: 'image/jpeg' },
        'avatars',
      ),
    ).rejects.toThrow(/db unavailable/);
    expect(storage.uploadObject).toHaveBeenCalledTimes(1);
    expect(storage.deleteObjectsBestEffort).not.toHaveBeenCalled();
    expect(deletion.enqueueKeys).toHaveBeenCalledWith(
      expect.anything(),
      ['avatars/u1/orphan.jpg'],
      'u1',
      'upload_register_failed',
    );
  });

  it('ADMIN/SUPER_ADMIN con permisos efectivos: medals/promotions OK; ADMIN limitado rechazado', async () => {
    const storage = {
      uploadObject: jest.fn(async () => ({
        key: 'medals/a1/x.jpg',
        publicUrl: 'https://cdn.example/medals/a1/x.jpg',
      })),
      deleteObjectsBestEffort: jest.fn(),
    };
    const prisma = prismaWithTx({
      create: jest.fn(async (args: any) => ({ id: 'up-admin', ...args.data })),
    });
    const ctrl = new UploadsController(
      storage as any,
      prisma as any,
      lifecycleMock() as any,
      deletionMock() as any,
    );

    await expect(
      ctrl.direct(
        {
          sub: 'a1',
          role: Role.ADMIN,
          permissions: [AuthPermission.MODERATE_CONTENT, AuthPermission.MANAGE_PROMOTIONS],
        } as any,
        { buffer: jpegBuf, mimetype: 'image/jpeg' },
        'medals',
      ),
    ).resolves.toMatchObject({ id: 'up-admin' });

    await expect(
      ctrl.direct(
        {
          sub: 'sa1',
          role: Role.SUPER_ADMIN,
          permissions: [AuthPermission.ALL],
        } as any,
        { buffer: jpegBuf, mimetype: 'image/jpeg' },
        'promotions',
      ),
    ).resolves.toMatchObject({ id: 'up-admin' });

    storage.uploadObject.mockClear();
    await expect(
      ctrl.direct(
        { sub: 'a2', role: Role.ADMIN, permissions: [AuthPermission.VIEW_ANALYTICS] } as any,
        { buffer: jpegBuf, mimetype: 'image/jpeg' },
        'medals',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.uploadObject).not.toHaveBeenCalled();
  });

  it('TEST 21: USER A delete upload USER B → FAIL', async () => {
    const prisma = prismaWithTx({
      findUnique: jest.fn(async () => ({
        id: 'up1',
        ownerUserId: 'b',
        objectKey: 'avatars/b/x.jpg',
      })),
      delete: jest.fn(),
    });
    const storage = { deleteObjectsBestEffort: jest.fn() };
    const deletion = deletionMock();
    const ctrl = new UploadsController(
      storage as any,
      prisma as any,
      lifecycleMock() as any,
      deletion as any,
    );
    await expect(ctrl.deleteOwned({ sub: 'a' } as any, 'up1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.uploadAsset.delete).not.toHaveBeenCalled();
    expect(deletion.enqueueKeys).not.toHaveBeenCalled();
  });

  it('delete propio → encola outbox (sin DeleteObject directo)', async () => {
    const prisma = prismaWithTx({
      findUnique: jest.fn(async () => ({
        id: 'up1',
        ownerUserId: 'a',
        objectKey: 'avatars/a/x.jpg',
      })),
      delete: jest.fn(async () => ({})),
    });
    const storage = { deleteObjectsBestEffort: jest.fn() };
    const deletion = deletionMock();
    const ctrl = new UploadsController(
      storage as any,
      prisma as any,
      lifecycleMock() as any,
      deletion as any,
    );
    await expect(ctrl.deleteOwned({ sub: 'a' } as any, 'up1')).resolves.toEqual({
      ok: true,
      deletion: 'enqueued',
    });
    expect(prisma.uploadAsset.delete).toHaveBeenCalled();
    expect(deletion.enqueueKeys).toHaveBeenCalledWith(
      prisma,
      ['avatars/a/x.jpg'],
      'a',
      'user_upload_delete',
    );
    expect(storage.deleteObjectsBestEffort).not.toHaveBeenCalled();
  });

  it('upload inexistente → 404', async () => {
    const prisma = prismaWithTx({
      findUnique: jest.fn(async () => null),
      delete: jest.fn(),
    });
    const ctrl = new UploadsController(
      {} as any,
      prisma as any,
      lifecycleMock() as any,
      deletionMock() as any,
    );
    await expect(ctrl.deleteOwned({ sub: 'a' } as any, 'missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
