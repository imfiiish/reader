'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const MAX_NEW_TOKENS = 512;
const STARTUP_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 120_000;

const FUNCTION_WORDS = {
  // articles / determiners
  a: '一个',
  an: '一个',
  the: '这个',
  this: '这个',
  that: '那个',
  these: '这些',
  those: '那些',
  some: '一些',
  any: '任何',
  all: '全部',
  each: '每个',
  both: '两者都',
  no: '不',
  // pronouns
  i: '我',
  me: '我',
  my: '我的',
  mine: '我的',
  you: '你',
  your: '你的',
  yours: '你的',
  he: '他',
  him: '他',
  his: '他的',
  she: '她',
  her: '她的',
  hers: '她的',
  it: '它',
  its: '它的',
  we: '我们',
  us: '我们',
  our: '我们的',
  they: '他们',
  them: '他们',
  their: '他们的',
  who: '谁',
  whom: '谁',
  whose: '谁的',
  what: '什么',
  which: '哪个',
  when: '当……时',
  where: '哪里',
  why: '为什么',
  how: '怎么',
  there: '那里',
  here: '这里',
  // prepositions / conjunctions / particles
  of: '的',
  to: '去；到',
  in: '在',
  on: '在',
  at: '在',
  for: '为了',
  with: '和',
  from: '从',
  by: '通过',
  about: '关于',
  as: '作为',
  than: '比',
  and: '和',
  or: '或',
  but: '但是',
  if: '如果',
  then: '然后',
  because: '因为',
  while: '当……时',
  so: '所以',
  also: '也',
  too: '太',
  very: '非常',
  not: '不',
  never: '从不',
  more: '更多',
  most: '最',
  less: '更少',
  // auxiliaries / modals
  am: '是',
  is: '是',
  are: '是',
  was: '是',
  were: '是',
  be: '是',
  been: '是',
  being: '存在',
  have: '有',
  has: '有',
  had: '有',
  do: '做',
  does: '做',
  did: '做',
  can: '能',
  could: '能',
  will: '将',
  would: '会',
  shall: '将',
  should: '应该',
  may: '可能',
  might: '可能',
  must: '必须',
  cannot: '不能',
  "can't": '不能',
  "couldn't": '不能',
  "won't": '不会',
  "wouldn't": '不会',
  "shouldn't": '不应该',
  "mustn't": '不应该',
  "don't": '不',
  "doesn't": '不',
  "didn't": '不',
  "isn't": '不是',
  "aren't": '不是',
  "wasn't": '不是',
  "weren't": '不是',
  "haven't": '没有',
  "hasn't": '没有',
  "hadn't": '没有',
  "it's": '它是',
  "that's": '那是',
  "there's": '有',
  "he's": '他是',
  "she's": '她是',
  "they're": '他们是',
  "we're": '我们是',
  "you're": '你是',
  "i'm": '我是',
};

