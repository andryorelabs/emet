import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";

import { EmetError } from "./errors";
import { exitCodes } from "./exit-codes";
import {
  CANCEL_EXIT_CODE,
  CANCELLED,
  createPromptAdapter,
  isCancelled,
  type PromptMode,
} from "./prompt";

/** Fake input and output streams with a captured transcript. */
function fakeStreams(): { input: PassThrough; output: PassThrough; written: () => string } {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
  return { input, output, written: () => chunks.join("") };
}

/** Writes `keys` to `input` one tick at a time so clack sees each keypress. */
async function press(input: PassThrough, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: one keypress per tick
    await Bun.sleep(5);
    input.write(key);
  }
}

describe("isCancelled", () => {
  test("is true only for the cancel value", () => {
    expect(isCancelled(CANCELLED)).toBe(true);
    expect(isCancelled("")).toBe(false);
    expect(isCancelled(Symbol("other"))).toBe(false);
  });

  test("a cancel exits with the interrupted code", () => {
    expect(CANCEL_EXIT_CODE).toBe(130);
  });
});

describe("none mode", () => {
  test("every prompt throws a usage error naming the flag", async () => {
    const adapter = createPromptAdapter("none", fakeStreams());
    expect(adapter.mode).toBe("none");
    const attempts = [
      adapter.text({ message: "Trunk", flag: "--trunk" }),
      adapter.select({ message: "Tracker", flag: "--tracker", options: [{ value: "github" }] }),
      adapter.confirm({ message: "Shared schema?", flag: "--schema-paths" }),
    ];
    for (const [index, attempt] of attempts.entries()) {
      const flag = ["--trunk", "--tracker", "--schema-paths"][index] ?? "";
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: one assertion per prompt
      const error: unknown = await attempt.catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(EmetError);
      if (!(error instanceof EmetError)) throw new Error("expected an EmetError");
      expect(error.exitCode).toBe(exitCodes.usage);
      expect(error.message).toContain(flag);
      expect(error.fix).toContain(flag);
    }
    adapter.close();
  });

  test("a note is written as plain text", async () => {
    const streams = fakeStreams();
    await createPromptAdapter("none", streams).note("Summary", "trunk: develop");
    expect(streams.written()).toBe("Summary\ntrunk: develop\n");
  });
});

describe("accessible mode", () => {
  test("text shows the explanation and default, and an empty answer takes the default", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("accessible", streams);
    streams.input.write("\n");
    const answer = await adapter.text({
      message: "Trunk",
      flag: "--trunk",
      explanation: "The branch waves land on.",
      defaultValue: "develop",
    });
    adapter.close();
    expect(answer).toBe("develop");
    expect(streams.written()).toBe("The branch waves land on.\nTrunk [develop]: ");
  });

  test("text asks again until validate accepts", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("accessible", streams);
    streams.input.write("bad\n good \n");
    const answer = await adapter.text({
      message: "Name",
      flag: "--name",
      validate: (value) => (value === "good" ? undefined : "Not good."),
    });
    adapter.close();
    expect(answer).toBe("good");
    expect(streams.written()).toBe("Name: Not good.\nName: ");
  });

  test("select numbers the options and takes a number, the default, or asks again", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("accessible", streams);
    streams.input.write("9\nx\n2\n\n");
    const options = [
      { value: "github", label: "GitHub", hint: "issues" },
      { value: "linear" },
    ] as const;
    const first = await adapter.select({
      message: "Tracker",
      flag: "--tracker",
      explanation: "Where tickets live.",
      options,
    });
    const second = await adapter.select({
      message: "Tracker",
      flag: "--tracker",
      options,
      initialValue: "linear",
    });
    adapter.close();
    expect([first, second]).toEqual(["linear", "linear"]);
    expect(streams.written()).toContain(
      "Where tickets live.\nTracker\n  1. GitHub (issues)\n  2. linear\n",
    );
    expect(streams.written()).toContain("Enter a number from 1 to 2.");
    expect(streams.written()).toContain("Choose 1-2 [2]: ");
  });

  test("confirm reads y/n, the default, and asks again on anything else", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("accessible", streams);
    streams.input.write("maybe\nYes\nn\n\n\n");
    const answers = [
      await adapter.confirm({ message: "Go", flag: "--yes", explanation: "Writes files." }),
      await adapter.confirm({ message: "Go", flag: "--yes" }),
      await adapter.confirm({ message: "Go", flag: "--yes", initialValue: true }),
      await adapter.confirm({ message: "Go", flag: "--yes", initialValue: false }),
    ];
    adapter.close();
    expect(answers).toEqual([true, false, true, false]);
    expect(streams.written()).toContain("Answer y or n.");
    expect(streams.written()).toContain("Go [Y/n]: ");
    expect(streams.written()).toContain("Go [y/N]: ");
  });

  test("a closed input is a cancel, and so is every later prompt", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("accessible", streams);
    streams.input.end();
    expect(await adapter.text({ message: "Trunk", flag: "--trunk" })).toBe(CANCELLED);
    expect(
      await adapter.select({ message: "T", flag: "--tracker", options: [{ value: "github" }] }),
    ).toBe(CANCELLED);
    expect(await adapter.confirm({ message: "Go", flag: "--yes" })).toBe(CANCELLED);
    adapter.close();
  });

  test("an input closed before the adapter exists is a cancel", async () => {
    const streams = fakeStreams();
    streams.input.end();
    streams.input.resume();
    await Bun.sleep(5);
    const adapter = createPromptAdapter("accessible", streams);
    expect(await adapter.text({ message: "Trunk", flag: "--trunk" })).toBe(CANCELLED);
    adapter.close();
  });

  test("a note prints its title and body", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("accessible", streams);
    await adapter.note("Summary", "trunk: develop");
    adapter.close();
    expect(streams.written()).toBe("Summary\ntrunk: develop\n");
  });
});

