export type ProfileViewType = {
  userId: string;
  username: string;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  country: string | null;
  city: string | null;
  aboutMe: string | null;
  avatarUrl: string | null;
};

export type ProfileSearchItem = Pick<ProfileViewType, 'userId' | 'username' | 'avatarUrl'>;

export type ProfileSearchFilter = {
  username: string;
  after: string | null;
  limit: number;
};

export abstract class IProfileQueryRepository {
  abstract getProfileByUserId(userId: string): Promise<ProfileViewType | null>;

  abstract searchByUsername(filter: ProfileSearchFilter): Promise<ProfileSearchItem[]>;

  abstract getSummariesByUserIds(userIds: string[]): Promise<ProfileSearchItem[]>;
}
