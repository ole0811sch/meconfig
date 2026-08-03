import { suite, test } from 'node:test';
import assert from 'assert/strict';
import {
    checkType,
    evalNode,
    fullParse,
    getValueType,
    NodeAnd,
    NodeArray,
    NodeEq,
    NodeIdent,
    NodeImpl,
    NodeLit,
    NodeNeg,
    NodeNeq,
    NodeObj,
    NodeOr,
    NodeThis,
    tokenize,
} from '../src/constraintExpressions.mjs';

suite('tokenizer', () => {
    for (const str of [
        String.raw`"\u19aF\\\/\n\r\"\b\f\n\r\tASDF"`,
        '""',
        '"ASD\'F"',
    ]) {
        test(`strings ${str}`, () => {
            const toks = tokenize(str).unwrap();
            assert(toks.length === 1);
            assert(toks[0].offset === 0);
            assert(toks[0].type === 'STRLIT');
            assert(toks[0].content === JSON.parse(str));
        });
    }
    for (const str of [String.raw`"\u12"`, '"', String.raw`"\u"`, '"\x1F"']) {
        test(`failing strings ${str}`, () => {
            const toks = tokenize(str);
            assert(toks.err);
        });
    }

    test('line break', () => {
        const toks = tokenize('\n""').unwrap();
        assert(toks.length === 1);
        assert(toks[0].offset === 1);
        assert(toks[0].type === 'STRLIT');
    });

    for (const bool of [true, false]) {
        test(`boolean ${bool}`, () => {
            const toks = tokenize(String(bool)).unwrap();
            assert(toks.length === 1);
            assert(toks[0].offset === 0);
            assert(toks[0].type === 'BOOLIT');
            assert(toks[0].content === bool);
        });
    }
});

suite('parser', () => {
    for (const [str, tree] of /**@type {const}*/ ([
        ['{}', new NodeObj([], 0)],
        [
            '0 && { [[ASDF, null || undefined]]: [], "asdf": {} == !(~ != ~) } => ~',
            new NodeImpl(
                new NodeAnd(
                    [
                        new NodeLit(0, 0),
                        new NodeObj(
                            [
                                [
                                    new NodeArray(
                                        [
                                            new NodeIdent('ASDF', 0),
                                            new NodeOr(
                                                [
                                                    new NodeLit(null, 0),
                                                    new NodeLit(undefined, 0),
                                                ],
                                                0
                                            ),
                                        ],
                                        0
                                    ),
                                    new NodeArray([], 0),
                                ],
                                [
                                    new NodeLit('asdf', 0),
                                    new NodeEq(
                                        new NodeObj([], 0),
                                        new NodeNeg(
                                            new NodeNeq(
                                                new NodeThis(0),
                                                new NodeThis(0),
                                                0
                                            ),
                                            0
                                        ),
                                        0
                                    ),
                                ],
                            ],
                            0
                        ),
                    ],
                    0
                ),
                new NodeThis(0),
                0
            ),
        ],
    ]))
        test('test ' + str, () => {
            const res = fullParse(str)[0].unwrap();
            assert.equal(res.stringify(), tree.stringify());
        });

    test('offset + line counter', () => {});
});

suite('evaluate', () => {
    for (const [str, vars, value, relevant = []] of /**@type {const}*/ ([
        ['{}', { ASDF: 0 }, {}],
        [
            '!0 && ~ => { [[ASDF, null || undefined]]: [], "asdf": { "v": true } == { "v": !(~ != ~) } }',
            { THIS: /** @type {number[]} */ ([0, 1]), ASDF: 0, FOO: 1 },
            { '[0,undefined]': [], asdf: true },
            ['THIS', 'ASDF'],
        ],
        [
            '{ [{ "a": 1, "b": 2 }]: 1 } == { [{ "b": 2, "a": 1 }]: 1 }',
            {},
            true,
        ],
    ])) {
        test('test ' + str, () => {
            const res = fullParse(str)[0].unwrap();
            const evalue = evalNode(
                res,
                new Map(
                    Object.entries(vars).map(([key, val]) => [
                        key,
                        { value: val },
                    ])
                ),
                'THIS'
            ).unwrap();
            assert.deepStrictEqual(evalue.value, value);
            assert.deepStrictEqual(evalue.relevantIdents, new Set(relevant));
        });
    }

    test('test with missing variable', () => {
        const nodeIdent = new NodeIdent('ASDF', 0);
        const evalue = evalNode(
            nodeIdent,
            new Map([['THIS', { value: 0 }]]),
            'THIS'
        );
        assert(evalue.err);
        assert.equal(evalue.val, nodeIdent);
    });
});

const pairs = /**@type {const}*/ ([
    [undefined, 'undefined'],
    ['', 'string'],
    [1, 'integer'],
    [1.5, 'number'],
    [true, 'boolean'],
    [{}, 'object'],
    [/**@satisfies {[]}*/ ([]), 'array'],
    [null, 'null'],
]);
test('getValueType()', () => {
    for (const [val, typ] of pairs) {
        assert.equal(getValueType(val), typ);
    }
    assert(checkType(['string', 'null'], ''));
    assert(checkType(['string', 'null'], null));
    assert(!checkType(['string', 'null'], undefined));
    assert(checkType(['integer'], 1));
    assert(checkType(['number'], 1));
    assert(checkType(['number'], 1));
});

test('checkType()', () => {
    for (let valIdx = 0; valIdx < pairs.length; ++valIdx) {
        for (let typIdx = 0; typIdx < pairs.length; ++typIdx) {
            const expectOk =
                valIdx === typIdx || (valIdx === 2 && typIdx === 3);
            assert.equal(
                checkType([pairs[typIdx][1]], pairs[valIdx][0]),
                expectOk,
                `${valIdx}, ${typIdx}`
            );
        }
    }
    assert(checkType(['string', 'null'], ''));
    assert(checkType(['string', 'null'], null));
    assert(!checkType(['string', 'null'], undefined));
    assert(!checkType([], null));
});
