// Where the connector makes its client of the driver: the one place the
// connector's tests stand in for MongoDB.
import { MongoClient } from 'mongodb';
import type { MongoClientOptions } from 'mongodb';

export function createClient(uri: string, options: MongoClientOptions): MongoClient {
  return new MongoClient(uri, options);
}
