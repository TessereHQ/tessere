import type { IStep, StepContext, StepOutcome } from '../Context';

export abstract class AbstractStep implements IStep {
  constructor(
    protected readonly id: string,
    protected readonly type: string,
    protected readonly description: string | undefined,
  ) {}

  getId(): string {
    return this.id;
  }

  getType(): string {
    return this.type;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  abstract run(context: StepContext): Promise<StepOutcome>;
}
