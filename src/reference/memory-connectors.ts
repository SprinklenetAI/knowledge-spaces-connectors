import {
  AdapterError,
  type IdentityConnector,
  type LearningRecordsConnector,
  type WorkTaskStatus,
  type WorkTrackingConnector,
} from "../contracts.js";

const VALID_TASK_STATUSES = new Set<WorkTaskStatus>(["open", "in_progress", "done"]);

export interface InMemoryIdentityUser {
  readonly subject: string;
  readonly displayName: string;
  readonly roles?: readonly string[];
}

export interface InMemoryIdentityConnectorOptions {
  readonly name?: string;
  readonly users?: readonly InMemoryIdentityUser[];
}

interface StoredIdentityUser {
  subject: string;
  displayName: string;
  roles: Set<string>;
}

/**
 * Reference in-memory IdentityConnector for local development and automated testing.
 */
export class InMemoryIdentityConnector implements IdentityConnector {
  readonly kind = "identity" as const;
  readonly name: string;

  private readonly users = new Map<string, StoredIdentityUser>();

  constructor(options: InMemoryIdentityConnectorOptions = {}) {
    this.name = options.name?.trim() || "in-memory-identity";
    for (const user of options.users ?? []) {
      this.upsertUser(user);
    }
  }

  upsertUser(user: InMemoryIdentityUser): void {
    const subject = user.subject.trim();
    const displayName = user.displayName.trim();
    if (subject.length === 0 || displayName.length === 0) {
      throw new AdapterError("INVALID_QUERY", "subject and displayName must be non-empty strings.", {
        source: this.name,
      });
    }
    const roles = new Set(
      (user.roles ?? []).map((role) => role.trim()).filter((role) => role.length > 0),
    );
    this.users.set(subject, { subject, displayName, roles });
  }

  grantRole(subject: string, role: string): void {
    const existing = this.users.get(subject.trim());
    const normalizedRole = role.trim();
    if (!existing || normalizedRole.length === 0) {
      throw new AdapterError("INVALID_QUERY", "Cannot grant role to an unknown user or empty role.", {
        source: this.name,
      });
    }
    existing.roles.add(normalizedRole);
  }

  revokeRole(subject: string, role: string): void {
    const existing = this.users.get(subject.trim());
    if (!existing) {
      return;
    }
    existing.roles.delete(role.trim());
  }

  async resolveUser(subject: string): Promise<{ subject: string; displayName: string } | null> {
    const trimmed = subject.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const found = this.users.get(trimmed);
    if (!found) {
      return null;
    }
    return {
      subject: found.subject,
      displayName: found.displayName,
    };
  }

  async verifyRole(subject: string, role: string): Promise<boolean> {
    const trimmedSubject = subject.trim();
    const trimmedRole = role.trim();
    if (trimmedSubject.length === 0 || trimmedRole.length === 0) {
      return false;
    }
    const found = this.users.get(trimmedSubject);
    return found ? found.roles.has(trimmedRole) : false;
  }
}

export interface InMemoryWorkTask {
  readonly key: string;
  readonly useCaseId: number;
  readonly title: string;
  readonly owner: string;
  readonly requestId: string;
  readonly status: WorkTaskStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface InMemoryWorkTrackingConnectorOptions {
  readonly name?: string;
  readonly keyPrefix?: string;
}

/**
 * Reference in-memory WorkTrackingConnector enforcing strict idempotent requestId handling.
 */
export class InMemoryWorkTrackingConnector implements WorkTrackingConnector {
  readonly kind = "work-tracking" as const;
  readonly name: string;

  private readonly keyPrefix: string;
  private readonly tasksByKey = new Map<string, InMemoryWorkTask>();
  private readonly keyByRequestId = new Map<string, string>();
  private sequence = 0;

