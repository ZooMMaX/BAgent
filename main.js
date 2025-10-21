require('dotenv').config();
const readline = require('readline');
const Agent = require('./agent');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const agent = new Agent();

console.log('AI Agent started. Type /help for help.');

function promptUser() {
  rl.question('You: ', async (input) => {
    if (input.trim() === 'exit' || input.trim() === '/exit') {
      await agent.shutdown();
      rl.close();
      return;
    }
    await agent.handleInput(input);
    promptUser();
  });
}

promptUser();

rl.on('close', async () => {
  await agent.shutdown();
  console.log('\nBye!');
  process.exit(0);
});

// Handle Ctrl+C
process.on('SIGINT', async () => {
  console.log('\nSIGINT received. Shutting down...');
  await agent.shutdown();
  process.exit(0);
});
