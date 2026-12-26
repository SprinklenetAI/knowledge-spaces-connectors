import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AdapterError,
  DEFAULT_USASPENDING_AWARD_TYPE_CODES,
  DEFAULT_USASPENDING_FIELDS,
  UsaSpendingAdapter,
  buildKnowledgeSpacesContext,
  type FetchLike,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("UsaSpendingAdapter", () => {
  it("always sends explicit fields and default award_type_codes A-D to avoid HTTP 422", async () => {
    let capturedUrl = "";
    let capturedMethod = "";
    let capturedSignal: AbortSignal | null | undefined;
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: FetchLike = async (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "";
      capturedSignal = init?.signal;
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return jsonResponse({
        results: [
          {
            "Award ID": "47QTCA25D00F0",
            "Recipient Name": "NORTHSTAR CLOUD SERVICES LLC",
            "Award Amount": 1250000.5,
            "Awarding Agency": "General Services Administration",
            "Awarding Sub Agency": "Federal Acquisition Service",
            "Start Date": "2026-01-10",
            "End Date": "2027-01-09",
            "Award Type": "Definitive Contract",
            Description: "Enterprise knowledge management platform modernization.",
            generated_internal_id: "CONT_AWD_47QTCA25D00F0_4732_-NONE-_-NONE-",
          },
        ],
      });
    };

    const adapter = new UsaSpendingAdapter({ fetch: mockFetch, timeoutMs: 8000 });
    const docs = await adapter.search({
      keywords: ["knowledge management"],
      agencies: [{ name: "General Services Administration" }],
      timePeriod: [{ startDate: "2026-01-01", endDate: "2026-12-31" }],
      limit: 5,
    });

    assert.equal(capturedUrl, "https://api.usaspending.gov/api/v2/search/spending_by_award/");
    assert.equal(capturedMethod, "POST");
    assert.ok(capturedSignal instanceof AbortSignal);

    assert.deepEqual(capturedBody.fields, [...DEFAULT_USASPENDING_FIELDS]);
    const filters = capturedBody.filters as Record<string, unknown>;
    assert.deepEqual(filters.award_type_codes, [...DEFAULT_USASPENDING_AWARD_TYPE_CODES]);
    assert.deepEqual(filters.keywords, ["knowledge management"]);
    assert.deepEqual(filters.agencies, [
      { type: "awarding", tier: "toptier", name: "General Services Administration" },
    ]);
    assert.deepEqual(filters.time_period, [{ start_date: "2026-01-01", end_date: "2026-12-31" }]);
    assert.equal(capturedBody.limit, 5);

    assert.equal(docs.length, 1);
    const doc = docs[0]!;
    assert.equal(doc.source, "usaspending");
    assert.equal(doc.id, "usaspending:CONT_AWD_47QTCA25D00F0_4732_-NONE-_-NONE-");
    assert.equal(doc.url, "https://www.usaspending.gov/award/CONT_AWD_47QTCA25D00F0_4732_-NONE-_-NONE-");
    assert.equal(doc.publishedAt, "2026-01-10");
    assert.match(doc.content, /\$1,250,000\.50/);
    assert.match(doc.content, /General Services Administration/);
    assert.match(doc.contentHash, /^[0-9a-f]{64}$/);

    const contextPayload = buildKnowledgeSpacesContext("usaspending", docs, { maxChars: 2000 });
    assert.equal(contextPayload.includedCount, 1);
    assert.match(contextPayload.context, /NORTHSTAR CLOUD SERVICES LLC/);
  });

  it("handles nullable and missing award fields safely without leaking null strings", async () => {
    const mockFetch: FetchLike = async () =>
      jsonResponse({
        results: [
          {
            "Award ID": "AWD-NULL-TEST",
            "Recipient Name": null,
            "Award Amount": null,
            "Awarding Agency": null,
            "Awarding Sub Agency": null,
            "Start Date": null,
            "End Date": null,
            "Award Type": null,
            Description: null,
            generated_internal_id: null,
          },
        ],
      });

    const adapter = new UsaSpendingAdapter({ fetch: mockFetch });
    const docs = await adapter.search();

    assert.equal(docs.length, 1);
    const doc = docs[0]!;
    assert.equal(doc.title, "Unknown Recipient (AWD-NULL-TEST)");
    assert.equal(doc.url, "https://www.usaspending.gov/award/AWD-NULL-TEST");
    assert.equal(doc.publishedAt, undefined);
    assert.match(doc.content, /Award Amount: Not reported/);
    assert.equal(doc.content.includes("null"), false);
    assert.equal(doc.content.includes("undefined"), false);
    assert.equal(doc.metadata.awardAmount, null);
    assert.equal(doc.metadata.generatedInternalId, null);
  });

  it("enforces HTTPS base URLs and validates query arguments", () => {
    assert.throws(
      () => new UsaSpendingAdapter({ baseUrl: "http://api.usaspending.gov" }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_CONFIG",
    );

    assert.throws(
      () => new UsaSpendingAdapter({ baseUrl: "https://user:pass@api.usaspending.gov" }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_CONFIG",
    );

    const adapter = new UsaSpendingAdapter({ fetch: async () => jsonResponse({ results: [] }) });

    assert.throws(
      () => adapter.buildRequestBody({ awardTypeCodes: [] }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    assert.throws(
      () => adapter.buildRequestBody({ limit: 0 }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    assert.throws(
      () => adapter.buildRequestBody({ timePeriod: [{ startDate: "2026-02-30", endDate: "2026-03-01" }] }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    assert.throws(
      () => adapter.buildRequestBody({ timePeriod: [{ startDate: "2026-12-31", endDate: "2026-01-01" }] }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );
  });

  it("maps HTTP errors, invalid response shapes, and timeouts to typed AdapterError", async () => {
    const httpErrorAdapter = new UsaSpendingAdapter({
      fetch: async () => new Response("Unprocessable Entity", { status: 422 }),
    });
    await assert.rejects(
      () => httpErrorAdapter.search(),
      (error: unknown) =>
        error instanceof AdapterError && error.code === "UPSTREAM_HTTP_ERROR" && error.statusCode === 422,
    );

    const invalidShapeAdapter = new UsaSpendingAdapter({
      fetch: async () => jsonResponse({ not_results: [] }),
    });
    await assert.rejects(
      () => invalidShapeAdapter.search(),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_RESPONSE",
    );

    const timeoutAdapter = new UsaSpendingAdapter({
      fetch: async () => {
        const err = new Error("Request aborted");
        err.name = "TimeoutError";
        throw err;
      },
    });
    await assert.rejects(
      () => timeoutAdapter.search(),
      (error: unknown) => error instanceof AdapterError && error.code === "TIMEOUT_ERROR",
    );
  });

  it("supports custom grant codes, NAICS/recipient filters, numeric string amounts, and loopback-only insecure opt-in", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};

    const adapter = new UsaSpendingAdapter({
      baseUrl: "http://127.0.0.1:8787/proxy/",
      allowInsecureLocalhost: true,
      fetch: async (input, init) => {
        capturedUrl = String(input);
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({
          results: [
            {
              "Award ID": null,
              "Recipient Name": "METRO TRANSIT AUTHORITY",
              "Award Amount": "-12500.50",
              "Start Date": "2026-02-01",
              generated_internal_id: null,
            },
          ],
        });
      },
    });

    const docs = await adapter.search({
      awardTypeCodes: ["02", "03", "04", "05"],
      recipientSearchText: ["METRO TRANSIT"],
      naicsCodes: ["541511"],
      fields: ["Award ID", "Recipient Name", "Award Amount"],
      order: "asc",
      page: 2,
      sort: "Recipient Name",
    });

    assert.equal(capturedUrl, "http://127.0.0.1:8787/proxy/api/v2/search/spending_by_award/");
    assert.deepEqual(capturedBody.fields, ["Award ID", "Recipient Name", "Award Amount"]);
    assert.equal(capturedBody.order, "asc");
    assert.equal(capturedBody.page, 2);
    assert.equal(capturedBody.sort, "Recipient Name");
    const filters = capturedBody.filters as Record<string, unknown>;
    assert.deepEqual(filters.award_type_codes, ["02", "03", "04", "05"]);
    assert.deepEqual(filters.recipient_search_text, ["METRO TRANSIT"]);
    assert.deepEqual(filters.naics_codes, ["541511"]);

    assert.equal(docs.length, 1);
    assert.equal(docs[0]?.id, "usaspending:unknown-award");
    assert.match(docs[0]?.content ?? "", /-\$12,500\.50/);

    // Remote non-loopback HTTP remains rejected even when allowInsecureLocalhost is true.
    assert.throws(
      () => new UsaSpendingAdapter({ baseUrl: "http://api.usaspending.gov", allowInsecureLocalhost: true }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_CONFIG",
    );

    assert.throws(
      () => new UsaSpendingAdapter({ baseUrl: "https://api.usaspending.gov?debug=1" }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_CONFIG",
    );
  });
});
