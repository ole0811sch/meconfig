import assert, { fail } from 'assert/strict';
import path from 'path';
import * as results from './ts-results.cjs';
import { Err, Ok } from './ts-results.cjs';
import * as util from 'node:util';

/**
 * @import { LineCounter } from 'yaml'
 * @import { Result } from 'ts-results'
 * @import { ValidationError } from '@exodus/schemasafe'
 * @import { OptionValue } from './constraintExpressions.mjs'
 */

/** @typedef {[file: string, offset: number, LineCounter]} Location */
/** @typedef {[file: string]} FileLocation */

export const cwd = path.normalize(process.cwd());

/**
 * @param {never} _
 * @returns {never}
 */
export function assertNever(_) {
    assert(false);
}

/**
 * @param {string} str string whose lines to indent
 * @param {number} by how many spaces
 * @param {boolean=} first ident first line?
 */
export function indent(str, by, first) {
    return str
        .split('\n')
        .map((l, idx) => (first || idx ? ' '.repeat(by) + l : l))
        .join('\n');
}

/**
 * @param {string} otherPath
 * @param {{ dontUseRelativeIndicator?: boolean }=} opts
 *  useRelativeIndicator: Whether to start relative paths with ./ (or .\)
 * @returns {string}
 */
export function beautifyPath(otherPath, opts) {
    let formatted;
    otherPath = path.normalize(otherPath);
    if (
        otherPath.startsWith(cwd) &&
        (otherPath.length === cwd.length || otherPath[cwd.length] === path.sep)
    ) {
        // make relative
        formatted = path.normalize(path.relative(cwd, otherPath));
    } else {
        formatted = otherPath;
    }
    if (!path.isAbsolute(formatted)) {
        if (formatted[0] === '.') {
            if (
                opts?.dontUseRelativeIndicator &&
                formatted.startsWith('.' + path.sep)
            ) {
                formatted = formatted.slice(1 + path.sep.length);
            }
        } else {
            if (!opts?.dontUseRelativeIndicator) {
                formatted = '.' + path.sep + formatted;
            }
        }
    }
    return formatted;
}

/**
 * @param {string} msg
 * @param {Location | [filename: string]} location
 */
export function makeLocatedMsg(msg, [fname, offset, lc]) {
    const formattedFname = beautifyPath(fname);
    if (offset !== undefined && lc) {
        const { line, col } = lc.linePos(offset);
        return `${formattedFname}:${line}:${col}: ${msg}`;
    } else {
        return `${formattedFname}: ${msg}`;
    }
}

export class ErrorAtLocation extends Error {
    /**
     * @param {string} msg
     * @param {string} file
     * @param {number=} offset
     * @param {LineCounter=} lc
     */
    static make(msg, file, offset, lc) {
        return new ErrorAtLocation(
            makeLocatedMsg(
                msg,
                offset !== undefined && lc ? [file, offset, lc] : [file]
            )
        );
    }
    /**
     * @param {string} msg
     * @param {[string, number, LineCounter] | [string]} location
     */
    static makeArr(msg, location) {
        return new ErrorAtLocation(makeLocatedMsg(msg, location));
    }
}

/**
 * Given list=[str1, str2, str3] returns `${str1}, ${str2}, ${conj} ${str3}`.
 * The last comma is only present if oxford is specified.
 * @param {string} conj
 * @param {string[]} list
 * @param {boolean=} oxford Use oxford comma
 * @returns {string}
 */
export function naturalLangEnumerate(list, conj, oxford) {
    let str = '';
    for (let i = 0; i < list.length; ++i) {
        if (i > 0) {
            if (i === list.length - 1) {
                // last element
                str += `${oxford ? ',' : ''} ${conj} ${list[i]}`;
            } else {
                str += `, ${list[i]}`;
            }
        } else {
            str += list[i];
        }
    }
    return str;
}

export class Warning {
    /** @type {string} */
    // @ts-expect-error -- is set by Error.captureStackTrace
    stack;
    /**
     * @param {string} msg
     */
    constructor(msg) {
        this.message = msg;
        Error.captureStackTrace(this, Warning);
    }

    /**
     * @returns {Error}
     */
    upgrade() {
        const err = Error(this.message);
        err.stack = this.stack;
        return err;
    }

    /**
     * @param {Error} err
     * @returns {Warning}
     */
    static downgrade(err) {
        const warning = new Warning(err.message);
        if (err.stack !== undefined) {
            warning.stack = err.stack;
        }
        return warning;
    }
}

