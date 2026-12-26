import { AdapterError, type FetchLike } from "./contracts.js";
import { stripHtmlTags } from "./normalize.js";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_ERROR_SNIPPET_CHARS = 300;
const MAX_ERROR_RAW_SCAN_CHARS = 4096;
const MAX_TIMEOUT_MS = 300_000;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateHttpsBaseUrl(
  rawUrl: string,
  source: string,
  allowInsecureLocalhost = false,
): URL {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new AdapterError("INVALID_CONFIG", "Base URL must be a non-empty string.", { source });
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (error) {
    throw new AdapterError("INVALID_CONFIG", `Invalid base URL: ${rawUrl}`, { source, cause: error });
  }

  if (parsed.username || parsed.password) {
    throw new AdapterError("INVALID_CONFIG", "Base URL must not embed credentials.", { source });
  }

  if (parsed.search || parsed.hash) {
    throw new AdapterError("INVALID_CONFIG", "Base URL must not include query parameters or fragments.", { source });
  }

  const isHttps = parsed.protocol === "https:";
  const isAllowedLocalHttp =
    allowInsecureLocalhost && parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());

  if (!isHttps && !isAllowedLocalHttp) {
    throw new AdapterError(
      "INVALID_CONFIG",
      `Base URL must use the https protocol (received ${parsed.protocol}).`,
      { source },
    );
  }

  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed;
}

export function joinEndpointUrl(baseUrl: URL, path: string): string {
  const normalizedBase = baseUrl.toString().replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

export function resolveFetch(fetchOverride: FetchLike | undefined, source: string): FetchLike {
  const fn = fetchOverride ?? globalThis.fetch;
  if (typeof fn !== "function") {
    throw new AdapterError("INVALID_CONFIG", "A Fetch-compatible implementation is required.", { source });
  }
  return fn;
}

export function validateTimeoutMs(timeoutMs: number | undefined, defaultMs: number, source: string): number {
  const value = timeoutMs ?? defaultMs;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_TIMEOUT_MS) {
    throw new AdapterError(
      "INVALID_CONFIG",
      `timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}.`,
      { source },
    );
  }
  return value;
}

export function validateIsoDate(value: string, fieldName: string, source: string): string {
  const trimmed = value.trim();
  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) {
    throw new AdapterError("INVALID_QUERY", `${fieldName} must use YYYY-MM-DD format.`, { source });
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new AdapterError("INVALID_QUERY", `${fieldName} is not a valid calendar date: ${trimmed}.`, { source });
  }

  return trimmed;
}

function sanitizeErrorSnippet(raw: string): string {
  const compact = stripHtmlTags(raw.slice(0, MAX_ERROR_RAW_SCAN_CHARS))
    .replace(/\s+/g, " ")
    .trim();
  if (compact.length <= MAX_ERROR_SNIPPET_CHARS) {
    return compact;
  }
  return `${compact.slice(0, MAX_ERROR_SNIPPET_CHARS - 3).trimEnd()}...`;
}

export interface FetchJsonOptions {
  readonly source: string;
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly timeoutMs: number;
  readonly fetchFn: FetchLike;
}

export async function fetchJsonWithTimeout<T>(options: FetchJsonOptions): Promise<T> {
  const { source, url, method, headers, body, timeoutMs, fetchFn } = options;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method,
      headers,
      body,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const errName = error instanceof Error ? error.name : "";
    if (errName === "TimeoutError" || errName === "AbortError") {
      throw new AdapterError("TIMEOUT_ERROR", `Request to ${source} timed out after ${timeoutMs}ms.`, {
        source,
        cause: error,
      });
    }
    throw new AdapterError("NETWORK_ERROR", `Network request to ${source} failed.`, {
      source,
      cause: error,
    });
  }

  if (!response.ok) {
    let snippet = "";
    try {
      snippet = sanitizeErrorSnippet(await response.text());
    } catch {
      snippet = "";
    }
    const detail = snippet.length > 0 ? `: ${snippet}` : "";
    throw new AdapterError(
      "UPSTREAM_HTTP_ERROR",
      `${source} returned HTTP ${response.status}${detail}`,
      { source, statusCode: response.status },
    );
  }

  try {
    return (await response.json()) as T;
  } catch (error) {
    throw new AdapterError("INVALID_RESPONSE", `${source} returned malformed JSON.`, {
      source,
      statusCode: response.status,
      cause: error,
    });
  }
}
