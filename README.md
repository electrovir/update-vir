# update-vir

Installs and updates an app from its signed GitHub, GitLab, Gitea, or Forgejo releases, with rollback.

## Install

```sh
npm i update-vir
```

## Set up signing

A release only installs if it carries an `update-vir-manifest.json` signed with the app's key.

1. Once, in the app's repo, run `npx update-vir init`. It stores a new private key as the `UPDATE_VIR_PRIVATE_KEY` CI secret and prints the public key for your config.
2. In the release workflow, with that secret in the environment, sign the assets and upload the manifest it writes beside them. On GitHub, `init` stores the key in the `update-vir-release` environment, which only `v*` tags can deploy to, so the signing job needs `environment: update-vir-release`.

```sh
npx update-vir sign "$TAG" release-assets/*.tgz
```

On GitLab, make the release tags protected tags, or the pipeline can't read the key.

Run `npx update-vir --help` for flags.

## Usage

<!-- example-link: src/readme-examples/update.example.ts -->

```TypeScript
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
} from 'update-vir';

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
```
