import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AdapterError,
  EcfrAdapter,
  UsaSpendingAdapter,
  stripHtmlTags,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Gate 2 regression checks", () => {
  it("stripHtmlTags removes malformed, whitespace-closed, nested, and unclosed script/style blocks while preserving double-encoded entities", () => {
    assert.equal(stripHtmlTags("safe <script>alert(1)</script > text"), "safe text");
    assert.equal(stripHtmlTags("safe <script>alert(1)</script\n> text"), "safe text");
    assert.equal(
      stripHtmlTags("safe <scr<script>inner()</script>ipt>outer()</script> text"),
      "safe text",
    );
    assert.equal(stripHtmlTags("safe <script>alert(1)"), "safe");
    assert.equal(stripHtmlTags("safe <style>body{display:none}</style > text"), "safe text");
    assert.equal(stripHtmlTags("safe <style>body{color:red}"), "safe");
    assert.equal(stripHtmlTags("hello <script src=x"), "hello");
    assert.equal(
      stripHtmlTags("&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;"),
      "&lt;script&gt;alert(1)&lt;/script&gt;",
    );
  });

  it("EcfrAdapter rejects lastModifiedAfter later than lastModifiedBefore", () => {
    const adapter = new EcfrAdapter({ fetch: async () => jsonResponse({ results: [] }) });
    assert.throws(
      () =>
        adapter.buildSearchUrl({
          query: "procurement",
          lastModifiedAfter: "2026-12-01",
          lastModifiedBefore: "2026-01-01",
        }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );
  });

  it("UsaSpendingAdapter and EcfrAdapter reject non-object elements in results with AdapterError(INVALID_RESPONSE)", async () => {
    const usaAdapter = new UsaSpendingAdapter({
      fetch: async () => jsonResponse({ results: [null] }),
    });
    await assert.rejects(
      () => usaAdapter.search(),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_RESPONSE",
    );

    const ecfrAdapter = new EcfrAdapter({
      fetch: async () => jsonResponse({ results: [null] }),
    });
    await assert.rejects(
      () => ecfrAdapter.search({ query: "far" }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_RESPONSE",
    );
  });
});
