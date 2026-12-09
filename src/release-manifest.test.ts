import {assert} from '@augment-vir/assert';
import {getObjectTypedEntries} from '@augment-vir/common';
import {describe, it} from '@augment-vir/test';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {signReleaseFiles, verifyReleaseManifest} from './release-manifest.js';
import {createTestConfig, testSigningKeys} from './test-util/fake-forge.mock.js';
import {toReleaseVersion} from './version.js';

async function writeTempFiles(files: Readonly<Record<string, string>>) {
    const dir = await mkdtemp(join(tmpdir(), 'update-vir-sign-'));
    return await Promise.all(
        getObjectTypedEntries(files).map(
            async ([
                path,
                contents,
            ]) => {
                const filePath = join(dir, path);
                await mkdir(dirname(filePath), {
                    recursive: true,
                });
                await writeFile(filePath, contents);
                return filePath;
            },
        ),
    );
}

describe(signReleaseFiles.name, () => {
    it('signs every file by name and SHA-256', async () => {
        const manifest = await signReleaseFiles({
            version: toReleaseVersion('v1.0.0'),
            filePaths: await writeTempFiles({
                'server.tgz': 'server',
                'nested/fonts.tgz': 'fonts',
            }),
            privateKey: testSigningKeys.privateKey,
        });

        assert.deepEquals(
            verifyReleaseManifest({
                config: createTestConfig({}),
                version: toReleaseVersion('v1.0.0'),
                manifest,
            }),
            [
                {
                    name: 'server.tgz',
                    sha256: createHash('sha256').update('server').digest('hex'),
                },
                {
                    name: 'fonts.tgz',
                    sha256: createHash('sha256').update('fonts').digest('hex'),
                },
            ],
        );
    });
    it('refuses two files with the same name', async () => {
        await assert.throws(
            signReleaseFiles({
                version: toReleaseVersion('v1.0.0'),
                filePaths: await writeTempFiles({
                    'a/server.tgz': 'a',
                    'b/server.tgz': 'b',
                }),
                privateKey: testSigningKeys.privateKey,
            }),
            {
                matchMessage: 'Two files are named server.tgz',
            },
        );
    });
});
