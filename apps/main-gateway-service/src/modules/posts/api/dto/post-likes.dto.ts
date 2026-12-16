import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class LikeReadDto {
  @ApiProperty({ example: 3, description: 'Number of visible likes' })
  likesCount: number;

  @ApiPropertyOptional({ description: 'Whether the authenticated viewer liked this item' })
  isLiked?: boolean;
}

export class LikeStateDto {
  @ApiProperty({ example: 3, description: 'Number of visible likes' })
  likesCount: number;

  @ApiProperty({ description: 'Whether the authenticated user likes this item' })
  isLiked: boolean;
}
