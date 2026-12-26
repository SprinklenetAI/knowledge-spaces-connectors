import {
  AdapterError,
  type FetchLike,
  type MetadataPrimitive,
  type NormalizedDocument,
  type PublicDataSourceAdapter,
} from "../contracts.js";
import {
  fetchJsonWithTimeout,
  isPlainRecord,
  joinEndpointUrl,
  resolveFetch,
  validateHttpsBaseUrl,
  validateIsoDate,
  validateTimeoutMs,
} from "../http.js";
import { createNormalizedDocument, normalizeText, sha256Hex, stripHtmlTags } from "../normalize.js";

export const DEFAULT_ECFR_BASE_URL = "https://www.ecfr.gov";
export const ECFR_SEARCH_PATH = "/api/search/v1/results";
export const ECFR_TITLES_PATH = "/api/versioner/v1/titles.json";
export const DEFAULT_ECFR_TIMEOUT_MS = 15_000;
export const MIN_CFR_TITLE = 1;
export const MAX_CFR_TITLE = 50;

export interface EcfrSearchQuery {
  readonly query: string;
  readonly title?: number;
  readonly agencySlugs?: readonly string[];
  readonly date?: string;
  readonly lastModifiedAfter?: string;
  readonly lastModifiedBefore?: string;
  readonly perPage?: number;
  readonly page?: number;
}

export interface EcfrHierarchy {
  readonly title?: string | number | null;
  readonly subtitle?: string | null;
  readonly chapter?: string | null;
  readonly subchapter?: string | null;
  readonly part?: string | null;
  readonly subpart?: string | null;
  readonly section?: string | null;
  readonly appendix?: string | null;
}

export interface EcfrSearchResultRecord {
  readonly starts_on?: string | null;
  readonly ends_on?: string | null;
  readonly type?: string | null;
  readonly hierarchy?: EcfrHierarchy | null;
  readonly hierarchy_headings?: EcfrHierarchy | null;
  readonly headings?: EcfrHierarchy | null;
  readonly full_text_excerpt?: string | null;
  readonly score?: number | null;
  readonly structure_index?: number | null;
  readonly reserved?: boolean | null;
  readonly removed?: boolean | null;
}

interface EcfrSearchResponse {
  readonly results?: unknown;
}

export interface EcfrTitleSummary {
  readonly number: number;
  readonly name: string;
  readonly latest_amended_on: string | null;
  readonly latest_issue_date: string | null;
  readonly up_to_date_as_of: string | null;
  readonly reserved: boolean;
}

interface EcfrTitlesResponse {
  readonly titles?: unknown;
}

export interface EcfrAdapterOptions {
  readonly baseUrl?: string;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
  readonly userAgent?: string;
  readonly allowInsecureLocalhost?: boolean;
}

function validateCfrTitle(title: number, source: string): number {
  if (typeof title !== "number" || !Number.isInteger(title) || title < MIN_CFR_TITLE || title > MAX_CFR_TITLE) {
    throw new AdapterError(
      "INVALID_QUERY",
      `CFR title must be an integer between ${MIN_CFR_TITLE} and ${MAX_CFR_TITLE}.`,
      { source },
    );
  }
  return title;
}

function cleanHierarchyValue(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = stripHtmlTags(value);
  return cleaned.length > 0 ? cleaned : null;
}

export class EcfrAdapter implements PublicDataSourceAdapter<EcfrSearchQuery, EcfrSearchResultRecord> {
  readonly kind = "public-data-source" as const;
  readonly name = "ecfr";
  readonly sourceId = "ecfr";

  private readonly baseUrl: URL;
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(options: EcfrAdapterOptions = {}) {
    this.baseUrl = validateHttpsBaseUrl(
      options.baseUrl ?? DEFAULT_ECFR_BASE_URL,
      this.sourceId,
      options.allowInsecureLocalhost ?? false,
    );
    this.fetchFn = resolveFetch(options.fetch, this.sourceId);
    this.timeoutMs = validateTimeoutMs(options.timeoutMs, DEFAULT_ECFR_TIMEOUT_MS, this.sourceId);
    this.userAgent = options.userAgent ?? "@sprinklenet/knowledge-spaces-connectors/0.1.0";
  }

