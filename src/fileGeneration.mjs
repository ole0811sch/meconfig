import { Err, Ok, OkImpl } from './ts-results.cjs';
import fs from 'fs';
import path from 'path';
import {
    assertNever,
    deepRecursionRunner,
    ErrorAtLocation,
    makeLocatedMsg,
    ValueError,
} from './utils.mjs';
import assert from 'assert/strict';
import { fail } from 'assert/strict';
import { optionValueStringify } from './constraintExpressions.mjs';
import { inspect } from 'util';

/**
 * @import { Result } from 'ts-results'
 * @import { Model, Target } from './models.mjs'
 * @import { OptionValue } from './constraintExpressions.mjs'
 * @import { Profile } from './configReading.mjs'
 * @import { MapValue } from './utils.mjs'
 * @import { Location } from './utils.mjs'
 */

/**
 * profile name -> target name -> file content
 * @typedef {Map<string, Map<string, string>>} FilesMap
 */
/**
 * profile name -> target name -> option name -> option value + location
 * @typedef {Map<string, Map<string, Map<string, { value: OptionValue, location?:
 * Location }>>>} PreFilesMap
 */

/**
 * @param {FilesMap} files
 * @param {string} outDir
 * @param {string} prefix
 * @param {Map<string, Target>} targets target name -> target
 * @returns {Promise<Result<void, Error>>}
 */
export async function writeFiles(files, outDir, prefix, targets) {
    /** @type {Result<void, Error>} */
    const mkdirRes = await new Promise((res) =>
        fs.mkdir(outDir, { mode: '755', recursive: true }, (err) =>
            err ? res(Err(err)) : res(Ok(undefined))
        )
    );
    if (mkdirRes.err) {
        return Err(
            Error(
                `Could not create directory ${outDir}: ${mkdirRes.val.message}`,
                { cause: mkdirRes.val }
            )
        );
    }
    for (const [profileName, filesMap] of files.entries()) {
        for (const [targetName, fileContent] of filesMap.entries()) {
            const target = targets.get(targetName) ?? fail();
            const ext = target.kind === 'postgres' ? 'sql' : 'env';
            const fname = `${prefix}.${profileName}.${target.name}.${ext}`;
            /** @type {Result<number, NodeJS.ErrnoException>} */
            let fileHandle = await new Promise((res) =>
                fs.open(path.join(outDir, fname), 'w', '640', (err, fd) =>
                    res(err ? Err(err) : Ok(fd))
                )
            );
            if (fileHandle.err) {
                return Err(
                    Error(
                        `Could not create ${fname} (profile ${profileName}, target ${target.name}): ${fileHandle.val.message}`
                    )
                );
            }
            const fileBuffer = Buffer.from(fileContent);
            /** @type {Result<void, Error | string>} */
            let writeRes = await new Promise((res) =>
                fs.write(fileHandle.val, fileBuffer, (err, written) =>
                    res(
                        err
                            ? Err(err)
                            : written < fileBuffer.length
                              ? Err(
                                    `Could not write all bytes (${written} < ${fileBuffer.length})`
                                )
                              : Ok(void 0)
                    )
                )
            );
            if (writeRes.err) {
                return Err(
                    Error(
                        `Could not write to ${fname} (profile ${profileName}, target ${target.name}): ${
                            writeRes.val instanceof Error
                                ? writeRes.val.message
                                : writeRes.val
                        }`
                    )
                );
            }
        }
    }
    return OkImpl.EMPTY;
}

/**
 * @param {Model} model
 * @param {[name: string, offset: number, Profile][]} resolvedProfiles
 * @param {string[] | undefined} profileSelection
 * @returns {Result<PreFilesMap, Error>}
 */
export function preCreateFileContents(
    resolvedProfiles,
    model,
    profileSelection
) {
    /** @type {PreFilesMap} */
    const ret = new Map();
    for (const [profileName, _offset, profile] of resolvedProfiles) {
        if (profile.mixin && !profileSelection?.includes(profileName)) {
            // don't emit mixins that weren't explicitly requested
            continue;
        }
        /**
         * @type {MapValue<PreFilesMap>} map from target name to file content
         */
        const profileFiles = new Map();
        const profileTargets =
            model.profiles.get(profileName)?.restrictTargetsTo;
        for (const target of model.targets.values()) {
            /** @type {MapValue<typeof profileFiles>} */
            const optionsToEmit = new Map();
            if (
                profileTargets !== undefined &&
                !profileTargets.some((o) => o.name === target.name)
            ) {
                continue;
            }
            for (const [
                optionName,
                { value: optionValue, location },
            ] of profile.optionValues.entries()) {
                const option = model.options.get(optionName);
                assert(option);
                if (!option.targets.some((t) => t.name === target.name)) {
                    continue;
                }
                optionsToEmit.set(optionName, { value: optionValue, location });
            }
            profileFiles.set(target.name, optionsToEmit);
        }
        ret.set(profileName, profileFiles);
    }

    return Ok(ret);
}

