import {assertWrap, check} from '@augment-vir/assert';
import {log, type PartialWithUndefined, type SelectFrom} from '@augment-vir/common';
import {findAncestor, readPackageJson, runShellCommand} from '@augment-vir/node';
import {type AnyDuration} from 'date-vir';
import {realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {gt} from 'semver';

/**
 * Params for {@link checkForNpmUpdate} and {@link isInstalledGlobally}.
 *
 * @category Internal
 */
export type NpmPackageCheckParams = {
    /**
     * `import.meta` from any file in the CLI package. The nearest ancestor directory whose
     * `package.json` has a name and version is treated as the package.
     */
    importMeta: Readonly<SelectFrom<ImportMeta, {dirname: true}>>;
} & PartialWithUndefined<{
    /**
     * Applies to each npm command the check runs.
     *
     * @default {seconds: 2}
     */
    timeout: AnyDuration;
}>;

/**
 * Params for {@link checkForNpmUpdate}.
 *
 * @category Internal
 */
export type CheckForNpmUpdateParams = NpmPackageCheckParams &
    PartialWithUndefined<{
        /**
         * Print the newer version and the `npm i -g` command to install it.
         *
         * @default false
         */
        shouldLogUpdate: boolean;
    }>;

async function readPackage(importMeta: Readonly<NpmPackageCheckParams['importMeta']>) {
    const packageDirPath = assertWrap.isDefined(
        await findAncestor(importMeta.dirname, async (dirPath) => {
            try {
                const {name, version} = await readPackageJson(dirPath);
                return check.isTruthy(name) && check.isTruthy(version);
            } catch {
                return false;
            }
        }),
    );
    const {name, version} = await readPackageJson(packageDirPath);
    return {
        name: assertWrap.isTruthy(name),
        version: assertWrap.isTruthy(version),
        packageDirPath,
    };
}

async function runNpm({
    args,
    timeout = {
        seconds: 2,
    },
}: Readonly<{
    args: ReadonlyArray<string>;
    timeout: AnyDuration | undefined;
}>) {
    const {stdout} = await runShellCommand(
        [
            'npm',
            ...args,
        ],
        {
            env: {
                ...process.env,
                npm_config_update_notifier: 'false',
            },
            timeout,
            rejectOnError: true,
        },
    );
    return stdout.trim();
}

/**
 * Checks whether the CLI package is the one `npm i -g` installed. Returns false for local installs
 * and failed checks.
 *
 * @category Util
 */
export async function isInstalledGlobally({importMeta, timeout}: Readonly<NpmPackageCheckParams>) {
    try {
        const npmPackage = await readPackage(importMeta);
        const globalRoot = await runNpm({
            args: [
                'root',
                '-g',
            ],
            timeout,
        });
        /**
         * `npm link` makes the global root entry a symlink, while Node already resolves
         * `import.meta.dirname` to the real path.
         */
        return (
            (await realpath(join(globalRoot, npmPackage.name))) ===
            (await realpath(npmPackage.packageDirPath))
        );
    } catch {
        return false;
    }
}

/**
 * Returns the npm `latest` version when it is newer than the CLI package's version. Returns
 * undefined for current versions and failed checks. Never installs an update. Pair with
 * {@link isInstalledGlobally} to skip the check for local installs.
 *
 * @category Main
 */
export async function checkForNpmUpdate({
    importMeta,
    timeout,
    shouldLogUpdate,
}: Readonly<CheckForNpmUpdateParams>) {
    try {
        const npmPackage = await readPackage(importMeta);
        const latest = await runNpm({
            args: [
                'view',
                `${npmPackage.name}@latest`,
                'version',
            ],
            timeout,
        });
        if (!gt(latest, npmPackage.version)) {
            return undefined;
        }
        if (shouldLogUpdate) {
            log.warning(
                `\n${npmPackage.name} ${latest} is available (installed ${npmPackage.version}).\nRun npm i -g ${npmPackage.name}@latest to update.`,
            );
        }
        return latest;
    } catch {
        return undefined;
    }
}
