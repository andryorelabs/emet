# 0050. Subagent tool allowlists

Status: Accepted (2026-11-28)
Spec: #1055 (S6)

## Context

The worker and the reviewer are dispatched with the tool set of the parent session. A session with Artifact, firecrawl, Linear or other MCP servers connected hands every one of those tools to an agent that reads untrusted ticket and diff text and runs unattended. The agents only declared `disallowedTools`, a denylist that misses every tool added later. [0005](0005-coordinator-is-the-single-tracker-writer.md) already makes the coordinator the single tracker writer, so neither agent needs a tracker or web tool.

## Decision

- `agents/emet-worker.md` declares `tools: Bash, Read, Edit, Write, Glob, Grep, Skill, LSP, ToolSearch, SendMessage`. `SendMessage` is kept because the worker prompt tells the worker to ask the coordinator through it. The worker keeps `disallowedTools: Agent, mcp__engram__*`.
- `agents/emet-reviewer.md` declares `tools: Read, Bash, Grep, Glob` and `disallowedTools: Edit, Write, NotebookEdit, Agent, mcp__engram__*`.
- A dispatched worker's tool list contains no Artifact, firecrawl or MCP tool, and the reviewer cannot call `Agent`.
- The same PR adjusts `BYTE_CEILINGS` for both agent files (see [0036](0036-prompt-wording-changes-under-an-explicit-ticket.md)).

## Consequences

- A new connected MCP tool never reaches a worker or reviewer without an edit to its frontmatter.
- A worker that needs a tool outside the list fails visibly, and the fix is an edit here, not a prompt workaround.
- The explicit denylist stays as a second line, and the plugin contract test that requires it keeps passing.

## Alternatives considered

- **Denylist only**: rejected because it cannot name tools that do not exist yet.
- **Allowlist without `SendMessage`**: rejected because the worker's blocked-path protocol depends on it.
