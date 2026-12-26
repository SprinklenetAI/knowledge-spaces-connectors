import { createHash } from "node:crypto";
import {
  AdapterError,
  type ContextCitation,
  type KnowledgeSpacesContextPayload,
  type MetadataPrimitive,
  type NormalizedDocument,
} from "./contracts.js";

export const DEFAULT_MAX_CONTEXT_CHARS = 8000;

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  sect: "\u00A7",
  para: "\u00B6",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  hellip: "\u2026",
  middot: "\u00B7",
  bull: "\u2022",
};

const ENTITY_PATTERN = /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,15});/g;
const BLOCK_TAGS = new Set([
  "p",
  "div",
  "br",
  "li",
  "ul",
  "ol",
  "tr",
  "td",
  "th",
  "table",
  "section",
  "article",
  "header",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);
const RAW_TEXT_TAGS = new Set(["script", "style"]);

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 95 || // _
    code === 58 // :
  );
}

function isHtmlWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function skipRawTextBlock(input: string, startIndex: number, tagName: string): number {
  const len = input.length;
  const tagLen = tagName.length;
  let pos = startIndex;

  while (pos < len) {
    const closeIdx = input.indexOf("</", pos);
    if (closeIdx === -1) {
      return len;
    }

    const nameStart = closeIdx + 2;
    const nameEnd = nameStart + tagLen;
    if (nameEnd <= len && input.slice(nameStart, nameEnd).toLowerCase() === tagName) {
      if (nameEnd === len) {
        return len;
      }
      const delim = input.charCodeAt(nameEnd);
      if (delim === 62) {
        // ">"
        return nameEnd + 1;
      }
      if (isHtmlWhitespace(delim) || delim === 47) {
        // HTML5 end-tag whitespace or slash before ">"
        const gtIdx = input.indexOf(">", nameEnd + 1);
        return gtIdx === -1 ? len : gtIdx + 1;
      }
    }

    pos = closeIdx + 2;
  }

  return len;
}

interface OpenTagFrame {
  name: string;
  nameDone: boolean;
  isClosing: boolean;
  inQuote: string | null;
}

function tryOpenTagFrame(input: string, ltIndex: number): { frame: OpenTagFrame; nextIndex: number } | null {
  const len = input.length;
  if (ltIndex + 1 >= len) {
    return null;
  }

  const nextCode = input.charCodeAt(ltIndex + 1);
  if (nextCode === 47) {
    // "</"
    if (ltIndex + 2 < len && isAsciiLetter(input.charCodeAt(ltIndex + 2))) {
      return {
        frame: { name: "", nameDone: false, isClosing: true, inQuote: null },
        nextIndex: ltIndex + 2,
      };
    }
    return null;
  }

  if (isAsciiLetter(nextCode)) {
    return {
      frame: { name: "", nameDone: false, isClosing: false, inQuote: null },
      nextIndex: ltIndex + 1,
    };
  }

  return null;
}