function log(message) {
  console.log(`[translate] ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeWordKey(text) {
  return text.trim().toLowerCase().replace(/\u2019/g, "'").replace(/\u2018/g, "'");
}

function isBadWordResult(text) {
  if (!text) return true;
  if (Array.from(text).length > 16) return true;
  if (/[\n。，,；;：:]|语境|词义|句子|翻译/.test(text)) return true;
  if (/[A-Za-z]{3,}/.test(text)) return true;
  return false;
}

function findServerBinary(root, env) {
  if (env.TRANSLATE_LLAMA_SERVER) {
    const configured = env.TRANSLATE_LLAMA_SERVER;
    return path.isAbsolute(configured) ? configured : path.resolve(root, configured);
  }
  const candidates = [
    path.join(root, 'models', 'llama.cpp', 'llama-server'),
    path.join(root, 'llama.cpp', 'llama-server'),
    path.join(root, 'models', 'llama.cpp', 'build', 'bin', 'llama-server'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'llama-server';
}

function buildDeviceArgs(device) {
  const value = String(device || 'GPU').trim();
  const upper = value.toUpperCase();
  if (!value || upper === 'GPU' || upper === 'AUTO') {
    // Let llama.cpp pick the best available GPU and offload every layer.
    return ['-ngl', 'all'];
  }
  if (upper === 'CPU') {
    return ['--device', 'none', '-ngl', '0'];
  }
  return ['--device', value, '-ngl', 'all'];
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function generateText(baseUrl, messages, maxTokens) {
  const response = await fetchWithTimeout(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      max_tokens: maxTokens,
      temperature: 0,
      stream: false,
    }),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`llama-server error (${response.status}): ${raw.slice(0, 300)}`);
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error('llama-server returned invalid JSON');
  }
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('')
      .trim();
  }
  return '';
}

async function translateWithModel(modelPath, generate, { text, context }) {
  if (context && context.toLowerCase() !== text.toLowerCase()) {
    const key = normalizeWordKey(text);
    if (Object.prototype.hasOwnProperty.call(FUNCTION_WORDS, key)) {
      return FUNCTION_WORDS[key];
    }

    const isHy3 = /hy[-_ ]?mt3/i.test(path.basename(modelPath));
    let messages;
    if (isHy3) {
      messages = [
        {
          role: 'system',
          content: '你是英汉词典。根据语境只输出所给术语的中文词义，不要翻译整句，不要输出句子或解释。',
        },
        {
          role: 'user',
          content: `语境：${context}\n术语：${text}\n术语的中文词义：`,
        },
      ];
    } else {
      messages = [
        {
          role: 'system',
          content: '你是一个英汉词典，根据语境只输出英文词语对应的中文词义，不要翻译整个句子。',
        },
        { role: 'user', content: `语境：${context}\n词语：${text}` },
      ];
    }
    const translation = await generate(messages, 40);
    if (!isBadWordResult(translation)) return translation;

    // Fallback: translate the word alone without context.
    const fallback = [
      {
        role: 'user',
        content: `把下面的英文翻译成简体中文，只输出译文，不要任何解释：\n\n${text}`,
      },
    ];
    const fallbackTranslation = await generate(fallback, 24);
    if (!isBadWordResult(fallbackTranslation)) return fallbackTranslation;
    return fallbackTranslation.split(/\r?\n/)[0].slice(0, 20);
  }

  const messages = [
    {
      role: 'user',
      content: `把下面的英文翻译成简体中文，只输出译文，不要任何解释：\n\n${text}`,
    },
  ];
  return generate(messages, MAX_NEW_TOKENS);
}

function createLlamaTranslator({ root, modelPath, device, env = process.env }) {
  const binary = findServerBinary(root, env);
  const contextSize = Number(env.TRANSLATE_CONTEXT_SIZE || 4096);
  const deviceArgs = buildDeviceArgs(device);

  let child = null;
  let baseUrl = null;
  let starting = null;
  let shuttingDown = false;
  let queue = Promise.resolve();

  function startOnce() {
    if (child && baseUrl) return Promise.resolve(baseUrl);
    if (starting) return starting;

    starting = (async () => {
      if (!fs.existsSync(modelPath)) {
        throw new Error(
          `Hy-MT3 model not found: ${modelPath} (select it in config.json or set TRANSLATE_MODEL to a .gguf file)`,
        );
      }
      const port = await getFreePort();
      const args = [
        '-m',
        modelPath,
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '-c',
        String(Number.isFinite(contextSize) && contextSize > 0 ? contextSize : 4096),
        '--parallel',
        '1',
        '--no-webui',
        '-lv',
        '4',
        ...deviceArgs,
      ];
      log(`starting llama-server on ${device || 'GPU'} with ${path.basename(modelPath)}`);
      const proc = spawn(binary, args, {
        cwd: root,
        env: { ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child = proc;

      const outputLines = [];
      let ready = false;
      let spawnError = null;
      let pendingText = '';
      const collect = (chunk) => {
        pendingText += chunk.toString('utf8');
        let newline;
        while ((newline = pendingText.indexOf('\n')) !== -1) {
          const line = pendingText.slice(0, newline).trim();
          pendingText = pendingText.slice(newline + 1);
          if (!line) continue;
          outputLines.push(line);
          if (outputLines.length > 60) outputLines.shift();
          if (!ready) {
            if (/(error|failed|could not|vulkan|offload|model loaded|listening)/i.test(line)) {
              log(line);
            }
          } else if (/\b(error|failed|fatal)\b/i.test(line)) {
            log(line);
          }
        }
      };
      proc.stdout.on('data', collect);
      proc.stderr.on('data', collect);
      proc.on('error', (error) => {
        spawnError = error;
      });
      proc.on('exit', (code, signal) => {
        if (child === proc) {
          child = null;
          baseUrl = null;
        }
        if (!shuttingDown && ready) {
          const reason = signal ? `signal ${signal}` : `code ${code}`;
          console.error(`[translate] llama-server stopped (${reason})`);
        }
      });

      const url = `http://127.0.0.1:${port}`;
      const deadline = Date.now() + STARTUP_TIMEOUT_MS;
      try {
        while (Date.now() < deadline) {
          if (spawnError) {
            throw new Error(
              `Could not start llama-server (${binary}): ${spawnError.message}. ` +
                'Run scripts/setup-llama.sh to install it.',
            );
          }
          if (proc.exitCode !== null || proc.signalCode !== null) {
            const reason = proc.signalCode
              ? `signal ${proc.signalCode}`
              : `code ${proc.exitCode}`;
            const tail = outputLines.slice(-8).join('\n');
            throw new Error(
              `llama-server exited during startup (${reason})${tail ? `:\n${tail}` : ''}`,
            );
          }
          try {
            const response = await fetchWithTimeout(`${url}/health`, {}, 1500);
            if (response.ok) {
              baseUrl = url;
              ready = true;
              log('llama-server ready');
              return url;
            }
          } catch {
            /* still loading */
          }
          await sleep(250);
        }
        throw new Error('Timed out waiting for llama-server to become ready');
      } catch (error) {
        if (child === proc) child = null;
        baseUrl = null;
        if (proc.exitCode === null) proc.kill();
        throw error;
      }
    })();

    starting = starting.finally(() => {
      starting = null;
    });
    return starting;
  }

  async function ensureStarted() {
    if (child && baseUrl) return baseUrl;
    return startOnce();
  }

  function enqueue(task) {
    const result = queue.then(task, task);
    queue = result.catch(() => {});
    return result;
  }

  async function generate(messages, maxTokens) {
    const url = await ensureStarted();
    return enqueue(() => generateText(url, messages, maxTokens));
  }

  async function translate({ text, context }) {
    return translateWithModel(modelPath, generate, { text, context });
  }

  function shutdown() {
    shuttingDown = true;
    if (child && child.exitCode === null) child.kill();
    child = null;
    baseUrl = null;
  }

  return { translate, shutdown, modelPath };
}

module.exports = { createLlamaTranslator, MAX_NEW_TOKENS };
