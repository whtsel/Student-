import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const STATE_VERSION = 1;
const MAX_TEXT = 200_000;
const MAX_CRITERIA = 32;
const MAX_CRITERION_VALUE = 20_000;
const MAX_EVIDENCE_SUMMARY = 2_000;
const MAX_PATTERN_FIELD = 4_000;
const MAX_REF = 1_000;
const MAX_TOKENS = 512;
const MAX_VOCAB = 64;
const HIDDEN_UNITS = 8;
const MODEL_KIND = 'sun-tiny-mlp-bow';
const MODEL_LEARNING_RATE = 0.5;
const DEFAULT_EPOCHS = 200;
const MAX_PROMOTION_ATTEMPTS = 5;
const GATES = Object.freeze({
  minValidationAccuracy: 0.7,
  minImprovement: 0.05,
  minTransferAccuracy: 0.7,
});
const DIMENSIONS = Object.freeze(['when', 'why', 'how', 'failure', 'recovery', 'artifact']);
const EVIDENCE_KINDS = new Set(['positive', 'negative', 'artifact', 'context']);
const DIMENSION_SET = new Set([...DIMENSIONS, 'general']);
const STAGE_RANK = Object.freeze({ collecting: 0, evidence: 1, reviewed: 2, trained: 3, published: 4 });
const BUDGET_LIMITS = Object.freeze({
  evidence: [1, 500],
  patterns: [1, 100],
  attempts: [1, 200],
  trainings: [1, 20],
  examplesPerRun: [4, 200],
  epochs: [1, 1_000],
});
const BUDGET_DEFAULTS = Object.freeze({
  evidence: 100,
  patterns: 20,
  attempts: 50,
  trainings: 8,
  examplesPerRun: 120,
  epochs: DEFAULT_EPOCHS,
});

class LearningError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LearningError';
    this.code = code;
  }
}

