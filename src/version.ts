import {check} from '@augment-vir/assert';
import {type Branded} from '@augment-vir/common';
import {resolve} from 'node:path';
import {createCustomShape} from 'object-shape-tester';
import {gt, valid} from 'semver';
import {getVersionsDir, type UpdateConfig} from './update-config.js';

/**
 * A release tag: `v` and a semver version, such as `v1.10.1` or `v2.0.0-beta.1`. Get one from
 * {@link toReleaseVersion} or `fetchLatestPublishedVersion`.
 *
 * @category Main
 */
export type ReleaseVersion = Branded<string, 'release-version'>;

/**
 * Whether `version` names a release, such as `v1.10.1` or `v2.0.0-beta.1`.
 *
 * @category Util
 */
export function isReleaseVersion(version: string): version is ReleaseVersion {
    /**
     * Release tags double as folder names. A strict semver version has no `/` and no `..`, but
     * `valid` alone also accepts surrounding spaces or a missing `v`, and drops build metadata.
     */
    return version.startsWith('v') && valid(version.slice(1)) === version.slice(1);
}

/**
 * `version` as a {@link ReleaseVersion}. Throws when it is not a release tag, such as `v1.10.1`.
 *
 * @category Main
 */
export function toReleaseVersion(version: string) {
    if (!isReleaseVersion(version)) {
        throw new Error(`"${version}" is not a release version, such as "v1.10.1".`);
    }
    return version;
}

/**
 * Matches a {@link ReleaseVersion}.
 *
 * @category Internal
 */
export const releaseVersionShape = createCustomShape({
    default: toReleaseVersion('v0.0.0'),
    name: 'ReleaseVersion',
    checkValue(value): value is ReleaseVersion {
        return check.isString(value) && isReleaseVersion(value);
    },
});

/**
 * Compares release versions by semver precedence, so `v1.10.0` is newer than `v1.9.0` and `v2.0.0`
 * is newer than `v2.0.0-beta.1`.
 *
 * @category Util
 */
export function isNewerVersion({
    version,
    than,
}: Readonly<{version: ReleaseVersion; than: ReleaseVersion}>) {
    return gt(version, than);
}

/**
 * Where `version` is installed. The folder only exists once the version is installed.
 *
 * @category Main
 */
export function getVersionDir({
    config,
    version,
}: Readonly<{config: UpdateConfig; version: ReleaseVersion}>) {
    /** The type alone doesn't stop a cast or a JavaScript caller from naming a folder outside. */
    return resolve(getVersionsDir(config), toReleaseVersion(version));
}

/**
 * Where the asset unpacked into `folder`, a key of `assets` in {@link UpdateConfig}, is inside
 * `version`'s folder. Throws for a `folder` that isn't in `assets`. The folder only exists once the
 * version is installed.
 *
 * @category Main
 */
export function getAssetDir<const Config extends UpdateConfig>({
    config,
    version,
    folder,
}: Readonly<{config: Config; version: ReleaseVersion; folder: keyof Config['assets'] & string}>) {
    if (!Object.hasOwn(config.assets, folder)) {
        throw new Error(`${config.appName} has no "${folder}" asset folder.`);
    }
    return resolve(
        getVersionDir({
            config,
            version,
        }),
        folder,
    );
}