function stripMarkupLinear(input: string): string {
  const len = input.length;
  const out: string[] = [];
  const tagStack: OpenTagFrame[] = [];
  let i = 0;

  while (i < len) {
    if (tagStack.length === 0) {
      const nextLt = input.indexOf("<", i);
      if (nextLt === -1) {
        out.push(input.slice(i));
        break;
      }
      if (nextLt > i) {
        out.push(input.slice(i, nextLt));
      }
      i = nextLt;

      if (input.startsWith("<!--", i)) {
        const endComment = input.indexOf("-->", i + 4);
        if (endComment === -1) {
          break;
        }
        out.push(" ");
        i = endComment + 3;
        continue;
      }

      if (input.startsWith("<![CDATA[", i)) {
        const endCdata = input.indexOf("]]>", i + 9);
        if (endCdata === -1) {
          break;
        }
        out.push(" ");
        i = endCdata + 3;
        continue;
      }

      const second = i + 1 < len ? input.charCodeAt(i + 1) : -1;
      if (second === 33 || second === 63) {
        // "<!" declaration or "<?" processing instruction
        const endDecl = input.indexOf(">", i + 2);
        if (endDecl === -1) {
          break;
        }
        out.push(" ");
        i = endDecl + 1;
        continue;
      }

      const opened = tryOpenTagFrame(input, i);
      if (opened) {
        tagStack.push(opened.frame);
        i = opened.nextIndex;
        continue;
      }

      out.push("<");
      i += 1;
      continue;
    }

    // Inside one or more open tag frames.
    const frame = tagStack[tagStack.length - 1]!;
    const ch = input[i]!;
    const code = input.charCodeAt(i);

    if (frame.inQuote !== null) {
      if (ch === frame.inQuote) {
        frame.inQuote = null;
      }
      i += 1;
      continue;
    }

    if (!frame.nameDone) {
      if (isTagNameChar(code)) {
        if (frame.name.length < 16) {
          frame.name += ch.toLowerCase();
        }
        i += 1;
        continue;
      }

      if (ch === "<") {
        if (input.startsWith("<!--", i)) {
          const endComment = input.indexOf("-->", i + 4);
          if (endComment === -1) {
            break;
          }
          i = endComment + 3;
          continue;
        }
        const nested = tryOpenTagFrame(input, i);
        if (nested) {
          tagStack.push(nested.frame);
          i = nested.nextIndex;
          continue;
        }
        frame.nameDone = true;
        i += 1;
        continue;
      }

      frame.nameDone = true;
      // Fall through without consuming this character so ">" closes the tag.
    }

    if (ch === "\"" || ch === "'") {
      frame.inQuote = ch;
      i += 1;
      continue;
    }

    if (ch === "<") {
      if (input.startsWith("<!--", i)) {
        const endComment = input.indexOf("-->", i + 4);
        if (endComment === -1) {
          break;
        }
        i = endComment + 3;
        continue;
      }
      const nested = tryOpenTagFrame(input, i);
      if (nested) {
        // Keep raw-text outer tags on the stack; replace ordinary unclosed tags to keep stack O(1) on unclosed runs.
        if (RAW_TEXT_TAGS.has(frame.name)) {
          tagStack.push(nested.frame);
        } else {
          tagStack[tagStack.length - 1] = nested.frame;
        }
        i = nested.nextIndex;
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === ">") {
      tagStack.pop();
      i += 1;

      if (!frame.isClosing && RAW_TEXT_TAGS.has(frame.name)) {
        if (tagStack.length === 0) {
          out.push(" ");
        }
        i = skipRawTextBlock(input, i, frame.name);
        continue;
      }

      if (tagStack.length === 0 && (BLOCK_TAGS.has(frame.name) || RAW_TEXT_TAGS.has(frame.name))) {
        out.push(" ");
      }
      continue;
    }

    i += 1;
  }

  return out.join("");
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function normalizeText(input: string): string {
  if (input.length === 0) {
    return "";
  }

  return input
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\t\u00A0]+/g, " ")
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) {
    return input;
  }

  return input.replace(ENTITY_PATTERN, (match, token: string) => {
    if (token.startsWith("#x") || token.startsWith("#X")) {
      const codePoint = Number.parseInt(token.slice(2), 16);
      return isSafeUnicodeScalar(codePoint) ? String.fromCodePoint(codePoint) : match;
    }

    if (token.startsWith("#")) {
      const codePoint = Number.parseInt(token.slice(1), 10);
      return isSafeUnicodeScalar(codePoint) ? String.fromCodePoint(codePoint) : match;
    }

    const mapped = NAMED_HTML_ENTITIES[token.toLowerCase()];
    return mapped ?? match;
  });
}

function isSafeUnicodeScalar(codePoint: number): boolean {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return false;
  }
  // Reject UTF-16 surrogate code points and null byte.
  if (codePoint === 0 || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
    return false;
  }
  return true;
}

