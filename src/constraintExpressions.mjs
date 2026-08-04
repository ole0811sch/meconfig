import { LineCounter } from 'yaml';
import assert from 'assert/strict';
import { fail } from 'assert/strict';
import { isDeepStrictEqual } from 'util';
import { Err, Ok, Some, None } from './ts-results.cjs';
import { assertNever, deepRecursionRunner, indent } from './utils.mjs';

/**
 * @import { Result } from 'ts-results'
 * @import { Option as TSOption } from 'ts-results'
 * @import { Frame } from './utils.mjs'
 */

/**
 * @typedef {"AND" | "OR" | "NOT" | "IMPL" | "LP" | "RP" | "UNDEF" | "EQ" | "NEQ" |
 * "LB" | "RB" | "COL" | "LC" | "RC" | "COMMA" | "NULLIT" | "THIS"} ConstantTokenType
 */
/**
 * @typedef {({
 *      type: ConstantTokenType,
 * } | {
 *      content: string,
 *      type: "STRLIT",
 * } | {
 *      content: number,
 *      type: "NUMLIT",
 * } | {
 *      content: boolean,
 *      type: "BOOLIT",
 * } | {
 *      content: unknown,
 *      type: "JSONLIT"
 * } | {
 *      content: string,
 *      type: "IDENT"
 * }) & {
 *      offset: number
 * }} Token
 */
/**
 * @typedef {Token['type']} TokenType
 */

/**
 * @param {string} cond
 * @returns {Result<Token[], [errMsg: string, offset: number]>}
 */
export function tokenize(cond) {
    /** @type {Record<string, ConstantTokenType>} */
    const constantToTokType = {
        '&&': 'AND',
        '||': 'OR',
        '!': 'NOT',
        '=>': 'IMPL',
        '~': 'THIS',
        '(': 'LP',
        ')': 'RP',
        '[': 'LB',
        ']': 'RB',
        '{': 'LC',
        '}': 'RC',
        ':': 'COL',
        ',': 'COMMA',
        undefined: 'UNDEF',
        '==': 'EQ',
        '!=': 'NEQ',
        null: 'NULLIT',
    };

    /** @type {Token[]} */
    const toks = [];
    for (let i = 0; i < cond.length; ) {
        const c = cond[i];
        if (c === '\n') {
            ++i;
            continue;
        }
        if (c === ' ' || c === '\t') {
            ++i;
            continue;
        }
        const constantParse = parseStrConstant(i);
        if (constantParse) {
            if (Object.hasOwn(constantToTokType, constantParse)) {
                toks.push({
                    type: constantToTokType[constantParse],
                    offset: i,
                });
            } else if (constantParse === 'true') {
                toks.push({
                    type: 'BOOLIT',
                    content: true,
                    offset: i,
                });
            } else if (constantParse === 'false') {
                toks.push({
                    type: 'BOOLIT',
                    content: false,
                    offset: i,
                });
            } else {
                throw Error('Unexpected constant ' + constantParse);
            }
            i += constantParse.length;
            continue;
        }
        const identParse = parseIdent(i);
        if (identParse) {
            toks.push({
                type: 'IDENT',
                content: identParse,
                offset: i,
            });
            i += identParse.length;
            continue;
        }

        const numberParse = parseNumber(i);
        if (numberParse !== undefined) {
            let num;
            try {
                num = Number.parseFloat(numberParse);
            } catch (e) {
                throw AggregateError(
                    [e],
                    "Token from parseNumber isn't number"
                );
            }
            toks.push({
                type: 'NUMLIT',
                content: num,
                offset: i,
            });
            i += numberParse.length;
            continue;
        }

        if (c === '"') {
            const parseRes = parseStrLit(i + 1);
            if (parseRes.err) {
                return Err([parseRes.val, i]);
            }
            toks.push({
                type: 'STRLIT',
                content: parseRes.val[0],
                offset: i,
            });
            i = parseRes.val[1];
            continue;
        }

        return Err(['Invalid token', i]);
    }

    return Ok(toks);

    /**
     * @param {number} i
     * @returns {string | undefined}
     */
    function parseStrConstant(i) {
        const match = cond
            .slice(i)
            .match(
                /^(?:(?:&&(?!&))|(?:\|\|(?!\|))|!=(?!=)|(?:=>(?!=))|\(|\)|\[|\]|\{|\}|:(?!:|=)|,|(?:undefined(?!\p{L}))|==(?!=|>|<)|null(?!\p{L})|true(?!\p{L})|false(?!\p{L})|!(?!=)|~)/u
            );
        return match?.[0];
    }

    /**
     * @param {number} i
     * @returns {string | undefined}
     */
    function parseIdent(i) {
        const match = cond.slice(i).match(/^[A-Za-z_]\w*/);
        return match?.[0];
    }

    /**
     * @param {number} i
     * @returns {Result<[string, number], string>}
     */
    function parseStrLit(i) {
        let str = '';
        for (let j = 0; i + j < cond.length; ++j) {
            const c = cond[i + j];
            const cc = c.charCodeAt(0);
            if (cc >= 0x20 && cc <= 0x10ffff) {
                if (c === '"') {
                    return Ok([str, i + j + 1]);
                }
                if (c === '\\') {
                    const c2 = cond[i + j + 1];
                    j += 1;
                    switch (c2) {
                        case '"':
                            str += '"';
                            break;
                        case '\\':
                            str += '\\';
                            break;
                        case '/':
                            str += '/';
                            break;
                        case 'b':
                            str += '\x08';
                            break;
                        case 'f':
                            str += '\x0c';
                            break;
                        case 'n':
                            str += '\x0a';
                            break;
                        case 'r':
                            str += '\x0d';
                            break;
                        case 't':
                            str += '\x09';
                            break;
                        case undefined:
                            return Err('Unterminated string literal');
                        case 'u': {
                            const code = cond.slice(i + j + 1, i + j + 5);
                            j += 4;
                            if (code.length < 4) {
                                return Err('Unterminated string literal');
                            }
                            if (code.match(/[a-fA-F0-9]{4}/)) {
                                const codeV = parseInt(code, 16);
                                str += String.fromCharCode(codeV);
                            } else {
                                return Err(
                                    `Invalid unicode escape sequence \\u${code}`
                                );
                            }
                            break;
                        }
                        default:
                            return Err('Invalid escape sequences ' + '\\' + c2);
                    }
                } else {
                    str += c;
                }
            } else {
                return Err(
                    'Invalid character \\x' +
                        cc.toString(16) +
                        ' in string literal'
                );
            }
        }
        return Err('Unterminated string literal');
    }

    /**
     * @param {number} i
     * @returns {string | undefined}
     */
    function parseNumber(i) {
        const match = cond
            .slice(i)
            .match(/^-?(:?0|[1-9][0-9]*)(:?.[0-9]+)?(:?[eE][-+]?[0-9]+)?/);
        return match?.[0];
    }
}

