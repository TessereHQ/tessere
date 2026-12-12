#!/usr/bin/env node
// The `tessere-cli` command of the CLI Distribution: @tessere/distro's
// `tessere` command, given this distribution, whose help names it after this
// bin.
import { main } from '@tessere/distro';
import { distribution } from './index';

process.exitCode = await main(distribution);
