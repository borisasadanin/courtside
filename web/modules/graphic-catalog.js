// Shared by the web build and the API. Keep published versions for old films.
export const THEMES = [
  { id: "standard", name: "Standard" },
  { id: "christmas", name: "Jul" },
  { id: "easter", name: "Påsk" },
];
export const GRAPHIC_VERSION = "1";
export const GRAPHIC_VERSIONS = [GRAPHIC_VERSION];

export function graphicChoice(choice) {
  const version = choice?.version ?? GRAPHIC_VERSION;
  if (!GRAPHIC_VERSIONS.includes(version)) throw new Error("Okänd grafikversion");
  const theme = THEMES.some((t) => t.id === choice?.theme) ? choice.theme : "standard";
  return { version, theme };
}
