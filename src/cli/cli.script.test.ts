import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {execFile} from 'node:child_process';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {assertValidShape, defineShape} from 'object-shape-tester';
import {defaultPrivateKeyName} from '../release-manifest.js';
import {testSigningKeys} from '../test-util/fake-forge.mock.js';

const scriptPath = join(import.meta.dirname, 'cli.script.ts');

async function runScript({args, cwd}: Readonly<{args: ReadonlyArray<string>; cwd: string}>) {
    try {
        const {stdout} = await promisify(execFile)(
            'npx',
            [
                'tsx',
                scriptPath,
                ...args,
            ],
            {
                cwd,
                env: {
                    ...process.env,
                    [defaultPrivateKeyName]: testSigningKeys.privateKey,
                },
            },
        );
        return {
            exitCode: 0,
            output: stdout,
        };
    } catch (error) {
        assertValidShape(
            error,
            defineShape({
                code: 0,
                stderr: '',
            }),
        );
        return {
            exitCode: error.code,
            output: error.stderr,
        };
    }
}

describe('cli.script', () => {
    it('prints the result and exits 0', async () => {
        const cwd = await mkdtemp(join(tmpdir(), 'update-vir-cli-script-'));
        await writeFile(join(cwd, 'server.tgz'), 'server');

        const result = await runScript({
            args: [
                'sign',
                'v1.2.3',
                'server.tgz',
            ],
            cwd,
        });

        assert.deepEquals(
            {
                ...result,
                output: result.output.includes('Signed 1 files for v1.2.3'),
            },
            {
                exitCode: 0,
                output: true,
            },
        );
    });
    it('prints the error and exits 1', async () => {
        const result = await runScript({
            args: [
                'sign',
            ],
            cwd: tmpdir(),
        });

        assert.deepEquals(
            {
                ...result,
                output: result.output.includes('Usage: update-vir sign'),
            },
            {
                exitCode: 1,
                output: true,
            },
        );
    });
});
