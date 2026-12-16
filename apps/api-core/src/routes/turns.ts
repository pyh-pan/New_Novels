import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { createTurnRequestSchema } from "@new-novels/contracts";
import { AppError } from "@new-novels/ports";
import {
  assertUuid,
  okJson,
  parseIfMatchVersion,
  requireIdempotencyKey,
  requirePrincipal,
  type ApiEnv
} from "../middleware/types";
import { executePreparedTurn, prepareInvestigationTurn } from "../services/turn-engine";

export function createTurnsRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.get("/:saveId/turns", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");

    const rawAfterSeq = c.req.query("afterSeq");
    let afterSeq: number | undefined;
    if (rawAfterSeq !== undefined && rawAfterSeq !== "") {
      const parsed = Number.parseInt(rawAfterSeq, 10);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new AppError("INVALID_REQUEST", 400, "afterSeq must be a non-negative integer");
      }
      afterSeq = parsed;
    }

    const agentKey = c.req.query("agentKey") || undefined;
    const turns = await repos.turns.listTurnsAfterSeq({
      saveId,
      userId: principal.userId,
      afterSeq,
      agentKey
    });
    return okJson(c, turns, 200);
  });

  routes.post("/:saveId/turns", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const ports = c.get("ports");
    const requestId = c.get("requestId");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const idempotencyKey = requireIdempotencyKey(c);
    const expectedStateVersion = parseIfMatchVersion(c, "v");

    const rawBody = await c.req.json().catch(() => null);
    const body = createTurnRequestSchema.parse(rawBody);

    // Pre-flight TX #1 executes BEFORE SSE headers so 400/403/404/409/412/503 return proper HTTP codes
    const prepared = await prepareInvestigationTurn({
      saveId,
      userId: principal.userId,
      agentKey: body.targetId,
      userMessage: body.message,
      idempotencyKey,
      expectedStateVersion,
      repos,
      ports
    });

    const accept = c.req.header("accept") ?? "";
    const wantsSse = accept.includes("text/event-stream");

    if (wantsSse) {
      c.header("Cache-Control", "no-cache, no-transform");
      c.header("X-Accel-Buffering", "no");

      return streamSSE(c, async (stream) => {
        const abortController = new AbortController();
        stream.onAbort(() => {
          abortController.abort();
        });

        try {
          await executePreparedTurn({
            prepared,
            requestId,
            repos,
            ports,
            signal: abortController.signal,
            onEvent: async (ev) => {
              if (abortController.signal.aborted) return;
              await stream.writeSSE({
                event: ev.event,
                data: JSON.stringify(ev.data)
              });
            }
          });
        } catch {
          // turn.error event was already emitted by executePreparedTurn before rethrowing
        }
      });
    }

    const result = await executePreparedTurn({
      prepared,
      requestId,
      repos,
      ports,
      signal: c.req.raw.signal
    });

    c.header("ETag", `"v${result.stateVersion}"`);
    return okJson(
      c,
      {
        turn: result.turn,
        stateVersion: result.stateVersion,
        actUnlocked: result.actUnlocked
      },
      result.replayed ? 200 : 201
    );
  });

  return routes;
}
