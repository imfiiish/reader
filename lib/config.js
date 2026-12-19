'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_CONFIG_FILE = 'config.json';

function readConfigFile(root, env) {
  const configured = env.READER_CONFIG
    ? env.READER_CONFIG
    : path.join(root, DEFAULT_CONFIG_FILE);
  const configPath = path.isAbsolute(configured) ? configured : path.resolve(root, configured);

  if (!fs.existsSync(configPath)) {
    if (env.READER_CONFIG) {
      throw new Error(`Config file not found: ${configPath}`);
    }
    return { config: {}, configPath: null };
  }

  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (error) {
    throw new Error(`Could not read config file ${configPath}: ${error.message}`);
  }

  let config;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in config file ${configPath}: ${error.message}`);
  }

  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`Config file ${configPath} must contain a JSON object`);
  }

  return { config, configPath };
}

function pickTranslationConfig(config, configPath) {
  const section = config.translation ?? config.translate ?? config;
  if (!section || typeof section !== 'object' || Array.isArray(section)) {
    throw new Error(`Invalid "translation" section in config file ${configPath}`);
  }

  const models = section.models;
  if (models !== undefined && (typeof models !== 'object' || models === null || Array.isArray(models))) {
    throw new Error(`"translation.models" in ${configPath} must be an object`);
  }

  let name = section.active || section.model_name || section.profile || null;
  let profile = {};

  if (models && Object.keys(models).length > 0) {
    if (typeof name === 'string' && name) {
      if (!Object.prototype.hasOwnProperty.call(models, name)) {
        const available = Object.keys(models).join(', ');
        throw new Error(`Unknown model "${name}" in ${configPath} (available: ${available})`);
      }
      profile = models[name];
    } else {
      // No explicit selection: use the first configured model.
      name = Object.keys(models)[0];
      profile = models[name];
    }
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
      throw new Error(`Model "${name}" in ${configPath} must be an object`);
    }
  } else {
    name = null;
    profile = section;
  }

  const model =
    profile.path ||
    profile.model ||
    profile.dir ||
    (typeof section.model === 'string' ? section.model : null) ||
    (typeof config.model === 'string' ? config.model : null);

  return {
    name,
    model: model || null,
    device: profile.device || section.device || null,
    contextSize: profile.contextSize ?? profile.context_size ?? section.contextSize ?? section.context_size ?? null,
    llamaServer:
      profile.llamaServer || profile.llama_server || section.llamaServer || section.llama_server || null,
    python: profile.python || section.python || null,
  };
}

function loadTranslationConfig({ root, env = process.env }) {
  const { config, configPath } = readConfigFile(root, env);
  if (!configPath) {
    return { name: null, model: null, device: null, contextSize: null, llamaServer: null, python: null, configPath: null };
  }
  const selected = pickTranslationConfig(config, configPath);
  return { ...selected, configPath };
}

// Environment variables win over the config file so one-off overrides still
// work, e.g. `TRANSLATE_MODEL=... npm start`.
function applyConfigToEnv(env, config) {
  const effective = { ...env };
  const set = (key, value) => {
    if ((effective[key] === undefined || effective[key] === '') && value != null && value !== '') {
      effective[key] = String(value);
    }
  };
  set('TRANSLATE_MODEL', config.model);
  set('TRANSLATE_DEVICE', config.device);
  set('TRANSLATE_CONTEXT_SIZE', config.contextSize);
  set('TRANSLATE_LLAMA_SERVER', config.llamaServer);
  set('TRANSLATE_PYTHON', config.python);
  return effective;
}

module.exports = { loadTranslationConfig, applyConfigToEnv, DEFAULT_CONFIG_FILE };
