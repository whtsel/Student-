// Autonomy tiers for a single-brain (Garlic 9B) run.
// auto     → inside the approved workspace, reversible, no external side effects
// grant    → allowlisted network/install, approved once per session
// ask      → batched owner approval (escapes workspace, destructive, external help)

const ALLOWED_HOSTS = new Set([
  'github.com', 'api.github.com', 'codeload.github.com',
  'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org',
  'learn.microsoft.com', 'docs.python.org', 'developer.mozilla.org',
]);

export class AutonomyPolicy {
  constructor(opts = {}) {
    this.workspace = opts.workspace || '';
    this.granted = new Set(opts.granted || []); // e.g. ['network', 'install']
    this.allowedHosts = new Set([...ALLOWED_HOSTS, ...(opts.allowedHosts || [])]);
    this.maxMinutes = opts.maxMinutes ?? 90;
    this.maxSteps = opts.maxSteps ?? 30;
    this.startedAt = Date.now();
    this.steps = 0;
  }

  grant(scope) {
    this.granted.add(scope);
  }

  hostAllowed(url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      return this.allowedHosts.has(host);
    } catch { return false; }
  }

  insideWorkspace(path) {
    if (!this.workspace || !path) return false;
    const norm = String(path).replace(/\\/g, '/');
    const root = String(this.workspace).replace(/\\/g, '/').replace(/\/+$/, '');
    return norm.startsWith(root + '/') || norm === root;
  }

  decide(action) {
    const kind = action.kind || 'read';
    const path = action.path || '';
    const destructive = Boolean(action.destructive);
    if (destructive || action.remotePush || action.outsideWorkspace) return 'ask';
    if (kind === 'help') return 'ask';
    if (kind === 'network' || kind === 'install') {
      if (action.url && !this.hostAllowed(action.url)) return 'ask';
      return this.granted.has(kind) ? 'auto' : 'grant';
    }
    if (path && !this.insideWorkspace(path)) return 'ask';
    return 'auto';
  }

  checkpointNeeded() {
    const minutes = (Date.now() - this.startedAt) / 60000;
    return minutes >= this.maxMinutes || this.steps >= this.maxSteps;
  }

  tick() {
    this.steps++;
    return this.checkpointNeeded();
  }
}