  buildSearchUrl(query: EcfrSearchQuery): string {
    const trimmedQuery = typeof query.query === "string" ? query.query.trim() : "";
    if (trimmedQuery.length === 0) {
      throw new AdapterError("INVALID_QUERY", "query must be a non-empty string.", { source: this.sourceId });
    }

    const url = new URL(joinEndpointUrl(this.baseUrl, ECFR_SEARCH_PATH));
    url.searchParams.set("query", trimmedQuery);

    if (query.title !== undefined) {
      const validTitle = validateCfrTitle(query.title, this.sourceId);
      url.searchParams.set("title", String(validTitle));
    }

    const perPage = query.perPage ?? 20;
    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 100) {
      throw new AdapterError("INVALID_QUERY", "perPage must be an integer between 1 and 100.", {
        source: this.sourceId,
      });
    }
    url.searchParams.set("per_page", String(perPage));

    const page = query.page ?? 1;
    if (!Number.isInteger(page) || page < 1) {
      throw new AdapterError("INVALID_QUERY", "page must be a positive integer.", {
        source: this.sourceId,
      });
    }
    url.searchParams.set("page", String(page));

    if (query.date !== undefined) {
      url.searchParams.set("date", validateIsoDate(query.date, "date", this.sourceId));
    }

    const lastModifiedAfter =
      query.lastModifiedAfter !== undefined
        ? validateIsoDate(query.lastModifiedAfter, "lastModifiedAfter", this.sourceId)
        : undefined;

    const lastModifiedBefore =
      query.lastModifiedBefore !== undefined
        ? validateIsoDate(query.lastModifiedBefore, "lastModifiedBefore", this.sourceId)
        : undefined;

    if (
      lastModifiedAfter !== undefined &&
      lastModifiedBefore !== undefined &&
      lastModifiedAfter > lastModifiedBefore
    ) {
      throw new AdapterError(
        "INVALID_QUERY",
        `lastModifiedAfter (${lastModifiedAfter}) must be on or before lastModifiedBefore (${lastModifiedBefore}).`,
        { source: this.sourceId },
      );
    }

    if (lastModifiedAfter !== undefined) {
      url.searchParams.set("last_modified_after", lastModifiedAfter);
    }

    if (lastModifiedBefore !== undefined) {
      url.searchParams.set("last_modified_before", lastModifiedBefore);
    }

    if (query.agencySlugs !== undefined) {
      const slugs = query.agencySlugs.map((slug) => slug.trim()).filter((slug) => slug.length > 0);
      if (slugs.length === 0) {
        throw new AdapterError("INVALID_QUERY", "agencySlugs must contain at least one non-empty slug.", {
          source: this.sourceId,
        });
      }
      for (const slug of slugs) {
        url.searchParams.append("agency_slugs[]", slug);
      }
    }

