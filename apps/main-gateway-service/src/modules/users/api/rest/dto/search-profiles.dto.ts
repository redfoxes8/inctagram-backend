import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  PROFILE_SEARCH_DEFAULT_PAGE_SIZE,
  PROFILE_SEARCH_MAX_CURSOR_LENGTH,
  PROFILE_SEARCH_MAX_PAGE_SIZE,
  PROFILE_SEARCH_MAX_USERNAME_LENGTH,
} from '../../../application/queries/search-profiles.query';

export class SearchProfilesQueryDto {
  @ApiProperty({ example: 'cool_', minLength: 1, maxLength: PROFILE_SEARCH_MAX_USERNAME_LENGTH })
  @IsString()
  @IsNotEmpty()
  @MaxLength(PROFILE_SEARCH_MAX_USERNAME_LENGTH)
  username: string;

  @ApiPropertyOptional({
    default: PROFILE_SEARCH_DEFAULT_PAGE_SIZE,
    minimum: 1,
    maximum: PROFILE_SEARCH_MAX_PAGE_SIZE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PROFILE_SEARCH_MAX_PAGE_SIZE)
  pageSize?: number;

  @ApiPropertyOptional({
    description: 'Cursor from the previous page for the same username query',
    maxLength: PROFILE_SEARCH_MAX_CURSOR_LENGTH,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(PROFILE_SEARCH_MAX_CURSOR_LENGTH)
  cursor?: string;
}

class ProfileSearchItemDto {
  @ApiProperty({ format: 'uuid' })
  userId: string;

  @ApiProperty({ example: 'cool_user' })
  username: string;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl: string | null;
}

export class SearchProfilesResponseDto {
  @ApiProperty({ type: [ProfileSearchItemDto] })
  items: ProfileSearchItemDto[];

  @ApiProperty({ type: String, nullable: true, description: 'Null on the last or empty page' })
  nextCursor: string | null;
}
