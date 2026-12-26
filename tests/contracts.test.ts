import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AdapterError,
  InMemoryIdentityConnector,
  InMemoryLearningRecordsConnector,
  InMemoryWorkTrackingConnector,
  buildKnowledgeSpacesContext,
  createNormalizedDocument,
  type Connector,
  type IdentityConnector,
  type KnowledgeSpacesContextPayload,
  type LearningRecordsConnector,
  type WorkTrackingConnector,
} from "../src/index.js";

describe("Frozen connector contracts", () => {
  it("satisfies exact Merlin-compatible Connector, IdentityConnector, WorkTrackingConnector, and LearningRecordsConnector signatures", async () => {
    const identity: IdentityConnector = new InMemoryIdentityConnector({
      users: [{ subject: "user-101", displayName: "Morgan Rivera", roles: ["reviewer"] }],
    });
    const work: WorkTrackingConnector = new InMemoryWorkTrackingConnector({ keyPrefix: "GOV" });
    const learning: LearningRecordsConnector = new InMemoryLearningRecordsConnector({
      completions: [{ subject: "user-101", course: "ai-governance-101", completedAt: "2026-10-01T12:00:00.000Z" }],
    });

    const allConnectors: readonly Connector[] = [identity, work, learning];
    assert.deepEqual(
      allConnectors.map((item) => item.kind),
      ["identity", "work-tracking", "learning-records"],
    );

    const resolved: { subject: string; displayName: string } | null = await identity.resolveUser("user-101");
    assert.deepEqual(resolved, { subject: "user-101", displayName: "Morgan Rivera" });

    const hasRole: boolean = await identity.verifyRole("user-101", "reviewer");
    assert.equal(hasRole, true);

    const created: { key: string } = await work.createTask({
      useCaseId: 7,
      title: "Approve intake assessment",
      owner: "user-101",
      requestId: "req-intake-7",
    });
    assert.equal(created.key, "GOV-1");

    const transitionResult: void = await work.transitionTask(created.key, "done");
    assert.equal(transitionResult, undefined);

    const completion: { completedAt: string } | null = await learning.readCompletion("user-101", "ai-governance-101");
    assert.deepEqual(completion, { completedAt: "2026-10-01T12:00:00.000Z" });
  });

  it("produces KnowledgeSpacesContextPayload directly assignable to POST /bots/{bot_id}/chat context", () => {
    const doc = createNormalizedDocument({
      id: "doc-1",
      source: "reference-source",
      title: "Governance Control Summary",
      url: "https://sprinklenet.com/governance/",
      content: "Maintain an immutable audit record for every governed prompt and response.",
      metadata: { category: "governance" },
    });

    const payload: KnowledgeSpacesContextPayload = buildKnowledgeSpacesContext("reference-source", [doc]);
    const chatRequestBody: { session_id: string; text: string; context?: string | Record<string, unknown> } = {
      session_id: "9f1c2d7e-3b4a-4c5d-8e6f-0a1b2c3d4e5f",
      text: "What governance controls apply?",
      context: payload,
    };

    assert.equal(chatRequestBody.context, payload);
    assert.equal(payload.includedCount, 1);
  });
});

