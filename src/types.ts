export type UserRole = 'teacher' | 'student';

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  institution: string;
  department?: string;
  title?: string;
  cohort?: string;
}

export type PageId =
  | 'landing'
  | 'auth'
  | 'dashboard'
  | 'upload'
  | 'settings'
  | 'monitor'
  | 'notes'
  | 'quiz'
  | 'take-quiz'
  | 'accuracy'
  | 'approval'
  | 'library'
  | 'analytics'
  | 'config';

export interface UploadedDocument {
  id: string;
  uploaded_by: string;
  uploader_name?: string;
  title: string;
  original_filename: string;
  file_type: 'pdf' | 'docx' | 'pptx' | 'txt';
  file_size: number;
  page_count: number;
  word_count: number;
  chunk_count: number;
  subject_area: string;
  embedding_model: string;
  vector_store: string;
  upload_status?: string;
  extraction_status?: string;
  extraction_error?: string | null;
  status: string;
  package_count?: number;
  created_at: string;
}

export interface DocumentChunk {
  id: string;
  document_id: string;
  document_title?: string;
  chunk_index: number;
  page_number: number;
  section_title?: string;
  sectionTitle?: string;
  content: string;
  token_estimate: number;
  similarity?: number;
}

export interface AgentStatusEntry {
  status: string;
  detail: string;
  updatedAt: string;
}

export interface AgentStates {
  contentAnalyst: AgentStatusEntry;
  quizCreator: AgentStatusEntry;
  accuracyReviewer: AgentStatusEntry;
  smeAgent: AgentStatusEntry;
  n8nWorkflow: AgentStatusEntry;
}

export type PackageStatus =
  | 'Processing'
  | 'Under AI Review'
  | 'Awaiting Teacher Approval'
  | 'Revision Requested'
  | 'Approved'
  | 'Rejected'
  | 'Published';

export interface StudyPackageSummary {
  id: string;
  document_id: string;
  created_by: string;
  document_title: string;
  document_type: string;
  document_pages: number;
  creator_name: string;
  title: string;
  subject_area: string;
  status: PackageStatus;
  current_stage: string;
  config: {
    title: string;
    subjectArea: string;
    documentIds?: string[];
    focusTopics: string[];
    difficulty: 'Easy' | 'Medium' | 'Hard' | 'Mixed';
    questionCount: number;
    questionTypes: string[];
    maxRetries: number;
    enableA2A: boolean;
  };
  agentStates: AgentStates;
  error_message?: string | null;
  total_requested?: number;
  total_verified?: number;
  total_revised?: number;
  total_unsupported?: number;
  a2a_count?: number;
  n8n_status?: string;
  created_at: string;
  updated_at: string;
}

export interface StudyNotesData {
  id: string;
  overview: string;
  summary?: string;
  sections: Array<{
    title: string;
    subtopics: string[];
    summary: string;
    detailedNotes: string;
    sourcePages: number[];
  }>;
  chapterSummaries: Array<{
    chapter: string;
    summary: string;
    pageNumbers: number[];
  }>;
  definitions: Array<{
    term: string;
    definition: string;
    pageNumber: number;
  }>;
  keyConcepts: Array<{
    name: string;
    explanation: string;
    formulaOrRule: string;
    pageNumber: number;
  }>;
  examples?: Array<{
    title: string;
    example: string;
    pageNumber: number;
  }>;
  comparisons?: Array<{
    title: string;
    itemA: string;
    itemB: string;
    differences: string[];
    pageNumber: number;
  }>;
  tables?: Array<{
    title: string;
    headers: string[];
    rows: string[][];
    pageNumber: number;
  }>;
  revisionNotes?: string[];
  examTopics: Array<{
    topic: string;
    rationale: string;
    priority: 'High' | 'Medium';
    pageNumbers: number[];
  }>;
  sourceReferences: Array<{
    documentId: string;
    pageNumber: number;
    excerpt: string;
  }>;
  verificationNotes?: string;
  version: number;
  updatedAt: string;
}

export interface QuizQuestionItem {
  id: string;
  quizId: string;
  questionIndex: number;
  questionType: 'mcq' | 'true_false' | 'fill_blank' | 'short_answer';
  difficulty: 'Easy' | 'Medium' | 'Hard';
  topic: string;
  questionText: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
  supportingQuote: string;
  pageNumbers: number[];
  sourceReferences: Array<{
    documentId: string;
    pageNumber: number;
    similarity?: number;
    excerpt: string;
  }>;
  verificationStatus: 'Pending' | 'Verified' | 'Needs Revision' | 'Unsupported' | 'Rejected';
  confidenceScore: number;
  revisionCount: number;
  excludedFromApproved: boolean;
}

export interface AccuracyReviewItem {
  id: string;
  question_id: string | null;
  review_target: 'notes' | 'question';
  status: string;
  confidence_score: number;
  is_factually_supported: number;
  is_ambiguous: number;
  is_duplicate: number;
  reviewer_feedback: string;
  retrievedEvidence: Array<{
    documentId: string;
    chunkId?: string;
    sectionTitle?: string;
    pageNumber: number;
    similarity: number;
    excerpt: string;
  }>;
  a2a_consulted: number;
  iteration: number;
  created_at: string;
}

export interface RevisionHistoryItem {
  id: string;
  question_id: string;
  iteration: number;
  previous_question: string;
  previous_answer: string;
  reviewer_feedback: string;
  revised_question: string;
  revised_answer: string;
  outcome_status: string;
  created_at: string;
}

export interface A2AInteractionItem {
  id: string;
  question_id: string | null;
  agent_card_url: string;
  agent_name: string;
  rpc_method: string;
  requestPayload: any;
  responsePayload: any;
  http_status: number;
  latency_ms: number;
  specialist_verdict: string;
  created_at: string;
}

export interface N8nExecutionItem {
  id: string;
  execution_id: string;
  mode: 'external_n8n' | 'local_webhook_runner';
  webhook_url: string;
  status: string;
  current_node: string;
  retry_count: number;
  events: Array<{
    timestamp: string;
    node: string;
    status: string;
    detail: string;
  }>;
  error_message?: string | null;
  started_at: string;
  completed_at?: string | null;
}

export interface TeacherApprovalItem {
  id: string;
  package_id: string;
  teacher_id: string;
  teacher_name: string;
  action: string;
  comments: string;
  created_at: string;
}

export interface PackageDetailResponse {
  package: StudyPackageSummary;
  notes: StudyNotesData | null;
  quiz: {
    id: string;
    title: string;
    difficulty: string;
    total_requested: number;
    total_verified: number;
    total_revised: number;
    total_unsupported: number;
  } | null;
  questions: QuizQuestionItem[];
  reviews: AccuracyReviewItem[];
  revisions: RevisionHistoryItem[];
  a2aInteractions: A2AInteractionItem[];
  workflowExecutions: N8nExecutionItem[];
  approvals: TeacherApprovalItem[];
}

export interface SystemStatus {
  geminiConfigured: boolean;
  geminiModel?: string;
  a2a: {
    online: boolean;
    cardUrl: string;
    latencyMs?: number;
    card?: any;
    error?: string;
  };
  n8n: {
    mode: string;
    externalWebhookConfigured: boolean;
    localFallbackAvailable?: boolean;
    statusLabel?: string;
  };
  rag: {
    embeddingModel: string;
    chromaConfigured: boolean;
    chromaOnline?: boolean;
    primaryStore: string;
  };
  database?: {
    path: string;
    engine: string;
  };
  port?: number;
}
