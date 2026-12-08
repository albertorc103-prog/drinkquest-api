import { PartialType } from '@nestjs/swagger';
import { CreateMagazineEditorialDto } from './create-magazine-editorial.dto';

export class UpdateMagazineEditorialDto extends PartialType(CreateMagazineEditorialDto) {}