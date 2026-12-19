'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createLlamaTranslator } = require('./llama');
const { loadTranslationConfig, applyConfigToEnv } = require('./config');

const MAX_TEXT_LENGTH = 1500;
const MAX_CONTEXT_LENGTH = 1200;

function normalizeText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickPython(root, env) {
  if (env.TRANSLATE_PYTHON) return env.TRANSLATE_PYTHON;
  const candidates = [
    path.join(root, '.venv-openvino', 'bin', 'python'),
    path.join(root, '..', 'llm', '.venv-openvino', 'bin', 'python'),
    path.join(root, '.venv', 'bin', 'python'),
    'python3',
  ];
  for (const candidate of candidates) {
    if (candidate === 'python3') return candidate;
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'python3';
}

function openvinoCacheDir(cacheDir, modelPath) {
  const slug =
    path
      .basename(modelPath)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'model';
  return path.join(cacheDir, `ov_cache_${slug}`);
}

function createTranslator({ root, cacheDir, env = process.env }) {
  const workerPath = path.join(root, 'lib', 'translate_worker.py');
  const config = loadTranslationConfig({ root, env });
  const effectiveEnv = applyConfigToEnv(env, config);
  const modelPath = effectiveEnv.TRANSLATE_MODEL
    ? path.resolve(root, effectiveEnv.TRANSLATE_MODEL)
    : path.join(root, 'models', 'Hy-MT3-1.8B-ov-int4');
  const useLlama =
    /\.gguf$/i.test(modelPath) || (fs.existsSync(modelPath) && fs.statSync(modelPath).isFile());
  const device = effectiveEnv.TRANSLATE_DEVICE || 'GPU';
  const llama = useLlama
    ? createLlamaTranslator({ root, modelPath, device, env: effectiveEnv })
    : null;
  const modelDir = useLlama ? null : modelPath;
  const python = llama ? null : pickPython(root, effectiveEnv);
  const ovCacheDir = openvinoCacheDir(cacheDir, modelPath);
  const cacheFile = path.join(cacheDir, 'translations.json');
  const maxCacheEntries = 4000;

  const cache = new Map();
  const cacheLoaded = (async () => {
    try {
      const raw = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
      if (raw && typeof raw === 'object') {
        for (const [key, value] of Object.entries(raw)) {
          if (typeof value === 'string') cache.set(key, value);
        }
      }
    } catch {
      /* no cache yet */
    }
  })();

  let child = null;
  let stdoutBuffer = '';
  let nextId = 1;
  let cacheTimer = 0;
  const pending = new Map();

  function scheduleCacheSave() {
    clearTimeout(cacheTimer);
    cacheTimer = setTimeout(async () => {
      try {
        await fsp.mkdir(cacheDir, { recursive: true });
        while (cache.size > maxCacheEntries) {
          cache.delete(cache.keys().next().value);
        }
        const tmp = `${cacheFile}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify(Object.fromEntries(cache)));
        await fsp.rename(tmp, cacheFile);
      } catch (error) {
        console.error('[reader] could not save translations:', error.message);
      }
    }, 500);
    cacheTimer.unref?.();
  }

  function failPending(message) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
    }
    pending.clear();
  }

  function handleLine(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error));
    else entry.resolve(String(message.translation || '').trim());
  }

  function ensureWorker() {
    if (child && !child.killed) return child;

    stdoutBuffer = '';
    const proc = spawn(python, [workerPath], {
      cwd: root,
      env: {
        ...effectiveEnv,
        TRANSLATE_MODEL_DIR: modelPath,
        TRANSLATE_DEVICE: device,
        TRANSLATE_CACHE_DIR: ovCacheDir,
        PYTHONUNBUFFERED: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child = proc;

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk;
      let newline;
      while ((newline = stdoutBuffer.indexOf('\n')) !== -1) {
        const line = stdoutBuffer.slice(0, newline);
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        handleLine(line);
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const text = chunk.trim();
      if (text) console.log(text);
    });
    proc.on('error', (error) => {
      if (child === proc) child = null;
      failPending(`Translation worker failed to start: ${error.message}`);
    });
    proc.on('exit', (code, signal) => {
      if (child === proc) child = null;
      const reason = signal ? `signal ${signal}` : `code ${code}`;
      failPending(`Translation worker stopped (${reason})`);
    });
    proc.stdin.on('error', () => {});
    return proc;
  }

  function runWorker(request) {
    return new Promise((resolve, reject) => {
      const proc = ensureWorker();
      const id = nextId++;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('Translation timed out'));
      }, 120_000);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  async function translate(input) {
    const isObject = input && typeof input === 'object';
    const source = normalizeText(isObject ? input.text : input);
    if (!source) throw new Error('No text to translate');
    if (source.length > MAX_TEXT_LENGTH) {
      throw new Error(`Text is too long (max ${MAX_TEXT_LENGTH} characters)`);
    }

    let context = isObject ? normalizeText(input.context) : '';
    if (context.length > MAX_CONTEXT_LENGTH) {
      throw new Error(`Context is too long (max ${MAX_CONTEXT_LENGTH} characters)`);
    }
    if (context && context.toLowerCase() === source.toLowerCase()) context = '';
    const offset =
      isObject && Number.isFinite(input.offset)
        ? Math.max(0, Math.min(context.length, Math.trunc(input.offset)))
        : null;
    const cacheKey = context
      ? `word4\u0000${source}\u0000${context}\u0000${offset ?? ''}`
      : source;

    await cacheLoaded;
    if (cache.has(cacheKey)) {
      return { source, translation: cache.get(cacheKey), cached: true };
    }
    let translation;
    if (llama) {
      translation = await llama.translate({ text: source, context, offset });
    } else {
      const request = { text: source };
      if (context) {
        request.context = context;
        if (offset != null) request.offset = offset;
      }
      translation = await runWorker(request);
    }
    if (translation) {
      cache.set(cacheKey, translation);
      scheduleCacheSave();
    }
    return { source, translation, cached: false };
  }

  function shutdown() {
    clearTimeout(cacheTimer);
    if (llama) llama.shutdown();
    if (child && !child.killed) child.kill();
    child = null;
  }

  process.once('exit', shutdown);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      shutdown();
      process.exit(0);
    });
  }

  return {
    translate,
    shutdown,
    modelDir,
    modelPath,
    modelName: config.name,
    configPath: config.configPath,
    MAX_TEXT_LENGTH,
    MAX_CONTEXT_LENGTH,
  };
}

module.exports = { createTranslator, MAX_TEXT_LENGTH, MAX_CONTEXT_LENGTH };
