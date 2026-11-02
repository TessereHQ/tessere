export enum ResponderType {
  HTTP = 'http',
}

export interface IResponder {
  id: string;
  description: string;
  type: ResponderType;
}
