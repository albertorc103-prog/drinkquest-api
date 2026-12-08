import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ReportStatus } from '@prisma/client';
import { ResolveReportDto } from '../../modules/admin/dto/resolve-report.dto';
import { SetBarMenuDto } from '../../modules/bars/dto/set-bar-menu.dto';
import { UpdateBarProfileDto } from '../../modules/bars/dto/update-bar-profile.dto';
import { ALLOWED_REACTION_EMOJI_LIST } from '../../modules/chat/chat-reaction-emojis.constant';
import { CreateGroupChatDto } from '../../modules/chat/dto/create-group-chat.dto';
import { MarkChatMessageReadDto } from '../../modules/chat/dto/mark-chat-message-read.dto';
import { OpenChatRoomDto } from '../../modules/chat/dto/open-chat-room.dto';
import { SendChatMessageDto } from '../../modules/chat/dto/send-chat-message.dto';
import { ToggleChatReactionDto } from '../../modules/chat/dto/toggle-chat-reaction.dto';
import { CreateFeedCommentDto } from '../../modules/feed/dto/create-feed-comment.dto';
import { CreateFeedPostDto } from '../../modules/feed/dto/create-feed-post.dto';
import { BlockUserDto } from '../../modules/friends/dto/block-user.dto';
import { SendFriendRequestDto } from '../../modules/friends/dto/send-friend-request.dto';
import { CreateMagazineEditorialDto } from '../../modules/magazine/dto/create-magazine-editorial.dto';
import { UpdateMagazineEditorialDto } from '../../modules/magazine/dto/update-magazine-editorial.dto';
import { MarkCategoryReadDto } from '../../modules/notifications/dto/mark-category-read.dto';
import {
  JoinRoomDto,
  ReadMessageWsDto,
  ReadRoomDto,
  SendMessageWsDto,
  ToggleReactionWsDto,
  TypingDto,
} from '../../sockets/dto/chat-gateway.dto';

/**
 * SEC-7A-06 — Validación estricta DTO HTTP + WS (ValidationPipe global/gateway).
 * Sin arrancar Nest ni tocar servicios reales: solo pipe + metatype.
 */
