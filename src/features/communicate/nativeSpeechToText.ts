import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type SpeechToTextEvent =
  | { type: 'state'; code?: 'listening' | 'idle' }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'rms'; rms: number }
  | { type: 'error'; code?: string; text: string };

interface HandTalkSpeechToTextNativeModule {
  isAvailable(): Promise<boolean>;
  startListening(locale: string, preferOffline: boolean): Promise<void>;
  stopListening(): Promise<void>;
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
}

const SPEECH_EVENT_NAME = 'HandTalkSpeechToTextEvent';

function getNativeModule(): HandTalkSpeechToTextNativeModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules?.HandTalkSpeechToText as HandTalkSpeechToTextNativeModule | undefined;
  return mod && typeof mod.startListening === 'function' ? mod : null;
}

function capitalizeFirstVietnamese(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/**
 * Seamlessly appends a finalized speech segment to an existing long transcript.
 * Preserves punctuation/spacing cleanly across pauses in multi-sentence speech.
 */
export function stitchTranscriptSegment(existing: string, incoming: string): string {
  const cleanIncoming = incoming.trim();
  if (!cleanIncoming) return existing;

  const cleanExisting = existing.trim();
  if (!cleanExisting) {
    return capitalizeFirstVietnamese(cleanIncoming);
  }

  const endsWithSentencePunct = /[.!?…]$/.test(cleanExisting);
  const nextChunk = endsWithSentencePunct
    ? capitalizeFirstVietnamese(cleanIncoming)
    : cleanIncoming;
  return `${cleanExisting}${endsWithSentencePunct ? ' ' : ', '}${nextChunk}`;
}

/**
 * Combines finalized text with the currently-spoken live partial words.
 */
export function composeLiveTranscript(committed: string, partial: string): string {
  const cleanPartial = partial.trim();
  if (!cleanPartial) return committed;
  const cleanCommitted = committed.trim();
  if (!cleanCommitted) return capitalizeFirstVietnamese(cleanPartial);
  return `${cleanCommitted} ${cleanPartial}`;
}

export async function isNativeSpeechToTextAvailable(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    return await mod.isAvailable();
  } catch {
    return false;
  }
}

export async function startContinuousVietnameseSpeech(
  options: { locale?: string; preferOffline?: boolean } = {}
): Promise<void> {
  const mod = getNativeModule();
  if (!mod) {
    throw new Error(
      'Nhận diện giọng nói trực tiếp chỉ hỗ trợ trên điện thoại Android. Mời bạn gõ chữ bên dưới.'
    );
  }
  await mod.startListening(options.locale ?? 'vi-VN', options.preferOffline ?? false);
}

export async function stopContinuousVietnameseSpeech(): Promise<void> {
  const mod = getNativeModule();
  if (!mod) return;
  try {
    await mod.stopListening();
  } catch {
    // Best-effort cleanup
  }
}

export function subscribeSpeechToTextEvents(
  listener: (event: SpeechToTextEvent) => void
): () => void {
  const mod = getNativeModule();
  if (!mod) return () => {};

  const emitter = new NativeEventEmitter(mod as never);
  const sub = emitter.addListener(SPEECH_EVENT_NAME, (payload: unknown) => {
    const raw = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const type = String(raw.type ?? '');
    if (type === 'state') {
      const code = raw.code === 'listening' ? 'listening' : 'idle';
      listener({ type: 'state', code });
    } else if (type === 'partial' && typeof raw.text === 'string') {
      listener({ type: 'partial', text: raw.text });
    } else if (type === 'final' && typeof raw.text === 'string') {
      listener({ type: 'final', text: raw.text });
    } else if (type === 'rms') {
      const rms = typeof raw.rms === 'number' && Number.isFinite(raw.rms) ? raw.rms : 0;
      listener({ type: 'rms', rms: Math.max(0, Math.min(1, rms)) });
    } else if (type === 'error') {
      listener({
        type: 'error',
        code: typeof raw.code === 'string' ? raw.code : undefined,
        text:
          typeof raw.text === 'string' && raw.text.trim()
            ? raw.text
            : 'Không thu được giọng nói. Mời bạn gõ trực tiếp bên dưới.',
      });
    }
  });

  return () => {
    sub?.remove();
  };
}
