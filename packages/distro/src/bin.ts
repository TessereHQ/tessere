#!/usr/bin/env node
// The tessere-distro command.
import { main } from './DistroCli';

process.exitCode = await main();