const invalid = (message) => new LearningError('INVALID_INPUT', message);
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const clone = (value) => structuredClone(value);
const nowIso = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${randomUUID()}`;

function ensureString(value, label, max, { trim = false, allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw invalid(`${label} must be a string.`);
  const text = trim ? value.trim() : value;
  if (!allowEmpty && text.length === 0) throw invalid(`${label} must not be empty.`);
  if (text.length > max) throw invalid(`${label} must be at most ${max} characters.`);
  return text;
}

function ensureInteger(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${label} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function abortCheck(signal) {
  if (signal?.aborted) throw new LearningError('ABORTED', 'The learning operation was aborted.');
}

function normalizeText(text) {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

function fingerprint(text) {
  return createHash('sha256').update(normalizeText(text), 'utf8').digest('hex');
}

function tokenize(text) {
  const matches = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return matches.slice(0, MAX_TOKENS).map((token) => token.slice(0, 64));
}

function contentHash(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function parseBudgets(raw) {
  if (raw === undefined) return { ...BUDGET_DEFAULTS };
  if (!isPlainObject(raw)) throw new LearningError('BUDGETS_INVALID', 'budgets must be an object.');
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(BUDGET_DEFAULTS, key)) {
      throw new LearningError('BUDGETS_INVALID', `Unknown budget "${key}".`);
    }
  }
  const budgets = { ...BUDGET_DEFAULTS };
  for (const key of Object.keys(BUDGET_DEFAULTS)) {
    if (raw[key] === undefined) continue;
    const [min, max] = BUDGET_LIMITS[key];
    if (!Number.isInteger(raw[key]) || raw[key] < min || raw[key] > max) {
      throw new LearningError('BUDGETS_INVALID', `Budget "${key}" must be an integer from ${min} to ${max}.`);
    }
    budgets[key] = raw[key];
  }
  return budgets;
}

function parseCriterion(raw, label) {
  if (!isPlainObject(raw)) throw invalid(`${label} must be an object.`);
  const kind = raw.kind;
  switch (kind) {
    case 'contains':
    case 'equals':
    case 'startsWith':
    case 'endsWith':
      return { kind, value: ensureString(raw.value, `${label}.value`, MAX_CRITERION_VALUE) };
    case 'minLength':
    case 'maxLength':
      return { kind, value: ensureInteger(raw.value, `${label}.value`, 0, MAX_TEXT) };
    case 'sha256': {
      const value = ensureString(raw.value, `${label}.value`, 64).toLowerCase();
      if (!/^[a-f0-9]{64}$/u.test(value)) throw invalid(`${label}.value must be a SHA-256 hex digest.`);
      return { kind, value };
    }
    case 'hasAll':
    case 'hasAny': {
      if (!Array.isArray(raw.values) || raw.values.length === 0 || raw.values.length > 32) {
        throw invalid(`${label}.values must contain from 1 to 32 strings.`);
      }
      return {
        kind,
        values: raw.values.map((value, index) => ensureString(value, `${label}.values[${index}]`, 5_000)),
      };
    }
    default:
      throw invalid(`${label}.kind is not a supported declarative criterion.`);
  }
}

function parseGrader(raw) {
  if (!isPlainObject(raw)) throw invalid('grader must be an object.');
  if (raw.type !== 'text' && raw.type !== 'artifact') {
    throw invalid('grader.type must be "text" or "artifact".');
  }
  if (!Array.isArray(raw.positive) || raw.positive.length === 0 || raw.positive.length > MAX_CRITERIA) {
    throw invalid(`grader.positive must contain from 1 to ${MAX_CRITERIA} criteria.`);
  }
  const negativeRaw = raw.negative === undefined ? [] : raw.negative;
  if (!Array.isArray(negativeRaw) || negativeRaw.length > MAX_CRITERIA) {
    throw invalid(`grader.negative must contain at most ${MAX_CRITERIA} criteria.`);
  }
  return {
    type: raw.type,
    positive: raw.positive.map((criterion, index) => parseCriterion(criterion, `grader.positive[${index}]`)),
    negative: negativeRaw.map((criterion, index) => parseCriterion(criterion, `grader.negative[${index}]`)),
  };
}

function criterionMatches(criterion, content, hash) {
  switch (criterion.kind) {
    case 'contains':
      return content.includes(criterion.value);
    case 'equals':
      return content === criterion.value;
    case 'startsWith':
      return content.startsWith(criterion.value);
    case 'endsWith':
      return content.endsWith(criterion.value);
    case 'minLength':
      return content.length >= criterion.value;
    case 'maxLength':
      return content.length <= criterion.value;
    case 'sha256':
      return hash === criterion.value;
    case 'hasAll':
      return criterion.values.every((value) => content.includes(value));
    case 'hasAny':
      return criterion.values.some((value) => content.includes(value));
    default:
      return false;
  }
}

function applyGrader(grader, content) {
  const hash = contentHash(content);
  let positivePassed = 0;
  let negativeTriggered = 0;
  const failures = [];
  grader.positive.forEach((criterion, index) => {
    if (criterionMatches(criterion, content, hash)) positivePassed += 1;
    else failures.push(`positive[${index}]:${criterion.kind}`);
  });
  grader.negative.forEach((criterion, index) => {
    if (criterionMatches(criterion, content, hash)) {
      negativeTriggered += 1;
      failures.push(`negative[${index}]:${criterion.kind}`);
    }
  });
  return {
    passed: positivePassed === grader.positive.length && negativeTriggered === 0,
    positive: { passed: positivePassed, total: grader.positive.length },
    negative: { triggered: negativeTriggered, total: grader.negative.length },
    failures,
    sha256: hash,
  };
}

function parseEvidence(raw) {
  if (!isPlainObject(raw)) throw invalid('evidence must be an object.');
  if (!EVIDENCE_KINDS.has(raw.kind)) throw invalid('evidence.kind must be positive, negative, artifact, or context.');
  if (!DIMENSION_SET.has(raw.dimension)) throw invalid('evidence.dimension is not supported.');
  const evidence = {
    kind: raw.kind,
    dimension: raw.dimension,
    summary: ensureString(raw.summary, 'evidence.summary', MAX_EVIDENCE_SUMMARY, { trim: true }),
  };
  if (raw.ref !== undefined) evidence.ref = ensureString(raw.ref, 'evidence.ref', MAX_REF, { trim: true });
  return evidence;
}

function parsePattern(raw) {
  if (!isPlainObject(raw)) throw invalid('pattern must be an object.');
  if (raw.reviewed !== true) {
    throw new LearningError('UNREVIEWED_PATTERN', 'A pattern must be explicitly reviewed before it is stored.');
  }
  const pattern = {
    name: ensureString(raw.name, 'pattern.name', 200, { trim: true }),
    reviewed: true,
    evidence: {},
  };
  for (const dimension of DIMENSIONS) {
    pattern[dimension] = ensureString(raw[dimension], `pattern.${dimension}`, MAX_PATTERN_FIELD, { trim: true });
  }
  if (!isPlainObject(raw.evidence)) throw invalid('pattern.evidence must be an object.');
  for (const dimension of DIMENSIONS) {
    pattern.evidence[dimension] = ensureString(
      raw.evidence[dimension],
      `pattern.evidence.${dimension}`,
      200,
      { trim: true },
    );
  }
  if (raw.reviewedBy !== undefined) {
    pattern.reviewedBy = ensureString(raw.reviewedBy, 'pattern.reviewedBy', 200, { trim: true });
  }
  return pattern;
}

function parseExample(raw, label) {
  if (!isPlainObject(raw)) throw invalid(`${label} must be an object.`);
  if (raw.reviewed !== true) {
    throw new LearningError('UNREVIEWED_EXAMPLES', `${label} must have reviewed: true.`);
  }
  if (raw.label !== 0 && raw.label !== 1) throw invalid(`${label}.label must be 0 or 1.`);
  const text = ensureString(raw.text, `${label}.text`, MAX_TEXT, { trim: true });
  if (tokenize(text).length === 0) throw invalid(`${label}.text must contain at least one word or number.`);
  return { text, label: raw.label, fingerprint: fingerprint(text), labelValue: raw.label };
}

function parseDataset(raw, label, min, max) {
  if (!Array.isArray(raw)) throw invalid(`${label} must be an array.`);
  if (raw.length < min) {
    throw new LearningError('DATASET_TOO_SMALL', `${label} must contain at least ${min} examples.`);
  }
  if (raw.length > max) {
    throw new LearningError('BUDGET_EXCEEDED', `${label} exceeds the per-run example budget of ${max}.`);
  }
  const examples = raw.map((example, index) => parseExample(example, `${label}[${index}]`));
  const seen = new Set();
  for (const example of examples) {
    if (seen.has(example.fingerprint)) {
      throw new LearningError('DATASET_DUPLICATE', `${label} contains the same text more than once.`);
    }
    seen.add(example.fingerprint);
  }
  const positives = examples.filter((example) => example.label === 1).length;
  if (positives === 0 || positives === examples.length) {
    throw new LearningError('CLASS_BALANCE', `${label} must contain both label 0 and label 1 examples.`);
  }
  return { examples, positives, negatives: examples.length - positives };
}

function ensureTrainingState(task) {
  if (!isPlainObject(task.training)) task.training = { candidate: null, used: [], last: null };
  if (!Array.isArray(task.training.used)) task.training.used = [];
  if (task.training.candidate === undefined) task.training.candidate = null;
  if (task.training.last === undefined) task.training.last = null;
  if (!isPlainObject(task.budgetUsed)) task.budgetUsed = { evidence: 0, patterns: 0, attempts: 0, trainings: 0 };
  if (!Number.isInteger(task.promotionAttempts)) task.promotionAttempts = 0;
  return task.training;
}

function raiseStage(task, stage) {
  if (STAGE_RANK[stage] > STAGE_RANK[task.stage]) task.stage = stage;
}

function ensureMutable(task) {
  if (task.stage === 'published') {
    throw new LearningError('TASK_PUBLISHED', 'This learning task is published and frozen.');
  }
}

function getTask(state, input) {
  const id = ensureString(input.id, 'id', 100, { trim: true });
  if (!Object.hasOwn(state.tasks, id)) throw new LearningError('NOT_FOUND', `No learning task "${id}" exists.`);
  return state.tasks[id];
}

function addEvidence(task, fields, source) {
  if (task.budgetUsed.evidence >= task.budgets.evidence) {
    throw new LearningError('BUDGET_EXCEEDED', 'The evidence budget for this task is exhausted.');
  }
  const evidence = { id: newId('ev'), ...fields, source, createdAt: nowIso() };
  task.evidence.push(evidence);
  task.budgetUsed.evidence += 1;
  raiseStage(task, 'evidence');
  return evidence;
}

function summarizeTask(task) {
  return {
    id: task.id,
    subject: task.subject,
    goal: task.goal,
    stage: task.stage,
    evidenceCount: task.evidence.length,
    patternCount: task.patterns.length,
    attemptCount: task.attempts.length,
    budgets: task.budgets,
    budgetUsed: task.budgetUsed,
    candidateId: task.training?.candidate?.id ?? null,
    promotionAttempts: task.promotionAttempts ?? 0,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

function readAttemptContent(task, input) {
  if (task.grader.type === 'text') {
    const content = ensureString(input.text, 'text', MAX_TEXT, { allowEmpty: true });
    return { content, attemptKind: 'text', details: null };
  }
  if (!isPlainObject(input.artifact)) throw invalid('artifact is required for an artifact grader.');
  const artifact = {
    name: ensureString(input.artifact.name, 'artifact.name', 255, { trim: true }),
    mediaType: ensureString(input.artifact.mediaType, 'artifact.mediaType', 127, { trim: true }),
    text: ensureString(input.artifact.text, 'artifact.text', MAX_TEXT, { allowEmpty: true }),
  };
  return {
    content: artifact.text,
    attemptKind: 'artifact',
    details: { name: artifact.name, mediaType: artifact.mediaType },
  };
}

function validatePatternCitations(task, pattern) {
  for (const dimension of DIMENSIONS) {
    const evidenceId = pattern.evidence[dimension];
    const evidence = task.evidence.find((item) => item.id === evidenceId);
    if (!evidence) {
      throw new LearningError('EVIDENCE_REQUIRED', `Pattern evidence ${dimension} cites missing evidence "${evidenceId}".`);
    }
    if (evidence.dimension !== dimension) {
      throw new LearningError(
        'EVIDENCE_DIMENSION_MISMATCH',
        `Pattern evidence ${dimension} must cite evidence with dimension "${dimension}".`,
      );
    }
  }
}

function mulberry32(seed) {
  let value = seed >>> 0;
  return () => {
    value += 0x6D2B79F5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function buildVocabulary(examples) {
  const frequency = new Map();
  for (const example of examples) {
    for (const token of tokenize(example.text)) frequency.set(token, (frequency.get(token) ?? 0) + 1);
  }
  return [...frequency.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, MAX_VOCAB)
    .map(([token]) => token);
}

function makeFeatureFunction(vocabulary) {
  const indexByToken = new Map(vocabulary.map((token, index) => [token, index]));
  return (text) => {
    const tokens = tokenize(text);
    const counts = new Map();
    for (const token of tokens) {
      const index = indexByToken.get(token);
      if (index !== undefined) counts.set(index, (counts.get(index) ?? 0) + 1);
    }
    const features = new Array(vocabulary.length).fill(0);
    for (const [index, count] of counts) features[index] = count / tokens.length;
    return features;
  };
}

function sigmoid(value) {
  if (value >= 0) {
    const exp = Math.exp(-value);
    return 1 / (1 + exp);
  }
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function trainModel(trainExamples, epochs, seed, signal) {
  const vocabulary = buildVocabulary(trainExamples);
  if (vocabulary.length === 0) {
    throw new LearningError('DATASET_TOO_SMALL', 'Training examples do not contain any usable vocabulary.');
  }
  const featuresOf = makeFeatureFunction(vocabulary);
  const random = mulberry32(seed);
  const width = vocabulary.length;
  const w1Limit = Math.sqrt(6 / (width + HIDDEN_UNITS));
  const w2Limit = Math.sqrt(6 / (HIDDEN_UNITS + 1));
  const W1 = Array.from({ length: width }, () => (
    Array.from({ length: HIDDEN_UNITS }, () => (random() * 2 - 1) * w1Limit)
  ));
  const b1 = new Array(HIDDEN_UNITS).fill(0);
  const W2 = Array.from({ length: HIDDEN_UNITS }, () => (random() * 2 - 1) * w2Limit);
  let b2 = 0;
  const rows = trainExamples.map((example) => ({
    x: featuresOf(example.text),
    y: example.labelValue,
  }));
  const order = rows.map((_, index) => index);

  for (let epoch = 0; epoch < epochs; epoch += 1) {
    abortCheck(signal);
    for (let cursor = order.length - 1; cursor > 0; cursor -= 1) {
      const swap = Math.floor(random() * (cursor + 1));
      [order[cursor], order[swap]] = [order[swap], order[cursor]];
    }
    for (const index of order) {
      const { x, y } = rows[index];
      const hidden = new Array(HIDDEN_UNITS);
      for (let unit = 0; unit < HIDDEN_UNITS; unit += 1) {
        let sum = b1[unit];
        for (let feature = 0; feature < width; feature += 1) {
          if (x[feature] !== 0) sum += W1[feature][unit] * x[feature];
        }
        hidden[unit] = Math.tanh(sum);
      }
      let logit = b2;
      for (let unit = 0; unit < HIDDEN_UNITS; unit += 1) logit += W2[unit] * hidden[unit];
      const output = sigmoid(logit);
      const outputGradient = output - y;
      const hiddenGradients = new Array(HIDDEN_UNITS);
      for (let unit = 0; unit < HIDDEN_UNITS; unit += 1) {
        hiddenGradients[unit] = outputGradient * W2[unit] * (1 - hidden[unit] * hidden[unit]);
      }
      for (let unit = 0; unit < HIDDEN_UNITS; unit += 1) {
        W2[unit] -= MODEL_LEARNING_RATE * outputGradient * hidden[unit];
      }
      b2 -= MODEL_LEARNING_RATE * outputGradient;
      for (let feature = 0; feature < width; feature += 1) {
        if (x[feature] === 0) continue;
        for (let unit = 0; unit < HIDDEN_UNITS; unit += 1) {
          W1[feature][unit] -= MODEL_LEARNING_RATE * hiddenGradients[unit] * x[feature];
        }
      }
      for (let unit = 0; unit < HIDDEN_UNITS; unit += 1) {
        b1[unit] -= MODEL_LEARNING_RATE * hiddenGradients[unit];
      }
    }
  }

  return {
    kind: MODEL_KIND,
    inputDim: width,
    hidden: HIDDEN_UNITS,
    vocab: vocabulary,
    W1,
    b1,
    W2,
    b2,
  };
}

function scoreModel(model, text) {
  const indexByToken = new Map(model.vocab.map((token, index) => [token, index]));
  const tokens = tokenize(text);
  const counts = new Map();
  for (const token of tokens) {
    const index = indexByToken.get(token);
    if (index !== undefined) counts.set(index, (counts.get(index) ?? 0) + 1);
  }
  const hidden = new Array(model.hidden).fill(0);
  for (let unit = 0; unit < model.hidden; unit += 1) {
    let sum = model.b1[unit];
    for (const [index, count] of counts) sum += model.W1[index][unit] * (count / tokens.length);
    hidden[unit] = Math.tanh(sum);
  }
  let logit = model.b2;
  for (let unit = 0; unit < model.hidden; unit += 1) logit += model.W2[unit] * hidden[unit];
  return sigmoid(logit);
}

function evaluateModel(model, examples, baselineLabel) {
  let correct = 0;
  let baselineCorrect = 0;
  for (const example of examples) {
    const predicted = scoreModel(model, example.text) >= 0.5 ? 1 : 0;
    if (predicted === example.labelValue) correct += 1;
    if (baselineLabel === example.labelValue) baselineCorrect += 1;
  }
  const accuracy = correct / examples.length;
  const baselineAccuracy = baselineCorrect / examples.length;
  return {
    count: examples.length,
    accuracy,
    baselineAccuracy,
    improvement: accuracy - baselineAccuracy,
  };
}

function loadStateFile(root) {
  return join(root, 'learning', 'state.json');
}

async function loadState(root) {
  let text;
  try {
    text = await readFile(loadStateFile(root), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: STATE_VERSION, tasks: {}, skills: {} };
    throw error;
  }
  let state;
  try {
    state = JSON.parse(text);
  } catch {
    throw new LearningError('STATE_CORRUPT', 'The persisted learning state is not valid JSON.');
  }
  if (
    !isPlainObject(state)
    || state.version !== STATE_VERSION
    || !isPlainObject(state.tasks)
    || !isPlainObject(state.skills)
  ) {
    throw new LearningError('STATE_CORRUPT', 'The persisted learning state has an unsupported shape.');
  }
  return state;
}

async function saveState(root, state) {
  const directory = join(root, 'learning');
  await mkdir(directory, { recursive: true });
  const file = loadStateFile(root);
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(temporary, file);
}

async function promote(root, state, task, input, signal) {
  ensureMutable(task);
  ensureTrainingState(task);
  const candidate = task.training.candidate;
  if (!candidate) throw new LearningError('CANDIDATE_REQUIRED', 'Train an improved candidate before promotion.');
  if (task.patterns.length === 0) {
    throw new LearningError('PATTERN_REQUIRED', 'At least one reviewed pattern is required before promotion.');
  }
  if (task.promotionAttempts >= MAX_PROMOTION_ATTEMPTS) {
    throw new LearningError('BUDGET_EXCEEDED', 'The promotion attempt limit for this task is exhausted.');
  }
  const transfer = parseDataset(input.transfer, 'transfer', 4, task.budgets.examplesPerRun);
  const used = new Set(task.training.used);
  for (const example of transfer.examples) {
    if (used.has(example.fingerprint)) {
      throw new LearningError('DATASET_OVERLAP', 'Transfer examples must be independent of all training and validation examples.');
    }
  }
  abortCheck(signal);
  const metrics = evaluateModel(candidate.model, transfer.examples, candidate.baselineLabel);
  const reasons = [];
  if (metrics.accuracy < GATES.minTransferAccuracy) {
    reasons.push(`transfer accuracy ${metrics.accuracy.toFixed(3)} is below ${GATES.minTransferAccuracy}`);
  }
  if (metrics.improvement < GATES.minImprovement - 1e-12) {
    reasons.push(`transfer improvement ${metrics.improvement.toFixed(3)} is below ${GATES.minImprovement}`);
  }
  task.promotionAttempts += 1;
  task.training.used = [...new Set([...task.training.used, ...transfer.examples.map((item) => item.fingerprint)])];
  task.updatedAt = nowIso();
  const transferSummary = {
    count: transfer.examples.length,
    positive: transfer.positives,
    negative: transfer.negatives,
    ...metrics,
  };
  if (reasons.length > 0) {
    task.training.lastPromotion = { at: task.updatedAt, promoted: false, reasons, transfer: transferSummary };
    await saveState(root, state);
    return { promoted: false, reasons, transfer: transferSummary };
  }

  const publishedAt = nowIso();
  const skill = {
    id: newId('skill'),
    taskId: task.id,
    subject: task.subject,
    goal: task.goal,
    grader: clone(task.grader),
    evidence: clone(task.evidence),
    patterns: clone(task.patterns),
    model: clone(candidate.model),
    baselineLabel: candidate.baselineLabel,
    training: {
      examples: candidate.train,
      validation: candidate.validation,
      seed: candidate.seed,
      epochs: candidate.epochs,
    },
    transfer: transferSummary,
    gates: { ...GATES },
    publishedAt,
  };
  state.skills[task.id] = skill;
  task.stage = 'published';
  task.promotion = { skillId: skill.id, publishedAt, transfer: transferSummary };
  task.training.lastPromotion = { at: publishedAt, promoted: true, transfer: transferSummary };
  await saveState(root, state);
  return { promoted: true, transfer: transferSummary, skill: clone(skill) };
}

function publishedSkills(state, subject) {
  const items = Object.values(state.skills);
  if (subject === undefined) return items.map(clone);
  const expected = ensureString(subject, 'subject', 200, { trim: true });
  return items.filter((skill) => skill.subject === expected).map(clone);
}

async function readSkills(root, subject) {
  const state = await loadState(root);
  return publishedSkills(state, subject);
}

function normalizeRoot(root) {
  if (typeof root !== 'string' || root.trim().length === 0) {
    throw new TypeError('createLearning requires a non-empty root directory string.');
  }
  return resolve(root);
}

const locks = new Map();

function withLock(key, operation) {
  const previous = locks.get(key) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  locks.set(key, current);
  return current.finally(() => {
    if (locks.get(key) === current) locks.delete(key);
  });
}

async function execute(root, action, input, signal) {
  if (typeof action !== 'string') throw new LearningError('INVALID_ACTION', 'action must be a string.');
  if (input !== undefined && !isPlainObject(input)) throw invalid('input must be an object.');
  const args = input ?? {};
  abortCheck(signal);
  const state = await loadState(root);

  if (action === 'learning.list') {
    if (args.subject !== undefined) ensureString(args.subject, 'subject', 200, { trim: true });
    if (args.stage !== undefined && !Object.hasOwn(STAGE_RANK, args.stage)) {
      throw invalid('stage is not a supported learning stage.');
    }
    const items = Object.values(state.tasks)
      .filter((task) => args.subject === undefined || task.subject === args.subject.trim())
      .filter((task) => args.stage === undefined || task.stage === args.stage)
      .map(summarizeTask);
    return { items };
  }

  if (action === 'learning.get') {
    const task = getTask(state, args);
    return { task: clone(task), skill: state.skills[task.id] ? clone(state.skills[task.id]) : null };
  }

  if (action === 'learning.start') {
    const subject = ensureString(args.subject, 'subject', 200, { trim: true });
    const goal = ensureString(args.goal, 'goal', 2_000, { trim: true });
    const grader = parseGrader(args.grader);
    const budgets = parseBudgets(args.budgets);
    const at = nowIso();
    const task = {
      id: newId('tsk'),
      subject,
      goal,
      grader,
      budgets,
      budgetUsed: { evidence: 0, patterns: 0, attempts: 0, trainings: 0 },
      stage: 'collecting',
      evidence: [],
      patterns: [],
      attempts: [],
      training: { candidate: null, used: [], last: null },
      promotion: null,
      promotionAttempts: 0,
      createdAt: at,
      updatedAt: at,
    };
    state.tasks[task.id] = task;
    await saveState(root, state);
    return { task: clone(task) };
  }

  if (action === 'learning.advance') {
    const task = getTask(state, args);
    ensureMutable(task);
    ensureTrainingState(task);
    const op = args.op;
    if (typeof op !== 'string') throw invalid('op must be a string.');

    if (op === 'evidence.add') {
      const fields = parseEvidence(args.evidence);
      const evidence = addEvidence(task, fields, 'provided');
      task.updatedAt = nowIso();
      await saveState(root, state);
      return { task: clone(task), evidence: clone(evidence) };
    }

    if (op === 'pattern.review') {
      if (task.budgetUsed.patterns >= task.budgets.patterns) {
        throw new LearningError('BUDGET_EXCEEDED', 'The reviewed-pattern budget for this task is exhausted.');
      }
      const pattern = parsePattern(args.pattern);
      validatePatternCitations(task, pattern);
      if (task.patterns.some((item) => item.name.toLowerCase() === pattern.name.toLowerCase())) {
        throw invalid('A reviewed pattern with this name already exists.');
      }
      const stored = { id: newId('pat'), ...pattern, createdAt: nowIso() };
      task.patterns.push(stored);
      task.budgetUsed.patterns += 1;
      raiseStage(task, 'reviewed');
      task.updatedAt = nowIso();
      await saveState(root, state);
      return { task: clone(task), pattern: clone(stored) };
    }

    if (op === 'attempt.grade') {
      if (task.budgetUsed.attempts >= task.budgets.attempts) {
        throw new LearningError('BUDGET_EXCEEDED', 'The attempt budget for this task is exhausted.');
      }
      if (task.budgetUsed.evidence >= task.budgets.evidence) {
        throw new LearningError('BUDGET_EXCEEDED', 'The evidence budget for this task is exhausted.');
      }
      const { content, attemptKind, details } = readAttemptContent(task, args);
      const grade = applyGrader(task.grader, content);
      const attemptId = newId('att');
      const summary = `${attemptKind === 'artifact' ? 'Artifact' : 'Text'} attempt ${grade.passed ? 'passed' : 'failed'}: `
        + `${grade.positive.passed}/${grade.positive.total} positive, `
        + `${grade.negative.triggered}/${grade.negative.total} negative triggered.`;
      const evidence = addEvidence(
        task,
        { kind: grade.passed ? 'positive' : 'negative', dimension: 'general', summary, ref: `attempt:${attemptId}` },
        'attempt',
      );
      const attempt = {
        id: attemptId,
        kind: attemptKind,
        passed: grade.passed,
        positive: grade.positive,
        negative: grade.negative,
        failures: grade.failures,
        evidenceId: evidence.id,
        createdAt: nowIso(),
        ...(details ?? {}),
      };
      task.attempts.push(attempt);
      task.budgetUsed.attempts += 1;
      task.updatedAt = nowIso();
      await saveState(root, state);
      return { task: clone(task), attempt: clone(attempt), grade };
    }

    if (op === 'promote') {
      const result = await promote(root, state, task, args, signal);
      return { task: clone(task), ...result };
    }

    throw new LearningError('INVALID_INPUT', `Unknown advance op "${op}".`);
  }

  if (action === 'learning.train') {
    const task = getTask(state, args);
    ensureMutable(task);
    const training = ensureTrainingState(task);
    if (task.evidence.length === 0) {
      throw new LearningError('EVIDENCE_REQUIRED', 'Grounded evidence is required before training.');
    }
    if (task.patterns.length === 0) {
      throw new LearningError('PATTERN_REQUIRED', 'At least one reviewed pattern is required before training.');
    }
    if (task.budgetUsed.trainings >= task.budgets.trainings) {
      throw new LearningError('BUDGET_EXCEEDED', 'The training budget for this task is exhausted.');
    }
    const epochs = args.epochs === undefined
      ? Math.min(DEFAULT_EPOCHS, task.budgets.epochs)
      : ensureInteger(args.epochs, 'epochs', 1, task.budgets.epochs);
    const seed = args.seed === undefined ? 1337 : ensureInteger(args.seed, 'seed', 0, 0xFFFFFFFF);
    const trainSet = parseDataset(args.examples, 'examples', 4, task.budgets.examplesPerRun);
    const validationSet = parseDataset(args.validation, 'validation', 2, task.budgets.examplesPerRun);
    if (trainSet.examples.length + validationSet.examples.length > task.budgets.examplesPerRun) {
      throw new LearningError('BUDGET_EXCEEDED', 'Training plus validation examples exceed the per-run example budget.');
    }
    const trainFingerprints = new Set(trainSet.examples.map((example) => example.fingerprint));
    for (const example of validationSet.examples) {
      if (trainFingerprints.has(example.fingerprint)) {
        throw new LearningError('DATASET_OVERLAP', 'Validation examples must be disjoint from training examples.');
      }
    }

    const positives = trainSet.positives;
    const baselineLabel = positives >= trainSet.negatives ? 1 : 0;
    abortCheck(signal);
    const model = trainModel(trainSet.examples, epochs, seed, signal);
    const validation = evaluateModel(model, validationSet.examples, baselineLabel);
    const reasons = [];
    if (validation.accuracy < GATES.minValidationAccuracy - 1e-12) {
      reasons.push(`validation accuracy ${validation.accuracy.toFixed(3)} is below ${GATES.minValidationAccuracy}`);
    }
    if (validation.improvement < GATES.minImprovement - 1e-12) {
      reasons.push(`validation improvement ${validation.improvement.toFixed(3)} is below ${GATES.minImprovement}`);
    }
    const eligible = reasons.length === 0;
    const at = nowIso();
    task.budgetUsed.trainings += 1;
    training.used = [...new Set([
      ...training.used,
      ...trainSet.examples.map((example) => example.fingerprint),
      ...validationSet.examples.map((example) => example.fingerprint),
    ])];
    const metrics = {
      train: { count: trainSet.examples.length, positive: trainSet.positives, negative: trainSet.negatives },
      validation,
      baselineLabel,
    };
    let candidateId = null;
    if (eligible) {
      const candidate = {
        id: newId('cand'),
        createdAt: at,
        seed,
        epochs,
        train: metrics.train,
        baselineLabel,
        validation,
        eligible: true,
        model,
      };
      training.candidate = candidate;
      training.last = {
        at,
        eligible: true,
        seed,
        epochs,
        train: metrics.train,
        validation,
        baselineLabel,
        candidateId: candidate.id,
      };
      raiseStage(task, 'trained');
      candidateId = candidate.id;
    } else {
      training.last = {
        at,
        eligible: false,
        seed,
        epochs,
        train: metrics.train,
        validation,
        baselineLabel,
        reasons,
      };
    }
    task.updatedAt = at;
    await saveState(root, state);
    return {
      task: clone(task),
      eligible,
      candidateId,
      reasons,
      baseline: { label: baselineLabel, validationAccuracy: validation.baselineAccuracy },
      validation,
    };
  }

  throw new LearningError('INVALID_ACTION', `Unknown learning action "${action}".`);
}

/**
 * Create a persistent local learning service. The root is a Workbench state directory.
 * The host remains responsible for owner authentication and UI.
 */
export function createLearning({ root } = {}) {
  const normalizedRoot = normalizeRoot(root);
  const readPublishedSkills = ({ subject } = {}) => readSkills(normalizedRoot, subject);

  const handle = async (action, input = {}, signal) => {
    try {
      abortCheck(signal);
      const result = await withLock(normalizedRoot, async () => execute(normalizedRoot, action, input, signal));
      return { ok: true, ...result };
    } catch (error) {
      if (error instanceof LearningError) {
        return { ok: false, error: { code: error.code, message: error.message } };
      }
      return {
        ok: false,
        error: {
          code: error?.code === 'ABORT_ERR' ? 'ABORTED' : 'LEARNING_INTERNAL',
          message: error?.message ?? 'The learning operation failed.',
        },
      };
    }
  };

  return { handle, readPublishedSkills };
}

/** Read self-contained published skills without exposing unpublished tasks or weights. */
export async function readPublishedSkills(options = {}) {
  const root = typeof options === 'string' ? options : options?.root;
  const subject = typeof options === 'string' ? undefined : options?.subject;
  return readSkills(normalizeRoot(root), subject);
}

/**
 * Run the published skill's tiny CPU model with its saved vocabulary and preprocessing.
 * Returns exactly { label, probability, baselineLabel }; probability is P(label = 1).
 */
export function scoreSkill(skill, text) {
  if (!isPlainObject(skill) || !isPlainObject(skill.model)) {
    throw new TypeError('scoreSkill requires a published skill with a model.');
  }
  if (typeof text !== 'string') throw new TypeError('scoreSkill requires text as a string.');
  if (skill.baselineLabel !== 0 && skill.baselineLabel !== 1) {
    throw new TypeError('scoreSkill requires a baselineLabel of 0 or 1.');
  }
  const probability = scoreModel(skill.model, text);
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
    throw new TypeError('The published model produced an invalid probability.');
  }
  return {
    label: probability >= 0.5 ? 1 : 0,
    probability,
    baselineLabel: skill.baselineLabel,
  };
}
