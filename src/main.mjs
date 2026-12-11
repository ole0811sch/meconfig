import assert from 'assert/strict';
import { Err, OkImpl } from './ts-results.cjs';

import { readModel } from './models.mjs';
import { readConfig } from './configReading.mjs';
import {
    checkProfileConstraints,
    resolveAndCheckProfiles,
} from './resolveAndCheck.mjs';
import {
    createFileContents,
    preCreateFileContents,
    writeFiles,
} from './fileGeneration.mjs';
import { arrayWrap } from './utils.mjs';

export { mainCLI } from './cli.mjs';

/**
 * @import { Result } from 'ts-results'
 * @import { Warning } from './utils.mjs'
 * @import { Model } from './models.mjs'
 * @import { ProfileWithOptLocs, Profile } from './configReading.mjs'
 * @import { FilesMap, PreFilesMap } from './fileGeneration.mjs'
 * @import { Options } from './cli.mjs'
 */

/**
 * @param {Partial<Options>} options
 * @param {Warning[]} warnings
 * @returns {Promise<Result<{ profiles: [name: string, offset: number,
 * Profile][], model: Model }, Error | Error[]>>}
 */
export async function untilResolveAndCheck(options, warnings) {
    completeOptions(options);
    const [modelRes, modelWarning] = await readModel(
        options.modelPath,
        options.modelContent
    );
    if (modelWarning) {
        warnings.push(modelWarning);
    }
    if (modelRes.err) {
        return modelRes;
    }
    const { model, lineCounter: modelLc } = modelRes.val;

    const profilesAndLc = await readConfig(
        options.configPath,
        options.profiles,
        warnings,
        options.configContent
    );
    if (profilesAndLc.err) {
        return profilesAndLc;
    }
    const [profiles, configLc] = profilesAndLc.val;
    const [profConstrsRes, profConstrsWarnings] = checkProfileConstraints(
        model,
        profiles.map(([name, offset, profile]) => [
            name,
            profile,
            [options.configPath, offset, configLc],
        ]),
        options.modelPath,
        modelLc,
        options.configPath,
        options.profiles
    );
    warnings.push(...profConstrsWarnings);
    if (profConstrsRes.err) {
        return profConstrsRes;
    }
    return resolveAndCheckProfiles(
        profiles
            .filter(
                ([name]) => !options.profiles || options.profiles.includes(name)
            )
            .map(
                (triple) => (
                    assert('optionValues' in triple[2]),
                    /**@type {[string, number, ProfileWithOptLocs]}*/ (triple)
                )
            ),
        model,
        modelLc,
        configLc,
        options.configPath,
        options.modelPath,
        options.profiles
    ).map((profiles) => ({
        profiles,
        model,
    }));
}

/**
 * @param {Partial<Options>} options
 * @returns {asserts options is Options}
 */
export function completeOptions(options) {
    options.configPath ??= './config.yaml';
    options.modelPath ??= './config-model.yaml';
    options.directory ??= '.';
    options.prefix ??= '.config';
    options.noEmit ??= false;
}

/**
 * @param {Partial<Options>} options
 * @param {Warning[]} warnings
 * @returns {Promise<Result<{ preFilesMap: PreFilesMap, model: Model }, Error[]>>}
 */
export async function untilPreFileGeneration(options, warnings) {
    completeOptions(options);
    const resolveRes = await untilResolveAndCheck(options, warnings);
    if (resolveRes.err) {
        return Err(arrayWrap(resolveRes.val));
    }
    const { profiles, model } = resolveRes.val;
    return preCreateFileContents(profiles, model, options.profiles)
        .mapErr((err) => [err])
        .map((preFilesMap) => ({ preFilesMap, model }));
}

/**
 * @param {Partial<Options>} options
 * @param {Warning[]} warnings
 * @returns {Promise<Result<{ filesMap: FilesMap, model: Model }, Error[]>>}
 */
export async function untilFileGeneration(options, warnings) {
    completeOptions(options);
    const preRes = await untilPreFileGeneration(options, warnings);
    if (preRes.err) {
        return Err(arrayWrap(preRes.val));
    }
    const { preFilesMap, model } = preRes.val;
    return createFileContents(model, preFilesMap, options.configPath)
        .mapErr((err) => [err])
        .map((filesMap) => ({ filesMap, model }));
}

/**
 * @param {Partial<Options>} options will be modified by setting the defaults
 * @returns {Promise<[Result<void, Error | Error[]>, Warning[]]>}
 */
export async function main(options) {
    completeOptions(options);
    /** @type {Warning[]} */
    const warnings = [];
    const filesRes = await untilFileGeneration(options, warnings);
    if (filesRes.err) {
        return [filesRes, warnings];
    }
    const { filesMap, model } = filesRes.val;
    if (!options.noEmit) {
        const writeRes = await writeFiles(
            filesMap,
            options.directory,
            options.prefix,
            model.targets
        );
        if (writeRes.err) {
            return [writeRes, warnings];
        }
    }
    return [OkImpl.EMPTY, warnings];
}
