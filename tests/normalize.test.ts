import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AdapterError,
  DEFAULT_MAX_CONTEXT_CHARS,
  buildKnowledgeSpacesContext,
  createNormalizedDocument,
  decodeHtmlEntities,
  hashContent,
  normalizeText,
  sha256Hex,
  stripHtmlTags,
  truncateToBounds,
} from "../src/index.js";

describe("Deterministic SHA-256 hashing and text normalization", () => {
  it("matches NIST SHA-256 vector and produces stable hashes across whitespace variants", () => {
    assert.equal(
      sha256Hex("abc"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );

    const hashA = hashContent("Line one\r\n\r\n\r\nLine\t\ttwo   with\u00A0spaces\u200B");
    const hashB = hashContent("Line one\n\nLine two with spaces");
    assert.equal(hashA, hashB);
    assert.match(hashA, /^[0-9a-f]{64}$/);
  });

  it("strips control characters, zero-width code points, and excess blank lines", () => {
    const raw = "  \uFEFFHeader\u0007  \r\n\r\n\r\n  First\t\tcolumn\u00A0value   \r\nSecond line\u0000  ";
    assert.equal(normalizeText(raw), "Header\n\nFirst column value\nSecond line");
  });

  it("decodes named, decimal, and hex HTML entities without double-unescaping", () => {
    const decoded = decodeHtmlEntities(
      "Title 48 &sect; 52.212-4 &amp; &#167; 52.239-1 &quot;Commercial&quot; &#x27;Terms&#x27; &amp;lt;tag&amp;gt;",
    );
    assert.equal(
      decoded,
      "Title 48 \u00A7 52.212-4 & \u00A7 52.239-1 \"Commercial\" 'Terms' &lt;tag&gt;",
    );

    // Invalid surrogate or out-of-range numeric references are preserved verbatim rather than throwing.
    assert.equal(decodeHtmlEntities("&#xD800; &#99999999; &#0;"), "&#xD800; &#99999999; &#0;");
  });

  it("removes script/style blocks, comments, mark tags, and decodes entities cleanly", () => {
    const html = [
      "<!-- highlight snippet -->",
      "<style>.hit { font-weight: bold; }</style>",
      "<p>The <mark>contracting officer</mark> shall verify &amp; document ",
      "<mark>commercial</mark> item pricing.<br/>See &sect; 12.209.</p>",
      "<script>alert('blocked')</script>",
    ].join("");

    assert.equal(
      stripHtmlTags(html),
      "The contracting officer shall verify & document commercial item pricing. See \u00A7 12.209.",
    );
  });
});

describe("truncateToBounds", () => {
  it("enforces both character and UTF-8 byte limits without splitting surrogate pairs", () => {
    // Each astral symbol uses 2 UTF-16 code units and 4 UTF-8 bytes.
    const multiByte = "Section \u00A7 48 \u{1F4C4}\u{1F4C4}\u{1F4C4}\u{1F4C4}";

    const byChars = truncateToBounds(multiByte, { maxChars: 16 });
    assert.equal(byChars.truncated, true);
    assert.ok(byChars.text.length <= 16);
    assert.equal(Buffer.from(byChars.text, "utf8").toString("utf8"), byChars.text);

    const byBytes = truncateToBounds(multiByte, { maxBytes: 18 });
    assert.equal(byBytes.truncated, true);
    assert.ok(Buffer.byteLength(byBytes.text, "utf8") <= 18);
    assert.equal(Buffer.from(byBytes.text, "utf8").toString("utf8"), byBytes.text);

    // Ensure no lone UTF-16 surrogates appear in truncated string.
    for (let i = 0; i < byBytes.text.length; i += 1) {
      const code = byBytes.text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = byBytes.text.charCodeAt(i + 1);
        assert.ok(next >= 0xdc00 && next <= 0xdfff, "High surrogate must be paired with low surrogate.");
        i += 1;
      } else {
        assert.ok(code < 0xdc00 || code > 0xdfff, "Unexpected unpaired low surrogate.");
      }
    }
  });

  it("handles tight bounds smaller than the ellipsis cleanly", () => {
    const tight = truncateToBounds("Federal Acquisition Regulation", { maxChars: 2, maxBytes: 2 });
    assert.equal(tight.truncated, true);
    assert.equal(tight.text, "Fe");
    assert.ok(tight.text.length <= 2);
    assert.ok(Buffer.byteLength(tight.text, "utf8") <= 2);
  });
});

