import results from 'ts-results';
const { Err, Ok, OkImpl } = results;

import { evalNode, checkType, getValueType } from './constraintExpressions.mjs';
import {
    beautifyPath,
    indent,
    makeLocatedMsg,
    ValueWarning,
    ValueError,
} from './utils.mjs';
import assert, { fail } from 'assert/strict';
import { isDeepStrictEqual, inspect } from 'util';

/**
 * @import { Result } from 'ts-results'
 * @import { LineCounter, Scalar } from 'yaml'
 * @import {
 *      OptionType,
 *      OptionValue,
 *      NodeIdent
 * } from './constraintExpressions.mjs'
 * @import { Model } from './models.mjs'
 * @import {
 *      Profile,
 *      ParsedOptionValue,
 ProfileWithOptLocs,
 LocatedParsedOptionValue
 * } from './configReading.mjs'
 * @import { Location, Warning } from './utils.mjs'
 */

/**
 * @typedef {{
 *  missing: void,
 *  incompType: { received: OptionType | "undefined", expected: OptionType[] },
 *  unknownOpt: undefined,
 *  brokenConstraint: { missingVar: NodeIdent, reqLc: LineCounter, offset:
 *  number  },
 *  unfulfilledConstraint: { relevantVars: Set<string>, relevantVarValues:
 *  Map<string, OptionValue>, profile: Profile, requireNode:
 *  Scalar<string> }
 * }} ResolveErrorTypeToData
 */
/** @typedef {keyof ResolveErrorTypeToData} ResolverErrorType */
/**
 * @template {ResolverErrorType} [TType=ResolverErrorType]
 */
class ResolverError extends Error {
    /**
     * @param {Location | [filename: string]} location
     * @param {string} profileName
     * @param {string} optionName
     * @param {TType} type
     * @param {ResolveErrorTypeToData[TType]} data
     * @param {ParsedOptionValue['extendedFrom']} extendedFrom
     */
    constructor(location, profileName, optionName, type, data, extendedFrom) {
        super();
        this.location = location;
        this.profileName = profileName;
        this.optionName = optionName;
        this.type = type;
        this.data = data;
        this.extendedFrom = extendedFrom;
    }
    /**
     * @template {ResolverErrorType} TType2
     * @param {TType2} typ
     * @return {this is ResolverError<TType2>}
     */
    hasType(typ) {
        return /**@satisfies {string}*/ (this.type) === typ;
    }

    /**
     * @param {ResolverError} err
     * @param {string} configPath
     * @param {string} configModelPath
     * @param {LineCounter} modelLc
     * @returns {ValueError<ResolverErrorType>}
     */
    static toError(err, configPath, configModelPath, modelLc) {
        const location = err.location;
        const optionName = err.optionName;
        const profileName = err.profileName;
        if (err.hasType('missing')) {
            return new ValueError(
                makeLocatedMsg(
                    `Profile ${profileName}: Missing value for option ${optionName}`,
                    location
                ),
                err.type
            );
        }
        if (err.hasType('incompType')) {
            return new ValueError(
                makeLocatedMsg(
                    `Profile ${profileName}: Invalid type for ${
                        optionName
                    }: Expected ${err.data.expected.join(' | ')}, received ${
                        err.data.received
                    }`,
                    location
                ),
                err.type
            );
        } else if (err.hasType('unknownOpt')) {
            return new ValueError(
                makeLocatedMsg(
                    `Profile ${profileName}: Unknown option ${optionName}`,
                    location
                ),
                err.type
            );
        } else if (err.hasType('brokenConstraint')) {
            const { line, col } = err.data.reqLc.linePos(err.data.offset);
            return new ValueError(
                makeLocatedMsg(
                    `While evaluating profile ${profileName} on ${beautifyPath(
                        configPath
                    )}: Error at ${line + 1}:${col + 1} of requirement on ${
                        optionName
                    }, option ${err.data.missingVar.name} is not defined`,
                    location
                ),
                err.type
            );
        } else if (err.hasType('unfulfilledConstraint')) {
            const otherOptions = relevantVarsHint(
                err.data.relevantVars,
                err.data.profile.optionValues
            );
            return new ValueError(
                makeLocatedMsg(
                    `Profile ${profileName}: Constraint on ${optionName} is not fulfilled${otherOptions}
  ${indent(constraintHint(err.data.requireNode, modelLc, configModelPath, 'option', optionName), 2)}`,
                    location
                ),
                err.type
            );
        } else {
            return fail();
        }
    }
}

