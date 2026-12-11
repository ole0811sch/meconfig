import assert, { fail } from 'assert/strict';
import { suite, test, beforeEach, afterEach } from 'node:test';
import { ValueError } from '../src/utils.mjs';
import { untilResolveAndCheck } from '../src/main.mjs';
import {
    ResolverErrorBrokenConstraint,
    ResolverErrorIncompType,
    ResolverErrorMissing,
    ResolverErrorUnfulfilledConstraint,
} from '../src/resolveAndCheck.mjs';

assert(assert.partialDeepStrictEqual);

/**
 * @import { Warning } from '../src/utils.mjs'
 */

suite('resolving and checking', () => {
    /** @param {boolean} withP4 */
    const modelStrTempl = (withP4) => `\
options:
  P1:
    type: number
    optional: true
  P2:
    default: 1
  P3:
    default: 1
    require: ~ == 1 && P1 == P1
${
    withP4
        ? `\
  P4:
    type: string`
        : ''
}
profiles:
  p1:
  p2:
    require: ~ => p1
targets: {}
`;
    const modelStr = modelStrTempl(false);
    const modelStrWP4 = modelStrTempl(true);
    /** @type {Warning[]} */
    const warnings = [];
    beforeEach(() => {
        warnings.splice(0);
    });
    afterEach(() => {
        for (const warning of warnings) {
            // eslint-disable-next-line @typescript-eslint/only-throw-error
            throw warning;
        }
    });
    test('sets default and undefined for optionals', async () => {
        const resolved = (
            await untilResolveAndCheck(
                {
                    configPath: '<data>',
                    configContent: JSON.stringify({
                        profiles: {
                            mixin: {
                                mixin: true,
                                options: {},
                            },
                            p1: {
                                options: {},
                            },
                        },
                    }),
                    modelPath: '<data>',
                    modelContent: modelStr,
                    profiles: ['mixin', 'p1'],
                },
                warnings
            )
        ).unwrap().profiles;
        const mixin = (resolved.find(([name]) => name === 'mixin') ?? fail())[2]
            .optionValues;
        const p1 = (resolved.find(([name]) => name === 'p1') ?? fail())[2]
            .optionValues;
        const expected = new Map([
            ['P1', { value: undefined }],
            ['P2', { value: 1 }],
            ['P3', { value: 1 }],
        ]);
        assert.partialDeepStrictEqual(mixin, expected);
        assert.partialDeepStrictEqual(p1, expected);
    });

    test('Checks types', async () => {
        const resolved = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: JSON.stringify({
                    profiles: {
                        mixin: {
                            mixin: true,
                            options: {
                                P1: '',
                            },
                        },
                        p1: {
                            options: {},
                        },
                    },
                }),
                modelPath: '<data>',
                modelContent: modelStr,
            },
            warnings
        );
        assert(resolved.err);
        const err =
            resolved.val instanceof Error ? resolved.val : resolved.val[0];
        assert(err instanceof ValueError);
        assert.equal(err.value, ResolverErrorIncompType);

        const resolved2 = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: JSON.stringify({
                    profiles: {
                        mixin: {
                            mixin: true,
                            options: {},
                        },
                        p1: {
                            options: {
                                P1: '',
                            },
                        },
                    },
                }),
                modelPath: '<data>',
                modelContent: modelStr,
            },
            warnings
        );
        assert(resolved2.err);
        const err2 =
            resolved.val instanceof Error ? resolved.val : resolved.val[0];
        assert(err2 instanceof ValueError);
        assert.equal(err2.value, ResolverErrorIncompType);
    });

    test("Failing constraints don't lead to error in mixin", async () => {
        const resolved = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: JSON.stringify({
                    profiles: {
                        mixin: {
                            mixin: true,
                            options: {
                                P3: 2,
                            },
                        },
                        p1: {},
                    },
                }),
                modelPath: '<data>',
                modelContent: modelStr,
                profiles: undefined,
            },
            warnings
        );
        assert(resolved.ok);
    });

    test('Failing constraints lead to error if not in mixin', async () => {
        {
            const resolved = await untilResolveAndCheck(
                {
                    configPath: '<data>',
                    configContent: JSON.stringify({
                        profiles: {
                            mixin: {
                                mixin: true,
                                options: {
                                    P3: 2,
                                },
                            },
                            p1: {},
                        },
                    }),
                    modelPath: '<data>',
                    modelContent: modelStr,
                    profiles: ['mixin'],
                },
                warnings
            );
            assert(resolved.err);
            const err =
                resolved.val instanceof Error ? resolved.val : resolved.val[0];
            assert(err instanceof ValueError);
            assert.equal(err.value, ResolverErrorUnfulfilledConstraint);
        }

        {
            const resolved = await untilResolveAndCheck(
                {
                    configPath: '<data>',
                    configContent: JSON.stringify({
                        profiles: {
                            mixin: {
                                mixin: true,
                                options: {},
                            },
                            p1: {
                                options: {
                                    P3: 2,
                                },
                            },
                        },
                    }),
                    modelPath: '<data>',
                    modelContent: modelStr,
                    profiles: undefined,
                },
                warnings
            );
            assert(resolved.err);
            const err =
                resolved.val instanceof Error ? resolved.val : resolved.val[0];
            assert(err instanceof ValueError);
            assert.equal(err.value, ResolverErrorUnfulfilledConstraint);
        }
    });

    test("Missing options don't lead to error in true mixin", async () => {
        const resolved = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: JSON.stringify({
                    profiles: {
                        mixin: {
                            mixin: true,
                            options: { P3: 2 },
                        },
                        p1: { options: { P4: '' } },
                    },
                }),
                modelPath: '<data>',
                modelContent: modelStrWP4,
                profiles: undefined,
            },
            warnings
        );
        assert(resolved.ok);
    });

    test('Missing options do lead to error in non-mixin', async () => {
        const resolved = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: JSON.stringify({
                    profiles: {
                        p1: {},
                    },
                }),
                modelPath: '<data>',
                modelContent: modelStrWP4,
                profiles: undefined,
            },
            warnings
        );
        assert(resolved.err);
        const err =
            resolved.val instanceof Error ? resolved.val : resolved.val[0];
        assert(err instanceof ValueError);
        assert.equal(err.value, ResolverErrorMissing);
    });

    test('Missing options do lead to error in non-true mixin', async () => {
        const resolved = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: JSON.stringify({
                    profiles: {
                        mixin: {},
                    },
                }),
                modelPath: '<data>',
                modelContent: modelStrWP4,
                profiles: ['mixin'],
            },
            warnings
        );
        assert(resolved.err);
        const err =
            resolved.val instanceof Error ? resolved.val : resolved.val[0];
        assert(err instanceof ValueError);
        assert.equal(err.value, ResolverErrorMissing);
    });

    test('Broken constraints are reported', async () => {
        const resolved = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: JSON.stringify({
                    profiles: {
                        mixin: {
                            mixin: true,
                            options: {},
                        },
                    },
                }),
                modelPath: '<data>',
                modelContent: JSON.stringify({
                    options: {
                        P3: {
                            default: 1,
                            require: 'P1 == P1',
                        },
                    },
                    profiles: {},
                    targets: {},
                }),
                profiles: ['mixin'],
            },
            warnings
        );
        assert(resolved.err);
        const err =
            resolved.val instanceof Error ? resolved.val : resolved.val[0];
        assert(err instanceof ValueError);
        assert.equal(err.value, ResolverErrorBrokenConstraint);
    });

    test('Broken profile constraints are reported', async () => {
        const resolved = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: '{ "profiles": {} }',
                modelPath: '<data>',
                modelContent: JSON.stringify({
                    options: {},
                    profiles: {
                        p1: {
                            require: 'p2',
                        },
                    },
                    targets: {},
                }),
            },
            warnings
        );
        assert(resolved.err);
        const err =
            resolved.val instanceof Error ? resolved.val : resolved.val[0];
        assert(err instanceof ValueError);
        assert.equal(err.value, 'brokenProfileConstraint');
    });

    test('Unfulfilled profile constraints are reported', async () => {
        const resolved = await untilResolveAndCheck(
            {
                configPath: '<data>',
                configContent: '{ "profiles": {} }',
                modelPath: '<data>',
                modelContent: JSON.stringify({
                    options: {},
                    profiles: {
                        p1: {
                            require: 'false',
                        },
                    },
                    targets: {},
                }),
            },
            warnings
        );
        assert(resolved.err);
        const err =
            resolved.val instanceof Error ? resolved.val : resolved.val[0];
        assert(err instanceof ValueError);
        assert.equal(err.value, 'unfulfilledProfileConstraint', err);
    });
});
