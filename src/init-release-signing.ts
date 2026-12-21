// cspell:word libsodium
import {HttpMethod, type PartialWithUndefined, type SelectFrom} from '@augment-vir/common';
import {
    type AnyForgeAuth,
    ForgeType,
    ForgejoForge,
    GiteaForge,
    GitlabForge,
    type RepoRef,
    collectPages,
    isNotFound,
    resolveCredential,
} from 'forge-adapter';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {defineShape, parseJsonWithShape, unknownShape} from 'object-shape-tester';
import {
    defaultPrivateKeyName,
    generateSigningKeys,
    githubReleaseEnvironment,
} from './release-manifest.js';
import {isSecureUrl} from './util/is-secure-url.js';

/**
 * Params for {@link initReleaseSigning}.
 *
 * @category Internal
 */
export type InitReleaseSigningParams = Readonly<
    {
        repo: Readonly<RepoRef>;
        forgeType: ForgeType;
        /** Needs permission to manage the repo's CI secrets (or CI/CD variables on GitLab). */
        auth: Readonly<AnyForgeAuth>;
    } & PartialWithUndefined<{
        /**
         * The forge's root URL, for a server under a sub-path. Must be HTTPS, except on this
         * machine.
         */
        serverUrl: string;
        /** @default 'UPDATE_VIR_PRIVATE_KEY' */
        secretName: string;
    }>
>;

type SecretParams = Readonly<Omit<InitReleaseSigningParams, 'secretName'> & {secretName: string}>;

type ForgeSecrets = Readonly<{
    hasSecret: (params: SecretParams) => Promise<boolean>;
    setSecret: (params: SecretParams & Readonly<{value: string}>) => Promise<void>;
}>;

/**
 * Runs `gh` with the resolved token, and `input` on stdin so a secret never shows in the process
 * list.
 */
async function runGithubCli({
    auth,
    serverUrl,
    args,
    input,
}: Readonly<
    SelectFrom<SecretParams, {auth: true; serverUrl: true}> & {
        args: ReadonlyArray<string>;
        input?: string;
    }
>) {
    const {token} = await resolveCredential({
        auth,
        forgeType: ForgeType.Github,
        serverOrigin: serverUrl,
    });
    const command = promisify(execFile)('gh', args, {
        env: {
            ...process.env,
            /** `gh` reads `GH_TOKEN` for github.com and `GH_ENTERPRISE_TOKEN` for any other host. */
            GH_TOKEN: token,
            GH_ENTERPRISE_TOKEN: token,
        },
    });
    command.child.stdin?.end(input || '');
    return (await command).stdout;
}

const githubStyleSecretListShape = defineShape([
    {
        name: '',
    },
]);

/**
 * A redirect would resend the private key to wherever it points, even another host or plain HTTP,
 * so every request that carries it refuses to follow one.
 */
function createForgeParams({repo, auth, serverUrl}: SecretParams) {
    return {
        repo,
        auth,
        serverUrl,
        async fetch(
            ...[
                input,
                init,
            ]: Parameters<typeof globalThis.fetch>
        ) {
            return await globalThis.fetch(input, {
                ...init,
                redirect: 'error',
            });
        },
    };
}

function createGiteaSecretsPaths({repo}: SelectFrom<SecretParams, {repo: true}>) {
    return [
        'repos',
        repo.owner,
        repo.name,
        'actions',
        'secrets',
    ];
}

function createGiteaSecrets(GiteaApiForge: typeof GiteaForge | typeof ForgejoForge): ForgeSecrets {
    return {
        async hasSecret(params) {
            const forge = new GiteaApiForge(createForgeParams(params));
            /** Gitea's and Forgejo's largest page. */
            const pageSize = 50;
            const {items} = await collectPages({
                async fetchPage(page: number = 1) {
                    const secrets = await forge.rest({
                        method: HttpMethod.Get,
                        paths: createGiteaSecretsPaths(params),
                        search: {
                            limit: pageSize,
                            page,
                        },
                        responseShape: githubStyleSecretListShape,
                        isRetryable: true,
                    });
                    return {
                        items: secrets,
                        nextCursor: secrets.length < pageSize ? undefined : page + 1,
                    };
                },
            });
            /** Gitea and Forgejo store secret names in uppercase. */
            return items.some((secret) => secret.name === params.secretName.toUpperCase());
        },
        async setSecret(params) {
            await new GiteaApiForge(createForgeParams(params)).rest({
                method: HttpMethod.Put,
                paths: [
                    ...createGiteaSecretsPaths(params),
                    params.secretName,
                ],
                body: {
                    data: params.value,
                },
                responseShape: unknownShape(),
            });
        },
    };
}

function createGitlabVariablePaths({repo}: SelectFrom<SecretParams, {repo: true}>) {
    return [
        'projects',
        `${repo.owner}/${repo.name}`,
        'variables',
    ];
}

