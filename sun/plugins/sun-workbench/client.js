window.__ModuleLoader__.load({
  id: '@local/sun-workbench',
  factory(require) {
    const React = require('react');
    const { useEffect, useState } = React;
    const h = React.createElement;

    const API = new URL('api/sun-workbench.dispatch', document.baseURI).href;
    const DIMENSIONS = ['when', 'why', 'how', 'failure', 'recovery', 'artifact'];
    const color = (name, fallback) => `var(${name}, ${fallback})`;

    async function post(action, input) {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, input: input ?? {} }),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('SUN Workbench returned an unreadable response.'); }
      if (!response.ok && data?.ok !== false) throw new Error(`SUN Workbench returned HTTP ${response.status}.`);
      return data;
    }

    function Badge({ children, tone = 'muted' }) {
      const palette = {
        good: color('--dsw-alias-state-success-primary', '#26884a'),
        warn: color('--dsw-alias-state-warn-label', '#8b5a12'),
        bad: color('--dsw-alias-state-error-primary', '#c84336'),
        muted: color('--dsw-alias-label-tertiary', '#8d8780'),
      };
      return h('span', {
        style: {
          display: 'inline-flex', alignItems: 'center', padding: '2px 7px', borderRadius: 5,
          border: `1px solid ${color('--dsw-alias-border-l2', '#e8e4df')}`,
          color: palette[tone] ?? palette.muted, background: 'transparent',
          fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase',
        },
      }, children);
    }

    function Button({ children, onClick, disabled, primary, small, title }) {
      return h('button', {
        type: 'button', onClick, disabled, title,
        style: {
          border: primary ? '1px solid #1f1c19' : `1px solid ${color('--dsw-alias-border-l3', '#e5e0da')}`,
          background: primary ? '#1f1c19' : '#ffffff', color: primary ? '#ffffff' : '#2b2723',
          borderRadius: 7, padding: small ? '4px 9px' : '6px 12px', cursor: disabled ? 'default' : 'pointer',
          font: 'inherit', fontSize: small ? 11.5 : 12.5, fontWeight: 500, opacity: disabled ? 0.42 : 1,
          lineHeight: 1.4,
        },
      }, children);
    }

    function Card({ children, style }) {
      return h('div', {
        style: {
          border: `1px solid ${color('--dsw-alias-border-l2', '#e8e4df')}`,
          borderRadius: 11, background: '#ffffff', padding: 14, minWidth: 0, ...style,
        },
      }, children);
    }

    function Field({ label, children, hint }) {
      return h('label', { style: { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5, fontWeight: 500 } },
        h('span', null, label),
        children,
        hint ? h('span', { style: { fontWeight: 400, color: color('--dsw-alias-label-tertiary', '#8d8780'), fontSize: 11.5, lineHeight: 1.4 } }, hint) : null);
    }

    function PageTitle({ title, children }) {
      return h('div', { style: { marginBottom: 14, maxWidth: 880 } },
        h('h1', { style: { margin: 0, fontSize: 23, letterSpacing: '-0.035em', fontWeight: 600 } }, title),
        children ? h('p', { style: { margin: '6px 0 0', fontSize: 13, lineHeight: 1.55, color: color('--dsw-alias-label-secondary', '#625d57') } }, children) : null);
    }

    function McpTab({ catalog, request, busy }) {
      const [probe, setProbe] = useState(null);
      const mcp = catalog?.catalog?.mcp ?? [];
      const report = catalog?.report;
      const integration = catalog?.integration;
      async function run(action, input) {
        const result = await request(action, input);
        if (result?.probe) setProbe(result.probe);
        return result;
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 980 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
          h('div', { style: { flex: 1, minWidth: 260, fontSize: 12.5, color: color('--dsw-alias-label-secondary', '#625d57') } },
            report?.available
              ? `Checker report: ${report.checkedAt ?? 'unknown time'} · ${report.counts?.runtimeVerified ?? 0} runtime-verified · ${report.counts?.listedOnly ?? 0} listed-only`
              : 'No checker report imported yet. Refresh it from the private SUN MCP checker repository.'),
          h(Button, { onClick: () => run('catalog.refresh', {}), disabled: Boolean(busy), small: true }, busy === 'catalog.refresh' ? 'Refreshing…' : 'Refresh checker report'),
          report?.privateReportUrl ? h('a', { href: report.privateReportUrl, target: '_blank', rel: 'noreferrer', style: { fontSize: 12, color: color('--dsw-alias-link', '#355c9e') } }, 'Open checker') : null),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 } },
          mcp.map((entry) => h(Card, { key: entry.id },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' } },
              h('div', { style: { minWidth: 0 } },
                h('strong', { style: { fontSize: 14 } }, entry.name),
                h('div', { style: { fontSize: 11.5, color: color('--dsw-alias-label-tertiary', '#8d8780'), marginTop: 3 } },
                  entry.kind === 'remote-mcp' ? `Remote · ${entry.transport}` : `Pinned npm · ${entry.package?.version ?? 'version unknown'}`)),
              h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } },
                entry.connected ? h(Badge, { tone: 'good' }, 'connected') : null,
                entry.pendingHostIntegration ? h(Badge, { tone: 'warn' }, 'host pending') : null,
                entry.runtimeVerified ? h(Badge, { tone: 'good' }, 'runtime verified') : h(Badge, null, entry.verificationLevel ?? 'unverified'))),
            h('p', { style: { fontSize: 12.5, lineHeight: 1.5, color: color('--dsw-alias-label-secondary', '#625d57'), margin: '9px 0' } }, entry.description),
            h('div', { style: { fontSize: 11.5, lineHeight: 1.5, color: color('--dsw-alias-label-tertiary', '#8d8780'), marginBottom: 10 } },
              entry.checker ? `Checker: ${entry.checker.status}${entry.checker.checkedAt ? ` · ${entry.checker.checkedAt}` : ''}${entry.checker.toolCount ? ` · ${entry.checker.toolCount} tools` : ''}` : 'No checker row for this entry.'),
            h('div', { style: { display: 'flex', gap: 7, flexWrap: 'wrap' } },
              entry.kind === 'remote-mcp' ? h(Button, { small: true, disabled: Boolean(busy), onClick: () => run('catalog.probe', { id: entry.id }) }, 'Probe') : null,
              entry.kind === 'remote-mcp' && !entry.connected ? h(Button, { small: true, primary: true, disabled: Boolean(busy), onClick: () => run('catalog.connect', { id: entry.id }) }, 'Connect') : null,
              entry.connected ? h(Button, { small: true, disabled: Boolean(busy), onClick: () => run('catalog.disconnect', { id: entry.id }) }, 'Disconnect') : null,
              entry.kind === 'pinned-npm' && !entry.localSetupAvailable ? h('span', { style: { fontSize: 11.5, color: color('--dsw-alias-label-tertiary', '#8d8780'), alignSelf: 'center' } }, 'Local installer not enabled in this build.') : null))),
        ),
        probe ? h(Card, { style: { borderColor: color('--dsw-alias-state-success-primary', '#26884a') } },
          h('strong', { style: { fontSize: 13 } }, `Probe: ${probe.name}`),
          h('div', { style: { marginTop: 6, fontSize: 12, color: color('--dsw-alias-label-secondary', '#625d57') } },
            `Protocol ${probe.protocol ?? 'unknown'} · ${probe.toolCount ?? 0} tools first page${probe.serverVersion ? ` · server ${probe.serverVersion}` : ''}`)) : null,
      );
    }

    function CliTab({ catalog, request, busy }) {
      const cli = catalog?.catalog?.cli ?? [];
      const [customId, setCustomId] = useState('');
      const [customName, setCustomName] = useState('');
      const [customPath, setCustomPath] = useState('');
      const [open, setOpen] = useState({});
      const api = (action, input) => request(action, input);
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 980 } },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 } },
          cli.map((entry) => h(Card, { key: entry.id },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8 } },
              h('strong', { style: { fontSize: 14 } }, entry.name),
              h(Badge, { tone: entry.status === 'registered' || entry.status === 'found' ? 'good' : entry.status === 'unusable' ? 'bad' : 'muted' }, entry.status)),
            h('div', { style: { fontSize: 12, lineHeight: 1.5, color: color('--dsw-alias-label-secondary', '#625d57'), margin: '8px 0' } }, entry.description),
            h('code', { style: { display: 'block', fontSize: 11, color: color('--dsw-alias-label-tertiary', '#8d8780'), overflowWrap: 'anywhere', marginBottom: 10 } }, entry.path ?? 'Not found on PATH'),
            h('div', { style: { display: 'flex', gap: 7, flexWrap: 'wrap' } },
              entry.canRegister && entry.status !== 'registered' && entry.path ? h(Button, { small: true, disabled: Boolean(busy), onClick: () => setOpen({ ...open, [entry.id]: true }) }, 'Register') : null,
              entry.removable ? h(Button, { small: true, disabled: Boolean(busy), onClick: () => api('catalog.remove', { id: entry.id }) }, 'Remove') : null),
            open[entry.id] ? h('div', { style: { marginTop: 10, display: 'flex', flexDirection: 'column', gap: 7 } },
              h(Field, { label: `Confirm path for ${entry.name}` },
                h('input', { value: open[entry.id] === true ? entry.path : open[entry.id], onChange: (e) => setOpen({ ...open, [entry.id]: e.target.value }), style: { padding: '6px 8px', border: `1px solid ${color('--dsw-alias-border-l3', '#e5e0da')}`, borderRadius: 7 } })),
              h(Button, { small: true, disabled: Boolean(busy), onClick: () => api('catalog.register', { id: entry.id, path: open[entry.id] === true ? entry.path : open[entry.id] }) }, 'Register existing executable')) : null))),
        h(Card, null,
          h('strong', { style: { fontSize: 13 } }, 'Add your own existing CLI'),
          h('p', { style: { fontSize: 12, lineHeight: 1.5, color: color('--dsw-alias-label-secondary', '#625d57'), margin: '6px 0 10px' } }, 'Register a native executable by absolute path. SUN never executes it during registration and never edits the global PATH.'),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 9 } },
            h(Field, { label: 'ID' }, h('input', { value: customId, onChange: (e) => setCustomId(e.target.value), placeholder: 'my-tool', style: { padding: '6px 8px', border: `1px solid ${color('--dsw-alias-border-l3', '#e5e0da')}`, borderRadius: 7 } })),
            h(Field, { label: 'Name' }, h('input', { value: customName, onChange: (e) => setCustomName(e.target.value), placeholder: 'My Tool', style: { padding: '6px 8px', border: `1px solid ${color('--dsw-alias-border-l3', '#e5e0da')}`, borderRadius: 7 } })),
            h(Field, { label: 'Absolute executable path' }, h('input', { value: customPath, onChange: (e) => setCustomPath(e.target.value), placeholder: 'C:\\Users\\Selorm\\tools\\tool.exe', style: { padding: '6px 8px', border: `1px solid ${color('--dsw-alias-border-l3', '#e5e0da')}`, borderRadius: 7 } }))),
          h('div', { style: { marginTop: 10 } }, h(Button, { small: true, disabled: Boolean(busy) || !customId || !customPath, onClick: () => api('catalog.register', { id: customId, name: customName || customId, path: customPath }) }, 'Register existing executable'))),
      );
    }

    function ContextTab({ stats, sessions, request, busy }) {
      const [query, setQuery] = useState('');
      const [results, setResults] = useState(null);
      const [read, setRead] = useState(null);
      async function search() {
        const result = await request('context.search', { query, scope: 'workspace', limit: 8, maxChars: 7000 });
        if (result?.ok) setResults(result);
      }
      async function open(result) {
        const data = await request('context.read', { sessionId: result.sessionId, seq: result.seq, before: 2, after: 2, maxChars: 7000 });
        if (data?.ok) setRead(data);
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 980 } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 12.5, color: color('--dsw-alias-label-secondary', '#625d57') } },
            stats ? `${stats.sessions} chats · ${stats.chunks} chunks · ${stats.chars.toLocaleString()} characters archived` : 'Context archive not loaded.'),
          h(Button, { small: true, disabled: Boolean(busy), onClick: () => request('context.rebuild', {}) }, busy === 'context.rebuild' ? 'Rebuilding…' : 'Rebuild context index')),
        stats?.contextDir ? h('div', { style: { fontSize: 11.5, color: color('--dsw-alias-label-tertiary', '#8d8780') } }, `Archive: ${stats.contextDir} · updated ${stats.updatedAt ?? 'not yet'}`) : null,
        h(Card, null,
          h('div', { style: { display: 'flex', gap: 8 } },
            h('input', { value: query, onChange: (e) => setQuery(e.target.value), placeholder: 'Search prior SUN chats…', style: { flex: 1, padding: '7px 10px', border: `1px solid ${color('--dsw-alias-border-l3', '#e5e0da')}`, borderRadius: 8, font: 'inherit' } }),
            h(Button, { primary: true, disabled: Boolean(busy) || !query.trim(), onClick: search }, 'Search')),
          h('div', { style: { marginTop: 8, fontSize: 11.5, lineHeight: 1.5, color: color('--dsw-alias-label-tertiary', '#8d8780') } }, 'Search returns bounded excerpts with session and event references. The model uses the same layer through sun_context_search and sun_context_read.')),
        results ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          results.results?.length ? results.results.map((item, index) => h(Card, { key: `${item.sessionId}-${item.seq}-${index}` },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' } },
              h('span', { style: { fontSize: 11.5, color: color('--dsw-alias-label-tertiary', '#8d8780') } }, `${item.title || item.sessionId} · seq ${item.seq} · ${item.source}`),
              h(Button, { small: true, onClick: () => open(item) }, 'Open')),
            h('p', { style: { margin: '7px 0 0', fontSize: 12.5, lineHeight: 1.55, color: color('--dsw-alias-label-secondary', '#625d57') } }, item.snippet))) : h('div', { style: { fontSize: 12.5, color: color('--dsw-alias-label-secondary', '#625d57') } }, 'No matching excerpts.')) : null,
        read?.items?.length ? h(Card, { style: { background: color('--dsw-alias-markdown-code-block', '#f7f5f2') } },
          h('div', { style: { fontSize: 11.5, color: color('--dsw-alias-label-tertiary', '#8d8780'), marginBottom: 8 } }, `Read: ${read.sessionId} · seq ${read.from}..${read.to}`),
          read.items.map((item) => h('div', { key: `${item.sessionId}-${item.seq}`, style: { marginBottom: 10 } },
            h('div', { style: { fontSize: 11, fontWeight: 600, color: color('--dsw-alias-label-tertiary', '#8d8780') } }, `seq ${item.seq} · ${item.type}`),
            h('pre', { style: { margin: '4px 0 0', whiteSpace: 'pre-wrap', font: 'inherit', fontSize: 12.5, lineHeight: 1.55 } }, item.text)))) : null,
        h('details', null, h('summary', { style: { cursor: 'pointer', fontSize: 12.5, color: color('--dsw-alias-label-secondary', '#625d57') } }, `Archived chats (${sessions?.length ?? 0})`),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5, marginTop: 8 } },
            (sessions ?? []).map((item) => h('div', { key: item.id, style: { display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12 } },
              h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title || item.id),
              h('span', { style: { color: color('--dsw-alias-label-tertiary', '#8d8780'), flex: 'none' } }, `${item.chunks} chunks · ${new Date(item.createdAt).toLocaleDateString()}`))))),
      );
    }

    function JsonBlock({ value }) {
      if (value === null || value === undefined) return null;
      return h('pre', { style: { margin: '8px 0 0', padding: 10, borderRadius: 8, background: color('--dsw-alias-markdown-code-block', '#f7f5f2'), fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 240, overflow: 'auto' } }, JSON.stringify(value, null, 2));
    }

    function LearningTab({ items, request, busy }) {
      const [selectedId, setSelectedId] = useState(null);
      const [task, setTask] = useState(null);
      const [subject, setSubject] = useState('');
      const [goal, setGoal] = useState('');
      const [positive, setPositive] = useState('');
      const [negative, setNegative] = useState('');
      const [dimension, setDimension] = useState('when');
      const [evidenceSummary, setEvidenceSummary] = useState('');
      const [evidenceRef, setEvidenceRef] = useState('');
      const [attempt, setAttempt] = useState('');
      const [pattern, setPattern] = useState({ name: '', when: '', why: '', how: '', failure: '', recovery: '', artifact: '' });
      const [citations, setCitations] = useState({});
      const [reviewed, setReviewed] = useState(false);
      const [examples, setExamples] = useState('');
      const [validation, setValidation] = useState('');
      const [trainReviewed, setTrainReviewed] = useState(false);
      const [transfer, setTransfer] = useState('');
      const [transferReviewed, setTransferReviewed] = useState(false);
      const [result, setResult] = useState(null);

      useEffect(() => {
        if (!selectedId) { setTask(null); return; }
        let live = true;
        post('learning.get', { id: selectedId }).then((data) => { if (live && data?.ok) setTask(data.task); }).catch(() => {});
        return () => { live = false; };
      }, [selectedId]);

      useEffect(() => {
        if (!task) return;
        const next = {};
        for (const d of DIMENSIONS) {
          const match = task.evidence.find((item) => item.dimension === d);
          if (match) next[d] = match.id;
        }
        setCitations(next);
        setReviewed(false);
        setPattern({ name: '', when: '', why: '', how: '', failure: '', recovery: '', artifact: '' });
      }, [task?.id]);

      async function start() {
        const criteria = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean).map((value) => ({ kind: 'contains', value }));
        const data = await request('learning.start', {
          subject, goal, grader: { type: 'text', positive: criteria(positive), negative: criteria(negative) },
        });
        if (data?.task) { setSelectedId(data.task.id); setTask(data.task); setSubject(''); setGoal(''); setPositive(''); setNegative(''); }
      }
      async function addEvidence() {
        const data = await request('learning.advance', { id: selectedId, op: 'evidence.add', evidence: { kind: 'context', dimension, summary: evidenceSummary, ref: evidenceRef || undefined } });
        if (data?.task) setTask(data.task);
        setEvidenceSummary(''); setEvidenceRef('');
      }
      async function gradeAttempt() {
        const data = await request('learning.advance', { id: selectedId, op: 'attempt.grade', text: attempt });
        if (data?.task) { setTask(data.task); setAttempt(''); setResult({ grade: data.grade }); }
      }
      async function reviewPattern() {
        const data = await request('learning.advance', { id: selectedId, op: 'pattern.review', pattern: { ...pattern, evidence: citations, reviewed } });
        if (data?.task) setTask(data.task);
        if (data?.ok) { setReviewed(false); setPattern({ name: '', when: '', why: '', how: '', failure: '', recovery: '', artifact: '' }); }
      }
      async function train() {
        let e, v;
        try { e = JSON.parse(examples); v = JSON.parse(validation); } catch { setResult({ error: 'Examples and validation must be JSON arrays.' }); return; }
        if (!Array.isArray(e) || !Array.isArray(v)) { setResult({ error: 'Examples and validation must be JSON arrays.' }); return; }
        const reviewedOf = (arr) => arr.map((item) => ({ ...item, reviewed: trainReviewed }));
        const data = await request('learning.train', { id: selectedId, examples: reviewedOf(e), validation: reviewedOf(v) });
        if (data?.task) setTask(data.task);
        setResult({ train: data });
      }
      async function promote() {
        let t;
        try { t = JSON.parse(transfer); } catch { setResult({ error: 'Transfer examples must be a JSON array.' }); return; }
        if (!Array.isArray(t)) { setResult({ error: 'Transfer examples must be a JSON array.' }); return; }
        const data = await request('learning.advance', { id: selectedId, op: 'promote', transfer: t.map((item) => ({ ...item, reviewed: transferReviewed })) });
        if (data?.task) setTask(data.task);
        setResult({ promote: data });
      }
      const evidenceFor = (d) => (task?.evidence ?? []).filter((item) => item.dimension === d);
      const inputStyle = { padding: '6px 8px', border: `1px solid ${color('--dsw-alias-border-l3', '#e5e0da')}`, borderRadius: 7, font: 'inherit', fontSize: 12.5 };

      return h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(210px, 260px) minmax(0, 1fr)', gap: 16, alignItems: 'start', maxWidth: 1080 } },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h(Card, null,
            h('strong', { style: { fontSize: 13 } }, 'New learning task'),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 7, marginTop: 8 } },
              h(Field, { label: 'Subject' }, h('input', { value: subject, onChange: (e) => setSubject(e.target.value), placeholder: 'animation', style: inputStyle })),
              h(Field, { label: 'Goal' }, h('input', { value: goal, onChange: (e) => setGoal(e.target.value), placeholder: 'What should the skill make reliable?', style: inputStyle })),
              h(Field, { label: 'Positive criteria (one per line)', hint: 'Text the attempt must contain.' }, h('textarea', { value: positive, onChange: (e) => setPositive(e.target.value), rows: 2, style: inputStyle })),
              h(Field, { label: 'Negative criteria (one per line)' }, h('textarea', { value: negative, onChange: (e) => setNegative(e.target.value), rows: 2, style: inputStyle })),
              h(Button, { primary: true, disabled: Boolean(busy) || !subject.trim() || !goal.trim() || !positive.trim(), onClick: start }, 'Start learning task'))),
          h(Card, null,
            h('strong', { style: { fontSize: 13 } }, 'Tasks'),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 } },
              (items ?? []).map((item) => h('button', {
                key: item.id, type: 'button', onClick: () => setSelectedId(item.id),
                style: { textAlign: 'left', border: 0, borderRadius: 7, padding: '7px 8px', cursor: 'pointer', background: item.id === selectedId ? color('--dsw-alias-interactive-bg-hover', '#f2efeb') : 'transparent', font: 'inherit' },
              }, h('div', { style: { fontSize: 12.5, fontWeight: 500 } }, item.subject), h('div', { style: { fontSize: 11, color: color('--dsw-alias-label-tertiary', '#8d8780') } }, `${item.stage} · ${item.evidenceCount} evidence · ${item.patternCount} patterns`))))),
        ),
        task ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 } },
          h(Card, null,
            h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 10 } },
              h('div', null, h('strong', { style: { fontSize: 15 } }, task.subject), h('div', { style: { fontSize: 12, marginTop: 4, color: color('--dsw-alias-label-secondary', '#625d57') } }, task.goal)),
              h(Badge, { tone: task.stage === 'published' ? 'good' : 'muted' }, task.stage)),
            h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11.5, color: color('--dsw-alias-label-tertiary', '#8d8780'), marginTop: 10 } },
              h('span', null, `Evidence ${task.evidence.length}`), h('span', null, `Patterns ${task.patterns.length}`), h('span', null, `Attempts ${task.attempts.length}`),
              task.training?.last ? h('span', null, `Val accuracy ${task.training.last.validation?.accuracy ?? 'n/a'}`) : null),
            task.patterns?.length ? h('div', { style: { marginTop: 12 } }, h('div', { style: { fontSize: 12, fontWeight: 600, marginBottom: 5 } }, 'Reviewed patterns'),
              task.patterns.map((item) => h('div', { key: item.id, style: { marginBottom: 6, fontSize: 12, lineHeight: 1.55 } }, h('strong', null, `${item.name}: `), item.when, ' → ', item.how))) : null,
            task.training?.lastPromotion?.promoted ? h('div', { style: { marginTop: 10, padding: '8px 10px', borderRadius: 8, background: color('--dsw-alias-state-success-tertiary', '#edf7f0'), fontSize: 12 } }, 'Published as a SUN skill. It is now readable by other models in this SUN installation.') : null),
          task.stage !== 'published' ? h(Card, null,
            h('strong', { style: { fontSize: 13 } }, '1. Add evidence'),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8, marginTop: 8 } },
              h(Field, { label: 'Dimension' }, h('select', { value: dimension, onChange: (e) => setDimension(e.target.value), style: inputStyle }, DIMENSIONS.map((d) => h('option', { key: d, value: d }, d)))),
              h(Field, { label: 'Summary' }, h('input', { value: evidenceSummary, onChange: (e) => setEvidenceSummary(e.target.value), style: inputStyle })),
              h(Field, { label: 'Reference (optional)' }, h('input', { value: evidenceRef, onChange: (e) => setEvidenceRef(e.target.value), placeholder: 'URL, file, attempt:…', style: inputStyle }))),
            h('div', { style: { marginTop: 8 } }, h(Button, { small: true, disabled: Boolean(busy) || !evidenceSummary.trim(), onClick: addEvidence }, 'Add evidence'))) : null,
          task.stage !== 'published' ? h(Card, null,
            h('strong', { style: { fontSize: 13 } }, '2. Grade an attempt'),
            h('div', { style: { marginTop: 8 } }, h('textarea', { value: attempt, onChange: (e) => setAttempt(e.target.value), rows: 3, placeholder: 'Attempt output under the task criteria', style: { ...inputStyle, width: '100%' } })),
            h('div', { style: { marginTop: 8 } }, h(Button, { small: true, disabled: Boolean(busy) || !attempt.trim(), onClick: gradeAttempt }, 'Grade attempt')),
            result?.grade ? h('div', { style: { marginTop: 8, fontSize: 12 } }, `Result: ${result.grade.passed ? 'passed' : 'failed'} (${result.grade.positive.passed}/${result.grade.positive.total} positive; ${result.grade.negative.triggered}/${result.grade.negative.total} negative triggered).`) : null) : null,
          task.stage !== 'published' ? h(Card, null,
            h('strong', { style: { fontSize: 13 } }, '3. Review the memory pattern'),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8, marginTop: 8 } },
              ...[['name', 'Name'], ['when', 'When to use it'], ['why', 'Why it works'], ['how', 'How to apply it'], ['failure', 'What can go wrong'], ['recovery', 'Recovery'], ['artifact', 'Artifact check']].map(([key, label]) => h(Field, { key, label }, h('input', { value: pattern[key], onChange: (e) => setPattern({ ...pattern, [key]: e.target.value }), style: inputStyle })))),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8, marginTop: 8 } },
              DIMENSIONS.map((d) => h(Field, { key: d, label: `Evidence: ${d}` }, h('select', { value: citations[d] ?? '', onChange: (e) => setCitations({ ...citations, [d]: e.target.value }), style: inputStyle }, h('option', { value: '' }, 'Select evidence'), evidenceFor(d).map((item) => h('option', { key: item.id, value: item.id }, `${item.id} — ${String(item.summary).slice(0, 45)}`)))))),
            h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 9, fontSize: 12 } }, h('input', { type: 'checkbox', checked: reviewed, onChange: (e) => setReviewed(e.target.checked) }), 'I reviewed this pattern and its evidence.'),
            h('div', { style: { marginTop: 8 } }, h(Button, { small: true, disabled: Boolean(busy) || !reviewed || DIMENSIONS.some((d) => !citations[d]), onClick: reviewPattern }, 'Add reviewed pattern'))) : null,
          task.stage !== 'published' ? h(Card, null,
            h('strong', { style: { fontSize: 13 } }, '4. Train the judgment model'),
            h('p', { style: { fontSize: 11.5, lineHeight: 1.5, color: color('--dsw-alias-label-tertiary', '#8d8780'), margin: '6px 0' } }, 'Provide reviewed labeled examples as JSON arrays: [{"text":"…","label":1}]. Both classes are required; validation must be held out.'),
            h('textarea', { value: examples, onChange: (e) => setExamples(e.target.value), rows: 3, placeholder: 'Examples JSON', style: { ...inputStyle, width: '100%', marginBottom: 7 } }),
            h('textarea', { value: validation, onChange: (e) => setValidation(e.target.value), rows: 2, placeholder: 'Validation JSON', style: { ...inputStyle, width: '100%' } }),
            h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 9, fontSize: 12 } }, h('input', { type: 'checkbox', checked: trainReviewed, onChange: (e) => setTrainReviewed(e.target.checked) }), 'I reviewed these training and validation examples.'),
            h('div', { style: { marginTop: 8 } }, h(Button, { small: true, disabled: Boolean(busy) || !trainReviewed, onClick: train }, 'Train candidate'))) : null,
          task.stage !== 'published' ? h(Card, null,
            h('strong', { style: { fontSize: 13 } }, '5. Promote after independent transfer'),
            h('p', { style: { fontSize: 11.5, lineHeight: 1.5, color: color('--dsw-alias-label-tertiary', '#8d8780'), margin: '6px 0' } }, 'Provide a fresh transfer set as JSON: [{"text":"…","label":0|1}]. It must be disjoint from training and validation. The skill is published only if accuracy and improvement gates pass.'),
            h('textarea', { value: transfer, onChange: (e) => setTransfer(e.target.value), rows: 3, placeholder: 'Transfer JSON', style: { ...inputStyle, width: '100%' } }),
            h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 9, fontSize: 12 } }, h('input', { type: 'checkbox', checked: transferReviewed, onChange: (e) => setTransferReviewed(e.target.checked) }), 'I reviewed this independent transfer set.'),
            h('div', { style: { marginTop: 8 } }, h(Button, { small: true, disabled: Boolean(busy) || !transferReviewed, onClick: promote }, 'Evaluate transfer and publish'))) : null,
          result?.train || result?.promote ? h(Card, { style: { background: color('--dsw-alias-markdown-code-block', '#f7f5f2') } },
            h('strong', { style: { fontSize: 12 } }, 'Last result'),
            h(JsonBlock, { value: result.train ?? result.promote }),
            h('div', { style: { marginTop: 7, fontSize: 11.5, color: color('--dsw-alias-label-tertiary', '#8d8780') } }, 'Experimental tiny online-trained model. Learned skills are for SUN use; verify outputs before relying on them.')) : null,
        ) : h(Card, null, h('div', { style: { fontSize: 13, color: color('--dsw-alias-label-secondary', '#625d57') } }, 'Start a task or select an existing one.')),
      );
    }

    function ShopTab({ shop, catalog, request, busy, setTab }) {
      const [filter, setFilter] = useState('all');
      const entries = shop?.entries ?? [];
      const catalogMcp = new Map((catalog?.catalog?.mcp ?? []).map((entry) => [entry.id, entry]));
      const visible = entries.filter((entry) => filter === 'all' || entry.kind === filter);
      const levelTone = { Verified: 'good', Runs: 'warn', Listed: 'muted' };
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 1040 } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
          h('p', { style: { margin: 0, fontSize: 12.5, lineHeight: 1.55, color: color('--dsw-alias-label-secondary', '#625d57'), maxWidth: 700 } },
            'A local tool shop. Listed means the tool exists in its public source. Runs means a clean Windows machine installed it and its version command worked. Verified means its fixture task produced a checked result. Availability is not a safety review.'),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
            [['all', 'All'], ['cli', 'CLI'], ['mcp', 'MCP']].map(([id, label]) => h('button', {
              key: id, type: 'button', onClick: () => setFilter(id),
              style: { border: `1px solid ${filter === id ? '#1f1c19' : color('--dsw-alias-border-l3', '#e5e0da')}`, background: filter === id ? '#1f1c19' : '#fff', color: filter === id ? '#fff' : '#4a443e', borderRadius: 7, padding: '5px 9px', fontSize: 11.5, cursor: 'pointer', font: 'inherit' },
            }, label)))),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(285px, 1fr))', gap: 12 } },
          visible.map((entry) => {
            const live = catalogMcp.get(entry.id);
            const badge = entry.kind === 'mcp' && live ? (live.connected ? 'Connected' : live.verificationLevel === 'runtime-verified' ? 'Verified' : live.listedOnly ? 'Listed' : 'Unverified') : entry.level;
            const tone = badge === 'Connected' || badge === 'Verified' ? 'good' : badge === 'Runs' ? 'warn' : 'muted';
            return h(Card, { key: entry.id },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' } },
                h('div', null, h('strong', { style: { fontSize: 15 } }, entry.name),
                  h('div', { style: { marginTop: 3, fontSize: 11.5, color: color('--dsw-alias-label-tertiary', '#8d8780') } }, `${entry.kind === 'mcp' ? 'MCP' : 'CLI'}${entry.version ? ` · v${entry.version}` : ''}`)),
                h(Badge, { tone }, badge)),
              h('p', { style: { fontSize: 12.5, lineHeight: 1.55, color: color('--dsw-alias-label-secondary', '#625d57'), margin: '9px 0' } },
                entry.note || (entry.installable ? 'Pinned portable Windows release with a fixture check.' : 'This entry is listed, but SUN has no one-click installer for it yet.')),
              h('div', { style: { fontSize: 11.5, lineHeight: 1.5, color: color('--dsw-alias-label-tertiary', '#8d8780'), minHeight: 32 } },
                entry.checkedAt ? `Clean Windows check: ${entry.checkedAt}` : 'No clean Windows check published for this version yet.',
                entry.installed ? ' · Installed in SUN' : ''),
              h('div', { style: { display: 'flex', gap: 7, flexWrap: 'wrap', marginTop: 10 } },
                entry.installable && !entry.installed ? h(Button, { primary: true, small: true, disabled: Boolean(busy), onClick: () => request('shop.install', { id: entry.id }) }, 'Install') : null,
                entry.installable && entry.installed ? h(Button, { small: true, disabled: Boolean(busy), onClick: () => request('shop.verify', { id: entry.id }) }, 'Run fixture check') : null,
                entry.installable && entry.installed ? h(Button, { small: true, disabled: Boolean(busy), onClick: () => request('shop.remove', { id: entry.id }) }, 'Remove') : null,
                entry.kind === 'mcp' ? h(Button, { small: true, disabled: Boolean(busy), onClick: () => setTab('mcp') }, 'Open MCP page') : null,
                entry.kind === 'cli' && !entry.installable ? h(Button, { small: true, disabled: Boolean(busy), onClick: () => setTab('cli') }, 'Open CLI page') : null,
                entry.kind === 'mcp' && live?.kind === 'remote-mcp' ? h(Button, { small: true, primary: !live.connected, disabled: Boolean(busy), onClick: () => request(live.connected ? 'catalog.disconnect' : 'catalog.connect', { id: entry.id }) }, live.connected ? 'Disconnect' : 'Connect') : null),
              h('a', { href: entry.source, target: '_blank', rel: 'noreferrer', style: { display: 'inline-block', marginTop: 9, fontSize: 11.5, color: color('--dsw-alias-link', '#355c9e') } }, 'Official source'));
          })),
      );
    }

    function WorkbenchPage() {
      const [tab, setTab] = useState('shop');
      const [shop, setShop] = useState(null);
      const [catalog, setCatalog] = useState(null);
      const [contextStats, setContextStats] = useState(null);
      const [contextSessions, setContextSessions] = useState(null);
      const [learningItems, setLearningItems] = useState([]);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState(null);
      const [notice, setNotice] = useState(null);
      const [confirm, setConfirm] = useState(null);
      const [loading, setLoading] = useState(true);

      useEffect(() => {
        let live = true;
        (async () => {
          try {
            const [shopList, cat, stats, list, learning] = await Promise.all([
              post('shop.list', {}), post('catalog.list', {}), post('context.stats', {}), post('context.list', {}), post('learning.list', {}),
            ]);
            if (!live) return;
            if (shopList?.ok) setShop(shopList);
            if (cat?.ok) setCatalog(cat);
            if (stats?.ok) setContextStats(stats);
            if (list?.ok) setContextSessions(list.sessions);
            if (learning?.ok) setLearningItems(learning.items);
          } catch (cause) {
            if (live) setError(cause?.message ?? String(cause));
          } finally {
            if (live) setLoading(false);
          }
        })();
        return () => { live = false; };
      }, []);

      async function request(action, input) {
        if (busy) return null;
        setBusy(action);
        setError(null);
        try {
          const data = await post(action, input);
          if (data?.confirmationRequired) {
            setConfirm({ action, input: input ?? {}, disclosure: data.disclosure, proposal: data.proposal });
            return data;
          }
          if (!data?.ok) {
            setError(data?.error?.message ?? `${action} failed.`);
            return data;
          }
          if (data.notice) setNotice(data.notice);
          if (action.startsWith('catalog.')) {
            if (data.catalog) setCatalog(data);
            else {
              const fresh = await post('catalog.list', {});
              if (fresh?.ok) setCatalog(fresh);
            }
          }
          if (action === 'context.rebuild' || action === 'context.stats' || action === 'context.list') {
            const [stats, list] = await Promise.all([post('context.stats', {}), post('context.list', {})]);
            if (stats?.ok) setContextStats(stats);
            if (list?.ok) setContextSessions(list.sessions);
          }
          if (action.startsWith('learning.')) {
            const fresh = await post('learning.list', {});
            if (fresh?.ok) setLearningItems(fresh.items);
          }
          if (action.startsWith('shop.')) {
            const fresh = await post('shop.list', {});
            if (fresh?.ok) setShop(fresh);
          }
          return data;
        } catch (cause) {
          setError(cause?.message ?? String(cause));
          return null;
        } finally {
          setBusy('');
        }
      }

      async function confirmNow() {
        if (!confirm) return;
        const pending = confirm;
        setConfirm(null);
        await request(pending.action, { ...pending.input, confirmed: true });
      }

      const tabs = [
        ['shop', 'Shop'], ['mcp', 'MCP'], ['cli', 'CLI tools'], ['context', 'Context'], ['learning', 'Learning'],
      ];
      return h('div', { style: { height: '100%', overflowY: 'auto', background: color('--dsw-alias-bg-base', '#fcfaf8'), color: color('--dsw-alias-label-primary', '#1d1b18'), padding: '24px 28px 44px', boxSizing: 'border-box' } },
        h(PageTitle, { title: 'SUN Workbench' }, 'Curated tools, a bounded local memory layer, and evidence-first skill learning. Every side effect is explicit; availability is not safety.'),
        h('div', { style: { display: 'flex', gap: 6, borderBottom: `1px solid ${color('--dsw-alias-border-l2', '#e8e4df')}`, marginBottom: 16 } },
          tabs.map(([id, label]) => h('button', {
            key: id, type: 'button', onClick: () => { setTab(id); setError(null); setNotice(null); },
            style: { background: 'transparent', border: 0, borderBottom: tab === id ? '2px solid #1f1c19' : '2px solid transparent', padding: '8px 10px', font: 'inherit', fontSize: 12.5, fontWeight: tab === id ? 600 : 500, color: tab === id ? '#1f1c19' : color('--dsw-alias-label-tertiary', '#8d8780'), cursor: 'pointer' },
          }, label))),
        error ? h('div', { role: 'alert', style: { marginBottom: 12, padding: '9px 12px', borderRadius: 8, border: `1px solid ${color('--dsw-alias-state-error-primary', '#c84336')}`, color: color('--dsw-alias-state-error-primary', '#c84336'), fontSize: 12.5 } }, error) : null,
        notice ? h('div', { role: 'status', style: { marginBottom: 12, padding: '9px 12px', borderRadius: 8, background: color('--dsw-alias-state-success-tertiary', '#edf7f0'), color: color('--dsw-alias-label-secondary', '#625d57'), fontSize: 12.5 } }, notice) : null,
        confirm ? h('div', { role: 'alertdialog', style: { marginBottom: 14, padding: 14, borderRadius: 10, background: '#fff8e7', border: '1px solid #ecd8a6' } },
          h('strong', { style: { fontSize: 13 } }, 'Confirm this external action'),
          h('p', { style: { fontSize: 12.5, lineHeight: 1.55, margin: '7px 0' } }, confirm.disclosure),
          h('div', { style: { display: 'flex', gap: 8 } },
            h(Button, { small: true, primary: true, onClick: confirmNow }, 'Confirm'),
            h(Button, { small: true, onClick: () => setConfirm(null) }, 'Cancel'))) : null,
        loading ? h('div', { style: { fontSize: 13, color: color('--dsw-alias-label-secondary', '#625d57') } }, 'Loading Workbench…')
          : tab === 'shop' ? h(ShopTab, { shop, catalog, request, busy, setTab })
            : tab === 'mcp' ? h(McpTab, { catalog, request, busy })
              : tab === 'cli' ? h(CliTab, { catalog, request, busy })
                : tab === 'context' ? h(ContextTab, { stats: contextStats, sessions: contextSessions, request, busy })
                  : h(LearningTab, { items: learningItems, request, busy }),
      );
    }

    function PanelIcon({ layout }) {
      return h('button', {
        type: 'button', title: 'Workbench', 'aria-label': 'Workbench', onClick: () => layout.selectPanel('sun-workbench'),
        style: { width: 30, height: 30, display: 'grid', placeItems: 'center', cursor: 'pointer', borderRadius: 8, border: 'none', background: 'transparent', color: color('--dsw-alias-label-secondary', '#625d57') },
      }, h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('circle', { cx: 12, cy: 12, r: 3.2 }),
        h('path', { d: 'M12 2.8v2.5M12 18.7v2.5M4.4 4.4l1.8 1.8M17.8 17.8l1.8 1.8M2.8 12h2.5M18.7 12h2.5M4.4 19.6l1.8-1.8M17.8 6.2l1.8-1.8' })));
    }

    return {
      inject: ['slots', 'layout'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: 'sun-workbench', order: 60, label: 'Workbench' },
          () => h(PanelIcon, { layout: ctx.layout }),
        ));
        ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: 'sun-workbench' },
          WorkbenchPage,
        ));
      },
    };
  },
});
