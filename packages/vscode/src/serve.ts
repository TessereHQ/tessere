// The language server's entry point: the extension's client starts it as a
// process of its own, on VS Code's Node.js, and talks to it over IPC.
import { createConnection, ProposedFeatures } from 'vscode-languageserver/node';
import { startServer } from './Server';

startServer(createConnection(ProposedFeatures.all));
