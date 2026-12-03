import { create } from 'zustand';
import {
  resolveDefaultFontScaleLevel,
  type FontScaleLevel,
} from '../theme/tokens.ts';

export type SystemStatusLevel = 'ready' | 'attention' | 'unavailable';
export type OnboardingStatus = 'pending' | 'completed' | 'skipped';
export type VoiceGender = 'female' | 'male';
export type DominantHand = 'left' | 'right';
export type PermissionCheckState =
  | 'unknown'
  | 'granted'
  | 'denied'
  | 'never_ask_again';

export type AuthProviderType = 'google' | 'password' | 'guest';

export interface UserAccountInfo {
  isLoggedIn: boolean;
  email?: string;
  displayName?: string;
  provider?: AuthProviderType;
  photoUrl?: string;
  syncStatus: 'offline' | 'synced' | 'pending';
}

export interface ConversationEntry {
  id: string;
  speaker: 'me' | 'other';
  text: string;
  tMs: number;
}

/** O(1) typical reverse lookup avoiding array copies during frequent UI renders. */
export function findLatestBySpeaker(
  history: readonly ConversationEntry[],
  speaker: ConversationEntry['speaker']
): ConversationEntry | undefined {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i]?.speaker === speaker) {
      return history[i];
    }
  }
  return undefined;
}

export interface PersistedSettingsSnapshot {
  fontLevel?: FontScaleLevel;
  highContrast?: boolean;
  speechRate?: number;
  voiceGender?: VoiceGender;
  dominantHand?: DominantHand;
  emergencyInfo?: string;
  onboardingStatus?: OnboardingStatus;
  accountEnabled?: boolean;
  userAccount?: UserAccountInfo;
}

type SettingsPersistListener = (settings: Required<PersistedSettingsSnapshot>) => void;
let persistListener: SettingsPersistListener | null = null;

export function registerSettingsPersistListener(
  listener: SettingsPersistListener | null
): void {
  persistListener = listener;
}

export interface HistoryPersistListener {
  onAdd: (entry: ConversationEntry) => void;
  onClear: () => void;
}

let historyPersistListener: HistoryPersistListener | null = null;

export function registerHistoryPersistListener(
  listener: HistoryPersistListener | null
): void {
  historyPersistListener = listener;
}

function notifyPersist(state: SystemStoreState): void {
  persistListener?.({
    fontLevel: state.fontLevel,
    highContrast: state.highContrast,
    speechRate: state.speechRate,
    voiceGender: state.voiceGender,
    dominantHand: state.dominantHand,
    emergencyInfo: state.emergencyInfo,
    onboardingStatus: state.onboardingStatus,
    accountEnabled: state.accountEnabled,
    userAccount: state.userAccount,
  });
}

export interface SystemStoreState {
  statusLight: SystemStatusLevel;
  statusDetail: string | null;
  fontLevel: FontScaleLevel;
  highContrast: boolean;
  speechRate: number;
  voiceGender: VoiceGender;
  dominantHand: DominantHand;
  reduceMotion: boolean;
  isFlipped180: boolean;
  speakingText: string | null;
  emergencyInfo: string;
  onboardingStatus: OnboardingStatus;
  permissionState: PermissionCheckState;
  accountEnabled: boolean;
  userAccount: UserAccountInfo;
  history: ConversationEntry[];

  setStatusLight: (level: SystemStatusLevel, detail?: string | null) => void;
  setFontLevel: (level: FontScaleLevel) => void;
  initFontScaleFromSystem: (systemFontScale: number) => void;
  setHighContrast: (enabled: boolean) => void;
  setSpeechRate: (rate: number) => void;
  setVoiceGender: (gender: VoiceGender) => void;
  setDominantHand: (hand: DominantHand) => void;
  setReduceMotion: (enabled: boolean) => void;
  toggleFlip180: () => void;
  setSpeakingText: (text: string | null) => void;
  setEmergencyInfo: (text: string) => void;
  setOnboardingStatus: (status: OnboardingStatus) => void;
  setPermissionState: (state: PermissionCheckState) => void;
  setAccountEnabled: (enabled: boolean) => void;
  loginUser: (email: string) => void;
  loginWithGoogle: (email?: string, name?: string) => void;
  loginWithEmail: (email: string, displayName?: string) => void;
  registerUser: (email: string, displayName: string) => void;
  logoutUser: () => void;
  applyPersistedSettings: (snapshot: PersistedSettingsSnapshot) => void;
  addHistoryEntry: (speaker: 'me' | 'other', text: string, tMs?: number) => void;
  clearHistory: () => void;
}

