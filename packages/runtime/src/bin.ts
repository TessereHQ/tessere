#!/usr/bin/env node
// The `tessere` command of the Standard Distribution: the framework's, given
// this distribution.
import { main } from '@tessere/framework';
import { distribution } from './index';

process.exitCode = await main(distribution);
