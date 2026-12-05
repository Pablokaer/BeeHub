-- Keyset cursor for a conversation's messages: (createdAt, id), so messages written in the
-- same millisecond are neither skipped nor re-sent. The id joins the existing index.
DROP INDEX "Message_conversationId_createdAt_idx";
CREATE INDEX "Message_conversationId_createdAt_id_idx" ON "Message"("conversationId", "createdAt", "id");
