import js from '@eslint/js';
import globals from 'globals';

const page = { ...globals.browser, ytcfg: 'readonly' }; // ytcfg: YouTube's page config

export default [
  { ignores: ['personal/', 'scratch/', '**/.wrangler/'] },
  js.configs.recommended,
  { rules: { 'no-empty': ['error', { allowEmptyCatch: true }] } },
  { files: ['src/**'], languageOptions: { sourceType: 'script', globals: page } },
  { files: ['worker/**'], languageOptions: { globals: globals.serviceworker } },
  { files: ['tools/**'], languageOptions: { globals: { ...globals.node, ...page } } }, // tools send functions into the page
];
