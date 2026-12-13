import parser from '@typescript-eslint/parser';

export default [{
  files: ['**/*.ts', '**/*.tsx'],
  languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  rules: {
    'no-unreachable': 'error',
    'no-duplicate-case': 'error',
    'no-dupe-else-if': 'error',
    'no-async-promise-executor': 'error',
    'no-fallthrough': 'error',
    'no-self-assign': 'error',
    'no-unsafe-finally': 'error',
    'no-cond-assign': 'error',
  },
}];
