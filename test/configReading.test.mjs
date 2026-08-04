import assert, { fail } from 'assert/strict';
import { suite, before, mock, test, beforeEach, afterEach } from 'node:test';
import { cwd, safeAs, o2m, ValueError } from '../src/utils.mjs';
import { resolve, sep } from 'path';

const versionMatch = process.version.match(/^v(\d+).(\d+).(\d+)$/) ?? fail();
const vMaj = parseInt(versionMatch[1]);
const vMin = parseInt(versionMatch[2]);
if (vMaj < 26 || (vMaj === 26 && vMin < 5)) {
    throw Error('Please use version >= v26.5.0');
}
if (mock.module === undefined) {
    throw Error('Please use --experimental-test-module-mocks');
}

/**
 * @import { OptionValue } from '../src/constraintExpressions.mjs'
 * @import { Warning } from '../src/utils.mjs'
 * @import * as configReading from '../src/configReading.mjs'
 * @import nodetest from 'node:test'
 */
suite('config reading', () => {
    /** @type {nodetest.Mock<(path: string) => Promise<string>>} */
    const readFileMock = mock.fn();
    /** @type {typeof configReading.readConfig} */
    let readConfig;
    /** @type {typeof import('../src/models.mjs').readModel}*/
    /** @type {typeof import('../src/main.mjs').untilResolveAndCheck}*/
    let untilResolveAndCheck;
    before(async () => {
        const fspExports = await import('fs/promises').then(
            ({ readFile: _, ...rest }) => rest
        );
        mock.module('fs/promises', {
            exports: {
                ...fspExports,
                readFile: readFileMock,
            },
        });
        ({ readConfig } = await import('../src/configReading.mjs'));
        ({ untilResolveAndCheck } = await import('../src/main.mjs'));
    });

    /** @type {Warning[]} */
    const frozenArr = /** @type {*} */ (Object.freeze([]));

    /**
     * @param {Map<string, string>} files
     */
    function mockFS(files) {
        readFileMock.mock.mockImplementation((path) => {
            path = toAbs(path);
            if (path.startsWith(cwd + sep)) {
                path = path.slice(cwd.length + 1);
            }
            const content = files.get(path);
            if (content !== undefined) {
                return Promise.resolve(content);
            }
            console.log('Not found');
            throw new Error(`No such file '${path}'`);
        });
    }

    const baseCaseFs = o2m(
        /**@type {const}*/ ({
            file1: `\
$schema: "./scripts/meconfig/config-schema.json"
profiles:
  mixin:
    mixin: true
    options:
      P1: 1
      P2: 2
  p1-1:
    extends:
      - mixin
      - [./file2, p2-1]
    options:
      P1: 3
`,
            file2: `\
profiles:
  p2-1:
    extends:
      - [./file1, mixin]
    options:
      P1: 4
      P3: 5
`,
        })
    );
    test('basic case', async () => {
        mockFS(baseCaseFs);
        const [config, lc] = (
            await readConfig('file1', undefined, frozenArr)
        ).unwrap();
        const map = new Map(
            config.map(([profName, profOffset, profile]) => [
                profName,
                { offset: profOffset, ...profile },
            ])
        );
        const p1_1 = /**
         * @type {typeof safeAs<{ optionValues?:
         * configReading.ProfileWithOptLocs['optionValues'], mixin: boolean,
         * offset: number }>}
         */ (safeAs)(map.get('p1-1') ?? fail());
        const mixin = map.get('mixin') ?? fail();
        assert(mixin.mixin);
        assert(p1_1.optionValues);
        const { line, col } = lc.linePos(p1_1.offset);
        assert.equal(line, 8);
        assert.equal(col, 3);
        assert.equal(map.size, 2);
        assert.deepStrictEqual(
            new Map(
                [...p1_1.optionValues.entries()].map(
                    ([
                        optionName,
                        {
                            location: [filename],
                            value,
                            extendedFrom,
                        },
                    ]) => [optionName, { filename, value, extendedFrom }]
                )
            ),
            /**
             * @satisfies {Map<string, { filename: string, value: OptionValue,
             * extendedFrom: configReading.LocatedParsedOptionValue['extendedFrom'] }>}
             */ (
                new Map([
                    [
                        'P1',
                        {
                            filename: toAbs('file1'),
                            value: 3,
                            extendedFrom: undefined,
                        },
                    ],
                    [
                        'P2',
                        {
                            filename: toAbs('file1'),
                            value: 2,
                            extendedFrom: {
                                configFile: toAbs('file1'),
                                profileName: 'mixin',
                            },
                        },
                    ],
                    [
                        'P3',
                        {
                            filename: toAbs('file2'),
                            value: 5,
                            extendedFrom: {
                                configFile: toAbs('file2'),
                                profileName: 'p2-1',
                            },
                        },
                    ],
                ])
            )
        );
        assert(!p1_1.mixin);
    });

    test('recursive', async () => {
        const file1 = `\
$schema: "./scripts/meconfig/config-schema.json"
profiles:
  mixin:
    mixin: true
    extends:
      - [./file2, p2-1]
  p1-1:
    extends:
      - mixin
      - [./file2, p2-1]
`;
        const file2 = `\
profiles:
  p2-1:
    extends:
      - [./file1, mixin]
    options:
      O1:
`;
        mockFS(o2m({ file1, file2 }));
        const res = await readConfig('file1', ['p1-1'], frozenArr);
        assert(res.err);
        assert(res.val.value === 'recursive-profile');
        const res2 = await readConfig('file1', undefined, frozenArr);
        assert(res2.err);
        assert(res.val.value === 'recursive-profile');
    });
    test('specifying profile restriction', async () => {
        const file1 = `\
$schema: "./scripts/meconfig/config-schema.json"
profiles:
  mixin:
    mixin: true
    extends:
      - [./file2, p2-1]
  p1-1:
    extends:
      - mixin
`;
        const file2 = `\
profiles:
  p2-1:
    options:
      O1:
`;
        mockFS(o2m({ file1, file2 }));
        {
            const res = (
                await readConfig('file1', ['p1-1', 'mixin'], frozenArr)
            ).unwrap()[0];
            const p1_1 = (res.find(([name]) => name === 'p1-1') ?? fail())[2];
            assert(!p1_1.mixin && 'optionValues' in p1_1);
            assert.equal(p1_1.optionValues.get('O1')?.value, null);
            const mixin = (res.find(([name]) => name === 'mixin') ?? fail())[2];
            assert(mixin.mixin && 'optionValues' in mixin);
            assert.equal(mixin.optionValues.get('O1')?.value, null);
        }
        {
            const res = (
                await readConfig('file1', undefined, frozenArr)
            ).unwrap()[0];
            const p1_1 = (res.find(([name]) => name === 'p1-1') ?? fail())[2];
            assert(!p1_1.mixin && 'optionValues' in p1_1);
            assert.equal(p1_1.optionValues.get('O1')?.value, null);
        }
    });
    test('specifying inexistent profiles', async () => {
        mockFS(baseCaseFs);
        const res = await readConfig('file1', ['p2-1', 'mixin'], frozenArr);
        assert(res.err);
        assert(res.val.value === 'invalid-profile-request');
    });

    suite('resolving and checking', () => {
        const modelStr = `\
options:
  P1:
    type: number
    optional: true
  P2:
    default: 1
  P3:
    default: 1
    require: ~ == 1 && P1 == P1
profiles:
  p1:
  p2:
    require: ~ => p1
targets: {}
`;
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
            const mixin = (resolved.find(([name]) => name === 'mixin') ??
                fail())[2].optionValues;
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
            assert.equal(err.value, 'incompType');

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
            assert.equal(err2.value, 'incompType');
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
                    resolved.val instanceof Error
                        ? resolved.val
                        : resolved.val[0];
                assert(err instanceof ValueError);
                assert.equal(err.value, 'unfulfilledConstraint');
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
                    resolved.val instanceof Error
                        ? resolved.val
                        : resolved.val[0];
                assert(err instanceof ValueError);
                assert.equal(err.value, 'unfulfilledConstraint', err);
            }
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
            assert.equal(err.value, 'brokenConstraint');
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
            assert.equal(err.value, 'unfulfilledProfileConstraint');
        });
    });
});

/**
 * @param {string} p
 * @returns {string}
 */
function toAbs(p) {
    return resolve(cwd, p);
}
