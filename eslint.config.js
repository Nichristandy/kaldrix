import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'client/dist/', 'data/', 'storage/'] },
  js.configs.recommended,
  {
    files: ['server/**/*.js', 'tests/**/*.js', 'tools/**/*.js', '*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
  },
  {
    files: ['client/**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.browser },
  },
];
