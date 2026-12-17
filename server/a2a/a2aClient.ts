import { v4 as uuidv4 } from 'uuid';
import { db } from '../db.ts';
import { workflowBus } from '../events.ts';
import type { RetrievedChunk } from '../rag.ts';
import { A2A_SME_PORT, type A2AAgentCard, type SMEResponsePayload } from './smeAgentServer.ts';

export function getConfiguredA2ABaseUrl(): string {
  const configured = process.env.A2A_SME_URL?.trim();
  if (configured) {
    return configured.replace(/\/$/, '');
  }
  return `http://127.0.0.1:${A2A_SME_PORT}`;
}

/**
 * Discover the external Subject Matter Expert Agent via real HTTP GET /.well-known/agent.json.
 */
export async function discoverSmeAgentCard(): Promise<{
  cardUrl: string;
  card: A2AAgentCard;
  latencyMs: number;
}> {
  const baseUrl = getConfiguredA2ABaseUrl();
  const cardUrl = `${baseUrl}/.well-known/agent.json`;
  const started = Date.now();
  const res = await fetch(cardUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(5000),
  });
  const latencyMs = Date.now() - started;

  if (!res.ok) {
    throw new Error(`A2A discovery failed at ${cardUrl} with HTTP ${res.status}`);
  }
  const card = (await res.json()) as A2AAgentCard;
  return { cardUrl, card, latencyMs };
}

/**
 * Send a real A2A JSON-RPC 2.0 `tasks/send` HTTP request to the separate SME Agent service
 * and persist the full interaction log in `a2a_agent_interactions`.
 */
export async function consultSubjectMatterExpert(params: {
  packageId: string;
  questionId: string;
  subjectArea: string;
  questionText: string;
  correctAnswer: string;
  explanation: string;
  evidencePassages: RetrievedChunk[];
}): Promise<{
  interactionId: string;
  agentName: string;
  cardUrl: string;
  latencyMs: number;
  response: SMEResponsePayload;
}> {
  const { cardUrl, card } = await discoverSmeAgentCard();
  const rpcEndpoint = card.url || `${getConfiguredA2ABaseUrl()}/a2a`;

  const taskId = uuidv4();
  const rpcPayload = {
    jsonrpc: '2.0',
    id: uuidv4(),
    method: 'tasks/send',
    params: {
      id: taskId,
      message: {
        role: 'user',
        parts: [
          {
            type: 'text',
            text: `Verify technical accuracy and terminology for question: ${params.questionText}`,
          },
          {
            type: 'data',
            data: {
              subjectArea: params.subjectArea,
              questionText: params.questionText,
              correctAnswer: params.correctAnswer,
              explanation: params.explanation,
              evidencePassages: params.evidencePassages.map((c) => ({
                documentId: c.documentId,
                pageNumber: c.pageNumber,
                similarity: c.similarity,
                content: c.content,
              })),
            },
          },
        ],
      },
    },
  };

  const started = Date.now();
  const res = await fetch(rpcEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(rpcPayload),
    signal: AbortSignal.timeout(30000),
  });
  const latencyMs = Date.now() - started;
  const responseBody = (await res.json()) as any;

  const interactionId = uuidv4();

  if (!res.ok || responseBody?.error) {
    db.prepare(
      `INSERT INTO a2a_agent_interactions
       (id, package_id, question_id, agent_card_url, agent_name, rpc_method, request_payload_json, response_payload_json, http_status, latency_ms, specialist_verdict)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      interactionId,
      params.packageId,
      params.questionId,
      cardUrl,
      card.name,
      'tasks/send',
      JSON.stringify(rpcPayload),
      JSON.stringify(responseBody),
      res.status,
      latencyMs,
      'A2A RPC Error'
    );

    throw new Error(
      responseBody?.error?.message || `A2A SME call failed with HTTP ${res.status}`
    );
  }

  const smeData: SMEResponsePayload =
    responseBody?.result?.artifacts?.[0]?.parts?.find((p: any) => p.type === 'data')?.data ?? {
      subjectAssessment: 'Clarification Needed',
      technicalExplanation: 'No structured artifact returned.',
      terminologyClarification: '',
      courseMaterialAuthorityNote: 'Uploaded course material remains the primary source of truth.',
      suggestedRefinement: 'Review manually.',
      confidenceScore: 50,
    };

  db.prepare(
    `INSERT INTO a2a_agent_interactions
     (id, package_id, question_id, agent_card_url, agent_name, rpc_method, request_payload_json, response_payload_json, http_status, latency_ms, specialist_verdict)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    interactionId,
    params.packageId,
    params.questionId,
    cardUrl,
    card.name,
    'tasks/send',
    JSON.stringify(rpcPayload),
    JSON.stringify(responseBody),
    res.status,
    latencyMs,
    smeData.subjectAssessment
  );

  workflowBus.publish({
    packageId: params.packageId,
    timestamp: new Date().toISOString(),
    type: 'a2a_interaction',
    data: {
      interactionId,
      questionId: params.questionId,
      agentName: card.name,
      cardUrl,
      httpStatus: res.status,
      latencyMs,
      verdict: smeData.subjectAssessment,
      confidenceScore: smeData.confidenceScore,
    },
  });

  return {
    interactionId,
    agentName: card.name,
    cardUrl,
    latencyMs,
    response: smeData,
  };
}