describe("buildKnowledgeSpacesContext", () => {
  it("builds complete context payloads with accurate hashes, citations, and byte counts", () => {
    const docs = [
      createNormalizedDocument({
        id: "doc-a",
        source: "ecfr",
        title: "48 CFR 52.212-4",
        url: "https://www.ecfr.gov/current/title-48/section-52.212-4",
        content: "Inspection and acceptance terms for commercial products and commercial services.",
        publishedAt: "2026-01-15",
        metadata: { cfrTitle: "48" },
      }),
      createNormalizedDocument({
        id: "doc-b",
        source: "usaspending",
        title: "Federal Systems Corp (CONT_AWD_001)",
        url: "https://www.usaspending.gov/award/CONT_AWD_001",
        content: "Cloud hosting and systems engineering support.",
        metadata: { awardId: "CONT_AWD_001" },
      }),
    ];

    const payload = buildKnowledgeSpacesContext("federal-public-data", docs, {
      generatedAt: "2026-12-26T18:00:00.000Z",
    });

    assert.equal(payload.source, "federal-public-data");
    assert.equal(payload.generatedAt, "2026-12-26T18:00:00.000Z");
    assert.equal(payload.documentCount, 2);
    assert.equal(payload.includedCount, 2);
    assert.equal(payload.truncated, false);
    assert.equal(payload.charLength, payload.context.length);
    assert.equal(payload.byteLength, Buffer.byteLength(payload.context, "utf8"));
    assert.ok(payload.charLength <= DEFAULT_MAX_CONTEXT_CHARS);
    assert.equal(payload.citations.length, 2);
    assert.equal(payload.citations[0]?.contentHash, docs[0]!.contentHash);
    assert.equal(payload.citations[0]?.publishedAt, "2026-01-15");
    assert.equal("publishedAt" in (payload.citations[1] ?? {}), false);
  });

  it("enforces default 8000-character limit and strict custom maxChars and maxBytes limits", () => {
    const largeDocs = Array.from({ length: 10 }, (_, index) =>
      createNormalizedDocument({
        id: `doc-${index + 1}`,
        source: "ecfr",
        title: `48 CFR 52.200-${index + 1}`,
        url: `https://www.ecfr.gov/current/title-48/section-52.200-${index + 1}`,
        content: `${"\u00A7 ".repeat(200)}Clause body ${index + 1}. `.repeat(6),
        metadata: { index },
      }),
    );

    const defaultBounded = buildKnowledgeSpacesContext("ecfr", largeDocs);
    assert.equal(defaultBounded.truncated, true);
    assert.ok(defaultBounded.charLength <= DEFAULT_MAX_CONTEXT_CHARS);
    assert.equal(defaultBounded.charLength, defaultBounded.context.length);
    assert.equal(defaultBounded.documentCount, 10);
    assert.ok(defaultBounded.includedCount >= 1 && defaultBounded.includedCount < 10);
    assert.equal(defaultBounded.citations.length, defaultBounded.includedCount);

    const strictByteBounded = buildKnowledgeSpacesContext("ecfr", largeDocs, {
      maxChars: 500,
      maxBytes: 320,
    });
    assert.equal(strictByteBounded.truncated, true);
    assert.ok(strictByteBounded.charLength <= 500);
    assert.ok(strictByteBounded.byteLength <= 320);
    assert.equal(strictByteBounded.byteLength, Buffer.byteLength(strictByteBounded.context, "utf8"));
    assert.equal(strictByteBounded.includedCount, strictByteBounded.citations.length);
  });

  it("handles empty document lists and rejects invalid bounds or empty source", () => {
    const empty = buildKnowledgeSpacesContext("usaspending", []);
    assert.equal(empty.documentCount, 0);
    assert.equal(empty.includedCount, 0);
    assert.equal(empty.truncated, false);
    assert.equal(empty.context, "");
    assert.equal(empty.charLength, 0);
    assert.equal(empty.byteLength, 0);
    assert.deepEqual(empty.citations, []);

    assert.throws(
      () => buildKnowledgeSpacesContext("   ", []),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );
    assert.throws(
      () => buildKnowledgeSpacesContext("usaspending", [], { maxChars: 0 }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );
    assert.throws(
      () => buildKnowledgeSpacesContext("usaspending", [], { maxBytes: -10 }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );
  });

  it("truncates a single oversized document cleanly within both maxChars and maxBytes", () => {
    const oversized = createNormalizedDocument({
      id: "doc-oversized",
      source: "ecfr",
      title: "48 CFR 52.239-1 Privacy or Security Safeguards",
      url: "https://www.ecfr.gov/current/title-48/section-52.239-1",
      content: `${"\u00A7 ".repeat(150)}Detailed security safeguard obligations for information technology systems.`,
      metadata: { cfrTitle: "48" },
    });

    assert.equal(oversized.contentHash, sha256Hex(oversized.content));

    const payload = buildKnowledgeSpacesContext("ecfr", [oversized], {
      maxChars: 180,
      maxBytes: 150,
    });

    assert.equal(payload.documentCount, 1);
    assert.equal(payload.includedCount, 1);
    assert.equal(payload.truncated, true);
    assert.ok(payload.charLength <= 180);
    assert.ok(payload.byteLength <= 150);
    assert.equal(payload.citations.length, 1);
    assert.equal(payload.citations[0]?.id, "doc-oversized");
  });
});
