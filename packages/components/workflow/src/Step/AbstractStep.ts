import type { IEventDispatcher } from '@tessere/core';
import { AbstractEventEmitter } from '@tessere/core';

export abstract class AbstractStep extends AbstractEventEmitter {
  protected id: string;
  protected type: string;
  protected description: string;

  constructor(
    eventDispatcher: IEventDispatcher,
    id: string,
    type: string,
    description: string,
  ) {
    super(eventDispatcher);

    this.id = id;
    this.type = type;
    this.description = description;
  }

  public getId(): string {
    return this.id;
  }

  public getDescription(): string {
    return this.description;
  }

  public getType(): string {
    return this.type;
  }
}
