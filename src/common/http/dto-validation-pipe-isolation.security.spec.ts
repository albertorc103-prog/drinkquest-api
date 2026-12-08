import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { SetBarMenuDto } from '../../modules/bars/dto/set-bar-menu.dto';
import { OpenChatRoomDto } from '../../modules/chat/dto/open-chat-room.dto';
import { SendChatMessageDto } from '../../modules/chat/dto/send-chat-message.dto';
import { CreateFeedPostDto } from '../../modules/feed/dto/create-feed-post.dto';
import { CreateMagazineEditorialDto } from '../../modules/magazine/dto/create-magazine-editorial.dto';
import { UpdateMagazineEditorialDto } from '../../modules/magazine/dto/update-magazine-editorial.dto';
import {
  JoinRoomDto,
  SendMessageWsDto,
  TypingDto,
} from '../../sockets/dto/chat-gateway.dto';

/**
 * SEC-7A-06 D.2.1 — ValidationPipe real (mismas opciones que main.ts / ChatGateway)
 * + simulación de “handler” para probar ausencia de efectos secundarios.
 * Sin supertest / sin arrancar backend de producción.
 */
describe('SEC-7A-06 ValidationPipe isolation (sin efectos secundarios)', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });

  const UUID = '00000000-0000-4000-8000-000000000001';

  type Handler = (dto: unknown) => void;

  async function runGuarded(
    metatype: new (...args: never[]) => unknown,
    payload: unknown,
    handler: Handler,
  ): Promise<'ok' | 'rejected'> {
    try {
      const dto = await pipe.transform(payload, { type: 'body', metatype });
      handler(dto);
      return 'ok';
    } catch (err) {
      if (err instanceof BadRequestException) return 'rejected';
      throw err;
    }
  }

  it('menu inválido: 400 de pipe y handler nunca corre', async () => {
    const calls: unknown[] = [];
    const result = await runGuarded(
      SetBarMenuDto,
      { drinkId: UUID, active: 'yes' },
      (dto) => calls.push(dto),
    );
    expect(result).toBe('rejected');
    expect(calls).toHaveLength(0);
  });

  it('menu legítimo: ToBoolean featured "false" → false y handler corre una vez', async () => {
    const calls: unknown[] = [];
    const result = await runGuarded(
      SetBarMenuDto,
      { drinkId: UUID, active: true, featured: 'false' },
      (dto) => calls.push(dto),
    );
    expect(result).toBe('ok');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ featured: false, active: true });
  });

  it('open room: extras / UUID objeto / UUID array → reject sin efecto', async () => {
    const calls: unknown[] = [];
    const handler = (dto: unknown) => calls.push(dto);
    expect(await runGuarded(OpenChatRoomDto, { friendId: UUID, role: 'ADMIN' }, handler)).toBe(
      'rejected',
    );
    expect(await runGuarded(OpenChatRoomDto, { friendId: { id: UUID } }, handler)).toBe(
      'rejected',
    );
    expect(await runGuarded(OpenChatRoomDto, { friendId: [UUID] }, handler)).toBe('rejected');
    expect(calls).toHaveLength(0);
  });

  it('magazine imageUrl javascript/http/data → reject; https OK', async () => {
    const base = {
      section: 'STRONG',
      title: 'Titular OK',
      teaser: 'Teaser suficientemente largo',
    };
    const calls: unknown[] = [];
    const handler = (dto: unknown) => calls.push(dto);
    expect(
      await runGuarded(CreateMagazineEditorialDto, { ...base, imageUrl: 'javascript:alert(1)' }, handler),
    ).toBe('rejected');
    expect(
      await runGuarded(CreateMagazineEditorialDto, { ...base, imageUrl: 'http://x/y.jpg' }, handler),
    ).toBe('rejected');
    expect(
      await runGuarded(UpdateMagazineEditorialDto, { imageUrl: 'data:text/html,x' }, handler),
    ).toBe('rejected');
    expect(calls).toHaveLength(0);
    expect(
      await runGuarded(
        CreateMagazineEditorialDto,
        { ...base, imageUrl: 'https://cdn.example.com/e.jpg', published: '0' },
        handler,
      ),
    ).toBe('ok');
    expect(calls[0]).toMatchObject({ published: false });
  });

  it('WS JoinRoom / Typing / SendMessage: extras y tipos raros sin efecto', async () => {
    const calls: unknown[] = [];
    const handler = (dto: unknown) => calls.push(dto);
    expect(await runGuarded(JoinRoomDto, { roomId: UUID, admin: true }, handler)).toBe('rejected');
    expect(await runGuarded(JoinRoomDto, { roomId: { x: 1 } }, handler)).toBe('rejected');
    expect(await runGuarded(TypingDto, { roomId: UUID, typing: 'yes' }, handler)).toBe('rejected');
    expect(
      await runGuarded(SendMessageWsDto, { roomId: UUID, imageUrl: 'http://x' }, handler),
    ).toBe('rejected');
    expect(calls).toHaveLength(0);

    expect(await runGuarded(TypingDto, { roomId: UUID, typing: 'false' }, handler)).toBe('ok');
    expect(calls[0]).toMatchObject({ typing: false });
  });

  it('números no finitos en audioDurationMs / feed taggedUserIds mal tipado', async () => {
    const calls: unknown[] = [];
    const handler = (dto: unknown) => calls.push(dto);
    expect(
      await runGuarded(SendChatMessageDto, { audioDurationMs: Number.POSITIVE_INFINITY }, handler),
    ).toBe('rejected');
    expect(
      await runGuarded(SendChatMessageDto, { audioDurationMs: Number.NaN }, handler),
    ).toBe('rejected');
    expect(
      await runGuarded(CreateFeedPostDto, { taggedUserIds: UUID }, handler),
    ).toBe('rejected');
    expect(
      await runGuarded(CreateFeedPostDto, { taggedUserIds: [1, 2] }, handler),
    ).toBe('rejected');
    expect(calls).toHaveLength(0);
  });
});
