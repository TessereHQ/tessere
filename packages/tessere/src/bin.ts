#!/usr/bin/env node
// The `tessere` command of the Standard Distribution: @tessere/distro's,
// given this distribution.
import { main } from '@tessere/distro';
import { distribution } from './index';

process.exitCode = await main(distribution);
