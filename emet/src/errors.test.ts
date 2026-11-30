import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  EmetError,
  exitCodeFor,
  renderError,
  reportCaught,
  takeReportedError,
  toEmetError,
} from "./errors";
import { exitCodes } from "./exit-codes";
import { resolveMode } from "./mode";

describe("EmetError", () => {
  test("carries code, fix and exit code", () => {
    const error = new EmetError("land-usage", "bad", "fix it", exitCodes.usage);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("land-usage");
    expect(error.fix).toBe("fix it");
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe("bad");
  });

  test("defaults to the internal exit code", () => {
    expect(new EmetError("internal", "x", "y").exitCode).toBe(exitCodes.internal);
  });
});

describe("exitCodeFor", () => {
  test("uses the error's exit code", () => {
    expect(exitCodeFor(new EmetError("land-refused", "x", "y", exitCodes.findings))).toBe(1);
  });

  test("maps unknown throws to internal", () => {
    expect(exitCodeFor(new Error("boom"))).toBe(3);
    expect(exitCodeFor("boom")).toBe(3);
  });
});

const plainMode = resolveMode(
  ["--no-input"],
  {},
  {
    stdin: { isTTY: false },
    stdout: { isTTY: false },
    stderr: { isTTY: false },
  },
);

describe("EmetError details", () => {
  test("reason defaults to the code and next to empty", () => {
    const error = new EmetError("usage", "bad", "fix");
    expect(error.reason).toBe("usage");
    expect(error.next).toEqual([]);
  });

  test("carries an explicit reason and next steps", () => {
    const next = [{ command: "emet", argv: ["help"] }];
    const error = new EmetError("invalid-flag-value", "bad", "fix", 2, { reason: "missing", next });
    expect(error.reason).toBe("missing");
    expect(error.next).toEqual(next);
  });
});

describe("renderError", () => {
  test("renders what failed, the cause and the fix", () => {
    const error = new EmetError("usage", "no command\ncause line", "Run `emet help`.");
    expect(renderError(error, plainMode)).toBe("✗ no command\ncause line\nTry: Run `emet help`.");
  });

  test("falls back to the first next step when there is no fix", () => {
    const error = new EmetError("usage", "x", "", 2, {
      next: [{ command: "emet", argv: ["help", "init"] }],
    });
    expect(renderError(error, plainMode)).toBe("✗ x\nTry: emet help init");
  });

  test("caps the output at eight lines and keeps the Try line", () => {
    const message = ["what", ...Array.from({ length: 20 }, (_, index) => `cause ${index}`)].join(
      "\n",
    );
    const lines = renderError(new EmetError("usage", message, "fix"), plainMode).split("\n");
    expect(lines).toHaveLength(8);
    expect(lines.at(-1)).toBe("Try: fix");
  });

  test("shows the stack only with verbose", () => {
    const error = new EmetError("usage", "x", "fix");
    expect(renderError(error, plainMode)).not.toContain("at ");
    expect(renderError(error, plainMode, { verbose: true })).toContain("EmetError");
  });

  test("colors the symbol when asked", () => {
    const error = new EmetError("usage", "x", "fix");
    expect(renderError(error, plainMode, { color: true })).toContain("\u001b[31m✗\u001b[0m");
  });
});

describe("toEmetError", () => {
  test("passes an EmetError through", () => {
    const error = new EmetError("usage", "x", "fix");
    expect(toEmetError(error, 3)).toBe(error);
  });

  test("wraps an Error and a string with the fallback exit code", () => {
    expect(toEmetError(new Error("boom"), 1).exitCode).toBe(1);
    const wrapped = toEmetError("oops", 3);
    expect(wrapped.message).toBe("oops");
    expect(wrapped.code).toBe("internal");
  });
});

describe("reportCaught", () => {
  test("writes the error shape to stderr and returns the exit code", () => {
    const written: string[] = [];
    const original = console.error;
    console.error = (chunk: string): void => {
      written.push(chunk);
    };
    try {
      expect(reportCaught(new EmetError("usage", "bad", "fix", 2), 3)).toBe(2);
      expect(reportCaught(new Error("boom"), 1)).toBe(1);
    } finally {
      console.error = original;
    }
    expect(written.join("")).toContain("bad");
    expect(written.join("")).toContain("Try: fix");
    expect(written.join("")).toContain("boom");
  });
});

describe("module error reporting", () => {
  /** Modules outside CLA-1123's surface that still print the bare message; remove as each is converted. */
  const BARE_CATCH_ALLOWLIST: ReadonlySet<string> = new Set(["land.ts", "guard.ts"]);

  test("no module catches with console.error of the error or its message", () => {
    const pattern =
      /console\.error\(\s*(?:error|err|errorMessage\(error\)|error instanceof Error\b)/;
    const offenders = readdirSync(import.meta.dir)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .filter((file) => !BARE_CATCH_ALLOWLIST.has(file))
      .filter((file) => pattern.test(readFileSync(path.join(import.meta.dir, file), "utf8")));
    expect(offenders).toEqual([]);
  });

  test("reportCaught records the error once for the envelope", () => {
    const original = console.error;
    console.error = (): void => undefined;
    try {
      reportCaught(new EmetError("usage", "bad", "fix", 2), 1);
    } finally {
      console.error = original;
    }
    expect(takeReportedError()?.message).toBe("bad");
    expect(takeReportedError()).toBeUndefined();
  });
});
