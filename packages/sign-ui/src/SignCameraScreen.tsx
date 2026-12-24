import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import type { RecognizerEngine, SignCameraViewProps } from '@sign/recognizer-contract';
import {
  EXPERIMENTAL_WORD_LABEL,
  createRecognizerSession,
  type RecognizerSessionSnapshot,
} from './recognizerSession';
import { getWordDisplayText } from './wordLabels';

declare const __DEV__: boolean | undefined;

export interface SignCameraScreenProps extends SignCameraViewProps {
  /** Optional dev-only debug panel renderer injected from dev entrypoint when __DEV__ === true. */
  renderDebugPanel?: (engine: RecognizerEngine) => React.ReactNode;
  /** Optional live camera preview slot supplied by host app without violating contract deps. */
  renderCameraPreview?: (opts: { active: boolean; facing: 'front' | 'back' }) => React.ReactNode;
  /** Optional callback to switch between front and back camera. */
  onToggleFacing?: () => void;
  /** Optional icon node for flip camera button (keeps package dependency-free). */
  flipIcon?: React.ReactNode;
  /** Accessible label for flip camera button. */
  flipButtonLabel?: string;
  /** Friendly status label shown when idle (e.g. "Camera trước"). */
  facingLabel?: string;
  /** Honest banner shown when production bundle has no enabledWords loaded yet. */
  modelPendingLabel?: string;
  /** Optional callback when user taps the DEV-only MOCK badge to toggle simulator. */
  onPressMockBadge?: () => void;
  /** Minimum height of the camera stage so debug/transcript blocks never shrink viewfinder. */
  stageMinHeight?: number;
  /** High-contrast theme toggle for sunlight readability. */
  highContrast?: boolean;
  /** Hide the internal transcript box when parent screen renders its own sentence composer. */
  hideTranscript?: boolean;
}

/**
 * Camera recognition UI depending strictly on @sign/recognizer-contract.
 */