describe("group", () => {
  test.each<PromptMode>(["accessible", "none"])(
    "runs the steps in order with the answers so far (%s)",
    async (mode) => {
      const adapter = createPromptAdapter(mode, fakeStreams());
      const seen: unknown[] = [];
      const result = await adapter.group<{ trunk: string; check: string }>({
        trunk: () => Promise.resolve("develop"),
        check: (answers) => {
          seen.push({ ...answers });
          return Promise.resolve("bun run check");
        },
      });
      adapter.close();
      expect(result).toEqual({ trunk: "develop", check: "bun run check" });
      expect(seen).toEqual([{ trunk: "develop" }]);
    },
  );

  test("stops at the first cancel", async () => {
    const adapter = createPromptAdapter("none", fakeStreams());
    let ranAfterCancel = false;
    const result = await adapter.group<{ first: string; second: string }>({
      first: () => Promise.resolve(CANCELLED),
      second: () => {
        ranAfterCancel = true;
        return Promise.resolve("x");
      },
    });
    expect(result).toBe(CANCELLED);
    expect(ranAfterCancel).toBe(false);
  });
});

describe("clack mode", () => {
  test("text submits typed input, and validate sees the default for an empty value", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("clack", streams);
    expect(adapter.mode).toBe("clack");
    const seen: string[] = [];
    const typed = adapter.text({
      message: "Trunk",
      flag: "--trunk",
      explanation: "The branch waves land on.",
      placeholder: "develop",
      defaultValue: "develop",
      validate: (value) => {
        seen.push(value);
        return undefined;
      },
    });
    await press(streams.input, "m", "a", "i", "n", "\r");
    expect(await typed).toBe("main");
    const defaulted = adapter.text({
      message: "Trunk",
      flag: "--trunk",
      defaultValue: "develop",
      validate: (value) => {
        seen.push(value);
        return undefined;
      },
    });
    await press(streams.input, "\r");
    expect(await defaulted).toBe("develop");
    adapter.close();
    expect(seen).toContain("main");
    expect(seen).toContain("develop");
    expect(streams.written()).toContain("The branch waves land on.");
  });

  test("text without a validate or default submits what was typed", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("clack", streams);
    const typed = adapter.text({ message: "Name", flag: "--name" });
    await press(streams.input, "x", "\r");
    expect(await typed).toBe("x");
    adapter.close();
  });

  test("select moves with the arrow keys and confirm takes y", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("clack", streams);
    const chosen = adapter.select({
      message: "Tracker",
      flag: "--tracker",
      options: [{ value: "github", label: "GitHub", hint: "issues" }, { value: "linear" }],
    });
    await press(streams.input, "\u001B[B", "\r");
    expect(await chosen).toBe("linear");
    const preset = adapter.select({
      message: "Tracker",
      flag: "--tracker",
      options: [{ value: "github" }, { value: "linear" }],
      initialValue: "linear",
    });
    await press(streams.input, "\r");
    expect(await preset).toBe("linear");
    const confirmed = adapter.confirm({ message: "Go", flag: "--yes", initialValue: false });
    await press(streams.input, "y");
    expect(await confirmed).toBe(true);
    const plain = adapter.confirm({ message: "Go", flag: "--yes" });
    await press(streams.input, "\r");
    expect(await plain).toBe(true);
    adapter.close();
  });

  test("Ctrl+C cancels and restores the cursor", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("clack", streams);
    const typed = adapter.text({ message: "Trunk", flag: "--trunk" });
    await press(streams.input, "\u0003");
    expect(await typed).toBe(CANCELLED);
    adapter.close();
    expect(streams.written()).toContain("\u001B[?25h");
  });

  test("a closed input cancels a pending prompt and every later one", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("clack", streams);
    const pending = adapter.confirm({ message: "Go", flag: "--yes" });
    await Bun.sleep(5);
    streams.input.end();
    expect(await pending).toBe(CANCELLED);
    expect(await adapter.text({ message: "Trunk", flag: "--trunk" })).toBe(CANCELLED);
    adapter.close();
  });

  test("a note draws its title and body", async () => {
    const streams = fakeStreams();
    const adapter = createPromptAdapter("clack", streams);
    await adapter.note("Summary", "trunk: develop");
    adapter.close();
    expect(streams.written()).toContain("Summary");
    expect(streams.written()).toContain("trunk: develop");
  });
});
