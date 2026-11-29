import { describe, expect, test } from "bun:test";
import type { AiGateway } from "../src/ai-port.ts";
import { createAiRequestStore } from "../src/ai-requests.ts";
import { buildApp } from "../src/app.ts";
import { createAccounts, type ExternalIdentityVerifier } from "../src/auth.ts";
import { createEphemeralSql } from "../src/compat.ts";
import { createDataAiRoutes } from "../src/data-ai.ts";
import { canonicalDigest } from "../src/json.ts";
import { createLedger } from "../src/ledger.ts";
import { createMetering } from "../src/metering.ts";
import { minorToMicros } from "../src/money.ts";
import { createMemoryObjectStore } from "../src/objects-mem.ts";
import { InMemoryTakoformResourceDriver } from "../src/takoform/memory-driver.ts";
import { createWorkerDataServices } from "../src/worker-data-services.ts";
import { TEST_TAKOFORM_V2_CONFIG } from "./helpers/takoform-v2-config.ts";

const identity: ExternalIdentityVerifier = {
  async verify({ assertion }) {
    return {
      providerSubject: assertion,
      email: `${assertion}@example.com`,
      displayName: assertion,
    };
  },
};

async function fixture(
  funds = 1_000,
  failFirstUsageRecord = false,
  responseOverride?: unknown,
  prices = { inputMinorPerMillionTokens: 1_000_000, outputMinorPerMillionTokens: 1_000_000 },
  limits = { maxInputTokens: 100, maxOutputTokens: 10 },
) {
  const sql = createEphemeralSql();
  const clock = () => new Date("2026-08-18T12:00:00.000Z");
  let identityCounter = 0;
  const accounts = createAccounts({
    sql,
    identity,
    clock,
    randomId: () => `fixed${++identityCounter}`,
  });
  const ledger = createLedger(sql, clock);
  const metering = createMetering({ sql, ledger, clock, randomId: () => "meter" });
  const signedIn = await accounts.signIn({ provider: "google", assertion: "owner" });
  const owner = await accounts.authenticate(`Bearer ${signedIn.sessionToken}`);
  if (!owner) throw new Error("owner did not authenticate");
  const organization = await accounts.createOrganization({ actor: owner, name: "Acme" });
  if (funds > 0) {
    await ledger.fund({
      organizationId: organization.id,
      fundingRef: "seed",
      amountMicros: minorToMicros(funds),
      kind: "purchased",
      consumptionClass: "purchased",
    });
  }
  const scoped = await accounts.createApiKey({
    actor: owner,
    organizationId: organization.id,
    name: "ai-client",
    scopes: ["ai:invoke"],
    expiresInSeconds: 3_600,
  });
  const unscoped = await accounts.createApiKey({
    actor: owner,
    organizationId: organization.id,
    name: "reader",
    scopes: ["catalog:read"],
    expiresInSeconds: 3_600,
  });
  const calls: unknown[] = [];
  const gateway: AiGateway = {
    models: [
      {
        id: "takoserver-text",
        created: 1_787_054_400,
        ownedBy: "takoserver",
        limits,
        price: prices,
      },
    ],
    async chat(request) {
      calls.push(request);
      if (responseOverride !== undefined) return responseOverride;
      return {
        id: "chatcmpl_1",
        object: "chat.completion",
        created: 1_787_054_400,
        model: "takoserver-text",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "hello" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      };
    },
  };
  const routes = createDataAiRoutes({
    accounts,
    gateway,
    ledger,
    sql,
    record: async (usage) => {
      if (failFirstUsageRecord) {
        failFirstUsageRecord = false;
        throw new Error("usage store unavailable");
      }
      await metering.recordAi(usage);
    },
    clock,
    randomId: () => "req_fixed",
  });
  const call = (path: string, token: string | null, init: RequestInit = {}) => {
    const url = new URL(`https://api.example.test${path}`);
    return routes(
      new Request(url, {
        ...init,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...((init.headers as Record<string, string>) ?? {}),
        },
      }),
      url,
    );
  };
  return { call, calls, scoped, unscoped, ledger, organization, sql, accounts, owner };
}