export function SignCameraScreen({
  engine,
  active,
  facing,
  style,
  renderDebugPanel,
  renderCameraPreview,
  onToggleFacing,
  flipIcon,
  flipButtonLabel = 'Đổi camera',
  facingLabel,
  modelPendingLabel,
  onPressMockBadge,
  stageMinHeight = 280,
  highContrast = false,
  hideTranscript = false,
}: SignCameraScreenProps): React.ReactElement {
  const isDev = typeof __DEV__ !== 'undefined' && __DEV__ === true;
  const session = useMemo(() => createRecognizerSession(engine, isDev), [engine, isDev]);
  const [snapshot, setSnapshot] = useState<RecognizerSessionSnapshot>(() =>
    session.getSnapshot()
  );
  const engineInfo = useMemo(() => engine.info(), [engine]);
  const isModelPending =
    engineInfo.engine === 'mediapipe-litert' && engineInfo.enabledWords.length === 0;

  useEffect(() => {
    setSnapshot(session.getSnapshot());
    const unsub = session.subscribe(setSnapshot);
    return () => {
      unsub();
      session.dispose();
    };
  }, [session]);

  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    engine.start({ facing }).catch(() => {
      if (!cancelled) {
        // State errors are emitted through RecognizerEvent { type: 'state', state: 'error' }.
      }
    });
    return () => {
      cancelled = true;
      engine.stop().catch(() => {});
    };
  }, [engine, active, facing]);

  /** User-friendly status label without raw numeric FPS clutter */
  const statusLabel =
    snapshot.state === 'error'
      ? 'Chưa bật camera'
      : !active
        ? facingLabel ?? 'Sẵn sàng'
        : snapshot.state === 'starting'
          ? 'Đang khởi động nhận diện...'
          : snapshot.handPresent
            ? 'Đang nhận ký hiệu'
            : 'Đưa tay vào khung';

  /** State indicator dot color */
  const stateDotColor =
    snapshot.state === 'error'
      ? '#EF4444'
      : active && snapshot.handPresent
        ? '#22C55E'
        : active
          ? '#F59E0B'
          : '#94A3B8';

  const stageBorderColor =
    snapshot.state === 'error'
      ? '#EF4444'
      : highContrast
        ? '#FFD600'
        : active && snapshot.handPresent
          ? '#22C55E'
          : '#334155';

  const guideBracketColor = highContrast
    ? '#FFD600'
    : active && snapshot.handPresent
      ? '#4ADE80'
      : 'rgba(255, 255, 255, 0.55)';

  const [trackWidth, setTrackWidth] = useState(220);
  const holdProgressAnim = useRef(new Animated.Value(0)).current;
  const activeHoldKeyRef = useRef<string | null>(null);
  const candidateWord = snapshot.candidate?.word ?? null;
  const candidateP = snapshot.candidate?.p ?? 0;
  const candidateMargin = snapshot.candidate ? snapshot.candidate.p - snapshot.candidate.p2 : 0;
  const isLargeVocab = engineInfo.enabledWords.length > 50;
  const isLockingCandidate =
    snapshot.candidate !== null &&
    !snapshot.candidate.isExperimental &&
    ((candidateP >= 0.65 && candidateMargin >= 0.15) ||
      (isLargeVocab && candidateP >= 0.54 && candidateMargin >= 0.26));

  useEffect(() => {
    if (!candidateWord) {
      activeHoldKeyRef.current = null;
      holdProgressAnim.stopAnimation();
      holdProgressAnim.setValue(0);
      return;
    }

    if (!isLockingCandidate) {
      activeHoldKeyRef.current = null;
      holdProgressAnim.stopAnimation();
      return;
    }

    const holdKey = `lock:${candidateWord}`;
    if (activeHoldKeyRef.current !== holdKey) {
      activeHoldKeyRef.current = holdKey;
      holdProgressAnim.stopAnimation();
      holdProgressAnim.setValue(0.15);
      Animated.timing(holdProgressAnim, {
        toValue: 1,
        duration: 500,
        easing: Easing.linear,
        useNativeDriver: true,
      }).start();
    }
    return () => {
      holdProgressAnim.stopAnimation();
    };
  }, [candidateWord, isLockingCandidate, holdProgressAnim]);

  useEffect(() => {
    if (!candidateWord || isLockingCandidate) {
      return;
    }
    // Weak/ambiguous attempt: show honest partial fill capped below 65% without interrupting a locking hold bar.
    const clampedWeak = Math.max(0.12, Math.min(0.65, candidateP));
    holdProgressAnim.setValue(clampedWeak);
  }, [candidateWord, candidateP, isLockingCandidate, holdProgressAnim]);

  const holdTranslateX = holdProgressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-Math.max(100, trackWidth) * 0.92, 0],
  });

  return (
    <View
      style={[
        styles.container,
        hideTranscript && styles.containerEdgeToEdge,
        { backgroundColor: highContrast ? '#000000' : '#0F172A' },
        style as ViewStyle,
      ]}
    >
      <View
        style={[
          styles.cameraStage,
          {
            minHeight: stageMinHeight,
            borderColor: stageBorderColor,
            backgroundColor: highContrast ? '#111111' : '#1E293B',
          },
        ]}
      >
        {renderCameraPreview ? (
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            {renderCameraPreview({ active, facing })}
          </View>
        ) : null}

        {/* Signing-zone guide corners */}
        <View style={styles.guideOverlay} pointerEvents="none">
          <View style={[styles.corner, styles.cornerTL, { borderColor: guideBracketColor }]} />
          <View style={[styles.corner, styles.cornerTR, { borderColor: guideBracketColor }]} />
          <View style={[styles.corner, styles.cornerBL, { borderColor: guideBracketColor }]} />
          <View style={[styles.corner, styles.cornerBR, { borderColor: guideBracketColor }]} />
        </View>

        <View style={styles.topBar}>
          <View
            style={[
              styles.statusPill,
              highContrast && { backgroundColor: '#000000', borderColor: '#FFD600', borderWidth: 1 },
            ]}
          >
            <View style={[styles.stateDot, { backgroundColor: stateDotColor }]} />
            <Text
              style={[styles.statusText, highContrast && { color: '#FFD600' }]}
              numberOfLines={1}
            >
              {statusLabel}
            </Text>
          </View>

          <View style={styles.topRightActions}>
            {snapshot.showMockBadge ? (
              onPressMockBadge ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Mở hoặc ẩn bảng mô phỏng DEV"
                  testID="mock-badge"
                  onPress={onPressMockBadge}
                  style={styles.mockBadgeAction}
                >
                  <Text style={styles.mockBadgeText}>DEV · Mô phỏng</Text>
                </Pressable>
              ) : (
                <View style={styles.mockBadge} testID="mock-badge">
                  <Text style={styles.mockBadgeText}>MOCK</Text>
                </View>
              )
            ) : null}

            {onToggleFacing ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={flipButtonLabel}
                testID="flip-camera-btn"
                onPress={onToggleFacing}
                style={({ pressed }) => [
                  styles.flipBtn,
                  highContrast && {
                    backgroundColor: '#000000',
                    borderColor: '#FFD600',
                  },
                  pressed && { opacity: 0.78 },
                ]}
              >
                {flipIcon ?? (
                  <Text style={[styles.flipTextFallback, highContrast && { color: '#FFD600' }]}>
                    {facing === 'front' ? 'Trước' : 'Sau'}
                  </Text>
                )}
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Center guidance hint when no camera preview or idle */}
        {!renderCameraPreview && !snapshot.candidate && !snapshot.statusNotice ? (
          <View style={styles.centerGuidePill} pointerEvents="none">
            <Text style={styles.centerGuideText}>
              Đặt vai và hai tay gọn trong khung hình
            </Text>
          </View>
        ) : (
          <View />
        )}

        <View style={styles.bottomFeedbackStack}>
          {snapshot.candidate ? (
            <View
              style={[
                styles.candidateBanner,
                !isLockingCandidate && styles.candidateBannerWeak,
                highContrast && { backgroundColor: '#000000', borderColor: '#FFD600' },
              ]}
              testID="candidate-banner"
            >
              <View style={styles.candidateHeaderRow}>
                <Text
                  style={[
                    styles.candidateText,
                    !isLockingCandidate && styles.candidateTextWeak,
                    highContrast && { color: '#FFD600' },
                  ]}
                  testID="candidate-label"
                >
                  {snapshot.candidate.isExperimental
                    ? `${getWordDisplayText(snapshot.candidate.word)} · ${EXPERIMENTAL_WORD_LABEL}`
                    : isLockingCandidate
                      ? `Đang giữ: ${getWordDisplayText(snapshot.candidate.word)}`
                      : `Gần khớp: ${getWordDisplayText(snapshot.candidate.word)} — làm rõ hơn`}
                </Text>
              </View>
              <View
                style={styles.confidenceTrack}
                onLayout={(e) => {
                  const w = e.nativeEvent.layout.width;
                  if (Number.isFinite(w) && w > 0 && Math.abs(w - trackWidth) > 1) {
                    setTrackWidth(w);
                  }
                }}
              >
                <Animated.View
                  testID="candidate-progress-fill"
                  style={[
                    styles.confidenceFill,
                    {
                      width: '100%',
                      transform: [{ translateX: holdTranslateX }],
                      backgroundColor: highContrast
                        ? '#FFD600'
                        : isLockingCandidate
                          ? '#60A5FA'
                          : '#F59E0B',
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}

          {snapshot.experimentalWord ? (
            <View style={styles.experimentalBanner} testID="experimental-banner">
              <Text style={styles.experimentalText}>
                {getWordDisplayText(snapshot.experimentalWord.word)} (
                {snapshot.experimentalWord.label})
              </Text>
            </View>
          ) : null}

          {snapshot.statusNotice ? (
            <View style={styles.unclearBanner} testID="unclear-banner">
              <View style={styles.unclearBadge}>
                <Text style={styles.unclearBadgeText}>!</Text>
              </View>
              <Text style={styles.unclearText}>{snapshot.statusNotice}</Text>
            </View>
          ) : null}

          {snapshot.errorMessage ? (
            <View style={styles.errorBanner} testID="error-banner">
              <Text style={styles.errorText}>{snapshot.errorMessage}</Text>
            </View>
          ) : null}

          {isModelPending &&
          modelPendingLabel &&
          !snapshot.candidate &&
          !snapshot.statusNotice &&
          !snapshot.errorMessage ? (
            <View style={styles.pendingBanner} testID="model-pending-banner">
              <Text style={styles.pendingText}>{modelPendingLabel}</Text>
            </View>
          ) : null}
        </View>
      </View>

      {!hideTranscript ? (
        <View
          style={[
            styles.transcriptBox,
            highContrast && { backgroundColor: '#111111', borderColor: '#FFD600', borderWidth: 1 },
          ]}
        >
          <View style={styles.transcriptHeader}>
            <Text style={[styles.transcriptLabel, highContrast && { color: '#FFFFFF' }]}>
              Câu đã nhận:
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Xóa câu đã nhận"
              onPress={() => session.clearWords()}
              testID="clear-words-btn"
              style={styles.clearBtn}
            >
              <Text style={styles.clearText}>Xóa</Text>
            </Pressable>
          </View>
          <Text
            style={[styles.transcriptWords, highContrast && { color: '#FFD600' }]}
            testID="locked-words-text"
          >
            {snapshot.recognizedWords.length > 0
              ? snapshot.recognizedWords.map((item) => getWordDisplayText(item.word)).join(' ')
              : 'Chưa nhận được từ nào'}
          </Text>
        </View>
      ) : null}

      {isDev && renderDebugPanel ? renderDebugPanel(engine) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 10,
    gap: 10,
  },
  containerEdgeToEdge: {
    padding: 0,
    gap: 8,
  },
  cameraStage: {
    flex: 1,
    borderRadius: 18,
    borderWidth: 2,
    padding: 12,
    overflow: 'hidden',
    justifyContent: 'space-between',
  },
  guideOverlay: {
    position: 'absolute',
    top: 58,
    right: 26,
    bottom: 42,
    left: 26,
  },
  corner: {
    position: 'absolute',
    width: 22,
    height: 22,
  },
  cornerTL: {
    top: 0,
    left: 0,
    borderTopWidth: 3,
    borderLeftWidth: 3,
    borderTopLeftRadius: 8,
  },
  cornerTR: {
    top: 0,
    right: 0,
    borderTopWidth: 3,
    borderRightWidth: 3,
    borderTopRightRadius: 8,
  },
  cornerBL: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 3,
    borderLeftWidth: 3,
    borderBottomLeftRadius: 8,
  },
  cornerBR: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 3,
    borderRightWidth: 3,
    borderBottomRightRadius: 8,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(15, 23, 42, 0.8)',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    flexShrink: 1,
  },
  stateDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
  statusText: {
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '600',
  },
  topRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  mockBadge: {
    backgroundColor: '#F59E0B',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  mockBadgeAction: {
    minHeight: 40,
    justifyContent: 'center',
    backgroundColor: '#F59E0B',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  mockBadgeText: {
    color: '#18181B',
    fontSize: 11,
    fontWeight: '800',
  },
  flipBtn: {
    minWidth: 48,
    minHeight: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(15, 23, 42, 0.8)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  flipTextFallback: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  centerGuidePill: {
    alignSelf: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  centerGuideText: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '600',
  },
  bottomFeedbackStack: {
    gap: 6,
  },
  candidateBanner: {
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    borderColor: '#60A5FA',
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    gap: 6,
  },
  candidateBannerWeak: {
    borderColor: '#F59E0B',
  },
  candidateHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  candidateText: {
    color: '#EFF6FF',
    fontSize: 15,
    fontWeight: '700',
  },
  candidateTextWeak: {
    color: '#FDE68A',
  },
  confidenceTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(148, 163, 184, 0.35)',
    overflow: 'hidden',
  },
  confidenceFill: {
    height: '100%',
    borderRadius: 3,
  },
  experimentalBanner: {
    backgroundColor: 'rgba(120, 53, 15, 0.88)',
    borderColor: '#F59E0B',
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  experimentalText: {
    color: '#FDE68A',
    fontSize: 14,
    fontWeight: '700',
  },
  unclearBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(127, 29, 29, 0.9)',
    borderColor: '#F87171',
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  unclearBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  unclearBadgeText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  unclearText: {
    flex: 1,
    color: '#FECACA',
    fontSize: 14,
    fontWeight: '700',
  },
  errorBanner: {
    backgroundColor: '#7F1D1D',
    borderRadius: 12,
    padding: 10,
  },
  errorText: {
    color: '#FEE2E2',
    fontSize: 13,
    fontWeight: '600',
  },
  pendingBanner: {
    backgroundColor: 'rgba(15, 23, 42, 0.82)',
    borderColor: 'rgba(255, 255, 255, 0.25)',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  pendingText: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  transcriptBox: {
    backgroundColor: '#1E293B',
    borderRadius: 14,
    padding: 12,
    gap: 6,
  },
  transcriptHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  transcriptLabel: {
    color: '#CBD5E1',
    fontSize: 13,
    fontWeight: '600',
  },
  clearBtn: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 10,
    backgroundColor: 'rgba(96, 165, 250, 0.16)',
  },
  clearText: {
    color: '#93C5FD',
    fontSize: 13,
    fontWeight: '700',
  },
  transcriptWords: {
    color: '#FAFAFA',
    fontSize: 20,
    fontWeight: '700',
    lineHeight: 28,
  },
});
