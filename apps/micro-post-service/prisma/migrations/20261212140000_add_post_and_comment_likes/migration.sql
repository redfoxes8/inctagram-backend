CREATE TABLE "PostLike" (
  "postId" UUID NOT NULL,
  "userId" TEXT NOT NULL,
  CONSTRAINT "PostLike_pkey" PRIMARY KEY ("postId", "userId"),
  CONSTRAINT "PostLike_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "CommentLike" (
  "commentId" UUID NOT NULL,
  "userId" TEXT NOT NULL,
  CONSTRAINT "CommentLike_pkey" PRIMARY KEY ("commentId", "userId"),
  CONSTRAINT "CommentLike_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "Comment"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
