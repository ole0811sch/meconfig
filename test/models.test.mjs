import { suite, test } from 'node:test';
import { readModel, Option } from '../src//models.mjs';
import assert, { fail } from 'assert/strict';
import { NodeLit, NodeNeq, NodeThis } from '../src/constraintExpressions.mjs';

assert(assert.partialDeepStrictEqual, 'Use node >= v22.13.0');

suite('read model', () => {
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
`;
        const { model, lineCounter } = (
            await readModel(modelStr, true)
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
        const expectedOptions = new Map(
            /** @type {[string, Option][]} */ ([
                [
                    'P1',
                    new Option({
                        types: ['number'],
                        targets: ['compose', 'api'],
                        description: 'DDD',
                        optional: true,
                    }),
                ],
                [
                    'P2',
                    new Option({
                        types: ['integer'],
                        dfault: 1,
                        targets: ['compose'],
                    }),
                ],
                [
                    'P3',
                    new Option({
                        types: ['null', 'string'],
                        targets: ['api'],
                        requirement: P3.requirement,
                        reqLc: P3.reqLc ?? fail(),
                        requireNode: P3.requireNode,
                    }),
                ],
                [
                    'P4',
                    new Option({
                        types: ['object'],
                        targets: ['api'],
                        dfault: { fatal: 1, error: 1, warn: 0.8 },
                    }),
                ],
                [
                    'P5',
                    new Option({
                        types: ['string'],
                        targets: ['api', 'pg'],
                        pgType: 'text',
                    }),
                ],
                [
                    'P6',
                    new Option({
                        types: ['string'],
                        targets: ['compose', 'pg'],
                        pgType: 'text',
                    }),
                ],
            ])
        );
        for (const options of [model.options, expectedOptions]) {
            for (const val of options.values()) {
                val.targets.sort();
                val.types.sort();
            }
        }
        assert.partialDeepStrictEqual(model.options, expectedOptions);

        const p1 = model.profiles.get('p1') ?? fail();
        const p2 = model.profiles.get('p2') ?? fail();
        const p3 = model.profiles.get('p3') ?? fail();
        assert.equal(p1.requirement?.expression.typ, 'Impl');
        assert(p1.restrictTargetsTo === undefined);
        assert.equal(p2.requirement, undefined);
        assert.deepStrictEqual(p2.restrictTargetsTo, ['api']);
        assert.equal(p3.requirement, undefined);
        assert.equal(p3.restrictTargetsTo, undefined);
    });

    test('if target, pgType <=> pg in target', async () => {
        const modelStr = `\
options:
  P1:
    targets: [pg]
    type: string
`;
        assert.partialDeepStrictEqual((await readModel(modelStr, true))[0], {
            err: true,
        });
        const modelStr2 = `\
options:
  P1:
    targets: [api]
    type: string
    pgType: text
`;
        assert.partialDeepStrictEqual((await readModel(modelStr2, true))[0], {
            err: true,
        });
    });
    test('invalid default type', async () => {
        const modelStr = `\
options:
  P1:
    type: string
    default: 1
`;
        assert.partialDeepStrictEqual((await readModel(modelStr, true))[0], {
            err: true,
        });
    });
    test('no non-integer number default without type', async () => {
        const modelStr = `\
options:
  P1:
    default: 0.5
`;
        assert.partialDeepStrictEqual((await readModel(modelStr, true))[0], {
            err: true,
        });
    });
    test('invalid require expressions in option', async () => {
        const modelStr = `\
options:
  P1:
    type: string
    require: &&
`;
        assert.partialDeepStrictEqual((await readModel(modelStr, true))[0], {
            err: true,
        });
    });
    test('invalid require expressions in profile', async () => {
        const modelStr = `\
options: {}
profiles:
  P1:
    type: string
    require: &&
`;
        assert.partialDeepStrictEqual((await readModel(modelStr, true))[0], {
            err: true,
        });
    });
});
