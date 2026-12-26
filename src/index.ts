export {
  AdapterError,
  type AdapterErrorCode,
  type AdapterErrorOptions,
  type Connector,
  type ContextCitation,
  type FetchLike,
  type IdentityConnector,
  type KnowledgeSpacesContextPayload,
  type LearningRecordsConnector,
  type MetadataPrimitive,
  type NormalizedDocument,
  type PublicDataSourceAdapter,
  type WorkTaskStatus,
  type WorkTrackingConnector,
} from "./contracts.js";

export {
  DEFAULT_MAX_CONTEXT_CHARS,
  buildKnowledgeSpacesContext,
  createNormalizedDocument,
  decodeHtmlEntities,
  hashContent,
  normalizeText,
  sha256Hex,
  stripHtmlTags,
  truncateToBounds,
  type BuildContextOptions,
  type CreateNormalizedDocumentInput,
  type TruncateBoundsOptions,
  type TruncateResult,
} from "./normalize.js";

export {
  DEFAULT_USASPENDING_AWARD_TYPE_CODES,
  DEFAULT_USASPENDING_BASE_URL,
  DEFAULT_USASPENDING_FIELDS,
  DEFAULT_USASPENDING_TIMEOUT_MS,
  USASPENDING_SEARCH_PATH,
  UsaSpendingAdapter,
  type UsaSpendingAdapterOptions,
  type UsaSpendingAgencyFilter,
  type UsaSpendingAwardRecord,
  type UsaSpendingQuery,
  type UsaSpendingTimePeriod,
} from "./adapters/usaspending.js";

export {
  DEFAULT_ECFR_BASE_URL,
  DEFAULT_ECFR_TIMEOUT_MS,
  ECFR_SEARCH_PATH,
  ECFR_TITLES_PATH,
  EcfrAdapter,
  MAX_CFR_TITLE,
  MIN_CFR_TITLE,
  type EcfrAdapterOptions,
  type EcfrHierarchy,
  type EcfrSearchQuery,
  type EcfrSearchResultRecord,
  type EcfrTitleSummary,
} from "./adapters/ecfr.js";

export {
  InMemoryIdentityConnector,
  InMemoryLearningRecordsConnector,
  InMemoryWorkTrackingConnector,
  type InMemoryIdentityConnectorOptions,
  type InMemoryIdentityUser,
  type InMemoryLearningRecord,
  type InMemoryLearningRecordsConnectorOptions,
  type InMemoryWorkTask,
  type InMemoryWorkTrackingConnectorOptions,
} from "./reference/memory-connectors.js";
