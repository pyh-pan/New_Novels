import crypto from "node:crypto";
import { Hono } from "hono";
import {
  submitAccusationRequestSchema,
  type SubmitAccusationResponse
} from "@new-novels/contracts";
import {
  buildAccusationRubricPrompt,
  buildCaseRecap,
  buildTruthReveal,
  evaluateAccusationDeterministic,
  parseAccusationRubricResponse
} from "@new-novels/domain";
import { AppError } from "@new-novels/ports";
import {
  assertUuid,
  okJson,
  optionalIdempotencyKey,
  parseIfMatchVersion,
  requirePrincipal,
  type ApiEnv
} from "../middleware/types";

export function createAccusationRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.get("/:saveId/accusation", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");

    const saveRow = await repos.saves.getSaveRow(saveId, principal.userId);
    const casePkg = await repos.cases.getCaseVersionPackage(saveRow.caseVersionId);
    if (!casePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
    }

    const state = await repos.accusations.getState({
      saveId,
      userId: principal.userId,
      casePkg
    });
    return okJson(c, state, 200);
  });

  routes.post("/:saveId/accusations", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const ports = c.get("ports");
    const requestId = c.get("requestId");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");
    const idempotencyKey = optionalIdempotencyKey(c) ?? crypto.randomUUID();
    const expectedStateVersion = parseIfMatchVersion(c, "v");

    const rawBody = await c.req.json().catch(() => null);
    const body = submitAccusationRequestSchema.parse(rawBody);

    const authState = await repos.saves.getSaveAuthoritativeState(saveId, principal.userId);
    const casePkg = await repos.cases.getCaseVersionPackage(authState.save.caseVersionId);
    if (!casePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
    }

    const questions = [...casePkg.accusationQuestions].sort(
      (a, b) => a.sortOrder - b.sortOrder
    );
    if (questions.length === 0) {
      throw new AppError(
        "CASE_INVALID_ACCUSATION_CONFIG",
        422,
        "Case has no accusation questions configured"
      );
    }

    const accState = await repos.accusations.getState({
      saveId,
      userId: principal.userId,
      casePkg
    });

    if (accState.status === "solved") {
      throw new AppError("SAVE_ALREADY_SOLVED", 409, "This save has already solved the case");
    }

    if (body.questionIndex !== accState.currentQuestionIndex) {
      throw new AppError(
        "INVALID_REQUEST",
        400,
        `Expected questionIndex ${accState.currentQuestionIndex}, received ${body.questionIndex}`
      );
    }

    const question = questions[body.questionIndex];
    if (!question) {
      throw new AppError("INVALID_REQUEST", 400, "Accusation question index out of range");
    }

    // Tier-1 deterministic evaluation
    const det = evaluateAccusationDeterministic(question, body.answer);
    let verdict: "correct" | "partial" | "wrong";
    let score: number;
    let gradingMode: "deterministic" | "llm_rubric" | "hybrid" = "deterministic";
    let feedback: string;

    if (det.verdict === "correct") {
      verdict = "correct";
      score = 1;
      feedback = question.explanation;
    } else if (det.verdict === "wrong" && det.confidence === "high") {
      verdict = "wrong";
      score = 0;
      feedback = det.reason;
    } else if (body.answer.trim().length >= 4 && ports.llm.isEnabled()) {
      // Tier-2 fast glm-5.3-flash rubric fallback (outside DB transaction!)
      try {
        const rubricRes = await ports.llm.complete({
          tier: "fast",
          maxTokens: 220,
          temperature: 0,
          messages: [
            {
              role: "user",
              content: buildAccusationRubricPrompt(question, body.answer)
            }
          ],
          signal: c.req.raw.signal
        });
        const parsed = parseAccusationRubricResponse(rubricRes.text);
        verdict = parsed.verdict;
        score = verdict === "correct" ? 1 : verdict === "partial" ? 0.5 : 0;
        gradingMode = "hybrid";
        feedback = verdict === "correct" ? question.explanation : parsed.feedback;
      } catch {
        verdict = det.verdict === "partial" ? "partial" : "wrong";
        score = verdict === "partial" ? 0.5 : 0;
        feedback = det.reason;
      }
    } else {
      verdict = det.verdict === "partial" ? "partial" : "wrong";
      score = verdict === "partial" ? 0.5 : 0;
      feedback = det.reason;
    }

    const isLastQuestion = body.questionIndex >= questions.length - 1;
    const solvedCase = verdict === "correct" && isLastQuestion;
    const nowIso = new Date().toISOString();

    const recapSnapshot = solvedCase
      ? buildCaseRecap(
          casePkg,
          {
            discoveredClueKeys: authState.discoveredClueKeys,
            discoveredFactKeys: authState.discoveredFactKeys,
            discoveredContradictionKeys: authState.discoveredContradictionKeys
          },
          {
            saveId,
            solvedAt: nowIso,
            totalTurns: authState.save.lastTurnSeq,
            accusationAttempts: accState.attemptsCount + 1
          }
        )
      : null;

    const recorded = await repos.accusations.recordAttempt({
      saveId,
      userId: principal.userId,
      caseVersionId: authState.save.caseVersionId,
      questionKey: question.key,
      idempotencyKey,
      submittedAnswer: body.answer,
      verdict,
      score,
      gradingMode,
      feedback,
      solvedCase,
      recapSnapshot,
      expectedStateVersion,
      requestId
    });

    const attemptsCount = recorded.attempt.attemptNo;

    if (recorded.attempt.solvedCase) {
      const truth = buildTruthReveal(
        casePkg,
        authState.discoveredClueKeys,
        authState.discoveredFactKeys,
        authState.discoveredContradictionKeys
      );
      const response: SubmitAccusationResponse = {
        verdict: "solved",
        attemptId: recorded.attempt.id,
        feedback: recorded.attempt.feedback,
        solvedAt: recorded.solvedAt ?? nowIso,
        stateVersion: recorded.stateVersion,
        truth,
        recapAvailable: true
      };
      c.header("ETag", `"v${recorded.stateVersion}"`);
      return okJson(c, response, 200);
    }

    if (recorded.attempt.verdict === "correct") {
      const nextIdx = body.questionIndex + 1;
      const nextQ = questions[nextIdx]!;
      const response: SubmitAccusationResponse = {
        verdict: "next",
        attemptId: recorded.attempt.id,
        feedback: recorded.attempt.feedback,
        nextQuestionIndex: nextIdx,
        nextQuestion: {
          key: nextQ.key,
          index: nextIdx,
          prompt: nextQ.prompt
        },
        totalQuestions: questions.length
      };
      return okJson(c, response, 200);
    }

    if (recorded.attempt.verdict === "partial") {
      const response: SubmitAccusationResponse = {
        verdict: "partial",
        attemptId: recorded.attempt.id,
        feedback: recorded.attempt.feedback,
        currentQuestionIndex: body.questionIndex,
        attemptsCount
      };
      return okJson(c, response, 200);
    }

    const response: SubmitAccusationResponse = {
      verdict: "wrong",
      attemptId: recorded.attempt.id,
      feedback: recorded.attempt.feedback,
      resetToQuestionIndex: 0,
      attemptsCount
    };
    return okJson(c, response, 200);
  });

  routes.get("/:saveId/recap", async (c) => {
    const principal = requirePrincipal(c);
    const repos = c.get("repos");
    const saveId = assertUuid(c.req.param("saveId"), "saveId");

    const savedRecap = await repos.accusations.getSavedRecap(saveId, principal.userId);
    if (savedRecap) {
      return okJson(c, savedRecap, 200);
    }

    // Reconstruct recap if save is solved but snapshot was absent
    const authState = await repos.saves.getSaveAuthoritativeState(saveId, principal.userId);
    const casePkg = await repos.cases.getCaseVersionPackage(authState.save.caseVersionId);
    if (!casePkg) {
      throw new AppError("CASE_NOT_FOUND", 404, "Case version package not found");
    }
    const attempts = await repos.accusations.listAttempts(saveId, principal.userId);
    const rebuilt = buildCaseRecap(
      casePkg,
      {
        discoveredClueKeys: authState.discoveredClueKeys,
        discoveredFactKeys: authState.discoveredFactKeys,
        discoveredContradictionKeys: authState.discoveredContradictionKeys
      },
      {
        saveId,
        solvedAt: authState.save.solvedAt ?? new Date().toISOString(),
        totalTurns: authState.save.lastTurnSeq,
        accusationAttempts: attempts.length
      }
    );
    return okJson(c, rebuilt, 200);
  });

  return routes;
}
