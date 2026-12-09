import {assert} from '@augment-vir/assert';
import {awaitedBlockingMap, createArray} from '@augment-vir/common';
import {describe, it} from '@augment-vir/test';
import {AuthType, ForgeType} from 'forge-adapter';
import {type IncomingMessage} from 'node:http';
import {defineShape, parseJsonWithShape} from 'object-shape-tester';
import {parseUrl} from 'url-vir';
import {initReleaseSigning} from './init-release-signing.js';
import {createReleaseManifest, verifyReleaseManifest} from './release-manifest.js';
import {createTestConfig, startServer} from './test-util/fake-forge.mock.js';
import {useFakeGithubCli} from './test-util/fake-github-cli.mock.js';
import {toReleaseVersion} from './version.js';

function createRepo(serverUrl: string) {
    return {
        host: parseUrl(serverUrl).host,
        owner: 'test-owner',
        name: 'test-app',
    };
}

type SecretRequest = {
    method: string;
    path: string;
    authorization: string;
    body: string;
};

async function readBody(request: IncomingMessage) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
        chunks.push(Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks).toString();
}

/**
 * Serves the CI secret endpoints of Gitea and Forgejo (`/api/v1`, paged by `limit` and `page`) and
 * GitLab (`/api/v4`), for a repo that already has `existingSecrets`. Records every write.
 */
async function createFakeSecretsForge(existingSecrets: ReadonlyArray<string>) {
    const writes: SecretRequest[] = [];
    const serverUrl = await startServer((request, response) => {
        void readBody(request).then((body) => {
            const url = parseUrl(`http://localhost${request.url || ''}`);
            const path = decodeURIComponent(url.pathname);
            const gitlabVariable = /^\/api\/v4\/projects\/[^/]+\/[^/]+\/variables\/([^/]+)$/.exec(
                path,
            )?.[1];
            response.setHeader('content-type', 'application/json');
            if (request.method === 'GET' && path.startsWith('/api/v1/')) {
                const limit = Number(url.searchParams.limit?.[0]);
                const page = Number(url.searchParams.page?.[0]);
                response.end(
                    JSON.stringify(
                        existingSecrets.slice((page - 1) * limit, page * limit).map((name) => {
                            return {
                                name,
                            };
                        }),
                    ),
                );
            } else if (request.method === 'GET') {
                response.statusCode =
                    gitlabVariable && existingSecrets.includes(gitlabVariable) ? 200 : 404;
                response.end('{}');
            } else {
                writes.push({
                    method: request.method || '',
                    path,
                    authorization: request.headers.authorization || '',
                    body,
                });
                response.statusCode = 201;
                response.end('{}');
            }
        });
    });
    return {
        serverUrl,
        writes,
    };
}

/** Whether `privateKey` signs releases that `publicKey` accepts. */
function isKeyPair({publicKey, privateKey}: Readonly<{publicKey: string; privateKey: string}>) {
    return (
        verifyReleaseManifest({
            config: {
                ...createTestConfig({}),
                publicKey,
            },
            version: toReleaseVersion('v1.0.0'),
            manifest: createReleaseManifest({
                version: toReleaseVersion('v1.0.0'),
                files: [],
                privateKey,
            }),
        }).length === 0
    );
}