export const useSystemStore = create<SystemStoreState>((set, get) => ({
  statusLight: 'ready',
  statusDetail: null,
  fontLevel: 'small',
  highContrast: false,
  speechRate: 1.0,
  voiceGender: 'female',
  dominantHand: 'right',
  reduceMotion: false,
  isFlipped180: false,
  speakingText: null,
  emergencyInfo: '',
  onboardingStatus: 'pending',
  permissionState: 'unknown',
  accountEnabled: false,
  userAccount: {
    isLoggedIn: false,
    provider: 'guest',
    syncStatus: 'offline',
  },
  history: [],

  setStatusLight: (statusLight, statusDetail = null) =>
    set({ statusLight, statusDetail }),
  setFontLevel: (fontLevel) => {
    set({ fontLevel });
    notifyPersist(get());
  },
  initFontScaleFromSystem: (systemFontScale) =>
    set((s) => ({
      fontLevel:
        s.onboardingStatus === 'pending'
          ? resolveDefaultFontScaleLevel(systemFontScale)
          : s.fontLevel,
    })),
  setHighContrast: (highContrast) => {
    set({ highContrast });
    notifyPersist(get());
  },
  setSpeechRate: (speechRate) => {
    set({ speechRate });
    notifyPersist(get());
  },
  setVoiceGender: (voiceGender) => {
    set({ voiceGender });
    notifyPersist(get());
  },
  setDominantHand: (dominantHand) => {
    set({ dominantHand });
    notifyPersist(get());
  },
  setReduceMotion: (reduceMotion) => set({ reduceMotion }),
  toggleFlip180: () => set((s) => ({ isFlipped180: !s.isFlipped180 })),
  setSpeakingText: (speakingText) => set({ speakingText }),
  setEmergencyInfo: (emergencyInfo) => {
    set({ emergencyInfo });
    notifyPersist(get());
  },
  setOnboardingStatus: (onboardingStatus) => {
    set({ onboardingStatus });
    notifyPersist(get());
  },
  setPermissionState: (permissionState) => set({ permissionState }),
  setAccountEnabled: (accountEnabled) => {
    set({
      accountEnabled,
      userAccount: accountEnabled
        ? get().userAccount
        : { isLoggedIn: false, provider: 'guest', syncStatus: 'offline' },
    });
    notifyPersist(get());
  },
  loginUser: (email: string) => {
    if (!get().accountEnabled) return;
    const cleanEmail = email.trim() || 'nguoidung@example.com';
    set({
      userAccount: {
        isLoggedIn: true,
        email: cleanEmail,
        displayName: cleanEmail.split('@')[0],
        provider: 'password',
        syncStatus: 'synced',
      },
    });
    notifyPersist(get());
  },
  loginWithGoogle: (email = 'nguoidung.google@gmail.com', name = 'Người dùng Google') => {
    if (!get().accountEnabled) return;
    set({
      userAccount: {
        isLoggedIn: true,
        email,
        displayName: name,
        provider: 'google',
        syncStatus: 'synced',
      },
    });
    notifyPersist(get());
  },
  loginWithEmail: (email: string, displayName?: string) => {
    if (!get().accountEnabled) return;
    const cleanEmail = email.trim() || 'nguoidung@example.com';
    const cleanName = displayName?.trim() || cleanEmail.split('@')[0];
    set({
      userAccount: {
        isLoggedIn: true,
        email: cleanEmail,
        displayName: cleanName,
        provider: 'password',
        syncStatus: 'synced',
      },
    });
    notifyPersist(get());
  },
  registerUser: (email: string, displayName: string) => {
    if (!get().accountEnabled) return;
    const cleanEmail = email.trim();
    const cleanName = displayName.trim() || cleanEmail.split('@')[0];
    set({
      userAccount: {
        isLoggedIn: true,
        email: cleanEmail,
        displayName: cleanName,
        provider: 'password',
        syncStatus: 'synced',
      },
    });
    notifyPersist(get());
  },
  logoutUser: () => {
    set({
      userAccount: {
        isLoggedIn: false,
        provider: 'guest',
        syncStatus: 'offline',
      },
    });
    notifyPersist(get());
  },
  applyPersistedSettings: (snapshot) =>
    set((s) => {
      const isAccEnabled = snapshot.accountEnabled ?? s.accountEnabled;
      return {
        fontLevel: snapshot.fontLevel ?? s.fontLevel,
        highContrast: snapshot.highContrast ?? s.highContrast,
        speechRate: snapshot.speechRate ?? s.speechRate,
        voiceGender: snapshot.voiceGender ?? s.voiceGender,
        dominantHand: snapshot.dominantHand ?? s.dominantHand,
        emergencyInfo: snapshot.emergencyInfo ?? s.emergencyInfo,
        onboardingStatus: snapshot.onboardingStatus ?? s.onboardingStatus,
        accountEnabled: isAccEnabled,
        userAccount: isAccEnabled
          ? (snapshot.userAccount ?? s.userAccount)
          : { isLoggedIn: false, provider: 'guest', syncStatus: 'offline' },
      };
    }),
  addHistoryEntry: (speaker, text, tMs = Date.now()) => {
    const entry: ConversationEntry = {
      id: `${tMs}-${get().history.length}`,
      speaker,
      text,
      tMs,
    };
    set((s) => ({
      history: [...s.history, entry],
    }));
    historyPersistListener?.onAdd(entry);
  },
  clearHistory: () => {
    set({ history: [] });
    historyPersistListener?.onClear();
  },
}));