describe("InMemoryIdentityConnector", () => {
  it("resolves users, verifies roles, supports grant/revoke, and returns defensive copies", async () => {
    const connector = new InMemoryIdentityConnector({
      users: [{ subject: "alice@agency.gov", displayName: "Alice Carter", roles: ["analyst"] }],
    });

    const first = await connector.resolveUser("alice@agency.gov");
    assert.deepEqual(first, { subject: "alice@agency.gov", displayName: "Alice Carter" });

    // Mutating returned object does not mutate internal state.
    if (first) {
      first.displayName = "Tampered Name";
    }
    const second = await connector.resolveUser("alice@agency.gov");
    assert.equal(second?.displayName, "Alice Carter");

    assert.equal(await connector.verifyRole("alice@agency.gov", "analyst"), true);
    assert.equal(await connector.verifyRole("alice@agency.gov", "approver"), false);

    connector.grantRole("alice@agency.gov", "approver");
    assert.equal(await connector.verifyRole("alice@agency.gov", "approver"), true);

    connector.revokeRole("alice@agency.gov", "analyst");
    assert.equal(await connector.verifyRole("alice@agency.gov", "analyst"), false);

    assert.equal(await connector.resolveUser("unknown@agency.gov"), null);
    assert.equal(await connector.resolveUser("   "), null);
    assert.equal(await connector.verifyRole("unknown@agency.gov", "approver"), false);
    assert.equal(await connector.verifyRole("alice@agency.gov", "  "), false);
  });

  it("rejects empty subject or displayName on upsertUser", () => {
    const connector = new InMemoryIdentityConnector();
    assert.throws(
      () => connector.upsertUser({ subject: " ", displayName: "Valid Name" }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );
    assert.throws(
      () => connector.grantRole("missing-user", "admin"),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );
  });
});

describe("InMemoryWorkTrackingConnector", () => {
  it("enforces strict idempotent requestId replay without creating duplicate tasks", async () => {
    const connector = new InMemoryWorkTrackingConnector({ keyPrefix: "MRN" });

    const first = await connector.createTask({
      useCaseId: 12,
      title: "Complete privacy impact review",
      owner: "lead@agency.gov",
      requestId: "req-12-privacy",
    });

    const replay = await connector.createTask({
      useCaseId: 12,
      title: "Complete privacy impact review",
      owner: "lead@agency.gov",
      requestId: "req-12-privacy",
    });

    assert.equal(first.key, "MRN-1");
    assert.equal(replay.key, "MRN-1");
    assert.equal(connector.listTasks().length, 1);

    const secondTask = await connector.createTask({
      useCaseId: 13,
      title: "Verify logging retention",
      owner: "secops@agency.gov",
      requestId: "req-13-logging",
    });
    assert.equal(secondTask.key, "MRN-2");
    assert.equal(connector.listTasks().length, 2);
  });

  it("rejects conflicting payload attributes reused under an existing requestId", async () => {
    const connector = new InMemoryWorkTrackingConnector();

    await connector.createTask({
      useCaseId: 20,
      title: "Initial review",
      owner: "owner-a",
      requestId: "req-20",
    });

    await assert.rejects(
      () =>
        connector.createTask({
          useCaseId: 20,
          title: "Changed review title",
          owner: "owner-a",
          requestId: "req-20",
        }),
      (error: unknown) => error instanceof AdapterError && error.code === "IDEMPOTENCY_CONFLICT",
    );
  });

  it("transitions task status across open, in_progress, and done and validates inputs", async () => {
    const connector = new InMemoryWorkTrackingConnector();
    const { key } = await connector.createTask({
      useCaseId: 31,
      title: "Validate model card",
      owner: "risk@agency.gov",
      requestId: "req-31",
    });

    assert.equal(connector.getTask(key)?.status, "open");

    await connector.transitionTask(key, "in_progress");
    assert.equal(connector.getTask(key)?.status, "in_progress");

    await connector.transitionTask(key, "done");
    assert.equal(connector.getTask(key)?.status, "done");

    await assert.rejects(
      () => connector.transitionTask("GOV-999", "done"),
      (error: unknown) => error instanceof AdapterError && error.code === "TASK_NOT_FOUND",
    );

    await assert.rejects(
      () => connector.transitionTask(key, "closed" as "done"),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    await assert.rejects(
      () =>
        connector.createTask({
          useCaseId: 0,
          title: "Invalid ID",
          owner: "risk@agency.gov",
          requestId: "req-invalid",
        }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    await assert.rejects(
      () =>
        connector.createTask({
          useCaseId: 32,
          title: "   ",
          owner: "risk@agency.gov",
          requestId: "req-blank-title",
        }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    await assert.rejects(
      () =>
        connector.createTask({
          useCaseId: 32,
          title: "Valid title",
          owner: "risk@agency.gov",
          requestId: "   ",
        }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    assert.throws(
      () => new InMemoryWorkTrackingConnector({ keyPrefix: "123-BAD" }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_CONFIG",
    );
  });
});

describe("InMemoryLearningRecordsConnector", () => {
  it("stores and reads course completion timestamps accurately", async () => {
    const connector = new InMemoryLearningRecordsConnector({
      completions: [
        {
          subject: "officer@agency.gov",
          course: "secure-ai-operations",
          completedAt: "2026-11-20T09:15:00.000Z",
        },
      ],
    });

    assert.deepEqual(await connector.readCompletion("officer@agency.gov", "secure-ai-operations"), {
      completedAt: "2026-11-20T09:15:00.000Z",
    });

    connector.recordCompletion("officer@agency.gov", "data-handling-201", "2026-12-02T16:45:00.000Z");
    assert.deepEqual(await connector.readCompletion("officer@agency.gov", "data-handling-201"), {
      completedAt: "2026-12-02T16:45:00.000Z",
    });

    assert.equal(await connector.readCompletion("officer@agency.gov", "unassigned-course"), null);
    assert.equal(await connector.readCompletion("   ", "secure-ai-operations"), null);

    assert.throws(
      () => connector.recordCompletion("officer@agency.gov", "   ", "2026-12-02T16:45:00.000Z"),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );
  });
});
