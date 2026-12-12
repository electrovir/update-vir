import {awaitedForEach} from '@augment-vir/common';
import {readFileIfExists} from '@augment-vir/node';
import {readdir, readFile, readlink, rm, writeFile} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {defineShape, optionalShape, parseJsonWithShape} from 'object-shape-tester';
import {installRelease} from './install-release.js';
import {createTempName, getStoreDir, installingDirPrefix, isTempNameAbandoned} from './store.js';
import {getVersionsDir, type UpdateConfig} from './update-config.js';
import {doesPathExist} from './util/does-path-exist.js';
import {writeFileAtomically} from './util/write-file-atomically.js';
import {
    getVersionDir,
    isNewerVersion,
    isReleaseVersion,
    type ReleaseVersion,
    releaseVersionShape,
} from './version.js';
import {withVersionsLock} from './versions-lock.js';

/**
 * The contents of `active.json`.
 *
 * @category Internal
 */
export const activeVersionsShape = defineShape({
    active: releaseVersionShape(),
    /** The version that was active before `active`, to roll back to. */
    previous: optionalShape(releaseVersionShape(), {
        alsoUndefined: true,
    }),
    /** A version installed by {@link installVersion}, kept until it is activated or replaced. */
    pending: optionalShape(releaseVersionShape(), {
        alsoUndefined: true,
    }),
    /** A version that failed to start, which is not offered as an update again. */
    rejected: optionalShape(releaseVersionShape(), {
        alsoUndefined: true,
    }),
});

/**
 * The installed versions: the one that runs, the one to roll back to, the one waiting to be
 * activated, and the one that failed.
 *
 * @category Internal
 */
export type ActiveVersions = typeof activeVersionsShape.runtimeType;

/**
 * Whether `version` should replace what's installed: it isn't the version that last failed to
 * start, and it's newer than the active version, or nothing is active yet.
 *
 * @category Main
 */
export function shouldInstallVersion({
    version,
    activeVersions,
}: Readonly<{version: ReleaseVersion; activeVersions: Readonly<ActiveVersions> | undefined}>) {
    return (
        version !== activeVersions?.rejected &&
        (!activeVersions ||
            isNewerVersion({
                version,
                than: activeVersions.active,
            }))
    );
}

function getActiveVersionsPath(config: UpdateConfig) {
    return resolve(getVersionsDir(config), 'active.json');
}

/**
 * `undefined` until a version is first activated.
 *
 * @category Main
 */
export async function readLocalVersionStatus({config}: Readonly<{config: UpdateConfig}>) {
    const contents = await readFileIfExists(getActiveVersionsPath(config));
    return contents == undefined ? undefined : parseJsonWithShape(contents, activeVersionsShape);
}

async function writeActiveVersions({
    config,
    activeVersions,
}: Readonly<{config: UpdateConfig; activeVersions: Readonly<ActiveVersions>}>) {
    await writeFileAtomically({
        path: getActiveVersionsPath(config),
        contents: `${JSON.stringify(activeVersions, undefined, 4)}\n`,
    });
}

/**
 * Downloads and installs `version` if it isn't installed yet, then makes it the active one, keeping
 * the active version it replaces as the one to roll back to. Then runs {@link removeUnusedVersions}.
 * Activating the version that is already active changes nothing.
 *
 * - Refuses a release whose manifest isn't signed with `publicKey` in {@link UpdateConfig}, and any
 *   asset whose download doesn't match the SHA-256 the manifest lists for it.
 * - An asset whose SHA-256 an installed version already has is reused, not downloaded again.
 *
 * @category Main
 */
