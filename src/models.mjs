import schemasafe from '@exodus/schemasafe';
import results from 'ts-results';
const { Err, Ok } = results;
import { LineCounter, Scalar } from 'yaml';
import yaml from 'yaml';
import assert from 'assert/strict';
import { readFile } from 'fs/promises';

import {
    indent,
    ErrorAtLocation,
    makeLocatedMsg,
    expandOnJsonSchemaError,
} from './utils.mjs';
import {
    fullParse,
    getValueType,
    checkType,
} from './constraintExpressions.mjs';
import modelSchema from '../schemas/config-model-schema.json' with { type: 'json' };

/**
 * @import { Result } from 'ts-results'
 * @import {
 *      OptionType,
 *      OptionTypeToType,
 *      NodeT
 * } from './constraintExpressions.mjs'
 * @import { Location, Warning } from './utils.mjs'
 */

export const targets = /**@type {const}*/ ([
    'pg',
    'compose',
    'api',
    'api-secret',
]);

/**
 * @typedef {typeof targets[number]} Target
 */

/**
 * @template {OptionType} [T=OptionType]
 * @typedef {object} IOption
 * @property {T[]} types
 * @property {OptionTypeToType[T]=} dfault
 * @property {Target[]} targets
 * @property {string=} pgType
 * @property {string=} description
 * @property {boolean=} optional
 * @property {NodeT=} requirement
 * @property {Scalar<string>=} requireNode
 * @property {LineCounter=} reqLc
 */
/**
 * @template {OptionType} [T=OptionType]
 */
export class Option {
    /**
     * @template {OptionType} T2
     * @param {T2} type
     * @returns {this is Option<T2>}
     */
    hasType(type) {
        /** @type {OptionType} */
        const t1 = type;
        /** @type {OptionType[]} */
        const t2 = this.types;
        return t2.includes(t1);
    }

    /**
     * @param {IOption<T>} param0
     */
    constructor({
        types,
        dfault,
        targets,
        pgType,
        description,
        optional = false,
        requirement,
        requireNode,
        reqLc,
    }) {
        this.dfault = dfault;
        this.types = types;
        this.targets = targets;
        this.pgType = pgType;
        this.description = description;
        this.optional = optional;
        this.requirement = requirement;
        this.requireNode = requireNode;
        this.reqLc = reqLc;
    }
}

class ProfileModel {
    /**
     * @param {Target[]=} restrictTargetsTo
     * @param {{ expression: NodeT, docNode: Scalar<string> & Scalar.Parsed, lineCounter:
     * LineCounter }=} requirement
     * @param {Location=} location
     */
    constructor(restrictTargetsTo, requirement, location) {
        this.restrictTargetsTo = restrictTargetsTo;
        this.requirement = requirement;
        this.location = location;
    }
}

/**
 * @typedef {object} Model
 * @property {Map<string, Option>} options
 * @property {Map<string, ProfileModel>} profiles
 */

/**
 * @param {string} modelPathOrString
 * @param {boolean=} isContent
 * @returns {Promise<[Result<{ model: Model, lineCounter: LineCounter }, Error |
 * Error[]>, warning?: Warning]>}
 */
export async function readModel(modelPathOrString, isContent) {
    const modelPath = isContent ? '<no file>' : modelPathOrString;
    const lineCounter = new LineCounter();
    let modelStr;
    if (isContent) {
        modelStr = modelPathOrString;
    } else {
        try {
            modelStr = (await readFile(modelPath)).toString();
        } catch (e) {
            assert(e instanceof Error);
            return [
                Err(
                    Error(`Could not read model at ${modelPath}: ${e.message}`)
                ),
            ];
        }
    }
    const doc = yaml.parseDocument(modelStr, { lineCounter });
    if (doc.errors.length) {
        return [
            Err(
                Error(
                    'Could not parse model:\n' +
                        doc.errors
                            .map((err) => indent(err.message, 2, true))
                            .join('\n')
                )
            ),
        ];
    }
    const modelObj = doc.toJSON();
    const modelValidator = schemasafe.validator(/** @type {*}*/ (modelSchema), {
        includeErrors: true,
        mode: 'lax',
    });
    const modelCorrect = modelValidator(modelObj);
    if (!modelCorrect) {
        assert(modelValidator.errors?.length);
        const err = modelValidator.errors[0];
        const expansion = expandOnJsonSchemaError(modelSchema, err);
        return [
            Err(
                Error(
                    `Error, model is not conform to JSON schema.\n${expansion.err}`
                )
            ),
            expansion.warning,
        ];
    }
    assert(doc.contents instanceof yaml.YAMLMap);

    /** @type {Error[]} */
    const errs = [];

    // read options
    const optionsNode = doc.contents.get('options');
    assert(optionsNode instanceof yaml.YAMLMap);
    /** @type {Model['options']} */
    const options = new Map();
    for (const option of optionsNode.items) {
        const key = option.key;
        assert(key instanceof yaml.Scalar);
        assert(typeof key.value === 'string');
        const value = option.value;
        assert(value instanceof yaml.YAMLMap);
        const optModRes = readOptionModel(
            key.value,
            value,
            modelPath,
            lineCounter
        );
        if (optModRes.err) {
            errs.push(optModRes.val);
            continue;
        }
        options.set(key.value, optModRes.val);
    }
    if (errs.length) {
        return [Err(errs)];
    }

    // read profiles
    const profilesNode = doc.contents.get('profiles');
    /** @type {Map<string, ProfileModel>} */
    const profiles = new Map();
    if (profilesNode) {
        assert(profilesNode instanceof yaml.YAMLMap);
        for (const item of profilesNode.items) {
            assert(item.value !== null);
            assert(yaml.isScalar(item.key));
            assert(typeof item.key.value === 'string');
            /** @type {Location} */
            const profileLoc = [modelPath, item.value.range[0], lineCounter];
            const profileModelRes = readProfileModel(item.value, profileLoc);
            if (profileModelRes.err) {
                errs.push(profileModelRes.val);
            } else {
                profiles.set(item.key.value, profileModelRes.val);
            }
        }
    }
    if (errs.length) {
        return [Err(errs)];
    }

    return [Ok({ model: { profiles, options }, lineCounter })];
}