/**
 * @param {Model} model
 * @param {PreFilesMap} preFilesMap
 * @param {string} configPath
 * @returns {Result<FilesMap, Error>}
 */
export function createFileContents(model, preFilesMap, configPath) {
    /** @type {FilesMap} */
    const ret = new Map();
    for (const [profileName, profileMap] of preFilesMap) {
        /**
         * @type {Map<string, string>} map from target name to file content
         */
        const profileFiles = new Map();
        for (const [targetName, targetMap] of profileMap) {
            let file = '';
            const target = model.targets.get(targetName) ?? fail();
            for (const [
                optionName,
                { value: optionValue, location: optionLocation },
            ] of targetMap) {
                const option = model.options.get(optionName);
                assert(option);
                if (!option.targets.some((t) => t.name === target.name)) {
                    continue;
                }
                switch (target.kind) {
                    case 'dotenv': {
                        if (optionValue === undefined) {
                            break;
                        }
                        const envRes = optionToEnvLine(optionName, optionValue);
                        if (envRes.err) {
                            return Err(
                                new ValueError(
                                    makeLocatedMsg(
                                        `Option ${optionName}: ${envRes.val}`,
                                        optionLocation ?? [configPath]
                                    ),
                                    envRes.val.value,
                                    { cause: envRes.val }
                                )
                            );
                        }
                        file += envRes.val + '\n';
                        break;
                    }
                    case 'compose-dotenv': {
                        if (optionValue === undefined) {
                            break;
                        }
                        const line = optionToComposeLine(
                            optionName,
                            optionValue
                        );
                        file += line + '\n';
                        break;
                    }
                    case 'postgres':
                        assert(option.pgType !== undefined);
                        file += generateConstant(
                            optionName,
                            option.pgType,
                            optionValue
                        );
                        break;
                }
            }
            profileFiles.set(target.name, file);
        }
        ret.set(profileName, profileFiles);
    }

    return Ok(ret);
}

/**
 * @param {Exclude<OptionValue, undefined>} value
 * @returns {string}
 */
function stringifyOptValForDotenvOrSql(value) {
    let stringified;
    switch (typeof value) {
        case 'string':
            stringified = value;
            break;
        case 'boolean':
        case 'number':
            stringified = String(value);
            break;
        case 'object':
            stringified = deepRecursionRunner(optionValueStringify(value));
            break;
        case 'undefined':
        case 'bigint':
        case 'function':
        case 'symbol':
            return fail();
        default:
            return assertNever(value);
    }
    return stringified;
}

/**
 * @param {string} optionName
 * @param {Exclude<OptionValue, undefined>} value
 * @returns {Result<string, ValueError<string>>}
 */
function optionToEnvLine(optionName, value) {
    const stringified = stringifyOptValForDotenvOrSql(value);
    let quoted;
    if (
        !stringified.match(/(?:^")|(?:[^\\]")|(?:\\n)|(?:\\r)"/) // we can't match " which isn't preceeded by \, but we can include \" since that is literally just \"
    ) {
        quoted = `"${stringified}"`;
    } else if (!stringified.match(/(?:^')|(?:[^\\]')/)) {
        quoted = `'${stringified}'`;
    } else if (!stringified.match(/(?:^`)|(?:[^\\]`)/)) {
        quoted = `\`${stringified}\``;
    } else if (
        !stringified.match(/#|\r|\n/) &&
        stringified.trim() === stringified
    ) {
        quoted = `${stringified} #`;
    } else {
        // 149,490,552 weekly downloads btw
        return Err(
            new ValueError(
                `${optionName}=${JSON.stringify(value)} cannot be expressed in a dotenv file`,
                'dotenv-escaping'
            )
        );
    }
    return Ok(optionName + '=' + quoted);
}

/**
 * @param {string} optionName
 * @param {Exclude<OptionValue, undefined>} value
 * @returns {string}
 */
function optionToComposeLine(optionName, value) {
    let stringified = stringifyOptValForDotenvOrSql(value);
    stringified = stringified.replaceAll(/\n|\r|\\|"|\$/g, (substr) =>
        substr === '\n'
            ? '\\n'
            : substr === '\r'
              ? '\\r'
              : substr === '\\'
                ? '\\\\'
                : substr === '"'
                  ? '\\"'
                  : substr === '$'
                    ? '$$'
                    : fail()
    );
    // 8/10, would be 10/10 if I didn't have to guess (ask chat) what U+2028 and U+2029 do
    return `${optionName}="${stringified}"`;
}

/**
 * @param {string} constantName
 * @param {string} constantType
 * @param {OptionValue} constantVal
 * @returns {string}
 */
function generateConstant(constantName, constantType, constantVal) {
    const expr =
        constantVal === undefined || constantVal === null
            ? 'NULL'
            : `'${stringifyOptValForDotenvOrSql(constantVal).replaceAll("'", "''")}'`;
    return `\
DROP FUNCTION IF EXISTS ${constantName};
CREATE OR REPLACE FUNCTION ${constantName}()
    RETURNS ${constantType}
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
    SELECT ${expr}::${constantType}
$$;

`;
}
