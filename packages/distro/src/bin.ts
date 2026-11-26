#!/usr/bin/env node
// The tessere-distro command.
import { main } from './Cli';

process.exitCode = await main();
