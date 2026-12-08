import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { FeedPostType } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequireVerifiedEmail } from '../auth/decorators/require-verified-email.decorator';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { CreateFeedCommentDto } from './dto/create-feed-comment.dto';
import { CreateFeedPostDto } from './dto/create-feed-post.dto';
import { FeedService } from './feed.service';

@ApiTags('feed')
@SkipThrottle()
@Controller('feed')
export class FeedController {
  constructor(private readonly feed: FeedService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  list(@CurrentUser() user: JwtPayload, @Query('page') page?: string) {
    return this.feed.feed(parseInt(page ?? '1', 10), 20, user.sub);
  }

  @Get('trending')
  trending() {
    return this.feed.trending();
  }

  @Post('posts')
  @RequireVerifiedEmail()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  create(
    @CurrentUser() user: JwtPayload,
    @Body() body: CreateFeedPostDto,
  ) {
    return this.feed.createPost(
      user.sub,
      body.body,
      body.imageUrl,
      FeedPostType.USER,
      undefined,
      body.taggedBarId,
      body.taggedUserIds,
    );
  }

  /** Operación protectora (contenido propio): OPEN sin email verificado (SEC-7A-13 / D.3.1). */
  @Delete('posts/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Eliminar (soft-delete) una publicación propia' })
  remove(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.feed.softDeletePost(id, user.sub);
  }

  /** Alias POST (mismo estilo que like/share; evita proxies que bloquean DELETE). */
  /** Operación protectora (contenido propio): OPEN sin email verificado (SEC-7A-13 / D.3.1). */
  @Post('posts/:id/delete')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Eliminar publicación propia (alias POST)' })
  removeViaPost(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.feed.softDeletePost(id, user.sub);
  }

  @Post('posts/:id/like')
  @RequireVerifiedEmail()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  like(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.feed.like(id, user.sub);
  }

  @Get('posts/:id/likes')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Listar usuarios que dieron Brindis a la publicación' })
  listLikes(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.feed.listLikes(id);
  }

  @Get('posts/:id/comments')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  listComments(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.feed.listComments(id, user.sub);
  }

  @Post('posts/:id/comments')
  @RequireVerifiedEmail()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  comment(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: CreateFeedCommentDto,
  ) {
    return this.feed.comment(id, user.sub, body.body, body.parentId);
  }

  @Post('posts/:postId/comments/:commentId/like')
  @RequireVerifiedEmail()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Me gusta en un comentario (toggle)' })
  likeComment(
    @CurrentUser() user: JwtPayload,
    @Param('postId', new ParseUUIDPipe({ version: '4' })) postId: string,
    @Param('commentId', new ParseUUIDPipe({ version: '4' })) commentId: string,
  ) {
    return this.feed.likeComment(postId, commentId, user.sub);
  }

  @Post('posts/:id/share')
  @RequireVerifiedEmail()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  share(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.feed.share(id);
  }
}
