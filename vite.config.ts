import { configs as vize } from 'oxlint-plugin-vize'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  lint: {
    plugins: ['oxc', 'typescript', 'unicorn', 'import'],
    jsPlugins: [
      {
        name: 'vite-plus',
        specifier: 'vite-plus/oxlint-plugin',
      },
    ],
    categories: {
      correctness: 'off',
    },
    options: {
      reportUnusedDisableDirectives: 'error',
    },
    settings: {
      vize: { preset: 'general-recommended', helpLevel: 'short' },
    },
    env: {
      builtin: true,
      es2026: true,
      browser: true,
      node: true,
    },
    rules: {
      'accessor-pairs': [
        'error',
        {
          enforceForClassMembers: true,
          setWithoutGet: true,
        },
      ],
      'array-callback-return': 'error',
      'block-scoped-var': 'error',
      'constructor-super': 'error',
      'default-case-last': 'error',
      eqeqeq: ['error', 'smart'],
      'new-cap': [
        'error',
        {
          capIsNew: false,
          newIsCap: true,
          properties: true,
        },
      ],
      'no-alert': 'error',
      'no-array-constructor': 'error',
      'no-async-promise-executor': 'error',
      'no-caller': 'error',
      'no-case-declarations': 'error',
      'no-class-assign': 'error',
      'no-compare-neg-zero': 'error',
      'no-cond-assign': ['error', 'always'],
      'no-console': [
        'error',
        {
          allow: ['warn', 'error'],
        },
      ],
      'no-const-assign': 'error',
      'no-control-regex': 'error',
      'no-debugger': 'error',
      'no-delete-var': 'error',
      'no-dupe-class-members': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-empty': [
        'error',
        {
          allowEmptyCatch: true,
        },
      ],
      'no-empty-character-class': 'error',
      'no-empty-pattern': 'error',
      'no-eval': 'error',
      'no-ex-assign': 'error',
      'no-extend-native': 'error',
      'no-extra-bind': 'error',
      'no-extra-boolean-cast': 'error',
      'no-fallthrough': 'error',
      'no-func-assign': 'error',
      'no-global-assign': 'error',
      'no-implied-eval': 'error',
      'no-import-assign': 'error',
      'no-invalid-regexp': 'error',
      'no-irregular-whitespace': 'error',
      'no-iterator': 'error',
      'no-labels': [
        'error',
        {
          allowLoop: false,
          allowSwitch: false,
        },
      ],
      'no-lone-blocks': 'error',
      'no-loss-of-precision': 'error',
      'no-misleading-character-class': 'error',
      'no-multi-str': 'error',
      'no-new': 'error',
      'no-new-func': 'error',
      'no-new-native-nonconstructor': 'error',
      'no-new-wrappers': 'error',
      'no-obj-calls': 'error',
      'no-proto': 'error',
      'no-prototype-builtins': 'error',
      'no-redeclare': [
        'error',
        {
          builtinGlobals: false,
        },
      ],
      'no-regex-spaces': 'error',
      'no-restricted-globals': [
        'error',
        {
          message: 'Use `globalThis` instead.',
          name: 'global',
        },
        {
          message: 'Use `globalThis` instead.',
          name: 'self',
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          message: 'Use `Object.getPrototypeOf` or `Object.setPrototypeOf` instead.',
          property: '__proto__',
        },
        {
          message: 'Use `Object.defineProperty` instead.',
          property: '__defineGetter__',
        },
        {
          message: 'Use `Object.defineProperty` instead.',
          property: '__defineSetter__',
        },
        {
          message: 'Use `Object.getOwnPropertyDescriptor` instead.',
          property: '__lookupGetter__',
        },
        {
          message: 'Use `Object.getOwnPropertyDescriptor` instead.',
          property: '__lookupSetter__',
        },
      ],
      'no-self-assign': [
        'error',
        {
          props: true,
        },
      ],
      'no-self-compare': 'error',
      'no-sequences': 'error',
      'no-shadow-restricted-names': 'error',
      'no-sparse-arrays': 'error',
      'no-template-curly-in-string': 'error',
      'no-this-before-super': 'error',
      'no-throw-literal': 'error',
      'no-undef': 'error',
      'no-unexpected-multiline': 'error',
      'no-unmodified-loop-condition': 'error',
      'no-unneeded-ternary': [
        'error',
        {
          defaultAssignment: false,
        },
      ],
      'no-unreachable': 'error',
      'no-unreachable-loop': 'error',
      'no-unsafe-finally': 'error',
      'no-unsafe-negation': 'error',
      'no-unused-expressions': [
        'error',
        {
          allowShortCircuit: true,
          allowTaggedTemplates: true,
          allowTernary: true,
        },
      ],
      'no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          ignoreRestSiblings: true,
          vars: 'all',
          varsIgnorePattern: '^_',
        },
      ],
      'no-use-before-define': [
        'error',
        {
          classes: false,
          functions: false,
          variables: true,
        },
      ],
      'no-useless-backreference': 'error',
      'no-useless-call': 'error',
      'no-useless-catch': 'error',
      'no-useless-computed-key': 'error',
      'no-useless-constructor': 'error',
      'no-useless-rename': 'error',
      'no-useless-return': 'error',
      'no-var': 'error',
      'no-with': 'error',
      'object-shorthand': [
        'error',
        'always',
        {
          avoidQuotes: true,
          ignoreConstructors: false,
        },
      ],
      'one-var': [
        'error',
        {
          initialized: 'never',
        },
      ],
      'prefer-arrow-callback': [
        'error',
        {
          allowNamedFunctions: false,
          allowUnboundThis: true,
        },
      ],
      'prefer-const': [
        'error',
        {
          destructuring: 'all',
          ignoreReadBeforeAssign: true,
        },
      ],
      'prefer-exponentiation-operator': 'error',
      'prefer-promise-reject-errors': 'error',
      'prefer-regex-literals': [
        'error',
        {
          disallowRedundantWrapping: true,
        },
      ],
      'prefer-rest-params': 'error',
      'prefer-spread': 'error',
      'prefer-template': 'error',
      'symbol-description': 'error',
      'unicode-bom': ['error', 'never'],
      'use-isnan': [
        'error',
        {
          enforceForIndexOf: true,
          enforceForSwitchCase: true,
        },
      ],
      'valid-typeof': [
        'error',
        {
          requireStringLiterals: true,
        },
      ],
      'vars-on-top': 'error',
      yoda: ['error', 'never'],
      'import/consistent-type-specifier-style': ['error', 'prefer-top-level'],
      'import/first': 'error',
      'import/no-duplicates': 'error',
      'import/no-mutable-exports': 'error',
      'import/no-named-default': 'error',
      'import/newline-after-import': [
        'error',
        {
          count: 1,
        },
      ],
      'typescript/dot-notation': [
        'error',
        {
          allowKeywords: true,
        },
      ],
      'unicorn/prefer-date-now': 'error',
      'unicorn/prefer-array-some': 'error',
      'unicorn/prefer-regexp-test': 'error',
      'prefer-object-has-own': 'error',
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    overrides: [
      {
        files: ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
        rules: {
          'node/handle-callback-err': ['error', '^(err|error)$'],
          'node/no-exports-assign': 'error',
          'node/no-new-require': 'error',
          'node/no-path-concat': 'error',
          'jsdoc/check-access': 'warn',
          'jsdoc/check-property-names': 'warn',
          'jsdoc/empty-tags': 'warn',
          'jsdoc/implements-on-classes': 'warn',
          'jsdoc/no-defaults': 'warn',
          'jsdoc/require-param-name': 'warn',
          'jsdoc/require-property': 'warn',
          'jsdoc/require-property-description': 'warn',
          'jsdoc/require-property-name': 'warn',
          'jsdoc/require-returns-description': 'warn',
          'unicorn/consistent-empty-array-spread': 'error',
          'unicorn/error-message': 'error',
          'unicorn/escape-case': 'error',
          'unicorn/new-for-builtins': 'error',
          'unicorn/no-instanceof-builtins': 'error',
          'unicorn/no-new-array': 'error',
          'unicorn/no-new-buffer': 'error',
          'unicorn/number-literal-case': 'error',
          'unicorn/prefer-dom-node-text-content': 'error',
          'unicorn/prefer-includes': 'error',
          'unicorn/prefer-node-protocol': 'error',
          'unicorn/prefer-number-properties': 'error',
          'unicorn/prefer-string-starts-ends-with': 'error',
          'unicorn/prefer-type-error': 'error',
          'unicorn/throw-new-error': 'error',
        },
        plugins: ['node', 'jsdoc'],
      },
      {
        files: ['**/*.{ts,mts,cts}', '**/*.tsx', '**/*.vue'],
        rules: {
          'constructor-super': 'off',
          'getter-return': 'off',
          'no-class-assign': 'off',
          'no-const-assign': 'off',
          'no-dupe-keys': 'off',
          'no-func-assign': 'off',
          'no-import-assign': 'off',
          'no-new-native-nonconstructor': 'off',
          'no-obj-calls': 'off',
          'no-redeclare': [
            'error',
            {
              builtinGlobals: false,
            },
          ],
          'no-setter-return': 'off',
          'no-this-before-super': 'off',
          'no-undef': 'off',
          'no-unreachable': 'off',
          'no-unsafe-negation': 'off',
          'no-with': 'off',
          'prefer-const': [
            'error',
            {
              destructuring: 'all',
              ignoreReadBeforeAssign: true,
            },
          ],
          'no-unused-expressions': [
            'error',
            {
              allowShortCircuit: true,
              allowTaggedTemplates: true,
              allowTernary: true,
            },
          ],
          'no-useless-constructor': 'off',
          'no-use-before-define': [
            'error',
            {
              classes: false,
              functions: false,
              variables: true,
            },
          ],
          'typescript/ban-ts-comment': [
            'error',
            {
              'ts-expect-error': 'allow-with-description',
            },
          ],
          'typescript/no-duplicate-enum-values': 'error',
          'typescript/no-dynamic-delete': 'off',
          'typescript/no-empty-object-type': [
            'error',
            {
              allowInterfaces: 'always',
            },
          ],
          'typescript/no-explicit-any': 'off',
          'typescript/no-extra-non-null-assertion': 'error',
          'typescript/no-extraneous-class': 'off',
          'typescript/no-invalid-void-type': 'off',
          'typescript/no-misused-new': 'error',
          'typescript/no-namespace': 'error',
          'typescript/no-non-null-asserted-nullish-coalescing': 'error',
          'typescript/no-non-null-asserted-optional-chain': 'error',
          'typescript/no-non-null-assertion': 'off',
          'typescript/no-require-imports': 'error',
          'typescript/no-this-alias': 'error',
          'typescript/no-unnecessary-type-constraint': 'error',
          'typescript/no-unsafe-declaration-merging': 'error',
          'typescript/no-unsafe-function-type': 'error',
          'typescript/no-wrapper-object-types': 'error',
          'typescript/prefer-as-const': 'error',
          'typescript/prefer-literal-enum-member': 'error',
          'typescript/prefer-namespace-keyword': 'error',
          'typescript/triple-slash-reference': 'off',
          'typescript/unified-signatures': 'off',
          'typescript/consistent-type-definitions': ['error', 'interface'],
          'typescript/consistent-type-imports': [
            'error',
            {
              disallowTypeAnnotations: false,
              fixStyle: 'separate-type-imports',
              prefer: 'type-imports',
            },
          ],
          'typescript/method-signature-style': ['error', 'property'],
          'typescript/no-import-type-side-effects': 'error',
        },
      },
      {
        files: [
          '**/__tests__/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
          '**/*.spec.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
          '**/*.test.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
          '**/*.bench.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
          '**/*.benchmark.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
        ],
        rules: {
          'vitest/consistent-test-it': [
            'error',
            {
              fn: 'it',
              withinDescribe: 'it',
            },
          ],
          'vitest/no-identical-title': 'error',
          'vitest/no-focused-tests': 'error',
          'vitest/no-import-node-test': 'error',
          'vitest/prefer-hooks-in-order': 'error',
          'vitest/prefer-lowercase-title': 'error',
          'no-unused-expressions': 'off',
          'typescript/explicit-function-return-type': 'off',
        },
        plugins: ['vitest'],
      },
      {
        files: ['**/scripts/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
        rules: {
          'no-console': 'off',
          'typescript/explicit-function-return-type': 'off',
        },
      },
      {
        files: [
          '**/cli/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
          '**/cli.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
        ],
        rules: {
          'no-console': 'off',
        },
      },
      {
        files: ['**/*.js', '**/*.cjs'],
        rules: {
          'typescript/no-require-imports': 'off',
        },
      },
      {
        files: [
          '**/*.config.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
          '**/*.config.*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
        ],
        rules: {
          'no-console': 'off',
          'typescript/explicit-function-return-type': 'off',
        },
      },
      {
        files: ['**/*.vue'],
        plugins: ['vue'],
        jsPlugins: ['oxlint-plugin-vize'],
        rules: {
          ...vize.recommended,
          'vize/ssr/no-browser-globals-in-ssr': 'off',
          'vize/ssr/no-hydration-mismatch': 'off',
        },
      },
      {
        files: ['packages/eval/src/main.ts'],
        rules: {
          'no-console': 'off',
        },
      },
    ],
  },
})
