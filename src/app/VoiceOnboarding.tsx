import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, Mic, MicOff, Paperclip, PhoneOff, Send, Volume2 } from "lucide-react";
import { supabase } from "../lib/supabase";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

export interface BusinessProfile {
  discovery_finished?: boolean;
  business_name: string | null;
  description: string | null;
  industry: string | null;
  location: string | null;
  brands: string[];
  products_services: string[];
  target_customers: string[];
  customer_needs: string[];
  agent_name: string | null;
  agent_purpose: string | null;
  agent_responsibilities: string[];
  agent_personality: string | null;
  communication_tone: string | null;
  language: string | null;
  business_rules: string[];
  escalation_rules: string | null;
  human_handoff_conditions: string | null;
  resolved_optional_fields?: string[];
  provenance?: Record<string, { source?: string }>;
  agent_configuration?: Partial<AgentFields>;
  agent_configuration_provenance?: Record<string, { source?: string }>;
  unknowns: string[];
  unresolved_questions: string[];
  conflicts: Array<{ field: string; statement: string; quote: string; source: string }>;
}

export interface AgentFields {
  name: string;
  description: string;
  purpose: string;
  goals: string;
  personality?: string;
  tone: string;
  language: string;
  businessContext: string;
  systemInstructions?: string;
  allowedTopics?: string[];
  restrictedTopics?: string[];
  escalationRules?: string;
  humanHandoffConditions?: string;
  ttsProvider?: string;
  ttsModel?: string;
  voice?: string;
}

type TranscriptTurn = string | { role: "user" | "assistant"; content: string; sent_at?: string; mode?: InteractionMode };
type ConversationMessage = { role: "user" | "assistant" | "system"; content: string; sentAt?: string };
type UploadedDocument = { id: string; filename: string; processed: boolean };
export type InteractionMode = "chat" | "voice";

const MAX_DOCUMENT_SIZE_BYTES = 2 * 1024 * 1024;

interface VoiceOnboardingProps {
  active?: boolean;
  resumeSessionId?: string | null;
  onSessionStarted?: (sessionId: string) => void;
  onSessionFinished?: (sessionId: string) => void;
  onResumeUnavailable?: (sessionId: string, associatedAgentId?: string | null) => void | Promise<void>;
  onCreateAgent: (
    sessionId: string,
    fields: AgentFields,
    profile: BusinessProfile,
    associatedAgentId?: string | null,
    interactionMode?: InteractionMode,
  ) => Promise<{ id: string }>;
  onSyncAgent: (
    sessionId: string,
    fields: AgentFields,
    profile: BusinessProfile,
    associatedAgentId: string,
    interactionMode: InteractionMode,
  ) => Promise<void>;
}

interface ResearchJob {
  id: string;
  target: string;
  status: "pending" | "running" | "complete" | "failed";
  findings: Array<{ claim: string; sources: string[]; verification_status: string; uncertainty: string }>;
  missing_details: string[];
  error: string | null;
  retrieved_at: string | null;
}

interface RecognitionResult {
  readonly 0: { readonly transcript: string };
  readonly length: number;
}

interface RecognitionEvent extends Event {
  readonly results: ArrayLike<RecognitionResult>;
}

interface RecognitionErrorEvent extends Event {
  readonly error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type SpeechRecognitionWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

const greeting = "Hi! I'll help you create your AI agent. To get started, tell me what you'd like your agent to do. You can describe its main purpose in your own words.";

const emptyAgentFields: AgentFields = {
  name: "",
  description: "",
  purpose: "",
  goals: "",
  personality: "",
  tone: "",
  language: "",
  businessContext: "",
  systemInstructions: "",
  allowedTopics: [],
  restrictedTopics: [],
  escalationRules: "",
  humanHandoffConditions: "",
};

function getRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const speechWindow = window as SpeechRecognitionWindow;
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null;
}

