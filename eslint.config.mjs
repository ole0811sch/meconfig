import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';
import jest from 'eslint-plugin-jest';

const srcFiles = 'src/**/*.{js,mjs,cjs,ts,mts,cts}';
const scriptFiles = 'scripts/**/*.{js,mjs,cjs,ts,mts,cts}';
const testFiles = ['src/__tests__/**/*.{js,mjs,cjs,ts,mts,cts}'];
const nodeTestFiles = 'scripts/**/test/**/*.{js,mjs,cjs,ts,mts,cts}';
export default defineConfig([
    {
        files: [srcFiles, scriptFiles],
        plugins: { js },
        extends: ['js/recommended'],
    },
    {
        files: [srcFiles, scriptFiles],
        languageOptions: { globals: globals.node },
        rules: {},
    },
    {
        extends: [jest.configs['flat/recommended']],
        files: [...testFiles],
        rules: {
            'jest/no-disabled-tests': 'off',
            'jest/expect-expect': 'off',
            'jest/valid-title': 'off',
        },
    },
    {
        extends: [tseslint.configs.recommendedTypeChecked],
        files: [srcFiles, scriptFiles],
        languageOptions: {
            parserOptions: {
                tsconfigRootDir: import.meta.dirname,
                projectService: true,
            },
        },
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
            'no-unused-vars': 'off',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                {
                    args: 'all',
                    argsIgnorePattern: '^_',
                    caughtErrors: 'all',
                    caughtErrorsIgnorePattern: '^_',
                    destructuredArrayIgnorePattern: '^_',
                    varsIgnorePattern: '^_',
                    ignoreRestSiblings: true,
                },
            ],
            eqeqeq: 'error',
            '@typescript-eslint/triple-slash-reference': 'off',
            '@typescript-eslint/consistent-type-imports': [
                'warn',
                {
                    fixStyle: 'inline-type-imports',
                    prefer: 'type-imports',
                },
            ],
            'jest/no-conditional-expect': 'off',
            '@typescript-eslint/await-thenable': 'error',
            '@typescript-eslint/no-unsafe-argument': 'off',
            '@typescript-eslint/no-unsafe-assignment': 'off',
            '@typescript-eslint/no-unsafe-call': 'off',
            '@typescript-eslint/no-unsafe-function-type': 'off',
            '@typescript-eslint/no-unsafe-member-access': 'off',
            '@typescript-eslint/no-unsafe-return': 'off',
            '@typescript-eslint/no-unsafe-type-assertion': 'off',
        },
    },
    {
        files: [nodeTestFiles],
        rules: {
            '@typescript-eslint/no-floating-promises': 'off',
        },
    },
    globalIgnores(['dist', 'coverage']),
]);
