import schemasafe from '@exodus/schemasafe';
import { Err, Ok, OkImpl, Result } from './ts-results.cjs';
import path from 'path';
import { readFile } from 'fs/promises';
import { LineCounter, YAMLMap, YAMLSeq } from 'yaml';
import yaml from 'yaml';
import assert from 'assert/strict';
import {
    beautifyPath,
    expandOnJsonSchemaError,
    makeLocatedMsg,
    naturalLangEnumerate,
    ValueError,
} from './utils.mjs';
import configSchema from '../schemas/config-schema.json' with { type: 'json' };

/**
 * @import { OptionValue } from './constraintExpressions.mjs'
 * @import { Location, FileLocation, Warning } from './utils.mjs'
 */

/** @type {schemasafe.Validate} */
let _configValidator;
function configValidator() {
    if (!_configValidator) {
        _configValidator = schemasafe.validator(configSchema, {
            includeErrors: true,
            mode: 'lax',
        });
    }
    return _configValidator;
}

/**
 * @typedef {'schema' | 'read' | 'invalid-extension' | 'recursive-profile' |
 * 'invalid-profile-request'} ReadProfileErrorType
 */

class ConfigReader {
    /**
     * @param {Set<string>=} activeProfiles Set of JSON.stringify([configPath,
     * profile]) that are in the current recursion stack.
     * @param {Map<string, ProfileWithOptLocs>=} profileCache Map from JSON.stringify([configPath,
     * profile]) to already parsed profiles
     * @param {Map<string, [YAMLMap.Parsed, LineCounter]>=} configCache Map from configPath to the
     * profiles map of the config
     */
    constructor(activeProfiles, profileCache, configCache) {
        /** @type {Set<string>} */
        this.activeProfiles = activeProfiles ?? new Set();
        /** @type {Map<string, ProfileWithOptLocs>} */
        this.profileCache = profileCache ?? new Map();
        /** @type {Map<string, [YAMLMap.Parsed, LineCounter]>} */
        this.configCache = configCache ?? new Map();
    }

    /**
     * @param {string} configPath
     * @param {Location=} location Location where this config was required
     * @param {string=} configContent use as content for config if set
     * @returns {Promise<[Result<YAMLMap.Parsed, ValueError<'read' | 'schema'>>, LineCounter, warning?: Warning]>}
     */
    async getConfig(configPath, location, configContent) {
        const cached = this.configCache.get(configPath);
        if (cached !== undefined) {
            return [Ok(cached[0]), cached[1]];
        }
        const lineCounter = new LineCounter();
        if (configContent === undefined) {
            const fileRes = await Result.wrapAsync(() => readFile(configPath));
            if (fileRes.err) {
                assert(fileRes.val instanceof Error);
                const message =
                    `Could not read config at ${beautifyPath(configPath)}: ` +
                    fileRes.val.message;
                return [
                    Err(
                        new ValueError(
                            location
                                ? makeLocatedMsg(message, location)
                                : message,
                            'read'
                        )
                    ),
                    lineCounter,
                ];
            }
            configContent = fileRes.val.toString();
        }
        const doc = yaml.parseDocument(configContent, {
            lineCounter,
        });
        const configObj = doc.toJSON();
        const configVtor = configValidator();
        const configCorrect = configVtor(configObj);
        if (!configCorrect) {
            assert(configVtor.errors?.length);
            const err = configVtor.errors[0];
            const expansion = expandOnJsonSchemaError(configSchema, err);
            return [
                Err(
                    new ValueError(
                        `Error, config is not conform to JSON schema.\n${expansion.err}`,
                        'schema'
                    )
                ),
                lineCounter,
                expansion.warning,
            ];
        }

        assert(doc.contents instanceof YAMLMap);
        const profilesNode = doc.contents.get('profiles');
        assert(profilesNode instanceof YAMLMap);
        this.configCache.set(configPath, [profilesNode, lineCounter]);
        return [Ok(profilesNode), lineCounter];
    }
    /**
     * @template {boolean | undefined} TNoOptions
     * @private
     * @param {string} configPath
     * @param {yaml.ParsedNode} profileNode
     * @param {string} profileName
     * @param {LineCounter} lineCounter
     * @param {TNoOptions} noOptions Don't assemble the options map
     * @returns {Promise<Result<TNoOptions extends false | undefined ?
     * ProfileWithOptLocs : { mixin: boolean }, ValueError<ReadProfileErrorType>>>}
     */
    async readProfileInner(
        configPath,
        profileNode,
        profileName,
        lineCounter,
        noOptions
    ) {
        const cacheKey = JSON.stringify([configPath, profileName]);
        const cached = this.profileCache.get(cacheKey);
        if (cached) {
            return Ok(
                /** @type {*} */ (noOptions ? { mixin: cached.mixin } : cached)
            );
        }
        assert(profileNode instanceof YAMLMap);
        const extendList = profileNode.get('extends');
        const optionsNode = profileNode.get('options');
        const mixin = /**@type {unknown}*/ (profileNode.get('mixin'));
        assert(
            (mixin !== null && mixin === undefined) ||
                typeof mixin === 'boolean'
        );
        if (noOptions) {
            return /**@type {*}*/ (Ok({ mixin: mixin ?? false }));
        }
        /** @type {ProfileWithOptLocs} */
        let profile = { optionValues: new Map(), mixin: mixin ?? false };
        if (optionsNode) {
            // initialize optionsValues with own values
            assert(optionsNode instanceof YAMLMap);
            for (const item of optionsNode.items) {
                const key = item.key;
                assert(yaml.isScalar(key));
                assert(typeof key.value === 'string');
                assert(item.value);
                /**@type {OptionValue}*/
                const value = item.value.toJSON();
                profile.optionValues.set(key.value, {
                    type: 'own',
                    value: value,
                    location: [configPath, item.value.range[0], lineCounter],
                });
            }
        }
        if (extendList) {
            // extends optionsValues with inherited values
            assert(extendList instanceof YAMLSeq);
            const extendRes = await this.extendProfile(
                profile,
                extendList,
                configPath,
                lineCounter
            );
            if (extendRes.err) {
                return extendRes;
            }
        }
        this.profileCache.set(cacheKey, profile);
        return /**@type {*}*/ (Ok(profile));
    }

