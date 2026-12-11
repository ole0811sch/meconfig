import { Err, Ok, OkImpl } from './ts-results.cjs';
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
 *      ProfileWithOptLocs,
 *      ParsedOrResolvedOptionValue,
 *      ProfileUri
 * } from './configReading.mjs'
 * @import { Location, Warning } from './utils.mjs'
 */

/**
 * @typedef { typeof ResolverErrorMissing
 * | typeof ResolverErrorIncompType
 * | typeof ResolverErrorUnknownOpt
 * | typeof ResolverErrorBrokenConstraint
 * | typeof ResolverErrorUnfulfilledConstraint
 * } ResolverErrorCtor
 */

export class ResolverError extends Error {
    /**
     * @param {Location} location
     * @param {string} profileName
     * @param {string} optionName
     * @protected
     */
    constructor(location, profileName, optionName) {
        super();
        this.location = location;
        this.profileName = profileName;
        this.optionName = optionName;
    }

    /**
     * @returns {ValueError<ResolverErrorCtor>}
     */
    toError() {
        return fail();
    }

    /**
     * @param {ResolverError} supr
     */
    isExtendedFrom(supr) {
        void supr;
        return false;
    }
}

export class ResolverErrorMissing extends ResolverError {
    /**
     * @param {Location} location
     * @param {string} profileName
     * @param {string} optionName
     */
    constructor(location, profileName, optionName) {
        super(location, profileName, optionName);
    }

    /** @override */
    toError() {
        return new ValueError(
            makeLocatedMsg(
                `Profile ${this.profileName}: Missing value for option ${this.optionName}`,
                this.location
            ),
            ResolverErrorMissing
        );
    }
    /**
     * @override
     * @param {ResolverError} supr
     */
    isExtendedFrom(supr) {
        void supr;
        return false;
    }
}

export class ResolverErrorWithOption extends ResolverError {
    /**
     * @param {string} profileName
     * @param {string} optionName
     * @param {ParsedOrResolvedOptionValue} optVal
     */
    constructor(profileName, optionName, optVal) {
        super(optVal.location, profileName, optionName);
        this.optVal = optVal;
    }

    /**
     * @override
     * @param {ResolverError} supr
     * @returns {boolean}
     */
    isExtendedFrom(supr) {
        return (
            supr !== this &&
            supr.constructor === this.constructor &&
            supr instanceof ResolverErrorWithOption && // for type inference
            this.optVal.type === 'inherited' &&
            this.optVal.extendedFrom.configFile === supr.optVal.location[0] &&
            this.optVal.extendedFrom.profileName === supr.profileName &&
            this.optionName === supr.optionName
        );
    }
}

export class ResolverErrorIncompType extends ResolverErrorWithOption {
    /**
     * @param {string} profileName
     * @param {string} optionName
     * @param {ParsedOrResolvedOptionValue} optVal
     * @param {OptionType | "undefined"} received
     * @param {OptionType[]} expected
     */
    constructor(profileName, optionName, optVal, received, expected) {
        super(profileName, optionName, optVal);
        this.received = received;
        this.expected = expected;
    }

    /** @override */
    toError() {
        return new ValueError(
            makeLocatedMsg(
                `Profile ${this.profileName}: Invalid type for ${
                    this.optionName
                }: Expected ${this.expected.join(' | ')}, received ${
                    this.received
                }`,
                this.location
            ),
            ResolverErrorIncompType
        );
    }
    /**
     * @override
     * @param {ResolverError} supr
     * @returns {boolean}
     */
    isExtendedFrom(supr) {
        return (
            super.isExtendedFrom(supr) &&
            supr instanceof ResolverErrorIncompType &&
            supr.received === this.received
        );
    }
}

export class ResolverErrorUnknownOpt extends ResolverErrorWithOption {
    /**
     * @param {string} profileName
     * @param {string} optionName
     * @param {ParsedOrResolvedOptionValue} optVal
     */
    constructor(profileName, optionName, optVal) {
        super(profileName, optionName, optVal);
    }

    /** @override */
    toError() {
        return new ValueError(
            makeLocatedMsg(
                `Profile ${this.profileName}: Unknown option ${this.optionName}`,
                this.location
            ),
            ResolverErrorUnknownOpt
        );
    }
}

