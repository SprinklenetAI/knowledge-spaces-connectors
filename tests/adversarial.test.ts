import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { performance } from "node:perf_hooks";
import { stripHtmlTags } from "../src/index.js";

describe("Adversarial ReDoS regressions in HTML normalization", () => {
  it("strips pathological unclosed tags and comments in linear time (< 100ms)", () => {
    const payloads: ReadonlyArray<readonly [string, string]> = [
      ["unclosed block tags", "<p ".repeat(15_000)],
      ["unclosed comments", "<!--".repeat(12_500)],
      ["unclosed script tags", "<script>".repeat(12_500)],
      ["unclosed style tags", "<style>".repeat(12_500)],
    ];

    for (const [label, input] of payloads) {
      const started = performance.now();
      stripHtmlTags(input);
      const elapsedMs = performance.now() - started;
      assert.ok(
        elapsedMs < 100,
        `stripHtmlTags ReDoS regression on ${label} (${input.length} chars): took ${elapsedMs.toFixed(1)}ms`,
      );
    }
  });
});
