/**
 * Join a path under Vite `base`.
 * GitHub Pages uses `/exit-rush/`. Capacitor (`capacitor://localhost`) and
 * local builds use `/`. Never hard-code the Pages prefix.
 */
export function publicUrl(rel: string): string {
  const raw = import.meta.env.BASE_URL || '/';
  const base = raw.endsWith('/') ? raw : `${raw}/`;
  return `${base}${rel.replace(/^\//, '')}`;
}
