/**
 * Known OpenAI-Chat-Completions-compatible endpoints. One runtime (openai-compatible-runtime.js) serves
 * all of them - only baseURL (and sometimes default models) differ. Pure data: used by the secrets store
 * (to remember which preset a saved key belongs to) and by the renderer's preset dropdown (via IPC).
 * 'custom' lets the user point at any other OpenAI-compatible endpoint (self-hosted, a future provider, etc.).
 */
const PRESETS = [
  { id: 'openrouter', label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', defaultModels: ['openai/gpt-5', 'anthropic/claude-sonnet-5-5', 'google/gemini-3-pro', 'deepseek/deepseek-v3.2'] },
  { id: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1', defaultModels: ['gpt-5', 'gpt-5-mini', 'o4-mini'] },
  { id: 'deepseek', label: 'DeepSeek', baseURL: 'https://api.deepseek.com', defaultModels: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'groq', label: 'Groq', baseURL: 'https://api.groq.com/openai/v1', defaultModels: ['llama-3.3-70b-versatile', 'moonshotai/kimi-k2-instruct'] },
  { id: 'together', label: 'Together AI', baseURL: 'https://api.together.xyz/v1', defaultModels: ['meta-llama/Llama-3.3-70B-Instruct-Turbo'] },
  { id: 'custom', label: 'Custom URL', baseURL: '', defaultModels: [] },
];

const byId = (id) => PRESETS.find((p) => p.id === id) || null;

module.exports = { PRESETS, byId };
