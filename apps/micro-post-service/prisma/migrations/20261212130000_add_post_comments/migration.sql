ALTER TABLE "post_admin_user_profile" ADD COLUMN "is_banned" BOOLEAN;

UPDATE "post_admin_user_projection_sync"
SET "next_run_at" = LEAST("next_run_at", CURRENT_TIMESTAMP);

CREATE TABLE "Comment" (
  "id" UUID NOT NULL,
  "postId" UUID NOT NULL,
  "parentCommentId" UUID,
  "authorId" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Comment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Comment_postId_id_key" UNIQUE ("postId", "id"),
  CONSTRAINT "Comment_text_length_check" CHECK (char_length("text") BETWEEN 1 AND 300),
  CONSTRAINT "Comment_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Comment_postId_parentCommentId_fkey" FOREIGN KEY ("postId", "parentCommentId")
    REFERENCES "Comment"("postId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "Comment_postId_parentCommentId_idx" ON "Comment" ("postId", "parentCommentId");
CREATE INDEX "Comment_post_page_idx" ON "Comment" ("postId", "createdAt" DESC, "id" DESC);