const WORKER_AI_MODELS = JSON.stringify([
  {
    id: "takoserver-text",
    upstreamId: "@cf/meta/llama-3.1-8b-instruct-fp8",
    created: 1_787_054_400,
    ownedBy: "takoserver",
    maxInputTokens: 100,
    maxOutputTokens: 10,
    inputMinorPerMillionTokens: 1_000_000,
    outputMinorPerMillionTokens: 1_000_000,
  },
]);

async function workerCompositionFixture(nativeOutput: unknown) {
  const sql = createEphemeralSql();
  const clock = () => new Date("2026-08-18T12:00:00.000Z");
  let identityCounter = 0;
  const accounts = createAccounts({
    sql,
    identity,
    clock,
    randomId: () => `worker-fixed${++identityCounter}`,
  });
  const ledger = createLedger(sql, clock);
  const signedIn = await accounts.signIn({ provider: "google", assertion: "owner" });
  const owner = await accounts.authenticate(`Bearer ${signedIn.sessionToken}`);
  if (!owner) throw new Error("owner did not authenticate");
  const organization = await accounts.createOrganization({ actor: owner, name: "Acme" });
  await ledger.fund({
    organizationId: organization.id,
    fundingRef: "seed",
    amountMicros: minorToMicros(1_000),
    kind: "purchased",
    consumptionClass: "purchased",
  });
  const scoped = await accounts.createApiKey({
    actor: owner,
    organizationId: organization.id,
    name: "ai-client",
    scopes: ["ai:invoke"],
    expiresInSeconds: 3_600,
  });

  const calls: unknown[][] = [];
  const services = createWorkerDataServices({
    AI: {
      async run(...input) {
        calls.push(input);
        return nativeOutput;
      },
    },
    TAKOSERVER_AI_MODELS: WORKER_AI_MODELS,
  });
  const app = buildApp({
    v2: TEST_TAKOFORM_V2_CONFIG,
    sql,
    objects: createMemoryObjectStore(),
    identity,
    settlement: {
      async verify() {
        throw new Error("settlement is not used by this fixture");
      },
    },
    ...(services.ai ? { ai: services.ai } : {}),
    publicOrigin: "https://api.example.test",
    forms: [],
    hostForms: [],
    offerings: [],
    driver: new InMemoryTakoformResourceDriver(),
    clock,
    randomId: () => "worker_ai_request",
  });
  const call = (init: RequestInit = {}) =>
    app.fetch(
      new Request("https://api.example.test/v1/ai/chat/completions", {
        method: "POST",
        ...init,
        headers: {
          authorization: `Bearer ${scoped.secret}`,
          "content-type": "application/json",
          "idempotency-key": "worker-composition-chat",
          ...((init.headers as Record<string, string>) ?? {}),
        },
        body:
          init.body ??
          JSON.stringify({
            model: "takoserver-text",
            messages: [{ role: "user", content: "hello" }],
            max_tokens: 10,
          }),
      }),
    );

  return { call, calls, ledger, organization, sql };
}

test("AI transitions preserve exact durable replay and reject a different outcome", async () => {
  const sql = createEphemeralSql();
  const store = createAiRequestStore(sql, () => new Date("2026-08-18T12:00:00.000Z"));
  const claim = await store.claim({
    organizationId: "org-a",
    idempotencyKey: "same-request",
    fingerprint: "request-fingerprint",
    requestId: "request-a",
    ceilingMicros: 10,
  });
  const ready = await store.ready(claim);
  const readyPhase: "ready" = ready.phase;
  expect(readyPhase).toBe("ready");
  expect(await store.ready(claim)).toEqual(ready);
  const dispatched = await store.dispatched(claim, ready);
  expect(dispatched.phase).toBe("dispatched");

  const outcome = {
    kind: "result" as const,
    requestId: dispatched.requestId,
    moneyPolicy: dispatched.moneyPolicy,
    ceilingMicros: dispatched.ceilingMicros,
    actualMicros: 3,
    responseStatus: 200,
    responseBody: { z: "retained", a: "canonical" },
    usageModel: null,
    inputTokens: 0,
    outputTokens: 0,
  };
  const staged = await store.stage(claim, outcome);
  expect(staged.phase).toBe("staged");
  await expect(store.stage(claim, { ...outcome, actualMicros: 4 })).rejects.toMatchObject({
    code: "state_conflict",
  });
  const completed = await store.finish(claim, staged);
  const completedPhase: "completed" = completed.phase;
  expect(completedPhase).toBe("completed");
  const replayed = await store.finish(claim, staged);
  expect(replayed).toEqual(completed);
  expect(JSON.stringify(completed.responseBody)).toBe('{"z":"retained","a":"canonical"}');
  expect(JSON.stringify(replayed.responseBody)).toBe('{"a":"canonical","z":"retained"}');
});

