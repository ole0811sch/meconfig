import results from 'ts-results';
const { Err, Ok, OkImpl } = results;
import fs from 'fs';
import path from 'path';
import { assertNever, ErrorAtLocation } from './utils.mjs';
import assert from 'assert/strict';
import { fail } from 'assert/strict';

/**
 * @import { Result } from 'ts-results'
 * @import { Model, Target } from './models.mjs'
 * @import { OptionValue } from './constraintExpressions.mjs'
 * @import { Profile } from './configReading.mjs'
 */

/**
 * @typedef {Map<string, Map<Target, string>>} FilesMap
 */

/**
 * @param {FilesMap} files
 * @param {string} outDir
 * @param {string} prefix
 * @returns {Promise<Result<void, Error>>}
 */
export async function writeFiles(files, outDir, prefix) {
    for (const [profileName, filesMap] of files.entries()) {
        for (const [target, fileContent] of filesMap.entries()) {
            const ext = target === 'pg' ? 'sql' : 'env';
            const fname = `${prefix}.${profileName}.${target}.${ext}`;
            /** @type {Result<number, NodeJS.ErrnoException>} */
            let fileHandle = await new Promise((res) =>
                fs.open(path.join(outDir, fname), 'w', '640', (err, fd) =>
                    res(err ? Err(err) : Ok(fd))
                )
            );
            if (fileHandle.err) {
                return Err(
                    Error(
                        `Could not create ${fname} (profile ${profileName}, target ${target}): ${fileHandle.val.message}`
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
                        `Could not write to ${fname} (profile ${profileName}, target ${target}): ${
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
 * @param {string} configPath
 * @param {string[] | undefined} profileSelection
 * @returns {Result<FilesMap, Error>}
 */
export function createFileContents(
    resolvedProfiles,
    model,
    configPath,
    profileSelection
) {
    /** @type {FilesMap} */
    const ret = new Map();
    for (const [profileName, _offset, profile] of resolvedProfiles) {
        if (profile.mixin && !profileSelection?.includes(profileName)) {
            // don't emit mixins that weren't explicitly requested
            continue;
        }
        let composeDotEnv = '';
        let secretsDotEnv = '';
        let apiDotEnv = '';
        let sqlConstants = '';
        const profileTargets =
            model.profiles.get(profileName)?.restrictTargetsTo;
        const targetFilterFunc = /**@param {Target} t */ (t) =>
            profileTargets?.includes(t) ?? true;
        for (const [
            optionName,
            { value: optionValue, location },
        ] of profile.optionValues.entries()) {
            const option = model.options.get(optionName);
            assert(option);
            for (const target of option.targets.filter(targetFilterFunc)) {
                let composeLine;
                switch (target) {
                    case 'api': {
                        if (optionValue === undefined) {
                            break;
                        }
                        const envRes = optionToEnvLine(optionName, optionValue);
                        if (envRes.err) {
                            return Err(
                                ErrorAtLocation.makeArr(
                                    `Option ${optionName}: ${envRes.val}`,
                                    location ?? [configPath]
                                )
                            );
                        }
                        apiDotEnv += envRes.val + '\n';
                        break;
                    }
                    case 'api-secret':
                    case 'compose':
                        if (optionValue === undefined) {
                            break;
                        }
                        composeLine ??= optionToComposeLine(
                            optionName,
                            optionValue
                        );
                        if (target === 'api-secret') {
                            secretsDotEnv += composeLine + '\n';
                        } else {
                            composeDotEnv += composeLine + '\n';
                        }
                        break;
                    case 'pg':
                        assert(option.pgType);
                        sqlConstants += generateConstant(
                            optionName,
                            option.pgType,
                            optionValue
                        );
                        break;
                }
            }
        }
        ret.set(
            profileName,
            new Map(
                /**@type {const}*/ ([
                    ['api-secret', secretsDotEnv],
                    ['compose', composeDotEnv],
                    ['api', apiDotEnv],
                    ['pg', sqlConstants],
                ]).filter(([target]) => targetFilterFunc(target))
            )
        );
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
            stringified = JSON.stringify(value);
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
 * @returns {Result<string, string>}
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
            `${optionName}=${JSON.stringify(value)} cannot be expressed in a dotenv file`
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
    // TODO escape
    const expr =
        constantVal === undefined || constantVal === null
            ? 'NULL'
            : `$j3AZjlBrInxIA$${stringifyOptValForDotenvOrSql(constantVal)}$j3AZjlBrInxIA$`;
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
