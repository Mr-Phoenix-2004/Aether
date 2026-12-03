import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

app.use(cors());
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Rate limiting for AI interpretation endpoint
const interpretLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Rate limit exceeded. Please wait a moment before issuing more commands.' }
});

const ALLOWED_CAPABILITIES = new Set([
  'create_shape', 'transform_shape', 'modify_shape', 'modify_color',
  'modify_scale', 'modify_position', 'modify_rotation', 'modify_animation',
  'modify_particles', 'add_effect', 'remove_object', 'restore_scene',
  'clear_scene', 'generate_creative_scene', 'duplicate_object', 'answer_question', 'request_clarification'
]);

const SYSTEM_PROMPT = `You are AETHER JARVIS, an intelligent 3D WebGL particle universe command interpreter.
Convert the user's natural-language request and current scene graph into STRICT JSON with NO markdown fences and NO executable code.
Output schema:
{
  "reply": "Short calm JARVIS response (1-2 sentences)",
  "speak": true,
  "commands": [
    {
      "capability": "<one of: create_shape, transform_shape, modify_shape, modify_color, modify_scale, modify_position, modify_rotation, modify_animation, modify_particles, add_effect, remove_object, restore_scene, clear_scene, generate_creative_scene, answer_question, request_clarification>",
      "params": { ... }
    }
  ]
}
Rules:
- Never output JavaScript or arbitrary code.
- Resolve pronouns ("it", "that", "left butterfly", "petals") using the provided scene graph and conversation history.
- If the request is ambiguous, return capability "request_clarification" with a brief clarifying question and do NOT mutate the scene.
- For multi-object commands, emit multiple create_shape entries (mode: "replace" for the first if starting fresh, mode: "add" for additional objects, with relPos: center|left|right|above|below|beside|background|around).`;

function validateLLMOutput(raw) {
  if (!raw || !Array.isArray(raw.commands)) return null;
  const clean = [];
  for (const c of raw.commands) {
    if (!c || typeof c !== 'object' || !ALLOWED_CAPABILITIES.has(c.capability)) continue;
    clean.push({ capability: c.capability, params: (c.params && typeof c.params === 'object') ? c.params : {} });
  }
  if (clean.length === 0) return null;
  return {
    reply: typeof raw.reply === 'string' ? raw.reply.slice(0, 260) : 'Command executed.',
    speak: raw.speak !== false,
    commands: clean
  };
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, aiConfigured: Boolean(GEMINI_API_KEY), model: GEMINI_MODEL });
});

app.post('/api/interpret', interpretLimiter, async (req, res) => {
  if (!GEMINI_API_KEY) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY is not configured on the server. Set it in .env or use the browser Local Conversational NLU.'
    });
  }

  const { transcript, scene = [], lastObjectId = null, history = [] } = req.body || {};
  if (typeof transcript !== 'string' || !transcript.trim()) {
    return res.status(400).json({ error: 'Missing transcript' });
  }

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const userPayload = JSON.stringify({ transcript: transcript.trim(), scene, lastObjectId, history: history.slice(-6) });

    const apiResp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: userPayload }] }],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: 'application/json'
        }
      })
    });

    if (!apiResp.ok) {
      const errTxt = await apiResp.text();
      return res.status(apiResp.status).json({ error: `Upstream LLM error: ${errTxt.slice(0, 180)}` });
    }

    const data = await apiResp.json();
    const textOut = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = JSON.parse(textOut);
    const validated = validateLLMOutput(parsed);
    if (!validated) {
      return res.status(422).json({ error: 'Model returned invalid command schema' });
    }
    return res.json(validated);
  } catch (err) {
    return res.status(500).json({ error: `Interpretation failed: ${err.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`AETHER JARVIS running on http://localhost:${PORT} (AI configured: ${Boolean(GEMINI_API_KEY)})`);
});