describe("OpenAI-compatible AI data plane", () => {
  test("lists only configured models to an ai-scoped organization key", async () => {
    const { call, scoped, unscoped } = await fixture();

    expect((await call("/v1/ai/models", null))?.status).toBe(401);
    expect((await call("/v1/ai/models", unscoped.secret))?.status).toBe(401);

    const response = await call("/v1/ai/models", scoped.secret);
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({
      object: "list",
      data: [
        {
          id: "takoserver-text",
          object: "model",
          created: 1_787_054_400,
          owned_by: "takoserver",
          takoserver: {
            pricing_revision: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
            maximum_charge_micros: "1100000",
            money_policy: "usd-micros-v2",
          },
        },
      ],
    });
  });

  test("rejects a drifted pricing revision before holding funds or invoking upstream", async () => {
    const { call, calls, scoped, ledger, organization } = await fixture();
    const response = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "chat-priced",
        "x-takoserver-ai-pricing-revision": `sha256:${"0".repeat(64)}`,
      },
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
      }),
    });

    expect(response?.status).toBe(409);
    expect(await response?.json()).toMatchObject({ error: { code: "pricing_revision_conflict" } });
    expect(calls).toEqual([]);
    expect((await ledger.wallet(organization.id)).availableMicros).toBe(10_000_000);
  });

  test("fails closed when a configured maximum AI charge exceeds safe USD-micros", async () => {
    await expect(
      fixture(
        1_000,
        false,
        undefined,
        {
          inputMinorPerMillionTokens: Number.MAX_SAFE_INTEGER,
          outputMinorPerMillionTokens: 0,
        },
        { maxInputTokens: Number.MAX_SAFE_INTEGER, maxOutputTokens: 1 },
      ),
    ).rejects.toThrow("invalid AI model catalog");
  });

  test("charges a one-micro AI completion exactly once", async () => {
    const { call, scoped, ledger, organization } = await fixture(1, false, undefined, {
      inputMinorPerMillionTokens: 1,
      outputMinorPerMillionTokens: 1,
    });
    const response = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "chat-one-micro" },
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
      }),
    });

    expect(response?.status).toBe(200);
    expect(response?.headers.get("x-takoserver-billed-micros")).toBe("1");
    expect(response?.headers.get("x-takoserver-money-policy")).toBe("usd-micros-v2");
    const wallet = await ledger.wallet(organization.id);
    expect(wallet.availableMicros).toBe(9_999);
    expect(wallet.entries.filter((entry) => entry.type === "capture")).toHaveLength(1);
    expect(wallet.entries.find((entry) => entry.type === "capture")?.settledDeltaMicros).toBe(-1);
  });

  test("holds the maximum, captures actual tokens, and records usage", async () => {
    const { call, calls, scoped, ledger, organization, sql } = await fixture();
    const response = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "chat-one" },
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
      }),
    });

    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({
      object: "chat.completion",
      model: "takoserver-text",
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    });
    expect(calls).toHaveLength(1);
    expect(response?.headers.get("x-takoserver-billed-micros")).toBe("50000");
    expect(response?.headers.get("x-takoserver-money-policy")).toBe("usd-micros-v2");
    expect(response?.headers.has("x-takoserver-billed-minor")).toBe(false);
    expect((await ledger.wallet(organization.id)).availableMicros).toBe(9_950_000);
    expect(await sql.query("SELECT meter, quantity, amount_micros FROM usage_events")).toEqual([
      { meter: "ai.tokens.takoserver-text", quantity: 5, amount_micros: 0 },
    ]);
  });

  test("composes the native Workers AI binding through HTTP, accounting, and idempotent replay", async () => {
    const { call, calls, ledger, organization, sql } = await workerCompositionFixture({
      response: "hello",
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    });

    const response = await call();
    const body = await response.json();
    const replay = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get("x-takoserver-billed-micros")).toBe("50000");
    expect(response.headers.get("x-takoserver-money-policy")).toBe("usd-micros-v2");
    expect(response.headers.has("x-takoserver-billed-minor")).toBe(false);
    expect(body).toMatchObject({
      object: "chat.completion",
      model: "takoserver-text",
      choices: [{ message: { role: "assistant", content: "hello" } }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    });
    expect(await replay.json()).toEqual(body);
    expect(replay.headers.get("x-takoserver-billed-micros")).toBe("50000");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject([
      "@cf/meta/llama-3.1-8b-instruct-fp8",
      {
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
        stream: false,
      },
      {
        gateway: {
          id: "default",
          metadata: { takoserver_request_id: "ai_worker_ai_request" },
        },
      },
    ]);
    expect((await ledger.wallet(organization.id)).availableMicros).toBe(9_950_000);
    expect(await sql.query("SELECT meter, quantity FROM usage_events")).toEqual([
      { meter: "ai.tokens.takoserver-text", quantity: 5 },
    ]);
  });

  test("refuses native completions without usage instead of inferring a zero-cost success", async () => {
    const { call, calls, ledger, organization, sql } = await workerCompositionFixture({
      response: "generated without native usage",
    });

    const response = await call();
    const body = await response.json();
    const replay = await call();

    expect(response.status).toBe(502);
    expect(response.headers.get("x-takoserver-billed-micros")).toBe("0");
    expect(response.headers.get("x-takoserver-money-policy")).toBe("usd-micros-v2");
    expect(body).toMatchObject({ error: { code: "upstream_unavailable" } });
    expect(await replay.json()).toEqual(body);
    expect(replay.status).toBe(502);
    expect(calls).toHaveLength(1);
    expect((await ledger.wallet(organization.id)).availableMicros).toBe(10_000_000);
    expect(await sql.query("SELECT request_id FROM usage_events")).toEqual([]);
  });

  test("rejects malformed upstream choices before billing and replays the same refusal", async () => {
    const base = {
      id: "chatcmpl_1",
      object: "chat.completion",
      created: 1_787_054_400,
      model: "takoserver-text",
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    };
    const sparseChoices = new Array<unknown>(1);
    const malformed: readonly [string, unknown][] = [
      ["null-choice", { ...base, choices: [null] }],
      ["sparse-choice", { ...base, choices: sparseChoices }],
      ["primitive-choice", { ...base, choices: ["choice"] }],
      ["missing-message", { ...base, choices: [{ index: 0, finish_reason: "stop" }] }],
      ["null-message", { ...base, choices: [{ index: 0, message: null, finish_reason: "stop" }] }],
      [
        "wrong-role",
        {
          ...base,
          choices: [
            {
              index: 0,
              message: { role: "user", content: "hello" },
              finish_reason: "stop",
            },
          ],
        },
      ],
      [
        "wrong-content",
        {
          ...base,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: { text: "hello" } },
              finish_reason: "stop",
            },
          ],
        },
      ],
    ];

    for (const [key, responseOverride] of malformed) {
      const { call, calls, scoped, ledger, organization, sql } = await fixture(
        1_000,
        false,
        responseOverride,
      );
      const request = {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": `chat-${key}` },
        body: JSON.stringify({
          model: "takoserver-text",
          messages: [{ role: "user", content: "hello" }],
          max_tokens: 10,
        }),
      } satisfies RequestInit;

      const first = await call("/v1/ai/chat/completions", scoped.secret, request);
      const firstBody = await first?.json();
      const second = await call("/v1/ai/chat/completions", scoped.secret, request);
      const secondBody = await second?.json();

      expect(first?.status).toBe(502);
      expect(firstBody).toMatchObject({ error: { code: "invalid_upstream_response" } });
      expect(second?.status).toBe(502);
      expect(secondBody).toEqual(firstBody);
      expect(calls).toHaveLength(1);
      expect((await ledger.wallet(organization.id)).availableMicros).toBe(10_000_000);
      expect(await sql.query("SELECT request_id FROM usage_events")).toEqual([]);
    }
  });

  test("accepts multiple assistant choices with tool calls and refusal content", async () => {
    const responseOverride = {
      id: "chatcmpl_1",
      object: "chat.completion",
      created: 1_787_054_400,
      model: "takoserver-text",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "lookup", arguments: "{}" },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
        {
          index: 1,
          message: { role: "assistant", content: null, refusal: "cannot comply" },
          finish_reason: "content_filter",
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    };
    const { call, calls, scoped, ledger, organization, sql } = await fixture(
      1_000,
      false,
      responseOverride,
    );
    const response = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "chat-tool-refusal" },
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
      }),
    });

    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual(responseOverride);
    expect(calls).toHaveLength(1);
    expect((await ledger.wallet(organization.id)).availableMicros).toBe(9_950_000);
    expect(await sql.query("SELECT request_id FROM usage_events")).toHaveLength(1);
  });

  test("cancels a chunked request as soon as it exceeds the one MiB ingress bound", async () => {
    const { call, calls, scoped } = await fixture();
    let pulls = 0;
    let cancelled = false;
    const chunk = new Uint8Array(600 * 1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          controller.enqueue(chunk);
          if (pulls >= 3) controller.close();
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const response = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "chat-oversized" },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    expect(response?.status).toBe(400);
    expect(await response?.json()).toMatchObject({ error: { code: "invalid_request" } });
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(3);
    expect(calls).toEqual([]);
  });

  test("refuses before upstream inference when prepaid funds cannot cover the ceiling", async () => {
    const { call, calls, scoped } = await fixture(1);
    const response = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "chat-poor" },
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
      }),
    });

    expect(response?.status).toBe(402);
    expect(calls).toEqual([]);
  });

  test("requires a durable idempotency key before paid inference", async () => {
    const { call, calls, scoped } = await fixture();
    const response = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
      }),
    });

    expect(response?.status).toBe(400);
    expect(await response?.json()).toMatchObject({ error: { code: "idempotency_key_required" } });
    expect(calls).toEqual([]);
  });

  test("replays one completed inference and charge for the same key", async () => {
    const { call, calls, scoped, ledger, organization, sql } = await fixture();
    const request = {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "chat-replay" },
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
      }),
    } satisfies RequestInit;

    const first = await call("/v1/ai/chat/completions", scoped.secret, request);
    const second = await call("/v1/ai/chat/completions", scoped.secret, request);

    expect(first?.status).toBe(200);
    expect(second?.status).toBe(200);
    expect(await second?.json()).toEqual(await first?.json());
    expect(calls).toHaveLength(1);
    expect((await ledger.wallet(organization.id)).availableMicros).toBe(9_950_000);
    expect(await sql.query("SELECT request_id FROM usage_events")).toHaveLength(1);
    expect(
      (await ledger.wallet(organization.id)).entries.filter((entry) => entry.type === "capture"),
    ).toHaveLength(1);
  });

  test("replays a completed legacy cents receipt read-only before current pricing checks", async () => {
    const { call, calls, scoped, ledger, organization, sql, accounts, owner } = await fixture();
    const idempotencyKey = "legacy-chat-replay";
    const body = {
      model: "retired-public-model",
      messages: [{ role: "user", content: "already completed" }],
      max_tokens: 10,
    };
    const originalJson = JSON.stringify({
      kind: "result",
      phase: "completed",
      requestId: "ai_legacy_receipt",
      ceilingMinor: 7,
      actualMinor: 1,
      responseStatus: 200,
      responseBody: { object: "chat.completion", model: "retired-public-model" },
      usageModel: "retired-public-model",
      inputTokens: 2,
      outputTokens: 1,
    });
    await sql.run(
      `INSERT INTO idempotency (scope_key, fingerprint, status, body_json, expires_at)
       VALUES (?, ?, 200, ?, ?)`,
      [
        `ai:${organization.id}:${idempotencyKey}`,
        await canonicalDigest(body),
        originalJson,
        Date.parse("2026-08-19T12:00:00.000Z"),
      ],
    );
    const request = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": idempotencyKey,
        "x-takoserver-ai-pricing-revision": `sha256:${"0".repeat(64)}`,
      },
      body: JSON.stringify(body),
    } satisfies RequestInit;

    const replay = await call("/v1/ai/chat/completions", scoped.secret, request);
    expect(replay?.status).toBe(200);
    expect(await replay?.json()).toEqual({
      object: "chat.completion",
      model: "retired-public-model",
    });
    expect(replay?.headers.get("x-takoserver-billed-minor")).toBe("1");
    expect(replay?.headers.get("x-takoserver-billed-micros")).toBe("10000");
    expect(replay?.headers.get("x-takoserver-money-policy")).toBe("usd-cents-v1");
    expect(calls).toEqual([]);
    expect((await ledger.wallet(organization.id)).availableMicros).toBe(10_000_000);
    expect(
      (
        await sql.query("SELECT body_json FROM idempotency WHERE scope_key = ?", [
          `ai:${organization.id}:${idempotencyKey}`,
        ])
      )[0]?.body_json,
    ).toBe(originalJson);

    const bodyConflict = await call("/v1/ai/chat/completions", scoped.secret, {
      ...request,
      body: JSON.stringify({ ...body, messages: [{ role: "user", content: "different" }] }),
    });
    expect(bodyConflict?.status).toBe(409);
    expect(await bodyConflict?.json()).toMatchObject({
      error: { code: "idempotency_key_conflict" },
    });

    const differentKey = await call("/v1/ai/chat/completions", scoped.secret, {
      ...request,
      headers: { ...request.headers, "idempotency-key": "another-legacy-key" },
    });
    expect(differentKey?.status).toBe(404);

    const otherOrganization = await accounts.createOrganization({ actor: owner, name: "Other" });
    const otherKey = await accounts.createApiKey({
      actor: owner,
      organizationId: otherOrganization.id,
      name: "other-ai-client",
      scopes: ["ai:invoke"],
      expiresInSeconds: 3_600,
    });
    const foreignOrganization = await call("/v1/ai/chat/completions", otherKey.secret, request);
    expect(foreignOrganization?.status).toBe(404);
    expect(calls).toEqual([]);
  });

  test("rejects the same key with a different request before inference", async () => {
    const { call, calls, scoped } = await fixture();
    const headers = { "content-type": "application/json", "idempotency-key": "chat-conflict" };
    const first = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "one" }],
        max_tokens: 10,
      }),
    });
    const conflict = await call("/v1/ai/chat/completions", scoped.secret, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "different" }],
        max_tokens: 10,
      }),
    });

    expect(first?.status).toBe(200);
    expect(conflict?.status).toBe(409);
    expect(await conflict?.json()).toMatchObject({ error: { code: "idempotency_key_conflict" } });
    expect(calls).toHaveLength(1);
  });

  test("resumes durable settlement without a second upstream inference", async () => {
    const { call, calls, scoped, ledger, organization, sql } = await fixture(1_000, true);
    const request = {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "chat-settlement" },
      body: JSON.stringify({
        model: "takoserver-text",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 10,
      }),
    } satisfies RequestInit;

    const interrupted = await call("/v1/ai/chat/completions", scoped.secret, request);
    expect(interrupted?.status).toBe(503);
    expect(await interrupted?.json()).toMatchObject({ error: { code: "settlement_pending" } });

    const recovered = await call("/v1/ai/chat/completions", scoped.secret, request);
    expect(recovered?.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect((await ledger.wallet(organization.id)).availableMicros).toBe(9_950_000);
    expect(await sql.query("SELECT request_id FROM usage_events")).toHaveLength(1);
  });
});
