import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createTempName, isTempNameAbandoned} from './store.js';

describe(isTempNameAbandoned.name, () => {
    it('tells names from exited processes apart from everything else', async () => {
        const exitedProcess = spawn(process.execPath, [
            '--eval',
            '',
        ]);
        await once(exitedProcess, 'exit');

        assert.deepEquals(
            [
                createTempName('.download-'),
                createTempName('.multi-part-prefix-'),
                `.multi-part-prefix-${exitedProcess.pid}-abc123`,
                `.owner-${exitedProcess.pid}-abc123`,
                'v1.0.0',
                `.owner-${exitedProcess.pid}`,
            ].map((name) => isTempNameAbandoned(name)),
            [
                false,
                false,
                true,
                true,
                false,
                false,
            ],
        );
    });
});