/*
 * ObjLit ::= { EntryList }
 * EntryList ::= "" | Key : LExpr , EntryList
 * Key ::= StrLit | [LExpr]
 * ArrLit ::= [ ValueList ]
 * ValueList ::= "" | ValueList2
 * ValueList2 ::= LExpr , ValueList2 | LExpr
 * LExpr ::= LExpr2 => LExpr2 | LExpr2
 * LExpr2 ::= LExpr3 || LExpr2 | LExpr3
 * LExpr3 ::= LExpr4 && LExpr3 | LExpr4
 * LExpr4 ::= LExpr5 == LExpr5 | LExpr5 != LExpr5 | LExpr5
 * LExpr5 ::= !LExpr5 | NumLit | StrLit | NulLit | BooLit | Ident |
 *            ObjLit | ArrLit | ( LExpr ) | Undefined
 */

/**
 * @typedef {"And" | "Impl" | "Or" | "Eq" | "Neq" | "Or" | "Array" | "Obj" |
 *           "Neg" | "Ident" | "Lit" | "This"} NodeType
 */

/**
 * @override
 * @param {number} indent
 * @param {string} nodeName
 * @param {Node[]} nodes
 * @returns {string}
 */
function stringifySimple(indent, nodeName, nodes) {
    if (nodes.length === 0) {
        return `${nodeName} {}`;
    }
    return `${nodeName} {
${nodes.map((node) => ' '.repeat(indent + 1) + node.stringify(indent + 2)).join(',\n')}
${' '.repeat(indent)}}`;
}

/**
 * @template {NodeType} [T=NodeType]
 */
export class Node {
    /** @type {T} @readonly */
    typ = /**@type {any}*/ ('');
    /**
     * @protected
     * @param {number} offset
     */
    constructor(offset) {
        this.offset = offset;
    }

    /**
     * @returns {NodeT[]}
     */
    getNodes() {
        return [];
    }

    /**
     * @param {number=} indent
     * @returns {string}
     */
    stringify(indent = 0) {
        return stringifySimple(indent, this.typ, this.getNodes());
    }
}
/** @extends {Node<'And'>} */
export class NodeAnd extends Node {
    /** @readonly @override */
    typ = 'And';
    /**
     * @param {NodeT[]} nodes
     * @param {number} offset
     */
    constructor(nodes, offset) {
        super(offset);
        this.nodes = nodes;
    }

