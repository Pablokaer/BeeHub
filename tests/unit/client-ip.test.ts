import { describe, expect, it } from "vitest";
import { clientIpFrom } from "@/server/security/client-ip";

describe("client IP from X-Forwarded-For", () => {
  it("ignores the header when no proxy is trusted", () => {
    expect(clientIpFrom("203.0.113.9", 0)).toBeUndefined();
    expect(clientIpFrom(null, 1)).toBeUndefined();
  });

  it("takes the entry appended by the trusted proxies, not client-supplied ones", () => {
    // The client sent "1.2.3.4, 5.6.7.8"; the single proxy appended the real address.
    expect(clientIpFrom("1.2.3.4, 5.6.7.8, 198.51.100.7", 1)).toBe("198.51.100.7");
    expect(clientIpFrom("1.2.3.4, 198.51.100.7, 10.0.0.2", 2)).toBe("198.51.100.7");
    expect(clientIpFrom("198.51.100.7", 2)).toBe("198.51.100.7");
  });
});
