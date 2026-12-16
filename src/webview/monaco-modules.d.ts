// Types for monaco-editor ESM modules that ship without .d.ts files.
declare module 'monaco-editor/esm/vs/basic-languages/graphql/graphql.js' {
  import type { languages } from 'monaco-editor/esm/vs/editor/editor.api.js';
  export const conf: languages.LanguageConfiguration;
  export const language: languages.IMonarchLanguage;
}
declare module 'monaco-editor/esm/vs/basic-languages/javascript/javascript.js' {
  import type { languages } from 'monaco-editor/esm/vs/editor/editor.api.js';
  export const conf: languages.LanguageConfiguration;
  export const language: languages.IMonarchLanguage;
}
declare module 'monaco-editor/esm/vs/editor/browser/*.js';
declare module 'monaco-editor/esm/vs/editor/contrib/*.js';
declare module 'monaco-editor/esm/vs/editor/common/standaloneStrings.js';
declare module 'monaco-editor/esm/vs/base/*.css';
