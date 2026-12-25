import { describe, it, expect } from "vitest";
import {
  parseAuditJson,
  parseBunAuditJson,
  parseNpmAuditJson,
  normalizeSeverity,
} from "../../src/security/cve.js";

describe("normalizeSeverity", () => {
  it("maps npm, Bun and Composer severities", () => {
    expect(normalizeSeverity("critical")).toBe("critical");
    expect(normalizeSeverity("HIGH")).toBe("high");
    expect(normalizeSeverity("moderate")).toBe("moderate");
    expect(normalizeSeverity("medium")).toBe("moderate");
    expect(normalizeSeverity("info")).toBe("low");
    expect(normalizeSeverity(undefined)).toBe("moderate");
  });
});

describe("npm audit JSON", () => {
  it("parses npm v7+ vulnerabilities and skips transitive string links", () => {
    const findings = parseNpmAuditJson(
      {
        vulnerabilities: {
          "left-pad": {
            range: "<1.0.0",
            severity: "high",
            via: [
              "some-transitive-package",
              {
                name: "left-pad",
                title: "Prototype pollution",
                severity: "high",
                range: "<1.0.0",
                url: "https://example.invalid/advisory",
                fixAvailable: { name: "left-pad", version: "1.0.1" },
              },
            ],
          },
        },
      },
      "npm audit",
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      package: "left-pad",
      installed: "<1.0.0",
      fixedIn: "left-pad@1.0.1",
      severity: "high",
      title: "Prototype pollution",
      url: "https://example.invalid/advisory",
      via: "npm audit",
    });
  });

  it("parses legacy advisories", () => {
    const findings = parseNpmAuditJson(
      {
        advisories: {
          "1234": {
            module_name: "lodash",
            title: "Prototype pollution",
            severity: "moderate",
            vulnerable_versions: "<4.17.21",
            patched_versions: ">=4.17.21",
          },
        },
      },
      "npm audit",
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      package: "lodash",
      installed: "<4.17.21",
      fixedIn: ">=4.17.21",
      severity: "moderate",
    });
  });

  it("ignores malformed values instead of throwing", () => {
    expect(parseNpmAuditJson(null, "npm audit")).toEqual([]);
    expect(parseNpmAuditJson({ vulnerabilities: { x: "not-an-object" } }, "npm audit")).toEqual([]);
  });
});

describe("bun audit JSON", () => {
  // Shape verified against `bun audit --json`: a top-level object keyed by
  // package name, with each value an array of advisory objects.
  const sample = {
    "cross-spawn": [
      {
        id: 1,
        title: "Regular Expression Denial of Service",
        severity: "high",
        vulnerable_versions: "<7.0.5",
        patched_versions: ">=7.0.5",
        url: "https://example.invalid/bun-advisory",
      },
    ],
  };

  it("parses the top-level package map", () => {
    const findings = parseBunAuditJson(sample, "bun audit");
    expect(findings).toEqual([
      {
        package: "cross-spawn",
        installed: "<7.0.5",
        fixedIn: ">=7.0.5",
        severity: "high",
        title: "Regular Expression Denial of Service",
        url: "https://example.invalid/bun-advisory",
        via: "bun audit",
      },
    ]);
  });

  it("auto-detects Bun's shape in parseAuditJson", () => {
    expect(parseAuditJson(sample, "bun audit")).toEqual(parseBunAuditJson(sample, "bun audit"));
  });

  it("does not mistake the Bun shape for npm's", () => {
    // The regression: the npm parser returned zero findings for every Bun project.
    expect(parseNpmAuditJson(sample, "bun audit")).toEqual([]);
    expect(parseAuditJson(sample, "bun audit")).toHaveLength(1);
  });

  it("handles an empty Bun audit report", () => {
    expect(parseAuditJson({}, "bun audit")).toEqual([]);
  });
});
