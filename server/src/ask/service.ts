/**
 * Grounded Ask-the-match orchestrator using scored rules, constrained LLM classifier, and phrasing gate.
 * Logs unsupported/low-confidence queries cleanly and skips LLM phrasing once Ask daily share exceeds 60%.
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
import { AskClassification, AskIntent, AskResponse, Facts } from './types';
import { validateAnswer } from './validate';

export type AskMatchedBy = 'rules' | 'llm' | 'none';

export interface AskDiagnosticResult {
  response: AskResponse;
  matchedBy: AskMatchedBy;
  usedClassifierLlm: boolean;
  usedPhraserLlm: boolean;
  facts: Facts;
  templateAnswer: string;
  validatorOk: boolean;
  validatorReason?: string;
}

const SUGGESTIONS: readonly string[] = [
  'Who is winning?',
  'Who is the best player?',
  'What is the current score?',
  'How many balls left?',
  'What is the current partnership?',
  'Who took the most wickets?',
  'What happened on the last ball?',
  'Who leads the prediction leaderboard?'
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

const MULTI_FACT_PHRASE_INTENTS = new Set<AskIntent>([
  'match_status',
  'best_player',
  'partnership',
  'last_wicket',
  'match_result',
  'fall_of_wickets',
  'innings_summary'
]);

const ASK_PHRASE_SHARE_CUTOFF = 0.6;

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

    // Step 1: Scored rule matcher, falling back to constrained LLM classifier when unsure.
    let usedClassifierLlm = false;
    let matchedBy: AskMatchedBy = 'none';
    let classification: AskClassification;
    const ruleHit = matchQuestionByRules(question, roster);

    if (ruleHit.matched) {
      classification = ruleHit.classification;
      matchedBy = 'rules';
    } else if (this.router.hasAvailableProvider('ask') && this.router.hasBudget('ask')) {
      usedClassifierLlm = true;
      const clsRes = await this.router.complete('ask', buildClassifierPrompt(question, roster));
      if (clsRes.ok) {
        classification = parseClassifierResponse(clsRes.text);
        matchedBy = classification.intent === 'unsupported' ? 'none' : 'llm';
      } else if (ruleHit.topCandidates.length > 0) {
        // Offline/exhausted tie-break picks the top candidate rather than failing completely.
        classification = { intent: ruleHit.topCandidates[0].intent, params: {} };
        matchedBy = 'rules';
      } else {
        classification = { intent: 'unsupported', params: {} };
        matchedBy = 'none';
      }
    } else if (ruleHit.topCandidates.length > 0) {
      classification = { intent: ruleHit.topCandidates[0].intent, params: {} };
      matchedBy = 'rules';
    } else {
      classification = { intent: 'unsupported', params: {} };
      matchedBy = 'none';
    }

    if (classification.intent === 'unsupported' || matchedBy === 'none' || !ruleHit.matched) {
      logger.info(
        {
          excerpt: [...question].slice(0, 80).join(''),
          intent: classification.intent,
          matchedBy
        },
        'Ask unsupported or low-confidence question'
      );
    }

    // Step 2 & 3: Build grounded facts from PostgreSQL ball state.
    const facts = await buildFactsForIntent(classification, {
      match,
      gameBalls,
      roster,
      question
    });

    // Step 4: Deterministic template answer is always computed first.
    const templateAnswer = renderAnswer(facts);

    const refused = Boolean(facts.refusalReason);
    const grounded = facts.isPredictionRefusal ? true : !refused;
    let finalAnswer = templateAnswer;
    let usedPhraserLlm = false;
    let validatorOk = true;
    let validatorReason: string | undefined;

    // Step 5: Optional LLM rephrasing ONLY for multi-fact intents and while Ask share < 60%.
    const shouldPhrase =
      grounded &&
      !refused &&
      !facts.isEmpty &&
      !facts.ambiguousCandidates &&
      MULTI_FACT_PHRASE_INTENTS.has(facts.intent) &&
      this.router.hasAvailableProvider('ask') &&
      this.router.hasBudget('ask') &&
      this.router.getDailyUsageRatio('ask') < ASK_PHRASE_SHARE_CUTOFF;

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
      matchedBy,
      usedClassifierLlm,
      usedPhraserLlm,
      facts,
      templateAnswer,
      validatorOk,
      validatorReason
    };
  }
}