    getNodes() {
        return this.nodes;
    }
}
/** @extends {Node<'Impl'>}  */
export class NodeImpl extends Node {
    /** @readonly @override */
    typ = 'Impl';
    /**
     * @param {NodeT} l
     * @param {NodeT} r
     * @param {number} offset
     */
    constructor(l, r, offset) {
        super(offset);
        this.l = l;
        this.r = r;
    }

    getNodes() {
        return [this.l, this.r];
    }
}
export class NodeEq extends Node {
    /** @readonly @override */
    typ = 'Eq';
    /**
     * @param {NodeT} l
     * @param {NodeT} r
     * @param {number} offset
     */
    constructor(l, r, offset) {
        super(offset);
        this.l = l;
        this.r = r;
    }

    getNodes() {
        return [this.l, this.r];
    }
}
export class NodeNeq extends Node {
    /** @readonly @override */
    typ = 'Neq';
    /**
     * @param {NodeT} l
     * @param {NodeT} r
     * @param {number} offset
     */
    constructor(l, r, offset) {
        super(offset);
        this.l = l;
        this.r = r;
    }

    getNodes() {
        return [this.l, this.r];
    }
}
export class NodeOr extends Node {
    /** @readonly @override */
    typ = 'Or';
    /**
     * @param {NodeT[]} nodes
     * @param {number} offset
     */
    constructor(nodes, offset) {
        super(offset);
        this.nodes = nodes;
    }

    getNodes() {
        return this.nodes;
    }
}
export class NodeArray extends Node {
    /** @readonly @override */
    typ = 'Array';
    /**
     * @param {NodeT[]} nodes
     * @param {number} offset
     */
    constructor(nodes, offset) {
        super(offset);
        this.nodes = nodes;
    }

    getNodes() {
        return this.nodes;
    }
}

export class NodeNeg extends Node {
    /** @readonly @override */
    typ = 'Neg';
    /**
     * @param {NodeT} node
     * @param {number} offset
     */
    constructor(node, offset) {
        super(offset);
        this.node = node;
    }
    getNodes() {
        return [this.node];
    }
}
export class NodeObj extends Node {
    /** @readonly @override */
    typ = 'Obj';
    /**
     * @param {[key: NodeT, value: NodeT][]} entries
     * @param {number} offset
     */
    constructor(entries, offset) {
        super(offset);
        this.entries = entries;
    }

    /**
     * @override
     * @param {number=} indent
     * @returns {string}
     */
    stringify(indent = 0) {
        if (this.entries.length === 0) {
            return 'Obj {}';
        }
        const strEntries = this.entries
            .map(([key, value]) => [
                key.stringify(indent + 2),
                value.stringify(indent + 2),
            ])
            .map(([key, value]) => `${key}: ${value}`)
            .sort();
        return `Obj {
${strEntries.map((ent) => ' '.repeat(indent + 1) + ent).join(',\n')}
${' '.repeat(indent)}}`;
    }
}
export class NodeIdent extends Node {
    /** @readonly @override */
    typ = 'Ident';
    /**
     * @param {string} name
     * @param {number} offset
     */
    constructor(name, offset) {
        super(offset);
        this.name = name;
    }

    /**
     * @override
     * @param {number=} _indent
     * @returns {string}
     */
    stringify(_indent = 0) {
        return `Ident { ${this.name} }`;
    }
}
export class NodeThis extends Node {
    /** @readonly @override */
    typ = 'This';
    /**
     * @param {number} offset
     */
    constructor(offset) {
        super(offset);
    }
    getNodes() {
        return [];
    }
}

export class NodeLit extends Node {
    /** @readonly @override */
    typ = 'Lit';
    /**
     * @param {string | number | boolean | null | undefined} value
     * @param {number} offset
     */
    constructor(value, offset) {
        super(offset);
        this.value = value;
    }
    /**
     * @override
     * @param {number=} indentN
     * @returns {string}
     */
    stringify(indentN = 0) {
        let json =
            this.value === undefined
                ? 'undefined'
                : JSON.stringify(this.value, undefined, 1);
        if (json.includes('\n')) {
            return `Lit {\n${indent(json, indentN + 1, true)}\n${' '.repeat(indentN)}}`;
        }
        return `Lit { ${json} }`;
    }
}

/**
 * @template A
 * @template B
 * @typedef {A extends B ? true : false} Extends
 */
