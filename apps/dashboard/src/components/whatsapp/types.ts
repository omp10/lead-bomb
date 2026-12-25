export interface WaConfig {
  dailyTemplateLimit: number;
  perMinute: number;
  minDaysBetweenTemplates: number;
  maxAiRepliesPerChatPerDay: number;
  quietChatFollowUp: boolean;
  pauseAtStopRate: number;
}

export interface Overview {
  provider: string;
  providerName: string;
  connected: boolean;
  receives: boolean;
  chats: boolean;
  canListTemplates: boolean;
  testMode: boolean;
  config: WaConfig;
  opening: { name: string; language: string; variables: string[] } | null;
  optedIn: number;
  templatesToday: number;
  last30Days: { sent: number; delivered: number; read: number; failed: number; waiting: number; chatsWithReply: number; stopped: number };
  agents: { key: string; name: string }[];
  methods: { value: string; label: string }[];
}

export interface Template {
  id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  body: string;
  blanks: string[];
  buttons: string[];
  quality: string | null;
  unusable: string | null;
}

export interface Results {
  people: number;
  waiting: number;
  skipped: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  replied: number;
  stopped: number;
  hot: number;
  warm: number;
  meetings: number;
}

export interface Campaign {
  id: string;
  name: string;
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'DONE';
  pausedReason: string | null;
  dailyLimit: number;
  autoEnroll: boolean;
  agentKey: string | null;
  template: { name: string; language: string; body: string };
  followUpTemplate: { name: string } | null;
  followUpAfterDays: number;
  results: Results | null;
}

export interface Audience {
  count: number;
  example: { fullName: string | null; companyName: string; city: string | null } | null;
}