export function stripHtmlTags(input: string): string {
  if (input.length === 0) {
    return "";
  }

  return normalizeText(decodeHtmlEntities(stripMarkupLinear(input)));
}

export function hashContent(input: string): string {
  return sha256Hex(normalizeText(input));
}

export interface CreateNormalizedDocumentInput {
  readonly id: string;
  readonly source: string;
  readonly title: string;
  readonly url: string;
  readonly content: string;
  readonly publishedAt?: string;
  readonly metadata?: Readonly<Record<string, MetadataPrimitive>>;
}

export function createNormalizedDocument(input: CreateNormalizedDocumentInput): NormalizedDocument {
  const id = input.id.trim();
  const source = input.source.trim();
  const title = normalizeText(input.title);
  const url = input.url.trim();
  const content = normalizeText(input.content);
  const publishedAt = input.publishedAt?.trim();
  const metadata: Record<string, MetadataPrimitive> = { ...(input.metadata ?? {}) };
  const contentHash = sha256Hex(content);

  const doc: NormalizedDocument =
    publishedAt && publishedAt.length > 0
      ? { id, source, title, url, content, publishedAt, metadata, contentHash }
      : { id, source, title, url, content, metadata, contentHash };

  return doc;
}

export interface TruncateBoundsOptions {
  readonly maxChars?: number;
  readonly maxBytes?: number;
  readonly ellipsis?: string;
}

export interface TruncateResult {
  readonly text: string;
  readonly truncated: boolean;
}

function assertPositiveIntegerBound(value: number | undefined, fieldName: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new AdapterError("INVALID_QUERY", `${fieldName} must be a positive integer.`, { source: "normalize" });
  }
  return value;
}

function fitsBounds(text: string, maxChars: number | undefined, maxBytes: number | undefined): boolean {
  if (maxChars !== undefined && text.length > maxChars) {
    return false;
  }
  if (maxBytes !== undefined && Buffer.byteLength(text, "utf8") > maxBytes) {
    return false;
  }
  return true;
}

export function truncateToBounds(input: string, options: TruncateBoundsOptions): TruncateResult {
  const maxChars = assertPositiveIntegerBound(options.maxChars, "maxChars");
  const maxBytes = assertPositiveIntegerBound(options.maxBytes, "maxBytes");

  if (fitsBounds(input, maxChars, maxBytes)) {
    return { text: input, truncated: false };
  }

  const requestedEllipsis = options.ellipsis ?? "...";
  const ellipsis = fitsBounds(requestedEllipsis, maxChars, maxBytes) ? requestedEllipsis : "";
  const ellipsisChars = ellipsis.length;
  const ellipsisBytes = Buffer.byteLength(ellipsis, "utf8");
  const targetChars = maxChars !== undefined ? maxChars - ellipsisChars : Number.POSITIVE_INFINITY;
  const targetBytes = maxBytes !== undefined ? maxBytes - ellipsisBytes : Number.POSITIVE_INFINITY;

  let usedChars = 0;
  let usedBytes = 0;
  let cutIndex = 0;

  for (const ch of input) {
    const chChars = ch.length;
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (usedChars + chChars > targetChars || usedBytes + chBytes > targetBytes) {
      break;
    }
    usedChars += chChars;
    usedBytes += chBytes;
    cutIndex += chChars;
  }

  const prefix = input.slice(0, cutIndex).trimEnd();
  const candidate = `${prefix}${ellipsis}`;

  if (fitsBounds(candidate, maxChars, maxBytes)) {
    return { text: candidate, truncated: true };
  }

  return { text: input.slice(0, cutIndex), truncated: true };
}

export interface BuildContextOptions {
  readonly maxChars?: number;
  readonly maxBytes?: number;
  readonly generatedAt?: string;
}

