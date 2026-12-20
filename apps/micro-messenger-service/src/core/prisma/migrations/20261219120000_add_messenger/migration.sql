CREATE TABLE "Conversation" (
  "id" UUID PRIMARY KEY,
  "participantAId" TEXT NOT NULL,
  "participantBId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastActivityAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeq" BIGINT NOT NULL DEFAULT 0,
  CONSTRAINT "Conversation_pair_check" CHECK ("participantAId" COLLATE "C" < "participantBId" COLLATE "C"),
  CONSTRAINT "Conversation_seq_check" CHECK ("lastSeq" >= 0)
);
CREATE UNIQUE INDEX "Conversation_participantAId_participantBId_key" ON "Conversation" ("participantAId","participantBId");
CREATE INDEX "Conversation_participantAId_lastActivityAt_id_idx" ON "Conversation" ("participantAId","lastActivityAt" DESC,"id" DESC);
CREATE INDEX "Conversation_participantBId_lastActivityAt_id_idx" ON "Conversation" ("participantBId","lastActivityAt" DESC,"id" DESC);
CREATE TABLE "Message" (
  "id" UUID PRIMARY KEY,
  "conversationId" UUID NOT NULL REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "senderId" TEXT NOT NULL,
  "clientMessageId" UUID NOT NULL,
  "seq" BIGINT NOT NULL CHECK ("seq" > 0),
  "text" TEXT NOT NULL CHECK (char_length("text") BETWEEN 1 AND 2000),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "Message_conversationId_seq_key" ON "Message" ("conversationId","seq");
CREATE UNIQUE INDEX "Message_conversationId_senderId_clientMessageId_key" ON "Message" ("conversationId","senderId","clientMessageId");
CREATE TABLE "MessageOutbox" (
  "id" UUID PRIMARY KEY,
  "messageId" UUID NOT NULL REFERENCES "Message"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "payload" JSONB NOT NULL,
  "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "leaseOwner" UUID,
  "leaseUntil" TIMESTAMPTZ(3),
  "failedAt" TIMESTAMPTZ(3),
  "lastErrorCode" TEXT
);
CREATE UNIQUE INDEX "MessageOutbox_messageId_key" ON "MessageOutbox" ("messageId");
CREATE INDEX "MessageOutbox_pending_idx" ON "MessageOutbox" ("availableAt","id") WHERE "failedAt" IS NULL;
