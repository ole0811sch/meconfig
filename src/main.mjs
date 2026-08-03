import assert from 'assert/strict';
import { styleText } from 'util';
import results from 'ts-results';
const { Err, Ok, OkImpl } = results;
import process from 'process';

import { readModel } from './models.mjs';
import { readConfig } from './configReading.mjs';
import {
    checkProfileConstraints,
    resolveAndCheckProfiles,
} from './resolveAndCheck.mjs';
import { createFileContents, writeFiles } from './fileGeneration.mjs';

/**
 * @import { Result } from 'ts-results'
 * @import { Warning } from './utils.mjs'
 * @import { Model } from './models.mjs'
 * @import { ProfileWithOptLocs, Profile } from './configReading.mjs'
 */

/**
 * @param {Partial<Options>} options
 * @param {Warning[]} warnings
 * @returns {Promise<Result<{ profiles: [name: string, offset: number,
 * Profile][], model: Model }, Error | Error[]>>}
 */
export async function untilResolveAndCheck(options, warnings) {
    completeOptions(options);
    const [modelRes, modelWarning] = await readModel(options.model);
    if (modelWarning) {
        warnings.push(modelWarning);
    }
    if (modelRes.err) {
        return modelRes;
    }
    const { model, lineCounter: modelLc } = modelRes.val;

    const profilesAndLc = await readConfig(
        options.config,
        options.profiles,
        warnings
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
            [options.config, offset, configLc],
        ]),
        options.model,
        modelLc,
        options.config,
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
        options.config,
        options.model,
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
function completeOptions(options) {
    options.config ??= './config.yaml';
    options.model ??= './config-model.yaml';
    options.directory ??= '.';
    options.prefix ??= '.config';
    options.noEmit ??= false;
}

/**
 * @param {Partial<Options>} options
 * @returns {Promise<[Result<void, Error | Error[]>, Warning[]]>}
 */
export async function main(options) {
    completeOptions(options);
    /** @type {Warning[]} */
    const warnings = [];
    const resolveRes = await untilResolveAndCheck(options, warnings);
    if (resolveRes.err) {
        return [resolveRes, warnings];
    }
    const { profiles, model } = resolveRes.val;
    const filesRes = createFileContents(
        profiles,
        model,
        options.config,
        options.profiles
    );
    if (filesRes.err) {
        return [filesRes, warnings];
    }
    const files = filesRes.val;
    if (!options.noEmit) {
        const writeRes = await writeFiles(
            files,
            options.directory,
            options.prefix
        );
        if (writeRes.err) {
            return [writeRes, warnings];
        }
    }
    return [OkImpl.EMPTY, warnings];
}

const usage = `\
meconfig [...flags] [--] [config file]
By default, ./config.yaml is used as the config file
Flags:
  --prefix <prefix>
                Change the prefix of the file. Default: ".config"
  --profiles|-p <...profiles>
                Select a subset of profiles that should be checked and emitted.
                All following arguments until the next starting with - are
                interpreted as arguments to this flags. If a mixin is mentioned
                its constraints will be checked and it will be emitted.
  --directory|-d <directory>
                Specify the output directory the compiled configs should be
                emitted in. Default: "./dotenvs"
  --model|-m    Specify path to the model. Default: "./config-model.yaml"
  --no-emit     Don't generate files
  --help|-h|-?  Show this help text.
`;

/**
 * @typedef {object} Options
 * @property {string} prefix
 * @property {string[]=} profiles
 * @property {string} directory
 * @property {string} model
 * @property {string} config
 * @property {boolean} noEmit
 */

/**
 * @returns {Result<Options, 'Help' | Error>}
 */
function parseArgv() {
    let acceptFlags = true;
    /** @type {Partial<Options>} */
    const options = {};
    const positionals = [];
    for (let i = 2; i < process.argv.length; ++i) {
        if (acceptFlags) {
            const flag = process.argv[i];
            switch (flag) {
                case '--':
                    acceptFlags = false;
                    continue;
                case '-h':
                case '--help':
                case '-?':
                    console.log(usage);
                    return Err('Help');
                case '--prefix': {
                    ++i;
                    const prefix = process.argv[i];
                    if (prefix === undefined) {
                        return Err(Error(`${flag} accepts an argument`));
                    }
                    options.prefix = prefix;
                    continue;
                }
                case '--profiles':
                case '-p': {
                    const profiles = [];
                    let j;
                    for (j = i + 1; j < process.argv.length; ++j) {
                        const arg = process.argv[j];
                        if (arg[0] === '-') {
                            break;
                        }
                        profiles.push(arg);
                    }
                    i = j - 1;
                    if (profiles.length === 0) {
                        return Err(
                            Error(`${flag} requires at least one argument`)
                        );
                    }
                    options.profiles = profiles;
                    continue;
                }
                case '-d':
                case '--directory': {
                    ++i;
                    const directory = process.argv[i];
                    if (directory === undefined) {
                        return Err(Error(`${flag} accepts an argument`));
                    }
                    options.directory = directory;
                    continue;
                }
                case '-m':
                case '--model': {
                    ++i;
                    const model = process.argv[i];
                    if (model === undefined) {
                        return Err(Error(`${flag} accepts an argument`));
                    }
                    options.model = model;
                    continue;
                }
                case '--no-emit': {
                    options.noEmit = true;
                }
            }
        }
        if (positionals.length < 1) {
            positionals.push(process.argv[i]);
        } else {
            return Err(Error('At most one positional arguments is permitted'));
        }
    }
    completeOptions(options);
    return Ok(options);
}

/**
 * @param {Warning[]} warnings
 * @param {Error[]} errors
 */
function showWarningsAndErrors(warnings, errors) {
    for (const warning of warnings) {
        console.warn(styleText('yellow', warning.message));
    }
    if (errors) {
        for (const err of errors) console.error(styleText('red', err.message));
    }
}

/**
 * @returns {Promise<never>}
 */
export async function mainCLI() {
    const optionsRes = parseArgv();
    if (optionsRes.err) {
        if (optionsRes.val === 'Help') {
            process.exit(0);
        } else {
            showWarningsAndErrors([], [optionsRes.val]);
            process.exit(1);
        }
    }
    const [res, warnings] = await main(optionsRes.val);
    let printed = false;
    let printedNoFilesNotice = false;
    /** @type {number} */
    let exitCode;
    if (res.ok) {
        showWarningsAndErrors(warnings, []);
        printed = warnings.length > 0;
        exitCode = 0;
    } else {
        showWarningsAndErrors(
            warnings,
            Array.isArray(res.val) ? res.val : [res.val]
        );
        console.error(styleText('red', '\nNo files were emitted.'));
        printed = true;
        printedNoFilesNotice = true;
        exitCode = 1;
    }
    if (optionsRes.val.noEmit && !printedNoFilesNotice) {
        console.log((printed ? '\n' : '') + 'No files were emitted.');
    }
    process.exit(exitCode);
}
