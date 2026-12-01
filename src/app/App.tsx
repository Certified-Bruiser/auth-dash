import { useState, useRef, useEffect, useCallback } from "react";
import { supabase } from '../lib/supabase'
import VoiceOnboarding, {
  editableProfileFields,
  listProfileFields,
  type AgentFields,
  type BusinessProfile,
  type InteractionMode,
} from "./VoiceOnboarding.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";
import {
  Mic, Volume2, Brain, Database, MessageSquare, Wrench, Shield, Paperclip,
  Play, Upload, Search, Plus, Trash2, Copy, CheckCircle, Clock,
  AlertCircle, X, ArrowLeft, ArrowRight, Globe, Lock, Zap,
  Phone, StopCircle, Send, BookOpen, Link, FileText, Tag,
  Code, Calendar, Star, Activity, Headphones, Check,
  ChevronDown, ChevronRight, ChevronUp, Info, MoreVertical,
  Sparkles, Eye, BarChart2, RefreshCw, User, Key, Layers,
  SlidersHorizontal, Settings, Radio, Filter, ExternalLink,
  Cpu, Wand2, PlayCircle, PauseCircle, Mic2, Bot, Gauge,
  ToggleLeft, ToggleRight, Hash, Bell, Power, Download
} from "lucide-react";

// ─── TYPES ────────────────────────────────────────────────────────────────────

type AgentStatus = "draft" | "testing" | "published";
type View = "dashboard" | "wizard" | "voice-onboarding" | "voice-test" | "use-agent";
type EditableProfileField = typeof editableProfileFields[number];

interface Agent {
  id: string;
  onboarding_session_id?: string | null;
  logoDataUrl?: string;
  name: string;
  description: string;
  agentType: string;
  status: AgentStatus;
  sttProvider: string;
  sttModel: string;
  llmProvider: string;
  llmModel: string;
  ttsProvider: string;
  ttsModel: string;
  voice: string;
  language: string;
  lastUpdated: string;
  totalCalls: number;
  personality: string;
  tone: string;
}

interface AgentForm {
  logoDataUrl?: string;
  name: string;
  description: string;
  agentType: string;
  purpose: string;
  businessContext: string;
  systemInstructions: string;
  personality: string;
  tone: string;
  conversationStyle: string;
  goals: string;
  sttProvider: string;
  sttModel: string;
  llmProvider: string;
  llmModel: string;
  llmTemperature: number;
  llmMaxTokens: number;
  ttsProvider: string;
  ttsModel: string;
  voice: string;
  language: string;
  accent: string;
  speakingSpeed: number;
  pitch: number;
  voiceStyle: string;
  knowledgeSources: KnowledgeSource[];
  greeting: string;
  fallbackMessage: string;
  fallbackBehavior: string;
  interruptionHandling: string;
  responseDelayMs: number;
  silenceTimeoutSec: number;
  maxConversationMin: number;
  endMessage: string;
  enabledTools: string[];
  memoryType: string;
  persistentMemory: boolean;
  userMemory: boolean;
  retentionDays: number;
  allowedTopics: string[];
  restrictedTopics: string[];
  escalationRules: string;
  humanHandoffConditions: string;
  requireConfirmation: boolean;
  gdprCompliant: boolean;
  status: AgentStatus;
}

interface KnowledgeSource {
  id: string;
  type: "document" | "url" | "faq";
  name: string;
  value: string;
  status: "processing" | "ready" | "error";
}

interface TestMessage {
  id: string;
  role: "user" | "agent";
  content: string;
  timestamp: string;
  interim?: boolean;
  latency?: number;
  attachment?: string;
  images?: { name: string; previewUrl: string }[];
}

interface TestImageAttachment {
  file: File;
  previewUrl: string;
}

function chatHistoryFromTranscript(messages: TestMessage[]) {
  return messages.filter(message => !message.interim).flatMap(message => {
    const content = message.content.trim();
    return content
      ? [{ role: message.role === "user" ? "user" as const : "assistant" as const, content }]
      : [];
  });
}

interface TestSpeechRecognitionResult {
  readonly 0: { readonly transcript: string };
}

interface TestSpeechRecognitionEvent extends Event {
  readonly results: ArrayLike<TestSpeechRecognitionResult>;
}

interface TestSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: TestSpeechRecognitionEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type TestSpeechRecognitionConstructor = new () => TestSpeechRecognition;
type TestSpeechRecognitionWindow = Window & {
  SpeechRecognition?: TestSpeechRecognitionConstructor;
  webkitSpeechRecognition?: TestSpeechRecognitionConstructor;
};

interface GeneratedPrompt {
  purpose: string;
  systemInstructions: string;
  goals: string;
  allowedTopics?: string[];
  restrictedTopics?: string[];
  escalationRules?: string;
  humanHandoffConditions?: string;
  suggestions: string[];
}

interface ProviderCatalogEntry {
  id: string;
  name: string;
  models?: string[];
  voices?: string[];
}

interface ProviderCatalog {
  stt: ProviderCatalogEntry[];
  llm: ProviderCatalogEntry[];
  tts: ProviderCatalogEntry[];
}

const MAX_TEST_IMAGE_SIZE_BYTES = 8 * 1024 * 1024;
const MAX_TEST_IMAGES_PER_MESSAGE = 4;
const TEST_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

async function fileToBase64(file: File) {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The image could not be read."));
    reader.readAsDataURL(file);
  });
  return dataUrl.split(",", 2)[1] || "";
}

// ─── PROVIDER DATA ────────────────────────────────────────────────────────────

let STT_PROVIDERS: Record<string, { name: string; badge: string; models: { id: string; name: string }[] }> = {
  openai: {
    name: "OpenAI Whisper", badge: "OAI",
    models: [{ id: "whisper-1", name: "Whisper-1" }, { id: "whisper-large-v3", name: "Whisper Large v3" }],
  },
  deepgram: {
    name: "Deepgram", badge: "DG",
    models: [
      { id: "nova-2", name: "Nova-2" },
      { id: "nova-2-general", name: "Nova-2 General" },
      { id: "nova-2-phonecall", name: "Nova-2 Phone Call" },
      { id: "enhanced-general", name: "Enhanced General" },
    ],
  },
  assemblyai: {
    name: "AssemblyAI", badge: "AAI",
    models: [{ id: "best", name: "Conformer-2 (Best)" }, { id: "nano", name: "Conformer-1 (Nano)" }],
  },
  google_stt: {
    name: "Google Speech", badge: "GCP",
    models: [{ id: "latest_long", name: "Latest Long" }, { id: "latest_short", name: "Latest Short" }],
  },
  azure_stt: {
    name: "Azure Speech", badge: "AZ",
    models: [{ id: "standard", name: "Standard" }, { id: "premium", name: "Neural Premium" }],
  },
  sarvam: {
    name: "Sarvam Streaming", badge: "SAR",
    models: [{ id: "saaras:v3", name: "saaras:v3" }],
  },
};

let LLM_PROVIDERS: Record<string, { name: string; badge: string; models: { id: string; name: string; context: string }[] }> = {
  deepseek: {
    name: "DeepSeek", badge: "DS",
    models: [
      { id: "deepseek-flash", name: "deepseek-flash", context: "" },
      { id: "deepseek-v4-pro", name: "deepseek-v4-pro", context: "" },
    ],
  },
  gemini: {
    name: "Gemini", badge: "GEM",
    models: [{ id: "gemini-3.1-flash-lite", name: "gemini-3.1-flash-lite", context: "" }],
  },
  perplexity: {
    name: "Perplexity Sonar", badge: "PER",
    models: [{ id: "sonar", name: "sonar", context: "" }],
  },
};

interface VoiceOption { id: string; name: string; gender: string; accent: string; style: string }
let TTS_PROVIDERS: Record<string, {
  name: string; badge: string;
  models: { id: string; name: string }[];
  voices: Record<string, VoiceOption[]>;
}> = {
  piper: {
    name: "Piper", badge: "PIP",
    models: [],
    voices: {},
  },
  sarvam: {
    name: "Sarvam Streaming", badge: "SAR",
    models: [{ id: "bulbul:v3", name: "bulbul:v3" }],
    voices: {
      "bulbul:v3": [
        { id: "rahul", name: "rahul", gender: "", accent: "", style: "" },
      ],
    },
  },
  deepgram: {
    name: "Deepgram Aura", badge: "DG",
    models: [{ id: "aura-2-thalia-en", name: "aura-2-thalia-en" }],
    voices: {
      "aura-2-thalia-en": [
        { id: "aura-2-thalia-en", name: "aura-2-thalia-en", gender: "", accent: "", style: "" },
      ],
    },
  },
  elevenlabs: {
    name: "ElevenLabs", badge: "EL",
    models: [
      { id: "eleven_monolingual_v1", name: "Monolingual v1" },
      { id: "eleven_multilingual_v2", name: "Multilingual v2" },
      { id: "eleven_turbo_v2", name: "Turbo v2" },
    ],
    voices: {
      eleven_monolingual_v1: [
        { id: "rachel", name: "Rachel", gender: "Female", accent: "American", style: "Calm" },
        { id: "bella", name: "Bella", gender: "Female", accent: "American", style: "Soft" },
        { id: "elli", name: "Elli", gender: "Female", accent: "American", style: "Expressive" },
        { id: "adam", name: "Adam", gender: "Male", accent: "American", style: "Deep" },
        { id: "josh", name: "Josh", gender: "Male", accent: "American", style: "Warm" },
        { id: "sam", name: "Sam", gender: "Male", accent: "American", style: "Raspy" },
        { id: "arnold", name: "Arnold", gender: "Male", accent: "American", style: "Crisp" },
        { id: "domi", name: "Domi", gender: "Female", accent: "American", style: "Strong" },
      ],
      eleven_multilingual_v2: [
        { id: "freya", name: "Freya", gender: "Female", accent: "American", style: "Energetic" },
        { id: "grace", name: "Grace", gender: "Female", accent: "Southern US", style: "Gentle" },
        { id: "serena", name: "Serena", gender: "Female", accent: "American", style: "Pleasant" },
        { id: "nicole", name: "Nicole", gender: "Female", accent: "American", style: "Whisper" },
        { id: "liam", name: "Liam", gender: "Male", accent: "American", style: "Articulate" },
        { id: "daniel", name: "Daniel", gender: "Male", accent: "British", style: "Deep" },
        { id: "jeremy", name: "Jeremy", gender: "Male", accent: "Irish", style: "Casual" },
        { id: "michael", name: "Michael", gender: "Male", accent: "American", style: "Neutral" },
        { id: "charlotte", name: "Charlotte", gender: "Female", accent: "British", style: "Professional" },
      ],
      eleven_turbo_v2: [
        { id: "rachel", name: "Rachel", gender: "Female", accent: "American", style: "Calm" },
        { id: "adam", name: "Adam", gender: "Male", accent: "American", style: "Deep" },
        { id: "bella", name: "Bella", gender: "Female", accent: "American", style: "Soft" },
        { id: "josh", name: "Josh", gender: "Male", accent: "American", style: "Warm" },
      ],
    },
  },
  openai_tts: {
    name: "OpenAI TTS", badge: "OAI",
    models: [
      { id: "tts-1", name: "TTS-1 (Standard)" },
      { id: "tts-1-hd", name: "TTS-1-HD (High Quality)" },
    ],
    voices: {
      "tts-1": [
        { id: "alloy", name: "Alloy", gender: "Neutral", accent: "American", style: "Balanced" },
        { id: "echo", name: "Echo", gender: "Male", accent: "American", style: "Smooth" },
        { id: "fable", name: "Fable", gender: "Male", accent: "British", style: "Expressive" },
        { id: "onyx", name: "Onyx", gender: "Male", accent: "American", style: "Deep" },
        { id: "nova", name: "Nova", gender: "Female", accent: "American", style: "Energetic" },
        { id: "shimmer", name: "Shimmer", gender: "Female", accent: "American", style: "Soft" },
      ],
      "tts-1-hd": [
        { id: "alloy", name: "Alloy", gender: "Neutral", accent: "American", style: "Balanced" },
        { id: "echo", name: "Echo", gender: "Male", accent: "American", style: "Smooth" },
        { id: "fable", name: "Fable", gender: "Male", accent: "British", style: "Expressive" },
        { id: "onyx", name: "Onyx", gender: "Male", accent: "American", style: "Deep" },
        { id: "nova", name: "Nova", gender: "Female", accent: "American", style: "Energetic" },
        { id: "shimmer", name: "Shimmer", gender: "Female", accent: "American", style: "Soft" },
      ],
    },
  },
  google_tts: {
    name: "Google Cloud TTS", badge: "GCP",
    models: [
      { id: "standard", name: "Standard" },
      { id: "wavenet", name: "WaveNet" },
      { id: "neural2", name: "Neural2" },
    ],
    voices: {
      standard: [
        { id: "en-US-Std-A", name: "US Standard A", gender: "Female", accent: "American", style: "Standard" },
        { id: "en-US-Std-B", name: "US Standard B", gender: "Male", accent: "American", style: "Standard" },
        { id: "en-GB-Std-A", name: "GB Standard A", gender: "Female", accent: "British", style: "Standard" },
        { id: "en-GB-Std-B", name: "GB Standard B", gender: "Male", accent: "British", style: "Standard" },
      ],
      wavenet: [
        { id: "en-US-Wav-A", name: "US WaveNet A", gender: "Female", accent: "American", style: "Natural" },
        { id: "en-US-Wav-B", name: "US WaveNet B", gender: "Male", accent: "American", style: "Natural" },
        { id: "en-GB-Wav-A", name: "GB WaveNet A", gender: "Female", accent: "British", style: "Natural" },
        { id: "en-AU-Wav-A", name: "AU WaveNet A", gender: "Female", accent: "Australian", style: "Natural" },
      ],
      neural2: [
        { id: "en-US-N2-A", name: "US Neural2 A", gender: "Female", accent: "American", style: "Advanced" },
        { id: "en-US-N2-C", name: "US Neural2 C", gender: "Female", accent: "American", style: "Advanced" },
        { id: "en-US-N2-D", name: "US Neural2 D", gender: "Male", accent: "American", style: "Advanced" },
      ],
    },
  },
  azure_tts: {
    name: "Azure Neural TTS", badge: "AZ",
    models: [
      { id: "neural", name: "Neural" },
      { id: "neural-hd", name: "Neural HD" },
    ],
    voices: {
      neural: [
        { id: "en-US-AriaNeural", name: "Aria", gender: "Female", accent: "American", style: "Friendly" },
        { id: "en-US-GuyNeural", name: "Guy", gender: "Male", accent: "American", style: "Friendly" },
        { id: "en-US-JennyNeural", name: "Jenny", gender: "Female", accent: "American", style: "Casual" },
        { id: "en-US-DavisNeural", name: "Davis", gender: "Male", accent: "American", style: "Casual" },
        { id: "en-GB-LibbyNeural", name: "Libby", gender: "Female", accent: "British", style: "Friendly" },
        { id: "en-GB-RyanNeural", name: "Ryan", gender: "Male", accent: "British", style: "Professional" },
      ],
      "neural-hd": [
        { id: "en-US-AriaNeural", name: "Aria", gender: "Female", accent: "American", style: "Friendly" },
        { id: "en-US-JennyNeural", name: "Jenny", gender: "Female", accent: "American", style: "Casual" },
        { id: "en-US-DavisNeural", name: "Davis", gender: "Male", accent: "American", style: "Casual" },
      ],
    },
  },
  playht: {
    name: "PlayHT", badge: "PHT",
    models: [
      { id: "PlayDialog", name: "PlayDialog" },
      { id: "Play3.0-mini", name: "Play 3.0 Mini" },
    ],
    voices: {
      PlayDialog: [
        { id: "donna", name: "Donna", gender: "Female", accent: "American", style: "Professional" },
        { id: "dexter", name: "Dexter", gender: "Male", accent: "American", style: "Professional" },
        { id: "valentino", name: "Valentino", gender: "Male", accent: "Italian", style: "Expressive" },
        { id: "theodora", name: "Theodora", gender: "Female", accent: "British", style: "Warm" },
      ],
      "Play3.0-mini": [
        { id: "donna", name: "Donna", gender: "Female", accent: "American", style: "Professional" },
        { id: "dexter", name: "Dexter", gender: "Male", accent: "American", style: "Professional" },
      ],
    },
  },
};

function applyProviderCatalog(catalog: {
  stt: { id: string; name: string; models?: string[] }[];
  llm: { id: string; name: string; models?: string[] }[];
  tts: { id: string; name: string; models?: string[]; voices?: string[] }[];
}) {
  STT_PROVIDERS = Object.fromEntries(catalog.stt.map(provider => [provider.id, {
    name: provider.name,
    badge: provider.id.toUpperCase().slice(0, 3),
    models: (provider.models || []).map(id => ({ id, name: id })),
  }]));

  LLM_PROVIDERS = Object.fromEntries(catalog.llm.map(provider => [provider.id, {
    name: provider.name,
    badge: provider.id.toUpperCase().slice(0, 3),
    models: (provider.models || []).map(id => ({ id, name: id, context: "" })),
  }]));

  TTS_PROVIDERS = Object.fromEntries(catalog.tts.map(provider => [provider.id, {
    name: provider.name,
    badge: provider.id.toUpperCase().slice(0, 3),
    models: (provider.models || []).map(id => ({ id, name: id })),
    voices: (provider.models || []).reduce<Record<string, VoiceOption[]>>((voices, model) => {
      voices[model] = (provider.voices || []).map(id => ({
        id,
        name: id,
        gender: "",
        accent: "",
        style: "",
      }));
      return voices;
    }, {}),
  }]));
}

const AVAILABLE_TOOLS = [
  { id: "calendar", name: "Calendar & Scheduling", icon: Calendar, description: "Book meetings, check availability, manage appointments", badge: "Popular" },
  { id: "crm", name: "CRM Integration", icon: User, description: "Sync contacts, log calls, update records in Salesforce/HubSpot", badge: "" },
  { id: "webhook", name: "Webhooks", icon: Zap, description: "Trigger custom HTTP requests on conversation events", badge: "" },
  { id: "database", name: "Database Lookup", icon: Database, description: "Query SQL/NoSQL databases for real-time data", badge: "" },
  { id: "api", name: "Custom REST API", icon: Code, description: "Call any external REST API with custom auth headers", badge: "" },
  { id: "email", name: "Email", icon: Send, description: "Send transactional emails during conversations", badge: "" },
  { id: "knowledge", name: "Web Search", icon: Search, description: "Search the web for up-to-date information", badge: "" },
  { id: "documents", name: "Document Generation", icon: FileText, description: "Generate and send PDFs, contracts, quotes", badge: "" },
];

const WIZARD_STEPS = [
  { id: 0, label: "Basics", icon: Wand2, group: "configure" },
  { id: 1, label: "AI Models", icon: Cpu, group: "configure" },
  { id: 2, label: "Voice", icon: Volume2, group: "configure" },
  { id: 3, label: "Knowledge", icon: BookOpen, group: "configure" },
  { id: 4, label: "Conversation", icon: MessageSquare, group: "configure" },
  { id: 5, label: "Tools", icon: Wrench, group: "configure" },
  { id: 6, label: "Memory", icon: Brain, group: "configure" },
  { id: 7, label: "Security", icon: Shield, group: "configure" },
  { id: 8, label: "Test", icon: PlayCircle, group: "test" },
  { id: 9, label: "Publish", icon: Zap, group: "publish" },
];

const defaultForm: AgentForm = {
  name: "", description: "", agentType: "customer-support", purpose: "", businessContext: "",
  systemInstructions: "",
  personality: "friendly", tone: "warm", conversationStyle: "conversational", goals: "",
  sttProvider: "sarvam", sttModel: "saaras:v3",
  llmProvider: "deepseek", llmModel: "deepseek-flash", llmTemperature: 0.7, llmMaxTokens: 512,
  ttsProvider: "sarvam", ttsModel: "bulbul:v3",
  voice: "rahul", language: "en", accent: "american", speakingSpeed: 1.0, pitch: 0, voiceStyle: "conversational",
  knowledgeSources: [],
  greeting: "Hi there! How can I help you today?", fallbackMessage: "I'm sorry, I didn't catch that. Could you say that again?",
  fallbackBehavior: "ask-again", interruptionHandling: "pause-and-listen",
  responseDelayMs: 300, silenceTimeoutSec: 8, maxConversationMin: 20,
  endMessage: "Thanks for reaching out! Have a great day.",
  enabledTools: [],
  memoryType: "short-term", persistentMemory: false, userMemory: false, retentionDays: 7,
  allowedTopics: [], restrictedTopics: [], escalationRules: "", humanHandoffConditions: "",
  requireConfirmation: false, gdprCompliant: true,
  status: "draft",
};

function voiceAgentForm(fields: AgentFields): AgentForm {
  const identity = fields.name || "New agent";
  const defaultInstructions = [
    `You are ${identity}.`,
    fields.purpose ? `Your purpose is: ${fields.purpose}.` : "",
    fields.goals ? `Your responsibilities are:\n${fields.goals}` : "",
    fields.businessContext ? `Use this user-provided context when relevant:\n${fields.businessContext}` : "",
    fields.tone ? `Use a ${fields.tone} tone.` : "",
    fields.language ? `Communicate in ${fields.language}.` : "",
    "Follow the user's instructions and constraints. Do not invent facts, access, actions, or capabilities.",
  ].filter(Boolean).join("\n\n");

  return {
    ...defaultForm,
    name: identity,
    description: fields.description,
    agentType: "custom",
    purpose: fields.purpose,
    businessContext: fields.businessContext,
    goals: fields.goals,
    personality: fields.personality || "",
    tone: fields.tone,
    language: fields.language,
    systemInstructions: fields.systemInstructions || defaultInstructions,
    greeting: defaultForm.greeting,
    fallbackMessage: defaultForm.fallbackMessage,
    endMessage: "Thanks for talking with me. Goodbye.",
    allowedTopics: fields.allowedTopics || defaultForm.allowedTopics,
    restrictedTopics: fields.restrictedTopics || defaultForm.restrictedTopics,
    escalationRules: fields.escalationRules || defaultForm.escalationRules,
    humanHandoffConditions: fields.humanHandoffConditions || defaultForm.humanHandoffConditions,
    status: "draft",
  };
}

// ─── UI UTILITIES ─────────────────────────────────────────────────────────────

function cn(...classes: (string | boolean | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";
const WS_BASE_URL = API_BASE_URL.replace(/^http:/, "ws:").replace(/^https:/, "wss:").replace(/\/$/, "");

async function apiRequest(path: string, options: RequestInit & { accessToken?: string } = {}) {
  const { accessToken, ...requestOptions } = options;
  const url = new URL(`${API_BASE_URL}${path}`);

  const response = await fetch(url.toString(), {
    ...requestOptions,
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(requestOptions.headers || {}),
    },
  });
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(data?.detail || "Backend request failed");
  }

  return data;
}