/**
 * @typedef {NodeAnd | NodeArray | NodeEq | NodeIdent | NodeImpl | NodeLit |
 * NodeNeg | NodeNeq | NodeObj | NodeOr | NodeThis} NodeT
 */
// check that NodeT includes everything from NodeType
void (/** @satisfies {Extends<NodeType, NodeT["typ"]>} */ (true));
/*
 * ObjLit ::= { EntryList }
 * EntryList ::= "" | Key : LExpr EntryList'
 * EntryList' ::= , Key : LExpr EntryList' || ""
 * Key ::= StrLit | [LExpr]
 * ArrLit ::= [ ValueList
 * ValueList ::= ] | LExpr ValueList' ]
 * ValueList' ::= , LExpr ValueList' | ""
 * LExpr ::= LExpr2 => LExpr2 | LExpr2
 * LExpr2 ::= LExpr3 LExpr2'
 * LExpr2' ::= || LExpr3 LExpr2' | ""
 * LExpr3 ::= LExpr4 LExpr3'
 * LExpr3' ::= && LExpr4 LExpr3' | ""
 * LExpr4 ::= LExpr5 == LExpr5 | LExpr5 != LExpr5 | LExpr5
 * LExpr5 ::= !LExpr5 | NumLit | StrLit | NulLit | BooLit | Ident |
 *            ObjLit | ArrLit | ( LExpr ) | Undefined
 */

/**
 * @typedef { { type: "LExpr" | "LExpr2" | "LExpr3" | "LExpr4"
 *                   | "LExpr5" | 'EntryList' | 'EntryList-2'
 *                   | "Key" | "Key-2" }
 *      | { type: 'LExpr-2', offset: number }
 *      | { type: 'LExpr-3', l: NodeT, offset: number }
 *      | { type: "LExpr2'", nodes: NodeT[], offset: number }
 *      | { type: "LExpr3'", nodes: NodeT[], offset: number }
 *      | { type: 'LExpr4-2', offset: number }
 *      | { type: 'LExpr4-3', l: NodeT, op: -1 | 1, offset: number }
 *      | { type: 'LExpr5-2', offset: number }
 *      | { type: 'LExpr5LP-2' }
 *      | { type: 'Obj-2', offset: number }
 *      | { type: "EntryList'", currKey: NodeT, entries: [NodeT, NodeT][] }
 *      | { type: "EntryList'-2", entries: [NodeT, NodeT][] }
 *      | { type: 'ValueList', offset: number }
 *      | { type: 'ValueList-2', offset: number }
 *      | { type: "ValueList'", values: NodeT[] }
 * } StackFrame
 */
/**
 * @param {Token[]} toks
 * @returns {Result<[NodeT, Token[]], [msg: string, offset: number] >}
 */
