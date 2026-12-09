import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';

describe('index', () => {
    it('imports', async () => {
        assert.isFunction((await import('./index.js')).activateVersion);
    });
});
