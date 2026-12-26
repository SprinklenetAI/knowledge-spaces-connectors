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
import { createNormalizedDocument, normalizeText, stripHtmlTags } from "../normalize.js";

export const DEFAULT_USASPENDING_BASE_URL = "https://api.usaspending.gov";
export const USASPENDING_SEARCH_PATH = "/api/v2/search/spending_by_award/";
export const DEFAULT_USASPENDING_TIMEOUT_MS = 15_000;
export const DEFAULT_USASPENDING_AWARD_TYPE_CODES = ["A", "B", "C", "D"] as const;

export const DEFAULT_USASPENDING_FIELDS = [
  "Award ID",
  "Recipient Name",
  "Award Amount",
  "Awarding Agency",
  "Awarding Sub Agency",
  "Start Date",
  "End Date",
  "Award Type",
  "Description",
  "generated_internal_id",
] as const;

export interface UsaSpendingAgencyFilter {
  readonly name: string;
  readonly type?: "awarding" | "funding";
  readonly tier?: "toptier" | "subtier";
}

export interface UsaSpendingTimePeriod {
  readonly startDate: string;
  readonly endDate: string;
}

export interface UsaSpendingQuery {
  readonly keywords?: readonly string[];
  readonly awardTypeCodes?: readonly string[];
  readonly agencies?: readonly UsaSpendingAgencyFilter[];
  readonly timePeriod?: readonly UsaSpendingTimePeriod[];
  readonly recipientSearchText?: readonly string[];
  readonly naicsCodes?: readonly string[];
  readonly fields?: readonly string[];
  readonly limit?: number;
  readonly page?: number;
  readonly sort?: string;
  readonly order?: "asc" | "desc";
}

export interface UsaSpendingAwardRecord {
  readonly "Award ID"?: string | null;
  readonly "Recipient Name"?: string | null;
  readonly "Award Amount"?: number | string | null;
  readonly "Awarding Agency"?: string | null;
  readonly "Awarding Sub Agency"?: string | null;
  readonly "Start Date"?: string | null;
  readonly "End Date"?: string | null;
  readonly "Award Type"?: string | null;
  readonly Description?: string | null;
  readonly generated_internal_id?: string | null;
  readonly [key: string]: unknown;
}

interface UsaSpendingSearchResponse {
  readonly results?: unknown;
}

export interface UsaSpendingAdapterOptions {
  readonly baseUrl?: string;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
  readonly userAgent?: string;
  readonly allowInsecureLocalhost?: boolean;
}

const CURRENCY_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

function nonEmptyStrings(values: readonly string[] | undefined, fieldName: string): string[] | undefined {
  if (values === undefined) {
    return undefined;
  }
  const cleaned = values.map((item) => item.trim()).filter((item) => item.length > 0);
  if (cleaned.length === 0) {
    throw new AdapterError("INVALID_QUERY", `${fieldName} must contain at least one non-empty value.`, {
      source: "usaspending",
    });
  }
  return cleaned;
}

function cleanOptionalString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = stripHtmlTags(value);
  return cleaned.length > 0 ? cleaned : null;
}

function parseOptionalAmount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

export class UsaSpendingAdapter implements PublicDataSourceAdapter<UsaSpendingQuery, UsaSpendingAwardRecord> {
  readonly kind = "public-data-source" as const;
  readonly name = "usaspending";
  readonly sourceId = "usaspending";

  private readonly baseUrl: URL;
  private readonly fetchFn: FetchLike;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(options: UsaSpendingAdapterOptions = {}) {
    this.baseUrl = validateHttpsBaseUrl(
      options.baseUrl ?? DEFAULT_USASPENDING_BASE_URL,
      this.sourceId,
      options.allowInsecureLocalhost ?? false,
    );
    this.fetchFn = resolveFetch(options.fetch, this.sourceId);
    this.timeoutMs = validateTimeoutMs(options.timeoutMs, DEFAULT_USASPENDING_TIMEOUT_MS, this.sourceId);
    this.userAgent = options.userAgent ?? "@sprinklenet/knowledge-spaces-connectors/0.1.0";
  }

  buildRequestBody(query: UsaSpendingQuery = {}): Record<string, unknown> {
    const awardTypeCodes =
      query.awardTypeCodes !== undefined
        ? nonEmptyStrings(query.awardTypeCodes, "awardTypeCodes")!
        : [...DEFAULT_USASPENDING_AWARD_TYPE_CODES];

    const fields =
      query.fields !== undefined
        ? nonEmptyStrings(query.fields, "fields")!
        : [...DEFAULT_USASPENDING_FIELDS];

    const limit = query.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new AdapterError("INVALID_QUERY", "limit must be an integer between 1 and 100.", {
        source: this.sourceId,
      });
    }

    const page = query.page ?? 1;
    if (!Number.isInteger(page) || page < 1) {
      throw new AdapterError("INVALID_QUERY", "page must be a positive integer.", {
        source: this.sourceId,
      });
    }

    const order = query.order ?? "desc";
    if (order !== "asc" && order !== "desc") {
      throw new AdapterError("INVALID_QUERY", 'order must be either "asc" or "desc".', {
        source: this.sourceId,
      });
    }

    const sort = (query.sort ?? "Award Amount").trim();
    if (sort.length === 0) {
      throw new AdapterError("INVALID_QUERY", "sort must be a non-empty string.", {
        source: this.sourceId,
      });
    }

    const filters: Record<string, unknown> = {
      award_type_codes: awardTypeCodes,
    };

    const keywords = nonEmptyStrings(query.keywords, "keywords");
    if (keywords) {
      filters.keywords = keywords;
    }

