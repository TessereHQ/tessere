// The one place @tessere/grpc loads grpc-js, protobuf.js, proto-loader and
// reflection. They are CommonJS modules, so they are required rather than
// imported. Their types stay inside this package: its exports are its own, so
// that the listener and the connector never see grpc-js's objects.
import { createRequire } from 'node:module';
import type * as Grpc from '@grpc/grpc-js';
import type * as ProtoLoader from '@grpc/proto-loader';
import type * as Reflection from '@grpc/reflection';
import type Protobuf from 'protobufjs';

const require = createRequire(import.meta.url);

export const grpc = require('@grpc/grpc-js') as typeof Grpc;
export const protobuf = require('protobufjs') as typeof Protobuf;
export const protoLoader = require('@grpc/proto-loader') as typeof ProtoLoader;
export const reflection = require('@grpc/reflection') as typeof Reflection;

// grpc-js writes its own errors to the console. The components log only
// through their logger, so it is quiet, unless an operator asks for its log
// with GRPC_VERBOSITY to find a problem of the protocol.
if (process.env.GRPC_VERBOSITY === undefined) {
  grpc.setLogVerbosity(grpc.logVerbosity.NONE);
}

export type { Grpc, Protobuf };