/**
 * @param {[name: string, offset: number, ProfileWithOptLocs][]} profiles
 * @param {Model} model
 * @param {LineCounter} configLc
 * @param {LineCounter} modelLc
 * @param {string} configPath
 * @param {string} configModelPath
 * @param {string[] | undefined} profileSelection
 * @returns {Result<[name: string, offset: number, Profile][], ValueError<ResolverErrorType>[]>}
 */
export function resolveAndCheckProfiles(
    profiles,
    model,
    modelLc,
    configLc,
    configPath,
    configModelPath,
    profileSelection
) {
    /** @type {[name: string, offset: number, Profile][]} */
    const locatedProfiles = [];
    /** @type {ResolverError[]} */
    const errs = [];
    for (const [profileName, profileOffset, profileWithLocs] of profiles) {
        const initialErrsLength = errs.length;
        /** @type {Profile} */
        const profileToPopulate = {
            optionValues: new Map(profileWithLocs.optionValues.entries()),
            mixin: profileWithLocs.mixin,
        };
        locatedProfiles.push([profileName, profileOffset, profileToPopulate]);
        const surplusOptions = new Map(profileWithLocs.optionValues.entries());
        // set defaults (and undefined for ommitted optional options)
        const resolveRes = resolveOptions({
            configLc,
            configPath,
            errs,
            model,
            profileName,
            profileOffset,
            profileToPopulate,
            profileWithLocs,
            surplusOptions,
        });
        if (resolveRes.err) {
            errs.push(resolveRes.val);
        }
        if (surplusOptions.size) {
            errs.push(
                ...[...surplusOptions].map(
                    ([optionName, { location, extendedFrom }]) =>
                        new ResolverError(
                            location,
                            profileName,
                            optionName,
                            'unknownOpt',
                            undefined,
                            extendedFrom
                        )
                )
            );
        }
        if (
            errs.length > initialErrsLength ||
            (profileToPopulate.mixin &&
                !profileSelection?.includes(profileName))
        ) {
            // don't check constraints when there are other errors already nor
            // check constraints on mixins that weren't explicitly specified
            continue;
        }
        // check constraints
        checkOptionConstraints(
            profileToPopulate,
            model,
            profileName,
            configPath,
            configModelPath,
            modelLc,
            errs
        );
    }
    /** @type {ValueError<ResolverErrorType>[]} */
    const retErrs = [];
    // Filter out errors like the following
    // development: { options: { OPTION1: 1 } }
    // test: { extends: [development] }
    // If there's an error on OPTION1 in development, there's probably one of
    // OPTION1 in test too, but that's just noise to the user.
    /**
     * @type {<T1 extends ResolverErrorType>(child: ResolverError<T1>,
     * parent: ResolverError) => parent is ResolverError<T1>}
     */
    const firstFilter = (child, parent) =>
        parent.hasType(child.type) && // has same type
        child.extendedFrom?.configFile === parent.location[0] && // is extended from err2's option
        parent.profileName === child.extendedFrom?.profileName &&
        parent.optionName === child.optionName;
    for (const err of errs) {
        let doPush = false;
        if (err.hasType('missing')) {
            doPush = !errs.some((other) => firstFilter(err, other));
        } else if (err.hasType('incompType')) {
            doPush = !errs.some(
                (other) =>
                    firstFilter(err, other) &&
                    err.data.received === other.data.received
            );
        } else if (err.hasType('unknownOpt')) {
            doPush = !errs.some((other) => firstFilter(err, other));
        } else if (err.hasType('brokenConstraint')) {
            doPush = !errs.some(
                (other) =>
                    firstFilter(err, other) &&
                    err.data.missingVar.name === other.data.missingVar.name
            );
        } else if (err.hasType('unfulfilledConstraint')) {
            doPush = !errs.some(
                (other) =>
                    firstFilter(err, other) &&
                    isDeepStrictEqual(
                        err.data.relevantVarValues,
                        other.data.relevantVarValues
                    )
            );
        } else {
            fail();
        }
        if (doPush) {
            retErrs.push(
                ResolverError.toError(err, configPath, configModelPath, modelLc)
            );
        }
    }

    return retErrs.length ? Err(retErrs) : Ok(locatedProfiles);
}

