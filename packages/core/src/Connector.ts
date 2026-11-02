import type { Config } from '.';

export type ConnectorRequest = unknown;
export type ConnectorResponse = unknown;

export interface IConnector {
  getId(): string;
  getDescription(): string;
  getType(): string;
  getConfig(): Config;
  do(request: ConnectorRequest): Promise<ConnectorResponse>;
}

export type ConnectorResolver = (id: string) => IConnector;
