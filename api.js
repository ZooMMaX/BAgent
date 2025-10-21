const dotenv = require('dotenv');

function getEnvWithFallback(defaults = {}) {
  const env = {
    baseUrl: process.env.BASE_URL || defaults.baseUrl || 'https://api.openai.com/v1',
    apiKey: process.env.API_KEY || defaults.apiKey,
    model: process.env.MODEL || defaults.model || 'gpt-4o-mini',
    ollamaApiKey: process.env.OLLAMA_API_KEY || defaults.ollamaApiKey,
  };
  if (!env.apiKey) {
    console.warn('API_KEY not set! Specify in .env.');
  }
  if (!env.ollamaApiKey) {
    console.warn('OLLAMA_API_KEY not set for search/fetch! Get from ollama.com/settings/keys.');
  }
  return env;
}

module.exports = { getEnvWithFallback };