function parse(toks) {
    /** @type {StackFrame[]} */
    const stack = [{ type: 'LExpr' }];
    /** @type {NodeT | undefined | [NodeT, NodeT][] | NodeT[]} */
    let returning;
    let i = 0;
    while (stack.length > 0) {
        const tok = toks[i] ?? { type: 'EOF', offset: -1 };
        const top = /** @type {StackFrame} */ (stack.pop());
        const currReturning = returning;
        returning = undefined;
        switch (top.type) {
            case 'LExpr':
                stack.push(
                    { type: 'LExpr-2', offset: tok.offset },
                    { type: 'LExpr2' }
                );
                break;
            case 'LExpr-2':
                assert(currReturning instanceof Node);
                if (tok.type !== 'IMPL') {
                    returning = currReturning;
                } else {
                    ++i;
                    stack.push(
                        {
                            type: 'LExpr-3',
                            l: currReturning,
                            offset: top.offset,
                        },
                        { type: 'LExpr2' }
                    );
                }
                break;
            case 'LExpr-3':
                assert(currReturning instanceof Node);
                returning = new NodeImpl(top.l, currReturning, top.offset);
                break;
            case 'LExpr2':
                stack.push(
                    { type: "LExpr2'", nodes: [], offset: tok.offset },
                    { type: 'LExpr3' }
                );
                break;
            case "LExpr2'":
                assert(currReturning instanceof Node);
                top.nodes.push(currReturning);
                if (tok.type !== 'OR') {
                    returning =
                        top.nodes.length > 1
                            ? new NodeOr(top.nodes, top.offset)
                            : top.nodes[0];
                } else {
                    ++i;
                    stack.push(top, { type: 'LExpr3' });
                }
                break;
            case 'LExpr3':
                stack.push(
                    { type: "LExpr3'", nodes: [], offset: tok.offset },
                    { type: 'LExpr4' }
                );
                break;
            case "LExpr3'":
                assert(currReturning instanceof Node);
                top.nodes.push(currReturning);
                if (tok.type !== 'AND') {
                    returning =
                        top.nodes.length > 1
                            ? new NodeAnd(top.nodes, top.offset)
                            : top.nodes[0];
                } else {
                    ++i;
                    stack.push(top, { type: 'LExpr4' });
                }
                break;
            case 'LExpr4':
                stack.push(
                    { type: 'LExpr4-2', offset: tok.offset },
                    { type: 'LExpr5' }
                );
                break;
            case 'LExpr4-2':
                assert(currReturning instanceof Node);
                if (tok.type === 'EQ' || tok.type === 'NEQ') {
                    ++i;
                    stack.push(
                        {
                            type: 'LExpr4-3',
                            l: currReturning,
                            op: tok.type === 'EQ' ? 1 : -1,
                            offset: top.offset,
                        },
                        { type: 'LExpr5' }
                    );
                } else {
                    returning = currReturning;
                }
                break;
            case 'LExpr4-3': {
                assert(currReturning instanceof Node);
                returning = new (top.op === -1 ? NodeNeq : NodeEq)(
                    top.l,
                    currReturning,
                    top.offset
                );
                break;
            }
            case 'LExpr5':
                if (tok.type === 'NOT') {
                    ++i;
                    stack.push(
                        { type: 'LExpr5-2', offset: tok.offset },
                        { type: 'LExpr5' }
                    );
                } else if (
                    tok.type === 'BOOLIT' ||
                    tok.type === 'STRLIT' ||
                    tok.type === 'NUMLIT'
                ) {
                    ++i;
                    returning = new NodeLit(tok.content, tok.offset);
                } else if (tok.type === 'NULLIT') {
                    ++i;
                    returning = new NodeLit(null, tok.offset);
                } else if (tok.type === 'UNDEF') {
                    ++i;
                    returning = new NodeLit(undefined, tok.offset);
                } else if (tok.type === 'IDENT') {
                    ++i;
                    returning = new NodeIdent(tok.content, tok.offset);
                } else if (tok.type === 'LP') {
                    ++i;
                    stack.push({ type: 'LExpr5LP-2' }, { type: 'LExpr' });
                } else if (tok.type === 'LB') {
                    ++i;
                    stack.push({ type: 'ValueList', offset: tok.offset });
                } else if (tok.type === 'LC') {
                    ++i;
                    stack.push(
                        { type: 'Obj-2', offset: tok.offset },
                        { type: 'EntryList' }
                    );
                } else if (tok.type === 'THIS') {
                    ++i;
                    returning = new NodeThis(tok.offset);
                } else {
                    return makeErr('Unexpected token ' + tok.type, tok);
                }
                break;
            case 'LExpr5-2':
                assert(currReturning instanceof Node);
                returning = new NodeNeg(currReturning, top.offset);
                break;
            case 'LExpr5LP-2':
                assert(currReturning instanceof Node);
                if (tok.type !== 'RP') {
                    return makeErr('Expected `)`', tok);
                }
                ++i;
                returning = currReturning;
                break;
            case 'Obj-2':
                assert(Array.isArray(currReturning));
                assert(
                    currReturning.length === 0 ||
                        Array.isArray(currReturning[0])
                );
                if (tok.type === 'RC') {
                    ++i;
                    returning = new NodeObj(
                        /** @type {*} */ (currReturning),
                        top.offset
                    );
                } else {
                    return makeErr('Expected `}`', tok);
                }
                break;
            case 'EntryList':
                if (tok.type === 'RC') {
                    returning = [];
                } else {
                    stack.push({ type: 'EntryList-2' }, { type: 'Key' });
                }
                break;
            case 'EntryList-2':
                assert(currReturning instanceof Node);
                if (tok.type !== 'COL') {
                    return makeErr('Expected `:`', tok);
                }
                ++i;
                stack.push(
                    {
                        type: "EntryList'",
                        currKey: currReturning,
                        entries: [],
                    },
                    { type: 'LExpr' }
                );
                break;
            case 'Key':
                if (tok.type === 'STRLIT') {
                    ++i;
                    returning = new NodeLit(tok.content, tok.offset);
                } else if (tok.type === 'LB') {
                    ++i;
                    stack.push({ type: 'Key-2' }, { type: 'LExpr' });
                } else {
                    return makeErr('Expected string literal or `[`', tok);
                }
                break;
            case 'Key-2':
                assert(currReturning instanceof Node);
                if (tok.type !== 'RB') {
                    return makeErr('Expected `]`', tok);
                }
                ++i;
                returning = currReturning;
                break;
            case "EntryList'":
                assert(currReturning instanceof Node);
                top.entries.push([top.currKey, currReturning]);
                if (tok.type !== 'COMMA') {
                    returning = top.entries;
                    break;
                }
                ++i;
                stack.push(
                    {
                        type: "EntryList'-2",
                        entries: top.entries,
                    },
                    { type: 'Key' }
                );
                break;
            case "EntryList'-2":
                assert(currReturning instanceof Node);
                if (tok.type !== 'COL') {
                    return makeErr('Expected `:`', tok);
                }
                ++i;
                stack.push(
                    {
                        type: "EntryList'",
                        currKey: currReturning,
                        entries: top.entries,
                    },
                    { type: 'LExpr' }
                );
                break;
            case 'ValueList':
                if (tok.type === 'RB') {
                    ++i;
                    returning = new NodeArray([], top.offset);
                } else {
                    stack.push(
                        { type: 'ValueList-2', offset: top.offset },
                        { type: "ValueList'", values: [] },
                        { type: 'LExpr' }
                    );
                }
                break;
            case 'ValueList-2':
                assert(Array.isArray(currReturning));
                assert(
                    currReturning.length === 0 ||
                        currReturning[0] instanceof Node
                );
                if (tok.type === 'RB') {
                    ++i;
                    returning = new NodeArray(
                        /** @type {*} */ (currReturning),
                        top.offset
                    );
                } else {
                    return makeErr('Expected `]`', tok);
                }
                break;
            case "ValueList'":
                assert(currReturning instanceof Node);
                top.values.push(currReturning);
                if (tok.type === 'COMMA') {
                    ++i;
                    stack.push(top, { type: 'LExpr' });
                } else {
                    returning = top.values;
                }
                break;
            default:
                assertNever(top);
        }
    }
    assert(returning instanceof Node);
    return Ok([returning, toks.slice(i)]);

    /**
     * @param {string} msg
     * @param {Token} tok
     * @returns {Err<[msg: string, offset: number]>}
     */
    function makeErr(msg, tok) {
        return Err([msg, tok.offset]);
    }
}

