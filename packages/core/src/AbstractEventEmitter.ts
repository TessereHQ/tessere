import type { IEventDispatcher } from './EventDispatcher';
import { SysEvent, AppEvent } from './EventDispatcher';
import type { LogLevel } from './Logger';

export class AbstractEventEmitter {
  protected eventDispatcher: IEventDispatcher;

  constructor(eventDispatcher: IEventDispatcher) {
    this.eventDispatcher = eventDispatcher;
  }

  protected sysEmit(name: string, level: LogLevel, data: unknown): void {
    this.eventDispatcher.dispatch(new SysEvent(name, level, data));
  }

  protected appEmit(name: string, level: LogLevel, data: unknown): void {
    this.eventDispatcher.dispatch(new AppEvent(name, level, data));
  }
}
