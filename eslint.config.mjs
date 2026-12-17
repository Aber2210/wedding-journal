/* ESLint 9 flat config（G-01）
   范围：functions/（Pages Functions，ESM）+ build/（构建与测试脚本，CJS）。
   public/ 单文件应用的内联脚本仍由 build/lint.js 抽片段做 node --check；第三方 min.js 不纳入。
   运行：npm run lint（含 eslint .） */
const workerGlobals = {
  console: 'readonly', crypto: 'readonly', Response: 'readonly', Request: 'readonly', Headers: 'readonly',
  URL: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
  FormData: 'readonly', File: 'readonly', Blob: 'readonly', AbortController: 'readonly', AbortSignal: 'readonly',
  fetch: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
  caches: 'readonly', atob: 'readonly', btoa: 'readonly', ReadableStream: 'readonly', TransformStream: 'readonly',
  Uint8Array: 'readonly', ArrayBuffer: 'readonly', DataView: 'readonly', WebAssembly: 'readonly',
};
const nodeGlobals = {
  console: 'readonly', process: 'readonly', Buffer: 'readonly', __dirname: 'readonly', __filename: 'readonly',
  module: 'writable', exports: 'writable', require: 'readonly', global: 'readonly', globalThis: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
  URL: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
  Response: 'readonly', Request: 'readonly', Headers: 'readonly', fetch: 'readonly', FormData: 'readonly', File: 'readonly',
  crypto: 'readonly', structuredClone: 'readonly', performance: 'readonly', WebSocket: 'readonly',
  ReadableStream: 'readonly', TransformStream: 'readonly', Uint8Array: 'readonly', ArrayBuffer: 'readonly',
  /* 测试里用 jsdom 提供的浏览器全局 */
  document: 'readonly', window: 'readonly', navigator: 'readonly', getComputedStyle: 'readonly',
  localStorage: 'readonly', sessionStorage: 'readonly', HTMLElement: 'readonly', Node: 'readonly',
  Event: 'readonly', CustomEvent: 'readonly', KeyboardEvent: 'readonly', MouseEvent: 'readonly',
  requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly', Image: 'readonly', alert: 'readonly',
  FileReader: 'readonly', DOMParser: 'readonly', XMLHttpRequest: 'readonly', history: 'readonly', location: 'readonly',
};
const baseRules = {
  'no-undef': 'error',
  'no-unused-vars': ['error', { args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none' }],
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-constant-condition': ['error', { checkLoops: false }],
  'no-fallthrough': 'error',
  'no-self-assign': 'error',
  'no-cond-assign': ['error', 'except-parens'],
  'eqeqeq': ['error', 'smart'],
};

export default [
  {
    ignores: [
      'node_modules/**', '.wrangler/**', 'invite-site/**', 'lab/**', 'coverage/**',
      'temp-worker/**', 'public/invite/assets/vendor/**', 'public/invite/assets/maps/**',
      'build/shots/**', '**/*.min.js',
      'build/shot*.js', 'build/diag_*.js', 'build/tmp_*.js',
    ],
  },
  {
    files: ['functions/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: workerGlobals,
    },
    rules: baseRules,
  },
  {
    files: ['build/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: nodeGlobals,
    },
    rules: baseRules,
  },
  /* api-proxy.js 是 Pages Function 源（ESM，部署时由生成器复制），覆盖上面的 commonjs 设置 */
  {
    files: ['build/api-proxy.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: workerGlobals },
    rules: baseRules,
  },
];