export default function VoiceOnboarding({
  active = true,
  resumeSessionId = null,
  onSessionStarted,
  onSessionFinished,
  onResumeUnavailable,
  onCreateAgent,
  onSyncAgent,
}: VoiceOnboardingProps) {
  const [mode, setMode] = useState<"chat" | "voice">("voice");
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isEnded, setIsEnded] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [consented, setConsented] = useState(false);
  const [sessionId, setSessionId] = useState("");
  const [transcript, setTranscript] = useState("");
  const [textMessage, setTextMessage] = useState("");
  const [conversationMessages, setConversationMessages] = useState<ConversationMessage[]>([]);
  const [uploadedDocuments, setUploadedDocuments] = useState<UploadedDocument[]>([]);
  const [assistantReply, setAssistantReply] = useState("");
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [agentFields, setAgentFields] = useState<AgentFields>(emptyAgentFields);
  const [discoveryFinished, setDiscoveryFinished] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [configurationGenerated, setConfigurationGenerated] = useState(false);
  const [completionRecorded, setCompletionRecorded] = useState(false);
  const [agentProgress, setAgentProgress] = useState(0);
  const [research, setResearch] = useState<ResearchJob[]>([]);
  const [associatedAgentId, setAssociatedAgentId] = useState<string | null>(null);
  const [isCreatingAgent, setIsCreatingAgent] = useState(false);
  const [isUploadingDocument, setIsUploadingDocument] = useState(false);
  const [testInvitationContinued, setTestInvitationContinued] = useState(false);
  const [isStartingTest, setIsStartingTest] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState("");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const documentInputRef = useRef<HTMLInputElement | null>(null);
  const conversationRef = useRef<HTMLDivElement | null>(null);
  const conversationNearBottomRef = useRef(true);
  const researchPollInFlightRef = useRef(false);
  const resumeSessionInFlightRef = useRef<string | null>(null);
  const sessionIdRef = useRef("");
  const transcriptRef = useRef("");
  const turnInFlightRef = useRef(false);
  const retryTurnRef = useRef<{ text: string; sentAt: string; turnId: string } | null>(null);
  const [recoverableTurn, setRecoverableTurn] = useState<{ turnId: string; text: string; sentAt?: string; mode: InteractionMode; status: string } | null>(null);
  const sessionStartInFlightRef = useRef(false);
  const firstAssistantTimingRef = useRef<number | null>(null);
  const creationInFlightRef = useRef(false);
  const recognitionErrorRef = useRef(false);
  const endedRef = useRef(false);
  const activeRef = useRef(active);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const playbackGenerationRef = useRef(0);
  const modeRef = useRef<"chat" | "voice">("voice");
  const modeEpochRef = useRef(0);
  const profileRef = useRef<BusinessProfile | null>(null);
  const agentFieldsRef = useRef<AgentFields>(emptyAgentFields);
  const summarySaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const summaryEditEpochRef = useRef(0);
  const pendingSummarySavesRef = useRef(new Set<Promise<void>>());
  const dirtySummaryFieldsRef = useRef(new Set<keyof AgentFields>());
  const summaryFieldVersionsRef = useRef(new Map<keyof AgentFields, number>());
  const summarySaveSequenceRef = useRef(0);
  const Recognition = getRecognitionConstructor();
  const speechOutputAvailable = typeof window !== "undefined" && "speechSynthesis" in window;

  const stopVoicePlayback = useCallback(() => {
    playbackGenerationRef.current += 1;
    window.speechSynthesis?.cancel();
    utteranceRef.current = null;

    const audio = audioRef.current;
    audioRef.current = null;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }

    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setIsSpeaking(false);
  }, []);

  const switchMode = (nextMode: "chat" | "voice") => {
    if (modeRef.current === nextMode) return;
    modeRef.current = nextMode;
    modeEpochRef.current += 1;
    stopVoicePlayback();
    setMode(nextMode);
    setConversationMessages(current => [...current, {
      role: "system",
      content: nextMode === "chat" ? "Switched to chat mode" : "Switched to voice mode",
      sentAt: new Date().toISOString(),
    }]);
  };

  const speakWithBrowser = (text: string, generation: number) => {
    if (
      generation !== playbackGenerationRef.current
      || modeRef.current !== "voice"
      || endedRef.current
      || !activeRef.current
    ) return;
    if (!speechOutputAvailable || isEnded) {
      setVoiceMessage("Speech playback is unavailable in this browser.");
      return;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.onstart = () => {
      if (utteranceRef.current === utterance && generation === playbackGenerationRef.current) setIsSpeaking(true);
    };
    utterance.onend = () => {
      if (utteranceRef.current === utterance) {
        setIsSpeaking(false);
        utteranceRef.current = null;
      }
    };
    utterance.onerror = () => {
      if (utteranceRef.current === utterance) {
        setIsSpeaking(false);
        utteranceRef.current = null;
        if (generation === playbackGenerationRef.current && modeRef.current === "voice") {
          setVoiceMessage("The greeting could not be played. Use the replay control to try again.");
        }
      }
    };
    utteranceRef.current = utterance;
    window.speechSynthesis.speak(utterance);
  };

  const speakText = async (text: string) => {
    if (modeRef.current !== "voice" || endedRef.current || !activeRef.current) return;
    stopVoicePlayback();
    const generation = playbackGenerationRef.current;
    const fallback = () => speakWithBrowser(text, generation);

    try {
      const voiceConfiguration = agentFieldsRef.current;
      const audioBlob = await onboardingRequest("/speech", {
        method: "POST",
        body: JSON.stringify({
          text,
          ttsProvider: voiceConfiguration.ttsProvider,
          ttsModel: voiceConfiguration.ttsModel,
          voice: voiceConfiguration.voice,
        }),
      }, "blob") as Blob;
      if (
        generation !== playbackGenerationRef.current
        || modeRef.current !== "voice"
        || endedRef.current
        || !activeRef.current
      ) return;

      const audioUrl = URL.createObjectURL(audioBlob);
      const audio = new Audio(audioUrl);
      audioRef.current = audio;
      audioUrlRef.current = audioUrl;
      const releaseAudio = () => {
        if (audioRef.current !== audio) return false;
        audioRef.current = null;
        audioUrlRef.current = null;
        URL.revokeObjectURL(audioUrl);
        return true;
      };
      audio.onplay = () => {
        if (generation === playbackGenerationRef.current) setIsSpeaking(true);
      };
      audio.onended = () => {
        if (releaseAudio()) setIsSpeaking(false);
      };
      audio.onerror = () => {
        if (releaseAudio()) fallback();
      };
      try {
        await audio.play();
      } catch {
        if (releaseAudio()) fallback();
      }
    } catch {
      fallback();
    }
  };

  const replayAssistantReply = () => speakText(assistantReply || greeting);

  const setCurrentProfile = (nextProfile: BusinessProfile | null, progress?: unknown) => {
    profileRef.current = nextProfile;
    setProfile(nextProfile);
    if (typeof progress === "number" && Number.isFinite(progress) && progress >= 0 && progress <= 100) {
      setAgentProgress(progress);
    }
  };

  const setCurrentAgentFields = (nextFields: AgentFields) => {
    agentFieldsRef.current = nextFields;
    setAgentFields(nextFields);
  };

  const editSummaryField = (field: keyof AgentFields, text: string) => {
    summaryEditEpochRef.current += 1;
    const value = field === "allowedTopics" || field === "restrictedTopics"
      ? text.split("\n").map(item => item.trim()).filter(Boolean)
      : text;
    const nextFields = { ...agentFieldsRef.current, [field]: value } as AgentFields;
    agentFieldsRef.current = nextFields;
    summaryFieldVersionsRef.current.set(field, (summaryFieldVersionsRef.current.get(field) || 0) + 1);
    summarySaveSequenceRef.current += 1;
    dirtySummaryFieldsRef.current.add(field);
    setAgentFields(nextFields);
  };

  const updateSummaryField = async (field: keyof AgentFields, text: string) => {
    const value = field === "allowedTopics" || field === "restrictedTopics"
      ? text.split("\n").map(item => item.trim()).filter(Boolean)
      : text;
    const updatedFields = { ...agentFieldsRef.current, [field]: value } as AgentFields;
    agentFieldsRef.current = updatedFields;
    dirtySummaryFieldsRef.current.add(field);
    setAgentFields(updatedFields);
    if (!sessionId) return;

    const version = (summaryFieldVersionsRef.current.get(field) || 0) + 1;
    summaryFieldVersionsRef.current.set(field, version);
    const sequence = ++summarySaveSequenceRef.current;
    const save = summarySaveQueueRef.current.then(async () => {
      const data = await onboardingRequest(`/sessions/${sessionId}/profile`, {
        method: "PATCH",
        body: JSON.stringify({
          agent_fields: updatedFields,
          manual_agent_fields: [field],
        }),
      });
      if (sequence === summarySaveSequenceRef.current) {
        setCurrentProfile(data.profile, data.configuration_progress);
      }
      if (associatedAgentId && data.agent_fields) {
        await onSyncAgent(sessionId, data.agent_fields, data.profile, associatedAgentId, modeRef.current);
      }
      if (summaryFieldVersionsRef.current.get(field) === version) {
        dirtySummaryFieldsRef.current.delete(field);
      }
    }).catch(error => {
      setVoiceMessage(error instanceof Error ? error.message : "The summary edit could not be saved.");
    });
    summarySaveQueueRef.current = save;
    pendingSummarySavesRef.current.add(save);
    try {
      await save;
    } finally {
      pendingSummarySavesRef.current.delete(save);
    }
  };

  const flushSummarySaves = async () => {
    while (pendingSummarySavesRef.current.size) {
      await Promise.all([...pendingSummarySavesRef.current]);
    }
    if (!dirtySummaryFieldsRef.current.size) return;

    for (const field of [...dirtySummaryFieldsRef.current]) {
      const value = agentFieldsRef.current[field];
      void updateSummaryField(field, Array.isArray(value) ? value.join("\n") : value || "");
    }
    while (pendingSummarySavesRef.current.size) {
      await Promise.all([...pendingSummarySavesRef.current]);
    }
    if (dirtySummaryFieldsRef.current.size) {
      throw new Error("Some summary edits could not be saved. Retry the field save before continuing.");
    }
  };

  const summarySections: Array<{
    title: string;
    fields: Array<{ field: keyof AgentFields; label: string }>;
  }> = [
    {
      title: "Meet your assistant",
      fields: [
        { field: "name", label: "Assistant name" },
        { field: "description", label: "About your assistant" },
        { field: "purpose", label: "What your assistant is for" },
      ],
    },
    {
      title: "How it will help",
      fields: [
        { field: "goals", label: "What your assistant will help with" },
        { field: "allowedTopics", label: "What your assistant can help with" },
        { field: "restrictedTopics", label: "What your assistant should avoid" },
      ],
    },
    {
      title: "How it communicates",
      fields: [
        { field: "personality", label: "How your assistant behaves" },
        { field: "tone", label: "How your assistant speaks" },
        { field: "language", label: "Language it uses" },
      ],
    },
    {
      title: "When it needs help",
      fields: [
        { field: "escalationRules", label: "What happens when it needs help" },
        { field: "humanHandoffConditions", label: "When it should involve a person" },
      ],
    },
    {
      title: "Additional details",
      fields: [
        { field: "businessContext", label: "About your business or situation" },
        { field: "systemInstructions", label: "How your assistant should work" },
      ],
    },
  ];

  const testCurrentAgent = async () => {
    if (!sessionId || !profile || isStartingTest) return;

    setIsStartingTest(true);
    setVoiceMessage("");
    try {
      await createAgent();
    } catch (error) {
      setVoiceMessage(error instanceof Error ? error.message : "The draft could not be saved for review.");
    } finally {
      setIsStartingTest(false);
    }
  };

  const onboardingRequest = async (
    path: string,
    init: RequestInit = {},
    responseType: "json" | "blob" = "json",
  ) => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error("Your sign-in session has expired. Sign in again to continue.");

    const response = await fetch(`${API_BASE_URL}/api/v1/onboarding${path}`, {
      ...init,
      headers: {
        ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        Authorization: `Bearer ${session.access_token}`,
        ...(init.headers || {}),
      },
    });
    const data = responseType === "blob"
      ? await response.blob().catch(() => null)
      : await response.json().catch(() => null);
    if (!response.ok) {
      let detail = responseType === "json" ? data?.detail : undefined;
      if (responseType === "blob" && data instanceof Blob) {
        try {
          detail = JSON.parse(await data.text())?.detail;
        } catch {
          detail = undefined;
        }
      }
      throw new Error(detail || "Onboarding could not be saved.");
    }
    return data;
  };

  const beginOnboarding = async () => {
    if (sessionStartInFlightRef.current || sessionId) return;
    sessionStartInFlightRef.current = true;
    const startedAt = performance.now();
    setConsented(true);
    setIsStarting(true);
    setVoiceMessage("");
    setAgentProgress(0);
    requestAnimationFrame(() => {
      console.info("[ONBOARDING START TIMING] chat_shell_visible_ms", Math.round(performance.now() - startedAt));
    });
    try {
      const requestStartedAt = performance.now();
      const data = await onboardingRequest("/sessions", { method: "POST" });
      const sessionReceivedAt = performance.now();
      console.info("[ONBOARDING START TIMING] session_request_ms", Math.round(sessionReceivedAt - requestStartedAt));
      console.info("[ONBOARDING START TIMING] entry_to_session_ms", Math.round(sessionReceivedAt - startedAt));
      setSessionId(data.id);
      sessionIdRef.current = data.id;
      window.localStorage.setItem("activeOnboardingSessionId", data.id);
      onSessionStarted?.(data.id);
      setCurrentProfile(data.profile, data.configuration_progress);
      setCurrentAgentFields(data.agent_fields || emptyAgentFields);
      const firstReply = typeof data.assistant_reply === "string" && data.assistant_reply.trim()
        ? data.assistant_reply
        : greeting;
      firstAssistantTimingRef.current = sessionReceivedAt;
      setConversationMessages(current => [
        { role: "assistant", content: firstReply, sentAt: data.assistant_sent_at },
        ...current.filter(message => message.role === "system"),
      ]);
      setUploadedDocuments([]);
      setAssistantReply(firstReply);
      if (modeRef.current === "voice") speakText(firstReply);
      setCompletionRecorded(false);
      setDiscoveryFinished(false);
      setProfileReady(false);
      setConfigurationGenerated(false);
      setTranscript("");
      transcriptRef.current = "";
      setResearch([]);
      setAssociatedAgentId(null);
      setTestInvitationContinued(false);
      setConsented(true);
      setVoiceMessage("Onboarding is ready. Start speaking when you are.");
    } catch (error) {
      setVoiceMessage(error instanceof Error ? error.message : "Could not start onboarding.");
    } finally {
      sessionStartInFlightRef.current = false;
      setIsStarting(false);
    }
  };

  useEffect(() => {
    if (active && !resumeSessionId) void beginOnboarding();
  }, [active, resumeSessionId]);

  const resumeOnboarding = async (id: string) => {
    if (resumeSessionInFlightRef.current === id) return;
    resumeSessionInFlightRef.current = id;
    sessionIdRef.current = id;
    turnInFlightRef.current = false;
    setIsStarting(true);
    setVoiceMessage("");
    setSessionId("");
    setProfile(null);
    profileRef.current = null;
    setConversationMessages([]);
    setUploadedDocuments([]);
    setAssociatedAgentId(null);
    setConsented(false);
    setCompletionRecorded(false);
    setDiscoveryFinished(false);
    setProfileReady(false);
    setConfigurationGenerated(false);
    setIsProcessing(false);
    setTranscript("");
    transcriptRef.current = "";
    setAssistantReply("");
    setResearch([]);
    setTestInvitationContinued(false);
    endedRef.current = false;
    try {
      const data = await onboardingRequest(`/sessions/${id}`);
      if (sessionIdRef.current !== id) return;
      const associatedAgentId = typeof data.agent_id === "string" && data.agent_id.trim()
        ? data.agent_id
        : null;
      const discoveryFinished = Boolean(data.discovery_finished ?? data.profile?.discovery_finished);
      const completionRecorded = Boolean(data.completion_recorded ?? data.profile?.completion_recorded);
      if (completionRecorded && associatedAgentId) {
        if (window.localStorage.getItem("activeOnboardingSessionId") === id) {
          window.localStorage.removeItem("activeOnboardingSessionId");
        }
        sessionIdRef.current = "";
        setSessionId("");
        await onResumeUnavailable?.(id, associatedAgentId);
        return;
      }
      window.localStorage.setItem("activeOnboardingSessionId", id);
      onSessionStarted?.(id);
      const savedTranscript: TranscriptTurn[] = data.transcript || [];
      const savedMode = [...savedTranscript].reverse().find(
        (turn): turn is { role: "user"; content: string; mode: InteractionMode } =>
          typeof turn !== "string"
          && turn.role === "user"
          && (turn.mode === "chat" || turn.mode === "voice"),
      )?.mode;
      if (savedMode) {
        modeRef.current = savedMode;
        setMode(savedMode);
      }
      const savedMessages: ConversationMessage[] = savedTranscript.flatMap<ConversationMessage>(turn => {
        if (typeof turn === "string") return [{ role: "user", content: turn }];
        if ((turn.role === "user" || turn.role === "assistant") && typeof turn.content === "string") {
          return [{ role: turn.role, content: turn.content, sentAt: turn.sent_at }];
        }
        return [];
      });
      const latestAssistantReply = [...savedTranscript].reverse().find(
        (turn): turn is { role: "assistant"; content: string } =>
          typeof turn !== "string" && turn.role === "assistant",
      )?.content || data.assistant_reply || "";
      setSessionId(data.id);
      setCurrentProfile(data.profile, data.configuration_progress);
      setCurrentAgentFields(data.agent_fields || emptyAgentFields);
      setDiscoveryFinished(discoveryFinished);
      setProfileReady(Boolean(data.profile_ready));
      setConfigurationGenerated(Boolean(data.configuration_generated));
      setCompletionRecorded(completionRecorded);
      setTranscript("");
      transcriptRef.current = "";
      const recoverable = data.recoverable_turn;
      if (recoverable?.turn_id && recoverable?.text) {
        retryTurnRef.current = {
          text: recoverable.text,
          sentAt: recoverable.sent_at || new Date().toISOString(),
          turnId: recoverable.turn_id,
        };
        setRecoverableTurn({
          turnId: recoverable.turn_id,
          text: recoverable.text,
          sentAt: recoverable.sent_at,
          mode: recoverable.mode === "chat" ? "chat" : "voice",
          status: recoverable.processing_status || "failed_retryable",
        });
      } else {
        retryTurnRef.current = null;
        setRecoverableTurn(null);
      }
      setConversationMessages(current => [
        ...savedMessages,
        ...current.filter(message => message.role === "system"),
      ]);
      setUploadedDocuments(data.documents || []);
      setAssistantReply(latestAssistantReply);
      setResearch(data.research || []);
      setAssociatedAgentId(associatedAgentId);
      const discoveryReadyForReview = discoveryFinished && Boolean(data.profile_ready);
      endedRef.current = discoveryReadyForReview;
      setIsEnded(discoveryReadyForReview);
      setConsented(true);
      setVoiceMessage("Onboarding session resumed.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "This onboarding session could not be reopened.";
      if (message.toLowerCase().includes("onboarding session not found")) {
        if (window.localStorage.getItem("activeOnboardingSessionId") === id) {
          window.localStorage.removeItem("activeOnboardingSessionId");
        }
        sessionIdRef.current = "";
        setSessionId("");
        await onResumeUnavailable?.(id, null);
        return;
      }
      setVoiceMessage(message);
    } finally {
      if (resumeSessionInFlightRef.current === id) {
        resumeSessionInFlightRef.current = null;
        setIsStarting(false);
      }
    }
  };

  useEffect(() => {
    if (
      active
      && resumeSessionId
      && resumeSessionId !== sessionId
      && resumeSessionInFlightRef.current !== resumeSessionId
    ) {
      void resumeOnboarding(resumeSessionId);
    }
  }, [active, resumeSessionId, sessionId]);

  const createAgent = async (latestProfile: BusinessProfile | null = profile) => {
    const activeSessionId = sessionIdRef.current;
    if (!activeSessionId || (!latestProfile && !profileRef.current) || creationInFlightRef.current) return;
    creationInFlightRef.current = true;
    setIsCreatingAgent(true);
    setVoiceMessage("");
    try {
      await flushSummarySaves();
      const fields = await onboardingRequest(`/sessions/${activeSessionId}/agent-fields`, { method: "POST" });
      if (sessionIdRef.current !== activeSessionId) return;
      const refreshedSession = await onboardingRequest(`/sessions/${activeSessionId}`);
      if (sessionIdRef.current !== activeSessionId) return;
      setCurrentProfile(refreshedSession.profile, refreshedSession.configuration_progress);
      const currentAgentId = refreshedSession.agent_id || associatedAgentId;
      setAssociatedAgentId(currentAgentId);
      setCurrentAgentFields(fields);
      setConfigurationGenerated(Boolean(refreshedSession.configuration_generated));
      setCompletionRecorded(Boolean(refreshedSession.completion_recorded));
      const currentProfile = refreshedSession.profile || profileRef.current || latestProfile;
      const agent = await onCreateAgent(activeSessionId, fields, currentProfile, currentAgentId, modeRef.current);
      if (sessionIdRef.current !== activeSessionId) return;
      setAssociatedAgentId(agent.id);
      window.localStorage.removeItem("activeOnboardingSessionId");
      onSessionFinished?.(activeSessionId);
    } catch (error) {
      setVoiceMessage(error instanceof Error ? error.message : "The reviewed profile could not be saved.");
    } finally {
      creationInFlightRef.current = false;
      setIsCreatingAgent(false);
    }
  };

  const submitTurn = async (text: string) => {
    const normalizedText = text.trim();
    const submittedSessionId = sessionIdRef.current;
    if (!submittedSessionId || endedRef.current || !normalizedText || turnInFlightRef.current) return;
    const submittedMode = modeRef.current;
    const submittedModeEpoch = modeEpochRef.current;
    const retrying = retryTurnRef.current?.text === normalizedText;
    const sentAt = retrying ? retryTurnRef.current!.sentAt : new Date().toISOString();
    const turnId = retrying ? retryTurnRef.current!.turnId : `turn-${crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)}`;
    retryTurnRef.current = { text: normalizedText, sentAt, turnId };
    turnInFlightRef.current = true;
    if (!retrying) {
      setConversationMessages(current => [...current, { role: "user", content: normalizedText, sentAt }]);
    }
    setTranscript("");
    transcriptRef.current = "";
    setTextMessage("");
    setAssistantReply("");
    setIsProcessing(true);
    try {
      const editEpochAtSubmit = summaryEditEpochRef.current;
      const data = await onboardingRequest(`/sessions/${submittedSessionId}/turns`, {
        method: "POST",
        body: JSON.stringify({ text: normalizedText, sent_at: sentAt, turn_id: turnId, mode: submittedMode }),
      });
      if (sessionIdRef.current !== submittedSessionId) return;
      if (summaryEditEpochRef.current !== editEpochAtSubmit) return;
      setCurrentProfile(data.profile, data.configuration_progress);
      setCurrentAgentFields(data.agent_fields || emptyAgentFields);
      const discoveryComplete = Boolean(data.discovery_finished ?? data.profile?.discovery_finished);
      setDiscoveryFinished(discoveryComplete);
      setProfileReady(Boolean(data.profile_ready));
      setConfigurationGenerated(Boolean(data.configuration_generated));
      setCompletionRecorded(Boolean(data.completion_recorded));
      setResearch(data.research || []);
      if (associatedAgentId && data.agent_fields) {
        try {
          await onSyncAgent(sessionId, data.agent_fields, data.profile, associatedAgentId, modeRef.current);
        } catch {
          setVoiceMessage("Your conversation was saved, but the existing draft could not be refreshed.");
        }
        if (sessionIdRef.current !== submittedSessionId) return;
      }
      const assistantMessage = typeof data.assistant_reply === "string" ? data.assistant_reply.trim() : "";
      if (assistantMessage) {
        setConversationMessages(current => [...current, {
          role: "assistant",
          content: assistantMessage,
          sentAt: data.assistant_sent_at,
        }]);
      }
      if (typeof data.assistant_reply === "string" && data.assistant_reply.trim()) {
        setAssistantReply(data.assistant_reply);
        if (
          submittedMode === "voice"
          && modeRef.current === "voice"
          && modeEpochRef.current === submittedModeEpoch
          && !endedRef.current
          && activeRef.current
        ) {
          speakText(data.assistant_reply);
        }
      } else {
        setVoiceMessage("Your answer was saved, but no reply was returned. You can continue or resume this session later.");
      }
      retryTurnRef.current = null;
      setRecoverableTurn(null);
      if (discoveryComplete && data.profile_ready) {
        void createAgent(data.profile);
      } else if (data.configuration_error) {
        setVoiceMessage(data.configuration_error);
      }
    } catch (error) {
      if (sessionIdRef.current === submittedSessionId) {
        setTextMessage(normalizedText);
        setRecoverableTurn({ turnId, text: normalizedText, sentAt, mode: submittedMode, status: "failed_retryable" });
        setVoiceMessage(error instanceof Error ? error.message : "This turn could not be processed.");
      }
    } finally {
      if (sessionIdRef.current === submittedSessionId) {
        turnInFlightRef.current = false;
        setIsProcessing(false);
      }
    }
  };

  const submitTextMessage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitTurn(textMessage);
  };

  const uploadDocuments = async (files: FileList | null) => {
    if (!sessionId || !files?.length) return;
    setIsUploadingDocument(true);
    for (const file of Array.from(files)) {
      const extension = file.name.toLowerCase().split(".").pop();
      if (!["pdf", "doc", "docx"].includes(extension || "")) {
        setVoiceMessage("Attach a PDF, DOC, or DOCX file.");
        continue;
      }
      if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
        setVoiceMessage("Each document must be 2 MB or smaller.");
        continue;
      }
      const formData = new FormData();
      formData.append("file", file);
      try {
        const data = await onboardingRequest(`/sessions/${sessionId}/documents`, {
          method: "POST",
          body: formData,
        });
        setUploadedDocuments(current => [...current, {
          id: data.id,
          filename: data.filename,
          processed: Boolean(data.processed),
        }]);
        setVoiceMessage(data.processed
          ? `${file.name} is available as reference for this onboarding session only; it is not connected as agent knowledge.`
          : `${file.name} is stored for this session; its text could not be extracted.`);
      } catch (error) {
        setVoiceMessage(error instanceof Error ? error.message : "The document could not be uploaded.");
      }
    }
    setIsUploadingDocument(false);
    if (documentInputRef.current) documentInputRef.current.value = "";
  };

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      stopVoicePlayback();
    };
  }, [stopVoicePlayback]);

  useEffect(() => {
    activeRef.current = active;
    if (active) {
      if (endedRef.current) {
        endedRef.current = false;
        setIsEnded(false);
        setVoiceMessage("Onboarding session resumed.");
      }
      return;
    }
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    transcriptRef.current = "";
    setTranscript("");
    setIsListening(false);
    stopVoicePlayback();
  }, [active, stopVoicePlayback]);

  useEffect(() => {
    const conversation = conversationRef.current;
    if (conversation && conversationNearBottomRef.current) {
      conversation.scrollTop = conversation.scrollHeight;
    }
  }, [conversationMessages, transcript, isProcessing]);

  useEffect(() => {
    if (firstAssistantTimingRef.current === null || !conversationMessages.some(message => message.role === "assistant")) return;
    console.info(
      "[ONBOARDING START TIMING] session_to_first_assistant_render_ms",
      Math.round(performance.now() - firstAssistantTimingRef.current),
    );
    firstAssistantTimingRef.current = null;
  }, [conversationMessages]);

  useEffect(() => {
    if (!sessionId || !research.some(job => job.status === "pending" || job.status === "running")) return;
    let active = true;
    const refresh = async () => {
      if (researchPollInFlightRef.current) return;
      researchPollInFlightRef.current = true;
      try {
        const data = await onboardingRequest(`/sessions/${sessionId}`);
        if (active) {
          if (!pendingSummarySavesRef.current.size) {
            setCurrentProfile(data.profile, data.configuration_progress);
          }
          setDiscoveryFinished(Boolean(data.discovery_finished ?? data.profile?.discovery_finished));
          setProfileReady(Boolean(data.profile_ready));
          setConfigurationGenerated(Boolean(data.configuration_generated));
          setCompletionRecorded(Boolean(data.completion_recorded));
          setResearch(data.research || []);
          setAssociatedAgentId(data.agent_id || null);
        }
      } catch {
        // Research status refreshes must not interrupt the voice session.
      } finally {
        researchPollInFlightRef.current = false;
      }
    };
    const timer = window.setInterval(refresh, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [sessionId, research]);

  const startListening = () => {
    if (!Recognition || isEnded || !consented || !sessionId) return;

    const recognition = new Recognition();
    transcriptRef.current = "";
    setTranscript("");
    recognitionErrorRef.current = false;
    setVoiceMessage("");
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || "en-US";
    recognition.onstart = () => setIsListening(true);
    recognition.onresult = event => {
      const spokenText = Array.from(event.results)
        .map(result => result[0].transcript)
        .join(" ")
        .trim();
      transcriptRef.current = spokenText;
      setTranscript(spokenText);
    };
    recognition.onerror = event => {
      recognitionErrorRef.current = true;
      setIsListening(false);
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        setVoiceMessage("Microphone permission was denied. Allow microphone access in your browser and retry.");
      } else if (event.error === "audio-capture") {
        setVoiceMessage("No microphone is available. Connect a microphone and retry.");
      } else if (event.error === "no-speech") {
        setVoiceMessage("No speech was detected. Try speaking again.");
      } else if (event.error !== "aborted") {
        setVoiceMessage("Speech recognition failed. Check your connection and microphone, then retry.");
      }
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setIsListening(false);
      if (endedRef.current || !activeRef.current) return;
      if (transcriptRef.current) {
        setTranscript(transcriptRef.current);
        setVoiceMessage("Working on your answer...");
        const turn = transcriptRef.current;
        void submitTurn(turn);
      } else if (!recognitionErrorRef.current) {
        setVoiceMessage("No speech was captured. Try again when you're ready.");
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setVoiceMessage("Could not start speech recognition. Check microphone access and retry.");
    }
  };

  const endSession = () => {
    endedRef.current = true;
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    stopVoicePlayback();
    setIsListening(false);
    setIsEnded(true);
    setVoiceMessage("Session ended. Your saved onboarding profile remains available.");
  };

  const resumeConversation = () => {
    endedRef.current = false;
    setIsEnded(false);
    setVoiceMessage("Conversation resumed. Continue when you are ready.");
  };

  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-background px-0 py-0 text-foreground sm:px-5 sm:py-5 xl:h-full xl:min-h-0 xl:overflow-hidden" style={{ fontFamily: "DM Sans, sans-serif" }}>
      <div className="mx-auto grid w-full min-w-0 max-w-[90rem] grid-cols-1 items-start gap-4 px-3 py-3 sm:px-5 sm:py-5 xl:h-full xl:min-h-0 xl:grid-rows-[minmax(0,1fr)] xl:items-stretch xl:overflow-hidden xl:grid-cols-[minmax(13rem,1fr)_minmax(0,46rem)_minmax(13rem,1fr)]">
        {consented && (
          <aside className="order-2 min-w-0 space-y-3 xl:order-1 xl:min-h-0" aria-label="Agent creation progress">
            <section className="min-w-0 rounded-lg border border-[#42617d] bg-[#17283b] p-4 shadow-[0_10px_28px_rgba(0,0,0,0.3)] sm:p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="min-w-0 text-sm font-semibold text-[#f1f5f9]">Information collected</h2>
                <span className="shrink-0 text-sm font-semibold text-[#a5d8ff]">{agentProgress}%</span>
              </div>
              <div
                className="mt-3 h-2 overflow-hidden rounded-full bg-[#344a61]"
                role="progressbar"
                aria-label="Profile information collected"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={agentProgress}
              >
                <div className="h-full rounded-full bg-[#38bdf8] transition-[width] duration-300" style={{ width: `${agentProgress}%` }} />
              </div>
              <p className="mt-2 text-xs leading-5 text-[#c5d3e2]">
                {!profile?.agent_purpose || !profile.agent_responsibilities.length
                  ? "Tell us what your assistant should help with and what it should do. Other details are optional."
                  : profile.conflicts.length > 0 || profile.unresolved_questions.length
                    ? "A few details need to be cleared up before your profile is ready to review."
                    : completionRecorded
                      ? "Your agent configuration is ready for review. It has not been tested or published."
                      : profileReady
                        ? "Your profile is ready. Preparing the agent configuration for review."
                      : discoveryFinished
                        ? "Discovery is complete, but required details still need clarification before review."
                        : "Keep sharing what matters. You can skip questions that do not apply."}
              </p>
            </section>

            <section className="min-w-0 rounded-lg border border-[#52617a] bg-[#202b3d] p-4 shadow-[0_10px_28px_rgba(0,0,0,0.3)] sm:p-5" aria-live="polite">
              {profileReady ? (
                <>
                  <h3 className="break-words text-sm font-semibold leading-5 text-[#f1f5f9]">
                    Your profile is ready to review.
                  </h3>
                  <p className="mt-1 text-xs leading-5 text-[#c5d3e2]">Review and save a draft first. Testing and publishing happen afterward; publishing does not connect a phone.</p>
                  {testInvitationContinued && (
                    <p className="mt-2 text-xs leading-5 text-[#c5d3e2]">This invitation will stay here while you continue refining the configuration.</p>
                  )}
                  <div className="mt-3 flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => void createAgent()}
                      disabled={!sessionId || isCreatingAgent}
                      className="break-words rounded-md bg-[#2563a6] px-3 py-2 text-left text-xs font-semibold text-white shadow-sm hover:bg-[#1d4f87] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isCreatingAgent
                        ? configurationGenerated ? "Saving draft..." : "Generating agent info..."
                        : "Review profile and choose a voice"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void testCurrentAgent()}
                      disabled={!sessionId || isStartingTest || isCreatingAgent}
                      className="break-words rounded-md border border-[#71839a] bg-[#29364a] px-3 py-2 text-left text-xs font-medium text-[#f1f5f9] hover:bg-[#34445b] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isStartingTest
                        ? configurationGenerated ? "Saving draft and opening Agent Review..." : "Generating agent info..."
                        : "Save draft and open Agent Review"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setTestInvitationContinued(true)}
                      className="break-words rounded-md border border-[#71839a] bg-[#29364a] px-3 py-2 text-left text-xs font-medium text-[#f1f5f9] hover:bg-[#34445b]"
                    >
                      Continue conversation
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <h3 className="break-words text-sm font-semibold leading-5 text-[#f1f5f9]">Keep describing your assistant</h3>
                  <p className="mt-1 text-xs leading-5 text-[#c5d3e2]">When the profile is ready, you can review it, save a draft, and choose how to test it.</p>
                </>
              )}
            </section>
          </aside>
        )}

        <section className="order-1 mx-auto flex h-[calc(100dvh-9rem)] min-h-[18rem] w-full min-w-0 max-w-3xl flex-col overflow-hidden bg-card shadow-sm sm:rounded-xl sm:border sm:border-border xl:order-2 xl:h-full xl:min-h-0">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#1e3a8a] bg-[#172554] px-4 py-3 text-white sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <img src="/favicon.svg" alt="VoxAgent" className="h-11 w-11 shrink-0 rounded-full bg-white object-contain" />
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold text-white sm:text-lg" style={{ fontFamily: "Outfit, sans-serif" }}>
                VoxAgent
              </h1>
              <p className="text-xs text-blue-100/80">{isStarting ? "Starting your conversation" : sessionId ? "Tell us what you want your assistant to do" : "Create an assistant for your needs"}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <div className="relative grid h-9 grid-cols-2 rounded-full bg-[#1e3a8a] p-1 text-xs" role="group" aria-label="Conversation mode">
              <span className={`absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-full bg-[#1d4ed8] shadow-sm transition-transform duration-200 ${mode === "voice" ? "translate-x-full" : "translate-x-0"}`} aria-hidden="true" />
              <button
                type="button"
                onClick={() => switchMode("chat")}
                aria-pressed={mode === "chat"}
                className={`relative z-10 min-w-[4.25rem] rounded-full px-3 font-medium transition-colors ${mode === "chat" ? "text-white" : "text-blue-100"}`}
              >
                Chat
              </button>
              <button
                type="button"
                onClick={() => switchMode("voice")}
                aria-pressed={mode === "voice"}
                className={`relative z-10 min-w-[4.25rem] rounded-full px-3 font-medium transition-colors ${mode === "voice" ? "text-white" : "text-blue-100"}`}
              >
                Voice
              </button>
            </div>
            <div className="flex items-center gap-2 text-xs text-blue-100" role="status">
              {isStarting || isProcessing ? <span className="h-2 w-2 animate-pulse rounded-full bg-chart-5" /> : <span className={`h-2 w-2 rounded-full ${sessionId && !isEnded ? "bg-blue-300" : "bg-blue-100/50"}`} />}
              <span className="hidden text-[11px] sm:inline sm:text-xs">{isStarting ? "Starting" : isProcessing ? "Working" : isListening ? "Listening" : isSpeaking ? "Speaking" : isEnded ? "Ended" : sessionId ? "Not listening" : "Not connected"}</span>
            </div>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col">
          {consented && (
            <div
              ref={conversationRef}
              onScroll={event => {
                const conversation = event.currentTarget;
                conversationNearBottomRef.current = conversation.scrollHeight
                  - conversation.scrollTop
                  - conversation.clientHeight <= 80;
              }}
              className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain bg-[#efeae2] px-3 py-5 sm:px-7 sm:py-7"
              aria-live="polite"
              aria-label="Conversation"
            >
              {conversationMessages.map((message, index) => (
                message.role === "system" ? (
                  <div key={`${index}-${message.role}`} className="flex justify-center py-1" role="status">
                    <p className="rounded-full bg-[#d6d3d1]/90 px-3 py-1 text-xs text-[#475569] shadow-sm">{message.content}</p>
                  </div>
                ) : (
                  <div key={`${index}-${message.role}`} className={`flex items-start gap-2 ${message.role === "user" ? "justify-end" : "justify-start"}`}>
                    {message.role === "assistant" && <img src="/favicon.svg" alt="" className="mt-1 h-7 w-7 shrink-0 rounded-full bg-[#dbeafe] object-contain" />}
                    <div
                      className={`w-fit max-w-[88%] rounded-xl border px-3.5 py-2.5 shadow-sm sm:max-w-[75%] sm:px-4 ${message.role === "user"
                        ? "rounded-tr-sm border-[#bfdbfe] bg-[#dbeafe] text-[#172554]"
                        : "rounded-tl-sm border-white bg-white text-[#172554]"}`}
                    >
                      <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm leading-6">{message.content}</p>
                      <p className="mt-1 text-right text-[10px] text-slate-600">
                        {[message.role === "assistant" ? "VoxAgent" : "", message.sentAt
                          ? new Date(message.sentAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })
                          : ""].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                  </div>
                )
              ))}

              {!sessionId && isStarting && (
                <div className="flex items-start gap-2" role="status" aria-live="polite">
                  <img src="/favicon.svg" alt="" className="mt-1 h-7 w-7 shrink-0 rounded-full bg-[#dbeafe] object-contain" />
                  <div className="w-fit rounded-xl rounded-tl-sm border border-white bg-white px-3.5 py-2.5 text-sm text-[#334e68] shadow-sm">
                    Starting your secure onboarding session...
                  </div>
                </div>
              )}

              {recoverableTurn && sessionId && !isProcessing && (
                <div className="ml-auto flex w-fit max-w-[88%] flex-wrap items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-950 sm:max-w-[75%]" role="alert">
                  <p className="min-w-0 flex-1">Your answer was preserved but has not completed.</p>
                  <button
                    type="button"
                    onClick={() => void submitTurn(recoverableTurn.text)}
                    className="rounded-md bg-[#0369a1] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#075985]"
                  >
                    Retry answer
                  </button>
                </div>
              )}

              {!sessionId && !isStarting && voiceMessage && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#fecaca] bg-[#fff1f2] p-3" role="alert">
                  <p className="min-w-0 flex-1 text-sm text-[#9f1239]">{voiceMessage}</p>
                  <button
                    type="button"
                    onClick={() => void beginOnboarding()}
                    disabled={isStarting}
                    className="rounded-md bg-[#0369a1] px-3 py-2 text-sm font-medium text-white hover:bg-[#075985] disabled:opacity-50"
                  >
                    Retry
                  </button>
                </div>
              )}

              {transcript && (
                <div className="ml-auto w-fit max-w-[88%] rounded-xl rounded-tr-sm border border-[#bfdbfe] bg-[#dbeafe] px-3.5 py-2.5 opacity-80 shadow-sm sm:max-w-[75%] sm:px-4">
                  <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm leading-6 text-[#172554]">{transcript}</p>
                  <p className="mt-1 text-right text-[10px] text-slate-600">Listening</p>
                </div>
              )}

              {isProcessing && (
                <div className="mr-auto w-fit rounded-xl rounded-tl-sm border border-white bg-white px-4 py-3 text-xs text-slate-600 shadow-sm" role="status">
                  Working on your answer...
                </div>
              )}
            </div>
          )}

          {consented && (
            <div className="shrink-0 border-t border-[#d6d3d1] bg-[#f8fafc] px-3 py-3 sm:px-5">
              <form onSubmit={submitTextMessage} className="flex items-end gap-1.5 sm:gap-2">
                <div className="flex min-h-12 min-w-0 flex-1 items-end gap-1 rounded-3xl bg-white px-2 shadow-sm ring-1 ring-[#cbd5e1] sm:px-3">
                <input
                  ref={documentInputRef}
                  type="file"
                  accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  multiple
                  className="hidden"
                  onChange={event => void uploadDocuments(event.currentTarget.files)}
                />
                <button
                  type="button"
                  onClick={() => documentInputRef.current?.click()}
                  disabled={!sessionId || isEnded || isProcessing || isUploadingDocument}
                  aria-label="Attach PDF or Word document"
                  title="Attach PDF or Word document"
                  className="mb-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#64748b] hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Paperclip className="h-5 w-5" aria-hidden="true" />
                </button>
                <textarea
                  rows={1}
                  value={textMessage}
                  onChange={event => setTextMessage(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                  disabled={!sessionId || isEnded || isProcessing || isListening}
                  placeholder="Type a message"
                  aria-label="Type a message"
                  className="max-h-32 min-h-12 min-w-0 flex-1 resize-none bg-transparent px-2 py-3 text-sm leading-5 text-[#172554] outline-none placeholder:text-[#64748b] disabled:cursor-not-allowed disabled:opacity-50"
                />
                </div>
                <button
                  type="button"
                  onClick={isListening ? () => recognitionRef.current?.stop() : startListening}
                  disabled={!Recognition || isEnded || !sessionId || isProcessing}
                  aria-label={isListening ? "Stop listening" : "Start speaking"}
                  title={isListening ? "Stop listening" : "Start speaking"}
                  className={`mb-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${isListening ? "bg-[#fee2e2] text-[#b91c1c]" : "bg-white text-[#1d4ed8] hover:bg-[#eff6ff]"}`}
                >
                  {isListening ? <MicOff className="h-5 w-5" aria-hidden="true" /> : <Mic className="h-5 w-5" aria-hidden="true" />}
                </button>
                <button
                  type="submit"
                  disabled={!sessionId || isEnded || isProcessing || !textMessage.trim()}
                  aria-label="Send message"
                  title="Send message"
                  className="mb-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#1d4ed8] text-white transition-colors hover:bg-[#1e40af] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
              <p className="mt-2 px-2 text-xs leading-5 text-[#64748b]" role="status" aria-live="polite">
                {isListening
                  ? "Listening now. Select the microphone again when you are done."
                  : isProcessing
                    ? "Working on your answer..."
                    : isSpeaking
                      ? "Speaking your answer..."
                      : "Select the microphone before speaking, or type your answer below."}
              </p>
              <p className="mt-1 px-2 text-xs leading-5 text-[#64748b]">
                PDF and DOCX text can be used as reference during onboarding only. DOC files may be uploaded, but their text cannot be read. Documents do not become permanent assistant knowledge.
              </p>
              {uploadedDocuments.length > 0 && (
                <p className="mt-2 truncate px-2 text-xs text-[#64748b]" title={uploadedDocuments.map(document => document.filename).join(", ")}>
                  {uploadedDocuments.map(document => document.filename).join(" · ")}
                </p>
              )}
            </div>
          )}

            {consented && (
              <>
                {profile && profileReady && (
                  <div className="mx-3 mb-4 shrink-0 rounded-lg border border-[#93c5fd] bg-[#dbeeff] px-4 py-3 sm:mx-5">
                    <button
                      type="button"
                      onClick={() => void createAgent()}
                      disabled={isCreatingAgent || !sessionId}
                      className="rounded-md bg-[#0284c7] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0369a1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0284c7] focus-visible:ring-offset-2 focus-visible:ring-offset-[#dbeeff] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isCreatingAgent
                        ? configurationGenerated ? "Saving draft..." : "Generating agent info..."
                        : "Review profile and choose a voice"}
                    </button>
                  </div>
                )}

              </>
            )}

            <div className="shrink-0 flex flex-col items-center gap-3 border-t border-[#d6d3d1] bg-[#f8fafc] px-4 py-4">
              <p aria-live="polite" className={`min-h-5 text-center text-sm ${voiceMessage && /failed|unavailable|could not|denied|error|expired/i.test(voiceMessage) ? "text-[#b91c1c]" : "text-[#475569]"}`}>
                {voiceMessage || (!Recognition
                  ? "Speech recognition is not supported here. You can type instead."
                  : !consented
                    ? "Ready to begin."
                    : isStarting
                      ? "Preparing your secure onboarding session..."
                      : !sessionId
                        ? "Onboarding could not start. Retry to continue."
                    : "Speak naturally; your agent profile updates as you share details.")}
              </p>
              {consented && mode === "voice" && (
                <div className="flex flex-wrap items-center justify-center gap-3">
                  {isEnded && !profileReady && (
                    <button
                      type="button"
                      onClick={resumeConversation}
                      className="flex h-10 items-center rounded-full border border-[#bfdbfe] bg-white px-4 text-sm font-medium text-[#1d4ed8] transition-colors hover:bg-[#eff6ff]"
                    >
                      Resume conversation
                    </button>
                  )}
                  {isEnded && profileReady && (
                    <button
                      type="button"
                      onClick={() => void createAgent()}
                      disabled={isCreatingAgent}
                      className="flex h-10 items-center rounded-full bg-[#1d4ed8] px-4 text-sm font-medium text-white transition-colors hover:bg-[#1e40af] disabled:opacity-50"
                    >
                      {isCreatingAgent ? "Saving draft..." : "Retry review and voice selection"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={replayAssistantReply}
                    disabled={!assistantReply || !consented || !speechOutputAvailable || isEnded || isStarting}
                    aria-label={assistantReply ? "Replay assistant reply" : "Play greeting aloud"}
                    title={assistantReply ? "Replay assistant reply" : "Play greeting aloud"}
                    className="flex h-10 w-10 items-center justify-center rounded-full border border-[#cbd5e1] bg-white text-[#1e3a8a] transition-colors hover:bg-[#eff6ff] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Volume2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={endSession}
                    disabled={isEnded || !sessionId || isStarting}
                    className="flex h-10 items-center gap-2 rounded-full border border-[#fecaca] bg-[#fef2f2] px-4 text-sm font-medium text-[#b91c1c] transition-colors hover:bg-[#fee2e2] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <PhoneOff className="h-4 w-4" aria-hidden="true" />
                    End Session
                  </button>
                </div>
              )}
            </div>
        </div>
        </section>

        {consented && (
          <aside className="order-3 min-w-0 xl:order-3 xl:min-h-0" aria-label="Digital employee badge">
            {(() => {
              const tone = (agentFields.tone || profile?.communication_tone || "").trim();
              const name = agentFields.name?.trim() || "";
              const role = agentFields.purpose?.trim() || profile?.agent_purpose?.trim() || "";
              const responsibilities = agentFields.goals?.trim()
                ? agentFields.goals.split("\n").map(item => item.trim()).filter(Boolean)
                : (profile?.agent_responsibilities || []).filter(Boolean);
              const superpowers = [...new Set([
                ...responsibilities,
                ...(agentFields.allowedTopics || []).map(item => item.trim()).filter(Boolean),
              ])];
              const restrictions = (agentFields.restrictedTopics || []).filter(Boolean);
              const rules = profile?.business_rules || [];
              const escalation = agentFields.escalationRules?.trim()
                || agentFields.humanHandoffConditions?.trim()
                || profile?.escalation_rules?.trim()
                || profile?.human_handoff_conditions?.trim()
                || "";
              const toneColor = /warm|friendly|playful/i.test(tone)
                ? "#f59e0b"
                : /calm|patient|gentle/i.test(tone)
                  ? "#14b8a6"
                  : /professional|formal|direct/i.test(tone)
                    ? "#3b82f6"
                    : "#7c9a92";
              const intro = [
                name ? `Hi, I'm ${name}.` : "",
                tone ? `I speak in a ${tone.toLowerCase()} tone.` : "",
                role ? `My main role is ${role.charAt(0).toLowerCase() + role.slice(1).replace(/[.]+$/, "")}.` : "",
                escalation ? escalation.replace(/^/, "I ") : "",
              ].filter(Boolean).join(" ");
              const ringOffset = 100 - Math.min(100, Math.max(0, agentProgress));

              return (
                <section className="overflow-hidden rounded-lg border border-[#d7dedb] bg-[#f8faf9] shadow-[0_18px_45px_rgba(30,50,45,0.16)]">
                  <div className="border-b border-[#e2e8e5] p-4 sm:p-5">
                    <div className="flex items-start gap-3">
                      <div
                        className={`relative flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-4 border-white shadow-md ${isSpeaking ? "animate-pulse" : ""}`}
                        style={{ background: `radial-gradient(circle at 35% 30%, #fff 0 8%, ${toneColor} 36%, #26433b 100%)` }}
                        aria-label="Agent voice avatar"
                      >
                        {isSpeaking && [0, 1, 2, 3].map(index => (
                          <span
                            key={index}
                            className="absolute h-1.5 w-1.5 rounded-full bg-white"
                            style={{ transform: `rotate(${index * 90}deg) translateY(-20px)` }}
                          />
                        ))}
                      </div>
                      <div className="min-w-0 flex-1">
                        <input
                          value={name}
                          placeholder="Agent name"
                          disabled={isProcessing || isStarting || isCreatingAgent}
                          onChange={event => editSummaryField("name", event.target.value)}
                          onBlur={event => void updateSummaryField("name", event.target.value)}
                          className="w-full border-0 border-b border-transparent bg-transparent text-lg font-semibold text-[#18312b] outline-none placeholder:text-[#8a9b96] focus:border-[#9cb4ad]"
                          aria-label="Agent name"
                        />
                        <input
                          value={role}
                          placeholder="Role or title"
                          disabled={isProcessing || isStarting || isCreatingAgent}
                          onChange={event => editSummaryField("purpose", event.target.value)}
                          onBlur={event => void updateSummaryField("purpose", event.target.value)}
                          className="mt-1 w-full border-0 border-b border-transparent bg-transparent text-sm text-[#657771] outline-none placeholder:text-[#9aaaa5] focus:border-[#9cb4ad]"
                          aria-label="Agent role"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => void speakText(intro || "Hi, I'm your digital employee.")}
                        disabled={!intro || isStarting || isEnded}
                        className="flex h-10 shrink-0 items-center gap-2 rounded-full border border-[#cad7d2] bg-white px-3 text-xs font-semibold text-[#31584e] shadow-sm hover:bg-[#eff5f2] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Volume2 className="h-4 w-4" aria-hidden="true" />
                        <span className="hidden sm:inline">Hear voice</span>
                        <span className="flex h-4 items-end gap-0.5" aria-hidden="true">
                          {[3, 7, 11, 6].map((height, index) => (
                            <span
                              key={index}
                              className={`w-0.5 rounded-full bg-[#52766b] ${isSpeaking ? "animate-pulse" : ""}`}
                              style={{ height }}
                            />
                          ))}
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[calc(100vh-20rem)] overflow-y-auto p-4 sm:p-5" aria-live="polite">
                    <section>
                      <h3 className="text-xs font-bold uppercase tracking-wide text-[#7a8d87]">Introduction</h3>
                      {intro ? (
                        <p className="mt-2 text-sm leading-6 text-[#31443f]">{intro}</p>
                      ) : (
                        <p className="mt-2 text-sm leading-6 text-[#7a8d87]">Add a name, role, tone, or responsibilities to complete the introduction.</p>
                      )}
                      <div className="mt-3 grid gap-2">
                        <label className="text-xs font-medium text-[#657771]">
                          Tone
                          <input
                            value={tone}
                            placeholder="Tone not set"
                            onChange={event => editSummaryField("tone", event.target.value)}
                            onBlur={event => void updateSummaryField("tone", event.target.value)}
                            className="mt-1 block w-full rounded-md border border-[#dfe7e3] bg-white px-2.5 py-2 text-sm text-[#31443f] outline-none focus:border-[#98b2a8]"
                          />
                        </label>
                        <label className="text-xs font-medium text-[#657771]">
                          Responsibilities
                          <textarea
                            rows={2}
                            value={agentFields.goals || responsibilities.join("\n")}
                            placeholder="Responsibilities not set"
                            onChange={event => editSummaryField("goals", event.target.value)}
                            onBlur={event => void updateSummaryField("goals", event.target.value)}
                            className="mt-1 block w-full resize-y rounded-md border border-[#dfe7e3] bg-white px-2.5 py-2 text-sm text-[#31443f] outline-none focus:border-[#98b2a8]"
                          />
                        </label>
                        <label className="text-xs font-medium text-[#657771]">
                          Escalation
                          <input
                            value={escalation}
                            placeholder="Escalation not set"
                            onChange={event => editSummaryField("escalationRules", event.target.value)}
                            onBlur={event => void updateSummaryField("escalationRules", event.target.value)}
                            className="mt-1 block w-full rounded-md border border-[#dfe7e3] bg-white px-2.5 py-2 text-sm text-[#31443f] outline-none focus:border-[#98b2a8]"
                          />
                        </label>
                      </div>
                    </section>

                    <section className="mt-5 border-t border-[#e2e8e5] pt-4">
                      <h3 className="text-xs font-bold uppercase tracking-wide text-[#7a8d87]">Superpowers</h3>
                      {superpowers.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {superpowers.map(item => (
                            <span key={item} className="rounded-full bg-[#dfeee7] px-3 py-1.5 text-xs font-medium text-[#31584e]">{item}</span>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-[#899994]">No configured capabilities yet.</p>
                      )}
                    </section>

                    <section className="mt-5 border-t border-[#e2e8e5] pt-4">
                      <h3 className="text-xs font-bold uppercase tracking-wide text-[#7a8d87]">Knowledge base</h3>
                      {uploadedDocuments.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {uploadedDocuments.map(document => (
                            <span key={document.id} className="rounded-full border border-[#d8e2de] bg-white px-3 py-1.5 text-xs text-[#52665f]" title="Reference during onboarding; not connected as permanent agent knowledge">
                              {document.filename} · Onboarding reference
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-[#899994]">No knowledge sources connected.</p>
                      )}
                    </section>

                    <section className="mt-5 border-t border-[#e2e8e5] pt-4">
                      <h3 className="text-xs font-bold uppercase tracking-wide text-[#7a8d87]">Do's &amp; Don'ts</h3>
                      {(rules.length > 0 || restrictions.length > 0 || escalation) ? (
                        <div className="mt-2 space-y-2">
                          {rules.map(rule => (
                            <div key={rule} className="flex gap-2 text-xs leading-5 text-[#52665f]">
                              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#3f8067]" />
                              <span>{rule}</span>
                            </div>
                          ))}
                          {restrictions.map(rule => (
                            <div key={rule} className="flex gap-2 text-xs leading-5 text-[#52665f]">
                              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#c46a4a]" />
                              <span>{rule}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-[#899994]">No behavior rules specified.</p>
                      )}
                    </section>
                  </div>

                  <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t border-[#dfe6e3] bg-[#f8faf9]/95 px-4 py-3 backdrop-blur sm:px-5">
                    <div className="flex items-center gap-2">
                      <div className="relative h-12 w-12 shrink-0">
                        <svg className="h-12 w-12 -rotate-90" viewBox="0 0 42 42" aria-hidden="true">
                          <circle cx="21" cy="21" r="17" fill="none" stroke="#dfe7e3" strokeWidth="4" />
                          <circle cx="21" cy="21" r="17" fill="none" stroke="#4f7d6e" strokeWidth="4" strokeLinecap="round" strokeDasharray="106.81" strokeDashoffset={(ringOffset * 106.81) / 100} />
                        </svg>
                        <span className="absolute inset-0 flex items-center justify-center text-xs font-bold text-[#31584e]">{agentProgress}%</span>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-[#31584e]">Ready to start</p>
                        <p className="text-[11px] text-[#899994]">Based on profile readiness</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void testCurrentAgent()}
                      disabled={isStartingTest || isCreatingAgent || !profileReady || !sessionId}
                      className="h-11 rounded-full bg-[#31584e] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[#294d43] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {isStartingTest ? "Saving..." : `Call & Test ${name || "Agent"}`}
                    </button>
                  </div>
                </section>
              );
            })()}
          </aside>
        )}
      </div>
    </main>
  );
}