describe(initReleaseSigning.name, () => {
    it('stores the private key as a Gitea or Forgejo secret', async () => {
        const forge = await createFakeSecretsForge([]);

        /** In sequence, so `forge.writes` is in the same order as the results. */
        const results = await awaitedBlockingMap(
            [
                ForgeType.Gitea,
                ForgeType.Forgejo,
            ],
            async (forgeType) => {
                return await initReleaseSigning({
                    repo: createRepo(forge.serverUrl),
                    forgeType,
                    serverUrl: forge.serverUrl,
                    auth: {
                        type: AuthType.Token,
                        token: 'test-token',
                    },
                });
            },
        );

        assert.deepEquals(
            forge.writes.map((write) => {
                return {
                    ...write,
                    body: '',
                };
            }),
            results.map(() => {
                return {
                    method: 'PUT',
                    path: '/api/v1/repos/test-owner/test-app/actions/secrets/UPDATE_VIR_PRIVATE_KEY',
                    authorization: 'token test-token',
                    body: '',
                };
            }),
        );
        assert.isTrue(
            results.every((result, index) => {
                return isKeyPair({
                    publicKey: result.publicKey,
                    privateKey: parseJsonWithShape(
                        forge.writes[index]?.body || '',
                        defineShape({
                            data: '',
                        }),
                    ).data,
                });
            }),
        );
    });
    it('stores the private key as a masked, hidden, protected GitLab variable', async () => {
        const forge = await createFakeSecretsForge([]);

        const {publicKey} = await initReleaseSigning({
            repo: createRepo(forge.serverUrl),
            forgeType: ForgeType.Gitlab,
            serverUrl: forge.serverUrl,
            auth: {
                type: AuthType.Token,
                token: 'test-token',
            },
            secretName: 'MY_KEY',
        });

        const body = parseJsonWithShape(
            forge.writes[0]?.body || '',
            defineShape({
                key: '',
                value: '',
                masked: false,
                masked_and_hidden: false,
                protected: false,
            }),
        );
        assert.deepEquals(
            {
                ...forge.writes[0],
                body: {
                    ...body,
                    value: '',
                },
                isKeyPair: isKeyPair({
                    publicKey,
                    privateKey: body.value,
                }),
            },
            {
                method: 'POST',
                path: '/api/v4/projects/test-owner/test-app/variables',
                authorization: 'Bearer test-token',
                body: {
                    key: 'MY_KEY',
                    value: '',
                    masked: true,
                    masked_and_hidden: true,
                    protected: true,
                },
                isKeyPair: true,
            },
        );
    });
    it('stores the private key as a GitHub secret limited to release tags through gh', async () => {
        const githubCli = await useFakeGithubCli([]);

        const {publicKey} = await initReleaseSigning({
            repo: createRepo('https://github.com'),
            forgeType: ForgeType.Github,
            auth: {
                type: AuthType.Token,
                token: 'test-token',
            },
        });

        const setSecretCall = await githubCli.readSetSecretCall();
        assert.deepEquals(
            {
                apiCalls: await githubCli.readApiCalls(),
                command: setSecretCall?.command,
                isKeyPair: isKeyPair({
                    publicKey,
                    privateKey: setSecretCall?.value || '',
                }),
            },
            {
                apiCalls: [
                    'api --method PUT --hostname github.com repos/test-owner/test-app/environments/update-vir-release --input -',
                    '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}',
                    'api --method POST --hostname github.com repos/test-owner/test-app/environments/update-vir-release/deployment-branch-policies --field name=v* --field type=tag',
                ],
                command:
                    'test-token secret set UPDATE_VIR_PRIVATE_KEY --env update-vir-release --repo github.com/test-owner/test-app',
                isKeyPair: true,
            },
        );
    });
    it('refuses to replace an existing secret on any forge', async () => {
        const githubCli = await useFakeGithubCli([
            'UPDATE_VIR_PRIVATE_KEY',
        ]);
        /** Puts the key on the second page of Gitea's secrets. */
        const forge = await createFakeSecretsForge([
            ...createArray(50, (index) => `OTHER_SECRET_${index}`),
            'UPDATE_VIR_PRIVATE_KEY',
        ]);

        await Promise.all(
            [
                ForgeType.Github,
                ForgeType.Gitea,
                ForgeType.Gitlab,
            ].map(async (forgeType) => {
                await assert.throws(
                    initReleaseSigning({
                        repo: createRepo(forge.serverUrl),
                        forgeType,
                        serverUrl: forge.serverUrl,
                        auth: {
                            type: AuthType.Token,
                            token: 'test-token',
                        },
                    }),
                    {
                        matchMessage:
                            'test-owner/test-app already has a UPDATE_VIR_PRIVATE_KEY secret.',
                    },
                );
            }),
        );
        assert.deepEquals(
            {
                writes: forge.writes,
                setSecretCall: await githubCli.readSetSecretCall(),
            },
            {
                writes: [],
                setSecretCall: undefined,
            },
        );
    });
    it('passes on GitLab errors other than a missing variable', async () => {
        const serverUrl = await startServer((request, response) => {
            response.statusCode = 500;
            response.end();
        });

        await assert.throws(
            initReleaseSigning({
                repo: createRepo(serverUrl),
                forgeType: ForgeType.Gitlab,
                serverUrl,
                auth: {
                    type: AuthType.Token,
                    token: 'test-token',
                },
            }),
            {
                matchMessage: '500',
            },
        );
    });
    it('refuses to send the key over plain HTTP to another machine', async () => {
        await assert.throws(
            initReleaseSigning({
                repo: createRepo('http://example.com'),
                forgeType: ForgeType.Gitea,
                serverUrl: 'http://example.com',
                auth: {
                    type: AuthType.Token,
                    token: 'test-token',
                },
            }),
            {
                matchMessage:
                    'Refusing to send a private key to http://example.com over plain HTTP.',
            },
        );
    });
    it('refuses to follow a redirect with the key', async () => {
        const redirectTarget = await createFakeSecretsForge([]);
        const serverUrl = await startServer((request, response) => {
            if (request.method === 'GET') {
                response.setHeader('content-type', 'application/json');
                response.end('[]');
            } else {
                response.statusCode = 308;
                response.setHeader('location', `${redirectTarget.serverUrl}${request.url}`);
                response.end();
            }
        });

        await assert.throws(
            initReleaseSigning({
                repo: createRepo(serverUrl),
                forgeType: ForgeType.Gitea,
                serverUrl,
                auth: {
                    type: AuthType.Token,
                    token: 'test-token',
                },
            }),
        );
        assert.isEmpty(redirectTarget.writes);
    });
});