  constructor(options: InMemoryWorkTrackingConnectorOptions = {}) {
    this.name = options.name?.trim() || "in-memory-work-tracking";
    const prefix = (options.keyPrefix ?? "GOV").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_-]{0,15}$/.test(prefix)) {
      throw new AdapterError(
        "INVALID_CONFIG",
        'keyPrefix must start with a letter and use 1 to 16 letters, digits, "-", or "_" characters.',
        { source: this.name },
      );
    }
    this.keyPrefix = prefix;
  }

  async createTask(input: {
    useCaseId: number;
    title: string;
    owner: string;
    requestId: string;
  }): Promise<{ key: string }> {
    const requestId = input.requestId.trim();
    const title = input.title.trim();
    const owner = input.owner.trim();

    if (!Number.isInteger(input.useCaseId) || input.useCaseId < 1) {
      throw new AdapterError("INVALID_QUERY", "useCaseId must be a positive integer.", { source: this.name });
    }
    if (title.length === 0) {
      throw new AdapterError("INVALID_QUERY", "title must be a non-empty string.", { source: this.name });
    }
    if (owner.length === 0) {
      throw new AdapterError("INVALID_QUERY", "owner must be a non-empty string.", { source: this.name });
    }
    if (requestId.length === 0) {
      throw new AdapterError("INVALID_QUERY", "requestId must be a non-empty string.", { source: this.name });
    }

    const existingKey = this.keyByRequestId.get(requestId);
    if (existingKey !== undefined) {
      const existingTask = this.tasksByKey.get(existingKey)!;
      if (
        existingTask.useCaseId !== input.useCaseId ||
        existingTask.title !== title ||
        existingTask.owner !== owner
      ) {
        throw new AdapterError(
          "IDEMPOTENCY_CONFLICT",
          `requestId "${requestId}" was already used for task ${existingKey} with different attributes.`,
          { source: this.name },
        );
      }
      return { key: existingKey };
    }

    this.sequence += 1;
    const key = `${this.keyPrefix}-${this.sequence}`;
    const timestamp = new Date().toISOString();
    const task: InMemoryWorkTask = {
      key,
      useCaseId: input.useCaseId,
      title,
      owner,
      requestId,
      status: "open",
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.tasksByKey.set(key, task);
    this.keyByRequestId.set(requestId, key);

    return { key };
  }

  async transitionTask(key: string, status: WorkTaskStatus): Promise<void> {
    if (!VALID_TASK_STATUSES.has(status)) {
      throw new AdapterError("INVALID_QUERY", `Invalid task status: ${String(status)}.`, { source: this.name });
    }

    const trimmedKey = key.trim();
    const existing = this.tasksByKey.get(trimmedKey);
    if (!existing) {
      throw new AdapterError("TASK_NOT_FOUND", `Task not found: ${trimmedKey}.`, { source: this.name });
    }

    this.tasksByKey.set(trimmedKey, {
      ...existing,
      status,
      updatedAt: new Date().toISOString(),
    });
  }

  getTask(key: string): InMemoryWorkTask | null {
    const found = this.tasksByKey.get(key.trim());
    return found ? { ...found } : null;
  }

  listTasks(): readonly InMemoryWorkTask[] {
    return Array.from(this.tasksByKey.values(), (task) => ({ ...task }));
  }
}

export interface InMemoryLearningRecord {
  readonly subject: string;
  readonly course: string;
  readonly completedAt: string;
}

export interface InMemoryLearningRecordsConnectorOptions {
  readonly name?: string;
  readonly completions?: readonly InMemoryLearningRecord[];
}

/**
 * Reference in-memory LearningRecordsConnector for local development and automated testing.
 */
export class InMemoryLearningRecordsConnector implements LearningRecordsConnector {
  readonly kind = "learning-records" as const;
  readonly name: string;

  private readonly records = new Map<string, string>();

  constructor(options: InMemoryLearningRecordsConnectorOptions = {}) {
    this.name = options.name?.trim() || "in-memory-learning-records";
    for (const item of options.completions ?? []) {
      this.recordCompletion(item.subject, item.course, item.completedAt);
    }
  }

  private static compositeKey(subject: string, course: string): string {
    return `${subject}\u0000${course}`;
  }

  recordCompletion(subject: string, course: string, completedAt = new Date().toISOString()): void {
    const trimmedSubject = subject.trim();
    const trimmedCourse = course.trim();
    const trimmedCompletedAt = completedAt.trim();
    if (trimmedSubject.length === 0 || trimmedCourse.length === 0 || trimmedCompletedAt.length === 0) {
      throw new AdapterError("INVALID_QUERY", "subject, course, and completedAt must be non-empty strings.", {
        source: this.name,
      });
    }
    this.records.set(
      InMemoryLearningRecordsConnector.compositeKey(trimmedSubject, trimmedCourse),
      trimmedCompletedAt,
    );
  }

  async readCompletion(subject: string, course: string): Promise<{ completedAt: string } | null> {
    const trimmedSubject = subject.trim();
    const trimmedCourse = course.trim();
    if (trimmedSubject.length === 0 || trimmedCourse.length === 0) {
      return null;
    }
    const completedAt = this.records.get(
      InMemoryLearningRecordsConnector.compositeKey(trimmedSubject, trimmedCourse),
    );
    return completedAt !== undefined ? { completedAt } : null;
  }
}
