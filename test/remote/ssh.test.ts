import { describe, it, expect } from "vitest";
import { buildRemoteCommand, RemoteExecutor, shellQuote } from "../../src/remote/ssh.js";

describe("remote shell quoting", () => {
  it("wraps plain values in single quotes", () => {
    expect(shellQuote("/srv/apps/texel-api")).toBe("'/srv/apps/texel-api'");
  });

  it("closes, escapes and reopens around single quotes", () => {
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });

  it("preserves shell metacharacters literally", () => {
    const value = "$(touch /tmp/pwned); rm -rf / && echo `oops`";
    expect(shellQuote(value)).toBe(`'${value}'`);
  });

  it("rejects NUL bytes", () => {
    expect(() => shellQuote("bad\0value")).toThrow(/NUL/);
  });
});

describe("buildRemoteCommand", () => {
  it("quotes the working directory before chaining", () => {
    expect(buildRemoteCommand("orkestra deploy", { cwd: "/srv/a b" })).toBe(
      "cd -- '/srv/a b' && orkestra deploy",
    );
  });

  it("rejects an empty working directory", () => {
    expect(() => buildRemoteCommand("ls", { cwd: "" })).toThrow(/working directory/);
  });

  it("quotes environment values", () => {
    expect(
      buildRemoteCommand("orkestra deploy", {
        env: { APP_ENV: "prod", NOTE: "a'b $HOME" },
      }),
    ).toBe("APP_ENV='prod' NOTE='a'\\''b $HOME' orkestra deploy");
  });

  it("rejects invalid environment variable names", () => {
    expect(() => buildRemoteCommand("ls", { env: { "BAD;NAME": "x" } })).toThrow(
      /environment variable name/,
    );
  });
});

describe("remote target validation", () => {
  const executor = new RemoteExecutor();

  it("rejects a host that starts with a dash", async () => {
    await expect(
      executor.execute({ host: "-oProxyCommand=sh", path: "/srv/app" }, "true"),
    ).rejects.toThrow(/Invalid SSH host/);
  });

  it("rejects shell syntax in a user name", async () => {
    await expect(
      executor.execute({ host: "example.com", user: "deploy;id", path: "/srv/app" }, "true"),
    ).rejects.toThrow(/Invalid SSH user/);
  });

  it("rejects out-of-range ports", async () => {
    await expect(
      executor.execute({ host: "example.com", port: 70000, path: "/srv/app" }, "true"),
    ).rejects.toThrow(/Invalid SSH port/);
  });
});
