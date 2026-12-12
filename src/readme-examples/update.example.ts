import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {
    activateVersion,
    fetchLatestPublishedVersion,
    ForgeType,
    getAssetDir,
    markVersionRunning,
    readLocalVersionStatus,
    rejectVersion,
    shouldInstallVersion,
    type UpdateConfig,
} from '../index.js';

const config = {
    appName: 'My App',
    forge: {
        forgeType: ForgeType.Github,
        owner: 'my-github-user',
        name: 'my-app',
    },
    publicKey: 'paste the key that `npx update-vir init` printed',
    /** Each key is a folder in the installed version, each value the release asset unpacked into it. */
    assets: {
        server: 'server.tgz',
        converter: `converter-${process.platform}-${process.arch}.tgz`,
    },
} satisfies UpdateConfig;

const latestVersion = await fetchLatestPublishedVersion({
    config,
});
const activeVersions = await readLocalVersionStatus({
    config,
});

if (
    shouldInstallVersion({
        version: latestVersion,
        activeVersions,
    })
) {
    await activateVersion({
        config,
        version: latestVersion,
    });
}

const versionToRun = (
    await readLocalVersionStatus({
        config,
    })
)?.active;

if (versionToRun) {
    /** Keeps the version from being deleted while it runs, even if another process updates. */
    await markVersionRunning({
        config,
        version: versionToRun,
    });
    try {
        await promisify(execFile)(process.execPath, [
            join(
                getAssetDir({
                    config,
                    version: versionToRun,
                    folder: 'server',
                }),
                'index.js',
            ),
        ]);
    } catch {
        /** It crashed, so roll back to the version it replaced. */
        await rejectVersion({
            config,
            version: versionToRun,
        });
    }
}
