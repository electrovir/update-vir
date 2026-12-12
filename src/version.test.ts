import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {join} from 'node:path';
import {createTestConfig} from './test-util/fake-forge.mock.js';
import {type UpdateConfig} from './update-config.js';
import {getAssetDir, isNewerVersion, isReleaseVersion, toReleaseVersion} from './version.js';

describe(getAssetDir.name, () => {
    it("is the asset's folder inside the version's folder", () => {
        const config = createTestConfig({});

        assert.strictEquals(
            getAssetDir({
                config,
                version: toReleaseVersion('v1.0.0'),
                folder: 'server',
            }),
            join(config.versionsDir, 'v1.0.0', 'server'),
        );
    });
    it('throws for a folder that is not in assets, even one every object inherits', () => {
        const config: UpdateConfig = createTestConfig({});

        assert.throws(
            () => {
                getAssetDir({
                    config,
                    version: toReleaseVersion('v1.0.0'),
                    folder: 'toString',
                });
            },
            {
                matchMessage: 'Test App has no "toString" asset folder.',
            },
        );
    });
});

describe(isNewerVersion.name, () => {
    it('compares each number, not the text', () => {
        assert.isTrue(
            isNewerVersion({
                version: toReleaseVersion('v1.10.0'),
                than: toReleaseVersion('v1.9.0'),
            }),
        );
    });
    it('orders a prerelease before its release', () => {
        assert.isTrue(
            isNewerVersion({
                version: toReleaseVersion('v2.0.0'),
                than: toReleaseVersion('v2.0.0-beta.1'),
            }),
        );
    });
    it('is false for the same version', () => {
        assert.isFalse(
            isNewerVersion({
                version: toReleaseVersion('v1.2.3'),
                than: toReleaseVersion('v1.2.3'),
            }),
        );
    });
});

describe(toReleaseVersion.name, () => {
    it('throws for a version that is not a release tag', () => {
        assert.throws(
            () => {
                toReleaseVersion('1.2.3');
            },
            {
                matchMessage: '"1.2.3" is not a release version',
            },
        );
    });
});

describe(isReleaseVersion.name, () => {
    it('accepts a prerelease tag', () => {
        assert.isTrue(isReleaseVersion('v2.0.0-beta.1'));
    });
    it('refuses anything that could be a path', () => {
        assert.isFalse(isReleaseVersion('v1.2.3/..'));
    });
    it('refuses what semver would clean up', () => {
        assert.isFalse(isReleaseVersion('1.2.3'));
        assert.isFalse(isReleaseVersion(' v1.2.3'));
    });
});
