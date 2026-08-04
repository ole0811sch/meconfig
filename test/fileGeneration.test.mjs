import { test, suite, mock, before, beforeEach, afterEach } from 'node:test';
import { createFileContents } from '../src/fileGeneration.mjs';
import { untilFileGeneration, untilPreFileGeneration } from '../src/main.mjs';
import assert, { fail } from 'assert/strict';
import { ValueError } from '../src/utils.mjs';

/** @import { Warning } from '../src/utils.mjs' */

/**
 * @template M
 * @typedef {M extends Map<infer K, infer V> ? Record<K & (string | number),
 * M2R<V>> : M} M2R
 */
/**
 * @template {string} K
 * @template V
 * @param {Map<K, V>} map
 * @returns {M2R<Map<K, V>>}
 */
function mapDeepSubscriptProxy(map) {
    return /** @type {*}*/ (
        new Proxy(map, {
            get: (target, p, receiver) => {
                if (typeof p === 'symbol') {
                    return undefined;
                }
                const val = target.get(/** @type {K} */ (p));
                if (val instanceof Map) {
                    return mapDeepSubscriptProxy(val);
                } else {
                    return val;
                }
            },
        })
    );
}

suite('file generation', () => {
    /** @type {Warning[]} */
    const warnings = [];
    beforeEach(() => {
        warnings.splice(0);
    });
    afterEach(() => {
        assert.equal(warnings.length, 0, warnings[0]?.upgrade());
    });
    const options = {
        modelPath: '<data>',
        modelContent: JSON.stringify({
            options: {
                O1: {
                    default: 1,
                    targets: ['t1', 't2'],
                },
                O2: {
                    default: 1,
                    targets: ['t3'],
                },
                O3: {
                    default: 1,
                },
                O4: {
                    default: 1,
                    pgType: 'text',
                },
            },
            profiles: {
                p1: {},
                p2: {
                    restrictTargetsTo: ['t1'],
                },
            },
            targets: {
                t1: {
                    kind: 'dotenv',
                    isDefault: true,
                },
                t2: {
                    kind: 'compose-dotenv',
                },
                t3: {
                    kind: 'dotenv',
                },
                t4: {
                    kind: 'postgres',
                },
            },
        }),
        configPath: '<data>',
        configContent: JSON.stringify({
            profiles: {
                p1: {},
                p2: {
                    options: {
                        O1: 2,
                    },
                },
                mixin: { mixin: true },
            },
        }),
    };
    test('pre file generation', async () => {
        const { preFilesMap } = (
            await untilPreFileGeneration({ ...options }, warnings)
        ).unwrap();
        const pre = mapDeepSubscriptProxy(preFilesMap);
        assert.equal(pre.p1.t1.O1.value, 1);
        assert.equal(pre.p1.t1.O2, undefined);
        assert.equal(pre.p1.t1.O3.value, 1);
        assert.equal(pre.p1.t1.O4.value, 1);

        assert.equal(pre.p1.t2.O1.value, 1);
        assert.equal(pre.p1.t2.O2, undefined);
        assert.equal(pre.p1.t2.O3, undefined);
        assert.equal(pre.p1.t2.O4, undefined);

        assert.equal(pre.p1.t3.O1, undefined);
        assert.equal(pre.p1.t3.O2.value, 1);
        assert.equal(pre.p1.t3.O3, undefined);
        assert.equal(pre.p1.t3.O4, undefined);

        assert.equal(pre.p1.t4.O1, undefined);
        assert.equal(pre.p1.t4.O2, undefined);
        assert.equal(pre.p1.t4.O3, undefined);
        assert.equal(pre.p1.t4.O4.value, 1);

        assert.equal(pre.p2.t1.O1.value, 2);
        assert.equal(pre.p2.t1.O2, undefined);
        assert.equal(pre.p2.t1.O3.value, 1);
        assert.equal(pre.p2.t1.O4.value, 1);

        assert.equal(pre.p2.t2, undefined);

        assert.equal(pre.p2.t3, undefined);

        assert.equal(pre.p2.t4, undefined);

        assert.equal(pre.mixin, undefined);
    });

    test('pre file generation with `--profile mixin`', async () => {
        const { preFilesMap } = (
            await untilPreFileGeneration(
                { ...options, profiles: ['mixin'] },
                warnings
            )
        ).unwrap();
        const pre = mapDeepSubscriptProxy(preFilesMap);

        assert.equal(pre.p1, undefined);

        assert.equal(pre.p2, undefined);

        assert.equal(pre.mixin.t1.O1.value, 1);
        assert.equal(pre.mixin.t1.O2, undefined);
        assert.equal(pre.mixin.t1.O3.value, 1);
        assert.equal(pre.mixin.t1.O4.value, 1);

        assert.equal(pre.mixin.t2.O1.value, 1);
        assert.equal(pre.mixin.t2.O2, undefined);
        assert.equal(pre.mixin.t2.O3, undefined);
        assert.equal(pre.mixin.t2.O4, undefined);

        assert.equal(pre.mixin.t3.O1, undefined);
        assert.equal(pre.mixin.t3.O2.value, 1);
        assert.equal(pre.mixin.t3.O3, undefined);
        assert.equal(pre.mixin.t3.O4, undefined);

        assert.equal(pre.mixin.t4.O1, undefined);
        assert.equal(pre.mixin.t4.O2, undefined);
        assert.equal(pre.mixin.t4.O3, undefined);
        assert.equal(pre.mixin.t4.O4.value, 1);
    });

    test('pre file generation with `--profile p2`', async () => {
        const { preFilesMap } = (
            await untilPreFileGeneration(
                { ...options, profiles: ['p2'] },
                warnings
            )
        ).unwrap();
        const pre = mapDeepSubscriptProxy(preFilesMap);

        assert.equal(pre.p1, undefined);

        assert.equal(pre.p2.t1.O1.value, 2);
        assert.equal(pre.p2.t1.O2, undefined);
        assert.equal(pre.p2.t1.O3.value, 1);
        assert.equal(pre.p2.t1.O4.value, 1);

        assert.equal(pre.mixin, undefined);
    });

    test('file generation: dotenv error', async () => {
        const filesRes = await untilFileGeneration(
            {
                modelPath: '<data>',
                modelContent: JSON.stringify({
                    options: {
                        O1: {
                            type: 'string',
                            target: 't1',
                        },
                    },
                    profiles: {
                        p1: {},
                    },
                    targets: { t1: { kind: 'dotenv' } },
                }),
                configPath: '<data>',
                configContent: JSON.stringify({
                    profiles: {
                        p1: {
                            options: {
                                O1: '"\'`#',
                            },
                        },
                    },
                }),
            },
            warnings
        );
        assert(filesRes.err);
        assert(filesRes.val[0] instanceof ValueError);
        assert.equal(filesRes.val[0].value, 'dotenv-escaping');
    });
});