describe('SEC-7A-06 DTO ValidationPipe (HTTP + WS)', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });

  const UUID = '00000000-0000-4000-8000-000000000001';
  const UUID2 = '00000000-0000-4000-8000-000000000002';

  async function accept(metatype: new (...args: never[]) => unknown, payload: unknown) {
    return pipe.transform(payload, { type: 'body', metatype });
  }

  async function reject(metatype: new (...args: never[]) => unknown, payload: unknown) {
    await expect(pipe.transform(payload, { type: 'body', metatype })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  }

  describe('bars PATCH /me — UpdateBarProfileDto', () => {
    it('acepta payload legítimo Android (parcial + https + horario)', async () => {
      const dto = (await accept(UpdateBarProfileDto, {
        businessName: 'Bar Neon',
        hasOutdoorSpace: false,
        logoUrl: 'https://cdn.example.com/logo.png',
        latitude: 19.43,
        longitude: -99.13,
        openingHours: {
          days: [{ day: 1, closed: false, open: '18:00', close: '02:00' }],
        },
      })) as UpdateBarProfileDto;
      expect(dto.businessName).toBe('Bar Neon');
      expect(dto.hasOutdoorSpace).toBe(false);
      expect(dto.logoUrl).toMatch(/^https:\/\//i);
    });

    it('acepta null en logoUrl/latitude (omit clear) y "false"→false vía ToBoolean', async () => {
      const dto = (await accept(UpdateBarProfileDto, {
        logoUrl: null,
        latitude: null,
        hasOutdoorSpace: 'false',
      })) as UpdateBarProfileDto;
      expect(dto.logoUrl).toBeNull();
      expect(dto.latitude).toBeNull();
      expect(dto.hasOutdoorSpace).toBe(false);
    });

    it.each([
      { label: 'campo extra', payload: { businessName: 'x', admin: true } },
      { label: 'logo http', payload: { logoUrl: 'http://insecure.example/x.png' } },
      { label: 'logo javascript', payload: { logoUrl: 'javascript:alert(1)' } },
      { label: 'lat fuera de rango', payload: { latitude: 91 } },
      { label: 'lon Infinity', payload: { longitude: Number.POSITIVE_INFINITY } },
      { label: 'bool ambiguo yes', payload: { hasOutdoorSpace: 'yes' } },
      { label: 'openingHours malformado', payload: { openingHours: { days: 'nope' } } },
      { label: 'day inválido', payload: { openingHours: { days: [{ day: 9, closed: true }] } } },
    ])('rechaza $label', async ({ payload }) => {
      await reject(UpdateBarProfileDto, payload);
    });
  });

  describe('bars POST /menu — SetBarMenuDto', () => {
    it('acepta UUID + booleanos (string true/false)', async () => {
      const dto = (await accept(SetBarMenuDto, {
        drinkId: UUID,
        active: 'true',
        featured: '0',
      })) as SetBarMenuDto;
      expect(dto.active).toBe(true);
      expect(dto.featured).toBe(false);
    });

    it.each([
      { drinkId: 'not-uuid', active: true },
      { drinkId: UUID, active: 'yes' },
      { drinkId: UUID, active: true, extra: 1 },
      { drinkId: UUID },
    ])('rechaza inválido %#', async (payload) => {
      await reject(SetBarMenuDto, payload);
    });
  });

  describe('chat HTTP DTOs', () => {
    it('OpenChatRoomDto acepta friendId UUID', async () => {
      const dto = (await accept(OpenChatRoomDto, { friendId: UUID })) as OpenChatRoomDto;
      expect(dto.friendId).toBe(UUID);
    });

    it('CreateGroupChatDto acepta contrato Android', async () => {
      const dto = (await accept(CreateGroupChatDto, {
        name: 'Crew',
        memberIds: [UUID, UUID2],
        description: 'hola',
      })) as CreateGroupChatDto;
      expect(dto.memberIds).toHaveLength(2);
    });

    it('SendChatMessageDto acota audioDurationMs y exige https en media', async () => {
      await expect(
        accept(SendChatMessageDto, {
          body: 'hola',
          audioDurationMs: 1500,
          imageUrl: 'https://cdn.example.com/a.jpg',
        }),
      ).resolves.toBeInstanceOf(SendChatMessageDto);
      await reject(SendChatMessageDto, { imageUrl: 'ftp://x' });
      await reject(SendChatMessageDto, { audioDurationMs: -1 });
      await reject(SendChatMessageDto, { audioDurationMs: 30_001 });
      await reject(SendChatMessageDto, { audioDurationMs: Number.NaN });
    });

    it('ToggleChatReactionDto solo emojis allowlist', async () => {
      await expect(
        accept(ToggleChatReactionDto, { emoji: ALLOWED_REACTION_EMOJI_LIST[0] }),
      ).resolves.toBeInstanceOf(ToggleChatReactionDto);
      await reject(ToggleChatReactionDto, { emoji: '💩' });
      await reject(ToggleChatReactionDto, { emoji: '👍', x: 1 });
    });

    it('MarkChatMessageReadDto roomId opcional UUID', async () => {
      await expect(accept(MarkChatMessageReadDto, {})).resolves.toBeInstanceOf(
        MarkChatMessageReadDto,
      );
      await expect(accept(MarkChatMessageReadDto, { roomId: UUID })).resolves.toMatchObject({
        roomId: UUID,
      });
      await reject(MarkChatMessageReadDto, { roomId: 'bad' });
    });

    it.each([
      [OpenChatRoomDto, { friendId: 'x' }],
      [OpenChatRoomDto, { friendId: UUID, spy: 1 }],
      [CreateGroupChatDto, { name: 'a', memberIds: [UUID] }],
      [CreateGroupChatDto, { name: 'ok', memberIds: [] }],
      [CreateGroupChatDto, { name: 'ok', memberIds: [UUID], avatarUrl: 'http://x' }],
    ])('rechaza chat HTTP inválido %#', async (metatype, payload) => {
      await reject(metatype as new (...args: never[]) => unknown, payload);
    });
  });

  describe('feed / friends / admin / magazine / notifications', () => {
    it('CreateFeedPostDto / CreateFeedCommentDto', async () => {
      await expect(
        accept(CreateFeedPostDto, {
          body: 'brindis',
          taggedUserIds: [UUID],
          imageUrl: 'https://cdn.example.com/p.jpg',
        }),
      ).resolves.toBeInstanceOf(CreateFeedPostDto);
      await reject(CreateFeedPostDto, { taggedUserIds: ['nope'] });
      await reject(CreateFeedPostDto, { body: 'x', role: 'ADMIN' });
      await expect(
        accept(CreateFeedCommentDto, { body: 'nice', parentId: UUID }),
      ).resolves.toBeInstanceOf(CreateFeedCommentDto);
      await reject(CreateFeedCommentDto, { body: '' });
      await reject(CreateFeedCommentDto, {});
    });

    it('friends SendFriendRequestDto / BlockUserDto', async () => {
      await expect(
        accept(SendFriendRequestDto, { receiverId: UUID, message: 'hola' }),
      ).resolves.toBeInstanceOf(SendFriendRequestDto);
      await reject(SendFriendRequestDto, { receiverId: UUID, message: 'x'.repeat(501) });
      await expect(accept(BlockUserDto, { targetId: UUID })).resolves.toBeInstanceOf(BlockUserDto);
      await reject(BlockUserDto, { targetId: UUID, reason: 'x' });
    });

    it('ResolveReportDto enum ReportStatus', async () => {
      await expect(
        accept(ResolveReportDto, {
          status: ReportStatus.RESOLVED,
          adminNotes: 'ok',
        }),
      ).resolves.toBeInstanceOf(ResolveReportDto);
      await reject(ResolveReportDto, { status: 'HACKED' });
      await reject(ResolveReportDto, { status: ReportStatus.OPEN, inject: true });
    });

    it('magazine create/update + imageUrl https estricto', async () => {
      await expect(
        accept(CreateMagazineEditorialDto, {
          section: 'STRONG',
          title: 'Titular',
          teaser: 'Teaser largo',
          published: 'false',
          imageUrl: 'https://cdn.example.com/ed.jpg',
        }),
      ).resolves.toMatchObject({ published: false });
      await reject(CreateMagazineEditorialDto, {
        section: 'STRONG',
        title: 'T',
        teaser: 'Teaser largo',
      });
      await reject(CreateMagazineEditorialDto, {
        section: 'STRONG',
        title: 'Titular',
        teaser: 'Teaser largo',
        imageUrl: 'javascript:alert(1)',
      });
      await reject(CreateMagazineEditorialDto, {
        section: 'STRONG',
        title: 'Titular',
        teaser: 'Teaser largo',
        imageUrl: 'http://insecure.example/x.jpg',
      });
      await expect(
        accept(UpdateMagazineEditorialDto, { title: 'Nuevo título' }),
      ).resolves.toBeInstanceOf(UpdateMagazineEditorialDto);
      await reject(UpdateMagazineEditorialDto, {
        imageUrl: 'data:text/html;base64,xx',
      });
      await reject(UpdateMagazineEditorialDto, { title: 'x', secret: 1 });
    });

    it('MarkCategoryReadDto: omitido OK; inválido 400; alias válidos OK', async () => {
      await expect(accept(MarkCategoryReadDto, {})).resolves.toBeInstanceOf(MarkCategoryReadDto);
      await expect(accept(MarkCategoryReadDto, { category: 'promos' })).resolves.toMatchObject({
        category: 'promos',
      });
      await reject(MarkCategoryReadDto, { category: 'admin' });
      await reject(MarkCategoryReadDto, { category: 'rooftop', extra: 1 });
    });
  });

  describe('WebSocket ChatGateway DTOs', () => {
    it('join_room / read_room / read_message', async () => {
      await expect(accept(JoinRoomDto, { roomId: UUID })).resolves.toBeInstanceOf(JoinRoomDto);
      await reject(JoinRoomDto, { roomId: 'x' });
      await reject(JoinRoomDto, { roomId: UUID, admin: true });
      await expect(accept(ReadRoomDto, { roomId: UUID })).resolves.toBeInstanceOf(ReadRoomDto);
      await expect(accept(ReadMessageWsDto, { messageId: UUID })).resolves.toBeInstanceOf(
        ReadMessageWsDto,
      );
      await reject(ReadMessageWsDto, { messageId: UUID, roomId: 'bad' });
    });

    it('typing: ToBoolean + rechazo ambiguo / sin roomId', async () => {
      await expect(accept(TypingDto, { roomId: UUID, typing: true })).resolves.toMatchObject({
        typing: true,
      });
      await expect(accept(TypingDto, { roomId: UUID, typing: 'false' })).resolves.toMatchObject({
        typing: false,
      });
      await reject(TypingDto, { roomId: UUID, typing: 'yes' });
      await reject(TypingDto, { typing: true });
      await reject(TypingDto, { roomId: '', typing: true });
    });

    it('send_message WS + toggle_reaction', async () => {
      await expect(
        accept(SendMessageWsDto, {
          roomId: UUID,
          text: 'hola',
          imageUrl: 'https://cdn.example.com/m.jpg',
        }),
      ).resolves.toBeInstanceOf(SendMessageWsDto);
      await reject(SendMessageWsDto, { roomId: UUID, imageUrl: 'http://x' });
      await reject(SendMessageWsDto, { roomId: UUID, text: 'x', nested: { a: 1 } });
      await expect(
        accept(ToggleReactionWsDto, {
          messageId: UUID,
          emoji: ALLOWED_REACTION_EMOJI_LIST[1],
        }),
      ).resolves.toBeInstanceOf(ToggleReactionWsDto);
      await reject(ToggleReactionWsDto, { messageId: UUID, emoji: 'xx' });
    });
  });

  describe('ausencia de efectos secundarios (pipe-only)', () => {
    it('payload inválido no produce instancia usable / no muta input original', async () => {
      const original = { drinkId: UUID, active: 'yes', featured: true };
      const snapshot = JSON.stringify(original);
      await reject(SetBarMenuDto, original);
      expect(JSON.stringify(original)).toBe(snapshot);
    });
  });
});
