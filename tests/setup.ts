import { config } from "dotenv";

config({ path: ".env.test", override: true, quiet: true });
// Allow pointing the suite at another database (e.g. a non-default port) without editing .env.test.
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
// The env module caches values on first read; make sure it sees the test configuration.
(process.env as Record<string, string>).NODE_ENV = "test";

// No network in tests: the breached-password lookup (Have I Been Pwned) is replaced by a stub that
// accepts every password. Tests of the lookup inject their own check or a mocked fetch.
const { setBreachedPasswordCheck } = await import("@/server/security/pwned-passwords");
setBreachedPasswordCheck(async () => false);
