const fs = require('fs');
const { execSync } = require('child_process');
const readlineSync = require('readline-sync');
const nodeFetch = require('node-fetch'); // v3+ требует .default в CommonJS
const fetch = nodeFetch.default; // Fix для "fetch is not a function"
const { getEnvWithFallback } = require('./api');
const chalk = require('chalk');

let spinnerInterval = null;
let spinnerId = 0;

function execShell(command, platform) {
  if (platform === 'win32') {
    command = `cmd /c ${command}`;
  }
  const output = execSync(command, { encoding: 'utf8' });
  return output;
}

function fileOps(op, filePath, content = null) {
  switch (op) {
    case 'create':
      fs.writeFileSync(filePath, Buffer.from(content || ''));
      return `Created: ${filePath}`;
    case 'delete':
      fs.unlinkSync(filePath);
      return `Deleted: ${filePath}`;
    case 'read':
      const buffer = fs.readFileSync(filePath);
      return buffer.toString('utf8');
    case 'write':
      fs.writeFileSync(filePath, Buffer.from(content || ''));
      return `Written: ${filePath}`;
    default:
      throw new Error(`Unknown operation: ${op}`);
  }
}

async function searchOllama(query, maxResults = 5) {
  const env = getEnvWithFallback({});
  if (!env.ollamaApiKey) {
    const err = { error: 'OLLAMA_API_KEY not set' };
    console.log(chalk.red('Search error:'), err.error);
    return err;
  }
  try {
    const response = await fetch('https://ollama.com/api/web_search', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.ollamaApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, max_results: Math.min(maxResults, 10) }),
    });
    if (!response.ok) throw new Error(`Search API error: ${response.status}`);
    const data = await response.json();
    return data;  // { results: [{title, url, content}] }
  } catch (error) {
    console.log(chalk.red('Search error:'), error.message);
    return { error: error.message };
  }
}

async function browseUrl(url) {
  const env = getEnvWithFallback({});
  if (!env.ollamaApiKey) {
    const err = { error: 'OLLAMA_API_KEY not set' };
    console.log(chalk.red('Browse error:'), err.error);
    return err;
  }
  try {
    const response = await fetch('https://ollama.com/api/web_fetch', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.ollamaApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url }),
    });
    if (!response.ok) throw new Error(`Fetch API error: ${response.status}`);
    const data = await response.json();
    return data;  // { title, content, links: [] }
  } catch (error) {
    console.log(chalk.red('Browse error:'), error.message);
    return { error: error.message };
  }
}

function generatePromptForSelf(oldPrompt, feedback) {
  // Simple template; can be enhanced with AI
  return `Improved prompt based on: "${oldPrompt}". Feedback: ${feedback}. Make it more precise and detailed.`;
}

function askUser(question) {
  return readlineSync.question(`Agent asks: ${question}\nYou: `);
}

function showSpinner() {
  spinnerId++;
  const currentId = spinnerId;
  let i = 0;
  spinnerInterval = setInterval(() => {
    if (currentId !== spinnerId) return;
    process.stdout.write(`\r[${['|', '/', '-', '\\'][i++ % 4]}] Generating...`);
  }, 100);
}

function hideSpinner(id = null) {
  if (id && id !== spinnerId) return;
  clearInterval(spinnerInterval);
  process.stdout.write('\r');
}

module.exports = { execShell, fileOps, generatePromptForSelf, askUser, showSpinner, hideSpinner, searchOllama, browseUrl };