function formatDocumentBlock(doc: NormalizedDocument, index: number): string {
  const headerLines = [`[${index + 1}] ${normalizeText(doc.title)}`];
  const metaParts = [`Source: ${doc.source.trim()}`, `URL: ${doc.url.trim()}`];
  if (doc.publishedAt && doc.publishedAt.trim().length > 0) {
    metaParts.push(`Published: ${doc.publishedAt.trim()}`);
  }
  headerLines.push(metaParts.join(" | "));
  const body = normalizeText(doc.content);
  if (body.length > 0) {
    headerLines.push(body);
  }
  return headerLines.join("\n");
}

function toCitation(doc: NormalizedDocument): ContextCitation {
  const publishedAt = doc.publishedAt?.trim();
  if (publishedAt && publishedAt.length > 0) {
    return {
      id: doc.id,
      title: normalizeText(doc.title),
      url: doc.url.trim(),
      contentHash: doc.contentHash,
      publishedAt,
    };
  }
  return {
    id: doc.id,
    title: normalizeText(doc.title),
    url: doc.url.trim(),
    contentHash: doc.contentHash,
  };
}

export function buildKnowledgeSpacesContext(
  source: string,
  docs: readonly NormalizedDocument[],
  options: BuildContextOptions = {},
): KnowledgeSpacesContextPayload {
  const trimmedSource = source.trim();
  if (trimmedSource.length === 0) {
    throw new AdapterError("INVALID_QUERY", "source must be a non-empty string.", { source: "normalize" });
  }

  const maxChars = assertPositiveIntegerBound(options.maxChars ?? DEFAULT_MAX_CONTEXT_CHARS, "maxChars")!;
  const maxBytes = assertPositiveIntegerBound(options.maxBytes, "maxBytes");
  const generatedAt = options.generatedAt ?? new Date().toISOString();

  const separator = "\n\n";
  const separatorBytes = Buffer.byteLength(separator, "utf8");
  const parts: string[] = [];
  const citations: ContextCitation[] = [];

  let currentChars = 0;
  let currentBytes = 0;
  let truncated = false;

  for (let i = 0; i < docs.length; i += 1) {
    const doc = docs[i]!;
    const block = formatDocumentBlock(doc, i);
    const needsSeparator = parts.length > 0;
    const extraChars = (needsSeparator ? separator.length : 0) + block.length;
    const extraBytes = (needsSeparator ? separatorBytes : 0) + Buffer.byteLength(block, "utf8");

    const fitsChars = currentChars + extraChars <= maxChars;
    const fitsBytes = maxBytes === undefined || currentBytes + extraBytes <= maxBytes;

    if (fitsChars && fitsBytes) {
      parts.push(block);
      citations.push(toCitation(doc));
      currentChars += extraChars;
      currentBytes += extraBytes;
      continue;
    }

    truncated = true;
    const remainingChars = maxChars - currentChars - (needsSeparator ? separator.length : 0);
    const remainingBytes =
      maxBytes !== undefined ? maxBytes - currentBytes - (needsSeparator ? separatorBytes : 0) : undefined;

    if (remainingChars > 0 && (remainingBytes === undefined || remainingBytes > 0)) {
      // Always include a truncated first document; for subsequent documents require enough room for a readable snippet.
      const minReadableChars = parts.length === 0 ? 1 : 48;
      const minReadableBytes = parts.length === 0 ? 1 : 48;

      if (
        remainingChars >= minReadableChars &&
        (remainingBytes === undefined || remainingBytes >= minReadableBytes)
      ) {
        const sliced = truncateToBounds(block, {
          maxChars: remainingChars,
          maxBytes: remainingBytes,
        });
        if (sliced.text.length > 0) {
          parts.push(sliced.text);
          citations.push(toCitation(doc));
        }
      }
    }

    break;
  }

  const context = parts.join(separator);
  const charLength = context.length;
  const byteLength = Buffer.byteLength(context, "utf8");

  return {
    source: trimmedSource,
    generatedAt,
    documentCount: docs.length,
    includedCount: citations.length,
    truncated,
    charLength,
    byteLength,
    context,
    citations,
  };
}