/**
 * @param {string} optionName
 * @param {yaml.YAMLMap} optionNode
 * @param {string} modelPath
 * @param {LineCounter} lineCounter
 * @returns {Result<Option, Error>}
 */
function readOptionModel(optionName, optionNode, modelPath, lineCounter) {
    const vjs = optionNode.toJSON();

    /** @type {Target[]} */
    let targets;
    if ('target' in vjs) {
        targets = [vjs.target];
    } else if ('targets' in vjs) {
        targets = vjs.targets;
    } else {
        targets = ['api'];
        if ('pgType' in vjs) {
            targets.push('pg');
        }
    }
    assert.equal(targets.includes('pg'), 'pgType' in vjs);

    /** @type {OptionType[]} */
    let type;
    if ('default' in vjs) {
        const typeOfDef = getValueType(vjs.default);
        assert(typeOfDef !== 'undefined');
        if ('type' in vjs) {
            /** @type {OptionType[]} */
            type = Array.isArray(vjs.type) ? vjs.type : [vjs.type];
            if (!checkType(type, vjs.default)) {
                const dfaultNode = optionNode.get('default');
                assert(dfaultNode);

                return Err(
                    ErrorAtLocation.make(
                        `Option ${optionName}: Default value is of type ${typeOfDef}, but the option is declared with type ${type.join(' | ')}`,
                        modelPath,
                        dfaultNode.range[0],
                        lineCounter
                    )
                );
            }
        } else {
            if (typeOfDef === 'number') {
                assert(Number.isInteger(vjs.default));
                type = ['integer'];
            } else {
                type = [typeOfDef];
            }
        }
    } else {
        assert('type' in vjs);
        type = Array.isArray(vjs.type) ? vjs.type : [vjs.type];
    }

    let requirement, requireNode, reqLc;
    if ('require' in vjs) {
        assert(typeof vjs.require === 'string');
        requireNode = optionNode.get('require', true);
        assert(requireNode instanceof yaml.Scalar);
        assert(typeof requireNode.value === 'string');
        let parseRes;
        [parseRes, reqLc] = fullParse(vjs.require);
        if (parseRes.err) {
            const [errMsg, offsetInConstr] = parseRes.val;
            assert(requireNode.range);
            const { line: rLine, col: rCol } = reqLc.linePos(offsetInConstr);
            return Err(
                AggregateError(
                    [parseRes],
                    makeLocatedMsg(
                        `Error in requirement at ${rLine + 1}:${rCol + 1}: ${errMsg}`,
                        [modelPath, requireNode.range[0], lineCounter]
                    )
                )
            );
        }
        requirement = parseRes.val;
    }

    return Ok(
        new Option({
            targets,
            pgType: vjs.pgType,
            requirement: requirement,
            requireNode: /**@type {*}*/ (requireNode),
            reqLc,
            optional: vjs.optional ?? false,
            types: type,
            dfault: vjs.default,
            description: vjs.description,
        })
    );
}

/**
 * @param {yaml.ParsedNode} profileNode
 * @param {Location} profileLoc
 * @returns {Result<ProfileModel, Error>}
 */
function readProfileModel(profileNode, profileLoc) {
    if (yaml.isScalar(profileNode)) {
        assert(profileNode.value === null);
        return Ok(new ProfileModel(undefined, undefined, profileLoc));
    }
    assert(yaml.isMap(profileNode));
    const targetRestrNode = profileNode.get('restrictTargetsTo');
    assert(targetRestrNode !== null);
    let targetRestr = undefined;
    if (targetRestrNode) {
        assert(yaml.isSeq(targetRestrNode));
        targetRestr = targetRestrNode.toJSON();
        assert(
            targetRestr.every(
                /** @returns {t is Target} */ (t) =>
                    /**@type {readonly unknown[]}*/ (targets).includes(t)
            )
        );
    }

    const requireNode = profileNode.get('require', true);
    assert(requireNode !== null);
    let requirement;
    if (requireNode) {
        assert(requireNode instanceof Scalar);
        assert(typeof requireNode.value === 'string');
        assert(requireNode.range);
        const [exprRes, reqLc] = fullParse(requireNode.value);
        if (exprRes.err) {
            const { line, col } = reqLc.linePos(exprRes.val[1]);
            return Err(
                ErrorAtLocation.make(
                    `Error in constraint at ${line + 1}:${col + 1}: ${exprRes.val[0]}`,
                    profileLoc[0],
                    requireNode.range[0],
                    profileLoc[2]
                )
            );
        }
        requirement = {
            expression: exprRes.val,
            lineCounter: reqLc,
            docNode: /**@type {*}*/ (requireNode),
        };
    }
    return Ok(new ProfileModel(targetRestr, requirement, profileLoc));
}
