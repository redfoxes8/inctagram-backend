import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AccountType } from '../../../../../core/prisma/client';

export class GetProfileResponseDto {
  @ApiProperty({ description: 'User identifier', example: 'user-id' })
  id: string;

  @ApiProperty({ description: 'Username', example: 'cool_user' })
  username: string;

  @ApiPropertyOptional({
    description: 'First name',
    example: 'John',
    nullable: true,
  })
  firstName: string | null;

  @ApiPropertyOptional({
    description: 'Last name',
    example: 'Doe',
    nullable: true,
  })
  lastName: string | null;

  @ApiPropertyOptional({
    description: 'Date of birth',
    example: '2026-07-04T12:30:00Z',
    nullable: true,
  })
  dateOfBirth: string | null;

  @ApiPropertyOptional({
    description: 'Country',
    example: 'USA',
    nullable: true,
  })
  country: string | null;

  @ApiPropertyOptional({
    description: 'City',
    example: 'New York',
    nullable: true,
  })
  city: string | null;

  @ApiPropertyOptional({
    description: 'About me bio',
    example: 'Web Developer',
    nullable: true,
  })
  aboutMe: string | null;

  @ApiPropertyOptional({
    description: 'Avatar URL',
    example: 'https://cdn.nymbi.org/avatars/file-id.jpg',
    nullable: true,
  })
  avatarUrl: string | null;

  @ApiProperty({
    description: 'Number of followers whose accounts are not deleted',
    example: 0,
  })
  followersCount: number;

  @ApiProperty({
    description: 'Number of followed accounts that are not deleted',
    example: 0,
  })
  followingCount: number;

  @ApiPropertyOptional({
    description: 'Whether the authenticated viewer follows this user. Omitted for guests.',
  })
  isFollowing?: boolean;

  @ApiProperty({
    description: 'Number of posts',
    example: 42,
  })
  postsCount: number;

  @ApiProperty({
    description: 'Account type',
    example: AccountType.PERSONAL,
    enum: AccountType,
  })
  accountType: AccountType;
}
