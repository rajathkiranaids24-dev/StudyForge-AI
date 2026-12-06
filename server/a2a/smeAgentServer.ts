import { Type } from '@google/genai';
import express from 'express';
import http from 'http';
import { v4 as uuidv4 } from 'uuid';
import { callWithRetry, extractJson, GEMINI_AGENT_MODEL, getGeminiClient } from '../gemini.ts';

export const A2A_SME_PORT = parseInt(process.env.A2A_SME_PORT || '4100', 10);

export interface A2AAgentCard {
  name: string;
  description: string;
  url: string;
  version: string;
  protocolVersion: string;
  provider: {
    organization: string;
    url: string;
  };
  capabilities: {
    streaming: boolean;
    pushNotifications: boolean;
    stateTransitionHistory: boolean;
  };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  authentication: {
    schemes: string[];
  };
  skills: Array<{
    id: string;
    name: string;
    description: string;
    tags: string[];
    examples: string[];
  }>;
}

export interface SMEResponsePayload {
  subjectAssessment: 'Supports Course Material' | 'Clarification Needed' | 'Insufficient Course Evidence' | 'Conflict With Course Material';
  technicalExplanation: string;
  terminologyClarification: string;
  courseMaterialAuthorityNote: string;
  suggestedRefinement: string;
  confidenceScore: number;
}

export function buildSmeAgentCard(baseUrl: string): A2AAgentCard {
  return {
    name: 'StudyForge Subject Matter Expert Agent',
    description:
      'Independent A2A specialist service providing subject-level technical verification, terminology disambiguation, and complex concept validation while respecting uploaded course material as primary truth.',
    url: `${baseUrl}/a2a`,
    version: '1.0.0',
    protocolVersion: '0.2.1',
    provider: {
      organization: 'StudyForge AI Multi-Agent Platform',
      url: baseUrl,
    },
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json'],
    authentication: {
      schemes: ['none'],
    },
    skills: [
      {
        id: 'verify-technical-concept',
        name: 'Technical Concept & Terminology Verification',
        description:
          'Evaluates complex domain questions against retrieved course excerpts, resolves ambiguous academic terminology, and flags unsupported extrapolations.',
        tags: ['education', 'verification', 'terminology', 'fact-checking'],
        examples: [
          'Verify whether the candidate explanation of backpropagation chain rule accurately matches the provided lecture passage.',
        ],
      },
    ],
  };
}

