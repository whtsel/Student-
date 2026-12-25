// Garlic 9B (v1.23) OpenAI-compatible client tuned for slow, single-flight PS4 inference.
// Keeps the request prefix byte-stable so Garlic's token-ID snapshot cache stays warm.

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function capText(text, maxChars = 2048) {
  const s = String(text ?? '');
  if (s.length <= maxChars) return { text: s, truncated: false };
  const head = Math.floor(maxChars * 0.65);
  const tail = maxChars - head;
  const marker = `\n...[middle pruned: ${s.length - maxChars} chars]...\n`;
  return { text: s.slice(0, head) + marker + s.slice(s.length - tail), truncated: true };
}

export function stripReasoning(messages) {
  return messages.map((m) => {
    if (!m || typeof m !== 'object' || !Array.isArray(m.content)) return m;
    const cleaned = m.content.flatMap((part) => {
      if (!part || typeof part !== 'object' || !('reasoning_content' in part)) return [part];
      const { reasoning_content: _dropped, ...rest } = part;
      return Object.keys(rest).length ? [rest] : [];
    });
    return { ...m, content: cleaned };
  });
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('Aborted'));
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    function onAbort() { clearTimeout(t); reject(signal.reason || new Error('Aborted')); }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryAfterMs(response) {
  const raw = response.headers.get('retry-after');
  const secs = raw && Number.isFinite(Number(raw)) ? Number(raw) : 5;
  return Math.max(1000, secs * 1000) + 250;
}

export class GarlicClient {
  constructor(opts = {}) {
    this.baseURL = (opts.baseURL || 'http://10.173.225.98:8080').replace(/\/+$/, '');
    this.model = opts.model || 'Qwen3.5-9B';
    this.apiKey = opts.apiKey || '';
    this.system = String(opts.system ?? '');
    // Deep-freeze tools so no caller can mutate schemas between steps.
    this.tools = Object.freeze((opts.tools || []).map((t) => Object.freeze(structuredClone(t))));
    this.toolsJson = stableStringify(this.tools);
    this.maxResultChars = opts.maxResultChars ?? 2048;
    this.fetchImpl = opts.fetch || globalThis.fetch;
    this.healthImpl = opts.health || null; // injectable for tests
    this.stats = { calls: 0, promptTokens: 0, cachedTokens: 0, completionTokens: 0, busyWaits: 0 };
    this._chain = Promise.resolve();
  }

  // Every request starts with this exact system message. Tools live in Garlic's
  // first system message, so its JSON must never change order or wording mid-run.
  frozenPrefix() {
    return { role: 'system', content: this.system };
  }

  buildMessages(history) {
    return [this.frozenPrefix(), ...stripReasoning(history)];
  }

  async _waitUntilFree(signal) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const health = this.healthImpl
        ? await this.healthImpl()
        : await this.fetchImpl(`${this.baseURL}/health`, { signal }).then((r) => r.json());
      if (!health.busy && !health.waiting) return;
      this.stats.busyWaits++;
      await sleep(2000, signal);
    }
    throw new Error('Garlic /health stayed busy for too long');
  }

  async complete(history, opts = {}) {
    // Single-flight: Garlic runs one request at a time; never fire parallel calls.
    const run = this._chain.then(() => this._completeOne(history, opts));
    this._chain = run.catch(() => {});
    return run;
  }

  async _completeOne(history, opts = {}) {
    const { signal, enableThinking, maxTokens = 2048, onProgress } = opts;
    await this._waitUntilFree(signal);
    const messages = this.buildMessages(history);
    const body = {
      model: this.model,
      messages,
      tools: this.tools,
      tool_choice: 'auto',
      max_tokens: maxTokens,
      ...(enableThinking === undefined ? {} : { chat_template_kwargs: { enable_thinking: enableThinking } }),
    };
    const payload = stableStringify(body);
    if (Buffer.byteLength(payload, 'utf8') > 1024 * 1024) {
      throw new Error('Garlic request exceeds 1 MiB body cap');
    }
    const headers = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    // No timeout: reading 30K prompt tokens can take ~8 minutes on a base PS4.
    // Aborting via signal closes the connection, which Garlic handles cleanly.
    onProgress?.({ phase: 'reading', cachedHint: this.stats.cachedTokens });
    let response;
    for (let attempt = 0; attempt < 6; attempt++) {
      response = await this.fetchImpl(`${this.baseURL}/v1/chat/completions`, {
        method: 'POST', headers, body: payload, signal,
      });
      if (response.status === 503) {
        const data = await response.json().catch(() => ({}));
        if (data.code === 'busy' || data.code === 'model_loading') {
          this.stats.busyWaits++;
          await sleep(retryAfterMs(response), signal);
          continue;
        }
      }
      break;
    }
    if (!response || !response.ok) {
      const detail = await response?.text?.().catch(() => '') || '';
      throw new Error(`Garlic API ${response?.status ?? 'error'}: ${detail.slice(0, 400)}`);
    }
    const data = await response.json();
    const usage = data.usage || {};
    this.stats.calls++;
    this.stats.promptTokens += usage.prompt_tokens || 0;
    this.stats.completionTokens += usage.completion_tokens || 0;
    this.stats.cachedTokens += usage.prompt_tokens_details?.cached_tokens || 0;
    const choice = data.choices?.[0] || {};
    const message = choice.message || {};
    onProgress?.({
      phase: 'done',
      cachedTokens: usage.prompt_tokens_details?.cached_tokens || 0,
      promptTokens: usage.prompt_tokens || 0,
      finishReason: choice.finish_reason,
    });
    return {
      message,
      finishReason: choice.finish_reason,
      usage,
      cachedTokens: usage.prompt_tokens_details?.cached_tokens || 0,
    };
  }

  capResult(text) {
    return capText(text, this.maxResultChars);
  }
}
