import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { MockEngine } from '@sign/recognizer-mock';
import { MockDebugPanel } from '@sign/recognizer-mock/debug-panel';
import { SignCameraScreen } from '@sign/sign-ui/camera-screen';
import { useCardsStore } from '../../src/core/db/cardsStorage.ts';
import { VI_STRINGS } from '../../src/core/i18n/vi.ts';
import { useSystemStore } from '../../src/core/store/systemStatus.ts';
import { ThemeProvider } from '../../src/core/theme/ThemeProvider.tsx';
import { DIMENSIONS, SOS_COLORS } from '../../src/core/theme/tokens.ts';
import { CameraModal } from '../../src/features/camera/CameraModal.tsx';
import { OnboardingModal } from '../../src/features/onboarding/OnboardingModal.tsx';
import { ConversationHistoryCard } from '../../src/features/communicate/ConversationHistoryCard.tsx';
import { QuickRepliesBar } from '../../src/features/communicate/QuickRepliesBar.tsx';
import {
  OtherSpeechSheet,
  TypeSpeechSheet,
} from '../../src/features/communicate/CommunicateSheets.tsx';
import { SosButton } from '../../src/features/sos/SosButton.tsx';
import { SosOverlay } from '../../src/features/sos/SosOverlay.tsx';
import { useSosStore } from '../../src/features/sos/useSosStore.ts';
import CommunicateTab from '../../app/(tabs)/index.tsx';
import CardsTab from '../../app/(tabs)/cards.tsx';
import DictionaryTab from '../../app/(tabs)/dictionary.tsx';
import SettingsTab from '../../app/(tabs)/settings.tsx';

jest.mock('expo-keep-awake', () => ({
  useKeepAwake: jest.fn(),
}));

jest.mock('expo-camera', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    CameraView: (props: any) => React.createElement(View, { testID: props.testID || 'live-camera-view' }),
    Camera: {
      getCameraPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: true })),
      requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
      getMicrophonePermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: true })),
    },
  };
});

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(),
  getAvailableVoicesAsync: jest.fn(async () => [{ language: 'vi-VN', identifier: 'vi-VN-default' }]),
}));

jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(async () => {}),
  NotificationFeedbackType: { Warning: 'Warning', Success: 'Success' },
  impactAsync: jest.fn(async () => {}),
  ImpactFeedbackStyle: { Light: 'Light', Medium: 'Medium', Heavy: 'Heavy' },
}));

jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    Ionicons: (props: any) => React.createElement(Text, { testID: props.testID || `icon-${props.name}` }, props.name),
  };
});

