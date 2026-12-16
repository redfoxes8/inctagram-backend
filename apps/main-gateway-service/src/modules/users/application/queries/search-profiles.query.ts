import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DomainException, DomainExceptionCode } from '../../../../../../../libs/common/src';
import {
  IProfileQueryRepository,
  type ProfileSearchItem,
} from '../../domain/interfaces/user-profile.query-repository.interface';

export const PROFILE_SEARCH_DEFAULT_PAGE_SIZE = 20;
export const PROFILE_SEARCH_MAX_PAGE_SIZE = 100;
export const PROFILE_SEARCH_MAX_USERNAME_LENGTH = 100;
export const PROFILE_SEARCH_MAX_CURSOR_LENGTH = 2048;

type SearchProfilesInput = {
  username: string;
  pageSize?: number;
  cursor?: string;
};

type SearchProfilesPage = {
  items: ProfileSearchItem[];
  nextCursor: string | null;
};

function decodeCursor(input: { cursor: string; username: string }): string {
  try {
    const bytes = Buffer.from(input.cursor, 'base64url');
    if (bytes.toString('base64url') === input.cursor) {
      const value: unknown = JSON.parse(bytes.toString('utf8'));
      if (
        Array.isArray(value) &&
        value.length === 2 &&
        value[0] === input.username &&
        typeof value[1] === 'string' &&
        value[1].length > 0 &&
        !value[1].includes(String.fromCharCode(0))
      ) {
        return value[1];
      }
    }
  } catch {
    // Malformed JSON follows the same error path as an invalid cursor.
  }

  throw new DomainException({
    code: DomainExceptionCode.BadRequest,
    message: 'Invalid profile search cursor',
  });
}

export class SearchProfilesQuery {
  constructor(public readonly input: SearchProfilesInput) {}
}

@QueryHandler(SearchProfilesQuery)
export class SearchProfilesHandler implements IQueryHandler<
  SearchProfilesQuery,
  SearchProfilesPage
> {
  constructor(private readonly profiles: IProfileQueryRepository) {}

  public async execute({ input }: SearchProfilesQuery): Promise<SearchProfilesPage> {
    const { username, pageSize = PROFILE_SEARCH_DEFAULT_PAGE_SIZE, cursor } = input;
    if (username.includes(String.fromCharCode(0))) {
      throw new DomainException({
        code: DomainExceptionCode.BadRequest,
        message: 'Invalid username search term',
      });
    }

    const items = await this.profiles.searchByUsername({
      username,
      after: cursor !== undefined ? decodeCursor({ cursor, username }) : null,
      limit: pageSize + 1,
    });

    if (items.length > pageSize) {
      const page = items.slice(0, pageSize);
      const nextCursor = Buffer.from(
        JSON.stringify([username, page[page.length - 1].username]),
      ).toString('base64url');
      return { items: page, nextCursor };
    }

    return { items, nextCursor: null };
  }
}
