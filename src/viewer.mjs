import rlp from 'readline/promises';
import { stdin, stdout } from 'node:process';
import { untilResolveAndCheck } from './main.mjs';
import { assertNever, beautifyPath, indent, Warning } from './utils.mjs';
import { showWarningsAndErrors } from './cli.mjs';
import { styleText } from './utils.mjs';
import { fail } from 'node:assert/strict';
import { inspect } from 'node:util';
import path from 'node:path';

/**
 * @import { Options } from './cli.mjs'
 * @import { Model } from './models.mjs'
 * @import { Profile } from './configReading.mjs'
 */

/**
 * @param {Options} opts
 */
export async function mainView(opts) {
    /** @type {Warning[]} */
    const warnings = [];
    const res = await untilResolveAndCheck(opts, warnings);
    if (res.err) {
        showWarningsAndErrors(
            warnings,
            Array.isArray(res.val) ? res.val : [res.val]
        );
        return;
    } else {
        showWarningsAndErrors(warnings, []);
    }
    const relevantProfiles = opts.profiles ?? [
        ...res.val.model.profiles.keys(),
    ];

    const optionNames = [...res.val.model.options.keys()];
    const profileMap = new Map(
        res.val.profiles.map(([name, offset, profile]) => [
            name,
            { profile, offset },
        ])
    );
    const normalizedConfigPath = path.resolve(opts.configPath);
    if (opts.viewOptionNames?.length) {
        let first = true;
        for (const name of opts.viewOptionNames) {
            if (!first) {
                console.log();
            } else {
                first = false;
            }
            console.log(styleText('underline', name));
            printInfo(
                name,
                res.val.model,
                relevantProfiles,
                profileMap,
                normalizedConfigPath
            );
        }
        return;
    }

    const iface = rlp.createInterface({
        input: stdin,
        output: stdout,
        completer: (line) => {
            return [
                optionNames.filter((name) =>
                    name.startsWith(line.toUpperCase())
                ),
                line,
            ];
        },
    });
    iface.prompt();
    iface.on('line', (line) => {
        printInfo(
            line,
            res.val.model,
            relevantProfiles,
            profileMap,
            normalizedConfigPath
        );
        iface.prompt();
    });
    iface.on('close', () => console.log());
}

/**
 * @param {string} line
 * @param {Model} model
 * @param {string[]} relevantProfiles
 * @param {Map<string, { profile: Profile; offset: number; }>} profileMap
 * @param {string} normalizedConfigPath
 */
function printInfo(
    line,
    model,
    relevantProfiles,
    profileMap,
    normalizedConfigPath
) {
    const optionName = line.trim().toUpperCase();
    const modelOption = model.options.get(optionName);
    if (!modelOption) {
        if (optionName.length) {
            console.log(styleText('redBright', 'No such option'));
        }
        return;
    }
    if (modelOption.description !== undefined) {
        console.log(
            'Description:\n' + indent(modelOption.description.trim(), 4, true)
        );
    }
    console.log('Values:');
    for (const profile of relevantProfiles) {
        const optionValue =
            (profileMap.get(profile) ?? fail()).profile.optionValues.get(
                optionName
            ) ?? fail();
        let valueInfo;
        if (optionValue.type === 'own') {
            valueInfo = '';
        } else if (optionValue.type === 'inherited') {
            let from = optionValue.extendedFrom.profileName;
            if (optionValue.extendedFrom.configFile !== normalizedConfigPath) {
                from +=
                    '@' +
                    beautifyPath(optionValue.extendedFrom.configFile, {
                        dontUseRelativeIndicator: true,
                    });
            }
            valueInfo = ` (inherited from ${from})`;
        } else if (optionValue.type === 'resolved') {
            valueInfo = ` (default)`;
        } else {
            assertNever(optionValue);
        }
        console.log(
            indent(
                `${profile}: ${inspect(optionValue.value, false, null, stdout.isTTY)}${styleText('dim', valueInfo)}`,
                4,
                true
            )
        );
    }
}
