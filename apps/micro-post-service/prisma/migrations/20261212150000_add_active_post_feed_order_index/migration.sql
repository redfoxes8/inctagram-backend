-- Matches the feed's global order and excludes soft-deleted posts.
CREATE INDEX CONCURRENTLY "Post_active_feed_order_idx"
ON "Post" ("createdAt" DESC, "id" DESC)
WHERE "deletedAt" IS NULL;