    return url.toString();
  }

  async fetchRecords(query: EcfrSearchQuery): Promise<readonly EcfrSearchResultRecord[]> {
    const endpoint = this.buildSearchUrl(query);
    const payload = await fetchJsonWithTimeout<EcfrSearchResponse>({
      source: this.sourceId,
      url: endpoint,
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": this.userAgent,
      },
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
    });

    if (!isPlainRecord(payload) || !Array.isArray(payload.results)) {
      throw new AdapterError("INVALID_RESPONSE", "eCFR search response is missing a valid results array.", {
        source: this.sourceId,
      });
    }

    for (const item of payload.results) {
      if (!isPlainRecord(item)) {
        throw new AdapterError("INVALID_RESPONSE", "eCFR search response contains a non-object record in results.", {
          source: this.sourceId,
        });
      }
    }

    return payload.results as EcfrSearchResultRecord[];
  }

  async fetchTitles(): Promise<readonly EcfrTitleSummary[]> {
    const endpoint = joinEndpointUrl(this.baseUrl, ECFR_TITLES_PATH);
    const payload = await fetchJsonWithTimeout<EcfrTitlesResponse>({
      source: this.sourceId,
      url: endpoint,
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": this.userAgent,
      },
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
    });

    if (!isPlainRecord(payload) || !Array.isArray(payload.titles)) {
      throw new AdapterError("INVALID_RESPONSE", "eCFR titles response is missing a valid titles array.", {
        source: this.sourceId,
      });
    }

    for (const item of payload.titles) {
      if (!isPlainRecord(item)) {
        throw new AdapterError("INVALID_RESPONSE", "eCFR titles response contains a non-object item in titles.", {
          source: this.sourceId,
        });
      }
    }

    return payload.titles as EcfrTitleSummary[];
  }

  async getTitle(titleNumber: number): Promise<EcfrTitleSummary | null> {
    const validTitle = validateCfrTitle(titleNumber, this.sourceId);
    const titles = await this.fetchTitles();
    return titles.find((item) => item.number === validTitle) ?? null;
  }

  normalizeRecord(record: EcfrSearchResultRecord): NormalizedDocument {
    if (!isPlainRecord(record as unknown)) {
      throw new AdapterError("INVALID_RESPONSE", "eCFR search record must be a plain object.", {
        source: this.sourceId,
      });
    }

    const hierarchy: EcfrHierarchy = isPlainRecord(record.hierarchy) ? (record.hierarchy as EcfrHierarchy) : {};
    const headings: EcfrHierarchy = isPlainRecord(record.headings) ? (record.headings as EcfrHierarchy) : {};

    const cfrTitle = cleanHierarchyValue(hierarchy.title);
    const chapter = cleanHierarchyValue(hierarchy.chapter);
    const part = cleanHierarchyValue(hierarchy.part);
    const subpart = cleanHierarchyValue(hierarchy.subpart);
    const section = cleanHierarchyValue(hierarchy.section);
    const appendix = cleanHierarchyValue(hierarchy.appendix);

    const sectionHeading = cleanHierarchyValue(headings.section);
    const partHeading = cleanHierarchyValue(headings.part);
    const titleHeading = cleanHierarchyValue(headings.title);
    const recordType = cleanHierarchyValue(record.type);
    const startsOn = cleanHierarchyValue(record.starts_on);
    const endsOn = cleanHierarchyValue(record.ends_on);
    const excerpt =
      typeof record.full_text_excerpt === "string" ? stripHtmlTags(record.full_text_excerpt) : "";

    let citation = "eCFR Regulation";
    if (cfrTitle && section) {
      citation = `${cfrTitle} CFR ${section}`;
    } else if (cfrTitle && part) {
      citation = `${cfrTitle} CFR Part ${part}`;
    } else if (cfrTitle) {
      citation = `Title ${cfrTitle} CFR`;
    }

    const headingLabel = sectionHeading ?? partHeading ?? titleHeading;
    const title = normalizeText(headingLabel ? `${citation}: ${headingLabel}` : citation);

    let url = "https://www.ecfr.gov/";
    if (cfrTitle && section) {
      url = `https://www.ecfr.gov/current/title-${encodeURIComponent(cfrTitle)}/section-${encodeURIComponent(section)}`;
    } else if (cfrTitle && part) {
      url = `https://www.ecfr.gov/current/title-${encodeURIComponent(cfrTitle)}/part-${encodeURIComponent(part)}`;
    } else if (cfrTitle) {
      url = `https://www.ecfr.gov/current/title-${encodeURIComponent(cfrTitle)}`;
    }

    let id: string;
    if (cfrTitle && section) {
      id = `ecfr:title-${cfrTitle}:section-${section}`;
    } else if (cfrTitle && part) {
      id = `ecfr:title-${cfrTitle}:part-${part}`;
    } else if (typeof record.structure_index === "number" && Number.isFinite(record.structure_index)) {
      id = `ecfr:structure-${record.structure_index}`;
    } else {
      id = `ecfr:${sha256Hex(`${title}|${excerpt}`).slice(0, 16)}`;
    }

    const lines: string[] = [`Citation: ${citation}`];
    if (titleHeading) {
      lines.push(`CFR Title: ${titleHeading}`);
    }
    if (part && partHeading) {
      lines.push(`Part ${part}: ${partHeading}`);
    } else if (part) {
      lines.push(`Part: ${part}`);
    }
    if (sectionHeading) {
      lines.push(`Section Heading: ${sectionHeading}`);
    }
    if (startsOn) {
      lines.push(`Effective Date: ${startsOn}`);
    }
    if (excerpt.length > 0) {
      lines.push(`Excerpt: ${excerpt}`);
    }

    const score = typeof record.score === "number" && Number.isFinite(record.score) ? record.score : null;
    const metadata: Record<string, MetadataPrimitive> = {
      cfrTitle,
      chapter,
      part,
      subpart,
      section,
      appendix,
      recordType,
      startsOn,
      endsOn,
      reserved: typeof record.reserved === "boolean" ? record.reserved : null,
      removed: typeof record.removed === "boolean" ? record.removed : null,
      score,
    };

    return createNormalizedDocument({
      id,
      source: this.sourceId,
      title,
      url,
      content: lines.join("\n"),
      publishedAt: startsOn ?? undefined,
      metadata,
    });
  }

  async search(query: EcfrSearchQuery): Promise<readonly NormalizedDocument[]> {
    const records = await this.fetchRecords(query);
    return records.map((record) => this.normalizeRecord(record));
  }
}