/**
 * Populates profileToPopulate with defaults and undefined for missing but
 * optional options. Also checks types for defined options (defaults are already
 * check in readModel).
 * @param {Object} param0
 * @param {Model} param0.model
 * @param {ProfileWithOptLocs} param0.profileWithLocs
 * @param {Profile} param0.profileToPopulate
 * @param {string} param0.profileName
 * @param {number} param0.profileOffset
 * @param {string} param0.configPath
 * @param {LineCounter} param0.configLc
 * @param {Map<string, LocatedParsedOptionValue>} param0.surplusOptions
 * @param {ResolverError[]} param0.errs
 * @returns {Result<void, ResolverError>}
 */
function resolveOptions({
    model,
    profileWithLocs,
    profileToPopulate,
    profileName,
    profileOffset,
    configPath,
    configLc,
    surplusOptions,
    errs,
}) {
    for (const [optionName, option] of model.options.entries()) {
        /** @type {ParsedOptionValue=} */
        let value = profileWithLocs.optionValues.get(optionName);
        if (!value) {
            value = { value: option.dfault };
            if (option.dfault !== undefined) {
                profileToPopulate.optionValues.set(optionName, value);
            } else if (option.optional) {
                value = { value: undefined };
                profileToPopulate.optionValues.set(optionName, value);
            } else {
                errs.push(
                    new ResolverError(
                        [configPath, profileOffset, configLc],
                        profileName,
                        optionName,
                        'missing',
                        undefined,
                        undefined
                    )
                );
            }
        } else {
            assert(value.location);
            surplusOptions.delete(optionName);
            const optionValue = value.value;
            if (!checkType(option.types, optionValue)) {
                const actualType = getValueType(optionValue);
                errs.push(
                    new ResolverError(
                        value.location,
                        profileName,
                        optionName,
                        'incompType',
                        { received: actualType, expected: option.types },
                        value.extendedFrom
                    )
                );
            }
        }
    }
    return OkImpl.EMPTY;
}

/**
 * @param {Profile} profileToPopulate
 * @param {Model} model
 * @param {string} profileName
 * @param {string} configPath
 * @param {string} configModelPath
 * @param {LineCounter} modelLc
 * @param {ResolverError[]} errs
 * @returns {void}
 */
function checkOptionConstraints(
    profileToPopulate,
    model,
    profileName,
    configPath,
    configModelPath,
    modelLc,
    errs
) {
    for (const [optionName, option] of model.options.entries()) {
        if (!option.requirement) {
            continue;
        }
        let value = profileToPopulate.optionValues.get(optionName);
        assert(value);
        assert(option.requireNode !== undefined);
        assert(option.requireNode.range);
        assert(option.reqLc);
        const evalRes = evalNode(
            option.requirement,
            profileToPopulate.optionValues,
            optionName
        );
        if (evalRes.err) {
            errs.push(
                new ResolverError(
                    [configModelPath, option.requireNode.range[0], modelLc],
                    profileName,
                    optionName,
                    'brokenConstraint',
                    {
                        missingVar: evalRes.val,
                        offset: evalRes.val.offset,
                        reqLc: option.reqLc,
                    },
                    value.extendedFrom
                )
            );
            continue;
        }
        if (evalRes.val.value) {
            continue;
        }
        assert(option.requireNode !== undefined);
        assert(option.requireNode.range);
        errs.push(
            new ResolverError(
                value.location ?? [configPath],
                profileName,
                optionName,
                'unfulfilledConstraint',
                {
                    relevantVars: evalRes.val.relevantIdents,
                    profile: profileToPopulate,
                    requireNode: option.requireNode,
                    relevantVarValues: new Map(
                        [...evalRes.val.relevantIdents].map((name) => [
                            name,
                            profileToPopulate.optionValues.get(name)?.value ??
                                fail(),
                        ])
                    ),
                },
                value.extendedFrom
            )
        );
    }
}