export async function activateVersion({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    await installRelease({
        config,
        version,
        async whileInstalled() {
            const current = await readLocalVersionStatus({
                config,
            });
            if (current?.active !== version) {
                await writeActiveVersions({
                    config,
                    activeVersions: {
                        active: version,
                        previous: current?.active,
                        pending: current?.pending === version ? undefined : current?.pending,
                        rejected: current?.rejected === version ? undefined : current?.rejected,
                    },
                });
            }
        },
    });
    await removeUnusedVersions({
        config,
    });
}

/**
 * Downloads and installs `version` without activating it, so a later {@link activateVersion} of it
 * only switches to it. It's kept as `pending` until it is activated or another call replaces it,
 * and then runs {@link removeUnusedVersions}. Installing the active version changes nothing. Before
 * any version is active, nothing records it, so activating a different version first deletes it.
 *
 * Refuses a release the same way {@link activateVersion} does.
 *
 * @category Main
 */
export async function installVersion({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    await installRelease({
        config,
        version,
        async whileInstalled() {
            const current = await readLocalVersionStatus({
                config,
            });
            if (current && current.active !== version && current.pending !== version) {
                await writeActiveVersions({
                    config,
                    activeVersions: {
                        ...current,
                        pending: version,
                    },
                });
            }
        },
    });
    await removeUnusedVersions({
        config,
    });
}

/** Starts the name of each file {@link markVersionRunning} writes. */
const runningMarkerPrefix = '.running-';

/**
 * Stops {@link removeUnusedVersions}, in any process, from deleting `version` while this process is
 * alive, even once it is no longer active or previous. Replaces this process's earlier mark.
 * Returns `false`, changing nothing, when `version` isn't installed, such as when the app runs from
 * outside the versions folder.
 *
 * @category Main
 */
export async function markVersionRunning({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    if (!(await doesPathExist(getVersionsDir(config)))) {
        return false;
    }
    return await withVersionsLock({
        config,
        async callback() {
            if (
                !(await doesPathExist(
                    getVersionDir({
                        config,
                        version,
                    }),
                ))
            ) {
                return false;
            }
            await awaitedForEach(
                (await readdir(getVersionsDir(config))).filter((entry) => {
                    return entry.startsWith(`${runningMarkerPrefix}${process.pid}-`);
                }),
                async (entry) => {
                    await rm(join(getVersionsDir(config), entry), {
                        force: true,
                    });
                },
            );
            await writeFile(
                join(getVersionsDir(config), createTempName(runningMarkerPrefix)),
                version,
            );
            return true;
        },
    });
}

/**
 * Marks `version` as failing to start, so it isn't offered as an update again. Rejecting the active
 * version rolls back: the previous version becomes active. Then runs {@link removeUnusedVersions},
 * which deletes the rejected version.
 *
 * @category Main
 */
export async function rejectVersion({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    await withVersionsLock({
        config,
        async callback() {
            const current = await readLocalVersionStatus({
                config,
            });
            if (!current) {
                throw new Error(
                    `Cannot reject ${config.appName} ${version}: no version is active.`,
                );
            } else if (current.active !== version) {
                await writeActiveVersions({
                    config,
                    activeVersions: {
                        ...current,
                        previous: current.previous === version ? undefined : current.previous,
                        pending: current.pending === version ? undefined : current.pending,
                        rejected: version,
                    },
                });
            } else if (current.previous) {
                await writeActiveVersions({
                    config,
                    activeVersions: {
                        active: current.previous,
                        pending: current.pending,
                        rejected: version,
                    },
                });
            } else {
                throw new Error(
                    `Cannot reject ${config.appName} ${version}: no previous version to fall back to.`,
                );
            }
        },
    });
    await removeUnusedVersions({
        config,
    });
}

/** The digests of the stored assets that the links in `dir` point to. */
async function readLinkedDigests(dir: string) {
    const entries = await readdir(dir, {
        withFileTypes: true,
    });
    return await Promise.all(
        entries
            .filter((entry) => entry.isSymbolicLink())
            .map(async (entry) => basename(await readlink(join(dir, entry.name)))),
    );
}

/**
 * Deletes every installed version other than the active, previous, and pending ones and those that
 * {@link markVersionRunning} marked in a live process, then every stored asset that no remaining
 * version, nor an install in progress, uses. Also deletes what an install left behind when its
 * process exited mid-way, and the marks of exited processes. Does nothing before a version is first
 * activated. `activateVersion`, `installVersion`, and `rejectVersion` run this, so apps rarely need
 * to.
 *
 * @category Util
 */
export async function removeUnusedVersions({config}: Readonly<{config: UpdateConfig}>) {
    if (!(await doesPathExist(getVersionsDir(config)))) {
        return;
    }
    await withVersionsLock({
        config,
        async callback() {
            const activeVersions = await readLocalVersionStatus({
                config,
            });
            if (!activeVersions) {
                return;
            }
            const entries = await readdir(getVersionsDir(config));
            const runningVersions = await Promise.all(
                entries
                    .filter((entry) => {
                        return entry.startsWith(runningMarkerPrefix) && !isTempNameAbandoned(entry);
                    })
                    .map(async (entry) => {
                        return await readFile(join(getVersionsDir(config), entry), 'utf8');
                    }),
            );
            const keptVersions: ReadonlyArray<string | undefined> = [
                activeVersions.active,
                activeVersions.previous,
                activeVersions.pending,
                ...runningVersions,
            ];
            await awaitedForEach(
                entries.filter((entry) => {
                    return (
                        (isReleaseVersion(entry) && !keptVersions.includes(entry)) ||
                        isTempNameAbandoned(entry)
                    );
                }),
                async (entry) => {
                    await rm(join(getVersionsDir(config), entry), {
                        recursive: true,
                        force: true,
                    });
                },
            );
            const usedDigests = (
                await Promise.all(
                    entries
                        .filter((entry) => {
                            return (
                                keptVersions.includes(entry) ||
                                (entry.startsWith(installingDirPrefix) &&
                                    !isTempNameAbandoned(entry))
                            );
                        })
                        .map(async (entry) => {
                            return await readLinkedDigests(join(getVersionsDir(config), entry));
                        }),
                )
            ).flat();
            const storeDir = getStoreDir(config);
            await awaitedForEach(
                (await readdir(storeDir)).filter((entry) => {
                    return entry.startsWith('.')
                        ? isTempNameAbandoned(entry)
                        : !usedDigests.includes(entry);
                }),
                async (entry) => {
                    await rm(join(storeDir, entry), {
                        recursive: true,
                        force: true,
                    });
                },
            );
        },
    });
}
