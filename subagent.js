const OpenAI = require('openai');
const chalk = require('chalk');
const { getEnvWithFallback } = require('./api');
const { generatePromptForSelf, askUser, showSpinner, hideSpinner, searchOllama, browseUrl } = require('./utils');

class SubAgent {
  constructor(config, mainAgent) {
    this.config = {
      ...config,
      baseUrl: config.baseUrl || getEnvWithFallback({}).baseUrl,
      apiKey: config.apiKey || getEnvWithFallback({}).apiKey,
      model: config.model || getEnvWithFallback({}).model,
      ollamaApiKey: config.ollamaApiKey || getEnvWithFallback({}).ollamaApiKey,
    };
    this.mainAgent = mainAgent;
    this.openai = new OpenAI({ apiKey: this.config.apiKey, baseURL: this.config.baseUrl });
    this.name = config.name;
    this.sessionMemory = []; // Local memory for subagent
  }

  async callAI(systemPrompt, userPrompt) {
    showSpinner();
    try {
      const completion = await this.openai.chat.completions.create({
        model: this.config.model,
        messages: [
          { role: 'system', content: systemPrompt },
          ...this.sessionMemory.slice(-5), // Smaller for subagent
          { role: 'user', content: userPrompt }
        ],
      });
      hideSpinner();
      const response = completion.choices[0].message.content;
      this.sessionMemory.push({ role: 'user', content: userPrompt });
      this.sessionMemory.push({ role: 'assistant', content: response });
      return response;
    } catch (error) {
      hideSpinner();
      console.log(chalk.red(`SubAgent ${this.name} API Error: ${error.message}`));
      return null;
    }
  }

  getSystemPrompt() {
    // English, similar to main but adapted, with Ollama search/fetch
    return `${this.config.systemPrompt}

You are a subagent. Respond ONLY in strict JSON format:
{
  "reasoning": "Brief analysis and plan.",
  "actions": [
    {
      "type": "shell|create|delete|read|write|delegate|search|browse",
      "params": { "command": "...", "path": "...", "content": "...", "subagent": "main or other", "task": "..." , "query": "Ollama search query", "url": "Ollama fetch URL" }
    }
  ],
  "response": "Final response. Use 'clarify: <question>' if needed."
}

Available: shell/files via main, delegate to 'main' or others. search: Web search via Ollama API (https://ollama.com/api/web_search). browse: Fetch URL via Ollama API (https://ollama.com/api/web_fetch). Results passed back for decisions. OS: ${this.mainAgent.platform}.`;
  }

  async process(userPrompt, attempts = 0) {
    const systemPrompt = this.getSystemPrompt();
    let aiResponseText = await this.callAI(systemPrompt, userPrompt);

    if (!aiResponseText) return 'Generation error.';

    // Parse JSON
    let aiResponse;
    try {
      aiResponse = JSON.parse(aiResponseText);
    } catch (e) {
      console.log(chalk.red(`SubAgent ${this.name}: JSON parse error. Fallback to text.`));
      return aiResponseText;
    }

    // Output reasoning
    if (aiResponse.reasoning) {
      console.log(chalk.gray(`SubAgent ${this.name} Reasoning: ${aiResponse.reasoning}`));
    }

    // Execute actions
    let contextUpdate = '';
    if (aiResponse.actions && Array.isArray(aiResponse.actions)) {
      for (let action of aiResponse.actions) {
        const type = action.type;
        const params = action.params || {};
        let result = '';

        if (type === 'shell') {
          console.log(chalk.magenta(`SubAgent ${this.name} using: shell "${params.command}"`));
          result = this.mainAgent.execShell(params.command); // Through main
          contextUpdate += `\nShell: ${result}`;
        } else if (['create', 'delete', 'read', 'write'].includes(type)) {
          console.log(chalk.magenta(`SubAgent ${this.name} using: ${type} "${params.path}"${params.content ? ` with "${params.content}"` : ''}`));
          result = this.mainAgent.fileOps(type, params.path, params.content);
          contextUpdate += `\nFile ${type}: ${result}`;
        } else if (type === 'delegate') {
          const subName = params.subagent;
          const subTask = params.task;
          if (subName === 'main') {
            console.log(chalk.green(`SubAgent ${this.name} delegates to main: ${subTask}`));
            result = await this.mainAgent.processQuery(subTask);
            contextUpdate += `\nMain: ${result}`;
          } else {
            const subAgent = this.mainAgent.subAgents.get(subName);
            if (subAgent) {
              console.log(chalk.green(`SubAgent ${this.name} delegates to ${subName}: ${subTask}`));
              result = await subAgent.process(subTask);
              contextUpdate += `\n${subName}: ${result}`;
            } else {
              result = `Subagent "${subName}" not found.`;
              contextUpdate += `\nDelegation error: ${result}`;
            }
          }
        } else if (type === 'search') {
          console.log(chalk.magenta(`SubAgent ${this.name} using: search "${params.query}"`));
          result = await searchOllama(params.query);
          console.log(chalk.yellow(`Search results:\n${JSON.stringify(result, null, 2)}`));
          contextUpdate += `\nSearch results: ${JSON.stringify(result)}`;
        } else if (type === 'browse') {
          console.log(chalk.magenta(`SubAgent ${this.name} using: browse "${params.url}"`));
          result = await browseUrl(params.url);
          console.log(chalk.cyan(`Browse result:\n${JSON.stringify(result, null, 2)}`));
          contextUpdate += `\nBrowse result: ${JSON.stringify(result)}`;
        }
      }
    }

    let finalResponse = aiResponse.response || 'No response.';

    // Clarification
    if (finalResponse.includes('clarify:')) {
      const question = finalResponse.split('clarify:')[1].trim();
      const userAnswer = await askUser(question);
      return await this.process(`${userPrompt}\nAdditional: ${userAnswer}`, attempts);
    }

    // Self-improvement
    if ((aiResponse.reasoning || '').includes('unsatisfactory') && attempts < 3) {
      const feedback = (aiResponse.reasoning || '').split('unsatisfactory:')[1] || 'Improve accuracy.';
      const improvedPrompt = await generatePromptForSelf(userPrompt, feedback);
      return await this.process(improvedPrompt, attempts + 1);
    }

    console.log(chalk.green.bold(`SubAgent ${this.name}: ${finalResponse}${contextUpdate ? `\n${contextUpdate}` : ''}`));
    return finalResponse + (contextUpdate ? `\n${contextUpdate}` : '');
  }
}

module.exports = SubAgent;
