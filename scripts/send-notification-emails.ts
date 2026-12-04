/** CLI entry for the notification email digest (e.g. from cron): npm run notifications:email. Queues one `send-email` job per recipient; the worker delivers them. */
import "dotenv/config";
import { queueNotificationDigests } from "../src/server/notification-email";

queueNotificationDigests()
  .then((r) => {
    console.log(JSON.stringify({ event: "notifications.email_digest.queued", ...r }));
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
