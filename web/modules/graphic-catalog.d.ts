export const THEMES: readonly {id: string; name: string}[];
export const GRAPHIC_VERSION: string;
export const GRAPHIC_VERSIONS: readonly string[];
export function graphicChoice(choice?: { version?: string; theme?: string }): {version: string; theme: string};
