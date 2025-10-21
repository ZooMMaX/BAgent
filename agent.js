const fs = require('fs');
const path = require('path');
const OpenAI = require('openai');
const chalk = require('chalk');
const SubAgent = require('./subagent');
const { execShell, fileOps, generatePromptForSelf, askUser, showSpinner, hideSpinner, searchOllama, browseUrl } = require('./utils');
const { getEnvWithFallback } = require('./api');

class Agent {
  constructor() {
    this.platform = process.platform;
    this.openai = null;
    this.subAgents = new Map();
    this.configPath = './config.json';
    this.subAgentsDir = './subagents';
    this.sessionMemory = [];
    this.promptAddition = '';
    this.loadSubAgents();
    this.loadConfig();
    this.initOpenAI();
  }

  initOpenAI() {
    const { baseUrl, apiKey, model } = getEnvWithFallback({});
    this.openai = new OpenAI({
      apiKey,
      baseURL: baseUrl,
    });
    this.model = model;
  }

  loadSubAgents() {
    if (!fs.existsSync(this.subAgentsDir)) {
      fs.mkdirSync(this.subAgentsDir);
    }
    fs.readdirSync(this.subAgentsDir).forEach(file => {
      if (file.endsWith('.json')) {
        const name = path.basename(file, '.json');
        const config = JSON.parse(fs.readFileSync(path.join(this.subAgentsDir, file), 'utf8'));
        this.subAgents.set(name, new SubAgent(config, this));
      }
    });
  }

  loadConfig() {
    if (fs.existsSync(this.configPath)) {
      this.config = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      this.promptAddition = this.config.promptAddition || '';
    } else {
      this.config = null;
      this.promptAddition = '';
    }
  }