/**
 * @param {string} str
 * @returns {[Result<NodeT, [msg: string, offset: number]>, LineCounter]}
 */
export function fullParse(str) {
    const lc = new LineCounter();
    let lastIdx;
    while ((lastIdx = str.indexOf('\n', lastIdx && lastIdx + 1)) !== -1) {
        lc.addNewLine(lastIdx);
    }
    const toks = tokenize(str);
    if (toks.err) {
        return [toks, lc];
    } else {
        return [
            parse(toks.val).andThen((val) =>
                val[1].length > 0
                    ? Err(
                          /**@satisfies {[string, number]} */ ([
                              'Unexpected token, expected EOF',
                              val[1][0].offset,
                          ])
                      )
                    : Ok(val[0])
            ),
            lc,
        ];
    }
}

/**
 * @typedef {"array" | "boolean" | "integer" | "null" | "number" | "object" |
 * "string"} OptionType
 */
/**
 * @typedef {{array: OptionValueArr, boolean: boolean ,integer: number, null: null,
 * number: number, object: Record<string, OptionValue>, string: string}} OptionTypeToType
 */
/**
 * @typedef {boolean | number |  null | number | string | { [x: string]:
 * OptionValue } | undefined} NonArrOptionValue
 */
/** @typedef {Array<NonArrOptionValue | OptionValueArr>} OptionValueArr */
/** @typedef {OptionValueArr[number]} OptionValue */

/**
 * @template T, E
 * @param {E | undefined} err
 * @param {T} val
 * @returns {Result<T, E & ({} | null)>}
 */
function resultFromOptional(err, val) {
    return err === undefined ? Ok(val) : Err(err);
}

/**
 * Deterministic, even for differing insertion orders on object
 * @param {OptionValue} val
 * @returns {Frame<string>}
 */
export function* optionValueStringify(val) {
    switch (typeof val) {
        case 'string':
        case 'number':
        case 'boolean':
            return JSON.stringify(val);
        case 'undefined':
            return 'undefined';
        case 'object': {
            if (val === null) {
                return 'null';
            }
            if (Array.isArray(val)) {
                let str = '[';
                for (const entry of val) {
                    if (str.length > 1) str += ',';
                    str += yield optionValueStringify(entry);
                }
                str += ']';
                return str;
            } else {
                let str = '{';
                for (const [key, value] of Object.entries(val).sort((e1, e2) =>
                    e1[0] < e2[0] ? -1 : 1
                )) {
                    if (!Object.hasOwn(val, key)) continue;
                    if (str.length > 1) str += ',';
                    str +=
                        JSON.stringify(key) +
                        ':' +
                        (yield optionValueStringify(value));
                }
                str += '}';
                return str;
            }
        }
        default:
            fail();
    }
}