const forgeSecrets: Readonly<Record<ForgeType, ForgeSecrets>> = {
    /**
     * GitHub only accepts a secret sealed with libsodium's X25519 box, so it goes through `gh`,
     * which seals it, instead of through classical public-key crypto in this package. The secret
     * goes in an environment limited to release tags, because a repo-wide secret is readable by a
     * workflow on any branch anyone with write access pushes.
     */
    [ForgeType.Github]: {
        async hasSecret(params) {
            /** Listing an environment's secrets fails until the environment exists. */
            await runGithubCli({
                ...params,
                args: [
                    'api',
                    '--method',
                    'PUT',
                    '--hostname',
                    params.repo.host,
                    `repos/${params.repo.owner}/${params.repo.name}/environments/${githubReleaseEnvironment}`,
                    '--input',
                    '-',
                ],
                input: JSON.stringify({
                    deployment_branch_policy: {
                        protected_branches: false,
                        custom_branch_policies: true,
                    },
                }),
            });
            const secrets = parseJsonWithShape(
                await runGithubCli({
                    ...params,
                    args: [
                        'secret',
                        'list',
                        '--env',
                        githubReleaseEnvironment,
                        '--repo',
                        `${params.repo.host}/${params.repo.owner}/${params.repo.name}`,
                        '--json',
                        'name',
                    ],
                }),
                githubStyleSecretListShape,
            );
            /** GitHub stores secret names in uppercase. */
            return secrets.some((secret) => secret.name === params.secretName.toUpperCase());
        },
        async setSecret(params) {
            await runGithubCli({
                ...params,
                args: [
                    'api',
                    '--method',
                    'POST',
                    '--hostname',
                    params.repo.host,
                    `repos/${params.repo.owner}/${params.repo.name}/environments/${githubReleaseEnvironment}/deployment-branch-policies`,
                    '--field',
                    'name=v*',
                    '--field',
                    'type=tag',
                ],
            });
            await runGithubCli({
                ...params,
                args: [
                    'secret',
                    'set',
                    params.secretName,
                    '--env',
                    githubReleaseEnvironment,
                    '--repo',
                    `${params.repo.host}/${params.repo.owner}/${params.repo.name}`,
                ],
                input: params.value,
            });
        },
    },
    [ForgeType.Gitea]: createGiteaSecrets(GiteaForge),
    [ForgeType.Forgejo]: createGiteaSecrets(ForgejoForge),
    [ForgeType.Gitlab]: {
        async hasSecret(params) {
            try {
                await new GitlabForge(createForgeParams(params)).rest({
                    method: HttpMethod.Get,
                    paths: [
                        ...createGitlabVariablePaths(params),
                        params.secretName,
                    ],
                    responseShape: unknownShape(),
                    isRetryable: true,
                });
                return true;
            } catch (error) {
                if (isNotFound(error)) {
                    return false;
                }
                throw error;
            }
        },
        async setSecret(params) {
            await new GitlabForge(createForgeParams(params)).rest({
                method: HttpMethod.Post,
                paths: createGitlabVariablePaths(params),
                body: {
                    key: params.secretName,
                    value: params.value,
                    masked: true,
                    /** Never shown again in the UI or API. GitLab older than 17.4 ignores it. */
                    masked_and_hidden: true,
                    /** Only pipelines on protected branches and tags can read it. */
                    protected: true,
                },
                responseShape: unknownShape(),
            });
        },
    },
};

/**
 * Sets up signing for an app's releases: makes an ML-DSA-65 key pair, stores the private key as a
 * CI secret on the app's repo (a CI/CD variable on GitLab), and returns the public key to put in
 * `publicKey` of the app's `UpdateConfig`. The private key is never written to disk or returned.
 * `update-vir init` calls this with the repo it finds in the current checkout.
 *
 * GitHub's secret goes through the `gh` CLI, which must be installed.
 *
 * @category Main
 * @throws `Error` When the secret already exists. Replacing it would leave every installed copy of
 *   the app unable to verify new releases, so delete it on the forge first if that's really meant.
 */
export async function initReleaseSigning({
    secretName = defaultPrivateKeyName,
    ...params
}: InitReleaseSigningParams) {
    if (params.serverUrl && !isSecureUrl(params.serverUrl)) {
        throw new Error(
            `Refusing to send a private key to ${params.serverUrl} over plain HTTP. Use its https:// URL.`,
        );
    }
    const secrets = forgeSecrets[params.forgeType];
    const secretParams = {
        ...params,
        secretName,
    };
    if (await secrets.hasSecret(secretParams)) {
        throw new Error(
            `${params.repo.owner}/${params.repo.name} already has a ${secretName} secret. Replacing it would stop installed copies from accepting new releases, so delete it on the forge first if you mean to.`,
        );
    }
    const {publicKey, privateKey} = generateSigningKeys();
    await secrets.setSecret({
        ...secretParams,
        value: privateKey,
    });
    return {
        publicKey,
    };
}
