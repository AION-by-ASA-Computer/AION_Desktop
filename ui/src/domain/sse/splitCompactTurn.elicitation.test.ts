/**
 * Tests that compact mode folds resolved approval cards into the process trail
 * while keeping still-pending ones visible as output.
 */
import { describe, expect, it } from "vitest";

import { partitionCompactSegments } from "./splitCompactTurn";
import type { TurnSegment } from "./types";

const card = (id: string, over: Record<string, unknown>) =>
  ({ kind: "elicitation", id, server: "pi", toolName: "bash", options: [], status: "answered", ...over }) as unknown as TurnSegment;

describe("partitionCompactSegments with approval cards", () => {
  /** Scenario: an answered card joins the process trail; a pending one (with options) stays in the output. */
  it("sends resolved cards to the process trail and keeps pending ones in the output", () => {
    const resolved = card("a", {});
    const pending = card("b", { status: "pending", options: [{ value: "once", label: "Once" }] });
    const { process, output } = partitionCompactSegments([resolved, pending]);
    expect(process).toEqual([resolved]);
    expect(output).toEqual([pending]);
  });
});