/**
 * @param {NodeT} rootNode
 * @param {Map<string, { value: OptionValue }>} vars
 * @param {string} varName
 * @returns {Result<{ value: OptionValue, relevantIdents: Set<string> },
 * NodeIdent>} On success, value is the computed value and relevantIdents are
 * the variables that went into the computation (taking short-circuiting into
 * account, e.g. false && SOME_VARIABLE would return an empty set for
 * relevantIdents). If the expression refers to a identifier not in vars, its
 * node is returned as Err().
 */
export function evalNode(rootNode, vars, varName) {
    // do a tree traversal, where curr stores the current node in .node. when
    // we go back up, we set returning to the computed value for the
    // subexpression. Nodes can use curr.acc to build their expression.
    // curr.nextChildIdx is the idx of the first child that we haven't descended
    // into yet.
    /** @typedef {{ parent?: EvalNode, cntEvaledChildren: number }} EvalNodeBase */
    /**
     * @typedef { { node: NodeT, acc?: never }
     *  | { node: NodeArray, acc?: OptionValue[] }
     *  | { node: NodeAnd | NodeOr, acc?: OptionValue }
     *  | { node: NodeImpl, acc?: OptionValue }
     *  | { node: NodeEq | NodeNeq, acc?: OptionValue }
     *  | { node: NodeNeg | NodeLit | NodeIdent | NodeThis, acc?: never }
     *  | { node: NodeObj, acc?: ([string, OptionValue] | [string])[] }
     *  } EvalNodeExts
     */
    /**
     * @template [Aux=EvalNodeExts]
     * @typedef { Aux extends unknown ? Aux & EvalNodeBase : never } _EvalNode
     */
    /** @typedef {_EvalNode} EvalNode */
    /**
     * @template {NodeType} T
     * @param {EvalNode} enode
     * @param {...T} typ
     * @returns {enode is Extract<EvalNode, { node: Node<T> }> }}
     */
    const isNodeType = (enode, ...typ) =>
        /**@type {NodeType[]}*/ (typ).includes(enode.node.typ);
    /** @type {EvalNode=} */
    let curr = {
        parent: undefined,
        cntEvaledChildren: 0,
        node: rootNode,
    };
    /** @type {Set<string>} */
    let relevantIdents = new Set();
    /** @type {TSOption<OptionValue>} */
    let returning = None;

    while (curr) {
        assert((returning === None) === (curr.cntEvaledChildren === 0));
        /**
         * @type {Result<OptionValue, NodeT>} Use Ok(val) to return and
         * Err(node) to descend into node
         */
        let returnOrDescend;
        if (curr.node instanceof NodeArray) {
            assert(isNodeType(curr, 'Array'));
            curr.acc ??= [];
            if (returning.some) {
                curr.acc.push(returning.val);
            }
            returnOrDescend = resultFromOptional(
                curr.node.nodes[curr.cntEvaledChildren],
                curr.acc
            );
        } else if (
            curr.node instanceof NodeAnd ||
            curr.node instanceof NodeOr
        ) {
            let returnNow = false;
            if (returning.none) {
                curr.acc = curr.node.typ === 'And';
            } else {
                /** @type {OptionValue} */
                if (curr.node.typ === 'And') {
                    curr.acc &&= returning.val;
                    returnNow = !curr.acc;
                } else if (curr.node.typ === 'Or') {
                    curr.acc ||= returning.val;
                    returnNow = Boolean(curr.acc);
                } else {
                    assertNever(curr.node);
                }
            }
            /** @type {NodeT=} */
            const nextChild = returnNow
                ? undefined
                : curr.node.nodes[curr.cntEvaledChildren];
            returnOrDescend = resultFromOptional(nextChild, curr.acc);
        } else if (curr.node instanceof NodeImpl) {
            if (returning.none) {
                returnOrDescend = Err(curr.node.l);
            } else if (curr.cntEvaledChildren === 1) {
                if (!returning.val) {
                    returnOrDescend = Ok(true);
                } else {
                    returnOrDescend = Err(curr.node.r);
                }
            } else if (curr.cntEvaledChildren === 2) {
                returnOrDescend = Ok(returning.val);
            } else {
                fail();
            }
        } else if (
            curr.node instanceof NodeEq ||
            curr.node instanceof NodeNeq
        ) {
            if (returning.none) {
                returnOrDescend = Err(curr.node.l);
            } else if (curr.cntEvaledChildren === 1) {
                curr.acc = returning.val;
                returnOrDescend = Err(curr.node.r);
            } else {
                /** @type {OptionValue} */
                if (curr.node instanceof NodeEq) {
                    returnOrDescend = Ok(
                        isDeepStrictEqual(curr.acc, returning.val)
                    );
                } else if (curr.node instanceof NodeNeq) {
                    returnOrDescend = Ok(
                        !isDeepStrictEqual(curr.acc, returning.val)
                    );
                } else {
                    assertNever(curr.node);
                }
            }
        } else if (curr.node instanceof NodeNeg) {
            if (returning.none) {
                returnOrDescend = Err(curr.node.node);
            } else {
                returnOrDescend = Ok(!returning.val);
            }
        } else if (curr.node instanceof NodeLit) {
            returnOrDescend = Ok(curr.node.value);
        } else if (curr.node instanceof NodeObj) {
            // eval children in the order key of entry[0], value of entry[1],
            // key of entry[1], value of entry[1], etc.
            assert(isNodeType(curr, 'Obj'));
            curr.acc ??= [];
            /** @type {(OptionValue)[]} */
            const acc = curr.acc;
            const lastEvaledEntry = acc.at(-1);
            // when cnt is 1, we return from first child, but haven't set key
            // yet, when cnt is 2 the key is present
            const didPushKeyAlready =
                curr.cntEvaledChildren && curr.cntEvaledChildren % 2 === 0;
            if (didPushKeyAlready) {
                // key is already present, push value
                assert(lastEvaledEntry);
                /** @type {[string | OptionValue]} */ (lastEvaledEntry).push(
                    returning.unwrap()
                );
            } else if (returning.some) {
                // start new entry with key
                const rawKey = returning.val;
                let key;
                switch (typeof rawKey) {
                    case 'string':
                        key = rawKey;
                        break;
                    case 'number':
                    case 'boolean':
                        key = rawKey.toString();
                        break;
                    case 'undefined':
                        key = 'undefined';
                        break;
                    case 'object':
                        key = deepRecursionRunner(optionValueStringify(rawKey));
                        break;
                    default:
                        assertNever(rawKey);
                }
                curr.acc.push([key]);
            }
            const nextEntry =
                curr.node.entries[Math.floor(curr.cntEvaledChildren / 2)];
            returnOrDescend = nextEntry
                ? Err(nextEntry[curr.cntEvaledChildren % 2])
                : Ok(Object.fromEntries(curr.acc));
        } else if (curr.node instanceof NodeIdent) {
            relevantIdents.add(curr.node.name);
            const val = vars.get(curr.node.name);
            if (!val) {
                return Err(curr.node);
            }
            returnOrDescend = Ok(val.value);
        } else if (curr.node instanceof NodeThis) {
            relevantIdents.add(varName);
            const val = vars.get(varName);
            assert(val);
            returnOrDescend = Ok(val.value);
        } else {
            assertNever(curr.node);
        }

        if (returnOrDescend.ok) {
            returning = Some(returnOrDescend.val);
            curr = curr.parent;
        } else {
            ++curr.cntEvaledChildren;
            returning = None;
            curr = {
                parent: curr,
                node: returnOrDescend.val,
                cntEvaledChildren: 0,
            };
        }
    }

    assert(returning.some);
    return Ok({ value: returning.val, relevantIdents });
}

/**
 * @param {OptionValue} optionValue
 * @returns {OptionType | "undefined"}
 */
export function getValueType(optionValue) {
    const ret =
        optionValue === null
            ? 'null'
            : Number.isInteger(optionValue)
              ? 'integer'
              : Array.isArray(optionValue)
                ? 'array'
                : typeof optionValue;
    assert(ret !== 'bigint' && ret !== 'function' && ret !== 'symbol');
    return ret;
}

/**
 * @param {OptionValue} optionValue
 * @param {(OptionType | 'undefined')[]} types
 * @returns {boolean}
 */
export function checkType(types, optionValue) {
    return types.some((optionType) => {
        switch (optionType) {
            case 'array':
                return Array.isArray(optionValue);
            case 'object':
                return (
                    typeof optionValue === 'object' &&
                    optionValue &&
                    !Array.isArray(optionValue)
                );
            case 'integer':
                return Number.isInteger(optionValue);
            case 'null':
                return optionValue === null;
            case 'undefined':
            case 'number':
            case 'string':
            case 'boolean':
                return optionType === typeof optionValue;
            default:
                assertNever(optionType);
        }
    });
}
