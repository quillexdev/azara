// The theme follows the system. A choice in the footer is kept in a cookie, because the server
// has to know it before it sends the page: that way nothing flashes and no inline script is needed.
export const THEME_COOKIE = "azara_theme";

export type Theme = "light" | "dark";

const YEAR = 31_536_000;

/** Null means the system decides. */
export function parseTheme(value: string | undefined): Theme | null {
  return value === "light" || value === "dark" ? value : null;
}

/** Only in the browser: changes the colours at once and keeps the choice for the next visit. */
export function chooseTheme(theme: Theme | null): void {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${THEME_COOKIE}=${theme ?? ""}; path=/; max-age=${theme === null ? 0 : YEAR}; samesite=lax${secure}`;
  if (theme === null) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
