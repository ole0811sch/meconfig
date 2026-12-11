/**
 * @import { Warning } from './utils.mjs'
 */

import { styleText } from './utils.mjs';
import { mainView } from './viewer.mjs';
import { completeOptions, main } from './main.mjs';
import { Err, Ok, Result } from './ts-results.cjs';

/**
 * @param {Warning[]} warnings
 * @param {Error[]} errors
 */
export function showWarningsAndErrors(warnings, errors) {
    for (const warning of warnings) {
        console.warn(styleText('yellow', warning.message));
    }
    if (errors) {
        for (const err of errors) console.error(styleText('red', err.message));
    }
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
  --view|-V <...options>
                Query options. All following arguments until the next starting
                with - are interpreted as arguments to this flags. If there
                none, the interactive viewer is started. Otherwise, information
                on the supplied options is printed.
`;

/**
 * @typedef {object} Options
 * @property {string} prefix
 * @property {string[]=} profiles
 * @property {string} directory
 * @property {string} modelPath
 * @property {string=} modelContent if set, pretend this is the file content at modelPath
 * @property {string} configPath
 * @property {string=} configContent if set, pretend this is the file content at configPath
 * @property {boolean} noEmit
 * @property {string[]=} viewOptionNames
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
        /**
         * Leaves i pointing last element of the array, or it is unchanged if
         * the array is empty.
         * @param {string[]} outArr
         */
        const shiftUntilStartsWithDash = (outArr = []) => {
            let j;
            for (j = i + 1; j < process.argv.length; ++j) {
                const arg = process.argv[j];
                if (arg[0] === '-') {
                    break;
                }
                outArr.push(arg);
            }
            i = j - 1;
            return outArr;
        };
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
                    const profiles = shiftUntilStartsWithDash();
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
                    options.modelPath = model;
                    continue;
                }
                case '--no-emit': {
                    options.noEmit = true;
                    continue;
                }
                case '--view':
                case '-V': {
                    options.viewOptionNames = shiftUntilStartsWithDash();
                    continue;
                }
            }
        }
        if (positionals.length < 1) {
            options.configPath = process.argv[i];
        } else {
            return Err(Error('At most one positional arguments is permitted'));
        }
    }
    completeOptions(options);
    return Ok(options);
}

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
    if (optionsRes.val.viewOptionNames) {
        completeOptions(optionsRes.val);
        await mainView(optionsRes.val);
        // don't process.exit, we have open handles
        return;
    }
    const [res, warnings] = await main(optionsRes.val);
    let printed;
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
