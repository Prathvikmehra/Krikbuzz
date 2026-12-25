/**
 * Grounded Ask-the-match orchestrator combining deterministic rule matching, LLM classification/phrasing, and fallback.
 * Never invents numbers or leaks private fields: every response falls back cleanly to renderAnswer(facts).
 */
import { BallRow, MatchRow } from '../domain/types';
import { AppError } from '../http/errors';
import { LlmRouter } from '../llm/router';
import { logger } from '../logger';
import { findMatchById, getBallsForGame } from '../matches/repo';
import { getSquad } from '../sim/squads';
import {
  buildClassifierPrompt,
  buildPhrasingPrompt,
  parseClassifierResponse
} from './classifierPrompt';
import { buildFactsForIntent } from './facts';
import { matchQuestionByRules } from './ruleMatcher';
import { renderAnswer } from './template';
import { AskClassification, AskResponse, Facts } from './types';
import { validateAnswer } from './validate';

export interface AskDiagnosticResult {
  response: AskResponse;
  usedClassifierLlm: boolean;
  usedPhraserLlm: boolean;
  facts: Facts;
  templateAnswer: string;
  validatorOk: boolean;
  validatorReason?: string;
}

const SUGGESTIONS: readonly string[] = [
  'What is the current score?',
  'Who is batting right now?',
  'Who is the top scorer?',
  'Who has taken the most wickets?',
  'What happened on the last ball?',
  'What is the current run rate?',
  'Who leads the prediction leaderboard?',
  'How many extras have been conceded?'
];

function getMatchRoster(match: MatchRow, gameBalls: BallRow[]): string[] {
  const names = new Set<string>();
  for (const team of [match.team_a, match.team_b]) {
    try {
      for (const p of getSquad(team).players) {
        names.add(p.name);
      }
    } catch {
      // Non-simulated match without static squads falls back to players seen in balls.
    }
  }
  for (const b of gameBalls) {
    names.add(b.batter);
    names.add(b.non_striker);
    names.add(b.bowler);
    if (b.player_out) names.add(b.player_out);
  }
  return Array.from(names);
}

const TRIVIAL_PHRASE_SKIP_INTENTS = new Set(['unsupported', 'last_ball', 'target', 'run_rate']);

export class AskService {
  constructor(private readonly router: LlmRouter) {}

  getSuggestions(): string[] {
    return [...SUGGESTIONS];
  }

  async answerQuestion(matchId: string, rawQuestion: string): Promise<AskResponse> {
    const diag = await this.runWithDiagnostics(matchId, rawQuestion);
    return diag.response;
  }

  async runWithDiagnostics(matchId: string, rawQuestion: string): Promise<AskDiagnosticResult> {
    const match = await findMatchById(matchId);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
    }

    const question = rawQuestion.trim();
    const gameBalls = await getBallsForGame(match.id, match.current_game_no);
    const roster = getMatchRoster(match, gameBalls);

    // Step 1: Deterministic intent matcher, falling back to constrained LLM classifier.
    let usedClassifierLlm = false;
    let classification: AskClassification;
    const ruleHit = matchQuestionByRules(question, roster);
    if (ruleHit.matched) {
      classification = ruleHit.classification;
    } else if (this.router.hasAvailableProvider('ask') && this.router.hasBudget('ask')) {
      usedClassifierLlm = true;
      const clsRes = await this.router.complete('ask', buildClassifierPrompt(question, roster));
      classification = clsRes.ok
        ? parseClassifierResponse(clsRes.text)
        : { intent: 'unsupported', params: {} };
    } else {
      classification = { intent: 'unsupported', params: {} };
    }

    // Step 2 & 3: Resolve parameters and build typed, grounded facts from DB data.
    const facts = await buildFactsForIntent(classification, { match, gameBalls, roster });

    // Step 4: Always compute deterministic template answer first.
    const templateAnswer = renderAnswer(facts);

    const refused = Boolean(facts.refusalReason);
    const grounded = !refused;
    let finalAnswer = templateAnswer;
    let usedPhraserLlm = false;
    let validatorOk = true;
    let validatorReason: string | undefined;

    // Step 5: Optional LLM rephrasing only for grounded non-empty, non-ambiguous, non-trivial answers.
    const shouldPhrase =
      grounded &&
      !facts.isEmpty &&
      !facts.ambiguousCandidates &&
      !TRIVIAL_PHRASE_SKIP_INTENTS.has(facts.intent) &&
      this.router.hasAvailableProvider('ask') &&
      this.router.hasBudget('ask');

    if (shouldPhrase) {
      usedPhraserLlm = true;
      const factsJson = JSON.stringify({
        intent: facts.intent,
        gameNo: facts.gameNo,
        data: facts.data
      });
      const phraseRes = await this.router.complete(
        'ask',
        buildPhrasingPrompt(question, factsJson, templateAnswer)
      );
      if (phraseRes.ok) {
        const candidate = phraseRes.text.trim();
        const check = validateAnswer(candidate, facts, roster, templateAnswer);
        if (check.ok) {
          finalAnswer = candidate;
        } else {
          this.router.recordValidationFailure('ask');
          validatorOk = false;
          validatorReason = check.reason;
          logger.debug(
            { reason: check.reason, intent: facts.intent, excerpt: candidate.slice(0, 60) },
            'Ask phrasing failed validation; returning template answer'
          );
        }
      }
    }

    return {
      response: {
        answer: finalAnswer,
        intent: facts.intent,
        grounded,
        refused,
        basedOn: facts.basedOn
      },
      usedClassifierLlm,
      usedPhraserLlm,
      facts,
      templateAnswer,
      validatorOk,
      validatorReason
    };
  }
}
