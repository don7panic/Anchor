import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type WorkbenchEvent, askUserRequestSchema } from "@anchor/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { LocalAgentProfile } from "../src/acp/agent-profiles.js";
import type { AcpRunResult, AcpSessionRunnerOptions } from "../src/acp/session-runner.js";
import { type AnchorBridgeInstance, startAnchorBridge } from "../src/index.js";
import type { AcpSessionRunnerLike } from "../src/orchestrator/run-manager.js";

function createTestProfiles(): LocalAgentProfile[] {
  return [
    {
      id: "codex",
      name: "Test Codex",
      command: "echo",
      args: [],
      mcpTransport: "http",
      quotaErrorPatterns: ["quota"],
    },
  ];
}

async function mcpJsonRpc(
  mcpUrl: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

async function establishSessionCookie(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/auth/session`, {
    method: "POST",
    headers: {
      Origin: baseUrl,
      "Sec-Fetch-Site": "same-origin",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Dest": "empty",
    },
  });
  expect(res.status).toBe(204);
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  return (setCookie ?? "").split(";")[0] ?? "";
}

describe("ask_user request schema", () => {
  it("accepts one to three clarification questions with two to four options", () => {
    const result = askUserRequestSchema.safeParse({
      questions: [
        {
          id: "scope",
          prompt: "Which scope should the report use?",
          options: [
            { id: "us", label: "United States" },
            { id: "global", label: "Global" },
          ],
        },
      ],
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.questions).toHaveLength(1);
      expect(result.data.questions[0]?.options).toHaveLength(2);
      expect(result.data.questions[0]?.options[0]?.custom).toBe(false);
      expect(result.data.questions[0]?.allowCustom).toBe(false);
    }
  });

  it("rejects extra fields and option counts outside the contract", () => {
    expect(
      askUserRequestSchema.safeParse({
        extra: true,
        questions: [
          {
            id: "scope",
            prompt: "Choose a scope",
            options: [{ id: "only", label: "Only option" }],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      askUserRequestSchema.safeParse({
        questions: Array.from({ length: 4 }, (_, index) => ({
          id: `question-${index}`,
          prompt: "Question",
          options: [
            { id: "first", label: "First" },
            { id: "second", label: "Second" },
          ],
        })),
      }).success,
    ).toBe(false);
  });
});

describe("ask_user end-to-end pause/resume orchestration (TC-ASK-INT-01..05)", () => {
  let tempDir: string;
  let dbPath: string;
  let credentialsPath: string;
  let bridge: AnchorBridgeInstance | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "anchor-ask-user-"));
    dbPath = path.join(tempDir, "anchor.db");
    credentialsPath = path.join(tempDir, "credentials.json");
  });

  afterEach(async () => {
    if (bridge) {
      await bridge.close();
      bridge = undefined;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("TC-ASK-INT-01/02/03: pauses cleanly on ask_user, supports immediate submit on question.asked without deadlock, rejects duplicate submit, and resumes preserving approvedPlanTurnId & requestedConfig with ask_user disabled", async () => {
    let runnerCalls = 0;
    const capturedPrompts: string[] = [];
    const capturedSelections: Array<{
      modelId?: string | undefined;
      effortId?: string | undefined;
    }> = [];
    let firstAskUserResult: Record<string, unknown> | undefined;
    let resumeToolsList: string[] = [];
    let resumeAskUserCallError = false;

    const createRunner = (runnerOptions: AcpSessionRunnerOptions): AcpSessionRunnerLike => {
      const callIndex = ++runnerCalls;
      capturedSelections.push(runnerOptions.selection ?? {});

      return {
        async run(prompt: string): Promise<AcpRunResult> {
          capturedPrompts.push(prompt);
          if (callIndex === 1) {
            // Plan turn: complete immediately without data
            return {
              stopReason: "end_turn",
              finalMessage: "# Approved Plan\n1. Clarify scope and horizon\n2. Analyze NVDA",
              deltas: [],
              deniedTools: [],
            };
          }

          if (callIndex === 2) {
            // Auto turn executing approved plan: invoke ask_user over real MCP HTTP
            const rpc = await mcpJsonRpc(runnerOptions.mcpUrl, {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: {
                name: "ask_user",
                arguments: {
                  questions: [
                    {
                      id: "horizon",
                      prompt: "What investment horizon should we focus on?",
                      options: [
                        { id: "short", label: "Next 3-6 months" },
                        { id: "long", label: "Next 3-5 years" },
                      ],
                    },
                    {
                      id: "focus",
                      prompt: "Any specific angle to prioritize?",
                      options: [
                        { id: "valuation", label: "Valuation & multiples" },
                        { id: "custom", label: "Other focus", custom: true },
                      ],
                      allowCustom: true,
                    },
                  ],
                },
              },
            });

            expect(rpc.status).toBe(200);
            const toolResult = rpc.body.result as {
              isError?: boolean;
              content?: Array<{ text?: string }>;
            };
            expect(toolResult.isError).toBeFalsy();
            firstAskUserResult = JSON.parse(toolResult.content?.[0]?.text ?? "{}") as Record<
              string,
              unknown
            >;
            expect(firstAskUserResult.status).toBe("CLARIFICATION_REQUIRED");

            // Simulate agent ending turn without producing a final report
            return {
              stopReason: "end_turn",
              finalMessage: "",
              deltas: [],
              deniedTools: [],
            };
          }

          // Call 3: Resumed turn after clarification answers
          const listRpc = await mcpJsonRpc(runnerOptions.mcpUrl, {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/list",
            params: {},
          });
          const tools = (
            (listRpc.body.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? []
          ).map((t) => t.name);
          resumeToolsList = tools;

          // Verify calling ask_user again on resumed run is rejected
          const blockedAsk = await mcpJsonRpc(runnerOptions.mcpUrl, {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: {
              name: "ask_user",
              arguments: {
                questions: [
                  {
                    id: "loop",
                    prompt: "Loop?",
                    options: [
                      { id: "a", label: "A" },
                      { id: "b", label: "B" },
                    ],
                  },
                ],
              },
            },
          });
          resumeAskUserCallError = Boolean(
            (blockedAsk.body.result as { isError?: boolean } | undefined)?.isError,
          );

          // Record a real data evidence record via repository or quote tool
          const quoteRpc = await mcpJsonRpc(runnerOptions.mcpUrl, {
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: {
              name: "yahoo_quote",
              arguments: { ticker: "NVDA" },
            },
          });
          const quotePayload = JSON.parse(
            (quoteRpc.body.result as { content?: Array<{ text?: string }> }).content?.[0]?.text ??
              "{}",
          ) as { evidenceId: string };

          return {
            stopReason: "end_turn",
            finalMessage: `# NVDA Research Report\nPrice verified at $140 [${quotePayload.evidenceId}].`,
            deltas: [],
            deniedTools: [],
          };
        },
        async terminate(): Promise<void> {},
      };
    };

    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
      agentProfiles: createTestProfiles(),
      createRunner,
      providers: {
        yahooQuote: async (symbol) => ({
          symbol,
          shortName: "NVIDIA Corp",
          price: 140,
          currency: "USD",
          changePercent: 1.5,
          marketTimeKnown: true,
          marketSymbolKnown: true,
          asOf: "2026-12-24T16:00:00.000Z",
          sourceUrl: `https://finance.yahoo.com/quote/${symbol}`,
        }),
      },
      now: () => "2026-12-24T16:00:00.000Z",
    });

    const activeBridge = bridge;
    const cookie = await establishSessionCookie(activeBridge.baseUrl);

    // 1. Create a Plan session first and wait for it to complete
    const createRes = await fetch(`${activeBridge.baseUrl}/api/sessions`, {
      method: "POST",
      headers: {
        Origin: activeBridge.baseUrl,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: "Plan NVDA analysis",
        agentId: "codex",
        mode: "plan",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      session: { id: string };
      turn: { id: string };
    };
    const sessionId = created.session.id;
    const planTurnId = created.turn.id;

    // Wait for Plan turn to finish
    await viWaitUntil(() => activeBridge.repository.getSession(sessionId)?.status === "COMPLETED");

    // 2. Connect WS before starting the Auto turn to test immediate submission on question.asked
    const ws = new WebSocket(`ws://127.0.0.1:${activeBridge.port}/ws`, {
      headers: {
        Origin: activeBridge.baseUrl,
        Cookie: cookie,
      },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ type: "subscribe", sessionId, lastSeq: 0 }));

    const observedEvents: WorkbenchEvent[] = [];
    let immediateSubmitStatus: number | undefined;
    let immediateSubmitBody: Record<string, unknown> | undefined;
    let duplicateSubmitStatus: number | undefined;
    let detailDuringClarification: Record<string, unknown> | undefined;

    const completedPromise = new Promise<void>((resolve, reject) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw)) as { type: string; event?: WorkbenchEvent };
        if (frame.type !== "event" || !frame.event) return;
        observedEvents.push(frame.event);

        if (frame.event.type === "question.asked") {
          const askedTurnId = frame.event.payload.turnId;
          // Immediately inspect GET /api/sessions/:id and submit batch answers inside callback
          void (async () => {
            try {
              const detailRes = await fetch(`${activeBridge.baseUrl}/api/sessions/${sessionId}`, {
                headers: { Cookie: cookie },
              });
              detailDuringClarification = (await detailRes.json()) as Record<string, unknown>;

              const submitRes = await fetch(
                `${activeBridge.baseUrl}/api/sessions/${sessionId}/clarifications/${askedTurnId}/answer`,
                {
                  method: "POST",
                  headers: {
                    Origin: activeBridge.baseUrl,
                    Cookie: cookie,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    answerToTurnId: askedTurnId,
                    answers: [
                      { questionId: "horizon", optionId: "long" },
                      {
                        questionId: "focus",
                        optionId: "custom",
                        customText: "AI datacenter margins",
                      },
                    ],
                  }),
                },
              );
              immediateSubmitStatus = submitRes.status;
              immediateSubmitBody = (await submitRes.json()) as Record<string, unknown>;

              // Duplicate submit must return 400 and NOT trigger another resume
              const dupRes = await fetch(
                `${activeBridge.baseUrl}/api/sessions/${sessionId}/clarifications/${askedTurnId}/answer`,
                {
                  method: "POST",
                  headers: {
                    Origin: activeBridge.baseUrl,
                    Cookie: cookie,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    answerToTurnId: askedTurnId,
                    answers: [
                      { questionId: "horizon", optionId: "short" },
                      { questionId: "focus", optionId: "valuation" },
                    ],
                  }),
                },
              );
              duplicateSubmitStatus = dupRes.status;
            } catch (err) {
              reject(err);
            }
          })();
        }

        if (frame.event.type === "run.failed") {
          reject(new Error(`Unexpected run.failed: ${frame.event.message}`));
        }

        if (frame.event.type === "run.completed" && frame.event.turnId !== planTurnId) {
          resolve();
        }
      });
    });

    // 3. Start Auto turn executing the approved Plan with explicit requestedConfig
    const turnRes = await fetch(`${bridge.baseUrl}/api/sessions/${sessionId}/turns`, {
      method: "POST",
      headers: {
        Origin: bridge.baseUrl,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: "Execute NVDA plan",
        mode: "auto",
        agentId: "codex",
        approvedPlanTurnId: planTurnId,
        modelId: "gpt-5.4",
        effortId: "high",
      }),
    });
    expect(turnRes.status).toBe(202);
    const startedTurn = (await turnRes.json()) as { turn: { id: string } };
    const autoTurnId = startedTurn.turn.id;

    await completedPromise;
    ws.close();

    // Assertions for TC-ASK-INT-01: no run.failed, clean transition to AWAITING_CLARIFICATION
    expect(firstAskUserResult?.status).toBe("CLARIFICATION_REQUIRED");
    expect(observedEvents.some((e) => e.type === "run.failed")).toBe(false);
    expect(
      observedEvents.some(
        (e) => e.type === "session.state" && e.status === "AWAITING_CLARIFICATION",
      ),
    ).toBe(true);

    // Assertions for TC-ASK-INT-02: GET /api/sessions/:id returned pendingClarification
    expect((detailDuringClarification?.session as { status?: string } | undefined)?.status).toBe(
      "AWAITING_CLARIFICATION",
    );
    expect(
      (detailDuringClarification?.pendingClarification as { turnId?: string } | null | undefined)
        ?.turnId,
    ).toBe(autoTurnId);

    // Assertions for TC-ASK-INT-03: immediate submit succeeded (no deadlock), duplicate returned 400
    expect(immediateSubmitStatus).toBe(200);
    expect(immediateSubmitBody?.resumed).toBe(true);
    expect(duplicateSubmitStatus).toBe(400);
    expect(runnerCalls).toBe(3);

    // Resumed prompt contains clarification answers AND preserved approved plan context
    const resumedPrompt = capturedPrompts[2] ?? "";
    expect(resumedPrompt).toContain("## User Clarification Answers");
    expect(resumedPrompt).toContain("Next 3-5 years");
    expect(resumedPrompt).toContain("AI datacenter margins");
    expect(resumedPrompt).toContain(`Approved Plan turn ID: ${planTurnId}`);

    // Resumed run preserved requestedConfig and disabled ask_user in MCP
    expect(capturedSelections[2]).toEqual({ modelId: "gpt-5.4", effortId: "high" });
    expect(resumeToolsList).not.toContain("ask_user");
    expect(resumeAskUserCallError).toBe(true);

    // Final turn & session state
    const finalTurn = bridge.repository.getTurn(autoTurnId);
    expect(finalTurn?.status).toBe("COMPLETED");
    expect(finalTurn?.approvedPlanTurnId).toBe(planTurnId);
    expect(finalTurn?.requestedConfig).toEqual({ modelId: "gpt-5.4", effortId: "high" });
    expect(bridge.repository.getSession(sessionId)?.status).toBe("COMPLETED");
  });

  it("TC-ASK-INT-05: handles 409 conflicts, cancel, expiry reconciliation, pre-validation on disabled engine, and FAILED rollback on unexpected resume error", async () => {
    let nowIso = "2026-12-24T16:00:00.000Z";
    let failOnCreateRunner = false;

    const createRunner = (runnerOptions: AcpSessionRunnerOptions): AcpSessionRunnerLike => {
      if (failOnCreateRunner) {
        throw new Error("Simulated unexpected runner boot failure");
      }
      return {
        async run(): Promise<AcpRunResult> {
          await mcpJsonRpc(runnerOptions.mcpUrl, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "ask_user",
              arguments: {
                questions: [
                  {
                    id: "scope",
                    prompt: "Scope?",
                    options: [
                      { id: "us", label: "US" },
                      { id: "global", label: "Global" },
                    ],
                  },
                ],
              },
            },
          });
          return { stopReason: "end_turn", finalMessage: "", deltas: [], deniedTools: [] };
        },
        async terminate(): Promise<void> {},
      };
    };

    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
      agentProfiles: createTestProfiles(),
      createRunner,
      now: () => nowIso,
    });
    const activeBridge = bridge;
    const cookie = await establishSessionCookie(activeBridge.baseUrl);

    // Helper to create a session that pauses at AWAITING_CLARIFICATION
    const createAwaitingSession = async (title: string) => {
      const res = await fetch(`${activeBridge.baseUrl}/api/sessions`, {
        method: "POST",
        headers: {
          Origin: activeBridge.baseUrl,
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ title, prompt: title, agentId: "codex", mode: "auto" }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { session: { id: string }; turn: { id: string } };
      await viWaitUntil(
        () =>
          activeBridge.repository.getSession(body.session.id)?.status === "AWAITING_CLARIFICATION",
      );
      return { sessionId: body.session.id, turnId: body.turn.id };
    };

    // Case A: 409 Conflict on turns/resume while awaiting clarification + cancel transitions to INTERRUPTED
    const caseA = await createAwaitingSession("Case A");
    const conflictTurnRes = await fetch(`${bridge.baseUrl}/api/sessions/${caseA.sessionId}/turns`, {
      method: "POST",
      headers: { Origin: bridge.baseUrl, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Follow-up while awaiting", agentId: "codex" }),
    });
    expect(conflictTurnRes.status).toBe(409);

    const conflictResumeRes = await fetch(
      `${bridge.baseUrl}/api/sessions/${caseA.sessionId}/resume`,
      {
        method: "POST",
        headers: { Origin: bridge.baseUrl, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(conflictResumeRes.status).toBe(409);

    const cancelRes = await fetch(`${bridge.baseUrl}/api/sessions/${caseA.sessionId}/cancel`, {
      method: "POST",
      headers: { Origin: bridge.baseUrl, Cookie: cookie },
    });
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as {
      cancelled: boolean;
      session: { status: string };
    };
    expect(cancelBody.cancelled).toBe(true);
    expect(cancelBody.session.status).toBe("INTERRUPTED");
    expect(bridge.repository.getTurn(caseA.turnId)?.status).toBe("INTERRUPTED");
    expect(bridge.repository.getClarificationSet(caseA.sessionId, caseA.turnId)?.status).toBe(
      "cancelled",
    );

    // Case B: Engine disabled -> pre-validation rejects answer WITHOUT consuming pending set
    const caseB = await createAwaitingSession("Case B");
    bridge.repository.setEngineEnabled("codex", false);
    const disabledRes = await fetch(
      `${bridge.baseUrl}/api/sessions/${caseB.sessionId}/clarifications/${caseB.turnId}/answer`,
      {
        method: "POST",
        headers: { Origin: bridge.baseUrl, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          answerToTurnId: caseB.turnId,
          questionId: "scope",
          optionId: "us",
        }),
      },
    );
    expect(disabledRes.status).toBe(400);
    expect(bridge.repository.getClarificationSet(caseB.sessionId, caseB.turnId)?.status).toBe(
      "pending",
    );
    expect(bridge.repository.getSession(caseB.sessionId)?.status).toBe("AWAITING_CLARIFICATION");

    // Re-enable engine, then simulate unexpected throw during resume launch -> rolls back to FAILED
    bridge.repository.setEngineEnabled("codex", true);
    failOnCreateRunner = true;
    const failedResumeRes = await fetch(
      `${bridge.baseUrl}/api/sessions/${caseB.sessionId}/clarifications/${caseB.turnId}/answer`,
      {
        method: "POST",
        headers: { Origin: bridge.baseUrl, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          answerToTurnId: caseB.turnId,
          questionId: "scope",
          optionId: "us",
        }),
      },
    );
    expect(failedResumeRes.status).toBe(400);
    expect(bridge.repository.getSession(caseB.sessionId)?.status).toBe("FAILED");
    expect(bridge.repository.getTurn(caseB.turnId)?.status).toBe("FAILED");
    failOnCreateRunner = false;

    // Case C: Expiry reconciliation (> 30 min) on GET /api/sessions/:id
    const caseC = await createAwaitingSession("Case C");
    nowIso = "2026-12-24T16:31:00.000Z";
    const expiredDetailRes = await fetch(`${bridge.baseUrl}/api/sessions/${caseC.sessionId}`, {
      headers: { Cookie: cookie },
    });
    expect(expiredDetailRes.status).toBe(200);
    const expiredDetail = (await expiredDetailRes.json()) as {
      session: { status: string };
      pendingClarification: unknown;
    };
    expect(expiredDetail.session.status).toBe("INTERRUPTED");
    expect(expiredDetail.pendingClarification).toBeNull();
    expect(bridge.repository.getTurn(caseC.turnId)?.status).toBe("INTERRUPTED");
  });

  it("rejects POST .../answer with 409, hides pendingClarification, and lets cancelRun override to INTERRUPTED during grace and terminateRunner windows", async () => {
    let phase: "grace" | "terminate_window" = "grace";
    let resolveAskReturned!: () => void;
    let askReturnedPromise = new Promise<void>((resolve) => {
      resolveAskReturned = resolve;
    });
    let resolveTerminateEntered!: () => void;
    let terminateEnteredPromise = new Promise<void>((resolve) => {
      resolveTerminateEntered = resolve;
    });
    let releaseTerminate!: () => void;
    let terminateGatePromise = new Promise<void>((resolve) => {
      releaseTerminate = resolve;
    });

    const createRunner = (runnerOptions: AcpSessionRunnerOptions): AcpSessionRunnerLike => {
      let rejectRun!: (err: Error) => void;
      return {
        async run(): Promise<AcpRunResult> {
          await mcpJsonRpc(runnerOptions.mcpUrl, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "ask_user",
              arguments: {
                questions: [
                  {
                    id: "scope",
                    prompt: "Scope?",
                    options: [
                      { id: "us", label: "US" },
                      { id: "global", label: "Global" },
                    ],
                  },
                ],
              },
            },
          });
          resolveAskReturned();
          return new Promise<AcpRunResult>((_resolve, reject) => {
            rejectRun = reject;
          });
        },
        async terminate(): Promise<void> {
          rejectRun(new Error("runner terminated"));
          if (phase === "terminate_window") {
            resolveTerminateEntered();
            await terminateGatePromise;
          }
        },
      };
    };

    bridge = await startAnchorBridge({
      port: 0,
      dbPath,
      credentialsPath,
      agentProfiles: createTestProfiles(),
      createRunner,
      now: () => "2026-12-24T16:00:00.000Z",
    });
    const activeBridge = bridge;
    const cookie = await establishSessionCookie(activeBridge.baseUrl);

    // 1. Grace-window race: right after ask_user returns, before grace timer fires
    const graceCreateRes = await fetch(`${activeBridge.baseUrl}/api/sessions`, {
      method: "POST",
      headers: {
        Origin: activeBridge.baseUrl,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Grace Window Race",
        prompt: "Grace Window Race",
        agentId: "codex",
        mode: "auto",
      }),
    });
    expect(graceCreateRes.status).toBe(201);
    const graceCreated = (await graceCreateRes.json()) as {
      session: { id: string };
      turn: { id: string };
    };

    await askReturnedPromise;
    expect(activeBridge.runManager.isRunning(graceCreated.session.id)).toBe(true);

    const graceDetailRes = await fetch(
      `${activeBridge.baseUrl}/api/sessions/${graceCreated.session.id}`,
      { headers: { Cookie: cookie } },
    );
    expect(graceDetailRes.status).toBe(200);
    expect(
      ((await graceDetailRes.json()) as { pendingClarification: unknown }).pendingClarification,
    ).toBeNull();

    const graceAnswerRes = await fetch(
      `${activeBridge.baseUrl}/api/sessions/${graceCreated.session.id}/clarifications/${graceCreated.turn.id}/answer`,
      {
        method: "POST",
        headers: {
          Origin: activeBridge.baseUrl,
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          answerToTurnId: graceCreated.turn.id,
          questionId: "scope",
          optionId: "us",
        }),
      },
    );
    expect(graceAnswerRes.status).toBe(409);
    expect(
      activeBridge.repository.getClarificationSet(graceCreated.session.id, graceCreated.turn.id)
        ?.status,
    ).toBe("pending");

    const graceCancelRes = await fetch(
      `${activeBridge.baseUrl}/api/sessions/${graceCreated.session.id}/cancel`,
      {
        method: "POST",
        headers: { Origin: activeBridge.baseUrl, Cookie: cookie },
      },
    );
    expect(graceCancelRes.status).toBe(200);
    const graceCancelBody = (await graceCancelRes.json()) as {
      cancelled: boolean;
      session: { status: string };
    };
    expect(graceCancelBody.cancelled).toBe(true);
    await viWaitUntil(() => !activeBridge.runManager.isRunning(graceCreated.session.id));

    expect(activeBridge.repository.getSession(graceCreated.session.id)?.status).toBe("INTERRUPTED");
    expect(activeBridge.repository.getTurn(graceCreated.turn.id)?.status).toBe("INTERRUPTED");
    expect(
      activeBridge.repository.getClarificationSet(graceCreated.session.id, graceCreated.turn.id)
        ?.status,
    ).toBe("cancelled");
    const graceEvents = activeBridge.repository.listEventsAfter(graceCreated.session.id, 0);
    expect(graceEvents.some((event) => event.type === "question.asked")).toBe(false);
    expect(
      graceEvents.some(
        (event) => event.type === "session.state" && event.status === "AWAITING_CLARIFICATION",
      ),
    ).toBe(false);

    // 2. terminateRunner shutdown window: runner.run already rejected, terminate() still awaiting
    phase = "terminate_window";
    askReturnedPromise = new Promise<void>((resolve) => {
      resolveAskReturned = resolve;
    });
    terminateEnteredPromise = new Promise<void>((resolve) => {
      resolveTerminateEntered = resolve;
    });
    terminateGatePromise = new Promise<void>((resolve) => {
      releaseTerminate = resolve;
    });

    const termCreateRes = await fetch(`${activeBridge.baseUrl}/api/sessions`, {
      method: "POST",
      headers: {
        Origin: activeBridge.baseUrl,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Terminate Window Race",
        prompt: "Terminate Window Race",
        agentId: "codex",
        mode: "auto",
      }),
    });
    expect(termCreateRes.status).toBe(201);
    const termCreated = (await termCreateRes.json()) as {
      session: { id: string };
      turn: { id: string };
    };

    await terminateEnteredPromise;
    expect(activeBridge.runManager.isRunning(termCreated.session.id)).toBe(true);
    expect(activeBridge.repository.getTurn(termCreated.turn.id)?.status).toBe("RUNNING");

    const termDetailRes = await fetch(
      `${activeBridge.baseUrl}/api/sessions/${termCreated.session.id}`,
      { headers: { Cookie: cookie } },
    );
    expect(termDetailRes.status).toBe(200);
    expect(
      ((await termDetailRes.json()) as { pendingClarification: unknown }).pendingClarification,
    ).toBeNull();

    const termAnswerRes = await fetch(
      `${activeBridge.baseUrl}/api/sessions/${termCreated.session.id}/clarifications/${termCreated.turn.id}/answer`,
      {
        method: "POST",
        headers: {
          Origin: activeBridge.baseUrl,
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          answerToTurnId: termCreated.turn.id,
          questionId: "scope",
          optionId: "global",
        }),
      },
    );
    expect(termAnswerRes.status).toBe(409);
    expect(
      activeBridge.repository.getClarificationSet(termCreated.session.id, termCreated.turn.id)
        ?.status,
    ).toBe("pending");

    const cancelPromise = fetch(
      `${activeBridge.baseUrl}/api/sessions/${termCreated.session.id}/cancel`,
      {
        method: "POST",
        headers: { Origin: activeBridge.baseUrl, Cookie: cookie },
      },
    );
    // Allow cancelRun HTTP handler to reach RunManager before releasing terminate()
    await new Promise((resolve) => setTimeout(resolve, 30));
    releaseTerminate();

    const termCancelRes = await cancelPromise;
    expect(termCancelRes.status).toBe(200);
    const termCancelBody = (await termCancelRes.json()) as {
      cancelled: boolean;
      session: { status: string };
    };
    expect(termCancelBody.cancelled).toBe(true);
    await viWaitUntil(() => !activeBridge.runManager.isRunning(termCreated.session.id));

    expect(activeBridge.repository.getSession(termCreated.session.id)?.status).toBe("INTERRUPTED");
    expect(activeBridge.repository.getTurn(termCreated.turn.id)?.status).toBe("INTERRUPTED");
    expect(
      activeBridge.repository.getClarificationSet(termCreated.session.id, termCreated.turn.id)
        ?.status,
    ).toBe("cancelled");
    const termEvents = activeBridge.repository.listEventsAfter(termCreated.session.id, 0);
    expect(termEvents.some((event) => event.type === "question.asked")).toBe(false);
    expect(
      termEvents.some(
        (event) => event.type === "session.state" && event.status === "AWAITING_CLARIFICATION",
      ),
    ).toBe(false);
  });
});

async function viWaitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for condition");
}
