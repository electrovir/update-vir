#!/usr/bin/env node

import {log} from '@augment-vir/common';
import {extractRelevantArgs} from 'cli-vir';
import {runCli, updateVirBinName} from './cli.js';

/** Runs the `update-vir` CLI. */
try {
    log.success(
        await runCli({
            args: extractRelevantArgs({
                rawArgs: process.argv,
                binName: updateVirBinName,
                fileName: import.meta.filename,
            }),
        }),
    );
    process.exit(0);
} catch (error) {
    log.error(error);
    process.exit(1);
}
