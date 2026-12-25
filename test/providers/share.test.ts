import { describe, it, expect } from "vitest";
import {
  LocalTunnelShare,
  normalizeShareSubdomain,
} from "../../src/providers/share/localtunnel.js";

describe("localtunnel subdomain validation", () => {
  it("normalizes a valid project name", () => {
    expect(normalizeShareSubdomain("  My-App  ")).toBe("my-app");
    expect(normalizeShareSubdomain("a")).toBe("a");
    expect(normalizeShareSubdomain("app123")).toBe("app123");
  });

  it.each([
    ["empty", ""],
    ["path traversal", "../../etc/passwd"],
    ["slash", "my/app"],
    ["space", "my app"],
    ["dot", "my.app"],
    ["leading hyphen", "-app"],
    ["trailing hyphen", "app-"],
    ["too long", "a".repeat(64)],
    ["shell metacharacters", "app;rm -rf /"],
  ])("rejects %s", (_label, name) => {
    expect(() => normalizeShareSubdomain(name)).toThrow(/Invalid tunnel subdomain/);
  });

  it("refuses to start a tunnel for an invalid subdomain", async () => {
    const provider = new LocalTunnelShare();
    await expect(
      provider.start({
        projectName: "../../etc",
        port: 3000,
        subdomain: "ignored",
      } as never),
    ).rejects.toThrow(/Invalid tunnel subdomain/);
  });
});
