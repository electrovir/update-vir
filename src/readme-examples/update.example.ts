import {ForgeType} from 'forge-adapter';
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {
    activateVersion,
    fetchLatestPublishedVersion,
    getVersionDir,
    readLocalVersionStatus,
    rejectVersion,
    shouldInstallVersion,
    type UpdateConfig,
} from '../index.js';

const config: UpdateConfig = {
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
};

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
    try {
        await promisify(execFile)(process.execPath, [
            join(
                getVersionDir({
                    config,
                    version: versionToRun,
                }),
                'server',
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
