// The one place @tessere/amqp loads rhea, the AMQP 1.0 client. It is a
// CommonJS module whose single export is a container, so it is required
// rather than imported. Its types stay inside this package: its declarations
// need Node's, which a consumer of the published types may not have.
import { createRequire } from 'node:module';
import type * as Rhea from 'rhea';

export type RheaModule = typeof Rhea;

const require = createRequire(import.meta.url);

/** rhea's default container, from which connections are made. */
export const rhea = require('rhea') as RheaModule;