/**
 * @template T
 */
export class ValueWarning extends Warning {
    /**
     * @param {string} msg
     * @param {T} value
     */
    constructor(msg, value) {
        super(msg);
        this.value = value;
    }
}

/**
 * @template T
 */
export class ValueError extends Error {
    /**
     * @param {string} msg
     * @param {T} value
     * @param {ErrorOptions=} options
     */
    constructor(msg, value, options) {
        super(msg, options);
        this.value = value;
    }
}

/**
 * @template T
 * @param {T} t
 * @returns {T}
 */
export function safeAs(t) {
    return t;
}

/**
 * @template {object} O
 * @extends {Map<keyof O, O[keyof O]>}
 */
export class OMap extends Map {
    /**
     * @template {object} O
     * @typedef {{ [K in keyof O]: [K, O[K]] }[keyof O]} Entry
     * @typedef {{ [K in keyof O]: [O[K], K] }[keyof O]} RevEntry
     * @typedef {{ [K in keyof O]: readonly [K, O[K]] }[keyof O]} ReadonlyEntry
     */
    /**
     * @param {Iterable<ReadonlyEntry<O>> | O &
     * Record<string, unknown>} arrOrObj
     */
    constructor(arrOrObj) {
        if (Symbol.iterator in arrOrObj) {
            super(/**@type {*}*/ (arrOrObj));
        } else {
            super(/**@type {*}*/ (Object.entries(arrOrObj)));
        }
    }
    /**
     * @template {keyof O} K
     * @param {K} k
     * @returns {O[K]}
     * @override
     */
    get(k) {
        return /**@type {*}*/ (super.get(k));
    }

    /**
     * @template {keyof O} K
     * @param {K} k
     * @param {O[K]} v
     * @returns {this}
     * @override
     */
    set(k, v) {
        return super.set(k, v);
    }

    /**
     * @returns {MapIterator<Entry<O>>}
     * @override
     */
    entries() {
        return /**@type {*}*/ (super.entries());
    }

    /**
     * @template This, MapThis
     * @template {object} O
     * @typedef {(
     *  this: This,
     *  args: (Entry<O> extends infer Aux
     *      ? Aux extends [infer K, infer V]
     *          ? { value: V, key: K }
     *          : never
     *      : never
     *  ) & { map: MapThis }) => void} ForEachCallback
     */
    /**
     * @template [This=undefined]
     * @param {[callbackfn: ForEachCallback<This, this, O>, thisArg: This] |
     * [callbackfn: ForEachCallback<undefined, this, O>]} args
     */
    forEach2(...args) {
        const [callbackfn, thisArg] = args;
        return super.forEach(/**@type {*}*/ (callbackfn), thisArg);
    }
}

/**
 * @template M
 * @template K
 * @typedef {[M] extends [OMap<infer O extends object>]
 *  ? [K] extends [keyof O]
 *      ? O[K]
 *      : never
 *  : never} OMapGet
 */

/**
 * @template M
 * @typedef {[M] extends [Map<infer _, infer V>] ? V : never} MapValue
 */

/**
 * @template {object} O
 * @param {typeof Symbol.iterator extends keyof O ? never : O & Record<string, unknown>} o
 * @returns {OMap<O>}
 */
export function o2m(o) {
    return new /**@type {typeof OMap<O>}*/ (OMap)(o);
}

/**
 * Imagine an directed graph with ordered children with the node sets
 * corresponding to the $ref nodes and the children of v are the $refs
 * encountered while following resolving v's path (where we only count the
 * top-level $refs, e.g. if v points to #/a/b/c and #/a is a $ref then #/a is
 * the first child of v, but we ignore the $refs occurring on the #/a's own path
 * and only potentially have #/a/b and/or #/a/b/c as children). Then this
 * algorithm corresponds to a DFS on this graph.
 * @param {OptionValue} json
 * @param {string} pathStr
 * @param {Map<object, string[]>} active Map from active nodes in the DFS to the
 * direct path from root
 * @returns {Result<{ value: OptionValue, absolutePath: string[],
 * logicalParents: OptionValue[] }, Error>}
 */
