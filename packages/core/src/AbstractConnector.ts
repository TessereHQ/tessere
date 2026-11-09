import type { IEventDispatcher } from './EventDispatcher';
import { AbstractEventEmitter } from './AbstractEventEmitter';

export abstract class AbstractConnector extends AbstractEventEmitter {
  protected id: string;
  protected description: string;
  protected type: string;

  constructor(
    eventDispatcher: IEventDispatcher,
    type: string,
    id: string,
    description: string,
  ) {
    super(eventDispatcher);

    this.id = id;
    this.description = description;
    this.type = type;
  }

  getType(): string {
    return this.type;
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string {
    return this.description;
  }
}
