/**
 * Tests for `skillNameFromToolCall`: which tool calls the chat labels as "skill read".
 */
import { describe, expect, it } from "vitest";

import { skillNameFromToolCall } from "./skillRead";

describe("skillNameFromToolCall", () => {
  /** Scenario: pi's `read` opens a skill file; the name is the skill's folder. */
  it("returns the folder name when `read` opens a SKILL.md", () => {
    expect(
      skillNameFromToolCall("read", { path: "/Users/a/plugins/aion/skills/long-docs/SKILL.md" }),
    ).toBe("long-docs");
  });

  /** Scenario: Windows paths and a JSON-string input (still streaming) behave the same. */
  it("handles backslash paths, JSON string inputs and other casings", () => {
    expect(skillNameFromToolCall("Read", { path: "C:\\p\\skills\\charts\\SKILL.md" })).toBe("charts");
    expect(skillNameFromToolCall("read", '{"path":"/x/skills/web/skill.md"}')).toBe("web");
  });

  /** Scenario: ordinary reads and other tools are not skills. */
  it("returns null for other files and other tools", () => {
    expect(skillNameFromToolCall("read", { path: "/x/skills/web/references/api.md" })).toBeNull();
    expect(skillNameFromToolCall("bash", { path: "/x/skills/web/SKILL.md" })).toBeNull();
    expect(skillNameFromToolCall("read", { _pending: true })).toBeNull();
    expect(skillNameFromToolCall("read", undefined)).toBeNull();
    expect(skillNameFromToolCall("read", "not json")).toBeNull();
  });

  /** Scenario: a bare SKILL.md has no folder, so the caller falls back to a generic label. */
  it("returns an empty name when the file has no parent folder", () => {
    expect(skillNameFromToolCall("read", { path: "SKILL.md" })).toBe("");
  });
});