export class ResolverErrorBrokenConstraint extends ResolverErrorWithOption {
    /**
     * @param {string} profileName
     * @param {string} optionName
     * @param {ParsedOrResolvedOptionValue} optVal
     * @param {NodeIdent} missingVar
     * @param {LineCounter} reqLc
     * @param {number} reqErrOffset
     */
    constructor(
        profileName,
        optionName,
        optVal,
        missingVar,
        reqLc,
        reqErrOffset
    ) {
        super(profileName, optionName, optVal);
        this.missingVar = missingVar;
        this.reqLc = reqLc;
        this.reqErrOffset = reqErrOffset;
    }

    /** @override */
    toError() {
        const { line, col } = this.reqLc.linePos(this.reqErrOffset);
        return new ValueError(
            makeLocatedMsg(
                `Profile ${this.profileName}: Error at ${line + 1}:${col + 1} of requirement on ${
                    this.optionName
                }, option ${this.missingVar.name} is not defined`,
                this.location
            ),
            ResolverErrorBrokenConstraint
        );
    }
    /**
     * @override
     * @param {ResolverError} supr
     * @returns {boolean}
     */
    isExtendedFrom(supr) {
        return (
            super.isExtendedFrom(supr) &&
            supr instanceof ResolverErrorBrokenConstraint &&
            supr.missingVar.name === this.missingVar.name
        );
    }
}

export class ResolverErrorUnfulfilledConstraint extends ResolverErrorWithOption {
    /**
     * @param {string} profileName
     * @param {string} optionName
     * @param {ParsedOrResolvedOptionValue} optVal
     * @param {Set<string>} relevantVars
     * @param {Map<string, OptionValue>} relevantVarValues
     * @param {Profile} profile
     * @param {Scalar<string>} requireNode
     * @param {LineCounter} modelLc
     * @param {string} configModelPath
     */
    constructor(
        profileName,
        optionName,
        optVal,
        relevantVars,
        relevantVarValues,
        profile,
        requireNode,
        modelLc,
        configModelPath
    ) {
        super(profileName, optionName, optVal);
        this.relevantVars = relevantVars;
        this.relevantVarValues = relevantVarValues;
        this.profile = profile;
        this.requireNode = requireNode;
        this.modelLc = modelLc;
        this.configModelPath = configModelPath;
    }

    /** @override */
    toError() {
        const otherOptions = relevantVarsHint(
            this.relevantVars,
            this.profile.optionValues
        );
        return new ValueError(
            makeLocatedMsg(
                `Profile ${this.profileName}: Constraint on ${this.optionName} is not fulfilled${otherOptions}
  ${indent(constraintHint(this.requireNode, this.modelLc, this.configModelPath, 'option', this.optionName), 2)}`,
                this.location
            ),
            ResolverErrorUnfulfilledConstraint
        );
    }

