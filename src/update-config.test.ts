import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createTestConfig} from './test-util/fake-forge.mock.js';
import {getVersionsDir} from './update-config.js';

describe(getVersionsDir.name, () => {
    it('derives the default from a sanitized app name', () => {
        const config = createTestConfig({});

        assert.strictEquals(
            getVersionsDir({
                ...config,
                appName: 'Agent Storm',
                versionsDir: undefined,
            }),
            join(homedir(), '.agent-storm', 'updates'),
        );
    });

    it('uses an explicitly configured directory', () => {
        const config = createTestConfig({});

        assert.strictEquals(getVersionsDir(config), config.versionsDir);
    });
});