export function followJsonPath(json, pathStr, active = new Map()) {
    const path = pathStr.split('/');
    if (path[0] !== '#') {
        return Err(Error(`Unsupport JSON link '${pathStr}'`));
    }
    /** @type {OptionValue[]} */
    const logicalParents = [];
    /** @type {OptionValue} */
    let curr = { '#': json };
    /** @type {string[]} */
    let absolutePath = [];
    for (let pathIdx = 0; pathIdx < path.length; ++pathIdx) {
        const seg = path[pathIdx];
        const currPath = () => path.slice(0, pathIdx).join('/');
        if (typeof curr !== 'object' || curr === null) {
            return Err(
                Error(
                    `${currPath()} is not a mapping or sequence (trying to access ${seg})`
                )
            );
        }
        if (!Object.hasOwn(curr, seg)) {
            return Err(Error(`${currPath()} does not have key ${seg}`));
        }
        const prevCurr = curr;
        curr = /**@type {*}*/ (prevCurr)[seg];
        absolutePath.push(seg);
        if (typeof curr === 'string' && seg === '$ref') {
            if (active.has(prevCurr)) {
                let activePaths = [];
                for (const activePath of active.values()) {
                    activePaths.push(activePath.join('/'));
                }
                return Err(
                    Error(
                        `Path is recursive ($ref node chain ${activePaths.join(' -> ')} leads back to ${absolutePath.join('/')})`
                    )
                );
            }
            active.set(prevCurr, absolutePath);
            const subRes = followJsonPath(json, curr, active);
            if (subRes.err) {
                return subRes;
            }
            active.delete(prevCurr);
            absolutePath = subRes.val.absolutePath;
            curr = subRes.val.value;
        }
        logicalParents.push(curr);
    }
    return Ok({ value: curr, absolutePath, logicalParents });
}

/**
 * Looks for the deepest object with "errorMessage" key in the "logical" path
 * (i.e., not the absolute path)
 * @param {OptionValue} schema
 * @param {ValidationError} err
 * @returns {{ err: string, warning?: Warning }}
 */
export function expandOnJsonSchemaError(schema, err) {
    const folRes = followJsonPath(schema, err.keywordLocation);
    const basic = `\
  Failed sub-schema: ${err.keywordLocation}
  Error path in model: ${err.instanceLocation}`;
    if (folRes.err) {
        return {
            err: basic,
            warning: Warning.downgrade(folRes.val),
        };
    }
    const logicalParents = folRes.val.logicalParents;
    for (let i = logicalParents.length - 1; i >= 0; --i) {
        const curr = logicalParents[i];
        if (
            typeof curr === 'object' &&
            curr !== null &&
            'errorMessage' in curr &&
            typeof curr.errorMessage === 'string'
        ) {
            return { err: `  Hint: ${curr.errorMessage}\n${basic}` };
        }
    }
    return { err: basic };
}

/**
 * @template T
 * @template [TRet=T]
 * @typedef {Iterator<Frame<T, T>, TRet, T>} Frame
 */

/**
 * @template T
 * @template {T} [TRet=T]
 * @param {Frame<T, TRet>} frame
 * @returns {TRet}
 */
export function deepRecursionRunner(frame) {
    /** @type {Frame<T>[]} */
    const stack = [frame];
    /** @type {results.Option<T>} */
    let returning = results.None;
    let top;
    while ((top = stack.at(-1))) {
        /** @type {IteratorResult<Frame<T>, T>} */
        const yielded = returning.none ? top.next() : top.next(returning.val);
        if (yielded.done) {
            stack.pop();
            returning = results.Some(yielded.value);
        } else {
            stack.push(yielded.value);
        }
    }
    // this is safe: we only pop when we also set returning
    assert(returning.some);
    // this is safe: stack[0] was `frame`, which returns TRet
    return /**@type {TRet}*/ (returning.val);
}

/**
 * @template T
 * @param {T extends unknown[] ? never : T | T[]} v
 * @returns {T[]}
 */
export function arrayWrap(v) {
    const v2 = /**@type {T | T[]}*/ (v);
    return Array.isArray(v2) ? v2 : [v2];
}

/**
 * @template T
 * @param {T extends unknown[] ? never : T | T[]} v
 * @returns {T}
 */
export function arrayUnwrap(v) {
    const v2 = /**@type {T | T[]}*/ (v);
    return Array.isArray(v2) ? (v2.length ? v2[0] : fail()) : v2;
}

export const styleText =
    util.styleText ??
    /**
     * @param {unknown} _1
     * @param {string} text
     * @param {unknown=} _2
     */
    ((_1, text, _2) => text);