export function createSmeAgentApp(baseUrl = `http://127.0.0.1:${A2A_SME_PORT}`) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const agentCard = buildSmeAgentCard(baseUrl);

  // Standard A2A Discovery Endpoint
  app.get('/.well-known/agent.json', (_req, res) => {
    res.json(agentCard);
  });

  app.get('/health', (_req, res) => {
    res.json({
      status: 'healthy',
      service: agentCard.name,
      protocol: 'A2A-JSON-RPC-2.0',
      port: A2A_SME_PORT,
    });
  });

  // Standard A2A JSON-RPC 2.0 Endpoint
  app.post('/a2a', async (req, res) => {
    const rpcReq = req.body;
    const rpcId = rpcReq?.id ?? uuidv4();

    if (!rpcReq || rpcReq.jsonrpc !== '2.0' || !rpcReq.method) {
      res.status(400).json({
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32600,
          message: 'Invalid A2A JSON-RPC 2.0 request.',
        },
      });
      return;
    }

    if (rpcReq.method === 'agent/card') {
      res.json({
        jsonrpc: '2.0',
        id: rpcId,
        result: agentCard,
      });
      return;
    }

    if (rpcReq.method !== 'tasks/send') {
      res.status(404).json({
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32601,
          message: `Unsupported A2A method: ${rpcReq.method}`,
        },
      });
      return;
    }

    const taskId = rpcReq.params?.id || uuidv4();
    const messageParts = rpcReq.params?.message?.parts ?? [];
    const dataPart = messageParts.find((p: any) => p.type === 'data')?.data ?? {};
    const textPart = messageParts.find((p: any) => p.type === 'text')?.text ?? '';

    const subjectArea = String(dataPart.subjectArea || 'Academic Subject');
    const questionText = String(dataPart.questionText || textPart || '');
    const correctAnswer = String(dataPart.correctAnswer || '');
    const explanation = String(dataPart.explanation || '');
    const evidencePassages = Array.isArray(dataPart.evidencePassages)
      ? dataPart.evidencePassages
      : [];

    try {
      const ai = getGeminiClient();

      const evidenceBlock = evidencePassages
        .map(
          (e: any, idx: number) =>
            `[Passage ${idx + 1} | Doc: ${e.documentId} | Page ${e.pageNumber} | Similarity: ${e.similarity}]\n${e.content}`
        )
        .join('\n\n');

      const prompt = `Subject Area: ${subjectArea}

Candidate Quiz Question:
${questionText}

Proposed Correct Answer:
${correctAnswer}

Proposed Explanation:
${explanation}

Retrieved Course Material Passages (PRIMARY SOURCE OF TRUTH):
${evidenceBlock || 'No passages retrieved.'}

Evaluate the technical accuracy, resolve any ambiguous terminology, and confirm whether the question and answer remain strictly faithful to the uploaded course material passages above. Remember: NEVER override the uploaded course material. If the uploaded material lacks evidence for a claim, explicitly state "Insufficient Course Evidence".`;

      const response = await callWithRetry(() =>
        ai.models.generateContent({
          model: GEMINI_AGENT_MODEL,
          contents: prompt,
          config: {
            systemInstruction:
              'You are an external Subject Matter Expert Agent communicating over the A2A protocol. Your role is to clarify technical concepts, disambiguate terminology, and assist with subject-level verification. CRITICAL GOVERNANCE RULE: The uploaded course material is ALWAYS the primary source of truth. Never introduce outside facts that contradict or override the uploaded material, and clearly flag when the uploaded material does not contain sufficient evidence.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                subjectAssessment: {
                  type: Type.STRING,
                  description:
                    'One of: "Supports Course Material", "Clarification Needed", "Insufficient Course Evidence", "Conflict With Course Material".',
                },
                technicalExplanation: {
                  type: Type.STRING,
                  description: 'Concise specialist explanation grounded in the provided passages.',
                },
                terminologyClarification: {
                  type: Type.STRING,
                  description: 'Clarification of any ambiguous or technical terms used in the question.',
                },
                courseMaterialAuthorityNote: {
                  type: Type.STRING,
                  description:
                    'Explicit statement confirming how the uploaded course passages govern the final answer.',
                },
                suggestedRefinement: {
                  type: Type.STRING,
                  description:
                    'Concrete suggestion to tighten wording or remove unsupported assumptions, or "None needed" if solid.',
                },
                confidenceScore: {
                  type: Type.NUMBER,
                  description: 'Specialist confidence score from 0 to 100.',
                },
              },
              required: [
                'subjectAssessment',
                'technicalExplanation',
                'terminologyClarification',
                'courseMaterialAuthorityNote',
                'suggestedRefinement',
                'confidenceScore',
              ],
            },
          },
        })
      );

      const smeResult = extractJson<SMEResponsePayload>(
        response.text,
        'A2A Subject Matter Expert Agent'
      );
      const rawSmeConf = Number(smeResult.confidenceScore) || 0;
      smeResult.confidenceScore = Math.max(
        0,
        Math.min(100, rawSmeConf > 0 && rawSmeConf <= 1 ? Math.round(rawSmeConf * 100) : Math.round(rawSmeConf))
      );

      res.json({
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          id: taskId,
          status: {
            state: 'completed',
            timestamp: new Date().toISOString(),
          },
          artifacts: [
            {
              name: 'sme-verification-report',
              parts: [
                {
                  type: 'data',
                  data: smeResult,
                },
              ],
            },
          ],
        },
      });
    } catch (err: any) {
      res.status(502).json({
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32000,
          message: err?.message || 'Subject Matter Expert Agent failed to process A2A task.',
        },
      });
    }
  });

  return app;
}

let runningSmeServer: http.Server | null = null;

export function startSmeAgentService(port = A2A_SME_PORT): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve, reject) => {
    const baseUrl = `http://127.0.0.1:${port}`;
    const app = createSmeAgentApp(baseUrl);
    const server = app.listen(port, '127.0.0.1', () => {
      runningSmeServer = server;
      console.log(`[A2A Specialist Service] Subject Matter Expert Agent listening at ${baseUrl}`);
      console.log(`[A2A Specialist Service] Agent Card exposed at ${baseUrl}/.well-known/agent.json`);
      resolve({ server, url: baseUrl });
    });
    server.on('error', (err) => reject(err));
  });
}

export function stopSmeAgentService(): void {
  if (runningSmeServer) {
    runningSmeServer.close();
    runningSmeServer = null;
  }
}

// Allow running standalone via: npx tsx server/a2a/smeAgentServer.ts
if (process.argv[1] && process.argv[1].endsWith('smeAgentServer.ts')) {
  import('dotenv').then((dotenv) => {
    dotenv.config();
    startSmeAgentService(A2A_SME_PORT).catch((err) => {
      console.error('Failed to start standalone A2A SME Agent:', err);
      process.exit(1);
    });
  });
}
