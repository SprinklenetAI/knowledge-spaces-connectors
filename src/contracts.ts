export interface Connector<Kind extends string = string> {
  readonly kind: Kind;
  readonly name: string;
}

export interface IdentityConnector extends Connector<"identity"> {
  resolveUser(subject: string): Promise<{ subject: string; displayName: string } | null>;
  verifyRole(subject: string, role: string): Promise<boolean>;
}

export interface WorkTrackingConnector extends Connector<"work-tracking"> {
  createTask(input: { useCaseId: number; title: string; owner: string; requestId: string }): Promise<{ key: string }>;
  transitionTask(key: string, status: "open" | "in_progress" | "done"): Promise<void>;
}

export interface LearningRecordsConnector extends Connector<"learning-records"> {
  readCompletion(subject: string, course: string): Promise<{ completedAt: string } | null>;
}

export type WorkTaskStatus = "open" | "in_progress" | "done";

export type MetadataPrimitive = string | number | boolean | null;

export interface NormalizedDocument {
  readonly id: string;
  readonly source: string;
  readonly title: string;
  readonly url: string;
  readonly content: string;
  readonly publishedAt?: string;
  readonly metadata: Readonly<Record<string, MetadataPrimitive>>;
  readonly contentHash: string;
}

export interface ContextCitation {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly contentHash: string;
  readonly publishedAt?: string;
}

export interface KnowledgeSpacesContextPayload {
  readonly source: string;
  readonly generatedAt: string;
  readonly documentCount: number;
  readonly includedCount: number;
  readonly truncated: boolean;
  readonly charLength: number;
  readonly byteLength: number;
  readonly context: string;
  readonly citations: readonly ContextCitation[];
  readonly [key: string]: unknown;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface PublicDataSourceAdapter<TQuery, TRawRecord = unknown> extends Connector<"public-data-source"> {
  readonly sourceId: string;
  fetchRecords(query: TQuery): Promise<readonly TRawRecord[]>;
  normalizeRecord(record: TRawRecord): NormalizedDocument;
  search(query: TQuery): Promise<readonly NormalizedDocument[]>;
}

export type AdapterErrorCode =
  | "INVALID_CONFIG"
  | "INVALID_QUERY"
  | "UPSTREAM_HTTP_ERROR"
  | "INVALID_RESPONSE"
  | "TIMEOUT_ERROR"
  | "NETWORK_ERROR"
  | "IDEMPOTENCY_CONFLICT"
  | "TASK_NOT_FOUND";

export interface AdapterErrorOptions {
  readonly source: string;
  readonly statusCode?: number;
  readonly cause?: unknown;
}

export class AdapterError extends Error {
  readonly code: AdapterErrorCode;
  readonly source: string;
  readonly statusCode?: number;

  constructor(code: AdapterErrorCode, message: string, options: AdapterErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AdapterError";
    this.code = code;
    this.source = options.source;
    if (options.statusCode !== undefined) {
      this.statusCode = options.statusCode;
    }
  }
}
