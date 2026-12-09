import {assert, assertWrap} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {
    createReleaseManifest,
    defaultPrivateKeyName,
    releaseManifestName,
    verifyReleaseManifest,
} from '../release-manifest.js';
import {createTestConfig, testSigningKeys} from '../test-util/fake-forge.mock.js';
import {useFakeGithubCli} from '../test-util/fake-github-cli.mock.js';
import {toReleaseVersion} from '../version.js';
import {runCli} from './cli.js';

/** A git checkout whose `origin` is `remoteUrl`. */
async function createCheckout(remoteUrl: string) {
    const cwd = await mkdtemp(join(tmpdir(), 'update-vir-cli-'));
    await promisify(execFile)(
        'git',
        [
            'init',
            '--quiet',
        ],
        {
            cwd,
        },
    );
    await promisify(execFile)(
        'git',
        [
            'remote',
            'add',
            'origin',
            remoteUrl,
        ],
        {
            cwd,
        },
    );
    return cwd;
}

describe(runCli.name, () => {
    it("stores a private key on the checkout's forge and prints the public key", async () => {
        const githubCli = await useFakeGithubCli([]);

        const output = await runCli({
            args: [
                'init',
                '--forge',
                'github',
                '--server-url',
                'http://127.0.0.1:8123',
            ],
            cwd: await createCheckout('http://127.0.0.1:8123/test-owner/test-app.git'),
        });
        const setSecretCall = assertWrap.isDefined(await githubCli.readSetSecretCall());

        assert.strictEquals(
            setSecretCall.command,
            `cli-token secret set ${defaultPrivateKeyName} --env update-vir-release --repo 127.0.0.1:8123/test-owner/test-app`,
        );
        assert.endsWith(output, 'npx update-vir sign <version> <asset files...>');
        verifyReleaseManifest({
            config: {
                ...createTestConfig({}),
                /** The public key is the only line of the output that has no spaces. */
                publicKey: assertWrap.isDefined(
                    output.split('\n').find((line) => line && !line.includes(' ')),
                ),
            },
            version: toReleaseVersion('v1.0.0'),
            manifest: createReleaseManifest({
                version: toReleaseVersion('v1.0.0'),
                files: [],
                privateKey: assertWrap.isDefined(setSecretCall.value),
            }),
        });
    });
    it('needs --forge for an unknown host', async () => {
        await assert.throws(
            runCli({
                args: ['init'],
                cwd: await createCheckout('https://example.com/test-owner/test-app.git'),
            }),
            {
                matchMessage: "Unrecognized forge host 'example.com'. Pass --forge.",
            },
        );
    });
    it('writes a signed manifest for the files', async () => {
        const cwd = await mkdtemp(join(tmpdir(), 'update-vir-cli-'));
        await writeFile(join(cwd, 'server.tgz'), 'server');
        process.env[defaultPrivateKeyName] = testSigningKeys.privateKey;

        try {
            await runCli({
                args: [
                    'sign',
                    'v1.2.3',
                    'server.tgz',
                ],
                cwd,
            });
        } finally {
            delete process.env[defaultPrivateKeyName];
        }

        assert.deepEquals(
            verifyReleaseManifest({
                config: createTestConfig({}),
                version: toReleaseVersion('v1.2.3'),
                manifest: await readFile(join(cwd, releaseManifestName), 'utf8'),
            }).map((file) => file.name),
            ['server.tgz'],
        );
    });
    it('needs the private key to sign', async () => {
        await assert.throws(
            runCli({
                args: [
                    'sign',
                    'v1.2.3',
                    'server.tgz',
                    '--secret-name',
                    'MISSING_KEY',
                ],
            }),
            {
                matchMessage: "Set MISSING_KEY to the private key that 'init' stored.",
            },
        );
    });
    it('needs a version and files to sign', async () => {
        process.env[defaultPrivateKeyName] = testSigningKeys.privateKey;
        try {
            await assert.throws(
                runCli({
                    args: [
                        'sign',
                        'v1.2.3',
                    ],
                }),
                {
                    matchMessage: 'Usage: update-vir sign <version> <files...>',
                },
            );
        } finally {
            delete process.env[defaultPrivateKeyName];
        }
    });
});