    /**
     * Adds the options from the extensions to profile
     * @private
     * @param {ProfileWithOptLocs} profile
     * @param {YAMLSeq.Parsed} extendList value of the 'extends' node of the profile
     * @param {string} configPath
     * @param {LineCounter} lineCounter
     * @returns {Promise<Result<void, ValueError<ReadProfileErrorType>>>}
     */
    async extendProfile(profile, extendList, configPath, lineCounter) {
        for (const entry of extendList.items) {
            /** @type {string} */
            let otherPath;
            /** @type {string} */
            let otherProfileName;
            if (entry instanceof YAMLSeq) {
                assert(entry.items.length === 2);
                const [otherPathNode, otherProfileNameNode] = entry.items;
                assert(
                    otherPathNode instanceof yaml.Scalar &&
                        typeof otherPathNode.value === 'string'
                );
                assert(
                    otherProfileNameNode instanceof yaml.Scalar &&
                        typeof otherProfileNameNode.value === 'string'
                );
                otherPath = path.normalize(
                    path.resolve(path.dirname(configPath), otherPathNode.value)
                );
                otherProfileName = otherProfileNameNode.value;
            } else {
                assert(
                    entry instanceof yaml.Scalar &&
                        typeof entry.value === 'string'
                );
                otherProfileName = entry.value;
                otherPath = configPath;
            }
            const [otherConfigRes, otherConfigLc] = await this.getConfig(
                otherPath,
                [configPath, entry.range[0], lineCounter]
            );
            if (otherConfigRes.err) {
                return otherConfigRes;
            }
            const otherProfileNode = otherConfigRes.val.get(otherProfileName);
            if (!otherProfileNode) {
                return Err(
                    new ValueError(
                        makeLocatedMsg(
                            `Profile ${JSON.stringify(otherProfileName)} doesn't exist on ${beautifyPath(otherPath)}`,
                            [configPath, entry.range[0], lineCounter]
                        ),
                        'invalid-extension'
                    )
                );
            }
            const activeProfileEntry = JSON.stringify([
                otherPath,
                otherProfileName,
            ]);
            if (this.activeProfiles.has(activeProfileEntry)) {
                return Err(
                    new ValueError(
                        makeLocatedMsg(
                            `Profile ${JSON.stringify(otherProfileName)} is defined recursively`,
                            [configPath, entry.range[0], lineCounter]
                        ),
                        'recursive-profile'
                    )
                );
            }
            this.activeProfiles.add(activeProfileEntry);
            const otherProfileRes = await this.readProfileInner(
                otherPath,
                otherProfileNode,
                otherProfileName,
                otherConfigLc,
                /** @type {const} */ (false)
            );
            this.activeProfiles.delete(activeProfileEntry);
            if (otherProfileRes.err) {
                return otherProfileRes;
            }
            for (const [
                optionName,
                optionValue,
            ] of otherProfileRes.val.optionValues.entries()) {
                if (profile.optionValues.has(optionName)) {
                    continue;
                }
                profile.optionValues.set(optionName, {
                    type: 'inherited',
                    location: [configPath, entry.range[0], lineCounter],
                    value: optionValue.value,
                    extendedFrom: {
                        profileName: otherProfileName,
                        configFile: otherPath,
                    },
                });
            }
        }
        return OkImpl.EMPTY;
    }