function IntegrateAgentModal({
  agent,
  accessToken,
  onClose,
}: {
  agent: Agent;
  accessToken: string;
  onClose: () => void;
}) {
  const [integration, setIntegration] = useState<{ id: string; websocket_url: string } | null>(null);
  const [credential, setCredential] = useState("");
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const createIntegration = async () => {
    setLoading(true);
    setError("");
    try {
      const data = await apiRequest(`/api/v1/agents/${agent.id}/integrations`, {
        method: "POST",
        accessToken,
      });
      setIntegration({
        ...data,
        websocket_url: `${WS_BASE_URL}/api/v1/ws/agents/${agent.id}`,
      });
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Integration creation failed");
    } finally {
      setLoading(false);
    }
  };

  const generateCredential = async () => {
    if (!integration) return;
    setGenerating(true);
    setError("");
    setCredential("");
    try {
      const data = await apiRequest(
        `/api/v1/agents/${agent.id}/integrations/${integration.id}/credentials`,
        { method: "POST", accessToken },
      );
      setCredential(data.credential);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Credential generation failed");
    } finally {
      setGenerating(false);
    }
  };

  const copyCredential = async () => {
    await navigator.clipboard.writeText(credential);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70" role="dialog" aria-modal="true" aria-labelledby="integrate-agent-title">
      <div className="w-full max-w-lg bg-[#0d1018] border border-[rgba(99,102,241,0.2)] rounded-xl shadow-2xl">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-[rgba(99,102,241,0.12)]">
          <Radio className="w-4 h-4 text-[#22c55e]" />
          <div>
            <h2 id="integrate-agent-title" className="text-base font-semibold text-[#e2e4ef]">Connect to another app</h2>
            <p className="text-xs text-[#636680] mt-0.5">{agent.name}</p>
          </div>
          <button onClick={onClose} className="ml-auto text-[#636680] hover:text-[#e2e4ef]" aria-label="Close integration dialog">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          {loading && <p className="text-sm text-[#b4b8cc]">Preparing the app connection...</p>}
          {error && <p role="alert" className="text-sm text-[#ef4444]">{error}</p>}
          <p className="text-sm leading-6 text-[#b4b8cc]">
            Publishing does not connect your assistant to a phone. This connection is for a custom app; phone calls need a separate phone service and setup.
          </p>
          {!integration && !loading && (
            <button
              onClick={() => void createIntegration()}
              className="flex items-center gap-2 rounded-md bg-[#6366f1] px-3 py-2 text-sm font-medium text-white hover:bg-[#4f46e5]"
            >
              <Radio className="w-4 h-4" /> Set up app connection
            </button>
          )}
          {integration && (
            <>
              {integration.websocket_url ? (
                <div>
                  <p className="text-xs text-[#636680] mb-1">App connection address</p>
                  <code className="block break-all rounded-md bg-[#07090f] px-3 py-2 text-xs text-[#b4b8cc]">{integration.websocket_url}</code>
                </div>
              ) : (
                <p role="status" className="text-sm text-[#fbbf24]">
                  A public connection address is not configured, so no usable address is available yet. Phone connection also requires separate setup.
                </p>
              )}
              <p className="text-xs leading-5 text-[#8b8da3]">
                Connect from your app&apos;s server-side WebSocket client using the generated credential in an <code>Authorization: Bearer</code> header.
              </p>
              <div>
                <p className="text-xs text-[#636680] mb-1">Integration ID</p>
                <code className="block break-all rounded-md bg-[#07090f] px-3 py-2 text-xs text-[#b4b8cc]">{integration.id}</code>
              </div>
              <button
                onClick={() => void generateCredential()}
                disabled={generating}
                className="flex items-center gap-2 rounded-md bg-[#6366f1] px-3 py-2 text-sm font-medium text-white hover:bg-[#4f46e5] disabled:opacity-50"
              >
                <Key className="w-4 h-4" />
                {generating ? "Generating..." : credential ? "Regenerate credential" : "Generate credential"}
              </button>
              {credential && (
                <div>
                  <p className="text-xs text-[#636680] mb-1">App connection credential</p>
                  <div className="flex gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-md bg-[#07090f] px-3 py-2 text-xs text-[#b4b8cc]">{credential}</code>
                    <button onClick={() => void copyCredential()} className="flex shrink-0 items-center gap-1 rounded-md border border-[rgba(99,102,241,0.2)] px-3 py-2 text-xs text-[#b4b8cc] hover:text-white">
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function mapAgent(data: any): Agent {
  return {
    ...data,
    status: String(data.status || "draft").toLowerCase() as AgentStatus,
    lastUpdated: data.updated_at?.split("T")[0] || data.lastUpdated || "",
    totalCalls: data.totalCalls || 0,
  } as Agent;
}

function generateAgentLogoDataUrl(agentId: string, form: AgentForm, regenerationSeed = "") {
  const seed = [
    agentId,
    regenerationSeed,
    form.name,
    form.purpose,
    form.description,
    form.personality,
    form.tone,
    form.goals,
    form.agentType,
    form.voiceStyle,
  ].join("|");
  let hash = 2166136261;
  for (const character of seed) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  hash >>>= 0;

  const hue = hash % 360;
  const accentHue = (hue + 55 + ((hash >>> 8) % 95)) % 360;
  const letter = Array.from(form.name.trim())[0] || "A";
  const safeLetter = letter.replace(/[&<>"']/g, character => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&apos;",
    };
    return entities[character] || character;
  });
  const motif = hash % 3;
  const emblem = motif === 0
    ? `<circle cx="48" cy="48" r="24" fill="none" stroke="hsl(${accentHue} 88% 78%)" stroke-width="3"/><path d="M48 30v36M30 48h36" stroke="white" stroke-width="4" stroke-linecap="round"/>`
    : motif === 1
      ? `<path d="M48 22 70 48 48 74 26 48Z" fill="none" stroke="hsl(${accentHue} 88% 78%)" stroke-width="4"/><circle cx="48" cy="48" r="8" fill="white"/>`
      : `<path d="M25 54c10-25 20 25 30 0s15-12 20-20" fill="none" stroke="hsl(${accentHue} 88% 78%)" stroke-width="5" stroke-linecap="round"/><circle cx="26" cy="54" r="4" fill="white"/><circle cx="75" cy="34" r="4" fill="white"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="hsl(${hue} 72% 38%)"/><stop offset="1" stop-color="hsl(${accentHue} 76% 24%)"/></linearGradient></defs><rect width="96" height="96" rx="22" fill="url(#g)"/><circle cx="48" cy="48" r="39" fill="none" stroke="white" stroke-opacity=".2"/><g>${emblem}</g><text x="48" y="87" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" fill="white" fill-opacity=".92">${safeLetter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function formFromAgent(agent: Agent): AgentForm {
  const restored = { ...defaultForm };
  const configured = agent as Agent & Partial<AgentForm>;
  restored.logoDataUrl = configured.logoDataUrl;
  for (const field of Object.keys(defaultForm) as (keyof AgentForm)[]) {
    if (configured[field] !== undefined) {
      (restored as Record<keyof AgentForm, AgentForm[keyof AgentForm]>)[field] =
        configured[field] as AgentForm[keyof AgentForm];
    }
  }
  restored.allowedTopics = Array.isArray(configured.allowedTopics) ? configured.allowedTopics : [];
  restored.restrictedTopics = Array.isArray(configured.restrictedTopics) ? configured.restrictedTopics : [];
  return restored;
}

function StatusBadge({ status }: { status: AgentStatus }) {
  const map = {
    draft: "bg-[#1a2030] text-[#636680] border border-[rgba(99,102,241,0.2)]",
    testing: "bg-[#1c1a08] text-[#f59e0b] border border-[rgba(245,158,11,0.25)]",
    published: "bg-[#071a12] text-[#22c55e] border border-[rgba(34,197,94,0.25)]",
  };
  const icons = { draft: Clock, testing: AlertCircle, published: CheckCircle };
  const Icon = icons[status];
  return (
    <span className={cn("inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium font-mono", map[status])}>
      <Icon className="w-3 h-3" />
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

function Label({ children, className }: { children: React.ReactNode; className?: string }) {
  return <label className={cn("block text-sm font-medium text-[#b4b8cc] mb-1.5", className)}>{children}</label>;
}

function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cn(
        "w-full px-3 py-2 bg-[#111520] border border-[rgba(99,102,241,0.18)] rounded-md text-[#e2e4ef] placeholder-[#3d4060]",
        "text-sm focus:outline-none focus:ring-1 focus:ring-[#6366f1] focus:border-[#6366f1] transition-colors",
        className
      )}
    />
  );
}

function Textarea({ className, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={cn(
        "w-full px-3 py-2 bg-[#111520] border border-[rgba(99,102,241,0.18)] rounded-md text-[#e2e4ef] placeholder-[#3d4060]",
        "text-sm focus:outline-none focus:ring-1 focus:ring-[#6366f1] focus:border-[#6366f1] transition-colors resize-none",
        className
      )}
    />
  );
}

function Select({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={cn(
        "w-full px-3 py-2 bg-[#111520] border border-[rgba(99,102,241,0.18)] rounded-md text-[#e2e4ef]",
        "text-sm focus:outline-none focus:ring-1 focus:ring-[#6366f1] focus:border-[#6366f1] transition-colors appearance-none",
        "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%236366f1' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")] bg-no-repeat bg-[right_10px_center]",
        className
      )}
    />
  );
}

function RangeSlider({ label, value, min, max, step = 0.1, unit = "", onChange }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <Label className="mb-0">{label}</Label>
        <span className="text-xs font-mono text-[#6366f1]">{value}{unit}</span>
      </div>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={e => onChange(parseFloat(e.target.value))}
        className="w-full h-1.5 rounded-full appearance-none bg-[#1a2030] cursor-pointer
          [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4
          [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#6366f1] [&::-webkit-slider-thumb]:cursor-pointer
          [&::-webkit-slider-thumb]:ring-2 [&::-webkit-slider-thumb]:ring-[rgba(99,102,241,0.3)]"
      />
      <div className="flex justify-between mt-1">
        <span className="text-xs text-[#3d4060]">{min}{unit}</span>
        <span className="text-xs text-[#3d4060]">{max}{unit}</span>
      </div>
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <div className="flex items-center gap-2 cursor-pointer" onClick={() => onChange(!checked)}>
      <div className={cn(
        "w-10 h-5 rounded-full transition-colors duration-200 relative",
        checked ? "bg-[#6366f1]" : "bg-[#1a2030] border border-[rgba(99,102,241,0.2)]"
      )}>
        <div className={cn(
          "absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform duration-200",
          checked ? "translate-x-5" : "translate-x-0.5"
        )} />
      </div>
      {label && <span className="text-sm text-[#b4b8cc]">{label}</span>}
    </div>
  );
}

function SectionHeader({ icon: Icon, title, subtitle }: { icon: React.ElementType; title: string; subtitle?: string }) {
  return (
    <div className="flex items-start gap-3 mb-6">
      <div className="w-9 h-9 rounded-lg bg-[#1a2030] border border-[rgba(99,102,241,0.2)] flex items-center justify-center flex-shrink-0">
        <Icon className="w-4 h-4 text-[#6366f1]" />
      </div>
      <div>
        <h3 className="text-base font-semibold text-[#e2e4ef]" style={{ fontFamily: "Outfit, sans-serif" }}>{title}</h3>
        {subtitle && <p className="text-sm text-[#636680] mt-0.5">{subtitle}</p>}
      </div>
    </div>
  );
}

function ProviderCard({ id, name, badge, selected, onClick }: {
  id: string; name: string; badge: string; selected: boolean; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex items-center gap-2.5 px-3 py-2.5 rounded-lg border text-left transition-all",
        selected
          ? "border-[#6366f1] bg-[rgba(99,102,241,0.12)] text-[#e2e4ef]"
          : "border-[rgba(99,102,241,0.14)] bg-[#111520] text-[#636680] hover:border-[rgba(99,102,241,0.3)] hover:text-[#b4b8cc]"
      )}
    >
      <span className={cn(
        "w-8 h-8 rounded flex items-center justify-center text-xs font-bold font-mono flex-shrink-0",
        selected ? "bg-[#6366f1] text-white" : "bg-[#1a2030] text-[#636680]"
      )}>{badge}</span>
      <span className="text-sm font-medium">{name}</span>
      {selected && <Check className="w-3.5 h-3.5 text-[#6366f1] ml-auto" />}
    </button>
  );
}

function TagInput({ tags, onAdd, onRemove, placeholder }: {
  tags: string[]; onAdd: (t: string) => void; onRemove: (t: string) => void; placeholder?: string;
}) {
  const [input, setInput] = useState("");
  const handleKey = (e: React.KeyboardEvent) => {
    if ((e.key === "Enter" || e.key === ",") && input.trim()) {
      e.preventDefault();
      onAdd(input.trim());
      setInput("");
    }
  };
  return (
    <div className="min-h-[42px] flex flex-wrap gap-1.5 px-2 py-2 bg-[#111520] border border-[rgba(99,102,241,0.18)] rounded-md focus-within:ring-1 focus-within:ring-[#6366f1] focus-within:border-[#6366f1] transition-colors">
      {tags.map(t => (
        <span key={t} className="inline-flex items-center gap-1 px-2 py-0.5 bg-[rgba(99,102,241,0.15)] text-[#a78bfa] text-xs rounded">
          {t}
          <button onClick={() => onRemove(t)} className="hover:text-white"><X className="w-2.5 h-2.5" /></button>
        </span>
      ))}
      <input
        value={input} onChange={e => setInput(e.target.value)} onKeyDown={handleKey}
        placeholder={tags.length === 0 ? placeholder : ""}
        className="flex-1 min-w-[120px] bg-transparent text-sm text-[#e2e4ef] placeholder-[#3d4060] outline-none"
      />
    </div>
  );
}

// ─── WIZARD STEPS ─────────────────────────────────────────────────────────────

interface StepProps { form: AgentForm; onChange: (updates: Partial<AgentForm>) => void; onGenerate?: () => void }

function PromptGeneratorModal({
  form,
  accessToken,
  open,
  onClose,
  onApply,
}: {
  form: AgentForm;
  accessToken: string;
  open: boolean;
  onClose: () => void;
  onApply: (prompt: GeneratedPrompt) => void;
}) {
  const [promptStep, setPromptStep] = useState<"provider" | "mode">("provider");
  const [mode, setMode] = useState<"generate" | "improve" | null>(null);
  const [selectedProvider, setSelectedProvider] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [result, setResult] = useState<GeneratedPrompt | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const updateResult = <K extends keyof GeneratedPrompt>(field: K, value: GeneratedPrompt[K]) => {
    setResult(prev => (prev ? { ...prev, [field]: value } : prev));
  };

  useEffect(() => {
    if (open) {
      setPromptStep("provider");
      setMode(null);
      setSelectedProvider("");
      setSelectedModel("");
      setResult(null);
      setError("");
    }
  }, [open]);

  if (!open) return null;

  const generate = async (selectedMode: "generate" | "improve") => {
    setMode(selectedMode);
    setLoading(true);
    setError("");
    try {
      const generated = await apiRequest("/prompt-generator", {
        method: "POST",
        accessToken,
        body: JSON.stringify({
          mode: selectedMode,
          configuration: {
            ...form,
            llmProvider: selectedProvider,
            llmModel: selectedModel,
          },
        }),
      });
      setResult(generated);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Failed to generate prompt");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70" role="dialog" aria-modal="true" aria-labelledby="prompt-generator-title">
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-[#0d101a] border border-[rgba(99,102,241,0.3)] rounded-xl shadow-2xl">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-[rgba(99,102,241,0.14)]">
          <Sparkles className="w-5 h-5 text-[#a78bfa]" />
          <h2 id="prompt-generator-title" className="text-base font-semibold text-[#e2e4ef]">Prompt Generator</h2>
          <button onClick={onClose} className="ml-auto text-[#636680] hover:text-[#e2e4ef]" aria-label="Close prompt generator"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-4">
          {!result && !loading && promptStep === "provider" && (
            <>
              <p className="text-sm text-[#b4b8cc]">Choose an LLM for prompt generation.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {Object.entries(LLM_PROVIDERS).map(([id, provider]) => (
                  <ProviderCard
                    key={id}
                    id={id}
                    name={provider.name}
                    badge={id.toUpperCase().slice(0, 3)}
                    selected={selectedProvider === id}
                    onClick={() => {
                      setSelectedProvider(id);
                      setSelectedModel(provider.models[0]?.id || "");
                    }}
                  />
                ))}
              </div>
              {selectedProvider && !selectedModel && (
                <p className="text-xs text-[#fbbf24]">The selected LLM has no available model.</p>
              )}
              <div className="flex justify-end pt-2">
                <button
                  onClick={() => setPromptStep("mode")}
                  disabled={!selectedProvider || !selectedModel}
                  className="px-4 py-2 bg-[#6366f1] text-white text-sm rounded-md hover:bg-[#4f46e5] disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </>
          )}
          {!result && !loading && promptStep === "mode" && (
            <>
              <p className="text-sm text-[#b4b8cc]">Use your Agent Basics fields to create or refine the three prompt sections.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button onClick={() => void generate("generate")} className="p-4 text-left bg-[#111520] border border-[rgba(99,102,241,0.18)] rounded-lg hover:border-[#6366f1] transition-colors">
                  <span className="block text-sm font-medium text-[#e2e4ef]">Generate from scratch</span>
                  <span className="block mt-1 text-xs text-[#636680]">Create all three sections from your agent context.</span>
                </button>
                <button onClick={() => void generate("improve")} className="p-4 text-left bg-[#111520] border border-[rgba(99,102,241,0.18)] rounded-lg hover:border-[#6366f1] transition-colors">
                  <span className="block text-sm font-medium text-[#e2e4ef]">Improve existing prompt</span>
                  <span className="block mt-1 text-xs text-[#636680]">Clarify and strengthen your current sections.</span>
                </button>
              </div>
            </>
          )}
          {loading && <p className="py-8 text-center text-sm text-[#b4b8cc]">Generating with your selected LLM...</p>}
          {error && <p className="text-sm text-[#f87171]">{error}</p>}
          {result && !loading && (
            <>
              <p className="text-xs text-[#636680]">Review the generated content before applying it to your form.</p>
              {(["purpose", "systemInstructions", "goals"] as const).map(field => (
                <div key={field}>
                  <Label>{field === "purpose" ? "Purpose & Context" : field === "systemInstructions" ? "System Instructions" : "Goals & Success Criteria"}</Label>
                  <Textarea rows={field === "systemInstructions" ? 6 : 3} value={result[field]} onChange={event => updateResult(field, event.target.value)} />
                </div>
              ))}
              <div className="space-y-4 pt-2">
                <div>
                  <Label>Allowed Topics</Label>
                  <TagInput
                    tags={result.allowedTopics || []}
                    onAdd={t => updateResult("allowedTopics", [...(result.allowedTopics || []), t])}
                    onRemove={t => updateResult("allowedTopics", (result.allowedTopics || []).filter(x => x !== t))}
                    placeholder="e.g. appointment availability, rescheduling"
                  />
                </div>
                <div>
                  <Label>Restricted Topics</Label>
                  <TagInput
                    tags={result.restrictedTopics || []}
                    onAdd={t => updateResult("restrictedTopics", [...(result.restrictedTopics || []), t])}
                    onRemove={t => updateResult("restrictedTopics", (result.restrictedTopics || []).filter(x => x !== t))}
                    placeholder="e.g. legal advice, unrelated financial matters"
                  />
                </div>
                <div>
                  <Label>Escalation Rules</Label>
                  <Textarea rows={3} value={result.escalationRules || ""} onChange={event => updateResult("escalationRules", event.target.value)} placeholder="e.g. Escalate when the user requests a human or if a policy issue is outside the agent's scope." />
                </div>
                <div>
                  <Label>Human Handoff Conditions</Label>
                  <Textarea rows={2} value={result.humanHandoffConditions || ""} onChange={event => updateResult("humanHandoffConditions", event.target.value)} placeholder="e.g. Transfer the user to a live agent when they say 'speak to a person' or if the issue is sensitive or escalated." />
                </div>
              </div>
              {result.suggestions.length > 0 && <div className="p-3 bg-[rgba(245,158,11,0.08)] border border-[rgba(245,158,11,0.2)] rounded-md"><p className="text-xs font-medium text-[#fbbf24]">Suggestions</p><ul className="mt-1 space-y-1 text-xs text-[#b4b8cc]">{result.suggestions.map(suggestion => <li key={suggestion}>- {suggestion}</li>)}</ul></div>}
              <div className="flex justify-end gap-2 pt-2">
                <button onClick={() => { setResult(null); void generate(mode || "generate"); }} className="px-3 py-2 text-sm text-[#b4b8cc] hover:text-white">Regenerate</button>
                <button onClick={() => onApply(result)} className="px-4 py-2 bg-[#6366f1] text-white text-sm rounded-md hover:bg-[#4f46e5]">Use / Apply</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function BasicsStep({ form, onChange, onGenerate }: StepProps) {
  return (
    <div className="space-y-6">
      <SectionHeader icon={Wand2} title="Agent Basics" subtitle="Define who your voice agent is, what it does, and how it should behave." />
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2 sm:col-span-1">
          <Label>Agent Name *</Label>
          <Input value={form.name} onChange={e => onChange({ name: e.target.value })} placeholder="e.g. Aria — Customer Support" />
        </div>
        <div className="col-span-2 sm:col-span-1">
          <Label>Agent Type</Label>
          <Select value={form.agentType} onChange={e => onChange({ agentType: e.target.value })}>
            <option value="customer-support">Customer Support</option>
            <option value="sales">Sales Assistant</option>
            <option value="onboarding">Onboarding Guide</option>
            <option value="technical">Technical Support</option>
            <option value="hr">HR & Recruiting</option>
            <option value="scheduling">Appointment Booking</option>
            <option value="information">Information Desk</option>
            <option value="custom">Custom</option>
          </Select>
        </div>
      </div>
      <div>
        <Label>Short Description</Label>
        <Input value={form.description} onChange={e => onChange({ description: e.target.value })} placeholder="One-line description of what this agent does" />
      </div>
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <Label className="mb-0">Purpose & Context</Label>
          <button onClick={onGenerate} className="flex items-center gap-1.5 px-3 py-1.5 bg-[rgba(99,102,241,0.16)] border border-[rgba(99,102,241,0.3)] rounded-md text-xs text-[#c4b5fd] hover:bg-[rgba(99,102,241,0.25)] transition-colors">
            <Sparkles className="w-3.5 h-3.5" /> Generate / Improve Prompt
          </button>
        </div>
        <Textarea
          rows={3} value={form.purpose}
          onChange={e => onChange({ purpose: e.target.value })}
          placeholder="Describe the agent's role, target audience, and what it's meant to accomplish..."
        />
      </div>
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <Label className="mb-0">System Instructions</Label>
          <span className="text-xs text-[#636680] font-mono">{form.systemInstructions.length} chars</span>
        </div>
        <Textarea
          rows={5} value={form.systemInstructions}
          onChange={e => onChange({ systemInstructions: e.target.value })}
          className="font-mono text-xs"
          placeholder="You are a helpful AI voice agent. Be concise and friendly..."
        />
        <p className="text-xs text-[#636680] mt-1.5">This is the core instruction prompt sent to the LLM. Be specific about role, constraints, and behaviors.</p>
      </div>
      <div>
        <Label>Confirmed Business Context</Label>
        <Textarea
          rows={4}
          value={form.businessContext}
          onChange={e => onChange({ businessContext: e.target.value })}
          placeholder="Owner-confirmed audience, products, services, and business rules"
        />
      </div>
      <div className="grid grid-cols-3 gap-4">
        <div>
          <Label>Personality</Label>
          <Select value={form.personality} onChange={e => onChange({ personality: e.target.value })}>
            {["Friendly", "Professional", "Casual", "Formal", "Technical", "Empathetic", "Persuasive", "Neutral"].map(p => (
              <option key={p} value={p.toLowerCase()}>{p}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Tone</Label>
          <Select value={form.tone} onChange={e => onChange({ tone: e.target.value })}>
            {["Warm", "Neutral", "Assertive", "Playful", "Serious", "Formal", "Casual"].map(t => (
              <option key={t} value={t.toLowerCase()}>{t}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Conversation Style</Label>
          <Select value={form.conversationStyle} onChange={e => onChange({ conversationStyle: e.target.value })}>
            {["Conversational", "Concise", "Detailed", "Guided", "Q&A", "Socratic"].map(s => (
              <option key={s} value={s.toLowerCase()}>{s}</option>
            ))}
          </Select>
        </div>
      </div>
      <div>
        <Label>Goals & Success Criteria</Label>
        <Textarea rows={2} value={form.goals} onChange={e => onChange({ goals: e.target.value })}
          placeholder="e.g. Resolve 80% of tier-1 support issues without escalation. Collect contact info. Schedule follow-ups." />
      </div>
    </div>
  );
}

function AIModelsStep({ form, onChange }: StepProps) {
  const sttModels = STT_PROVIDERS[form.sttProvider]?.models || [];
  const llmModels = LLM_PROVIDERS[form.llmProvider]?.models || [];
  const ttsModels = TTS_PROVIDERS[form.ttsProvider]?.models || [];

  return (
    <div className="space-y-8">
      <SectionHeader icon={Cpu} title="AI Model Pipeline" subtitle="Choose independent STT, LLM, and TTS providers. Mix and match for best cost-performance." />

      {/* STT */}
      <div className="p-4 bg-[#0a0d16] border border-[rgba(99,102,241,0.14)] rounded-xl">
        <div className="flex items-center gap-2 mb-4">
          <Mic className="w-4 h-4 text-[#a78bfa]" />
          <h4 className="text-sm font-semibold text-[#e2e4ef]" style={{ fontFamily: "Outfit, sans-serif" }}>Speech-to-Text (STT)</h4>
          <span className="ml-auto text-xs text-[#636680]">Transcribes user speech to text</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
          {Object.entries(STT_PROVIDERS).map(([id, p]) => (
            <ProviderCard key={id} id={id} name={p.name} badge={p.badge} selected={form.sttProvider === id}
              onClick={() => onChange({ sttProvider: id, sttModel: p.models[0]?.id || "" })} />
          ))}
        </div>
        <div>
          <Label>Model</Label>
          <Select value={form.sttModel} onChange={e => onChange({ sttModel: e.target.value })}>
            {sttModels.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </div>
      </div>

      {/* LLM */}
      <div className="p-4 bg-[#0a0d16] border border-[rgba(99,102,241,0.14)] rounded-xl">
        <div className="flex items-center gap-2 mb-4">
          <Brain className="w-4 h-4 text-[#6366f1]" />
          <h4 className="text-sm font-semibold text-[#e2e4ef]" style={{ fontFamily: "Outfit, sans-serif" }}>Language Model (LLM)</h4>
          <span className="ml-auto text-xs text-[#636680]">Generates intelligent responses</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
          {Object.entries(LLM_PROVIDERS).map(([id, p]) => (
            <ProviderCard key={id} id={id} name={p.name} badge={p.badge} selected={form.llmProvider === id}
              onClick={() => onChange({ llmProvider: id, llmModel: p.models[0]?.id || "" })} />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label>Model</Label>
            <Select value={form.llmModel} onChange={e => onChange({ llmModel: e.target.value })}>
              {llmModels.map(m => (
                <option key={m.id} value={m.id}>{m.name} ({m.context})</option>
              ))}
            </Select>
          </div>
          <div>
            <Label>Max Tokens</Label>
            <Input type="number" value={form.llmMaxTokens} min={64} max={4096}
              onChange={e => onChange({ llmMaxTokens: parseInt(e.target.value) || 512 })} />
          </div>
        </div>
        <div className="mt-4">
          <RangeSlider label="Temperature" value={form.llmTemperature} min={0} max={1} step={0.05}
            onChange={v => onChange({ llmTemperature: v })} />
          <p className="text-xs text-[#636680] mt-1">Lower = more focused. Higher = more creative.</p>
        </div>
      </div>

      {/* TTS */}
      <div className="p-4 bg-[#0a0d16] border border-[rgba(99,102,241,0.14)] rounded-xl">
        <div className="flex items-center gap-2 mb-4">
          <Volume2 className="w-4 h-4 text-[#34d399]" />
          <h4 className="text-sm font-semibold text-[#e2e4ef]" style={{ fontFamily: "Outfit, sans-serif" }}>Text-to-Speech (TTS)</h4>
          <span className="ml-auto text-xs text-[#636680]">Converts response text to voice</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
          {Object.entries(TTS_PROVIDERS).map(([id, p]) => (
            <ProviderCard key={id} id={id} name={p.name} badge={p.badge} selected={form.ttsProvider === id}
              onClick={() => {
                const firstModel = p.models[0]?.id || "";
                const firstVoice = p.voices[firstModel]?.[0]?.id || "";
                onChange({ ttsProvider: id, ttsModel: firstModel, voice: firstVoice });
              }} />
          ))}
        </div>
        <div>
          <Label>Model</Label>
          <Select value={form.ttsModel} onChange={e => {
            const newModel = e.target.value;
            const firstVoice = TTS_PROVIDERS[form.ttsProvider]?.voices[newModel]?.[0]?.id || "";
            onChange({ ttsModel: newModel, voice: firstVoice });
          }}>
            {ttsModels.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </div>
      </div>
    </div>
  );
}

function VoiceStep({ form, onChange }: StepProps) {
  const voices = TTS_PROVIDERS[form.ttsProvider]?.voices[form.ttsModel] || [];
  const [playingId, setPlayingId] = useState<string | null>(null);

  const handlePreview = (voiceId: string) => {
    setPlayingId(voiceId);
    setTimeout(() => setPlayingId(null), 2000);
  };

  const selectedVoice = voices.find(v => v.id === form.voice);

  return (
    <div className="space-y-6">
      <SectionHeader icon={Volume2} title="Voice Configuration" subtitle="Select a voice and fine-tune how your agent sounds." />

      <div className="p-3 bg-[rgba(99,102,241,0.08)] border border-[rgba(99,102,241,0.2)] rounded-lg flex items-center gap-2">
        <Info className="w-4 h-4 text-[#6366f1] flex-shrink-0" />
        <span className="text-xs text-[#b4b8cc]">
          Showing voices for <strong className="text-[#6366f1]">{TTS_PROVIDERS[form.ttsProvider]?.name}</strong> — {form.ttsModel}.
          Change TTS provider or model in the AI Models step.
        </span>
      </div>

      {/* Voice grid */}
      <div>
        <Label>Voice Selection</Label>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
          {voices.map(voice => (
            <div
              key={voice.id}
              onClick={() => onChange({ voice: voice.id })}
              className={cn(
                "relative p-3 rounded-lg border cursor-pointer transition-all group",
                form.voice === voice.id
                  ? "border-[#6366f1] bg-[rgba(99,102,241,0.12)]"
                  : "border-[rgba(99,102,241,0.14)] bg-[#111520] hover:border-[rgba(99,102,241,0.3)]"
              )}
            >
              <div className="flex items-start justify-between mb-1.5">
                <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0"
                  style={{ background: `hsl(${voice.name.charCodeAt(0) * 7 % 360}, 60%, 25%)`, color: `hsl(${voice.name.charCodeAt(0) * 7 % 360}, 80%, 75%)` }}>
                  {voice.name[0]}
                </div>
                {form.voice === voice.id && <Check className="w-3.5 h-3.5 text-[#6366f1]" />}
              </div>
              <p className="text-sm font-medium text-[#e2e4ef]">{voice.name}</p>
              <p className="text-xs text-[#636680]">{voice.gender} · {voice.accent}</p>
              <span className="text-xs text-[#3d4060] mt-0.5 block">{voice.style}</span>
              <button
                onClick={e => { e.stopPropagation(); handlePreview(voice.id); }}
                className={cn(
                  "absolute bottom-2 right-2 w-6 h-6 rounded flex items-center justify-center transition-all",
                  playingId === voice.id
                    ? "bg-[#6366f1] text-white"
                    : "bg-[#1a2030] text-[#636680] opacity-0 group-hover:opacity-100 hover:text-[#6366f1]"
                )}
              >
                {playingId === voice.id ? <PauseCircle className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
            </div>
          ))}
        </div>
        {selectedVoice && (
          <div className="mt-3 p-2.5 bg-[#0a0d16] border border-[rgba(99,102,241,0.14)] rounded-lg flex items-center gap-3">
            <div className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold"
              style={{ background: `hsl(${selectedVoice.name.charCodeAt(0) * 7 % 360}, 60%, 25%)`, color: `hsl(${selectedVoice.name.charCodeAt(0) * 7 % 360}, 80%, 75%)` }}>
              {selectedVoice.name[0]}
            </div>
            <div className="flex-1">
              <p className="text-sm text-[#e2e4ef] font-medium">{selectedVoice.name}</p>
              <p className="text-xs text-[#636680]">{selectedVoice.gender} · {selectedVoice.accent} · {selectedVoice.style}</p>
            </div>
            <button
              onClick={() => handlePreview(selectedVoice.id)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[rgba(99,102,241,0.15)] border border-[rgba(99,102,241,0.3)] text-[#a78bfa] text-xs rounded-md hover:bg-[rgba(99,102,241,0.25)] transition-colors"
            >
              {playingId === selectedVoice.id ? <><PauseCircle className="w-3 h-3" /> Playing...</> : <><Play className="w-3 h-3" /> Preview</>}
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label>Language</Label>
          <Select value={form.language} onChange={e => onChange({ language: e.target.value })}>
            {[
              ["en", "English"],["hi", "Hindi"],
            ].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </div>
        <div>
          <Label>Voice Style</Label>
          <Select value={form.voiceStyle} onChange={e => onChange({ voiceStyle: e.target.value })}>
            {["Conversational", "Newscast", "Customer Service", "Empathetic", "Cheerful", "Narration", "Whispering"].map(s => (
              <option key={s} value={s.toLowerCase()}>{s}</option>
            ))}
          </Select>
        </div>
      </div>

      <div className="space-y-5">
        <RangeSlider label="Speaking Speed" value={form.speakingSpeed} min={0.5} max={2.0} step={0.05} unit="×"
          onChange={v => onChange({ speakingSpeed: v })} />
        <RangeSlider label="Pitch" value={form.pitch} min={-20} max={20} step={1} unit=" st"
          onChange={v => onChange({ pitch: v })} />
      </div>
    </div>
  );
}

function KnowledgeStep({ form, onChange }: StepProps) {
  const [urlInput, setUrlInput] = useState("");
  const [faqQ, setFaqQ] = useState("");
  const [faqA, setFaqA] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const addSource = (type: KnowledgeSource["type"], name: string, value: string) => {
    const src: KnowledgeSource = { id: Date.now().toString(), type, name, value, status: "processing" };
    onChange({ knowledgeSources: [...form.knowledgeSources, src] });
    setTimeout(() => {
      onChange({
        knowledgeSources: form.knowledgeSources.concat(src).map(s =>
          s.id === src.id ? { ...s, status: "ready" } : s
        ),
      });
    }, 1500);
  };

  const removeSource = (id: string) => onChange({ knowledgeSources: form.knowledgeSources.filter(s => s.id !== id) });

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const fileName = file.name.toLowerCase();
    if (!fileName.endsWith(".txt") && !fileName.endsWith(".md")) return;

    addSource("document", file.name, await file.text());
  };

  return (
    <div className="space-y-6">
      <SectionHeader icon={BookOpen} title="Knowledge Base" subtitle="Connect documents, websites, and FAQs to give your agent contextual knowledge." />

      {/* File upload */}
      <div
        onClick={() => fileInputRef.current?.click()}
        className="border-2 border-dashed border-[rgba(99,102,241,0.25)] rounded-xl p-8 text-center hover:border-[rgba(99,102,241,0.5)] transition-colors cursor-pointer group"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".txt,.md"
          onChange={handleFileChange}
          className="hidden"
        />
        <div className="w-12 h-12 rounded-xl bg-[rgba(99,102,241,0.1)] flex items-center justify-center mx-auto mb-3 group-hover:bg-[rgba(99,102,241,0.2)] transition-colors">
          <Upload className="w-5 h-5 text-[#6366f1]" />
        </div>
        <p className="text-sm text-[#e2e4ef] font-medium mb-1">Drop files here or click to upload</p>
        <p className="text-xs text-[#636680]">TXT or Markdown files</p>
      </div>

      {/* URL */}
      <div>
        <Label>Add Website or URL</Label>
        <div className="flex gap-2">
          <Input
            value={urlInput} onChange={e => setUrlInput(e.target.value)}
            placeholder="https://docs.example.com or https://yoursite.com/help"
            onKeyDown={e => { if (e.key === "Enter" && urlInput.trim()) { addSource("url", urlInput, urlInput); setUrlInput(""); } }}
          />
          <button
            onClick={() => { if (urlInput.trim()) { addSource("url", urlInput, urlInput); setUrlInput(""); } }}
            className="px-3 py-2 bg-[rgba(99,102,241,0.15)] border border-[rgba(99,102,241,0.3)] text-[#a78bfa] rounded-md text-sm hover:bg-[rgba(99,102,241,0.25)] transition-colors whitespace-nowrap"
          >
            Add URL
          </button>
        </div>
      </div>

      {/* FAQ */}
      <div>
        <Label>Add FAQ Pair</Label>
        <div className="space-y-2">
          <Input value={faqQ} onChange={e => setFaqQ(e.target.value)} placeholder="Question: What are your hours?" />
          <div className="flex gap-2">
            <Input value={faqA} onChange={e => setFaqA(e.target.value)} placeholder="Answer: We're open 9am–5pm Monday through Friday." />
            <button
              onClick={() => { if (faqQ && faqA) { addSource("faq", faqQ, faqA); setFaqQ(""); setFaqA(""); } }}
              className="px-3 py-2 bg-[rgba(99,102,241,0.15)] border border-[rgba(99,102,241,0.3)] text-[#a78bfa] rounded-md text-sm hover:bg-[rgba(99,102,241,0.25)] transition-colors whitespace-nowrap"
            >
              Add FAQ
            </button>
          </div>
        </div>
      </div>

      {/* Source list */}
      {form.knowledgeSources.length > 0 && (
        <div>
          <Label>Connected Sources ({form.knowledgeSources.length})</Label>
          <div className="space-y-2">
            {form.knowledgeSources.map(src => {
              const icons = { document: FileText, url: Link, faq: Hash };
              const Icon = icons[src.type];
              return (
                <div key={src.id} className="flex items-center gap-3 p-3 bg-[#0a0d16] border border-[rgba(99,102,241,0.14)] rounded-lg">
                  <div className="w-7 h-7 rounded bg-[#1a2030] flex items-center justify-center flex-shrink-0">
                    <Icon className="w-3.5 h-3.5 text-[#6366f1]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-[#e2e4ef] truncate">{src.name}</p>
                    <span className="text-xs text-[#636680] capitalize">{src.type}</span>
                  </div>
                  <span className={cn("text-xs font-mono px-1.5 py-0.5 rounded",
                    src.status === "ready" ? "text-[#22c55e] bg-[#071a12]" :
                    src.status === "processing" ? "text-[#f59e0b] bg-[#1c1a08]" :
                    "text-[#ef4444] bg-[#1a0808]"
                  )}>
                    {src.status}
                  </span>
                  <button onClick={() => removeSource(src.id)} className="text-[#3d4060] hover:text-[#ef4444] transition-colors">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function ConversationStep({ form, onChange }: StepProps) {
  return (
    <div className="space-y-6">
      <SectionHeader icon={MessageSquare} title="Conversation Settings" subtitle="Control how your agent starts, responds, and ends conversations." />
      <div>
        <Label>Greeting Message</Label>
        <Textarea rows={2} value={form.greeting} onChange={e => onChange({ greeting: e.target.value })}
          placeholder="Hi there! How can I help you today?" />
        <p className="text-xs text-[#636680] mt-1">Spoken when a new conversation starts.</p>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label>Fallback Behavior</Label>
          <Select value={form.fallbackBehavior} onChange={e => onChange({ fallbackBehavior: e.target.value })}>
            <option value="ask-again">Ask to Repeat</option>
            <option value="rephrase">Ask to Rephrase</option>
            <option value="escalate">Escalate to Human</option>
            <option value="end">End Conversation</option>
          </Select>
        </div>
        <div>
          <Label>Interruption Handling</Label>
          <Select value={form.interruptionHandling} onChange={e => onChange({ interruptionHandling: e.target.value })}>
            <option value="pause-and-listen">Pause & Listen</option>
            <option value="finish-then-listen">Finish Speaking First</option>
            <option value="immediate">Immediately Stop</option>
            <option value="ignore">Ignore</option>
          </Select>
        </div>
      </div>
      <div>
        <Label>Fallback Message</Label>
        <Input value={form.fallbackMessage} onChange={e => onChange({ fallbackMessage: e.target.value })}
          placeholder="I'm sorry, I didn't catch that. Could you say that again?" />
      </div>
      <div className="space-y-5">
        <RangeSlider label="Response Delay" value={form.responseDelayMs} min={0} max={1000} step={50} unit=" ms"
          onChange={v => onChange({ responseDelayMs: v })} />
        <RangeSlider label="Silence Timeout" value={form.silenceTimeoutSec} min={3} max={30} step={1} unit=" sec"
          onChange={v => onChange({ silenceTimeoutSec: v })} />
        <RangeSlider label="Max Conversation Duration" value={form.maxConversationMin} min={1} max={60} step={1} unit=" min"
          onChange={v => onChange({ maxConversationMin: v })} />
      </div>
      <div>
        <Label>End-of-Conversation Message</Label>
        <Input value={form.endMessage} onChange={e => onChange({ endMessage: e.target.value })}
          placeholder="Thanks for calling. Have a great day!" />
      </div>
    </div>
  );
}

function ToolsStep({ form, onChange }: StepProps) {
  const toggle = (toolId: string) => {
    const enabled = form.enabledTools.includes(toolId)
      ? form.enabledTools.filter(t => t !== toolId)
      : [...form.enabledTools, toolId];
    onChange({ enabledTools: enabled });
  };

  return (
    <div className="space-y-6">
      <SectionHeader icon={Wrench} title="Tools & Integrations" subtitle="Connect external services your agent can use during conversations." />
      <div className="grid grid-cols-1 gap-3">
        {AVAILABLE_TOOLS.map(tool => {
          const enabled = form.enabledTools.includes(tool.id);
          const Icon = tool.icon;
          return (
            <div key={tool.id} className={cn(
              "flex items-center gap-4 p-4 rounded-xl border transition-all cursor-pointer",
              enabled
                ? "border-[rgba(99,102,241,0.3)] bg-[rgba(99,102,241,0.06)]"
                : "border-[rgba(99,102,241,0.1)] bg-[#0a0d16] hover:border-[rgba(99,102,241,0.2)]"
            )} onClick={() => toggle(tool.id)}>
              <div className={cn(
                "w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors",
                enabled ? "bg-[rgba(99,102,241,0.2)]" : "bg-[#1a2030]"
              )}>
                <Icon className={cn("w-4 h-4", enabled ? "text-[#a78bfa]" : "text-[#636680]")} />
              </div>
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium text-[#e2e4ef]">{tool.name}</p>
                  {tool.badge && (
                    <span className="text-xs px-1.5 py-0.5 bg-[rgba(99,102,241,0.15)] text-[#6366f1] rounded">{tool.badge}</span>
                  )}
                </div>
                <p className="text-xs text-[#636680] mt-0.5">{tool.description}</p>
              </div>
              <Toggle checked={enabled} onChange={() => toggle(tool.id)} />
            </div>
          );
        })}
      </div>
      {form.enabledTools.length > 0 && (
        <div className="p-3 bg-[rgba(99,102,241,0.06)] border border-[rgba(99,102,241,0.2)] rounded-lg">
          <p className="text-xs text-[#b4b8cc]">
            <strong className="text-[#a78bfa]">{form.enabledTools.length} tool{form.enabledTools.length > 1 ? "s" : ""} enabled.</strong>{" "}
            Configure API keys and credentials in your project settings before publishing.
          </p>
        </div>
      )}
    </div>
  );
}

function MemoryStep({ form, onChange }: StepProps) {
  return (
    <div className="space-y-6">
      <SectionHeader icon={Brain} title="Memory Configuration" subtitle="Control what your agent remembers within and across conversations." />
      <div>
        <Label>Conversation Memory Type</Label>
        <div className="grid grid-cols-3 gap-2 mt-2">
          {[
            { id: "none", label: "None", desc: "No memory between turns" },
            { id: "short-term", label: "Short-term", desc: "Current conversation only" },
            { id: "long-term", label: "Long-term", desc: "Across all conversations" },
          ].map(type => (
            <button key={type.id} onClick={() => onChange({ memoryType: type.id })}
              className={cn(
                "p-3 rounded-lg border text-left transition-all",
                form.memoryType === type.id
                  ? "border-[#6366f1] bg-[rgba(99,102,241,0.12)]"
                  : "border-[rgba(99,102,241,0.14)] bg-[#111520] hover:border-[rgba(99,102,241,0.3)]"
              )}>
              <p className="text-sm font-medium text-[#e2e4ef]">{type.label}</p>
              <p className="text-xs text-[#636680] mt-0.5">{type.desc}</p>
              {form.memoryType === type.id && <Check className="w-3.5 h-3.5 text-[#6366f1] mt-1.5" />}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-4 p-4 bg-[#0a0d16] border border-[rgba(99,102,241,0.14)] rounded-xl">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-[#e2e4ef]">Persistent Memory</p>
            <p className="text-xs text-[#636680] mt-0.5">Remember context across sessions for returning users</p>
          </div>
          <Toggle checked={form.persistentMemory} onChange={v => onChange({ persistentMemory: v })} />
        </div>
        <div className="border-t border-[rgba(99,102,241,0.1)] pt-4 flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-[#e2e4ef]">User-Specific Memory</p>
            <p className="text-xs text-[#636680] mt-0.5">Store individual preferences, name, past issues</p>
          </div>
          <Toggle checked={form.userMemory} onChange={v => onChange({ userMemory: v })} />
        </div>
      </div>
      {(form.persistentMemory || form.userMemory) && (
        <div>
          <Label>Memory Retention Period</Label>
          <Select value={form.retentionDays.toString()} onChange={e => onChange({ retentionDays: parseInt(e.target.value) })}>
            <option value="1">1 day</option>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="365">1 year</option>
            <option value="0">Forever</option>
          </Select>
        </div>
      )}
      <div className="p-3 bg-[rgba(167,139,250,0.06)] border border-[rgba(167,139,250,0.2)] rounded-lg">
        <p className="text-xs text-[#b4b8cc]">
          Memory data is encrypted at rest and in transit. Users can request data deletion per GDPR/CCPA.
        </p>
      </div>
    </div>
  );
}

function SecurityStep({ form, onChange, onGenerate }: StepProps) {
  return (
    <div className="space-y-6">
      <SectionHeader icon={Shield} title="Security & Guardrails" subtitle="Define what your agent can and cannot discuss, and how to handle edge cases." />
      {onGenerate && (
        <div className="flex justify-end">
          <button
            onClick={onGenerate}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[rgba(99,102,241,0.16)] border border-[rgba(99,102,241,0.3)] rounded-md text-xs text-[#c4b5fd] hover:bg-[rgba(99,102,241,0.25)] transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" /> Generate with AI
          </button>
        </div>
      )}
      <div>
        <Label>Allowed Topics</Label>
        <TagInput
          tags={form.allowedTopics}
          onAdd={t => onChange({ allowedTopics: [...form.allowedTopics, t] })}
          onRemove={t => onChange({ allowedTopics: form.allowedTopics.filter(x => x !== t) })}
          placeholder="e.g. billing, product features, account settings (press Enter)"
        />
        <p className="text-xs text-[#636680] mt-1">Leave empty to allow all topics not in the restricted list.</p>
      </div>
      <div>
        <Label>Restricted Topics</Label>
        <TagInput
          tags={form.restrictedTopics}
          onAdd={t => onChange({ restrictedTopics: [...form.restrictedTopics, t] })}
          onRemove={t => onChange({ restrictedTopics: form.restrictedTopics.filter(x => x !== t) })}
          placeholder="e.g. competitors, politics, medical advice (press Enter)"
        />
      </div>
      <div>
        <Label>Escalation Rules</Label>
        <Textarea rows={3} value={form.escalationRules} onChange={e => onChange({ escalationRules: e.target.value })}
          placeholder="e.g. Escalate to human agent if user mentions billing dispute over $500, expresses frustration 3+ times, or requests to speak with a person." />
      </div>
      <div>
        <Label>Human Handoff Conditions</Label>
        <Textarea rows={2} value={form.humanHandoffConditions} onChange={e => onChange({ humanHandoffConditions: e.target.value })}
          placeholder="e.g. Transfer call if user says 'speak to agent' or 'human' or 'manager'" />
      </div>
      <div className="space-y-4 p-4 bg-[#0a0d16] border border-[rgba(99,102,241,0.14)] rounded-xl">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-[#e2e4ef]">Require Confirmation for Actions</p>
            <p className="text-xs text-[#636680] mt-0.5">Ask user to confirm before booking, submitting, or changing data</p>
          </div>
          <Toggle checked={form.requireConfirmation} onChange={v => onChange({ requireConfirmation: v })} />
        </div>
        <div className="border-t border-[rgba(99,102,241,0.1)] pt-4 flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-[#e2e4ef]">GDPR Compliant Mode</p>
            <p className="text-xs text-[#636680] mt-0.5">Add consent disclosure, enable data deletion requests</p>
          </div>
          <Toggle checked={form.gdprCompliant} onChange={v => onChange({ gdprCompliant: v })} />
        </div>
      </div>
    </div>
  );
}

function TestStep({ form, agentId, accessToken, showConfiguredGreeting = true, allowImageAttachments = false, active = true, interactionMode, onInteractionModeChange }: {
  form: AgentForm;
  agentId?: string;
  accessToken: string;
  showConfiguredGreeting?: boolean;
  allowImageAttachments?: boolean;
  active?: boolean;
  interactionMode?: InteractionMode;
  onInteractionModeChange?: (mode: InteractionMode) => void;
}) {
  const [messages, setMessages] = useState<TestMessage[]>([]);
  const [input, setInput] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [recordingError, setRecordingError] = useState("");
  const [attachmentError, setAttachmentError] = useState("");
  const [imageFiles, setImageFiles] = useState<TestImageAttachment[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [sessionActive, setSessionActive] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<TestSpeechRecognition | null>(null);
  const imagePreviewUrlsRef = useRef(new Set<string>());

  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);
  useEffect(() => () => recognitionRef.current?.abort(), []);
  useEffect(() => {
    if (active) return;
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    setIsRecording(false);
  }, [active]);
  useEffect(() => () => {
    for (const previewUrl of imagePreviewUrlsRef.current) URL.revokeObjectURL(previewUrl);
    imagePreviewUrlsRef.current.clear();
  }, []);

  const startSession = () => {
    setSessionActive(true);
    setMessages(showConfiguredGreeting
      ? [{ id: "0", role: "agent", content: form.greeting || "Hi! How can I help you today?", timestamp: new Date().toISOString() }]
      : []);
  };

  const sendMessage = async (text: string, selectedImages = imageFiles) => {
    if ((!text.trim() && selectedImages.length === 0) || isProcessing) return;
    const message = text.trim() || "Please describe this image.";
    const history = chatHistoryFromTranscript(messages);
    const userMsg: TestMessage = {
      id: Date.now().toString(),
      role: "user",
      content: message,
      timestamp: new Date().toISOString(),
      images: selectedImages.map(({ file, previewUrl }) => ({ name: file.name, previewUrl })),
    };
    setMessages(prev => [...prev, userMsg]);
    setInput("");
    setImageFiles([]);
    setAttachmentError("");
    setRecordingError("");
    setIsProcessing(true);
    if (!agentId) {
      setMessages(prev => [...prev, { id: (Date.now() + 1).toString(), role: "agent", content: "Save this draft before testing it.", timestamp: new Date().toISOString() }]);
      setIsProcessing(false);
      return;
    }
    try {
      const data = await apiRequest("/chat", {
        method: "POST",
        accessToken,
        body: JSON.stringify({
          agent_id: agentId,
          message,
          history,
          ...(interactionMode ? { interaction_mode: interactionMode } : {}),
          images: await Promise.all(selectedImages.map(async ({ file }) => ({
            mime_type: file.type,
            data: await fileToBase64(file),
          }))),
        }),
      });
      setMessages(prev => [...prev, { id: (Date.now() + 1).toString(), role: "agent", content: data.response, timestamp: new Date().toISOString() }]);
    } catch (error) {
      console.error("Chat request failed:", error);
      setMessages(prev => [...prev, { id: (Date.now() + 1).toString(), role: "agent", content: error instanceof Error ? error.message : "Chat request failed", timestamp: new Date().toISOString() }]);
    } finally {
      setIsProcessing(false);
    }
  };

  const selectImages = (files: File[]) => {
    const additions: TestImageAttachment[] = [];
    let error = "";
    for (const file of files) {
      if (imageFiles.length + additions.length >= MAX_TEST_IMAGES_PER_MESSAGE) {
        error = `Attach up to ${MAX_TEST_IMAGES_PER_MESSAGE} images per message.`;
        break;
      }
      if (!TEST_IMAGE_TYPES.has(file.type)) {
        error = "Choose PNG, JPEG, or WebP images.";
        continue;
      }
      if (file.size > MAX_TEST_IMAGE_SIZE_BYTES) {
        error = "Each image must be 8 MB or smaller.";
        continue;
      }
      const previewUrl = URL.createObjectURL(file);
      imagePreviewUrlsRef.current.add(previewUrl);
      additions.push({ file, previewUrl });
    }
    if (error) setAttachmentError(error);
    else setAttachmentError("");
    if (additions.length) setImageFiles(current => [...current, ...additions]);
  };

  const removeSelectedImage = (previewUrl: string) => {
    URL.revokeObjectURL(previewUrl);
    imagePreviewUrlsRef.current.delete(previewUrl);
    setImageFiles(current => current.filter(image => image.previewUrl !== previewUrl));
  };

  const reset = () => {
    for (const previewUrl of imagePreviewUrlsRef.current) URL.revokeObjectURL(previewUrl);
    imagePreviewUrlsRef.current.clear();
    setMessages([]);
    setImageFiles([]);
    setSessionActive(false);
    setIsProcessing(false);
    setIsRecording(false);
  };

  const toggleRecording = () => {
    if (isRecording) {
      recognitionRef.current?.stop();
      return;
    }

    const speechWindow = window as TestSpeechRecognitionWindow;
    const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setRecordingError("Speech recognition is not supported in this browser. Type your message instead.");
      return;
    }

    const recognition = new Recognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = navigator.language || "en-US";
    recognition.onstart = () => {
      setRecordingError("");
      setIsRecording(true);
    };
    recognition.onresult = event => {
      const spokenText = Array.from(event.results)
        .map(result => result[0].transcript)
        .join(" ")
        .trim();
      if (spokenText) void sendMessage(spokenText);
    };
    recognition.onerror = () => {
      setRecordingError("Speech recognition failed. Try again or type your message.");
      setIsRecording(false);
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setIsRecording(false);
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setIsRecording(false);
      setRecordingError("Could not start speech recognition. Try again or type your message.");
    }
  };

  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-background px-0 py-0 text-foreground sm:px-5 sm:py-5" style={{ fontFamily: "DM Sans, sans-serif" }}>
      <section className="mx-auto flex min-h-[calc(100vh-3.5rem)] w-full max-w-5xl flex-col overflow-hidden bg-card shadow-sm sm:min-h-[calc(100vh-6rem)] sm:rounded-xl sm:border sm:border-border">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#1e3a8a] bg-[#172554] px-4 py-3 text-white sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <img src={form.logoDataUrl || "/favicon.svg"} alt={form.logoDataUrl ? `${form.name} logo` : "VoxAgent"} className="h-11 w-11 shrink-0 rounded-full bg-white object-contain" />
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-white sm:text-lg" style={{ fontFamily: "Outfit, sans-serif" }}>VoxAgent</h2>
              <p className="truncate text-xs text-blue-100/80">{form.name || "Agent testing"}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-xs text-blue-100" role="status">
            {isRecording ? <span className="h-2 w-2 animate-pulse rounded-full bg-[#dc2626]" /> : isProcessing ? <span className="h-2 w-2 animate-pulse rounded-full bg-chart-5" /> : <span className={`h-2 w-2 rounded-full ${sessionActive ? "bg-blue-300" : "bg-blue-100/50"}`} />}
            <span className={isRecording ? "text-[11px] sm:text-xs" : "hidden text-[11px] sm:inline sm:text-xs"}>{isRecording ? "Listening" : isProcessing ? "Responding" : sessionActive ? "Active" : "Ready"}</span>
          </div>
        </header>

        {interactionMode && onInteractionModeChange && (
          <div className="flex justify-end border-b border-border bg-card px-3 py-2 sm:px-5">
            <div className="inline-flex rounded-md border border-border p-1" role="group" aria-label="Interaction mode">
              {(["voice", "chat"] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={interactionMode === mode}
                  disabled={isProcessing}
                  onClick={() => onInteractionModeChange(mode)}
                  className={`rounded px-2.5 py-1.5 text-xs font-medium capitalize disabled:opacity-40 ${interactionMode === mode ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
        {!sessionActive ? (
          <div className="flex flex-1 items-center justify-center px-4 py-10">
            <button type="button" onClick={startSession} className="min-w-40 rounded-md bg-[#1d4ed8] px-8 py-4 text-base font-semibold text-white shadow-lg transition-colors hover:bg-[#1e40af]">
              Start Test Session
            </button>
          </div>
        ) : (
          <>
            <div className="min-h-[18rem] flex-1 space-y-3 overflow-y-auto bg-[#efeae2] px-3 py-5 sm:px-7 sm:py-7" aria-live="polite" aria-label="Conversation">
              {messages.map(msg => (
                <div key={msg.id} className={`flex items-start gap-2 ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                  {msg.role === "agent" && <img src={form.logoDataUrl || "/favicon.svg"} alt="" className="mt-1 h-7 w-7 shrink-0 rounded-full bg-[#dbeafe] object-contain" />}
                  <div className={`w-fit max-w-[88%] rounded-xl border px-3.5 py-2.5 shadow-sm sm:max-w-[75%] sm:px-4 ${msg.role === "user"
                    ? "rounded-tr-sm border-[#bfdbfe] bg-[#dbeafe] text-[#172554]"
                    : "rounded-tl-sm border-white bg-white text-[#172554]"}`}>
                    <p className="whitespace-pre-wrap break-words text-sm leading-6">{msg.content}</p>
                    {msg.images && msg.images.length > 0 && (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        {msg.images.map(image => (
                          <img key={image.previewUrl} src={image.previewUrl} alt={`Attached image: ${image.name}`} title={image.name} className="max-h-36 max-w-full rounded-md object-contain" />
                        ))}
                      </div>
                    )}
                    <p className="mt-1 text-right text-[10px] text-slate-600">
                      {[msg.role === "agent" ? "Agent" : "", new Date(msg.timestamp).toLocaleString([], { dateStyle: "short", timeStyle: "short" })].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                </div>
              ))}
              {isProcessing && (
                <div className="mr-auto w-fit rounded-xl rounded-tl-sm border border-white bg-white px-4 py-3 text-xs text-slate-600 shadow-sm" role="status">
                  {recordingError || "Preparing your response..."}
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            <div className="shrink-0 border-t border-[#d6d3d1] bg-[#f8fafc] px-3 py-3 sm:px-5">
              {allowImageAttachments && imageFiles.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {imageFiles.map(image => (
                    <div key={image.previewUrl} className="relative h-16 w-16">
                      <img src={image.previewUrl} alt={`Preview: ${image.file.name}`} className="h-full w-full rounded-md object-cover" />
                      <button type="button" onClick={() => removeSelectedImage(image.previewUrl)} aria-label={`Remove ${image.file.name}`} title="Remove image" className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[#1a2030] text-white">
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <form onSubmit={event => { event.preventDefault(); void sendMessage(input); }} className="flex items-end gap-1.5 sm:gap-2">
                <div className="flex min-h-12 min-w-0 flex-1 items-end gap-1 rounded-3xl bg-white px-2 shadow-sm ring-1 ring-[#cbd5e1] sm:px-3">
                  {allowImageAttachments && (
                    <>
                      <input ref={imageInputRef} type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" className="hidden" onChange={event => {
                        selectImages(Array.from(event.currentTarget.files || []));
                        event.currentTarget.value = "";
                      }} multiple />
                      <button type="button" onClick={() => imageInputRef.current?.click()} disabled={isProcessing || imageFiles.length >= MAX_TEST_IMAGES_PER_MESSAGE} aria-label="Attach image" title="Attach image" className="mb-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#64748b] hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
                        <Paperclip className="h-5 w-5" aria-hidden="true" />
                      </button>
                    </>
                  )}
                  <textarea rows={1} value={input} onChange={event => setInput(event.target.value)} onKeyDown={event => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }} disabled={isRecording || isProcessing} placeholder={isRecording ? "Listening..." : "Type a message"} aria-label="Type a message" className="max-h-32 min-h-12 min-w-0 flex-1 resize-y bg-transparent px-2 py-3 text-sm leading-5 text-[#172554] outline-none placeholder:text-[#64748b] disabled:cursor-not-allowed disabled:opacity-50" />
                </div>
                <button type="button" onClick={toggleRecording} disabled={isProcessing} aria-label={isRecording ? "Stop listening" : "Start speaking"} title={isRecording ? "Stop listening" : "Start speaking"} className={`mb-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${isRecording ? "bg-[#fee2e2] text-[#b91c1c]" : "bg-white text-[#1d4ed8] hover:bg-[#eff6ff]"}`}>
                  {isRecording ? <StopCircle className="h-5 w-5" aria-hidden="true" /> : <Mic className="h-5 w-5" aria-hidden="true" />}
                </button>
                <button type="submit" disabled={(!input.trim() && imageFiles.length === 0) || isProcessing} aria-label="Send message" title="Send message" className="mb-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#1d4ed8] text-white transition-colors hover:bg-[#1e40af] disabled:cursor-not-allowed disabled:opacity-40">
                  <Send className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
              {attachmentError && <p role="alert" className="mt-2 px-2 text-xs text-[#b91c1c]">{attachmentError}</p>}
            </div>
          </>
        )}
        

        <div className="flex shrink-0 flex-col items-center gap-3 border-t border-[#d6d3d1] bg-[#f8fafc] px-4 py-4">
          <p aria-live="polite" className="min-h-5 text-center text-sm text-[#475569]">
            {recordingError || attachmentError || (sessionActive ? "Speak or type naturally to test your agent." : "Ready to begin.")}
          </p>
          {sessionActive && (
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button type="button" onClick={reset} aria-label="Start a new test conversation" title="Start a new test conversation" className="flex h-10 items-center gap-2 rounded-full border border-[#fecaca] bg-[#fef2f2] px-4 text-sm font-medium text-[#b91c1c] transition-colors hover:bg-[#fee2e2]">
                <X className="h-4 w-4" aria-hidden="true" />
                New Conversation
              </button>
            </div>
          )}
        </div>
        </div>
      </section>
    </main>
  );
}

interface VoiceSelectionOption {
  key: string;
  providerId: string;
  providerName: string;
  model: string;
  voice: string;
}

function VoiceSelectionStep({
  form,
  providerCatalog,
  saving,
  error,
  onSelect,
  onContinue,
}: {
  form: AgentForm;
  providerCatalog: ProviderCatalog | null;
  saving: boolean;
  error: string;
  onSelect: (option: VoiceSelectionOption) => void;
  onContinue: () => void;
}) {
  const options = (providerCatalog?.tts || []).flatMap(provider =>
    (provider.models || []).flatMap(model => (provider.voices || []).map(voice => ({
      key: `${provider.id}::${model}::${voice}`,
      providerId: provider.id,
      providerName: provider.name,
      model,
      voice,
    }))),
  );
  const selected = options.find(option =>
    option.providerId === form.ttsProvider && option.model === form.ttsModel && option.voice === form.voice,
  );

  return (
    <section className="space-y-5 rounded-xl border border-[rgba(99,102,241,0.18)] bg-[#0d1018] p-5 sm:p-7">
      <div>
        <h2 className="text-lg font-semibold text-[#e2e4ef]">Choose an agent voice</h2>
        <p className="mt-1 text-sm text-[#8b8da3]">Select a voice supplied by the configured TTS providers.</p>
      </div>
      {!providerCatalog ? (
        <p className="text-sm text-[#8b8da3]" role="status">Loading supported voices...</p>
      ) : options.length === 0 ? (
        <p className="text-sm text-[#fca5a5]" role="alert">No configured TTS voices are currently available.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {options.map(option => {
            const isSelected = selected?.key === option.key;
            return (
              <button
                key={option.key}
                type="button"
                onClick={() => onSelect(option)}
                aria-pressed={isSelected}
                className={cn(
                  "flex items-start gap-3 rounded-lg border p-4 text-left transition-colors",
                  isSelected
                    ? "border-[#38bdf8] bg-[rgba(56,189,248,0.1)]"
                    : "border-[rgba(99,102,241,0.18)] bg-[#111520] hover:border-[rgba(56,189,248,0.45)]",
                )}
              >
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[rgba(56,189,248,0.14)] text-sm font-semibold text-[#7dd3fc]">
                  {option.voice.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-[#e2e4ef]">{option.voice}</span>
                  <span className="mt-1 block text-xs text-[#8b8da3]">{option.providerName} · {option.model}</span>
                  <span className="mt-1 block text-xs text-[#636680]">Agent language: {form.language || "Not specified"}</span>
                </span>
                {isSelected && <Check className="h-4 w-4 shrink-0 text-[#38bdf8]" />}
              </button>
            );
          })}
        </div>
      )}
      <p className="text-xs text-[#636680]">Continuing saves a draft and opens the tester. It does not publish the assistant or connect it to a phone.</p>
      {error && <p role="alert" className="text-sm text-[#f87171]">{error}</p>}
      <button
        type="button"
        onClick={onContinue}
        disabled={!selected || saving}
        className="rounded-md bg-[#0284c7] px-4 py-2 text-sm font-medium text-white hover:bg-[#0369a1] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? "Saving draft..." : "Save draft and continue to testing"}
      </button>
    </section>
  );
}

function VoiceAgentWorkspace({
  agent,
  profile: initialProfile,
  sessionId,
  startInTesting,
  openReviewOnMount,
  interactionMode,
  onInteractionModeChange,
  active,
  accessToken,
  providerCatalog,
  onBack,
  onReviewConversation,
  onSave,
  onPublish,
  onEnsureLogo,
}: {
  agent: Agent;
  profile: BusinessProfile;
  sessionId: string;
  startInTesting: boolean;
  openReviewOnMount: boolean;
  interactionMode: InteractionMode;
  onInteractionModeChange: (mode: InteractionMode) => void;
  active: boolean;
  accessToken: string;
  providerCatalog: ProviderCatalog | null;
  onBack: () => void;
  onReviewConversation: () => void;
  onSave: (
    sessionId: string,
    agent: Agent,
    form: AgentForm,
    profile: BusinessProfile,
  ) => Promise<{ agent: Agent; profile: BusinessProfile }>;
  onPublish: (agent: Agent, form: AgentForm) => Promise<Agent>;
  onEnsureLogo: (agent: Agent, form: AgentForm, regenerate?: boolean) => Promise<Agent>;
}) {
  const [form, setForm] = useState(() => formFromAgent(agent));
  const [profile, setProfile] = useState(initialProfile);
  const [stage, setStage] = useState<"voice-selection" | "testing">(() => startInTesting ? "testing" : "voice-selection");
  const [reviewOpen, setReviewOpen] = useState(openReviewOnMount);
  const [saving, setSaving] = useState(false);
  const [previewSaving, setPreviewSaving] = useState(false);
  const [voicePreviewOpen, setVoicePreviewOpen] = useState(false);
  const [error, setError] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [publishMessage, setPublishMessage] = useState("");
  const [publishSucceeded, setPublishSucceeded] = useState(false);
  const [logoSaving, setLogoSaving] = useState(false);
  const [logoError, setLogoError] = useState("");
  const publishInFlightRef = useRef(false);
  const saveInFlightRef = useRef(false);

  useEffect(() => {
    if (stage !== "testing" || form.logoDataUrl || agent.logoDataUrl) return;
    setLogoSaving(true);
    setLogoError("");
    void onEnsureLogo(agent, form).then(saved => {
      setForm(formFromAgent(saved));
    }).catch(() => {
      setLogoError("Logo generation or saving failed. Testing is still available.");
    }).finally(() => {
      setLogoSaving(false);
    });
  }, [stage, agent.id, agent.logoDataUrl, form.logoDataUrl, onEnsureLogo]);

  useEffect(() => {
    if (agent.logoDataUrl) {
      setForm(current => current.logoDataUrl === agent.logoDataUrl
        ? current
        : { ...current, logoDataUrl: agent.logoDataUrl });
    }
  }, [agent.logoDataUrl]);

  const updateProfile = (field: typeof editableProfileFields[number], value: string) => {
    setProfile(current => ({
      ...current,
      [field]: listProfileFields.has(field)
        ? value.split("\n").map(item => item.trim()).filter(Boolean)
        : value.trim() || null,
    } as BusinessProfile));
  };
  const updateConfiguration = (
    field: "name" | "description" | "purpose" | "goals" | "personality" | "tone" | "language" | "businessContext" | "escalationRules" | "humanHandoffConditions" | "greeting" | "fallbackMessage" | "endMessage" | "systemInstructions",
    value: string,
  ) => setForm(current => ({ ...current, [field]: value }));

  const saveReview = async () => {
    if (saveInFlightRef.current || publishInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setError("");
    try {
      const saved = await onSave(sessionId, agent, form, profile);
      setForm(formFromAgent(saved.agent));
      setProfile(saved.profile);
      if (openReviewOnMount) setStage("voice-selection");
      setReviewOpen(false);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Information could not be saved.");
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const publishAgent = async () => {
    if (publishInFlightRef.current || saveInFlightRef.current || agent.status === "published") return;
    publishInFlightRef.current = true;
    saveInFlightRef.current = true;
    setPublishing(true);
    setPublishMessage("");
    setPublishSucceeded(false);
    try {
      const publishedAgent = await onPublish(agent, form);
      setForm(formFromAgent(publishedAgent));
      setPublishMessage("Published and added to your agent list. Publishing does not connect the assistant to a phone or another external channel.");
      setPublishSucceeded(true);
    } catch (publishError) {
      setPublishMessage(publishError instanceof Error ? publishError.message : "Agent could not be published.");
    } finally {
      saveInFlightRef.current = false;
      publishInFlightRef.current = false;
      setPublishing(false);
    }
  };

  const republishAgent = async () => {
    if (publishInFlightRef.current || saveInFlightRef.current || agent.status !== "published") return;
    publishInFlightRef.current = true;
    saveInFlightRef.current = true;
    setPublishing(true);
    setPublishMessage("");
    setPublishSucceeded(false);
    setError("");
    try {
      const saved = await onSave(
        sessionId,
        agent,
        { ...form, status: "published" },
        profile,
      );
      if (saved.agent.id !== agent.id || saved.agent.status !== "published") {
        throw new Error("The existing agent was not confirmed as updated and published.");
      }
      setForm(formFromAgent(saved.agent));
      setProfile(saved.profile);
      setPublishMessage("Published with the reviewed changes. This does not connect the assistant to a phone or another external channel.");
      setPublishSucceeded(true);
    } catch (publishError) {
      setPublishMessage(publishError instanceof Error ? publishError.message : "The reviewed agent could not be republished.");
    } finally {
      saveInFlightRef.current = false;
      publishInFlightRef.current = false;
      setPublishing(false);
    }
  };

  const selectVoiceOption = (option: VoiceSelectionOption) => {
    const sttProvider = providerCatalog?.stt.find(provider => provider.id === option.providerId);
    setForm(current => ({
      ...current,
      ttsProvider: option.providerId,
      ttsModel: option.model,
      voice: option.voice,
      ...(sttProvider ? {
        sttProvider: sttProvider.id,
        sttModel: sttProvider.models?.[0] || current.sttModel,
      } : {}),
    }));
  };

  const continueToTesting = async () => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setError("");
    try {
      const saved = await onSave(sessionId, agent, form, profile);
      setForm(formFromAgent(saved.agent));
      setProfile(saved.profile);
      setStage("testing");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "The selected voice could not be saved.");
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const regenerateLogo = async () => {
    if (logoSaving) return;
    setLogoSaving(true);
    setLogoError("");
    try {
      const saved = await onEnsureLogo(agent, form, true);
      setForm(current => ({ ...current, logoDataUrl: saved.logoDataUrl }));
    } catch {
      setLogoError("Logo regeneration or saving failed. Your current agent configuration is unchanged.");
    } finally {
      setLogoSaving(false);
    }
  };

  const openVoicePreview = async () => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setPreviewSaving(true);
    setError("");
    try {
      const saved = await onSave(sessionId, agent, form, profile);
      setForm(formFromAgent(saved.agent));
      setProfile(saved.profile);
      setVoicePreviewOpen(true);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "The agent configuration could not be saved for voice testing.");
    } finally {
      saveInFlightRef.current = false;
      setPreviewSaving(false);
    }
  };

  const voiceOptions = (providerCatalog?.tts || []).flatMap(provider =>
    (provider.models || []).flatMap(model => (provider.voices || []).map(voice => ({
      key: `${provider.id}::${model}::${voice}`,
      provider,
      model,
      voice,
    }))),
  );
  const selectedVoice = voiceOptions.find(option =>
    option.provider.id === form.ttsProvider && option.model === form.ttsModel && option.voice === form.voice,
  )?.key || "";

  const selectVoice = (value: string) => {
    const option = voiceOptions.find(candidate => candidate.key === value);
    if (!option) return;
    const sttProviders = providerCatalog?.stt || [];
    const compatibleStt = sttProviders.find(provider => provider.id === option.provider.id);
    const retainedStt = sttProviders.find(provider => provider.id === form.sttProvider);
    const sttProvider = compatibleStt || retainedStt || sttProviders[0];
    const sttModel = sttProvider
      ? sttProvider.id === form.sttProvider && (sttProvider.models || []).includes(form.sttModel)
        ? form.sttModel
        : sttProvider.models?.[0] || form.sttModel
      : form.sttModel;
    setForm(current => ({
      ...current,
      ttsProvider: option.provider.id,
      ttsModel: option.model,
      voice: option.voice,
      ...(sttProvider ? { sttProvider: sttProvider.id, sttModel } : {}),
    }));
  };

  return (
    <main className="min-h-screen bg-[#07090f] px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-4xl">
        <header className="mb-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="rounded-md border border-[rgba(99,102,241,0.2)] px-3 py-2 text-sm text-[#b4b8cc] hover:text-white"
          >
            Agents
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-3">
              {form.logoDataUrl && <img src={form.logoDataUrl} alt={`${form.name} logo`} className="h-10 w-10 shrink-0 rounded-lg object-cover" />}
              <div className="min-w-0">
                <h1 className="truncate text-xl font-semibold text-[#e2e4ef]">{agent.name}</h1>
                <p className="text-xs text-[#8b8da3]">{stage === "voice-selection" ? "Choose a voice" : "Agent testing"}</p>
              </div>
            </div>
          </div>
          <StatusBadge status={agent.status} />
          <button
            type="button"
            onClick={onReviewConversation}
            className="rounded-md border border-[rgba(99,102,241,0.2)] px-3 py-2 text-sm text-[#b4b8cc] hover:text-white"
          >
            Review
          </button>
          {stage === "testing" && (
            <>
              <button
                type="button"
                onClick={() => setStage("voice-selection")}
                className="rounded-md border border-[rgba(56,189,248,0.35)] px-3 py-2 text-sm text-[#7dd3fc] hover:bg-[rgba(56,189,248,0.1)]"
              >
                Change Voice
              </button>
              <button
                type="button"
                onClick={() => void publishAgent()}
                disabled={publishing || agent.status === "published"}
                className="rounded-md bg-[#16a34a] px-4 py-2 text-sm font-medium text-white hover:bg-[#15803d] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {publishing ? "Publishing..." : agent.status === "published" ? "Published" : "Publish Agent"}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void regenerateLogo()}
            disabled={stage !== "testing" || logoSaving}
            aria-label={logoSaving ? "Saving agent logo" : "Regenerate agent logo"}
            title={logoSaving ? "Saving agent logo" : "Regenerate agent logo"}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[rgba(99,102,241,0.2)] text-[#b4b8cc] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RefreshCw className={`h-4 w-4 ${logoSaving ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => { setError(""); setReviewOpen(value => !value); }}
            className="rounded-md bg-[#7357e8] px-4 py-2 text-sm font-medium text-white hover:bg-[#6448d5]"
          >
            {reviewOpen ? "Back to voice selection" : "Review Agent Info"}
          </button>
        </header>

        {error && <p role="alert" className="mb-4 text-sm text-[#f87171]">{error}</p>}
        {logoError && <p role="status" className="mb-4 text-sm text-[#fbbf24]">{logoError}</p>}
        {publishMessage && (
          <p role={publishSucceeded ? "status" : "alert"} className={`mb-4 text-sm ${publishSucceeded ? "text-[#4ade80]" : "text-[#f87171]"}`}>
            {publishMessage}
          </p>
        )}
        {reviewOpen ? (
          <section className="space-y-6 rounded-xl border border-[rgba(99,102,241,0.18)] bg-[#0d1018] p-5 sm:p-7">
            <div>
              <h2 className="text-lg font-semibold text-[#e2e4ef]">What we&apos;ve figured out</h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                {editableProfileFields.map(field => {
                  const value = profile[field];
                  const labels: Record<EditableProfileField, string> = {
                    business_name: "Name or organization (optional)",
                    description: "Background (optional)",
                    industry: "Area or topic (optional)",
                    location: "Location (optional)",
                    brands: "Names or brands to know (optional)",
                    products_services: "Things to know about (optional)",
                    target_customers: "Who will talk to your assistant?",
                    customer_needs: "What should it help them with?",
                    agent_name: "Assistant name",
                    agent_purpose: "What should the assistant do?",
                    agent_responsibilities: "What should it help with?",
                    agent_personality: "Personality (optional)",
                    communication_tone: "Speaking style (optional)",
                    language: "Language (optional)",
                    business_rules: "Important rules (optional)",
                    escalation_rules: "When should it ask you or someone else for help? (optional)",
                    human_handoff_conditions: "When should it recommend asking a person? (optional)",
                  };
                  const label = labels[field];
                  const textValue = Array.isArray(value) ? value.join("\n") : value || "";
                  return (
                    <label key={field} className="text-xs text-[#a0a3b8]">
                      {label}
                      {listProfileFields.has(field) ? (
                        <textarea
                          rows={3}
                          value={textValue}
                          onChange={event => updateProfile(field, event.target.value)}
                          disabled={saving || publishing}
                          className="mt-1 block w-full rounded-md border border-[rgba(99,102,241,0.18)] bg-[#111520] px-3 py-2 text-sm normal-case text-[#d5d7e2] outline-none focus:ring-1 focus:ring-[#6366f1]"
                        />
                      ) : (
                        <input
                          value={textValue}
                          onChange={event => updateProfile(field, event.target.value)}
                          disabled={saving || publishing}
                          className="mt-1 block w-full rounded-md border border-[rgba(99,102,241,0.18)] bg-[#111520] px-3 py-2 text-sm normal-case text-[#d5d7e2] outline-none focus:ring-1 focus:ring-[#6366f1]"
                        />
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
            <div>
              <h2 className="text-lg font-semibold text-[#e2e4ef]">How your assistant will work</h2>
              <div className="mt-4 grid gap-4">
                {([
                  ["name", "Agent name"],
                  ["description", "What it does"],
                  ["purpose", "What it is for"],
                  ["goals", "What it should do"],
                  ["personality", "Personality"],
                  ["tone", "Speaking style"],
                  ["language", "Language"],
                  ["businessContext", "Helpful background"],
                  ["greeting", "How it should start a conversation"],
                  ["fallbackMessage", "What it should say when it is unsure"],
                  ["endMessage", "How it should end a conversation"],
                  ["escalationRules", "When it should ask you or someone else for help"],
                  ["humanHandoffConditions", "When it should recommend asking a person"],
                  ["systemInstructions", "Extra instructions (advanced)"],
                ] as const).map(([field, label]) => (
                  <label key={field} className="text-xs text-[#a0a3b8]">
                    {label}
                    <textarea
                      rows={field === "systemInstructions" || field === "goals" || field === "businessContext" || field === "escalationRules" || field === "humanHandoffConditions" ? 4 : 2}
                      value={form[field]}
                      onChange={event => updateConfiguration(field, event.target.value)}
                      disabled={saving || publishing}
                      className="mt-1 block w-full rounded-md border border-[rgba(99,102,241,0.18)] bg-[#111520] px-3 py-2 text-sm text-[#d5d7e2] outline-none focus:ring-1 focus:ring-[#6366f1]"
                    />
                  </label>
                ))}
                <label className="text-xs text-[#a0a3b8]">
                  Topics the assistant can help with
                  <textarea
                    rows={3}
                    value={form.allowedTopics.join("\n")}
                    onChange={event => setForm(current => ({
                      ...current,
                      allowedTopics: event.target.value.split("\n").map(item => item.trim()).filter(Boolean),
                    }))}
                    disabled={saving || publishing || previewSaving}
                    className="mt-1 block w-full rounded-md border border-[rgba(99,102,241,0.18)] bg-[#111520] px-3 py-2 text-sm text-[#d5d7e2] outline-none focus:ring-1 focus:ring-[#6366f1] disabled:opacity-60"
                  />
                </label>
                <label className="text-xs text-[#a0a3b8]">
                  Topics the assistant should avoid
                  <textarea
                    rows={3}
                    value={form.restrictedTopics.join("\n")}
                    onChange={event => setForm(current => ({
                      ...current,
                      restrictedTopics: event.target.value.split("\n").map(item => item.trim()).filter(Boolean),
                    }))}
                    disabled={saving || publishing || previewSaving}
                    className="mt-1 block w-full rounded-md border border-[rgba(99,102,241,0.18)] bg-[#111520] px-3 py-2 text-sm text-[#d5d7e2] outline-none focus:ring-1 focus:ring-[#6366f1] disabled:opacity-60"
                  />
                </label>
                <p className="text-xs leading-5 text-[#636680]">Extra instructions are optional. The assistant follows instructions, but it cannot perform actions or transfer calls unless a real service is connected.</p>
                <label className="text-xs text-[#a0a3b8]">
                  Agent voice
                  <select
                    value={selectedVoice}
                    onChange={event => selectVoice(event.target.value)}
                    disabled={!providerCatalog || voiceOptions.length === 0}
                    className="mt-1 block w-full rounded-md border border-[rgba(99,102,241,0.18)] bg-[#111520] px-3 py-2 text-sm text-[#d5d7e2] outline-none focus:ring-1 focus:ring-[#6366f1] disabled:opacity-60"
                  >
                    <option value="">{providerCatalog ? "Choose a provider voice" : "Loading available voices..."}</option>
                    {voiceOptions.map(option => (
                      <option key={option.key} value={option.key}>
                        {option.provider.name} · {option.model} · {option.voice}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => void saveReview()}
                disabled={saving || publishing}
                className="rounded-md bg-[#7357e8] px-4 py-2 text-sm font-medium text-white hover:bg-[#6448d5] disabled:opacity-50"
              >
                {saving ? "Saving changes..." : "Save changes and continue"}
              </button>
              {agent.status === "published" && (
                <button
                  type="button"
                  onClick={() => void republishAgent()}
                  disabled={saving || publishing}
                  className="rounded-md bg-[#16a34a] px-4 py-2 text-sm font-medium text-white hover:bg-[#15803d] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {publishing ? "Republishing..." : "Republish Agent"}
                </button>
              )}
            </div>
          </section>
        ) : stage === "voice-selection" ? (
          <VoiceSelectionStep
            form={form}
            providerCatalog={providerCatalog}
            saving={saving}
            error={error}
            onSelect={selectVoiceOption}
            onContinue={() => void continueToTesting()}
          />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm leading-6 text-[#8b8da3]">
                Text tests use the saved assistant over HTTP. Speaking here only turns your speech into text; use Test Voice Conversation for the live WebSocket voice preview. Neither test connects a phone.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-md border border-[rgba(99,102,241,0.2)] p-1" role="group" aria-label="Interaction mode">
                  {(["voice", "chat"] as const).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={interactionMode === mode}
                      onClick={() => onInteractionModeChange(mode)}
                      className={`rounded px-2.5 py-1.5 text-xs font-medium capitalize ${interactionMode === mode ? "bg-[#1d4ed8] text-white" : "text-[#b4b8cc] hover:text-white"}`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => void openVoicePreview()}
                  disabled={previewSaving}
                  className="flex items-center gap-2 rounded-md bg-[#0284c7] px-3 py-2 text-sm font-medium text-white hover:bg-[#0369a1] disabled:opacity-50"
                >
                  <Volume2 className="h-4 w-4" />
                  {previewSaving ? "Saving..." : "Test Voice Conversation"}
                </button>
              </div>
            </div>
            {error && <p role="alert" className="mb-3 text-sm text-[#f87171]">{error}</p>}
            <TestStep form={form} agentId={agent.id} accessToken={accessToken} showConfiguredGreeting={false} allowImageAttachments active={active} interactionMode={interactionMode} onInteractionModeChange={onInteractionModeChange} />
            {voicePreviewOpen && (
              <UseAgentModal
                agent={{ ...agent, ...form }}
                accessToken={accessToken}
                interactionMode={interactionMode}
                onInteractionModeChange={onInteractionModeChange}
                onClose={() => setVoicePreviewOpen(false)}
              />
            )}
          </>
        )}
      </div>
    </main>
  );
}

function PublishStep({ form, onPublish, onSaveDraft }: { form: AgentForm; onPublish: () => void; onSaveDraft: () => void }) {
  const configSummary = [
    { label: "STT", value: `${STT_PROVIDERS[form.sttProvider]?.name} · ${form.sttModel}`, icon: Mic },
    { label: "LLM", value: `${LLM_PROVIDERS[form.llmProvider]?.name} · ${form.llmModel}`, icon: Brain },
    { label: "TTS", value: `${TTS_PROVIDERS[form.ttsProvider]?.name} · ${form.ttsModel}`, icon: Volume2 },
    { label: "Voice", value: TTS_PROVIDERS[form.ttsProvider]?.voices[form.ttsModel]?.find(v => v.id === form.voice)?.name || form.voice, icon: Headphones },
    { label: "Knowledge", value: `${form.knowledgeSources.length} source${form.knowledgeSources.length !== 1 ? "s" : ""}`, icon: BookOpen },
    { label: "Tools", value: `${form.enabledTools.length} enabled`, icon: Wrench },
    { label: "Memory", value: form.memoryType, icon: Brain },
    { label: "Security", value: `${form.restrictedTopics.length} restrictions`, icon: Shield },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader icon={Zap} title="Review & Publish" subtitle="Review your configuration, then explicitly approve it for production." />

      {/* Config summary */}
      <div className="p-4 bg-[#0a0d16] border border-[rgba(99,102,241,0.14)] rounded-xl">
        <h4 className="text-sm font-semibold text-[#e2e4ef] mb-3" style={{ fontFamily: "Outfit, sans-serif" }}>Configuration Summary</h4>
        <div className="grid grid-cols-2 gap-x-6 gap-y-2">
          {configSummary.map(item => {
            const Icon = item.icon;
            return (
              <div key={item.label} className="flex items-center gap-2">
                <Icon className="w-3.5 h-3.5 text-[#636680] flex-shrink-0" />
                <span className="text-xs text-[#636680]">{item.label}:</span>
                <span className="text-xs text-[#b4b8cc] font-medium capitalize truncate">{item.value}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Actions */}
      <div className="flex gap-3">
        <button onClick={onSaveDraft}
          className="flex-1 flex items-center justify-center gap-2 px-4 py-3 bg-[#171d2e] border border-[rgba(99,102,241,0.2)] text-[#b4b8cc] rounded-xl hover:border-[rgba(99,102,241,0.4)] hover:text-[#e2e4ef] transition-all text-sm font-medium">
          <Clock className="w-4 h-4" /> Save as Draft
        </button>
        <button onClick={onPublish}
          className="flex-1 flex items-center justify-center gap-2 px-4 py-3 bg-[#6366f1] text-white rounded-xl hover:bg-[#4f46e5] transition-colors text-sm font-semibold shadow-lg shadow-[rgba(99,102,241,0.3)]">
          <Zap className="w-4 h-4" /> Publish Agent
        </button>
      </div>
    </div>
  );
}

// ─── WIZARD ───────────────────────────────────────────────────────────────────

interface WizardProps {
  initialForm: AgentForm;
  accessToken: string;
  onboardingSessionId?: string;
  onBack: () => void;
  onSave: (form: AgentForm, onboardingSessionId?: string, agentId?: string) => Promise<Agent>;
  isEditing: boolean;
  editingId?: string;
}

function AgentWizard({ initialForm, accessToken, onboardingSessionId, onBack, onSave, isEditing, editingId }: WizardProps) {
  const [form, setForm] = useState<AgentForm>(initialForm);
  const [currentAgentId, setCurrentAgentId] = useState(editingId);
  const [step, setStep] = useState(0);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [promptGeneratorOpen, setPromptGeneratorOpen] = useState(false);

  const onChange = useCallback((updates: Partial<AgentForm>) => {
    setForm(prev => ({ ...prev, ...updates }));
  }, []);

  const handleSave = async (status: AgentStatus = form.status) => {
    setSaving(true);
    setSaved(false);
    setSaveError("");
    try {
      const agent = await onSave(
        { ...form, status },
        onboardingSessionId,
        currentAgentId,
      );
      setCurrentAgentId(agent.id);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
      return agent;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Agent draft could not be saved. Please retry.");
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handlePublish = async () => {
    if (!window.confirm("Approve this configuration and publish it now?")) return;
    setSaving(true);
    setSaveError("");
    try {
      const agent = await onSave({ ...form, status: "published" }, undefined, currentAgentId);
      if (agent.status !== "published") {
        throw new Error("The backend did not confirm that this agent was published.");
      }
      setForm(current => ({ ...current, status: agent.status }));
      onBack();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Agent could not be saved. Please retry.");
    } finally {
      setSaving(false);
    }
  };

  const applyGeneratedPrompt = (generated: GeneratedPrompt) => {
    onChange({
      purpose: generated.purpose,
      systemInstructions: generated.systemInstructions,
      goals: generated.goals,
      allowedTopics: generated.allowedTopics || [],
      restrictedTopics: generated.restrictedTopics || [],
      escalationRules: generated.escalationRules || "",
      humanHandoffConditions: generated.humanHandoffConditions || "",
    });
    setPromptGeneratorOpen(false);
  };

  const steps = [
    <BasicsStep key={0} form={form} onChange={onChange} onGenerate={() => setPromptGeneratorOpen(true)} />,
    <AIModelsStep key={1} form={form} onChange={onChange} />,
    <VoiceStep key={2} form={form} onChange={onChange} />,
    <KnowledgeStep key={3} form={form} onChange={onChange} />,
    <ConversationStep key={4} form={form} onChange={onChange} />,
    <ToolsStep key={5} form={form} onChange={onChange} />,
    <MemoryStep key={6} form={form} onChange={onChange} />,
    <SecurityStep key={7} form={form} onChange={onChange} onGenerate={() => setPromptGeneratorOpen(true)} />,
    <TestStep key={8} form={form} agentId={currentAgentId} accessToken={accessToken} allowImageAttachments={isEditing} />,
    <PublishStep key={9} form={form} onPublish={handlePublish} onSaveDraft={() => void handleSave("draft")} />,
  ];

  const groups = [
    { label: "Configure", steps: [0, 1, 2, 3, 4, 5, 6, 7], color: "text-[#a78bfa]" },
    { label: "Test", steps: [8], color: "text-[#38bdf8]" },
    { label: "Publish", steps: [9], color: "text-[#22c55e]" },
  ];
  const visibleSteps = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const stepPosition = visibleSteps.indexOf(step);

  const statusForStep = (i: number) => {
    if (i < step) return "done";
    if (i === step) return "active";
    return "pending";
  };

  const goToStep = async (target: number) => {
    if (target === 8) {
      const agent = await handleSave(form.status);
      if (agent) setStep(target);
      return;
    }
    setStep(target);
  };

  return (
    <div className="flex flex-col h-full min-h-screen" style={{ fontFamily: "DM Sans, sans-serif" }}>
      <PromptGeneratorModal form={form} accessToken={accessToken} open={promptGeneratorOpen} onClose={() => setPromptGeneratorOpen(false)} onApply={applyGeneratedPrompt} />
      {/* Top bar */}
      <div className="flex items-center gap-4 px-6 py-3.5 border-b border-[rgba(99,102,241,0.14)] bg-[#09090f] sticky top-0 z-30">
        <button onClick={onBack} className="flex items-center gap-1.5 text-sm text-[#636680] hover:text-[#e2e4ef] transition-colors">
          <ArrowLeft className="w-4 h-4" /> Agents
        </button>
        <div className="w-px h-4 bg-[rgba(99,102,241,0.2)]" />
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-[#e2e4ef]" style={{ fontFamily: "Outfit, sans-serif" }}>
            {form.name || (isEditing ? "Edit Agent" : "New Agent")}
          </span>
          <StatusBadge status={form.status} />
        </div>
        <div className="ml-auto flex items-center gap-2">
          {saved && <span className="text-xs text-[#22c55e] flex items-center gap-1"><Check className="w-3 h-3" /> Saved</span>}
          {saving && <span className="text-xs text-[#a0a3b8]">Saving...</span>}
          {form.status === "published" && (
            <button
              onClick={() => alert("Opening live agent...")}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[rgba(34,197,94,0.12)] border border-[rgba(34,197,94,0.3)] text-[#22c55e] text-xs rounded-lg hover:bg-[rgba(34,197,94,0.2)] transition-colors font-medium"
            >
              <Phone className="w-3 h-3" /> Use Agent
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <aside className="w-52 flex-shrink-0 border-r border-[rgba(99,102,241,0.14)] bg-[#09090f] overflow-y-auto">
          <nav className="p-3 space-y-1">
            {groups.map(group => (
              <div key={group.label} className="mb-2">
                <p className={cn("text-[10px] font-semibold uppercase tracking-widest px-2 py-1.5 font-mono", group.color)}>{group.label}</p>
                {group.steps.map(i => {
                  const s = WIZARD_STEPS[i];
                  const Icon = s.icon;
                  const status = statusForStep(i);
                  return (
                    <button
                      key={i}
                      onClick={() => void goToStep(i)}
                      className={cn(
                        "w-full flex items-center gap-2.5 px-2 py-2 rounded-lg text-sm transition-all",
                        status === "active" ? "bg-[rgba(99,102,241,0.15)] text-[#e2e4ef]" :
                        status === "done" ? "text-[#636680] hover:text-[#b4b8cc] hover:bg-[#111520]" :
                        "text-[#3d4060] hover:text-[#636680] hover:bg-[#0d1018]"
                      )}
                    >
                      <div className={cn(
                        "w-5 h-5 rounded flex items-center justify-center flex-shrink-0 text-xs transition-all",
                        status === "active" ? "bg-[#6366f1] text-white" :
                        status === "done" ? "bg-[rgba(34,197,94,0.2)] text-[#22c55e]" :
                        "bg-[#1a2030] text-[#636680]"
                      )}>
                        {status === "done" ? <Check className="w-2.5 h-2.5" /> : <Icon className="w-2.5 h-2.5" />}
                      </div>
                      <span className="text-xs">{s.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </aside>

        {/* Main content */}
        <main className="flex-1 overflow-y-auto pb-24">
          <div className="max-w-2xl mx-auto px-6 py-8">
            {saveError && <p role="alert" className="mb-4 text-sm text-[#f87171]">{saveError}</p>}
            {steps[step]}
          </div>
        </main>
      </div>

      {/* Sticky bottom bar */}
      <div className="fixed bottom-0 left-52 right-0 z-20 bg-[#09090f] border-t border-[rgba(99,102,241,0.14)] px-6 py-3 flex items-center gap-3">
        <button
          onClick={() => setStep(visibleSteps[Math.max(0, stepPosition - 1)])}
          disabled={stepPosition === 0}
          className="flex items-center gap-1.5 px-3 py-2 bg-[#111520] border border-[rgba(99,102,241,0.2)] text-[#636680] text-sm rounded-lg hover:text-[#b4b8cc] disabled:opacity-30 transition-all"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back
        </button>
        <div className="flex-1 h-1 bg-[#111520] rounded-full overflow-hidden">
          <div className="h-full bg-gradient-to-r from-[#6366f1] to-[#a78bfa] rounded-full transition-all duration-300"
            style={{ width: `${((stepPosition + 1) / visibleSteps.length) * 100}%` }} />
        </div>
        <span className="text-xs text-[#3d4060] font-mono w-12 text-right">{stepPosition + 1}/{visibleSteps.length}</span>
        <button
          onClick={() => void handleSave("draft")}
          disabled={saving}
          className="flex items-center gap-1.5 px-3 py-2 bg-[#171d2e] border border-[rgba(99,102,241,0.2)] text-[#b4b8cc] text-sm rounded-lg hover:border-[rgba(99,102,241,0.4)] transition-all"
        >
          <Clock className="w-3.5 h-3.5" /> Save Draft
        </button>
        <button
          onClick={() => void goToStep(8)}
          className="flex items-center gap-1.5 px-3 py-2 bg-[rgba(56,189,248,0.1)] border border-[rgba(56,189,248,0.25)] text-[#38bdf8] text-sm rounded-lg hover:bg-[rgba(56,189,248,0.15)] transition-all"
        >
          <PlayCircle className="w-3.5 h-3.5" /> Test
        </button>
        {stepPosition < visibleSteps.length - 1 ? (
          <button
            onClick={() => void goToStep(visibleSteps[stepPosition + 1])}
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-2 bg-[#6366f1] text-white text-sm rounded-lg hover:bg-[#4f46e5] transition-colors font-medium"
          >
            Next <ArrowRight className="w-3.5 h-3.5" />
          </button>
        ) : (
          <button
            onClick={() => void handlePublish()}
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-2 bg-[#22c55e] text-white text-sm rounded-lg hover:bg-[#16a34a] transition-colors font-medium"
          >
            <><Zap className="w-3.5 h-3.5" /> Publish</>
          </button>
        )}
      </div>
    </div>
  );
}

// ─── USE AGENT MODAL ──────────────────────────────────────────────────────────

function UseAgentModal({ agent, accessToken, interactionMode, onInteractionModeChange, onClose }: {
  agent: Agent;
  accessToken: string;
  interactionMode?: InteractionMode;
  onInteractionModeChange?: (mode: InteractionMode) => void;
  onClose: () => void;
}) {
  const [localInteractionMode, setLocalInteractionMode] = useState<InteractionMode>("voice");
  const selectedInteractionMode = interactionMode ?? localInteractionMode;
  const [callActive, setCallActive] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceConnectionState, setVoiceConnectionState] = useState<"disconnected" | "connecting" | "ready" | "error">("disconnected");
  const [callDuration, setCallDuration] = useState(0);
  const [callError, setCallError] = useState("");
  const [messages, setMessages] = useState<TestMessage[]>([]);
  const [processing, setProcessing] = useState(false);
  const [chatSending, setChatSending] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const [chatImages, setChatImages] = useState<TestImageAttachment[]>([]);
  const messagesRef = useRef(messages);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatImageInputRef = useRef<HTMLInputElement>(null);
  const chatImagePreviewUrlsRef = useRef(new Set<string>());
  const socketRef = useRef<WebSocket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const nextAudioTimeRef = useRef(0);
  const audioSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const playbackGenerationRef = useRef(0);
  const ttsCompleteGenerationRef = useRef<number | null>(null);
  const playbackCompleteSentRef = useRef(false);
  const acceptingAudioRef = useRef(true);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const backendReadyRef = useRef(false);
  const micCallbackCountRef = useRef(0);
  const sessionStartedAtRef = useRef(0);
  const callStartedAtRef = useRef(0);
  const firstAudioReceivedRef = useRef(false);
  const voiceDiag = (event: string, details: Record<string, unknown> = {}) => {
    console.info(`[${new Date().toISOString()}] [VOICE DIAG] ${event}`, details);
  };
  const currentConversationHistory = () => chatHistoryFromTranscript(messagesRef.current).slice(-20);

  const resampleFloat32To16k = (input: Float32Array, inputRate: number): Float32Array => {
    if (!Number.isFinite(inputRate) || inputRate <= 0 || inputRate === 16000) {
      return input;
    }

    const outputLength = Math.max(1, Math.ceil(input.length * (16000 / inputRate)));
    const output = new Float32Array(outputLength);

    for (let index = 0; index < outputLength; index += 1) {
      const sourceIndex = (index * input.length) / outputLength;
      const before = Math.floor(sourceIndex);
      const after = Math.min(input.length - 1, before + 1);
      const fraction = sourceIndex - before;
      const sample = input[before] * (1 - fraction) + input[after] * fraction;
      output[index] = sample;
    }

    return output;
  };

  const stopMicrophoneCapture = () => {
    if (micProcessorRef.current) {
      micProcessorRef.current.onaudioprocess = null;
      micProcessorRef.current.disconnect();
      micProcessorRef.current = null;
    }
    if (micSourceRef.current) {
      micSourceRef.current.disconnect();
      micSourceRef.current = null;
    }
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.onended = null;
        track.onmute = null;
        track.stop();
      }
      micStreamRef.current = null;
    }
    setIsListening(false);
  };

  const sendPlaybackCompleteIfReady = (generation: number) => {
    if (
      generation !== playbackGenerationRef.current ||
      generation !== ttsCompleteGenerationRef.current ||
      audioSourcesRef.current.size !== 0 ||
      !acceptingAudioRef.current ||
      playbackCompleteSentRef.current
    ) {
      return;
    }

    playbackCompleteSentRef.current = true;
    setIsSpeaking(false);
    socketRef.current?.send(JSON.stringify({
      event: "playback_complete",
      data: { generation },
    }));
  };

  const stopScheduledAudio = () => {
    console.log("[BARGE-IN DEBUG] stopping scheduled audio", {
      activeSourcesBefore: audioSourcesRef.current.size,
      playbackGeneration: playbackGenerationRef.current,
    });
    for (const source of audioSourcesRef.current) {
      try {
        console.log("[AUDIO DEBUG] AudioBufferSourceNode.stop() called", {
          activeSourcesBefore: audioSourcesRef.current.size,
          playbackGeneration: playbackGenerationRef.current,
        });
        source.stop();
      } catch {
        // Ignore sources that have already ended.
      }
    }
    audioSourcesRef.current.clear();
    setIsSpeaking(false);
    if (audioContextRef.current) {
      nextAudioTimeRef.current = audioContextRef.current.currentTime;
    }
    console.log("[BARGE-IN DEBUG] interruption cleanup complete", {
      sourcesRemaining: audioSourcesRef.current.size,
      playbackGeneration: playbackGenerationRef.current,
      nextAudioTime: nextAudioTimeRef.current,
    });
  };

  useEffect(() => {
    if (callActive) {
      timerRef.current = setInterval(() => setCallDuration(d => d + 1), 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [callActive]);

  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);
  useEffect(() => () => {
    const socket = socketRef.current;
    socketRef.current = null;
    socket?.close();
    if (micProcessorRef.current) {
      micProcessorRef.current.onaudioprocess = null;
      micProcessorRef.current.disconnect();
    }
    micSourceRef.current?.disconnect();
    for (const track of micStreamRef.current?.getTracks() || []) track.stop();
    for (const source of audioSourcesRef.current) {
      try {
        source.stop();
      } catch {
        // Ignore sources that have already ended.
      }
    }
    void audioContextRef.current?.close();
    for (const previewUrl of chatImagePreviewUrlsRef.current) URL.revokeObjectURL(previewUrl);
    chatImagePreviewUrlsRef.current.clear();
  }, []);

  const formatDuration = (s: number) => `${Math.floor(s / 60).toString().padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;

  const startCall = () => {
    const existingSocket = socketRef.current;
    if (existingSocket?.readyState === WebSocket.OPEN) {
      if (voiceConnectionState === "error") {
        setCallActive(true);
        retryVoice();
      }
      return;
    }
    if (existingSocket && existingSocket.readyState !== WebSocket.CLOSED) return;
    backendReadyRef.current = false;
    setVoiceConnectionState("connecting");
    sessionStartedAtRef.current = performance.now();
    callStartedAtRef.current = sessionStartedAtRef.current;
    firstAudioReceivedRef.current = false;
    setCallError("");
    setCallActive(true);
    const audioContext = new AudioContext({ sampleRate: 16000 });
    audioContextRef.current = audioContext;
    voiceDiag("AudioContext created", { state: audioContext.state, sampleRate: audioContext.sampleRate });
    console.log(`[BROWSER AUDIO] AudioContext created state=${audioContext.state} sampleRate=${audioContext.sampleRate}`);
    voiceDiag("AudioContext resume started", { stateBeforeResume: audioContext.state });
    void audioContext.resume().then(() => {
      voiceDiag("AudioContext resume succeeded", { stateAfterResume: audioContext.state });
      console.log(`[BROWSER AUDIO] AudioContext state after resume=${audioContext.state}`);
    }).catch(error => {
      voiceDiag("AudioContext resume failed", { state: audioContext.state, errorName: error instanceof Error ? error.name : "unknown" });
      console.error("[BROWSER AUDIO] AudioContext resume FAILED", error);
      stopMicrophoneCapture();
      setCallActive(false);
      setVoiceConnectionState("error");
      setProcessing(false);
      setIsListening(false);
      void audioContext.close();
      audioContextRef.current = null;
      setMessages(prev => [...prev, { id: `${Date.now()}-error`, role: "agent", content: "Audio capture could not start. Please try again.", timestamp: new Date().toLocaleTimeString() }]);
    });
    nextAudioTimeRef.current = audioContext.currentTime;

    const socket = new WebSocket(
      `${WS_BASE_URL}/api/v1/ws/preview/agents/${agent.id}`,
      ["aos-owner-preview", accessToken],
    );
    socketRef.current = socket;
    socket.binaryType = "arraybuffer";
    socket.onmessage = event => {
      if (event.data instanceof ArrayBuffer) {
        try {
          if (event.data.byteLength < 4) return;
          const frameGeneration = new DataView(event.data).getUint32(0, true);
          if (
            frameGeneration !== playbackGenerationRef.current ||
            !acceptingAudioRef.current
          ) {
            console.log("[GENERATION DEBUG] stale/late audio chunk rejected", {
              chunkGeneration: frameGeneration,
              currentGeneration: playbackGenerationRef.current,
              acceptingAudio: acceptingAudioRef.current,
            });
            return;
          }
          const playbackGeneration = frameGeneration;
          const context = audioContextRef.current;
          if (!context) return;
          if (!firstAudioReceivedRef.current) {
            firstAudioReceivedRef.current = true;
            voiceDiag("first audio chunk received", {
              elapsedMs: Math.round(performance.now() - callStartedAtRef.current),
              byteLength: event.data.byteLength - 4,
              generation: playbackGeneration,
            });
          }
          const samples = new Int16Array(event.data, 4);
          const audioBuffer = context.createBuffer(1, samples.length, 16000);
          const channel = audioBuffer.getChannelData(0);
          for (let index = 0; index < samples.length; index += 1) {
            channel[index] = samples[index] / 32768;
          }
          if (playbackGeneration !== playbackGenerationRef.current || !acceptingAudioRef.current) {
            console.log("[GENERATION DEBUG] stale/late audio chunk rejected", {
              chunkGeneration: playbackGeneration,
              currentGeneration: playbackGenerationRef.current,
              acceptingAudio: acceptingAudioRef.current,
            });
            return;
          }
          const source = context.createBufferSource();
          setIsSpeaking(true);
          source.buffer = audioBuffer;
          source.connect(context.destination);
          source.onended = () => {
            audioSourcesRef.current.delete(source);
            sendPlaybackCompleteIfReady(playbackGeneration);
          };
          audioSourcesRef.current.add(source);
          const startTime = Math.max(context.currentTime, nextAudioTimeRef.current);
          try {
            source.start(startTime);
          } catch (error) {
            source.onended = null;
            audioSourcesRef.current.delete(source);
            sendPlaybackCompleteIfReady(playbackGeneration);
            throw error;
          }
          nextAudioTimeRef.current = startTime + audioBuffer.duration;
        } catch (error) {
          console.error("[BROWSER AUDIO] PLAYBACK ERROR", error);
        }
        return;
      }
      const message = JSON.parse(event.data);
      if (message.event === "interruption") {
        if (message.data.generation <= playbackGenerationRef.current) return;
        console.log("[BARGE-IN DEBUG] backend interruption event received", {
          activeSourcesBefore: audioSourcesRef.current.size,
          generationBefore: playbackGenerationRef.current,
          acceptingAudioBefore: acceptingAudioRef.current,
        });
        playbackGenerationRef.current = message.data.generation;
        console.log("[GENERATION DEBUG] playback generation invalidated", {
          generationBefore: playbackGenerationRef.current - 1,
          generationAfter: playbackGenerationRef.current,
        });
        acceptingAudioRef.current = false;
        ttsCompleteGenerationRef.current = null;
        playbackCompleteSentRef.current = false;
        stopScheduledAudio();
        return;
      }
      if (message.event === "assistant_start") {
        if (message.data.generation < playbackGenerationRef.current) return;
        playbackGenerationRef.current = message.data.generation;
        ttsCompleteGenerationRef.current = null;
        playbackCompleteSentRef.current = false;
        acceptingAudioRef.current = true;
        setIsSpeaking(false);
        nextAudioTimeRef.current = audioContextRef.current?.currentTime || 0;
        return;
      }
      if (message.event === "transcript") {
        callStartedAtRef.current = performance.now();
        firstAudioReceivedRef.current = false;
        setProcessing(true);
        setMessages(prev => [...prev.filter(item => item.id !== "voice-interim"), { id: `${Date.now()}-user`, role: "user", content: message.data.text, timestamp: new Date().toLocaleTimeString() }]);
      }
      if (message.event === "interim_transcript") {
        setMessages(prev => {
          const interimMessage: TestMessage = {
            id: "voice-interim",
            role: "user",
            content: message.data.text,
            timestamp: new Date().toLocaleTimeString(),
            interim: true,
          };
          return prev.some(item => item.id === interimMessage.id)
            ? prev.map(item => item.id === interimMessage.id ? interimMessage : item)
            : [...prev, interimMessage];
        });
      }
      if (message.event === "assistant") {
        if (message.data.generation < playbackGenerationRef.current) return;
        playbackGenerationRef.current = message.data.generation;
        ttsCompleteGenerationRef.current = null;
        playbackCompleteSentRef.current = false;
        acceptingAudioRef.current = true;
        setProcessing(false);
        setMessages(prev => [...prev, { id: `${Date.now()}-agent`, role: "agent", content: message.data.text, timestamp: new Date().toLocaleTimeString() }]);
      }
      if (message.event === "error") {
        setCallError(message.data?.message || "The voice session encountered an error.");
        if (message.data?.type === "connection_error" || message.data?.type === "audio_error") {
          backendReadyRef.current = false;
          setVoiceConnectionState("error");
          stopMicrophoneCapture();
          stopScheduledAudio();
          setIsSpeaking(false);
        }
        setProcessing(false);
      }
      if (message.event === "tts_complete") {
        ttsCompleteGenerationRef.current = message.data.generation;
        sendPlaybackCompleteIfReady(message.data.generation);
      }
      if (message.event === "ready") {
        backendReadyRef.current = true;
        setVoiceConnectionState("ready");
        setCallError("");
        voiceDiag("owner preview runtime ready", {
          readyState: socket.readyState,
          elapsedMs: Math.round(performance.now() - sessionStartedAtRef.current),
        });
      }
    };
    socket.onopen = () => {
      socket.send(JSON.stringify({
        event: "interaction_mode",
        data: { mode: selectedInteractionMode, history: currentConversationHistory() },
      }));
      voiceDiag("owner preview WebSocket connected", {
        readyState: socket.readyState,
        elapsedMs: Math.round(performance.now() - sessionStartedAtRef.current),
      });
    };
    socket.onclose = event => {
      if (socketRef.current !== socket) return;
      backendReadyRef.current = false;
      setVoiceConnectionState("error");
      setIsSpeaking(false);
      if (event.reason) setCallError(event.reason);
      else setCallError(current => current || "Voice connection closed. Text chat and image messages are still available.");
      voiceDiag("frontend websocket onclose", {
        closeCode: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
        readyState: socket.readyState,
        backendReady: backendReadyRef.current,
        callActive,
        processing,
        isListening,
      });
      console.warn("[BROWSER WS] socket closed", {
        readyState: socket.readyState,
        callActive,
        processing,
        isListening,
      });
      stopMicrophoneCapture();
      stopScheduledAudio();
      setIsListening(false);
      setIsSpeaking(false);
      setProcessing(false);
      setCallActive(false);
      void audioContextRef.current?.close();
      audioContextRef.current = null;
    };
    socket.onerror = event => {
      if (socketRef.current !== socket) return;
      backendReadyRef.current = false;
      setVoiceConnectionState("error");
      setIsSpeaking(false);
      setCallError("Voice connection failed. Text chat and image messages are still available.");
      voiceDiag("frontend websocket onerror", {
        eventType: event.type,
        readyState: socket.readyState,
        backendReady: backendReadyRef.current,
        callActive,
        processing,
        isListening,
      });
      console.warn("[BROWSER WS] socket error", {
        readyState: socket.readyState,
        callActive,
        processing,
        isListening,
      });
      stopMicrophoneCapture();
      setCallActive(false);
      setProcessing(false);
      setIsListening(false);
      void audioContext.close();
      audioContextRef.current = null;
    };
  };

  const endCall = () => {
    backendReadyRef.current = false;
    setVoiceConnectionState("disconnected");
    setIsSpeaking(false);
    setCallActive(false);
    setIsListening(false);
    setProcessing(false);
    setCallDuration(0);
    stopMicrophoneCapture();
    stopScheduledAudio();
    if (socketRef.current) {
      voiceDiag("explicit frontend websocket close", {
        readyState: socketRef.current.readyState,
        closeCode: 1000,
        reason: "",
        backendReady: backendReadyRef.current,
        callActive,
        processing,
        isListening,
      });
    }
    const socket = socketRef.current;
    socketRef.current = null;
    socket?.close();
    void audioContextRef.current?.close();
    audioContextRef.current = null;
  };

  function retryVoice() {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      startCall();
      return;
    }
    backendReadyRef.current = false;
    setVoiceConnectionState("connecting");
    setCallError("");
    socket.send(JSON.stringify({ event: "retry_voice", data: {} }));
  }

  const selectChatImages = (files: File[]) => {
    const additions: TestImageAttachment[] = [];
    let error = "";
    for (const file of files) {
      if (chatImages.length + additions.length >= MAX_TEST_IMAGES_PER_MESSAGE) {
        error = `Attach up to ${MAX_TEST_IMAGES_PER_MESSAGE} images per message.`;
        break;
      }
      if (!TEST_IMAGE_TYPES.has(file.type)) {
        error = "Choose PNG, JPEG, or WebP images.";
        continue;
      }
      if (file.size > MAX_TEST_IMAGE_SIZE_BYTES) {
        error = "Each image must be 8 MB or smaller.";
        continue;
      }
      const previewUrl = URL.createObjectURL(file);
      chatImagePreviewUrlsRef.current.add(previewUrl);
      additions.push({ file, previewUrl });
    }
    if (error) setCallError(error);
    else setCallError("");
    if (additions.length) setChatImages(current => [...current, ...additions]);
  };

  const removeChatImage = (previewUrl: string) => {
    URL.revokeObjectURL(previewUrl);
    chatImagePreviewUrlsRef.current.delete(previewUrl);
    setChatImages(current => current.filter(image => image.previewUrl !== previewUrl));
  };

  const sendChatMessage = async () => {
    if ((!chatInput.trim() && chatImages.length === 0) || chatSending || processing || isListening) return;
    const text = chatInput.trim() || "Please describe the attached image.";
    const selectedImages = [...chatImages];
    const history = currentConversationHistory();
    const userMessage: TestMessage = {
      id: `${Date.now()}-user`,
      role: "user",
      content: text,
      timestamp: new Date().toLocaleTimeString(),
      images: selectedImages.map(({ file, previewUrl }) => ({ name: file.name, previewUrl })),
    };
    messagesRef.current = [...messagesRef.current, userMessage];
    setMessages(messagesRef.current);
    setChatInput("");
    setChatImages([]);
    setCallError("");
    setChatSending(true);

    try {
      const data = await apiRequest("/chat", {
        method: "POST",
        accessToken,
        body: JSON.stringify({
          agent_id: agent.id,
          message: text,
          history,
          ...(selectedInteractionMode ? { interaction_mode: selectedInteractionMode } : {}),
          images: await Promise.all(selectedImages.map(async ({ file }) => ({
            mime_type: file.type,
            data: await fileToBase64(file),
          }))),
        }),
      });
      const assistantMessage: TestMessage = {
        id: `${Date.now()}-agent`,
        role: "agent",
        content: data.response,
        timestamp: new Date().toLocaleTimeString(),
      };
      messagesRef.current = [...messagesRef.current, assistantMessage];
      setMessages(messagesRef.current);
      const socket = socketRef.current;
      if (selectedInteractionMode && socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          event: "interaction_mode",
          data: {
            mode: selectedInteractionMode,
            history: [...history, { role: "user", content: text }, { role: "assistant", content: data.response }],
          },
        }));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Chat request failed.";
      setCallError(message);
      const errorMessage: TestMessage = {
        id: `${Date.now()}-error`,
        role: "agent",
        content: message,
        timestamp: new Date().toLocaleTimeString(),
      };
      messagesRef.current = [...messagesRef.current, errorMessage];
      setMessages(messagesRef.current);
    } finally {
      setChatSending(false);
    }
  };

  const selectInteractionMode = (mode: InteractionMode) => {
    if (!selectedInteractionMode || selectedInteractionMode === mode) return;
    if (onInteractionModeChange) onInteractionModeChange(mode);
    else setLocalInteractionMode(mode);
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        event: "interaction_mode",
        data: { mode, history: currentConversationHistory() },
      }));
    }
  };

  const handleMic = async () => {
    const socket = socketRef.current;
    const micState = {
      backendReady: backendReadyRef.current,
      readyState: socket ? socket.readyState : "missing",
      callActive,
      processing,
      isListening,
    };
    voiceDiag("microphone button clicked", micState);
    if (!callActive || selectedInteractionMode === "chat") {
      voiceDiag("microphone guard: callActive is false", micState);
      return;
    }
    if (processing) {
      voiceDiag("microphone guard: processing is true", micState);
      return;
    }
    if (!backendReadyRef.current) {
      setCallError("Voice recognition is not connected yet. Wait for it to be ready or retry voice.");
      return;
    }
    if (isListening) {
      voiceDiag("microphone guard: isListening is true", micState);
      return;
    }
    if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) {
      voiceDiag(`microphone guard: ${socketRef.current ? "WebSocket is not OPEN" : "WebSocket is missing"}`, micState);
      console.warn("[BROWSER MIC] socket unavailable", {
        readyState: socketRef.current ? socketRef.current.readyState : "missing",
        callActive,
        processing,
        isListening,
      });
      return;
    }
    const context = audioContextRef.current;
    if (!context || context.state !== "running") {
      voiceDiag(`microphone guard: ${context ? `AudioContext state is ${context.state}` : "AudioContext is missing"}`, micState);
      console.error("[BROWSER AUDIO] microphone capture skipped because AudioContext is not ready");
      setIsListening(false);
      return;
    }

    try {
      voiceDiag("getUserMedia started", micState);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      voiceDiag("getUserMedia succeeded", { audioTrackCount: stream.getAudioTracks().length });
      if (socketRef.current !== socket || audioContextRef.current !== context) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }

      const track = stream.getAudioTracks()[0];
      if (track) {
        track.onended = () => {
          console.warn("[BROWSER MIC] input track ended; stopping capture");
          stopMicrophoneCapture();
        };
        track.onmute = () => {
          console.warn("[BROWSER MIC] input track muted; stopping capture");
          stopMicrophoneCapture();
        };
      }

      stopMicrophoneCapture();
      micStreamRef.current = stream;
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(256, 1, 1);
      micCallbackCountRef.current = 0;

      processor.onaudioprocess = event => {
        const callbackNumber = ++micCallbackCountRef.current;
        const shouldLogCallback = callbackNumber <= 5 || callbackNumber % 100 === 0;
        const socket = socketRef.current;
        if (shouldLogCallback) {
          voiceDiag("microphone audio callback", {
            callbackNumber,
            backendReady: backendReadyRef.current,
            readyState: socket ? socket.readyState : "missing",
            callActive,
            processing,
            isListening,
          });
        }
        if (!socket || socket.readyState !== WebSocket.OPEN) {
          if (shouldLogCallback) voiceDiag("microphone frame skipped: WebSocket is not OPEN", { callbackNumber, readyState: socket ? socket.readyState : "missing" });
          console.warn("[BROWSER MIC] socket unavailable", {
            readyState: socket ? socket.readyState : "missing",
            callActive,
            processing,
            isListening,
          });
          stopMicrophoneCapture();
          return;
        }
        if (!backendReadyRef.current) {
          if (shouldLogCallback) voiceDiag("microphone frame skipped: backendReadyRef is false", { callbackNumber, readyState: socket.readyState });
          return;
        }

        try {
          const actualSampleRate = event.inputBuffer.sampleRate || context.sampleRate || 16000;
          const input = event.inputBuffer.getChannelData(0);
          const resampled = resampleFloat32To16k(input, actualSampleRate);
          const pcm = new ArrayBuffer(resampled.length * 2);
          const view = new DataView(pcm);

          for (let index = 0; index < resampled.length; index += 1) {
            const sample = Math.max(-1, Math.min(1, resampled[index]));
            const pcmValue = sample < 0 ? sample * 32768 : sample * 32767;
            view.setInt16(index * 2, pcmValue, true);
          }

          socket.send(pcm);
          if (shouldLogCallback) voiceDiag("microphone frame sent", { callbackNumber, frameBytes: pcm.byteLength, readyState: socket.readyState });
        } catch (error) {
          if (shouldLogCallback) voiceDiag("microphone frame send failed", { callbackNumber, errorName: error instanceof Error ? error.name : "unknown" });
          console.error("[BROWSER MIC] send failed", error);
          stopMicrophoneCapture();
        }
      };

      source.connect(processor);
      const silence = context.createGain();
      silence.gain.value = 0;
      processor.connect(silence);
      silence.connect(context.destination);

      micSourceRef.current = source;
      micProcessorRef.current = processor;
      setIsListening(true);
    } catch (error) {
      voiceDiag("getUserMedia or microphone setup failed", { errorName: error instanceof Error ? error.name : "unknown" });
      console.error("[BROWSER AUDIO] microphone capture failed", error);
      stopMicrophoneCapture();
      setIsListening(false);
    }
  };

  const buildTranscriptText = useCallback(() => {
    const transcriptMessages = messages.filter(msg => !msg.interim && msg.content && msg.content.trim().length > 0);

    if (transcriptMessages.length === 0) {
      return null;
    }

    const headingParts = ["AgentOS Conversation Transcript"];

    if (agent.name) {
      headingParts.push(`Agent: ${agent.name}`);
    }

    const header = `${headingParts.join("\n")}\n\n==================================================\n\n`;

    const body = transcriptMessages
      .map(msg => {
        const label = msg.role === "user" ? "User" : "Agent";
        return `${label}:\n${msg.content.trim()}\n`;
      })
      .join("\n");

    return `${header}${body}\n`;
  }, [agent.name, messages]);

  const handleDownloadTranscript = useCallback(() => {
    const transcriptText = buildTranscriptText();

    if (!transcriptText) {
      window.alert("No conversation transcript available to download.");
      return;
    }

    const blob = new Blob([transcriptText], { type: "text/plain;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = "conversation-transcript.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(href);
  }, [buildTranscriptText]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[rgba(0,0,0,0.8)] backdrop-blur-sm">
      <div className="w-full max-w-sm bg-[#0d1018] border border-[rgba(99,102,241,0.2)] rounded-2xl overflow-hidden shadow-2xl shadow-[rgba(0,0,0,0.5)]">
        {/* Header */}
        <div className="flex items-center gap-3 p-4 border-b border-[rgba(99,102,241,0.14)]">
          {agent.logoDataUrl ? (
            <img src={agent.logoDataUrl} alt={`${agent.name} logo`} className="h-10 w-10 shrink-0 rounded-xl object-cover" />
          ) : (
            <div className="w-10 h-10 rounded-xl bg-[rgba(99,102,241,0.15)] flex items-center justify-center">
              <Bot className="w-5 h-5 text-[#6366f1]" />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-[#e2e4ef] truncate" style={{ fontFamily: "Outfit, sans-serif" }}>{agent.name}</p>
            <p className="text-xs text-[#636680]">{LLM_PROVIDERS[agent.llmProvider]?.name} · {TTS_PROVIDERS[agent.ttsProvider]?.name}</p>
          </div>
          <div className="flex items-center gap-2">
            {callActive && (
              <span className="text-xs font-mono text-[#22c55e] bg-[rgba(34,197,94,0.1)] px-2 py-0.5 rounded">
                {formatDuration(callDuration)}
              </span>
            )}
            <button
              onClick={() => {
                endCall();
                onClose();
              }}
              className="text-[#636680] hover:text-[#e2e4ef] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {callError && <p role="alert" className="border-b border-[rgba(239,68,68,0.2)] bg-[rgba(239,68,68,0.08)] px-4 py-2 text-xs text-[#fca5a5]">{callError}</p>}
        {selectedInteractionMode && (
          <div className="flex justify-end border-b border-[rgba(99,102,241,0.14)] px-4 py-2">
            <div className="inline-flex rounded-md border border-[rgba(99,102,241,0.2)] p-1" role="group" aria-label="Interaction mode">
              {(["voice", "chat"] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={selectedInteractionMode === mode}
                  disabled={processing || chatSending || isListening}
                  onClick={() => selectInteractionMode(mode)}
                  className={`rounded px-2.5 py-1.5 text-xs font-medium capitalize disabled:opacity-40 ${selectedInteractionMode === mode ? "bg-[#1d4ed8] text-white" : "text-[#b4b8cc] hover:text-white"}`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Transcript */}
        <div className="h-64 overflow-y-auto p-4 space-y-3" style={{ scrollbarWidth: "none" }}>
          {messages.length === 0 && (
            <div className="h-full flex flex-col justify-center gap-3 p-4 text-left">
              <p className="text-sm text-[#e2e4ef] font-medium">Talk to {agent.name}</p>
              <p className="text-xs text-[#636680]">Voice: {agent.voice} · {agent.language.toUpperCase()}</p>
              <p className="text-xs text-[#636680]">
                {voiceConnectionState === "connecting" ? "Connecting voice..." : voiceConnectionState === "error" ? "Voice is unavailable. Chat and image messages remain available." : "Start voice when you are ready, or send a text message."}
              </p>
            </div>
          )}
          {messages.map(msg => (
                <div key={msg.id} className={cn("flex gap-2", msg.role === "user" ? "flex-row-reverse" : "")}>
                  <div className={cn(
                    "w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 text-xs",
                    msg.role === "user" ? "bg-[#1a2030] text-[#636680]" : "bg-[rgba(99,102,241,0.2)] text-[#6366f1]"
                  )}>
                    {msg.role === "user" ? <User className="w-3 h-3" /> : agent.logoDataUrl ? <img src={agent.logoDataUrl} alt="" className="h-6 w-6 rounded-full object-cover" /> : <Bot className="w-3 h-3" />}
                  </div>
                  <div className={cn(
                    "px-3 py-2 rounded-xl text-xs max-w-[75%]",
                    msg.role === "user" ? "bg-[#1a2030] text-[#b4b8cc]" : "bg-[rgba(99,102,241,0.1)] text-[#e2e4ef] border border-[rgba(99,102,241,0.15)]"
                  )}>
                    {msg.content}
                    {msg.images && msg.images.length > 0 && (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        {msg.images.map(image => (
                          <img
                            key={image.previewUrl}
                            src={image.previewUrl}
                            alt={`Attached image: ${image.name}`}
                            title={image.name}
                            className="max-h-28 max-w-full rounded-md object-contain"
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
          ))}
          {(processing || isListening || chatSending) && (
                <div className="flex gap-2">
                  {agent.logoDataUrl ? (
                    <img src={agent.logoDataUrl} alt="" className="h-6 w-6 shrink-0 rounded-full object-cover" />
                  ) : (
                    <div className="w-6 h-6 rounded-full bg-[rgba(99,102,241,0.2)] flex items-center justify-center flex-shrink-0">
                      <Bot className="w-3 h-3 text-[#6366f1]" />
                    </div>
                  )}
                  <div className="px-3 py-2 rounded-xl bg-[rgba(99,102,241,0.08)] border border-[rgba(99,102,241,0.15)] flex items-center gap-1">
                    {[0, 1, 2].map(i => (
                      <div key={i} className="w-1.5 h-1.5 rounded-full bg-[#6366f1] animate-bounce" style={{ animationDelay: `${i * 150}ms` }} />
                    ))}
                  </div>
                </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Controls */}
        <div className="p-4 border-t border-[rgba(99,102,241,0.14)]">
          {voiceConnectionState === "connecting" && (
            <p className="mb-2 text-center text-xs text-[#a0a3b8]" role="status">Connecting voice providers...</p>
          )}
          <form
                onSubmit={event => { event.preventDefault(); void sendChatMessage(); }}
                className="mb-3 space-y-2"
              >
                <input
                  ref={chatImageInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                  multiple
                  className="hidden"
                  onChange={event => {
                    selectChatImages(Array.from(event.currentTarget.files || []));
                    event.currentTarget.value = "";
                  }}
                />
                {chatImages.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {chatImages.map(image => (
                      <div key={image.previewUrl} className="relative h-14 w-14">
                        <img src={image.previewUrl} alt={`Preview: ${image.file.name}`} className="h-full w-full rounded-md object-cover" />
                        <button
                          type="button"
                          onClick={() => removeChatImage(image.previewUrl)}
                          aria-label={`Remove ${image.file.name}`}
                          title="Remove image"
                          className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[#1a2030] text-white"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => chatImageInputRef.current?.click()}
                    disabled={chatSending || processing || isListening || chatImages.length >= MAX_TEST_IMAGES_PER_MESSAGE}
                    aria-label="Attach images"
                    title="Attach images"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[rgba(99,102,241,0.15)] text-[#a5a8ff] hover:bg-[rgba(99,102,241,0.25)] disabled:opacity-40"
                  >
                    <Upload className="h-4 w-4" />
                  </button>
                  <input
                    value={chatInput}
                    onChange={event => setChatInput(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void sendChatMessage();
                      }
                    }}
                    disabled={chatSending || processing || isListening}
                    placeholder="Type a message or attach images..."
                    aria-label="Message the agent"
                    className="min-w-0 flex-1 rounded-lg border border-[rgba(99,102,241,0.2)] bg-[#111520] px-3 py-2.5 text-sm text-[#e2e4ef] placeholder:text-[#636680] outline-none focus:border-[#6366f1] focus:ring-1 focus:ring-[#6366f1] disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={(!chatInput.trim() && chatImages.length === 0) || chatSending || processing || isListening}
                    aria-label="Send message"
                    title="Send message"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#6366f1] text-white hover:bg-[#4f46e5] disabled:opacity-40"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </div>
          </form>
          <p className="mb-3 text-center text-xs text-[#8b8da3]" role="status" aria-live="polite">
            {isListening
              ? "Listening"
              : processing || chatSending
                ? "Processing response"
                : isSpeaking
                  ? "Speaking"
                  : voiceConnectionState === "connecting"
                    ? "Connecting"
                    : voiceConnectionState === "error"
                      ? "Voice connection error. Retry voice or continue by text."
                      : voiceConnectionState === "ready"
                        ? "Voice connected"
                        : "Voice disconnected. Chat and image messages are available."}
          </p>
          {!callActive ? (
            <button onClick={startCall}
              disabled={voiceConnectionState === "connecting"}
              className="w-full flex items-center justify-center gap-2 py-3 bg-[#22c55e] text-white text-sm font-semibold rounded-xl hover:bg-[#16a34a] transition-colors shadow-lg shadow-[rgba(34,197,94,0.25)] disabled:cursor-not-allowed disabled:opacity-50">
              <Phone className="w-4 h-4" /> {voiceConnectionState === "connecting" ? "Connecting voice..." : voiceConnectionState === "error" ? "Retry voice" : "Start Voice Conversation"}
            </button>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <button onClick={endCall}
                  className="w-12 h-12 rounded-full bg-[#ef4444] text-white flex items-center justify-center hover:bg-[#dc2626] transition-colors">
                  <StopCircle className="w-5 h-5" />
                </button>
                <button
                  onClick={handleDownloadTranscript}
                  className="flex items-center justify-center gap-2 px-3 py-2.5 bg-[#171d2e] border border-[rgba(99,102,241,0.2)] text-[#b4b8cc] text-[11px] font-medium rounded-xl hover:border-[rgba(99,102,241,0.4)] transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Transcript
                </button>
                {voiceConnectionState === "error" && (
                  <button
                    onClick={retryVoice}
                    className="flex h-10 items-center justify-center gap-2 rounded-lg border border-[rgba(99,102,241,0.2)] px-3 text-xs text-[#b4b8cc] hover:text-white"
                    aria-label="Retry voice connection"
                    title="Retry voice connection"
                  >
                    Retry voice
                  </button>
                )}
                <button
                  onClick={handleMic}
                  disabled={selectedInteractionMode === "chat" || voiceConnectionState !== "ready" || isListening || processing || chatSending}
                  className={cn(
                    "w-16 h-16 rounded-full flex items-center justify-center transition-all shadow-lg",
                    isListening
                      ? "bg-[#ef4444] animate-pulse shadow-[rgba(239,68,68,0.4)]"
                      : processing || chatSending
                      ? "bg-[#374151] text-[#636680] cursor-not-allowed"
                      : "bg-[#6366f1] text-white hover:bg-[#4f46e5] shadow-[rgba(99,102,241,0.4)]"
                  )}
                >
                  {isListening ? <Mic className="w-6 h-6 text-white" /> : <Mic className="w-6 h-6" />}
                </button>
                <div className="w-12 h-12 rounded-full bg-[#1a2030] flex items-center justify-center">
                  <Volume2 className="w-4 h-4 text-[#636680]" />
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── DASHBOARD ────────────────────────────────────────────────────────────────

interface DashboardProps {
  agents: Agent[];
  onCreateAgent: () => void;
  onPublishAgent: (agent: Agent) => void;
  onIntegrateAgent: (agent: Agent) => void;
  onEditAgent: (agent: Agent) => void;
  onUseAgent: (agent: Agent) => void;
  onDuplicateAgent: (agent: Agent) => void;
  onDeleteAgent: (id: string) => void;
}

function Dashboard({ agents, onCreateAgent, onPublishAgent, onIntegrateAgent, onEditAgent, onUseAgent, onDuplicateAgent, onDeleteAgent }: DashboardProps) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | AgentStatus>("all");
  const [sortBy, setSortBy] = useState<"name" | "lastUpdated" | "totalCalls">("lastUpdated");
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const PER_PAGE = 5;

  const filtered = agents
    .filter(a => {
      if (statusFilter !== "all" && a.status !== statusFilter) return false;
      if (search && !a.name.toLowerCase().includes(search.toLowerCase()) &&
          !a.description.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    })
    .sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "totalCalls") return b.totalCalls - a.totalCalls;
      return new Date(b.lastUpdated).getTime() - new Date(a.lastUpdated).getTime();
    });

  const totalPages = Math.ceil(filtered.length / PER_PAGE);
  const paged = filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE);

  const stats = [
    { label: "Total Agents", value: agents.length, icon: Bot, color: "text-[#6366f1]", bg: "bg-[rgba(99,102,241,0.1)]" },
    { label: "Published", value: agents.filter(a => a.status === "published").length, icon: CheckCircle, color: "text-[#22c55e]", bg: "bg-[rgba(34,197,94,0.1)]" },
    { label: "Total Calls", value: agents.reduce((acc, a) => acc + a.totalCalls, 0).toLocaleString(), icon: Phone, color: "text-[#38bdf8]", bg: "bg-[rgba(56,189,248,0.1)]" },
    { label: "In Testing", value: agents.filter(a => a.status === "testing").length, icon: Activity, color: "text-[#f59e0b]", bg: "bg-[rgba(245,158,11,0.1)]" },
  ];

  return (
    <div className="min-h-screen p-6 max-w-7xl mx-auto" style={{ fontFamily: "DM Sans, sans-serif" }}>
      {/* Header */}
      <div className="flex items-start justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold text-[#e2e4ef]" style={{ fontFamily: "Outfit, sans-serif" }}>Voice Agents</h1>
          <p className="text-sm text-[#636680] mt-1">Create, configure, and manage your AI voice agents</p>
        </div>
        <button
          onClick={onCreateAgent}
          className="flex items-center gap-2 px-4 py-2.5 bg-[#6366f1] text-white text-sm font-semibold rounded-xl hover:bg-[#4f46e5] transition-all shadow-lg shadow-[rgba(99,102,241,0.3)] hover:shadow-[rgba(99,102,241,0.4)] hover:-translate-y-0.5"
        >
          <Plus className="w-4 h-4" /> Create Voice Agent
        </button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {stats.map(stat => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className="p-4 bg-[#0d1018] border border-[rgba(99,102,241,0.14)] rounded-xl">
              <div className="flex items-center gap-3">
                <div className={cn("w-9 h-9 rounded-lg flex items-center justify-center", stat.bg)}>
                  <Icon className={cn("w-4 h-4", stat.color)} />
                </div>
                <div>
                  <p className="text-xl font-bold text-[#e2e4ef]" style={{ fontFamily: "Outfit, sans-serif" }}>{stat.value}</p>
                  <p className="text-xs text-[#636680]">{stat.label}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3 mb-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#3d4060]" />
          <input
            value={search} onChange={e => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search agents by name or description..."
            className="w-full pl-9 pr-3 py-2 bg-[#0d1018] border border-[rgba(99,102,241,0.18)] rounded-lg text-sm text-[#e2e4ef] placeholder-[#3d4060] outline-none focus:ring-1 focus:ring-[#6366f1] focus:border-[#6366f1] transition-colors"
          />
        </div>
        <div className="flex gap-2">
          {(["all", "published", "testing", "draft"] as const).map(s => (
            <button
              key={s}
              onClick={() => { setStatusFilter(s); setPage(1); }}
              className={cn(
                "px-3 py-2 text-xs rounded-lg border transition-colors",
                statusFilter === s
                  ? "bg-[rgba(99,102,241,0.15)] border-[rgba(99,102,241,0.4)] text-[#a78bfa]"
                  : "bg-[#0d1018] border-[rgba(99,102,241,0.14)] text-[#636680] hover:border-[rgba(99,102,241,0.3)] hover:text-[#b4b8cc]"
              )}
            >
              {s === "all" ? "All" : s.charAt(0).toUpperCase() + s.slice(1)}
            </button>
          ))}
          <select
            value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)}
            className="px-2 py-2 bg-[#0d1018] border border-[rgba(99,102,241,0.14)] rounded-lg text-xs text-[#636680] outline-none appearance-none pr-6"
          >
            <option value="lastUpdated">Latest</option>
            <option value="name">Name</option>
            <option value="totalCalls">Most Calls</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="bg-[#0d1018] border border-[rgba(99,102,241,0.14)] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[rgba(99,102,241,0.1)]">
                {["Agent", "Models", "Voice", "Status", "Calls", "Updated", ""].map((h, i) => (
                  <th key={i} className="text-left px-4 py-3 text-xs text-[#3d4060] font-medium uppercase tracking-wider font-mono whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paged.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-[#3d4060] text-sm">
                    No agents found. <button onClick={onCreateAgent} className="text-[#6366f1] hover:text-[#a78bfa]">Create your first agent</button>
                  </td>
                </tr>
              ) : paged.map((agent, idx) => (
                <tr key={agent.id} className={cn(
                  "border-b border-[rgba(99,102,241,0.06)] hover:bg-[rgba(99,102,241,0.04)] transition-colors",
                  idx === paged.length - 1 ? "border-b-0" : ""
                )}>
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[rgba(99,102,241,0.12)] flex items-center justify-center flex-shrink-0">
                        {agent.logoDataUrl
                          ? <img src={agent.logoDataUrl} alt={`${agent.name} logo`} className="h-8 w-8 rounded-lg object-cover" />
                          : <Bot className="w-4 h-4 text-[#6366f1]" />}
                      </div>
                      <div>
                        <p className="font-medium text-[#e2e4ef] text-sm leading-tight">{agent.name}</p>
                        <p className="text-xs text-[#3d4060] truncate max-w-[220px]">{agent.description}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="space-y-0.5">
                      <span className="block text-xs text-[#636680] font-mono">{STT_PROVIDERS[agent.sttProvider]?.badge || agent.sttProvider}</span>
                      <span className="block text-xs text-[#636680] font-mono">{LLM_PROVIDERS[agent.llmProvider]?.badge || agent.llmProvider} · {agent.llmModel.split("-").slice(0, 2).join("-")}</span>
                      <span className="block text-xs text-[#636680] font-mono">{TTS_PROVIDERS[agent.ttsProvider]?.badge || agent.ttsProvider}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3.5">
                    <div>
                      <p className="text-xs text-[#b4b8cc] capitalize">{agent.voice}</p>
                      <p className="text-xs text-[#3d4060]">{agent.language.toUpperCase()}</p>
                    </div>
                  </td>
                  <td className="px-4 py-3.5">
                    <StatusBadge status={agent.status} />
                  </td>
                  <td className="px-4 py-3.5">
                    <span className="text-sm text-[#b4b8cc] font-mono">{agent.totalCalls.toLocaleString()}</span>
                  </td>
                  <td className="px-4 py-3.5">
                    <span className="text-xs text-[#636680] font-mono whitespace-nowrap">{agent.lastUpdated}</span>
                  </td>
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-1 justify-end" onClick={e => e.stopPropagation()}>
                      {agent.status === "published" && (
                        <button
                          onClick={() => onUseAgent(agent)}
                          className="flex items-center gap-1 px-2.5 py-1.5 bg-[rgba(34,197,94,0.1)] border border-[rgba(34,197,94,0.25)] text-[#22c55e] text-xs rounded-lg hover:bg-[rgba(34,197,94,0.2)] transition-colors whitespace-nowrap"
                        >
                          <Phone className="w-3 h-3" /> Use
                        </button>
                      )}
                      {agent.status !== "published" && (
                        <button
                          onClick={() => onPublishAgent(agent)}
                          className="flex items-center gap-1 px-2.5 py-1.5 bg-[rgba(99,102,241,0.1)] border border-[rgba(99,102,241,0.2)] text-[#a78bfa] text-xs rounded-lg hover:bg-[rgba(99,102,241,0.2)] transition-colors whitespace-nowrap"
                        >
                          <Zap className="w-3 h-3" /> Publish
                        </button>
                      )}
                      {agent.status === "published" && (
                        <button
                          onClick={() => onIntegrateAgent(agent)}
                          className="flex items-center gap-1 px-2.5 py-1.5 bg-[rgba(34,197,94,0.08)] border border-[rgba(34,197,94,0.2)] text-[#22c55e] text-xs rounded-lg hover:bg-[rgba(34,197,94,0.16)] transition-colors whitespace-nowrap"
                        >
                          <Radio className="w-3 h-3" /> Integrate Agent
                        </button>
                      )}
                      <button
                        onClick={() => onEditAgent(agent)}
                        className="flex items-center gap-1 px-2.5 py-1.5 bg-[rgba(99,102,241,0.1)] border border-[rgba(99,102,241,0.2)] text-[#a78bfa] text-xs rounded-lg hover:bg-[rgba(99,102,241,0.2)] transition-colors"
                      >
                        <Settings className="w-3 h-3" /> Edit
                      </button>
                      <div className="relative">
                        <button
                          onClick={() => setActiveMenu(activeMenu === agent.id ? null : agent.id)}
                          className="p-1.5 rounded-lg text-[#3d4060] hover:text-[#636680] hover:bg-[#171d2e] transition-colors"
                        >
                          <MoreVertical className="w-3.5 h-3.5" />
                        </button>
                        {activeMenu === agent.id && (
                          <div className="absolute right-0 top-8 w-36 bg-[#0d1018] border border-[rgba(99,102,241,0.2)] rounded-xl shadow-2xl z-10 overflow-hidden">
                            <button
                              onClick={() => { onDuplicateAgent(agent); setActiveMenu(null); }}
                              className="w-full flex items-center gap-2 px-3 py-2 text-xs text-[#b4b8cc] hover:bg-[#171d2e] transition-colors"
                            >
                              <Copy className="w-3 h-3" /> Duplicate
                            </button>
                            <button
                              onClick={() => { onDeleteAgent(agent.id); setActiveMenu(null); }}
                              className="w-full flex items-center gap-2 px-3 py-2 text-xs text-[#ef4444] hover:bg-[rgba(239,68,68,0.1)] transition-colors"
                            >
                              <Trash2 className="w-3 h-3" /> Delete
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-[rgba(99,102,241,0.1)]">
            <span className="text-xs text-[#636680] font-mono">{filtered.length} agents</span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage(Math.max(1, page - 1))}
                disabled={page === 1}
                className="px-2 py-1 text-xs text-[#636680] hover:text-[#b4b8cc] disabled:opacity-30 transition-colors"
              >
                ← Prev
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                <button key={p} onClick={() => setPage(p)}
                  className={cn(
                    "w-6 h-6 text-xs rounded transition-colors",
                    p === page ? "bg-[#6366f1] text-white" : "text-[#636680] hover:text-[#b4b8cc]"
                  )}>{p}</button>
              ))}
              <button
                onClick={() => setPage(Math.min(totalPages, page + 1))}
                disabled={page === totalPages}
                className="px-2 py-1 text-xs text-[#636680] hover:text-[#b4b8cc] disabled:opacity-30 transition-colors"
              >
                Next →
              </button>
            </div>
          </div>
        )}
      </div>

      {agents.filter(a => a.status === "published").length > 0 && (
        <div className="mt-6 p-4 bg-[rgba(34,197,94,0.05)] border border-[rgba(34,197,94,0.2)] rounded-xl flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-[#22c55e]" style={{ fontFamily: "Outfit, sans-serif" }}>
              {agents.filter(a => a.status === "published").length} agent{agents.filter(a => a.status === "published").length > 1 ? "s" : ""} live in production
            </p>
            <p className="text-xs text-[#636680] mt-0.5">Click "Use" on any published agent to start a conversation</p>
          </div>
          <button onClick={() => onUseAgent(agents.find(a => a.status === "published")!)}
            className="flex items-center gap-2 px-4 py-2 bg-[rgba(34,197,94,0.15)] border border-[rgba(34,197,94,0.3)] text-[#22c55e] text-sm rounded-lg hover:bg-[rgba(34,197,94,0.25)] transition-colors font-medium">
            <Phone className="w-4 h-4" /> Use Agent
          </button>
        </div>
      )}
    </div>
  );
}

// ─── APP ROOT ─────────────────────────────────────────────────────────────────

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [view, setView] = useState<View>("dashboard");
  const [resumeCandidateId, setResumeCandidateId] = useState<string | null>(() =>
    typeof window !== "undefined" ? window.localStorage.getItem("activeOnboardingSessionId") : null,
  );
  const [onboardingGeneration, setOnboardingGeneration] = useState(0);
  const [resumeError, setResumeError] = useState("");
  const [createModeOpen, setCreateModeOpen] = useState(false);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [providerCatalog, setProviderCatalog] = useState<ProviderCatalog | null>(null);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [onboardingDraft, setOnboardingDraft] = useState<{ sessionId: string; fields: AgentFields } | null>(null);
  const [onboardingReviewSessionId, setOnboardingReviewSessionId] = useState<string | null>(null);
  const [voiceAgentContext, setVoiceAgentContext] = useState<{
    sessionId: string;
    agent: Agent;
    profile: BusinessProfile;
    startInTesting: boolean;
    openReviewOnMount: boolean;
    interactionMode: InteractionMode;
  } | null>(null);
  const [useAgentTarget, setUseAgentTarget] = useState<Agent | null>(null);
  const [integrationTarget, setIntegrationTarget] = useState<Agent | null>(null);
  const logoRequestsRef = useRef(new Map<string, Promise<Agent>>());


  useEffect(() => {
  let mounted = true;


  supabase.auth.getSession().then(({ data: { session } }) => {
    if (!mounted) return;


    setSession(session);
    setAuthLoading(false);
  });


  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((_event, session) => {
    setSession(session);
    setAuthLoading(false);
  });


  return () => {
    mounted = false;
    subscription.unsubscribe();
  };
}, []);

  useEffect(() => {
    let mounted = true;

    apiRequest("/providers")
      .then(data => {
        if (!mounted) return;
        setProviderCatalog(data);
        applyProviderCatalog(data);
      })
      .catch(error => {
        console.error("Failed to load providers:", error);
      });

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!session) return;

    let mounted = true;

    apiRequest("/api/v1/agents?page=1&page_size=100", {
      accessToken: session.access_token,
    })
      .then(data => {
        if (mounted) setAgents((data.items || []).map(mapAgent));
      })
      .catch(error => {
        console.error("Failed to load agents:", error);
      });

    return () => {
      mounted = false;
    };
  }, [session]);


if (authLoading) {
  return (
    <div className="min-h-screen bg-[#09090f] flex items-center justify-center">
      <p className="text-[#e2e4ef]">
        Checking authentication...
      </p>
    </div>
  );
}

if (!session) {
  window.location.href = window.location.origin;
  return null;
}






    const handleLogout = async () => {
  console.log("LOGOUT BUTTON CLICKED");

  const { error } = await supabase.auth.signOut();

  console.log("SIGN OUT RESULT:", { error });

  const { data: sessionData } = await supabase.auth.getSession();

  console.log("SESSION AFTER LOGOUT:", sessionData.session);
};



  // EVERYTHING ELSE YOU ALREADY HAVE



  const handleCreateAgent = () => {
    setCreateModeOpen(true);
  };

  const clearResumeCandidate = (sessionId: string) => {
    if (window.localStorage.getItem("activeOnboardingSessionId") === sessionId) {
      window.localStorage.removeItem("activeOnboardingSessionId");
    }
    setResumeCandidateId(current => current === sessionId ? null : current);
  };

  const openSavedAgent = async (agentId: string, fallbackAgent?: Agent) => {
    setOnboardingReviewSessionId(null);
    try {
      const data = await apiRequest(`/api/v1/agents/${agentId}`, {
        accessToken: session?.access_token,
      });
      const agent = mapAgent(data);
      if (agent.onboarding_session_id) {
        try {
          const onboardingSession = await apiRequest(
            `/api/v1/onboarding/sessions/${agent.onboarding_session_id}`,
            { accessToken: session?.access_token },
          );
          if (onboardingSession.profile) {
            setEditingAgent(null);
            setVoiceAgentContext({
              sessionId: agent.onboarding_session_id,
              agent,
              profile: onboardingSession.profile,
              startInTesting: false,
              openReviewOnMount: false,
              interactionMode: "voice",
            });
            setView("voice-test");
            return;
          }
        } catch {
          // Fall back to the saved agent configuration when its session is unavailable.
        }
      }
      setEditingAgent(agent);
      setView("wizard");
    } catch (error) {
      if (fallbackAgent) {
        setEditingAgent(fallbackAgent);
        setView("wizard");
        return;
      }
      setResumeError(error instanceof Error ? error.message : "The saved agent could not be opened.");
      setView("dashboard");
    }
  };

  const handleResumeUnavailable = async (sessionId: string, agentId?: string | null) => {
    clearResumeCandidate(sessionId);
    setOnboardingReviewSessionId(null);
    if (agentId) {
      await openSavedAgent(agentId);
      return;
    }
    setView("dashboard");
    setResumeError("This onboarding session is no longer resumable.");
  };

  const handleResumeOnboarding = async () => {
    if (!resumeCandidateId || !session?.access_token) return;
    const candidateId = resumeCandidateId;
    setResumeError("");
    try {
      const data = await apiRequest(`/api/v1/onboarding/sessions/${candidateId}`, {
        accessToken: session.access_token,
      });
      const agentId = typeof data.agent_id === "string" && data.agent_id.trim()
        ? data.agent_id
        : null;
      const completionRecorded = Boolean(data.completion_recorded ?? data.profile?.completion_recorded);
      if (completionRecorded && agentId) {
        try {
          await apiRequest(`/api/v1/agents/${agentId}`, {
            accessToken: session.access_token,
          });
          clearResumeCandidate(candidateId);
          await openSavedAgent(agentId);
          return;
        } catch {
          // A stale association must not prevent recovery of the onboarding session.
        }
      }
      setOnboardingReviewSessionId(candidateId);
      setOnboardingGeneration(current => current + 1);
      setView("voice-onboarding");
    } catch (error) {
      const message = error instanceof Error ? error.message : "The onboarding session could not be reopened.";
      if (message.toLowerCase().includes("onboarding session not found")) {
        clearResumeCandidate(candidateId);
      }
      setResumeError(message);
    }
  };

  const handleReviewOnboardingConversation = async () => {
    const onboardingSessionId = voiceAgentContext?.sessionId;
    if (!onboardingSessionId || !session?.access_token) return;
    setResumeError("");
    try {
      const data = await apiRequest(`/api/v1/onboarding/sessions/${onboardingSessionId}`, {
        accessToken: session.access_token,
      });
      const completionRecorded = Boolean(data.completion_recorded ?? data.profile?.completion_recorded);
      if (completionRecorded && data.agent_id) {
        clearResumeCandidate(onboardingSessionId);
        setResumeError("This onboarding conversation is complete. The saved agent remains available for editing.");
        return;
      }
      setResumeCandidateId(onboardingSessionId);
      setOnboardingReviewSessionId(onboardingSessionId);
      setOnboardingGeneration(current => current + 1);
      setView("voice-onboarding");
    } catch (error) {
      const message = error instanceof Error ? error.message : "The onboarding conversation could not be reopened.";
      if (message.toLowerCase().includes("onboarding session not found")) {
        clearResumeCandidate(onboardingSessionId);
      }
      setResumeError(message);
    }
  };

  const handleCreatePromptAgent = () => {
    setCreateModeOpen(false);
    setEditingAgent(null);
    setOnboardingDraft(null);
    setOnboardingReviewSessionId(null);
    setView("wizard");
  };

  const handleCreateVoiceAgent = () => {
    setCreateModeOpen(false);
    setEditingAgent(null);
    setOnboardingDraft(null);
    setOnboardingReviewSessionId(null);
    setResumeError("");
    setOnboardingGeneration(current => current + 1);
    setView("voice-onboarding");
  };

  const handleEditAgent = (agent: Agent) => {
    setOnboardingDraft(null);
    setOnboardingReviewSessionId(null);
    setResumeError("");
    void openSavedAgent(agent.id, agent);
  };

  const handleSaveAgent = async (
    form: AgentForm,
    onboardingSessionId?: string,
    agentId?: string,
  ): Promise<Agent> => {
    const currentAgentId = agentId || editingAgent?.id;
    const payload: AgentForm & { onboarding_session_id?: string } = { ...form };
    if (!currentAgentId && onboardingSessionId) {
      payload.onboarding_session_id = onboardingSessionId;
      payload.status = "draft";
    }
    try {
      const data = await apiRequest(
        currentAgentId ? `/api/v1/agents/${currentAgentId}` : "/api/v1/agents",
        {
          method: currentAgentId ? "PATCH" : "POST",
          body: JSON.stringify(payload),
          accessToken: session?.access_token,
        },
      );
      const savedAgent = mapAgent(data);

      setAgents(prev => prev.some(agent => agent.id === savedAgent.id)
        ? prev.map(agent => agent.id === savedAgent.id ? savedAgent : agent)
        : [savedAgent, ...prev]);
      return savedAgent;
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : "Agent draft could not be saved. Please retry.");
    }
  };

  const handleEnsureVoiceAgentLogo = async (
    agent: Agent,
    form: AgentForm,
    regenerate = false,
  ): Promise<Agent> => {
    const pending = logoRequestsRef.current.get(agent.id);
    if (pending) return pending;
    if (!regenerate && (agent.logoDataUrl || form.logoDataUrl)) return agent;

    let regenerationSeed = "";
    if (regenerate) {
      regenerationSeed = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random()}`;
    }
    const logoDataUrl = generateAgentLogoDataUrl(agent.id, form, regenerationSeed);
    const request = handleSaveAgent({ ...form, logoDataUrl }, undefined, agent.id).then(saved => {
      setVoiceAgentContext(current => current?.agent.id === saved.id
        ? { ...current, agent: saved }
        : current);
      return saved;
    });
    logoRequestsRef.current.set(agent.id, request);
    try {
      return await request;
    } finally {
      if (logoRequestsRef.current.get(agent.id) === request) {
        logoRequestsRef.current.delete(agent.id);
      }
    }
  };

  const handlePublishAgent = async (agent: Agent) => {
    if (!window.confirm("Approve this configuration and publish it now?")) return;
    try {
      const publishedAgent = await handleSaveAgent(
        { ...formFromAgent(agent), status: "published" },
        undefined,
        agent.id,
      );
      if (publishedAgent.status !== "published") {
        throw new Error("The backend did not confirm that this agent was published.");
      }
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Agent could not be published. Please retry.");
    }
  };

  const handleOnboardingAgent = async (
    sessionId: string,
    fields: AgentFields,
    profile: BusinessProfile,
    associatedAgentId?: string | null,
    startInTesting = false,
    navigate = true,
    synchronize = false,
    interactionMode: InteractionMode = "voice",
  ): Promise<{ id: string }> => {
    let agent;
    let resolvedAgentId = associatedAgentId || null;
    if (!resolvedAgentId) {
      const onboardingSession = await apiRequest(`/api/v1/onboarding/sessions/${sessionId}`, {
        accessToken: session.access_token,
      });
      resolvedAgentId = onboardingSession.agent_id || null;
    }
    if (resolvedAgentId) {
      const existing = await apiRequest(`/api/v1/agents/${resolvedAgentId}`, {
        accessToken: session.access_token,
      });
      const existingAgent = mapAgent(existing);
      const existingForm = formFromAgent(existingAgent);
      const previousProfile = voiceAgentContext?.sessionId === sessionId
        ? voiceAgentContext.profile
        : profile;
      const skipped = new Set(profile.resolved_optional_fields || []);
      const profileChanged = (keys: Array<keyof BusinessProfile>) => keys.some(key =>
        JSON.stringify(profile[key]) !== JSON.stringify(previousProfile[key]),
      );
      const contextKeys: Array<keyof BusinessProfile> = [
        "business_name", "description", "industry", "location", "brands", "products_services",
      ];
      const instructionKeys: Array<keyof BusinessProfile> = [
        "agent_name", "agent_purpose", "agent_responsibilities", "target_customers", "customer_needs",
        "agent_personality", "communication_tone", "language", "business_rules", "escalation_rules",
        "human_handoff_conditions", "business_name", "description", "industry", "location", "brands",
        "products_services",
      ];
      const configuration = (
        field: "name" | "description" | "purpose" | "goals" | "personality" | "tone" | "language" | "businessContext" | "systemInstructions" | "escalationRules" | "humanHandoffConditions",
        value: string,
        keys: Array<keyof BusinessProfile>,
        aliases: string[],
      ): string => {
        const existingValue = existingForm[field];
        const draftValue = typeof existingValue === "string" ? existingValue : "";
        const configurationChanged = JSON.stringify(profile.agent_configuration?.[field])
          !== JSON.stringify(previousProfile.agent_configuration?.[field]);
        const shouldReplace = !draftValue.trim()
          || configurationChanged
          || profileChanged(keys)
          || aliases.some(alias => skipped.has(alias));
        if (synchronize && configurationChanged) return value;
        return value.trim() && (!synchronize || shouldReplace) ? value : draftValue || value;
      };
      agent = await handleSaveAgent({
        ...existingForm,
        name: configuration("name", fields.name || existingForm.name || "New agent", ["agent_name"], ["name"]),
        description: configuration("description", fields.description, ["description", "agent_purpose", "agent_responsibilities"], ["description"]),
        agentType: "custom",
        purpose: configuration("purpose", fields.purpose, ["agent_purpose"], []),
        goals: configuration("goals", fields.goals, ["agent_responsibilities"], []),
        personality: configuration("personality", fields.personality || "", ["agent_personality"], ["personality"]),
        tone: configuration("tone", fields.tone, ["communication_tone"], ["tone"]),
        language: configuration("language", fields.language, ["language"], ["language"]),
        businessContext: configuration("businessContext", fields.businessContext, contextKeys, ["businessContext"]),
        systemInstructions: configuration("systemInstructions", fields.systemInstructions || "", instructionKeys, ["instructions"]),
        allowedTopics: profile.agent_configuration && Object.prototype.hasOwnProperty.call(profile.agent_configuration, "allowedTopics")
          ? fields.allowedTopics || []
          : fields.allowedTopics?.length ? fields.allowedTopics : existingForm.allowedTopics,
        restrictedTopics: profile.agent_configuration && Object.prototype.hasOwnProperty.call(profile.agent_configuration, "restrictedTopics")
          ? fields.restrictedTopics || []
          : fields.restrictedTopics?.length ? fields.restrictedTopics : existingForm.restrictedTopics,
        escalationRules: configuration("escalationRules", fields.escalationRules || "", ["escalation_rules"], ["escalationRules"]),
        humanHandoffConditions: configuration("humanHandoffConditions", fields.humanHandoffConditions || "", ["human_handoff_conditions"], ["humanHandoffConditions"]),
      }, undefined, resolvedAgentId);
    } else {
      const initialForm = voiceAgentForm(fields);
      agent = await handleSaveAgent(initialForm, sessionId);
    }
    setVoiceAgentContext({
      sessionId,
      agent,
      profile,
      startInTesting,
      openReviewOnMount: navigate && !startInTesting,
      interactionMode,
    });
    if (navigate) setView("voice-test");
    return { id: agent.id };
  };

  const handleSyncOnboardingAgent = async (
    sessionId: string,
    fields: AgentFields,
    profile: BusinessProfile,
    associatedAgentId: string,
    interactionMode: InteractionMode,
  ) => {
    await handleOnboardingAgent(sessionId, fields, profile, associatedAgentId, false, false, true, interactionMode);
  };

  const handleSaveVoiceReview = async (
    sessionId: string,
    agent: Agent,
    form: AgentForm,
    profile: BusinessProfile,
  ): Promise<{ agent: Agent; profile: BusinessProfile }> => {
    const baselineForm = formFromAgent(agent);
    const reviewedAgentFields: AgentFields = {
      name: form.name,
      description: form.description,
      purpose: form.purpose,
      goals: form.goals,
      personality: form.personality,
      tone: form.tone,
      language: form.language,
      businessContext: form.businessContext,
      systemInstructions: form.systemInstructions,
      allowedTopics: form.allowedTopics,
      restrictedTopics: form.restrictedTopics,
      escalationRules: form.escalationRules,
      humanHandoffConditions: form.humanHandoffConditions,
    };
    const manualAgentFields = (Object.keys(reviewedAgentFields) as Array<keyof AgentFields>).filter(field =>
      JSON.stringify(reviewedAgentFields[field]) !== JSON.stringify(baselineForm[field]),
    );
    const profileValues = Object.fromEntries(
      editableProfileFields.map(field => [field, profile[field]]),
    );
    const reviewed = await apiRequest(
      `/api/v1/onboarding/sessions/${sessionId}/profile`,
      {
        method: "PATCH",
        body: JSON.stringify({
          ...profileValues,
          agent_fields: reviewedAgentFields,
          manual_agent_fields: manualAgentFields,
        }),
        accessToken: session.access_token,
      },
    );
    const refreshedFields: AgentFields = await apiRequest(
      `/api/v1/onboarding/sessions/${sessionId}/agent-fields`,
      { method: "POST", accessToken: session.access_token },
    );
    const baselineProfile = voiceAgentContext?.sessionId === sessionId
      ? voiceAgentContext.profile
      : profile;
    const profileFieldChanged = (field: keyof BusinessProfile) =>
      JSON.stringify(profile[field]) !== JSON.stringify(baselineProfile[field]);
    const businessContextChanged = [
      "business_name",
      "description",
      "industry",
      "location",
      "brands",
      "products_services",
      "target_customers",
      "customer_needs",
    ].some(field => profileFieldChanged(field as keyof BusinessProfile));
    const updatedForm: AgentForm = {
      ...form,
      name: profileFieldChanged("agent_name") ? refreshedFields.name || form.name || "New agent" : form.name,
      description: profileFieldChanged("description") ? refreshedFields.description || form.description : form.description,
      purpose: profileFieldChanged("agent_purpose") ? refreshedFields.purpose || form.purpose : form.purpose,
      goals: profileFieldChanged("agent_responsibilities") ? refreshedFields.goals || form.goals : form.goals,
      personality: profileFieldChanged("agent_personality") ? refreshedFields.personality || "" : form.personality,
      tone: profileFieldChanged("communication_tone") ? refreshedFields.tone || form.tone : form.tone,
      language: profileFieldChanged("language") ? refreshedFields.language || form.language : form.language,
      businessContext: businessContextChanged ? refreshedFields.businessContext || form.businessContext : form.businessContext,
      systemInstructions: form.systemInstructions !== baselineForm.systemInstructions
        ? form.systemInstructions
        : refreshedFields.systemInstructions || form.systemInstructions,
      allowedTopics: manualAgentFields.includes("allowedTopics")
        ? form.allowedTopics
        : refreshedFields.allowedTopics || form.allowedTopics,
      restrictedTopics: manualAgentFields.includes("restrictedTopics")
        ? form.restrictedTopics
        : refreshedFields.restrictedTopics || form.restrictedTopics,
      escalationRules: profileFieldChanged("escalation_rules")
        ? refreshedFields.escalationRules || form.escalationRules
        : form.escalationRules,
      humanHandoffConditions: profileFieldChanged("human_handoff_conditions")
        ? refreshedFields.humanHandoffConditions || form.humanHandoffConditions
        : form.humanHandoffConditions,
    };
    const savedAgent = await handleSaveAgent(updatedForm, undefined, agent.id);
    setVoiceAgentContext(current => current
      ? { ...current, agent: savedAgent, profile: reviewed.profile, openReviewOnMount: false }
      : current);
    return { agent: savedAgent, profile: reviewed.profile };
  };

  const handlePublishVoiceAgent = async (agent: Agent, form: AgentForm) => {
    const publishedAgent = await handleSaveAgent({ ...form, status: "published" }, undefined, agent.id);
    if (publishedAgent.status !== "published") {
      throw new Error("The backend did not confirm that this agent was published.");
    }
    setVoiceAgentContext(current => current ? { ...current, agent: publishedAgent } : current);
    setView("dashboard");
    return publishedAgent;
  };

  const handleDuplicateAgent = async (agent: Agent) => {
    try {
      const data = await apiRequest("/api/v1/agents", {
        method: "POST",
        body: JSON.stringify({ ...agent, name: `${agent.name} (Copy)`, status: "draft" }),
        accessToken: session?.access_token,
      });
      setAgents(prev => [mapAgent(data), ...prev]);
    } catch (error) {
      console.error("Failed to duplicate agent:", error);
      window.alert(error instanceof Error ? error.message : "Failed to duplicate agent");
    }
  };

  const handleDeleteAgent = async (id: string) => {
    try {
      await apiRequest(`/api/v1/agents/${id}`, {
        method: "DELETE",
        accessToken: session?.access_token,
      });
      setAgents(prev => prev.filter(agent => agent.id !== id));
    } catch (error) {
      console.error("Failed to delete agent:", error);
      window.alert(error instanceof Error ? error.message : "Failed to delete agent");
    }
  };

  const getInitialForm = (): AgentForm => {
    if (!editingAgent) {
      if (!onboardingDraft) return { ...defaultForm };
      const fields = onboardingDraft.fields;
      return {
        ...defaultForm,
        name: fields.name || defaultForm.name,
        description: fields.description || defaultForm.description,
        purpose: fields.purpose || defaultForm.purpose,
        businessContext: fields.businessContext || defaultForm.businessContext,
        goals: fields.goals || defaultForm.goals,
        tone: fields.tone || defaultForm.tone,
        language: fields.language || defaultForm.language,
        status: "draft",
      };
    }
    const restored = { ...defaultForm };
    const savedForm = editingAgent as unknown as Partial<AgentForm>;
    for (const field of Object.keys(defaultForm) as (keyof AgentForm)[]) {
      if (savedForm[field] !== undefined) {
        (restored as Record<keyof AgentForm, AgentForm[keyof AgentForm]>)[field] = savedForm[field] as AgentForm[keyof AgentForm];
      }
    }
    return restored;
  };

  return (
    <div className="min-h-screen bg-[#07090f]">
      {/* Global nav */}
      <header className="sticky top-0 z-40 border-b border-[rgba(99,102,241,0.14)] bg-[#09090f]/95 backdrop-blur-sm">
        <div className="flex items-center gap-4 px-6 h-14">
          <div className="flex items-center gap-2 mr-4">
            <div className="w-7 h-7 rounded-lg bg-[#6366f1] flex items-center justify-center">
              <Radio className="w-3.5 h-3.5 text-white" />
            </div>
            <span className="text-sm font-bold text-[#e2e4ef]" style={{ fontFamily: "Outfit, sans-serif" }}>VoxAgent</span>
          </div>
          <nav className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {[
              { label: "Agents", view: "dashboard" as const },
              { label: "Templates", view: null },
              { label: "Analytics", view: null },
              { label: "Docs", view: null },
  
            ].map(item => (
              <button key={item.label}
                className={cn(
                  "shrink-0 px-3 py-1.5 text-sm rounded-lg transition-colors",
                  (item.view === view || (item.label === "Agents" && view === "wizard"))
                    ? "text-[#e2e4ef] bg-[rgba(99,102,241,0.12)]"
                    : "text-[#636680] hover:text-[#b4b8cc] hover:bg-[#111520]"
                )}
                onClick={() => { if (item.view) setView(item.view); }}
              >
                {item.label}
              </button>
            ))}
          </nav>
          {view === "dashboard" && resumeCandidateId && (
            <button
              type="button"
              onClick={() => void handleResumeOnboarding()}
              className="shrink-0 rounded-md border border-[rgba(99,102,241,0.2)] px-3 py-1.5 text-sm text-[#b4b8cc] hover:bg-[#111520] hover:text-white"
            >
              Resume setup
            </button>
          )}
          <div className="ml-auto flex items-center gap-3">
            <button
  onClick={handleLogout}
  className="px-3 py-1.5 text-sm rounded-lg text-[#b4b8cc] hover:bg-[#111520]"
>
  Logout
</button>

            <button className="p-1.5 rounded-lg text-[#636680] hover:text-[#b4b8cc] hover:bg-[#111520] transition-colors">
              <Bell className="w-4 h-4" />
            </button>
            <button className="p-1.5 rounded-lg text-[#636680] hover:text-[#b4b8cc] hover:bg-[#111520] transition-colors">
              <Settings className="w-4 h-4" />
            </button>
            <div className="w-7 h-7 rounded-full bg-gradient-to-br from-[#6366f1] to-[#a78bfa] flex items-center justify-center text-xs font-bold text-white">
              A
            </div>
          </div>
        </div>
      </header>

      {resumeError && (
        <p role="alert" className="px-6 pt-3 text-sm text-[#f87171]">{resumeError}</p>
      )}

      <Dialog open={createModeOpen} onOpenChange={setCreateModeOpen}>
        <DialogContent className="border-[rgba(99,102,241,0.2)] bg-[#0d1018] text-[#e2e4ef]">
          <DialogHeader>
            <DialogTitle style={{ fontFamily: "Outfit, sans-serif" }}>Choose an agent mode</DialogTitle>
            <DialogDescription className="text-[#8b8da3]">
              Select how you want to create your agent.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <button
              onClick={handleCreatePromptAgent}
              className="rounded-lg border border-[rgba(99,102,241,0.2)] bg-[#111520] px-4 py-3 text-left text-sm font-semibold text-[#e2e4ef] transition-colors hover:border-[#6366f1] hover:bg-[rgba(99,102,241,0.12)]"
            >
              <span className="block">Prompt Mode</span>
              <span className="mt-1 block text-xs font-normal text-[#8b8da3]">Build your agent by defining its instructions, behavior, and capabilities.</span>
            </button>
            <button
              onClick={handleCreateVoiceAgent}
              className="rounded-lg border border-[rgba(99,102,241,0.2)] bg-[#111520] px-4 py-3 text-left text-sm font-semibold text-[#e2e4ef] transition-colors hover:border-[#6366f1] hover:bg-[rgba(99,102,241,0.12)]"
            >
              <span className="block">Voice Mode</span>
              <span className="mt-1 block text-xs font-normal text-[#8b8da3]">Tell us what you want your assistant to do. Speak naturally or type, and we&apos;ll help fill in the details.</span>
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Views */}
      {view === "dashboard" && (
        <Dashboard
          agents={agents}
          onCreateAgent={handleCreateAgent}
          onPublishAgent={handlePublishAgent}
          onIntegrateAgent={setIntegrationTarget}
          onEditAgent={handleEditAgent}
          onUseAgent={setUseAgentTarget}
          onDuplicateAgent={handleDuplicateAgent}
          onDeleteAgent={handleDeleteAgent}
        />
      )}

      <div className={view === "voice-onboarding" ? "xl:h-[calc(100dvh-3.5rem)] xl:min-h-0 xl:overflow-hidden" : "hidden"} aria-hidden={view !== "voice-onboarding"}>
        <VoiceOnboarding
          key={`${onboardingGeneration}:${onboardingReviewSessionId || "new"}`}
          active={view === "voice-onboarding"}
          resumeSessionId={onboardingReviewSessionId}
          onSessionStarted={sessionId => setResumeCandidateId(sessionId)}
          onSessionFinished={sessionId => {
            clearResumeCandidate(sessionId);
            setOnboardingReviewSessionId(current => current === sessionId ? null : current);
          }}
          onResumeUnavailable={handleResumeUnavailable}
          onCreateAgent={(sessionId, fields, profile, associatedAgentId, interactionMode = "voice") =>
            handleOnboardingAgent(sessionId, fields, profile, associatedAgentId, false, true, false, interactionMode)}
          onSyncAgent={handleSyncOnboardingAgent}
        />
      </div>

      {voiceAgentContext && (
        <div className={view === "voice-test" ? "" : "hidden"} aria-hidden={view !== "voice-test"}>
          <VoiceAgentWorkspace
            key={`${voiceAgentContext.sessionId}:${voiceAgentContext.agent.id}:${voiceAgentContext.agent.lastUpdated}:${voiceAgentContext.openReviewOnMount ? "review" : "normal"}`}
            sessionId={voiceAgentContext.sessionId}
            startInTesting={voiceAgentContext.startInTesting}
            openReviewOnMount={voiceAgentContext.openReviewOnMount}
            interactionMode={voiceAgentContext.interactionMode}
            onInteractionModeChange={interactionMode => setVoiceAgentContext(current =>
              current ? { ...current, interactionMode } : current)}
            active={view === "voice-test"}
            agent={voiceAgentContext.agent}
            profile={voiceAgentContext.profile}
            accessToken={session.access_token}
            providerCatalog={providerCatalog}
            onBack={() => setView("dashboard")}
            onReviewConversation={() => void handleReviewOnboardingConversation()}
            onSave={handleSaveVoiceReview}
            onPublish={handlePublishVoiceAgent}
            onEnsureLogo={handleEnsureVoiceAgentLogo}
          />
        </div>
      )}

      {view === "wizard" && (
        <AgentWizard
          key={editingAgent?.id || "new"}
          initialForm={getInitialForm()}
          accessToken={session.access_token}
          onboardingSessionId={onboardingDraft?.sessionId}
          onBack={() => setView("dashboard")}
          onSave={handleSaveAgent}
          isEditing={!!editingAgent}
          editingId={editingAgent?.id}
        />
      )}

      {useAgentTarget && (
        <UseAgentModal agent={useAgentTarget} accessToken={session.access_token} onClose={() => setUseAgentTarget(null)} />
      )}
      {integrationTarget && (
        <IntegrateAgentModal
          agent={integrationTarget}
          accessToken={session.access_token}
          onClose={() => setIntegrationTarget(null)}
        />
      )}
    </div>
  );
}