  saveConfig() {
    if (this.config) {
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2));
    }
  }

  async callAI(systemPrompt, userPrompt, stream = false) {
    showSpinner();
    try {
      const completion = await this.openai.chat.completions.create({
        model: this.model,
        messages: [
          { role: 'system', content: systemPrompt },
          ...this.sessionMemory.slice(-10),
          { role: 'user', content: userPrompt }
        ],
        stream,
      });
      hideSpinner();
      const response = stream ? completion : completion.choices[0].message.content;
      this.sessionMemory.push({ role: 'user', content: userPrompt });
      this.sessionMemory.push({ role: 'assistant', content: response });
      return response;
    } catch (error) {
      hideSpinner();
      console.error(chalk.red('API Error:'), error.message);
      return null;
    }
  }

  getSystemPrompt() {
    let prompt = `You are the main AI agent in a Node.js console app. OS: ${this.platform}.
Respond ONLY in strict JSON format, no extra text! Structure:
{
  "reasoning": "Brief analysis of the query and action plan (1-2 sentences).",
  "actions": [ // Array of actions, execute sequentially
    {
      "type": "shell|create|delete|read|write|delegate|search|browse",
      "params": {
        "command": "shell command",
        "path": "file path",
        "content": "content for create/write",
        "subagent": "subagent name",
        "task": "task for delegation",
        "query": "search query for Ollama web search",
        "url": "URL for Ollama web fetch"
      }
    }
  ], // Empty [] if no actions
  "response": "Final response to user (text). If clarification needed: 'clarify: <question>'. If response weak: in reasoning add 'unsatisfactory: <feedback>'."
}

Available actions:
- shell: Execute command, result will be output.
- create/delete/read/write: For files (buffered).
- delegate: To subagent.
- search: Web search via Ollama API (https://ollama.com/api/web_search). Returns top results (title, url, content snippet). Use for research.
- browse: Fetch page via Ollama API (https://ollama.com/api/web_fetch). Returns title, content, links. Use to view specific URL.

Subagents: ${Array.from(this.subAgents.keys()).join(', ') || 'None'}.`;

    if (this.config) {
      prompt += `\nProject: ${this.config.name} - ${this.config.description}.`;
      if (this.config.lastSessionSummary) {
        prompt += ` Previous session: ${this.config.lastSessionSummary}.`;
      }
      if (this.config.promptAddition) {
        prompt += ` Addition: ${this.config.promptAddition}.`;
      }
      if (this.config.context) {
        prompt += ` Context: ${this.config.context}.`;
      }
    } else {
      prompt += `\nNo project initialized.`;
    }

    if (!this.config && this.promptAddition) {
      prompt += ` Addition: ${this.promptAddition}.`;
    }

    if (this.sessionMemory.length > 5) {
      const sessionSummary = this.compressSession();
      if (sessionSummary) {
        prompt += ` Current session: ${sessionSummary}.`;
      }
    }

    prompt += `\nJSON must be valid! Otherwise, response won't parse.`;
    return prompt;
  }

  async compressSession() {
    if (this.sessionMemory.length === 0) return null;
    const sessionText = this.sessionMemory.map(msg => `${msg.role}: ${msg.content}`).join('\n');
    const compressPrompt = `Compress this dialog session into 1-2 sentences: ${sessionText}`;
    const summary = await this.callAI(this.getSystemPrompt(), compressPrompt);
    return summary || 'Session active.';
  }

  async handleInput(input) {
    const trimmed = input.trim();
    if (trimmed === '/help') {
      console.log(chalk.cyan(`
Commands:
/help - This help.
/createsa <name> <prompt> - Create subagent.
/init <project name> [prompt] - Initialize project.
/prompt <addition> - Set/update system prompt addition.
/exit - End session (saves summary if project initialized).
Regular input - Query to agent.
exit - Exit.
      `));
      return;
    }

    if (trimmed.startsWith('/prompt')) {
      const addition = trimmed.slice(8).trim();
      if (!addition) {
        console.log(chalk.red('Usage: /prompt <your prompt addition>'));
        return;
      }
      await this.setPromptAddition(addition);
      return;
    }

    if (trimmed.startsWith('/createsa')) {
      const parts = trimmed.split(' ');
      if (parts.length < 3) {
        console.log(chalk.red('Usage: /createsa <name> <prompt>'));
        return;
      }
      const name = parts[1];
      const promptDesc = parts.slice(2).join(' ');
      await this.createSubAgent(name, promptDesc);
      return;
    }

    if (trimmed.startsWith('/init')) {
      const parts = trimmed.split(' ');
      if (parts.length < 2) {
        console.log(chalk.red('Usage: /init <project name> [prompt]'));
        return;
      }
      const projectName = parts[1];
      const initPrompt = parts.slice(2).join(' ') || `Create config for project "${projectName}" with description and compressed context.`;
      await this.initProject(projectName, initPrompt);
      return;
    }

    // Regular query
    let userPrompt = trimmed;
    let response = await this.processQuery(userPrompt);
    if (response) {
      console.log(chalk.blue.bold(`Agent: ${response}`));
    }
  }

  async setPromptAddition(addition) {
    if (this.config) {
      this.config.promptAddition = addition;
      this.saveConfig();
      console.log(chalk.green('Addition updated in config.'));
    } else {
      this.promptAddition = addition;
      console.log(chalk.green('Addition set for session (transient).'));
    }
  }

  async processQuery(userPrompt, attempts = 0) {
    const systemPrompt = this.getSystemPrompt();
    let aiResponseText = await this.callAI(systemPrompt, userPrompt);

    if (!aiResponseText) return 'Generation error.';

    // Parse JSON
    let aiResponse;
    try {
      aiResponse = JSON.parse(aiResponseText);
    } catch (e) {
      console.log(chalk.red('JSON parse error from AI. Fallback to text.'));
      return aiResponseText;
    }

    // Output reasoning
    if (aiResponse.reasoning) {
      console.log(chalk.gray(`Reasoning: ${aiResponse.reasoning}`));
    }

    // Execute actions sequentially
    let contextUpdate = '';
    let subAgentError = false; // Флаг для отслеживания ошибок субагента
    if (aiResponse.actions && Array.isArray(aiResponse.actions)) {
      for (let action of aiResponse.actions) {
        const type = action.type;
        const params = action.params || {};
        let result = '';

        if (type === 'shell') {
          console.log(chalk.magenta(`Using function: shell "${params.command}"`));
          result = this.execShell(params.command);
          contextUpdate += `\nShell: ${result}`;
        } else if (['create', 'delete', 'read', 'write'].includes(type)) {
          console.log(chalk.magenta(`Using function: ${type} "${params.path}"${params.content ? ` with "${params.content}"` : ''}`));
          result = this.fileOps(type, params.path, params.content);
          contextUpdate += `\nFile ${type}: ${result}`;
        } else if (type === 'delegate') {
          const subName = params.subagent;
          const subTask = params.task;
          if (subName === 'main') {
            console.log(chalk.green(`Delegating back to main agent: ${subTask}`));
            result = await this.processQuery(subTask); // Рекурсия к себе
            contextUpdate += `\nMain: ${result}`;
          } else {
            const subAgent = this.subAgents.get(subName);
            if (subAgent) {
              console.log(chalk.green(`Delegating to subagent "${subName}": ${subTask}`));
              result = await subAgent.process(subTask);
              // Проверка на ошибку от субагента
              if (result.toLowerCase().includes('error') || result.toLowerCase().includes('ошибка') || result.toLowerCase().includes('unsatisfactory')) {
                console.log(chalk.red(`Subagent "${subName}" returned an error: ${result}`));
                subAgentError = true;
                contextUpdate += `\nDelegation error from ${subName}: ${result}. Consider retry or clarification.`;
                // Опционально: уточни у пользователя, если ошибка критична (e.g., API key)
                if (result.toLowerCase().includes('api key') || result.toLowerCase().includes('ключ')) {
                  const userFix = await askUser(`Subagent "${subName}" has an API/key issue: ${result}. How to fix?`);
                  return await this.processQuery(`${userPrompt}\nFix from user: ${userFix}`, attempts);
                }
                // Retry делегирования 1 раз
                console.log(chalk.yellow(`Retrying delegation to "${subName}"...`));
                result = await subAgent.process(subTask);
                if (result.toLowerCase().includes('error') || result.toLowerCase().includes('ошибка')) {
                  contextUpdate += `\nRetry failed: ${result}`;
                } else {
                  contextUpdate += `\nRetry success: ${result}`;
                }
              } else {
                contextUpdate += `\nSubagent "${subName}": ${result}`;
              }
            } else {
              result = `Subagent "${subName}" not found.`;
              contextUpdate += `\nDelegation error: ${result}`;
            }
          }
        } else if (type === 'search') {
          console.log(chalk.magenta(`Using function: search "${params.query}"`));
          result = await searchOllama(params.query, null); // null = fallback to .env
          console.log(chalk.yellow(`Search results:\n${JSON.stringify(result, null, 2)}`));
          contextUpdate += `\nSearch results: ${JSON.stringify(result)}`;
        } else if (type === 'browse') {
          console.log(chalk.magenta(`Using function: browse "${params.url}"`));
          result = await browseUrl(params.url, null); // null = fallback to .env
          console.log(chalk.cyan(`Browse result:\n${JSON.stringify(result, null, 2)}`));
          contextUpdate += `\nBrowse result: ${JSON.stringify(result)}`;
        }
      }
    }

    let finalResponse = aiResponse.response || 'No response.';

    // Улучшенная self-improvement: учитываем ошибки субагента
    if (subAgentError || (aiResponse.reasoning || '').includes('unsatisfactory') || finalResponse.toLowerCase().includes('error')) {
      const feedback = `Error detected (subagent or general): ${contextUpdate || finalResponse}. Improve handling.`;
      const improvedPrompt = await generatePromptForSelf(userPrompt, feedback);
      if (attempts < 3) {
        console.log(chalk.yellow('Self-improving due to error...'));
        return await this.processQuery(improvedPrompt, attempts + 1);
      } else {
        finalResponse += `\nWarning: Multiple errors occurred. Manual intervention may be needed.`;
      }
    }

    // Clarification
    if (finalResponse.includes('clarify:')) {
      const question = finalResponse.split('clarify:')[1].trim();
      const userAnswer = await askUser(question);
      return await this.processQuery(`${userPrompt}\nAdditional: ${userAnswer}`, attempts);
    }

    return finalResponse + (contextUpdate ? `\n${contextUpdate}` : '');
  }

  async createSubAgent(name, basePrompt) {
    // Generate on English
    const genPrompt = `Generate JSON for subagent "${name}": {"name": "${name}", "systemPrompt": "Generated English system prompt based on: ${basePrompt}. Use the same JSON response format as main agent, including Ollama search and web fetch.", "baseUrl": "", "apiKey": "", "model": "", "ollamaApiKey": ""}.`;
    const systemPrompt = this.getSystemPrompt().replace('Respond ONLY in strict JSON format', 'Respond in JSON'); // Simplify for generation
    const responseText = await this.callAI(systemPrompt, genPrompt);
    if (responseText) {
      try {
        const aiResponse = JSON.parse(responseText);  // Парсим полный structured ответ
        let innerConfigStr = aiResponse.response || '{}';  // Берем из "response"
        if (typeof innerConfigStr !== 'string') {
          throw new Error('Response is not a JSON string');
        }
        const config = JSON.parse(innerConfigStr);  // Парсим внутренний JSON
        fs.writeFileSync(path.join(this.subAgentsDir, `${name}.json`), JSON.stringify(config, null, 2));
        this.subAgents.set(name, new SubAgent(config, this));
        console.log(chalk.green(`Subagent "${name}" created.`));
      } catch (e) {
        console.error(chalk.red('JSON parse error in subagent creation:'), e.message);
        // Fallback: если не structured, попробуй парсить весь response как config
        try {
          const fallbackConfig = JSON.parse(responseText);
          fs.writeFileSync(path.join(this.subAgentsDir, `${name}.json`), JSON.stringify(fallbackConfig, null, 2));
          console.log(chalk.yellow('Fallback: Saved raw response as config.'));
        } catch (fallbackErr) {
          console.error(chalk.red('Fallback failed:'), fallbackErr.message);
        }
      }
    }
  }

  async initProject(projectName, initPrompt) {
    const genPrompt = `Generate JSON for project "${projectName}": {"name": "${projectName}", "description": "...", "context": "...", "lastSessionSummary": "", "promptAddition": ""}. Based on: ${initPrompt}.`;
    const systemPrompt = this.getSystemPrompt().replace('Respond ONLY in strict JSON format', 'Respond in JSON');
    const responseText = await this.callAI(systemPrompt, genPrompt);
    if (responseText) {
      try {
        const aiResponse = JSON.parse(responseText);  // Парсим полный structured ответ
        let innerConfigStr = aiResponse.response || '{}';  // Берем из "response"
        if (typeof innerConfigStr !== 'string') {
          throw new Error('Response is not a JSON string');
        }
        this.config = JSON.parse(innerConfigStr);  // Парсим внутренний JSON
        this.saveConfig();
        this.promptAddition = this.config.promptAddition;
        console.log(chalk.green(`Project "${projectName}" initialized.`));
      } catch (e) {
        console.error(chalk.red('JSON parse error in project init:'), e.message);
        // Fallback: если не structured, попробуй парсить весь response как config
        try {
          this.config = JSON.parse(responseText);
          this.saveConfig();
          console.log(chalk.yellow('Fallback: Saved raw response as config.'));
        } catch (fallbackErr) {
          console.error(chalk.red('Fallback failed:'), fallbackErr.message);
        }
      }
    }
  }

  async shutdown() {
    if (this.sessionMemory.length > 0 && this.config) {
      console.log(chalk.yellow('Compressing session for save...'));
      const summary = await this.compressSession();
      if (summary) {
        this.config.lastSessionSummary = summary;
        this.saveConfig();
        console.log(chalk.green(`Summary saved: ${summary}`));
      }
    } else if (!this.config) {
      console.log(chalk.gray('Session ended without save (no project).'));
    }
  }

  execShell(command) {
    try {
      const output = execShell(command, this.platform);
      console.log(chalk.yellow(`Shell output:\n${output}`));
      return output;
    } catch (e) {
      const err = `Shell error: ${e.message}`;
      console.log(chalk.red(err));
      return err;
    }
  }

  fileOps(op, filePath, content = null) {
    try {
      const result = fileOps(op, filePath, content);
      console.log(chalk.cyan(`File operation: ${result}`));
      return result;
    } catch (e) {
      const err = `File error: ${e.message}`;
      console.log(chalk.red(err));
      return err;
    }
  }
}

module.exports = Agent;
