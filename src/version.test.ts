import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {isNewerVersion, isReleaseVersion, toReleaseVersion} from './version.js';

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
