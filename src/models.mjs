import schemasafe from '@exodus/schemasafe';
import { Err, Ok } from './ts-results.cjs';
import { isMap, isScalar, LineCounter, Scalar } from 'yaml';
import yaml from 'yaml';
import assert, { fail } from 'assert/strict';
import { readFile } from 'fs/promises';

import {
    indent,
    makeLocatedMsg,
    expandOnJsonSchemaError,
    safeAs,
    naturalLangEnumerate,
    arrayWrap,
    ValueError,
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

export const targetKinds = /**@type {const}*/ ([
    'dotenv',
    'compose-dotenv',
    'postgres',
]);
/**
 * @typedef {typeof targetKinds[number]} TargetKind
 */

/**
 * @typedef {object} Target
 * @property {string} name
 * @property {TargetKind} kind
 * @property {boolean} isDefault
 * @property {string=} description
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
 * @property {Map<string, Target>} targets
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

    const targets = readTargets(doc.contents);
    const targetArr = [...targets.values()];
    const pgTargets = targetArr.filter((t) => t.kind === 'postgres');
    const uniquePgTarget = pgTargets.length === 1 ? pgTargets[0] : undefined;
    const defaultTargets = targetArr.filter((t) => t.isDefault);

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
            lineCounter,
            targets,
            uniquePgTarget,
            defaultTargets
        );
        if (optModRes.err) {
            errs.push(...arrayWrap(optModRes.val));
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
            const profileModelRes = readProfileModel(
                item.key.value,
                item.value,
                profileLoc,
                targets
            );
            if (profileModelRes.err) {
                errs.push(...profileModelRes.val);
            } else {
                profiles.set(item.key.value, profileModelRes.val);
            }
        }
    }
    if (errs.length) {
        return [Err(errs)];
    }

    return [Ok({ model: { profiles, options, targets }, lineCounter })];
}

/**
 * @param {yaml.YAMLMap.Parsed<yaml.ParsedNode, yaml.ParsedNode | null>} rootNode
 * @returns {Map<string, Target>} map from target.name to target
 */
function readTargets(rootNode) {
    const targetsNode = rootNode.get('targets');
    assert(targetsNode !== null);
    if (targetsNode === undefined) {
        return new Map();
    }
    /** @type {Map<string, Target>} */
    const targets = new Map();
    assert(isMap(targetsNode));
    for (const item of targetsNode.items) {
        const key = item.key;
        const value = item.value;
        assert(isScalar(key));
        assert(isMap(value));
        assert(typeof key.value === 'string');

        const kind = value.get('kind');
        // the types are wrong, so we avoid the type assertion
        assert.equal(typeof kind, 'string');
        assert(
            /**@type {typeof safeAs<readonly string[]>}*/ (safeAs)(
                targetKinds
            ).includes(/**@type {*}*/ (kind))
        );
        const dfault = value.get('isDefault') ?? false;
        targets.set(key.value, {
            name: key.value,
            kind: /**@type {*}*/ (kind),
            isDefault: /**@type {*}*/ (dfault),
        });
    }
    return targets;
}

/**
 * @param {string} optionName
 * @param {yaml.YAMLMap.Parsed} optionNode
 * @param {string} modelPath
 * @param {LineCounter} lineCounter
 * @param {Map<string, Target>} declTargets
 * @param {Target | undefined} uniquePgTarget
 * @param {Target[]} defaultTargets
 * @returns {Result<Option, Error | Error[]>}
 */
function readOptionModel(
    optionName,
    optionNode,
    modelPath,
    lineCounter,
    declTargets,
    uniquePgTarget,
    defaultTargets
) {
    const vjs = optionNode.toJSON();

    /** @type {Target[]} */
    let targets = [];
    if ('target' in vjs || 'targets' in vjs) {
        const [targetStrs, targetKey] = vjs.targets
            ? [vjs.targets, 'targets']
            : [[vjs.target], 'target'];
        /** @type {string[]} */
        const invTargetStrs = [];
        for (const str of targetStrs) {
            const target = declTargets.get(str);
            if (!target) {
                invTargetStrs.push(str);
            } else {
                targets.push(target);
            }
        }
        if (invTargetStrs.length) {
            return Err(
                new ValueError(
                    makeLocatedMsg(
                        `Option ${optionName}: ` +
                            invalidTargetsMessage(invTargetStrs),
                        [
                            modelPath,
                            (optionNode.get(targetKey, true)?.range ??
                                fail())[0],
                            lineCounter,
                        ]
                    ),
                    'option-invalid-target'
                )
            );
        }
        const hasPgTarget = targets.some((t) => t.kind === 'postgres');
        if ('pgType' in vjs !== hasPgTarget) {
            return Err(
                new ValueError(
                    makeLocatedMsg(
                        `Option ${optionName}: pgType must be specified if and only if a target of kind \`postgres\` is specified.`,
                        [
                            modelPath,
                            optionNode.get(targetKey, true)?.range?.[0] ??
                                fail(),
                            lineCounter,
                        ]
                    ),
                    'option-pgtype-pg-target-mismatch'
                )
            );
        }
    } else {
        targets = [...defaultTargets];
        if ('pgType' in vjs) {
            if (!uniquePgTarget) {
                return Err(
                    new ValueError(
                        makeLocatedMsg(
                            `Option ${optionName}: pgType was specified, but no target of kind \`postgres\` was specified and there isn't a unique candidate.`,
                            [
                                modelPath,
                                ((optionNode.get('pgType', true) ?? fail())
                                    .range ?? fail())[0],
                                lineCounter,
                            ]
                        ),
                        'option-cant-infer-postgres-target'
                    )
                );
            }
            targets.push(uniquePgTarget);
        }
    }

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
                    new ValueError(
                        makeLocatedMsg(
                            `Option ${optionName}: Default value is of type ${typeOfDef}, but the option is declared with type ${type.join(' | ')}`,
                            [modelPath, dfaultNode.range[0], lineCounter]
                        ),
                        'option-default-with-incomp-type'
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
                new ValueError(
                    makeLocatedMsg(
                        `Error in requirement at ${rLine + 1}:${rCol + 1}: ${errMsg}`,
                        [modelPath, requireNode.range[0], lineCounter]
                    ),
                    'option-requirement-syntax',
                    { cause: parseRes.val }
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
 * @param {string} profileName
 * @param {yaml.ParsedNode} profileNode
 * @param {Location} profileLoc
 * @param {Map<string, Target>} declTargets
 * @returns {Result<ProfileModel, Error[]>}
 */
function readProfileModel(profileName, profileNode, profileLoc, declTargets) {
    /** @type {Error[]} */
    const errs = [];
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
        const targetRestrStrs = targetRestrNode.toJSON();
        targetRestr = [];
        const invalidTargetStrs = [];
        for (const str of targetRestrStrs) {
            assert(typeof str === 'string');
            const target = declTargets.get(str);
            if (target) {
                targetRestr.push(target);
            } else {
                invalidTargetStrs.push(str);
            }
        }
        if (invalidTargetStrs.length) {
            errs.push(
                new ValueError(
                    makeLocatedMsg(
                        `Profile ${profileName}: ` +
                            invalidTargetsMessage(invalidTargetStrs),
                        [profileLoc[0], targetRestrNode.range[0], profileLoc[2]]
                    ),
                    'profile-invalid-target'
                )
            );
        }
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
            errs.push(
                new ValueError(
                    makeLocatedMsg(
                        `Profile ${profileName}: Error in constraint at ${line + 1}:${col + 1}: ${exprRes.val[0]}`,
                        [profileLoc[0], requireNode.range[0], profileLoc[2]]
                    ),
                    'profile-broken-constraint'
                )
            );
        } else {
            requirement = {
                expression: exprRes.val,
                lineCounter: reqLc,
                docNode: /**@type {*}*/ (requireNode),
            };
        }
    }
    if (errs.length) {
        return Err(errs);
    } else {
        return Ok(new ProfileModel(targetRestr, requirement, profileLoc));
    }
}

/**
 * @param {string[]} invTargetStrs
 * @returns {string}
 */
function invalidTargetsMessage(invTargetStrs) {
    const plural = invTargetStrs.length > 1 ? 's' : '';
    return `Target${plural} ${naturalLangEnumerate(invTargetStrs, 'and')} ${plural ? 'are' : 'is'} not defined.`;
}