    /**
     * @override
     * @param {ResolverError} supr
     * @returns {boolean}
     */
    isExtendedFrom(supr) {
        return (
            super.isExtendedFrom(supr) &&
            supr instanceof ResolverErrorUnfulfilledConstraint &&
            isDeepStrictEqual(supr.relevantVarValues, this.relevantVarValues)
        );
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
 * @returns {Result<[name: string, offset: number, Profile][], ValueError<Function>[]>}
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
        /** @type {Profile} */
        const profileToPopulate = {
            optionValues: new Map(profileWithLocs.optionValues.entries()),
            mixin: profileWithLocs.mixin,
            trueMixin:
                profileWithLocs.mixin &&
                !profileSelection?.includes(profileName),
        };
        locatedProfiles.push([profileName, profileOffset, profileToPopulate]);
        let success = findUndeclaredOptions({
            errs,
            model,
            profileName,
            profileWithLocs,
        });
        // check types of defined options
        success =
            checkOptionTypes({
                errs,
                model,
                profileName,
                profileWithLocs,
            }) && success;
        if (profileToPopulate.trueMixin) {
            // don't resolve and check constraints on mixins that weren't
            // explicitly specified
            continue;
        }
        // set defaults (and undefined for ommitted optional options)
        success =
            resolveOptions({
                configLc,
                configPath,
                errs,
                model,
                profileName,
                profileOffset,
                profileToPopulate,
                profileWithLocs,
            }) && success;
        if (!success) {
            // don't check constraints if has errors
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
    /** @type {ValueError<ResolverErrorCtor>[]} */
    const retErrs = [];
    // Filter out errors like the following
    // development: { options: { OPTION1: 1 } }
    // test: { extends: [development] }
    // If there's an error on OPTION1 in development, there's probably one of
    // OPTION1 in test too, but that's just noise to the user.
    for (const err of errs) {
        let doPush = !errs.some((other) => err.isExtendedFrom(other));
        if (doPush) {
            retErrs.push(err.toError());
        }
    }

    return retErrs.length ? Err(retErrs) : Ok(locatedProfiles);
}

/**
 * Populates it with defaults and undefined for missing but optional options.
 * Reports errors for missing, non-optional options.
 * @param {Object} param0
 * @param {Model} param0.model
 * @param {ProfileWithOptLocs} param0.profileWithLocs
 * @param {Profile} param0.profileToPopulate
 * @param {string} param0.profileName
 * @param {number} param0.profileOffset
 * @param {string} param0.configPath
 * @param {LineCounter} param0.configLc
 * @param {ResolverError[]} param0.errs
 * @returns {boolean} false if there were errors
 */
function resolveOptions({
    model,
    profileWithLocs,
    profileToPopulate,
    profileName,
    profileOffset,
    configPath,
    configLc,
    errs,
}) {
    let success = true;
    for (const [optionName, option] of model.options.entries()) {
        /** @type {ParsedOrResolvedOptionValue=} */
        let value = profileWithLocs.optionValues.get(optionName);
        if (value) {
            continue;
        }

        /** @type {Location} */
        const location = [configPath, profileOffset, configLc];
        value = { type: 'resolved', value: option.dfault, location };
        if (option.dfault !== undefined) {
            profileToPopulate.optionValues.set(optionName, value);
        } else if (option.optional) {
            value = { type: 'resolved', value: undefined, location };
            profileToPopulate.optionValues.set(optionName, value);
        } else {
            errs.push(
                new ResolverErrorMissing(
                    [configPath, profileOffset, configLc],
                    profileName,
                    optionName
                )
            );
            success = false;
        }
    }
    return success;
}

/**
 * Adds errors for each undeclared option defined by profileWithLocs.
 * @param {Object} param0
 * @param {Model} param0.model
 * @param {ProfileWithOptLocs} param0.profileWithLocs
 * @param {string} param0.profileName
 * @param {ResolverError[]} param0.errs
 * @returns {boolean} false if there were errors
 */
function findUndeclaredOptions({ model, profileWithLocs, profileName, errs }) {
    const surplusOptions = new Map(profileWithLocs.optionValues.entries());
    for (const [optionName, option] of model.options.entries()) {
        surplusOptions.delete(optionName);
    }
    if (surplusOptions.size) {
        errs.push(
            ...[...surplusOptions].map(
                ([optionName, pOptVal]) =>
                    new ResolverErrorUnknownOpt(
                        profileName,
                        optionName,
                        pOptVal
                    )
            )
        );
        return false;
    }
    return true;
}

/**
 * Checks types for defined options.
 * @param {Object} param0
 * @param {Model} param0.model
 * @param {ProfileWithOptLocs} param0.profileWithLocs
 * @param {string} param0.profileName
 * @param {ResolverError[]} param0.errs
 * @returns {boolean} false if has error
 */
function checkOptionTypes({ model, profileWithLocs, profileName, errs }) {
    let success = true;
    for (const [optionName, option] of model.options.entries()) {
        /** @type {ParsedOrResolvedOptionValue=} */
        let value = profileWithLocs.optionValues.get(optionName);
        if (!value) {
            continue;
        }
        assert(value.location);
        const optionValue = value.value;
        if (!checkType(option.types, optionValue)) {
            success = false;
            const actualType = getValueType(optionValue);
            errs.push(
                new ResolverErrorIncompType(
                    profileName,
                    optionName,
                    value,
                    actualType,
                    option.types
                )
            );
        }
    }
    return success;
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
                new ResolverErrorBrokenConstraint(
                    profileName,
                    optionName,
                    value,
                    evalRes.val,
                    option.reqLc,
                    evalRes.val.offset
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
            new ResolverErrorUnfulfilledConstraint(
                profileName,
                optionName,
                value,
                evalRes.val.relevantIdents,
                new Map(
                    [...evalRes.val.relevantIdents].map((name) => [
                        name,
                        profileToPopulate.optionValues.get(name)?.value,
                    ])
                ),
                profileToPopulate,
                option.requireNode,
                modelLc,
                configModelPath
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
        otherOptions += `${ident} = ${inspect(val.value, { sorted: true })}`;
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
