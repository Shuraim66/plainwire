/** Requests folder resolution. Pure so it is unit-testable without vscode. */

export const DEFAULT_REQUESTS_FOLDER = 'plainwire';

/** The configured `plainwire.requestsFolder` when set, else `plainwire`. */
export function pickFolderSetting(requestsFolder: string | undefined): string {
  return requestsFolder?.trim() || DEFAULT_REQUESTS_FOLDER;
}
