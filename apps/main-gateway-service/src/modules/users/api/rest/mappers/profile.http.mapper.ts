import { AccountType } from '../../../../../core/prisma/client';
import { type ProfileViewType } from '../../../domain/interfaces/user-profile.query-repository.interface';

import { GetProfileResponseDto } from '../dto/get-profile.dto';

export class ProfileHttpMapper {
  public static toGetProfile(input: {
    profile: ProfileViewType;
    accountType: AccountType;
    postsCount: number;
    followersCount: number;
    followingCount: number;
    isFollowing?: boolean;
  }): GetProfileResponseDto {
    const { profile, accountType, postsCount, followersCount, followingCount, isFollowing } = input;
    return {
      id: profile.userId,
      username: profile.username,
      firstName: profile.firstName ?? null,
      lastName: profile.lastName ?? null,
      dateOfBirth: profile.dateOfBirth ?? null,
      country: profile.country ?? null,
      city: profile.city ?? null,
      aboutMe: profile.aboutMe ?? null,
      avatarUrl: profile.avatarUrl ?? null,
      followersCount,
      followingCount,
      ...(isFollowing === undefined ? {} : { isFollowing }),
      postsCount,
      accountType,
    };
  }
}