    const recipientSearchText = nonEmptyStrings(query.recipientSearchText, "recipientSearchText");
    if (recipientSearchText) {
      filters.recipient_search_text = recipientSearchText;
    }

    const naicsCodes = nonEmptyStrings(query.naicsCodes, "naicsCodes");
    if (naicsCodes) {
      filters.naics_codes = naicsCodes;
    }

    if (query.agencies !== undefined) {
      if (query.agencies.length === 0) {
        throw new AdapterError("INVALID_QUERY", "agencies must contain at least one agency filter.", {
          source: this.sourceId,
        });
      }
      filters.agencies = query.agencies.map((agency) => {
        const name = agency.name.trim();
        if (name.length === 0) {
          throw new AdapterError("INVALID_QUERY", "agency.name must be a non-empty string.", {
            source: this.sourceId,
          });
        }
        return {
          type: agency.type ?? "awarding",
          tier: agency.tier ?? "toptier",
          name,
        };
      });
    }

    if (query.timePeriod !== undefined) {
      if (query.timePeriod.length === 0) {
        throw new AdapterError("INVALID_QUERY", "timePeriod must contain at least one date range.", {
          source: this.sourceId,
        });
      }
      filters.time_period = query.timePeriod.map((range) => {
        const startDate = validateIsoDate(range.startDate, "timePeriod.startDate", this.sourceId);
        const endDate = validateIsoDate(range.endDate, "timePeriod.endDate", this.sourceId);
        if (startDate > endDate) {
          throw new AdapterError(
            "INVALID_QUERY",
            `timePeriod.startDate (${startDate}) must be on or before endDate (${endDate}).`,
            { source: this.sourceId },
          );
        }
        return { start_date: startDate, end_date: endDate };
      });
    }

    return {
      fields,
      filters,
      limit,
      page,
      sort,
      order,
    };
  }

  async fetchRecords(query: UsaSpendingQuery = {}): Promise<readonly UsaSpendingAwardRecord[]> {
    const requestBody = this.buildRequestBody(query);
    const endpoint = joinEndpointUrl(this.baseUrl, USASPENDING_SEARCH_PATH);

    const payload = await fetchJsonWithTimeout<UsaSpendingSearchResponse>({
      source: this.sourceId,
      url: endpoint,
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": this.userAgent,
      },
      body: JSON.stringify(requestBody),
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
    });

    if (!isPlainRecord(payload) || !Array.isArray(payload.results)) {
      throw new AdapterError("INVALID_RESPONSE", "USAspending response is missing a valid results array.", {
        source: this.sourceId,
      });
    }

    for (const item of payload.results) {
      if (!isPlainRecord(item)) {
        throw new AdapterError("INVALID_RESPONSE", "USAspending response contains a non-object record in results.", {
          source: this.sourceId,
        });
      }
    }

    return payload.results as UsaSpendingAwardRecord[];
  }

  normalizeRecord(record: UsaSpendingAwardRecord): NormalizedDocument {
    if (!isPlainRecord(record as unknown)) {
      throw new AdapterError("INVALID_RESPONSE", "USAspending award record must be a plain object.", {
        source: this.sourceId,
      });
    }

    const generatedInternalId = cleanOptionalString(record.generated_internal_id);
    const awardId = cleanOptionalString(record["Award ID"]) ?? generatedInternalId ?? "unknown-award";
    const recipientName = cleanOptionalString(record["Recipient Name"]) ?? "Unknown Recipient";
    const awardingAgency = cleanOptionalString(record["Awarding Agency"]);
    const awardingSubAgency = cleanOptionalString(record["Awarding Sub Agency"]);
    const awardType = cleanOptionalString(record["Award Type"]);
    const startDate = cleanOptionalString(record["Start Date"]);
    const endDate = cleanOptionalString(record["End Date"]);
    const description = cleanOptionalString(record.Description);
    const awardAmount = parseOptionalAmount(record["Award Amount"]);

    const canonicalAwardSlug = generatedInternalId ?? awardId;
    const url = `https://www.usaspending.gov/award/${encodeURIComponent(canonicalAwardSlug)}`;
    const title = normalizeText(`${recipientName} (${awardId})`);

    const lines: string[] = [
      `Recipient: ${recipientName}`,
      `Award ID: ${awardId}`,
      `Award Amount: ${awardAmount !== null ? CURRENCY_FORMATTER.format(awardAmount) : "Not reported"}`,
    ];

    if (awardType) {
      lines.push(`Award Type: ${awardType}`);
    }
    if (awardingAgency) {
      lines.push(`Awarding Agency: ${awardingAgency}`);
    }
    if (awardingSubAgency) {
      lines.push(`Awarding Sub Agency: ${awardingSubAgency}`);
    }
    if (startDate && endDate) {
      lines.push(`Period of Performance: ${startDate} to ${endDate}`);
    } else if (startDate) {
      lines.push(`Start Date: ${startDate}`);
    } else if (endDate) {
      lines.push(`End Date: ${endDate}`);
    }
    if (description) {
      lines.push(`Description: ${description}`);
    }

    const metadata: Record<string, MetadataPrimitive> = {
      awardId,
      generatedInternalId,
      recipientName,
      awardAmount,
      awardingAgency,
      awardingSubAgency,
      awardType,
      startDate,
      endDate,
    };

    return createNormalizedDocument({
      id: `usaspending:${canonicalAwardSlug}`,
      source: this.sourceId,
      title,
      url,
      content: lines.join("\n"),
      publishedAt: startDate ?? undefined,
      metadata,
    });
  }

  async search(query: UsaSpendingQuery = {}): Promise<readonly NormalizedDocument[]> {
    const records = await this.fetchRecords(query);
    return records.map((record) => this.normalizeRecord(record));
  }
}