    /**
     * @template {boolean | undefined} TNoOptions
     * @param {string} configPath
     * @param {string} profileName
     * @param {yaml.ParsedNode} profileNode
     * @param {LineCounter} lineCounter
     * @param {TNoOptions} noOptions Don't assemble the options map
     * @returns {Promise<Result<TNoOptions extends false | undefined ?
     * ProfileWithOptLocs : { mixin: boolean }, ValueError<ReadProfileErrorType>>>}
     */
    async readProfile(
        configPath,
        profileName,
        profileNode,
        lineCounter,
        noOptions
    ) {
        const activeProfileEntry = JSON.stringify([configPath, profileName]);
        this.activeProfiles.add(activeProfileEntry);
        const otherProfileRes = await this.readProfileInner(
            configPath,
            profileNode,
            profileName,
            lineCounter,
            noOptions
        );
        this.activeProfiles.delete(activeProfileEntry);
        return otherProfileRes;
    }
}

/**
 * configFile is the absolute normalized path
 * @typedef {{ profileName: string, configFile: string}} ProfileUri
 */
/**
 * Was inherited from a profile it extends
 * @typedef {object} InheritedParsedOptionValue
 * @property {"inherited"} type
 * @property {OptionValue} value
 * @property {Location} location
 * @property {ProfileUri} extendedFrom
 */
/**
 * Is defined on this profile
 * @typedef {object} OwnParsedOptionValue
 * @property {"own"} type
 * @property {OptionValue} value
 * @property {Location} location
 */
/**
 * Is default value/undefined
 * @typedef {object} ResolvedOptionValue
 * @property {"resolved"} type
 * @property {OptionValue} value
 * @property {Location} location
 */
/**
 * @typedef {InheritedParsedOptionValue | OwnParsedOptionValue} ParsedOptionValue
 */
/**
 * @typedef {InheritedParsedOptionValue | OwnParsedOptionValue | ResolvedOptionValue} ParsedOrResolvedOptionValue
 */
/**
 * @typedef {object} Profile
 * @property {Map<string, ParsedOrResolvedOptionValue>} optionValues
 * @property {boolean} mixin
 * @property {boolean} trueMixin Whether the profile is a mixin and not a
 * profile that will be output
 */
/**
 * @typedef {object} ProfileWithOptLocs
 * @property {Map<string, ParsedOptionValue>} optionValues
 * @property {boolean} mixin
 */

/**
 * @param {string} configPath
 * @param {string[] | undefined} profileSelection Selection of profiles whose
 * @param {Warning[]} warnings warnings are pushed onto
 * options we actually read. For the others only metadata is still returned. By
 * default include all profiles except mixins. Mixins may be specified.
 * @param {string=} configContent if set, use this at model and ignore configPath
 * @returns {Promise<Result<[([name: string, offset: number, ProfileWithOptLocs
 * | { mixin: boolean }])[], LineCounter], ValueError<ReadProfileErrorType>>>} Ok([profiles,
 * lineCounter]), profiles is (profileName, offset in config, profile)[].
 * The profile may not contain `optionValues` if not in `profileSelection`
 */
export async function readConfig(
    configPath,
    profileSelection,
    warnings,
    configContent
) {
    const cr = new ConfigReader();
    const configPathResolved = path.resolve(configPath);
    const [configNode, lc, getWarning] = await cr.getConfig(
        configPathResolved,
        undefined,
        configContent
    );
    if (getWarning) {
        warnings.push(getWarning);
    }
    if (configNode.err) {
        return configNode;
    }
    /** @type {([string, number, ProfileWithOptLocs | { mixin: boolean }])[]} */
    const profiles = [];
    for (const item of configNode.val.items) {
        assert(item.key instanceof yaml.Scalar);
        const profileName = item.key.value;
        assert(typeof profileName === 'string');
        assert(item.value instanceof YAMLMap);
        const profileRes = await cr.readProfile(
            configPathResolved,
            profileName,
            item.value,
            lc,
            profileSelection && !profileSelection.includes(profileName)
        );
        if (profileRes.err) {
            return profileRes;
        }
        profiles.push([profileName, item.key.range[0], profileRes.val]);
    }
    const notFounds =
        profileSelection?.filter((name) =>
            profiles.every(([oname]) => oname !== name)
        ) ?? [];
    if (notFounds.length) {
        const plural = notFounds.length > 1;
        return Err(
            new ValueError(
                makeLocatedMsg(
                    `Profile${plural ? 's' : ''} ${naturalLangEnumerate(
                        notFounds,
                        'and'
                    )} ${plural ? 'were' : 'was'} requested but ${
                        plural ? "aren't" : "isn't"
                    } present in the config`,
                    [configPath]
                ),
                'invalid-profile-request'
            )
        );
    }
    return Ok([profiles, lc]);
}
