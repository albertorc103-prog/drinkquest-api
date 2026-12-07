import { BadRequestException, ParseUUIDPipe, ValidationPipe } from '@nestjs/common';
import { Role } from '@prisma/client';
import { SetUserRoleDto } from './set-user-role.dto';

describe('SetUserRoleDto + ValidationPipe (SEC-7A-02)', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });

  const uuidPipe = new ParseUUIDPipe();

  it.each([Role.USER, Role.BAR, Role.ADMIN, Role.SUPER_ADMIN])(
    'acepta rol válido del enum: %s',
    async (role) => {
      const dto = await pipe.transform(
        { role },
        { type: 'body', metatype: SetUserRoleDto },
      );
      expect(dto).toBeInstanceOf(SetUserRoleDto);
      expect(dto.role).toBe(role);
    },
  );

  it.each([
    { label: 'rol inexistente OWNER', payload: { role: 'OWNER' } },
    { label: 'rol vacío', payload: { role: '' } },
    { label: 'rol en minúsculas (admin)', payload: { role: 'admin' } },
    { label: 'body vacío', payload: {} },
    { label: 'role null', payload: { role: null } },
    { label: 'role numérico con enableImplicitConversion', payload: { role: 1 } },
    { label: 'role booleano con enableImplicitConversion', payload: { role: true } },
    { label: 'role arreglo ["ADMIN"] (evita coerción String(array))', payload: { role: ['ADMIN'] } },
    { label: 'role objeto anidado', payload: { role: { value: 'ADMIN' } } },
  ])('rechaza payload inválido ($label) con 400 BadRequestException', async ({ payload }) => {
    await expect(
      pipe.transform(payload, { type: 'body', metatype: SetUserRoleDto }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    {
      label: 'propiedad extra arbitraria',
      payload: { role: Role.USER, extra: 'forbidden' },
    },
    {
      label: 'intento de inyectar securityVersion o permissions',
      payload: { role: Role.ADMIN, securityVersion: 99, permissions: ['*'] },
    },
    {
      label: 'intento de inyectar id o isAdmin',
      payload: { role: Role.USER, id: '00000000-0000-4000-8000-000000000001', isAdmin: true },
    },
  ])('rechaza propiedades no permitidas ($label) con 400 BadRequestException', async ({ payload }) => {
    await expect(
      pipe.transform(payload, { type: 'body', metatype: SetUserRoleDto }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('ParseUUIDPipe acepta UUID válido y rechaza :id malformado con 400', async () => {
    const valid = '00000000-0000-4000-8000-000000000021';
    await expect(
      uuidPipe.transform(valid, { type: 'param', data: 'id' }),
    ).resolves.toBe(valid);

    await expect(
      uuidPipe.transform('not-a-uuid', { type: 'param', data: 'id' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
