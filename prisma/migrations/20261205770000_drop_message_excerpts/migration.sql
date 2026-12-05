-- Message notifications no longer quote the message (PRIV-04). Rewrite the existing ones, so no
-- excerpt stays in the notification list or goes out in a digest that has not been sent yet.
-- Same text as messageNotificationText (src/server/messaging.ts). Rows that already have it are
-- left alone, so running this again only touches notifications that still carry an excerpt.
UPDATE "Notification" AS n
SET "text" = COALESCE((SELECT p."displayName" FROM "Profile" AS p WHERE p."userId" = n."actorId"), 'Someone') || ' sent you a message'
WHERE n."type" = 'NEW_MESSAGE'
  AND n."text" IS DISTINCT FROM COALESCE((SELECT p."displayName" FROM "Profile" AS p WHERE p."userId" = n."actorId"), 'Someone') || ' sent you a message';
