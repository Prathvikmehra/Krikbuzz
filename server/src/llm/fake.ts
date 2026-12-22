/**
 * Deterministic in-memory fake LLM provider for unit and integration tests.
 * Supports scripted responses, artificial delays with timeout simulation, and call inspection.
 */
import { LlmCallError, LlmProvider, LlmRequest } from './types';

export type FakeOutcome =
  | string
  | Error
  | ((req: LlmRequest) => string | Promise<string>);

export class FakeProvider implements LlmProvider {
  public readonly calls: LlmRequest[] = [];
  private index = 0;

  constructor(
    public readonly name: string,
    private readonly script: FakeOutcome[] = [],
    private readonly defaultDelayMs = 0
  ) {}

  async complete(req: LlmRequest): Promise<string> {
    this.calls.push(req);
    const step =
      this.index < this.script.length
        ? this.script[this.index++]
        : this.script[this.script.length - 1];

    if (this.defaultDelayMs > 0) {
      if (this.defaultDelayMs > req.timeoutMs) {
        await new Promise((r) => setTimeout(r, req.timeoutMs));
        throw new LlmCallError(`${this.name} timed out`);
      }
      await new Promise((r) => setTimeout(r, this.defaultDelayMs));
    }

    if (step instanceof Error) {
      throw step;
    }
    if (typeof step === 'function') {
      return step(req);
    }
    if (typeof step === 'string') {
      return step;
    }
    throw new LlmCallError(`${this.name} has no scripted response`);
  }
}
