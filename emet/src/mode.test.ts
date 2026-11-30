import { describe, expect, test } from "bun:test";

import { resolveMode, type ModeStreams } from "./mode";

const tty: ModeStreams = {
  stdin: { isTTY: true },
  stdout: { isTTY: true },
  stderr: { isTTY: true },
};
const piped: ModeStreams = { stdin: {}, stdout: {}, stderr: {} };

describe("resolveMode", () => {
  test("a human on a TTY is interactive and asked", () => {
    expect(resolveMode([], {}, tty)).toEqual({
      interactive: true,
      format: "text",
      color: true,
      consent: "ask",
      agent: null,
    });
  });

  test("stdin or stderr that is not a TTY is non-interactive", () => {
    expect(resolveMode([], {}, piped).interactive).toBe(false);
    expect(resolveMode([], {}, { ...tty, stdin: {} }).interactive).toBe(false);
    expect(resolveMode([], {}, { ...tty, stderr: {} }).interactive).toBe(false);
    expect(resolveMode([], {}, piped).consent).toBe("refuse");
  });

  test("CLAUDECODE makes a TTY non-interactive and names the agent", () => {
    const mode = resolveMode([], { CLAUDECODE: "1" }, tty);
    expect(mode.interactive).toBe(false);
    expect(mode.agent).toBe("CLAUDECODE");
  });

  test.each(["CODEX_SANDBOX", "CODEX_THREAD_ID", "CODEX_CI", "AI_AGENT"])(
    "%s marks an agent",
    (name) => {
      const mode = resolveMode([], { [name]: "x" }, tty);
      expect(mode.agent).toBe(name);
      expect(mode.interactive).toBe(false);
    },
  );

  test("an agent variable set to 0, false or empty is ignored", () => {
    const env = { CLAUDECODE: "0", AI_AGENT: "false", CODEX_CI: "" };
    expect(resolveMode([], env, tty).agent).toBeNull();
  });

  test("CI makes a TTY non-interactive without naming an agent", () => {
    const mode = resolveMode([], { CI: "true" }, tty);
    expect(mode.interactive).toBe(false);
    expect(mode.agent).toBeNull();
    expect(resolveMode([], { CI: "0" }, tty).interactive).toBe(true);
  });

  test("--yes assumes yes and is non-interactive", () => {
    const mode = resolveMode(["--yes"], {}, tty);
    expect(mode.consent).toBe("assume-yes");
    expect(mode.interactive).toBe(false);
  });

  test("--yes assumes yes even under CI or an agent", () => {
    expect(resolveMode(["--yes"], { CI: "1", CLAUDECODE: "1" }, piped).consent).toBe("assume-yes");
  });

  test("--no-input refuses and outranks --yes", () => {
    expect(resolveMode(["--no-input"], {}, tty)).toMatchObject({
      interactive: false,
      consent: "refuse",
    });
    expect(resolveMode(["--yes", "--no-input"], {}, tty).consent).toBe("refuse");
  });

  test("--json selects the json format and never prompts", () => {
    expect(resolveMode(["--json"], {}, tty)).toMatchObject({
      format: "json",
      interactive: false,
      consent: "refuse",
    });
  });

  test("color follows --no-color, NO_COLOR, FORCE_COLOR and the stdout TTY", () => {
    expect(resolveMode(["--no-color"], {}, tty).color).toBe(false);
    expect(resolveMode([], { NO_COLOR: "1" }, tty).color).toBe(false);
    expect(resolveMode([], {}, piped).color).toBe(false);
    expect(resolveMode([], { FORCE_COLOR: "1" }, piped).color).toBe(true);
  });
});