/**
 * @param {Scalar<string>} requireNode
 * @param {LineCounter} modelLc
 * @param {string} configModelPath
 * @param {string} term
 * @param {string} definitionObject
 */
function constraintHint(
    requireNode,
    modelLc,
    configModelPath,
    term,
    definitionObject
) {
    assert(requireNode.range);
    const { line, col } = modelLc.linePos(requireNode.range[0]);
    const ret = `\
Hint: Constraint is defined at ${configModelPath}:${line}:${col} on ${term} ${definitionObject} as
  ${indent(requireNode.value, 2)}`;
    return ret;
}

/**
 * @param {Map<string, { value: OptionValue }>} varVals
 * @param {Set<string>} relevantVars
 * @returns {string}
 */
function relevantVarsHint(relevantVars, varVals) {
    let otherOptions = '';
    for (const ident of [...relevantVars].sort()) {
        if (otherOptions) {
            otherOptions += '\n';
        }
        const val = varVals.get(ident);
        assert(val);
        otherOptions += `${ident} = ${inspect(val.value, {
            sorted: true,
        })}`;
    }
    if (otherOptions) {
        otherOptions =
            '\n  Critical option values:\n' + indent(otherOptions, 4, true);
    }
    return otherOptions;
}

/**
 * @param {Model} model
 * @param {[profileName: string, { mixin: boolean }, Location][]} profiles
 * profile may be undefined if it wasn't actually assembled and it's only in
 * profiles to note that it is defined for the constraints.
 * @param {string} modelPath
 * @param {LineCounter} modelLc
 * @param {string} configPath
 * @param {string[]=} profileSelection
 * @returns {[Result<void, ValueError<'brokenProfileConstraint' |
 * 'unfulfilledProfileConstraint'>[]>, Warning[]]}
 */
export function checkProfileConstraints(
    model,
    profiles,
    modelPath,
    modelLc,
    configPath,
    profileSelection
) {
    const warnings = [];
    // set <profileName>=<occurs in profiles> for each profile in the model
    const evalVars = new Map(
        [...model.profiles].map(([profileName]) => [
            profileName,
            {
                value: profiles.some(
                    ([otherPName]) => otherPName === profileName
                ),
            },
        ])
    );
    const errs = [];
    // all these profiles must be declared in the model
    const surplusProfileNames = new Set(
        profiles
            .filter(
                ([name, profile]) =>
                    !profile.mixin && !profileSelection?.includes(name)
            )
            .map(([name]) => name)
    );
    for (const [profileName, profileModel] of model.profiles.entries()) {
        surplusProfileNames.delete(profileName);
        if (!profileModel.requirement) {
            continue;
        }
        const evalRes = evalNode(
            profileModel.requirement.expression,
            evalVars,
            profileName
        );
        if (evalRes.err) {
            errs.push(
                new ValueError(
                    makeLocatedMsg(
                        `Constraint declared on profile ${profileName} references ${evalRes.val.name}, which isn't defined`,
                        [modelPath, evalRes.val.offset, modelLc]
                    ),
                    /**@type {const}*/ ('brokenProfileConstraint')
                )
            );
            continue;
        }
        const { value: evaluation, relevantIdents } = evalRes.val;
        if (evaluation) {
            continue;
        }
        const otherOptions = relevantVarsHint(relevantIdents, evalVars);
        errs.push(
            new ValueError(
                makeLocatedMsg(
                    `Constraint on profile ${profileName} is not fulfilled${otherOptions}
  ${indent(constraintHint(profileModel.requirement.docNode, modelLc, modelPath, 'profile', profileName), 2)}`,
                    [configPath]
                ),
                /**@type {const}*/ ('unfulfilledProfileConstraint')
            )
        );
    }
    for (const surplus of surplusProfileNames) {
        const profile = profiles.find(([name]) => name === surplus) ?? fail();
        warnings.push(
            new ValueWarning(
                makeLocatedMsg(
                    `Config file defines profile ${surplus}, which isn't declared in the config model`,
                    profile[2]
                ),
                404
            )
        );
        continue;
    }
    return [errs.length ? Err(errs) : OkImpl.EMPTY, warnings];
}
