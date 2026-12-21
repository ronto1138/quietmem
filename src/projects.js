// Project label for a session, from its working directory.
// First matching rule in config.projects.rules wins; otherwise the last path segment.

const lastSegment = p => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop();

export function projectOf(cwd, cfg, fallback = 'default') {
  if (!cwd) return fallback;
  const p = String(cwd).replace(/\\/g, '/');
  for (const r of cfg.projects.rules || []) {
    if (new RegExp(r.match, 'i').test(p)) return r.label;
  }
  return lastSegment(p) || fallback;
}

/**
 * A project label made safe to use inside a file name: only [A-Za-z0-9_.-], runs of anything else become one "_",
 * no leading dot, at most 80 characters. The label stored in chunks.project is never altered; use this only
 * where a label becomes part of a path.
 */
export const safeLabel = s => String(s ?? '').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_').slice(0, 80) || 'default';