describe('UI Screens & MockEngine integration (Jest / RNTL)', () => {
  beforeEach(() => {
    useSystemStore.setState({
      onboardingStatus: 'pending',
      permissionState: 'unknown',
      history: [],
      isFlipped180: false,
      speakingText: null,
      dominantHand: 'right',
      highContrast: false,
      reduceMotion: false,
    });
    useCardsStore.setState({
      isHydrating: false,
      isSyncing: false,
    });
  });

  test('renders 4 tabs with TopBar and SOS button placed in Settings tab', async () => {
    for (const TabComponent of [CommunicateTab, CardsTab, DictionaryTab, SettingsTab]) {
      const { unmount } = await render(
        <ThemeProvider>
          <TabComponent />
        </ThemeProvider>
      );
      if (TabComponent === SettingsTab) {
        expect(screen.getByTestId('sos-button')).toBeTruthy();
      }
      await unmount();
    }
  });

  test('SignCameraScreen renders MOCK badge, debug panel, and handles unclear/locked events', async () => {
    const engine = new MockEngine();
    await render(
      <ThemeProvider>
        <SignCameraScreen
          engine={engine}
          active={false}
          facing="front"
          renderDebugPanel={(eng) => <MockDebugPanel engine={eng as MockEngine} />}
        />
      </ThemeProvider>
    );

    expect(screen.getByTestId('mock-badge')).toBeTruthy();
    expect(screen.getByTestId('mock-debug-panel')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('mock-emit-candidate'));
    expect(screen.getByTestId('candidate-banner')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('mock-emit-unclear'));
    expect(screen.getByText(VI_STRINGS.camera.unclearPrompt)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('mock-emit-locked'));
    expect(screen.getByTestId('locked-words-text')).toHaveTextContent('Xin chào');
  });

  test('OnboardingModal walks 3 steps, lets user pick font size & test voice, supports skipping, and triggers Settings reminder', async () => {
    const speech = require('expo-speech');
    speech.speak.mockClear();
    const onClose = jest.fn();
    const { unmount } = await render(
      <ThemeProvider>
        <OnboardingModal visible onClose={onClose} />
      </ThemeProvider>
    );

    expect(screen.getByTestId('onboarding-progress-1')).toBeTruthy();
    expect(screen.getByText(VI_STRINGS.onboarding.step1Title)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('onboarding-next-btn'));
    expect(screen.getByText(VI_STRINGS.onboarding.step2Title)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('onboarding-next-btn'));
    expect(screen.getByText(VI_STRINGS.onboarding.step3Title)).toBeTruthy();

    // User can adjust comfortable font size right inside onboarding
    await fireEvent.press(screen.getByTestId('onboarding-font-large'));
    expect(useSystemStore.getState().fontLevel).toBe('large');
    expect(screen.getByTestId('onboarding-font-preview')).toBeTruthy();

    // Checking voice speaks a friendly Vietnamese sample when vi-VN is available
    await fireEvent.press(screen.getByTestId('onboarding-check-voice-btn'));
    expect(speech.speak).toHaveBeenCalledWith(
      VI_STRINGS.onboarding.fontPreviewSample,
      expect.objectContaining({ language: 'vi-VN' })
    );

    await fireEvent.press(screen.getByTestId('onboarding-next-btn'));

    expect(useSystemStore.getState().onboardingStatus).toBe('completed');
    expect(onClose).toHaveBeenCalledTimes(1);
    await unmount();

    await render(
      <ThemeProvider>
        <OnboardingModal visible onClose={onClose} />
      </ThemeProvider>
    );
    await fireEvent.press(screen.getByTestId('onboarding-skip-btn'));
    expect(useSystemStore.getState().onboardingStatus).toBe('skipped');

    await render(
      <ThemeProvider>
        <SettingsTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('settings-onboarding-reminder')).toBeTruthy();
  });

  test('OnboardingModal requests Camera permission on step 2 and QuickRepliesBar stays clean without flash icon clutter', async () => {
    const { unmount } = await render(
      <ThemeProvider>
        <OnboardingModal visible onClose={() => {}} />
      </ThemeProvider>
    );

    await fireEvent.press(screen.getByTestId('onboarding-next-btn'));
    await fireEvent.press(screen.getByTestId('onboarding-request-perm-btn'));
    expect(useSystemStore.getState().permissionState).toBe('granted');
    expect(screen.getByTestId('onboarding-permission-status')).toHaveTextContent(
      VI_STRINGS.onboarding.permissionLabels.granted
    );
    await unmount();

    const onSelect = jest.fn();
    const { unmount: unmountQuick } = await render(
      <ThemeProvider>
        <QuickRepliesBar onSelectReply={onSelect} />
      </ThemeProvider>
    );
    expect(screen.queryByTestId('icon-flash')).toBeNull();
    await fireEvent.press(screen.getByTestId('quick-reply-chip-0'));
    expect(onSelect).toHaveBeenCalledWith(VI_STRINGS.communicate.quickReplies[0]);
    await unmountQuick();
  });

  test('CameraModal displays latest hearing-person sentence without numbered clutter or urgent/question modifiers', async () => {
    useSystemStore.getState().addHistoryEntry('other', 'Bạn cần mua gì?');
    const onClose = jest.fn();

    await render(
      <ThemeProvider>
        <CameraModal visible onClose={onClose} />
      </ThemeProvider>
    );

    expect(screen.getByTestId('camera-other-pinned')).toHaveTextContent(
      `${VI_STRINGS.camera.otherSaidPrefix} Bạn cần mua gì?`
    );
    expect(screen.queryByTestId('modifier-question')).toBeNull();
    expect(screen.queryByTestId('modifier-urgent')).toBeNull();
    // Clear structure without duplicate transcript box or "1. / 2. / 3." numbers
    expect(screen.queryByTestId('locked-words-text')).toBeNull();
    expect(screen.queryByText('1. KHUNG CAMERA NHẬN DIỆN')).toBeNull();
    expect(screen.queryByText('2. CÂU ĐANG GHÉP & NGỮ ĐIỆU')).toBeNull();
    expect(screen.queryByText('3. ĐIỀU KHIỂN')).toBeNull();

    // Close button triggers onClose callback
    await fireEvent.press(screen.getByLabelText(VI_STRINGS.camera.closeButton));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('CameraModal shows Prominent Disclosure before permission, then mounts live camera, horizontal word ribbon, hand-drop completed sheet, Speak & Large Text', async () => {
    const onClose = jest.fn();
    const speech = require('expo-speech');
    speech.speak.mockClear();

    const { unmount } = await render(
      <ThemeProvider>
        <CameraModal visible onClose={onClose} />
      </ThemeProvider>
    );

    // Before Camera permission -> shows Google Play Prominent Disclosure
    expect(screen.getByTestId('camera-permission-disclosure')).toBeTruthy();
    expect(screen.queryByTestId('live-camera-view')).toBeNull();

    // Grant permission via Prominent Disclosure button
    await fireEvent.press(screen.getByTestId('camera-permission-allow-btn'));
    expect(useSystemStore.getState().permissionState).toBe('granted');
    expect(screen.getByTestId('live-camera-view')).toBeTruthy();
    expect(screen.getByTestId('flip-camera-btn')).toBeTruthy();
    expect(screen.getByTestId('camera-hero-start-btn')).toBeTruthy();

    // MockDebugPanel is collapsed by default for clean user UX; tapping DEV badge reveals it
    expect(screen.queryByTestId('mock-debug-panel')).toBeNull();
    await fireEvent.press(screen.getByTestId('mock-badge'));
    expect(screen.getByTestId('mock-debug-panel')).toBeTruthy();

    // Toggle front/back camera
    expect(screen.getByText(VI_STRINGS.camera.frontCameraLabel)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('flip-camera-btn'));
    expect(screen.getByText(VI_STRINGS.camera.backCameraLabel)).toBeTruthy();

    // Start capture via centered Hero button and lock "cam_on" -> horizontal word ribbon & live preview appear
    await fireEvent.press(screen.getByTestId('camera-hero-start-btn'));
    await fireEvent.press(screen.getByTestId('mock-word-cam_on'));
    await fireEvent.press(screen.getByTestId('mock-emit-locked'));
    expect(screen.getByTestId('horizontal-word-ribbon')).toBeTruthy();
    expect(screen.getByTestId('camera-sentence-preview')).toBeTruthy();
    expect(screen.getByText(`${VI_STRINGS.camera.previewSentenceLabel} Cảm ơn.`)).toBeTruthy();

    // Finish capture -> opens bottom completed-words panel with resume & speak actions
    await fireEvent.press(screen.getByTestId('camera-toggle-capture-btn'));
    expect(screen.getByTestId('completed-words-panel')).toBeTruthy();
    expect(screen.getByTestId('camera-resume-capture-btn')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('camera-speak-now-btn'));
    expect(speech.speak).toHaveBeenCalledWith(
      'Cảm ơn.',
      expect.objectContaining({ language: 'vi-VN' })
    );
    expect(screen.getByTestId('camera-committed-box')).toBeTruthy();
    expect(screen.getByTestId('camera-sign-next-btn')).toBeTruthy();
    expect(screen.getByTestId('camera-back-to-chat-btn')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('camera-show-large-btn'));
    expect(screen.getByTestId('large-text-presenter-modal')).toBeTruthy();
    expect(screen.getByTestId('presenter-text')).toHaveTextContent('Cảm ơn.');
    await fireEvent.press(screen.getByTestId('presenter-close-btn'));

    // Tapping "Ký hiệu tiếp" starts fresh capture cleanly
    await fireEvent.press(screen.getByTestId('camera-sign-next-btn'));
    expect(screen.queryByTestId('camera-committed-box')).toBeNull();

    await unmount();
  });

  test('ConversationHistoryCard and QuickRepliesBar handle user interaction', async () => {
    const onSelectReply = jest.fn();
    const { unmount } = await render(
      <ThemeProvider>
        <ConversationHistoryCard />
        <QuickRepliesBar onSelectReply={onSelectReply} />
      </ThemeProvider>
    );

    expect(screen.getByTestId('conversation-history-card')).toBeTruthy();
    expect(screen.getByTestId('quick-replies-bar')).toBeTruthy();

    // Toggle 180 flip
    await fireEvent.press(screen.getByTestId('flip-180-btn'));
    expect(screen.getByTestId('flip-180-badge')).toBeTruthy();

    // Quick replies trigger callback
    await fireEvent.press(screen.getByTestId('quick-reply-chip-0'));
    expect(onSelectReply).toHaveBeenCalledTimes(1);
    await unmount();

    // With conversation entries: keep latest 2 bubbles & single-row 4-button toolbar
    useSystemStore.getState().addHistoryEntry('me', 'Câu cũ đã trượt lên');
    useSystemStore.getState().addHistoryEntry('other', 'Xin chào bác sĩ');
    useSystemStore.getState().addHistoryEntry('me', 'Tôi bị đau họng');

    const speech = require('expo-speech');
    speech.speak.mockClear();

    const { unmount: unmountWithHistory } = await render(
      <ThemeProvider>
        <ConversationHistoryCard />
      </ThemeProvider>
    );

    const RN = require('react-native');
    const toolbar = screen.getByTestId('dialogue-toolbar');
    expect(RN.StyleSheet.flatten(toolbar.props.style).flexWrap).toBe('nowrap');
    expect(screen.queryByTestId('history-bubble-2')).toBeNull();

    // Tap bubble directly to speak
    await fireEvent.press(screen.getByTestId('history-bubble-0'));
    expect(speech.speak).toHaveBeenCalledWith(
      'Xin chào bác sĩ',
      expect.objectContaining({ language: 'vi-VN' })
    );

    speech.speak.mockClear();
    // Tap replay button to replay latest entry
    await fireEvent.press(screen.getByTestId('replay-btn'));
    expect(speech.speak).toHaveBeenCalledWith(
      'Tôi bị đau họng',
      expect.objectContaining({ language: 'vi-VN' })
    );

    // Clear history button
    await fireEvent.press(screen.getByTestId('clear-history-btn'));
    expect(useSystemStore.getState().history).toHaveLength(0);

    await unmountWithHistory();
  });

  test('TypeSpeechSheet and OtherSpeechSheet handle text inputs and submit', async () => {
    const onTypeSubmit = jest.fn();
    const onOtherSubmit = jest.fn();

    const { unmount } = await render(
      <ThemeProvider>
        <TypeSpeechSheet visible onClose={() => {}} onSubmit={onTypeSubmit} />
        <OtherSpeechSheet visible onClose={() => {}} onSubmit={onOtherSubmit} />
      </ThemeProvider>
    );

    expect(screen.getByTestId('type-speech-sheet')).toBeTruthy();
    expect(screen.getByTestId('other-speech-sheet')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('type-speech-input'), 'Xin chào bạn');
    await fireEvent.press(screen.getByTestId('type-sheet-submit-btn'));
    expect(onTypeSubmit).toHaveBeenCalledWith('Xin chào bạn');

    await fireEvent.changeText(screen.getByTestId('other-speech-input'), 'Tôi là bác sĩ');
    await fireEvent.press(screen.getByTestId('other-sheet-submit-btn'));
    expect(onOtherSubmit).toHaveBeenCalledWith('Tôi là bác sĩ');

    await unmount();
  });

  test('CardsTab opens Big Card Presenter modal, supports 180 flip and speech playback', async () => {
    const { unmount } = await render(
      <ThemeProvider>
        <CardsTab />
      </ThemeProvider>
    );

    const firstCard = screen.getAllByRole('button').find((el) => {
      return el.props.accessibilityLabel && el.props.testID?.startsWith('card-item-');
    });
    expect(firstCard).toBeTruthy();

    if (firstCard) {
      await fireEvent.press(firstCard);
      expect(screen.getByTestId('presenter-text')).toBeTruthy();
      expect(screen.getByTestId('presenter-speak-btn')).toBeTruthy();
      expect(screen.getByTestId('presenter-flip-btn')).toBeTruthy();

      await fireEvent.press(screen.getByTestId('presenter-flip-btn'));
      expect(screen.getByText('Lật về')).toBeTruthy();

      await fireEvent.press(screen.getByTestId('presenter-speak-btn'));
      const speech = require('expo-speech');
      expect(speech.speak).toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('presenter-close-btn'));
      expect(screen.queryByTestId('presenter-text')).toBeNull();
    }

    await unmount();
  });

  test('DictionaryTab filters words by group pill cleanly', async () => {
    const { unmount } = await render(
      <ThemeProvider>
        <DictionaryTab />
      </ThemeProvider>
    );

    expect(screen.getByText('NGUYÊN MẪU THAM CHIẾU (20 TỪ)')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('dict-group-y_te'));
    expect(screen.queryByText('NGUYÊN MẪU THAM CHIẾU (20 TỪ)')).toBeNull();
    expect(screen.getByText('Đau')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('dict-group-all'));
    expect(screen.getByText('NGUYÊN MẪU THAM CHIẾU (20 TỪ)')).toBeTruthy();

    await unmount();
  });

  test('CommunicateTab enforces >=96dp big actions, 180 flip rotates whole dialogue body, and OtherSpeechSheet triggers haptic confirmation', async () => {
    const haptics = require('expo-haptics');
    haptics.notificationAsync.mockClear();

    const { unmount } = await render(
      <ThemeProvider>
        <CommunicateTab />
      </ThemeProvider>
    );

    // 3 un-numbered sections visible
    expect(screen.getByText('HỘI THOẠI TRỰC TIẾP')).toBeTruthy();
    expect(screen.getByText('PHẢN HỒI NHANH')).toBeTruthy();
    expect(screen.getByText('CHỌN CÁCH GIAO TIẾP')).toBeTruthy();

    // All 3 main action buttons meet DESIGN.md >= 96dp requirement
    for (const id of ['open-camera-btn', 'open-type-sheet-btn', 'open-other-sheet-btn']) {
      const btn = screen.getByTestId(id);
      const flatStyle = Array.isArray(btn.props.style)
        ? Object.assign({}, ...btn.props.style.filter(Boolean))
        : btn.props.style;
      expect(flatStyle.minHeight).toBeGreaterThanOrEqual(DIMENSIONS.bigActionMinHeight);
    }

    // 180 flip rotates entire dialogue-body container for natural reading order across table
    await fireEvent.press(screen.getByTestId('flip-180-btn'));
    const bodyStyle = screen.getByTestId('dialogue-body').props.style;
    const flatBodyStyle = Array.isArray(bodyStyle)
      ? Object.assign({}, ...bodyStyle.filter(Boolean))
      : bodyStyle;
    expect(flatBodyStyle.transform).toEqual([{ rotate: '180deg' }]);

    await unmount();

    // Deaf user feels haptic success when hearing partner submits reply
    const onOther = jest.fn();
    const { unmount: unmountSheet } = await render(
      <ThemeProvider>
        <OtherSpeechSheet visible onClose={() => {}} onSubmit={onOther} />
      </ThemeProvider>
    );
    await fireEvent.changeText(screen.getByTestId('other-speech-input'), 'Chờ tôi một lát');
    await fireEvent.press(screen.getByTestId('other-sheet-submit-btn'));
    expect(haptics.notificationAsync).toHaveBeenCalledWith('Success');
    await unmountSheet();
  });

  test('SosButton uses 56dp target with visual hold hint, and SosOverlay respects reduceMotion', async () => {
    jest.useFakeTimers();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValueOnce(true);

    const { unmount } = await render(
      <ThemeProvider>
        <SosButton />
        <SosOverlay />
      </ThemeProvider>
    );

    const sosBtn = screen.getByTestId('sos-button');
    const flatSosStyle = Array.isArray(sosBtn.props.style)
      ? Object.assign({}, ...sosBtn.props.style.filter(Boolean))
      : sosBtn.props.style;
    expect(flatSosStyle.width).toBe(DIMENSIONS.sosButtonSize);
    expect(flatSosStyle.height).toBe(DIMENSIONS.sosButtonSize);

    // Release early -> visual hint appears for deaf user
    await fireEvent(sosBtn, 'pressIn');
    await fireEvent(sosBtn, 'pressOut');
    expect(screen.getByTestId('sos-hint-text')).toHaveTextContent(VI_STRINGS.sos.holdHint);

    // Activate SOS with reduceMotion=true -> overlay does NOT invert/flash
    await act(async () => {
      useSosStore.setState({ state: 'active', progress: 1, hint: null });
    });
    const overlay = screen.getByTestId('sos-overlay');
    const flatOverlayStyle = Array.isArray(overlay.props.style)
      ? Object.assign({}, ...overlay.props.style.filter(Boolean))
      : overlay.props.style;
    expect(flatOverlayStyle.backgroundColor).toBe(SOS_COLORS.bg);

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    const overlayAfter = screen.getByTestId('sos-overlay');
    const flatAfter = Array.isArray(overlayAfter.props.style)
      ? Object.assign({}, ...overlayAfter.props.style.filter(Boolean))
      : overlayAfter.props.style;
    expect(flatAfter.backgroundColor).toBe(SOS_COLORS.bg);

    await fireEvent.press(screen.getByTestId('sos-stop-button'));
    expect(useSosStore.getState().state).toBe('idle');

    jest.useRealTimers();
    await unmount();
  });

  test('SettingsTab renders 4 coherent sections without fake auth bloat and manages local history', async () => {
    useSystemStore.getState().addHistoryEntry('me', 'Tôi cần giúp đỡ');

    const { unmount } = await render(
      <ThemeProvider>
        <SettingsTab />
      </ThemeProvider>
    );

    expect(screen.getByText('HIỂN THỊ & DỄ NHÌN')).toBeTruthy();
    expect(screen.getByText('GIỌNG ĐỌC TIẾNG VIỆT (OFFLINE)')).toBeTruthy();
    expect(screen.getByText('KHẨN CẤP (SOS)')).toBeTruthy();
    expect(screen.getByText('DỮ LIỆU & HƯỚNG DẪN')).toBeTruthy();
    expect(screen.getByTestId('settings-privacy-box')).toBeTruthy();
    expect(screen.getByTestId('settings-camera-perm-btn')).toBeTruthy();
    expect(screen.getByTestId('settings-mic-perm-btn')).toBeTruthy();
    expect(screen.getByText('Đang lưu 1 câu hội thoại trên máy')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('settings-clear-history-btn'));
    expect(useSystemStore.getState().history).toHaveLength(0);
    expect(screen.getByText(VI_STRINGS.settings.historyEmpty)).toBeTruthy();

    await unmount();
  });

  test('ConversationHistoryCard displays speaking indicator with Stop button and enlarges message to LargeTextModal', async () => {
    useSystemStore.getState().addHistoryEntry('other', 'Nhà vệ sinh ở cuối hành lang');
    const speech = require('expo-speech');
    speech.stop.mockClear();

    const { unmount } = await render(
      <ThemeProvider>
        <ConversationHistoryCard />
      </ThemeProvider>
    );

    // Trigger replay -> speaking-status-bar appears for deaf user + Stop button stops TTS
    await fireEvent.press(screen.getByTestId('replay-btn'));
    expect(screen.getByTestId('speaking-status-bar')).toBeTruthy();
    expect(screen.getByText('Đang đọc: Nhà vệ sinh ở cuối hành lang')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('stop-speaking-btn'));
    expect(speech.stop).toHaveBeenCalled();
    expect(screen.queryByTestId('speaking-status-bar')).toBeNull();

    // Enlarge latest message to LargeTextModal (Cardzilla pattern)
    await fireEvent.press(screen.getByTestId('enlarge-latest-btn'));
    expect(screen.getByTestId('large-text-presenter-modal')).toBeTruthy();
    expect(screen.getByTestId('presenter-text')).toHaveTextContent('Nhà vệ sinh ở cuối hành lang');

    await fireEvent.press(screen.getByTestId('presenter-close-btn'));
    expect(screen.queryByTestId('large-text-presenter-modal')).toBeNull();

    await unmount();
  });

  test('TypeSpeechSheet offers recent phrase chips and opens silent LargeTextModal without playing audio', async () => {
    useSystemStore.getState().addHistoryEntry('me', 'Cho tôi xem thực đơn');
    const speech = require('expo-speech');
    speech.speak.mockClear();
    const onSubmit = jest.fn();
    const onClose = jest.fn();

    const { unmount } = await render(
      <ThemeProvider>
        <TypeSpeechSheet visible onClose={onClose} onSubmit={onSubmit} />
      </ThemeProvider>
    );

    // Recent phrase chip fills text input (Speech Assistant AAC pattern)
    await fireEvent.press(screen.getByTestId('recent-phrase-chip-0'));
    expect(screen.getByTestId('type-speech-input').props.value).toBe('Cho tôi xem thực đơn');

    // Silent Large Text mode records history and opens fullscreen presenter without TTS audio
    await fireEvent.press(screen.getByTestId('type-sheet-show-large-btn'));
    expect(speech.speak).not.toHaveBeenCalled();
    expect(screen.getByTestId('large-text-presenter-modal')).toBeTruthy();
    expect(screen.getByTestId('presenter-text')).toHaveTextContent('Cho tôi xem thực đơn');

    await fireEvent.press(screen.getByTestId('presenter-close-btn'));
    expect(onClose).toHaveBeenCalled();

    await unmount();
  });

  test('CardsTab displays SkeletonCards while hydrating and LoadingBanner while syncing, and SettingsTab updates dominantHand', async () => {
    // 1. Hydrating -> shows skeleton placeholders instead of blank state
    useCardsStore.setState({ isHydrating: true, isSyncing: false });
    const { unmount } = await render(
      <ThemeProvider>
        <CardsTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('cards-hydrating-banner')).toBeTruthy();
    expect(screen.getByTestId('cards-skeleton-list')).toBeTruthy();

    // 2. Hydrated + Syncing -> shows sync progress banner
    await act(async () => {
      useCardsStore.setState({ isHydrating: false, isSyncing: true });
    });
    expect(screen.getByTestId('cards-syncing-banner')).toBeTruthy();
    expect(screen.queryByTestId('cards-skeleton-list')).toBeNull();
    await unmount();

    // 3. SettingsTab dominantHand toggle persists in store
    const { unmount: unmountSettings } = await render(
      <ThemeProvider>
        <SettingsTab />
      </ThemeProvider>
    );
    expect(useSystemStore.getState().dominantHand).toBe('right');
    await fireEvent.press(screen.getByTestId('dominant-hand-left'));
    expect(useSystemStore.getState().dominantHand).toBe('left');
    expect(screen.getByTestId('settings-cloud-sync-box')).toBeTruthy();
    await unmountSettings();
  });

  test('Responsiveness guards: cold TTS lookup never blocks >250ms, Dictionary debounces rapid double-tap, and camera tick keeps steady reference', async () => {
    // 1. Cold TTS voice query exceeding 220ms still starts speaking immediately without 3s freeze
    jest.useFakeTimers();
    try {
      let isolatedSpeak!: (text: string) => void;
      let slowSpeakMock!: jest.Mock;
      jest.isolateModules(() => {
        const speechMod = require('expo-speech');
        slowSpeakMock = speechMod.speak as jest.Mock;
        slowSpeakMock.mockClear();
        (speechMod.getAvailableVoicesAsync as jest.Mock).mockImplementationOnce(
          () => new Promise((resolve) => setTimeout(() => resolve([]), 3000))
        );
        isolatedSpeak = require('../../src/core/tts/speechService.ts').speakVietnamese;
      });
      isolatedSpeak('Xin chào');
      expect(slowSpeakMock).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(250);
      expect(slowSpeakMock).toHaveBeenCalledWith(
        'Xin chào',
        expect.objectContaining({ language: 'vi-VN' })
      );
    } finally {
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }

    // 2. Dictionary double-tap within 450ms navigates only once
    const { router } = require('expo-router');
    const pushSpy = jest.spyOn(router, 'push').mockImplementation(() => {});
    try {
      const { unmount } = await render(
        <ThemeProvider>
          <DictionaryTab />
        </ThemeProvider>
      );
      const wordBtn = screen.getByTestId('dict-word-xin_chao');
      await fireEvent.press(wordBtn);
      await fireEvent.press(wordBtn);
      expect(pushSpy).toHaveBeenCalledTimes(1);
      await unmount();
    } finally {
      pushSpy.mockRestore();
    }

    // 3. O(1) reverse lookup & Camera tick reference stability
    const { findLatestBySpeaker } = require('../../src/core/store/systemStatus.ts');
    const { createCameraSentenceFlow } = require('../../src/features/camera/cameraSentenceFlow.ts');
    const found = findLatestBySpeaker(
      [
        { id: '1', speaker: 'me', text: 'A', tMs: 1 },
        { id: '2', speaker: 'other', text: 'B', tMs: 2 },
        { id: '3', speaker: 'me', text: 'C', tMs: 3 },
      ],
      'other'
    );
    expect(found?.text).toBe('B');

    const flow = createCameraSentenceFlow({ enabledWords: ['xin_chao'] });
    flow.startCapture(1000);
    const snapAt4s = flow.tick(5000);
    const snapAt5s = flow.tick(6000);
    expect(snapAt5s).toBe(snapAt4s);
  });

  test('CameraModal places right-edge vertical controls in landscape and SignCameraScreen renders animated hold bar', async () => {
    const RN = require('react-native');
    const dimSpy = jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({
      width: 840,
      height: 390,
      scale: 2,
      fontScale: 1,
    });
    try {
      useSystemStore.getState().setPermissionState('granted');
      const { unmount } = await render(
        <ThemeProvider>
          <CameraModal visible onClose={() => {}} />
        </ThemeProvider>
      );
      const controlsBar = screen.getByTestId('camera-controls-bar');
      const flatStyle = RN.StyleSheet.flatten(controlsBar.props.style);
      expect(flatStyle.flexDirection).toBe('column');
      await unmount();
    } finally {
      dimSpy.mockRestore();
    }

    const engine = new MockEngine();
    const { unmount: unmountCam } = await render(
      <ThemeProvider>
        <SignCameraScreen
          engine={engine}
          active
          facing="front"
          renderDebugPanel={(eng) => <MockDebugPanel engine={eng as MockEngine} />}
        />
      </ThemeProvider>
    );
    await fireEvent.press(screen.getByTestId('mock-emit-candidate'));
    expect(screen.getByTestId('candidate-progress-fill')).toBeTruthy();
    expect(screen.getByTestId('candidate-label').props.children).toContain('Đang giữ:');

    // Weak candidate (< 0.72) must show honest "Gần khớp" label instead of faking lock progress
    await act(async () => {
      engine.emitCandidate('uong', 0.58, 0.2);
    });
    expect(screen.getByTestId('candidate-label').props.children).toContain('Gần khớp:');
    await unmountCam();

    const {
      HandPoseSkeletonOverlay,
      evaluateFramingHint,
    } = require('../../src/features/camera/HandPoseSkeletonOverlay.tsx');

    // Proactive Framing Coach checks (missing shoulders, too close, too far, centered OK)
    expect(
      evaluateFramingHint({
        facing: 'front',
        imgWidth: 480,
        imgHeight: 640,
        meanLuma: 120,
        rotationOffsetDeg: 0,
        leftHand: null,
        rightHand: null,
        posePoints: null,
      })?.text
    ).toContain('2 vai');

    const makeFullPose = (lx: number, rx: number, y: number, noseY: number = y - 0.15) => {
      const arr = Array(39).fill(0.5);
      // 0=nose, 7=lSh, 8=rSh
      arr[0] = (lx + rx) * 0.5; arr[1] = noseY; arr[2] = 0.9;
      arr[7 * 3] = lx; arr[7 * 3 + 1] = y; arr[7 * 3 + 2] = 0.9;
      arr[8 * 3] = rx; arr[8 * 3 + 1] = y; arr[8 * 3 + 2] = 0.9;
      return arr;
    };

    expect(
      evaluateFramingHint({
        facing: 'front',
        imgWidth: 480,
        imgHeight: 640,
        meanLuma: 120,
        rotationOffsetDeg: 0,
        leftHand: null,
        rightHand: null,
        posePoints: makeFullPose(0.54, 0.46, 0.45),
      })?.text
    ).toContain('hơi xa');

    expect(
      evaluateFramingHint({
        facing: 'front',
        imgWidth: 480,
        imgHeight: 640,
        meanLuma: 120,
        rotationOffsetDeg: 0,
        leftHand: null,
        rightHand: null,
        posePoints: makeFullPose(0.68, 0.32, 0.45),
      })
    ).toBeNull();

    const nanHand = Array(42).fill(0.5);
    nanHand[0] = Number.NaN;
    nanHand[1] = Number.POSITIVE_INFINITY;
    const { unmount: unmountSkel } = await render(
      <ThemeProvider>
        <HandPoseSkeletonOverlay
          active
          skeleton={{
            facing: 'front',
            imgWidth: 480,
            imgHeight: 640,
            meanLuma: 30,
            rotationOffsetDeg: 90,
            leftHand: nanHand,
            rightHand: null,
            posePoints: Array(21).fill(Number.NaN),
          }}
        />
      </ThemeProvider>
    );
    expect(screen.getByText(/Thiếu sáng/)).toBeTruthy();
    await unmountSkel();

    // Verify 13-point face + upper-body skeleton layout (39 floats: nose, eyes, ears, mouth, shoulders, elbows, wrists)
    const fullFacePose = Array(39).fill(0.5);
    for (let i = 0; i < 13; i += 1) {
      fullFacePose[i * 3] = 0.4 + (i % 5) * 0.05;
      fullFacePose[i * 3 + 1] = 0.25 + Math.floor(i / 5) * 0.15;
      fullFacePose[i * 3 + 2] = 0.92;
    }
    const { unmount: unmountFaceSkel } = await render(
      <ThemeProvider>
        <HandPoseSkeletonOverlay
          active
          skeleton={{
            facing: 'front',
            imgWidth: 480,
            imgHeight: 640,
            meanLuma: 120,
            rotationOffsetDeg: 0,
            leftHand: null,
            rightHand: null,
            posePoints: fullFacePose,
          }}
        />
      </ThemeProvider>
    );
    expect(screen.queryByText(/Thiếu sáng/)).toBeNull();
    await unmountFaceSkel();
  });

  test('Android stability guards: FlatLists disable removeClippedSubviews and CameraModal pauses capture on background', async () => {
    // 1. CardsTab & DictionaryTab disable removeClippedSubviews to prevent Android Fabric blank cards
    const { unmount: unmountCards } = await render(
      <ThemeProvider>
        <CardsTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('cards-flatlist').props.removeClippedSubviews).toBe(false);
    await unmountCards();

    const { unmount: unmountDict } = await render(
      <ThemeProvider>
        <DictionaryTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('dictionary-flatlist').props.removeClippedSubviews).toBe(false);
    await unmountDict();

    // 2. CameraModal cleanly pauses active camera when AppState moves to background
    const RN = require('react-native');
    let appStateCb: ((state: string) => void) | null = null;
    const addListenerSpy = jest
      .spyOn(RN.AppState, 'addEventListener')
      .mockImplementation((_event: any, cb: any) => {
        appStateCb = cb;
        return { remove: jest.fn() };
      });
    try {
      const { unmount: unmountCam } = await render(
        <ThemeProvider>
          <CameraModal visible onClose={() => {}} />
        </ThemeProvider>
      );

      await fireEvent.press(screen.getByTestId('camera-permission-allow-btn'));
      await fireEvent.press(screen.getByTestId('camera-hero-start-btn'));
      expect(screen.getByText('Đang nhận ký hiệu')).toBeTruthy();

      // Switch to background -> camera status pauses cleanly without crashing
      await act(async () => {
        appStateCb?.('background');
      });
      expect(screen.getByText(VI_STRINGS.camera.frontCameraLabel)).toBeTruthy();

      // Return to active (with camera permission still granted) -> resumes live capture state cleanly
      const expoCamera = require('expo-camera');
      expoCamera.Camera.getCameraPermissionsAsync.mockResolvedValueOnce({
        granted: true,
        canAskAgain: true,
      });
      await act(async () => {
        appStateCb?.('active');
      });
      expect(screen.getByText('Đang nhận ký hiệu')).toBeTruthy();

      await unmountCam();
    } finally {
      addListenerSpy.mockRestore();
    }
  });
});
