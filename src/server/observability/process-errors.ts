import "server-only";
import { logger } from "../logger";
import { reportError } from "./reporter";

type Proc = Pick<NodeJS.Process, "on" | "exit">;

/**
 * Logs and reports an uncaught exception or unhandled promise rejection of a long-running process
 * (the worker), then exits with code 1, as Node.js does by default: the process state is unknown, and
 * the platform restarts it (RUNNING jobs are released by the stuck-job reclaim). A second fatal error
 * while the first is being reported exits at once.
 */
export function installProcessErrorHandlers({ process: proc = process, fields = {} }: { process?: Proc; fields?: Record<string, unknown> } = {}) {
  let handling = false;
  const fatal = (event: string) => async (err: unknown) => {
    if (handling) return proc.exit(1);
    handling = true;
    try {
      logger.error(event, { err, ...fields });
      await reportError(err, { source: "worker", event });
    } finally {
      proc.exit(1);
    }
  };
  proc.on("uncaughtException", fatal("worker.uncaught_exception"));
  proc.on("unhandledRejection", fatal("worker.unhandled_rejection"));
}
