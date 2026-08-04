import { suite, test, beforeEach, afterEach } from 'node:test';
import { readModel, Option } from '../src//models.mjs';
import assert, { fail } from 'assert/strict';
import { NodeLit, NodeNeq, NodeThis } from '../src/constraintExpressions.mjs';
import { arrayUnwrap, o2m, ValueError, Warning } from '../src/utils.mjs';

assert(assert.partialDeepStrictEqual, 'Use node >= v22.13.0');

suite('read model', () => {
    /** @type {Warning[]} */
    const warnings = [];
    beforeEach(() => {
        warnings.splice(0);
    });
    afterEach(() => {
        for (const warning of warnings) {
            throw warning;
        }
    });

    test('basic case', async () => {
        const modelStr = `\
$schema: "./scripts/meconfig/config-model-schema.json"
options:
  P1:
    type: number
    targets: [compose, api]
    description: DDD
    optional: true
  P2:
    default: 1
    target: compose
  P3:
    type: ['null', string]
    require: ~ != ""
    optional: false
  P4:
    default:
      fatal: 1
      error: 1
      warn: 0.8
  P5:
    pgType: text
    type: string
  P6:
    pgType: text
    type: string
    targets: [compose, pg]
profiles:
  p1:
    require: ~ => p2
  p2:
    restrictTargetsTo: [api]
  p3:
targets:
  api:
    kind: dotenv
    isDefault: true
  compose:
    kind: compose-dotenv
    isDefault: true
  api-secrets:
    kind: compose-dotenv
  pg:
    kind: postgres
`;
        const { model, lineCounter } = (
            await readModel('<data>', modelStr)
        )[0].unwrap();
        const P3 = model.options.get('P3');
        assert(P3?.requireNode?.range);
        const { line, col } = lineCounter.linePos(P3.requireNode.range[0]);
        assert.equal(line, 13);
        assert.equal(col, 14);
        assert(
            P3.requirement?.stringify() ===
                new NodeNeq(new NodeThis(0), new NodeLit('', 0), 0).stringify()
        );
        const targets = /**@type {const}*/ ({
            api: { kind: 'dotenv', isDefault: true, name: 'api' },
            compose: {
                kind: 'compose-dotenv',
                isDefault: true,
                name: 'compose',
            },
            'api-secrets': {
                kind: 'compose-dotenv',
                name: 'api-secrets',
                isDefault: false,
            },
            pg: { kind: 'postgres', name: 'pg', isDefault: false },
        });

        const expectedOptions = new Map(
            /** @type {[string, Option][]} */ ([
                [
                    'P1',
                    new Option({
                        types: ['number'],
                        targets: [targets.api, targets.compose],
                        description: 'DDD',
                        optional: true,
                    }),
                ],
                [
                    'P2',
                    new Option({
                        types: ['integer'],
                        dfault: 1,
                        targets: [targets.compose],
                    }),
                ],
                [
                    'P3',
                    new Option({
                        types: ['null', 'string'],
                        targets: [targets.api, targets.compose],
                        requirement: P3.requirement,
                        reqLc: P3.reqLc ?? fail(),
                        requireNode: P3.requireNode,
                    }),
                ],
                [
                    'P4',
                    new Option({
                        types: ['object'],
                        targets: [targets.api, targets.compose],
                        dfault: { fatal: 1, error: 1, warn: 0.8 },
                    }),
                ],
                [
                    'P5',
                    new Option({
                        types: ['string'],
                        targets: [targets.api, targets.compose, targets.pg],
                        pgType: 'text',
                    }),
                ],
                [
                    'P6',
                    new Option({
                        types: ['string'],
                        targets: [targets.compose, targets.pg],
                        pgType: 'text',
                    }),
                ],
            ])
        );
        for (const options of [model.options, expectedOptions]) {
            for (const val of options.values()) {
                val.targets.sort((a, b) => (a.name < b.name ? -1 : 1));
                val.types.sort();
            }
        }
        assert.partialDeepStrictEqual(model.options, expectedOptions);
        assert.deepStrictEqual(model.targets, new Map(Object.entries(targets)));

        const p1 = model.profiles.get('p1') ?? fail();
        const p2 = model.profiles.get('p2') ?? fail();
        const p3 = model.profiles.get('p3') ?? fail();
        assert.equal(p1.requirement?.expression.typ, 'Impl');
        assert(p1.restrictTargetsTo === undefined);
        assert.equal(p2.requirement, undefined);
        assert.deepStrictEqual(p2.restrictTargetsTo, [targets.api]);
        assert.equal(p3.requirement, undefined);
        assert.equal(p3.restrictTargetsTo, undefined);
    });

    test('if target, pgType <=> pg in target', async () => {
        const modelStr = `\
options:
  P1:
    targets: [pg]
    type: string
targets:
  api:
    kind: postgres

`;
        assert.partialDeepStrictEqual(
            (await readModel('<data>', modelStr))[0],
            {
                err: true,
            }
        );
        const modelStr2 = `\
options:
  P1:
    targets: [api]
    type: string
    pgType: text
targets:
  api:
    kind: dotenv
`;
        assert.partialDeepStrictEqual(
            (await readModel('<data>', modelStr2))[0],
            {
                err: true,
            }
        );
    });
    test('invalid default type', async () => {
        const modelStr = `\
options:
  P1:
    type: string
    default: 1
targets: {}
`;
        assert.partialDeepStrictEqual(
            (await readModel('<data>', modelStr))[0],
            {
                err: true,
            }
        );
    });
    test('no non-integer number default without type', async () => {
        const modelStr = `\
options:
  P1:
    default: 0.5
targets: {}
`;
        assert.partialDeepStrictEqual(
            (await readModel('<data>', modelStr))[0],
            {
                err: true,
            }
        );
    });
    test('invalid require expressions in option', async () => {
        const modelStr = `\
options:
  P1:
    type: string
    require: &&
targets: {}
`;
        assert.partialDeepStrictEqual(
            (await readModel('<data>', modelStr))[0],
            {
                err: true,
            }
        );
    });
    test('invalid require expressions in profile', async () => {
        const modelStr = `\
options: {}
profiles:
  P1:
    type: string
    require: &&
targets: {}
`;
        assert.partialDeepStrictEqual(
            (await readModel('<data>', modelStr))[0],
            {
                err: true,
            }
        );
    });

    test('invalid target in option', async () => {
        const modelStr = `\
options:
  O1:
    type: number
    targets: [api, nonex]
profiles: {}
targets:
  api:
    kind: dotenv
`;
        const modelRes = (await readModel('<data>', modelStr))[0];
        assert(modelRes.err);
        const error = arrayUnwrap(modelRes.val);
        assert(error instanceof ValueError, error);
        assert.equal(error.value, 'option-invalid-target');
    });

    test('invalid target in profile', async () => {
        const modelStr = `\
options: {}
profiles:
  P1:
    restrictTargetsTo: [nonex]
targets:
  api:
    kind: dotenv
`;
        const modelRes = (await readModel('<data>', modelStr))[0];
        assert(modelRes.err);
        const error = arrayUnwrap(modelRes.val);
        assert(error instanceof ValueError);
        assert.equal(error.value, 'profile-invalid-target');
    });

    suite('postgres target handling', () => {
        suite('behavior when an options target is not set', () => {
            test('No postgres target defined', async () => {
                const [resolved, warning] = await readModel(
                    '<data>',
                    JSON.stringify({
                        options: {
                            O1: {
                                type: 'string',
                                pgType: 'text',
                            },
                        },
                        profiles: {},
                        targets: {},
                    })
                );
                assert(!warning);
                assert(resolved.err);
                const error = arrayUnwrap(resolved.val);
                assert(error instanceof ValueError);
                assert.equal(error.value, 'option-cant-infer-postgres-target');
            });
            test('Unique postgres target defined', async () => {
                const [resolved, warning] = await readModel(
                    '<data>',
                    JSON.stringify({
                        options: {
                            O1: {
                                type: 'string',
                                pgType: 'text',
                            },
                        },
                        profiles: {},
                        targets: {
                            pg: {
                                kind: 'postgres',
                            },
                        },
                    })
                );
                assert(!warning);
                assert(resolved.ok);
                assert.deepStrictEqual(
                    resolved.val.model.options.get('O1')?.targets,
                    [{ name: 'pg', kind: 'postgres', isDefault: false }]
                );
            });
            test('Multiple postgres targets defined', async () => {
                const [resolved, warning] = await readModel(
                    '<data>',
                    JSON.stringify({
                        options: {
                            O1: {
                                type: 'string',
                                pgType: 'text',
                            },
                        },
                        profiles: {},
                        targets: {
                            pg: {
                                kind: 'postgres',
                            },
                            pg2: {
                                kind: 'postgres',
                            },
                        },
                    })
                );
                assert(!warning);
                assert(resolved.err);
                const error = arrayUnwrap(resolved.val);
                assert(error instanceof ValueError, error);
                assert.equal(error.value, 'option-cant-infer-postgres-target');
            });
        });

        test('If target is set without a postgres target, pgType must be undefined', async () => {
            const [resolved, warning] = await readModel(
                '<data>',
                JSON.stringify({
                    options: {
                        O1: {
                            type: 'string',
                            target: 'api',
                            pgType: 'text',
                        },
                    },
                    profiles: {},
                    targets: { api: { kind: 'dotenv' } },
                })
            );
            assert(!warning);
            assert(resolved.err);
            const error = arrayUnwrap(resolved.val);
            assert(error instanceof ValueError, error);
            assert.equal(error.value, 'option-pgtype-pg-target-mismatch');
        });

        test('If pgType is not set, target must not include postgres targets', async () => {
            const [resolved, warning] = await readModel(
                '<data>',
                JSON.stringify({
                    options: {
                        O1: {
                            type: 'string',
                            target: 'pg',
                        },
                    },
                    profiles: {},
                    targets: { pg: { kind: 'postgres' } },
                })
            );
            assert(!warning);
            assert(resolved.err);
            const error = arrayUnwrap(resolved.val);
            assert(error instanceof ValueError, error);
            assert.equal(error.value, 'option-pgtype-pg-target-mismatch');
        });
    });
});
