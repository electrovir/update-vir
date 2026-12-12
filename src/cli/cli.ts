import {type PartialWithUndefined} from '@augment-vir/common';
import {FlagRequirement, parseStrippedArgs} from 'cli-vir';
import {AuthType, detectRepo, ForgeType} from 'forge-adapter';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {verifyPublishedRelease} from '../forge-release.js';
import {initReleaseSigning} from '../init-release-signing.js';
import {defaultPrivateKeyName, releaseManifestName, signReleaseFiles} from '../release-manifest.js';
import {toReleaseVersion} from '../version.js';

/**
 * Commands available in the `update-vir` CLI.
 *
 * @category Internal
 */
export enum UpdateVirCommand {
    /**
     * Run once per app, in its repo's checkout: stores a new private key as a CI secret on the
     * repo's forge and prints the public key for the app's `UpdateConfig`.
     */
    Init = 'init',
    /**
     * Run in the release workflow: `sign <version> <files...>` writes a signed
     * `update-vir-manifest.json` for the files, to upload beside them.
     */
    Sign = 'sign',
    /**
     * Run after publishing a release: `verify <version> --public-key <key>` checks that the
     * release's manifest is signed with the app's public key, so the CI secret pairs with it.
     */
    Verify = 'verify',
}

/**
 * The `bin` name of the `update-vir` CLI.
 *
 * @category Internal
 */
export const updateVirBinName = 'update-vir';

/**
 * Params for {@link runCli}.
 *
 * @category Internal
 */
export type RunCliParams = Readonly<
    {
        /** Only the args after the bin name, such as `['sign', 'v1.2.3', 'app.tgz']`. */
        args: ReadonlyArray<string>;
    } & PartialWithUndefined<{
        /** @default process.cwd() */
        cwd: string;
    }>
>;

/**
 * Runs the `update-vir` CLI.
 *
 * @category Util
 * @returns What to print.
 */
export async function runCli({args, cwd = process.cwd()}: RunCliParams) {
    const parsedArgs = parseStrippedArgs(
        args,
        {
            command: {
                description: 'The command to run.',
                position: 0,
                type: UpdateVirCommand,
                required: true,
            },
            version: {
                description: "For 'sign' and 'verify': the release's version, such as 'v1.2.3'.",
                position: 1,
            },
            files: {
                description: "For 'sign': every file to upload to the release.",
                position: {
                    rest: true,
                },
            },
            secretName: {
                description: `The CI secret that holds the private key. Defaults to '${defaultPrivateKeyName}'.`,
                flag: {
                    valueRequirement: FlagRequirement.Required,
                },
            },
            publicKey: {
                description: "For 'verify': the public key in the app's UpdateConfig.",
                flag: {
                    valueRequirement: FlagRequirement.Required,
                },
            },
            remote: {
                description:
                    "For 'init' and 'verify': the git remote to find the repo from. Defaults to 'origin'.",
                flag: {
                    valueRequirement: FlagRequirement.Required,
                },
            },
            forge: {
                description:
                    "For 'init' and 'verify': the forge type, when the remote's host isn't a known one.",
                flag: {
                    valueRequirement: FlagRequirement.Required,
                },
                type: ForgeType,
            },
            serverUrl: {
                description:
                    "For 'init' and 'verify': the forge's https:// root URL, for a remote on plain HTTP or a server under a sub-path.",
                flag: {
                    valueRequirement: FlagRequirement.Required,
                },
            },
        },
        {
            binName: updateVirBinName,
        },
    );
    const secretName = parsedArgs.secretName || defaultPrivateKeyName;

    /** The repo of the checkout in `cwd`, and its forge type. */
    async function detectForgeRepo() {
        const {forgeType: detectedForgeType, ...repo} = await detectRepo({
            cwd,
            remoteName: parsedArgs.remote || undefined,
            serverUrl: parsedArgs.serverUrl || undefined,
        });
        const forgeType = parsedArgs.forge || detectedForgeType;
        if (!forgeType) {
            throw new Error(`Unrecognized forge host '${repo.host}'. Pass --forge.`);
        }
        return {
            forgeType,
            repo,
        };
    }

    const commandHandlers = {
        async [UpdateVirCommand.Init]() {
            const {forgeType, repo} = await detectForgeRepo();
            const {publicKey} = await initReleaseSigning({
                repo,
                forgeType,
                serverUrl: repo.serverUrl,
                auth: {
                    type: AuthType.Cli,
                    host: repo.host,
                },
                secretName,
            });
            return [
                `Stored a new private key as the ${secretName} CI secret on ${repo.owner}/${repo.name}.`,
                '',
                "Set this as `publicKey` in the app's UpdateConfig:",
                '',
                publicKey,
                '',
                `In the release workflow, with ${secretName} from the secret in its env, run this and upload ${releaseManifestName} with the assets:`,
                '',
                `    npx ${updateVirBinName} ${UpdateVirCommand.Sign} <version> <asset files...>`,
            ].join('\n');
        },
        async [UpdateVirCommand.Sign]() {
            const privateKey = process.env[secretName];
            if (!privateKey) {
                throw new Error(`Set ${secretName} to the private key that 'init' stored.`);
            } else if (!parsedArgs.version || !parsedArgs.files.length) {
                throw new Error(`Usage: ${updateVirBinName} sign <version> <files...>`);
            }
            const outPath = resolve(cwd, releaseManifestName);
            await writeFile(
                outPath,
                await signReleaseFiles({
                    version: toReleaseVersion(parsedArgs.version),
                    filePaths: parsedArgs.files.map((file) => resolve(cwd, file)),
                    privateKey,
                }),
            );
            return `Signed ${parsedArgs.files.length} files for ${parsedArgs.version} into ${outPath}.`;
        },
        async [UpdateVirCommand.Verify]() {
            if (!parsedArgs.version || !parsedArgs.publicKey) {
                throw new Error(
                    `Usage: ${updateVirBinName} verify <version> --public-key <public key>`,
                );
            }
            const {forgeType, repo} = await detectForgeRepo();
            const fileNames = await verifyPublishedRelease({
                config: {
                    appName: `${repo.owner}/${repo.name}`,
                    forge: {
                        forgeType,
                        owner: repo.owner,
                        name: repo.name,
                        serverUrl: repo.serverUrl,
                    },
                    publicKey: parsedArgs.publicKey,
                    assets: {},
                },
                version: toReleaseVersion(parsedArgs.version),
            });
            return `${parsedArgs.version} of ${repo.owner}/${repo.name} is signed with that public key and has every file its manifest lists: ${fileNames.join(', ')}.`;
        },
    } satisfies Record<UpdateVirCommand, () => Promise<string>>;

    return await commandHandlers[parsedArgs.command]();
}
