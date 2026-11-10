import { LogLevel } from './Logger';

export abstract class Event {
  constructor(
    // Namespace is used to identify the context of the event. E.g. 'user.created', 'order.placed'
    public namespace: string,
    // Log level indicates the severity or importance of the event. E.g. 'INFO', 'ERROR'
    public logLevel: LogLevel,
    // Data contains the payload of the event. It can be any type depending on the event.
    public data: unknown,
  ) {
    this.namespace = namespace;
    this.logLevel = logLevel;
    this.data = data;
  }
}

export class SysEvent extends Event {}

export class AppEvent extends Event {}

export interface IEventDispatcher {
  addListener(listener: (event: Event) => void | Promise<void>): void;
  dispatch(event: Event): void;
}

export class EventDispatcher implements IEventDispatcher {
  private listeners: ((event: Event) => void | Promise<void>)[] = [];

  dispatch(event: Event): void {
    setImmediate(() => {
      void Promise.allSettled(
        this.listeners.map(async (listener) => {
          await listener(event);
        }),
      );
    });
  }

  addListener(listener: (event: Event) => void | Promise<void>): void {
    this.listeners.push(listener);
  }
}
