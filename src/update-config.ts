import {assertWrap} from '@augment-vir/assert';
import {
    type AnyByteSize,
    type MaybePromise,
    type PartialWithUndefined,
    sanitizeFileName,
} from '@augment-vir/common';
import {type AnyDuration} from 'date-vir';
import {type ForgeType} from 'forge-adapter';
import {homedir} from 'node:os';
import {resolve} from 'node:path';

export {ForgeType} from 'forge-adapter';

/**
 * Everything `update-vir` needs to know about one app. The functions that fetch, install, and
 * activate versions take it as `config`.
 *
 * @category Main
 */
export type UpdateConfig = Readonly<{
    /** Names the app in error messages, such as `Cannot activate My App v1.2.3`. */
    appName: string;
    /** The repo whose releases are installed. */
    forge: Readonly<
        {
            forgeType: ForgeType;
            /** For GitLab subgroups, every group joined by `/`, such as `group/subgroup`. */
            owner: string;
            name: string;
        } & PartialWithUndefined<{
            /**
             * The forge's root URL, for a self-hosted server, such as `https://git.example.com` or
             * `http://localhost:3000/git`. Plain `http` is refused unless it's to this machine.
             *
             * @default The forge type's public instance, such as `https://github.com`.
             */
            serverUrl: string;
        }>
    >;
    /**
     * The ML-DSA-65 public key that every release's manifest must be signed with, as printed by
     * `update-vir init`.
     */
    publicKey: string;
    /**
     * The release assets this machine needs, keyed by the folder each is unpacked into inside a
     * version's folder. Each asset is a gzipped tarball. Pick per-platform assets before passing
     * this in.
     *
     * @example
     *
     * ```ts
     * {
     *     server: 'server.tgz',
     *     fonts: 'fonts.tgz',
     *     x2t: `x2t-${process.platform}-${process.arch}.tgz`,
     * }
     * ```
     */
    assets: Readonly<Record<string, string>>;
}> &
    PartialWithUndefined<{
        /**
         * Holds each installed version in a folder named for its tag, `active.json`, and the
         * `.store` folder that versions share unpacked assets from. Defaults to
         * `~/.<sanitized-app-name>/updates`, such as `~/.agent-storm/updates` for `Agent Storm`.
         */
        versionsDir: string;
        /**
         * Runs once on each newly unpacked asset, inside `dir`, before any version uses it. An
         * asset reused from an earlier version is not passed through this again. Assets are stored
         * by SHA-256, so when two folders' assets have the same contents, only the first folder's
         * call runs and both share its result. A throw fails the install.
         */
        afterUnpack: (
            params: Readonly<{
                /** The asset's key in `assets`, such as `server`. */
                folder: string;
                /** The absolute path the asset was unpacked into, before it moves into the store. */
                dir: string;
            }>,
        ) => MaybePromise<void>;
        /**
         * How long one asset's download may take, from request to last byte.
         *
         * @default {minutes: 10}
         */
        downloadTimeout: AnyDuration;
        /**
         * The most one asset's download may be. A larger download fails the install, so a
         * compromised download host can't fill the disk.
         *
         * @default {gigabytes: 2}
         */
        maxDownloadSize: AnyByteSize;
    }>;

/**
 * Resolves the configured versions directory or derives it from the sanitized app name.
 *
 * @category Internal
 */
export function getVersionsDir(config: UpdateConfig) {
    return (
        config.versionsDir ||
        resolve(
            homedir(),
            `.${assertWrap
                .isDefined(
                    sanitizeFileName(config.appName),
                    `Cannot derive a versions directory from app name "${config.appName}". Set versionsDir explicitly.`,
                )
                .replaceAll('_', '-')}`,
            'updates',
        )
    );
}
