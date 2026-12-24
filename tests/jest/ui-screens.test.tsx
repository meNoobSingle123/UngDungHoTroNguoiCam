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
      requestMicrophonePermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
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

    // With conversation entries: keep latest 6 scrollable bubbles & single-row toolbar
    useSystemStore.getState().addHistoryEntry('me', 'Câu cũ đã trượt lên');
    useSystemStore.getState().addHistoryEntry('other', 'Xin chào bác sĩ');
    useSystemStore.getState().addHistoryEntry('me', 'Tôi bị đau họng');
    useSystemStore.getState().addHistoryEntry('other', 'Bạn đau mấy ngày rồi?');
    useSystemStore.getState().addHistoryEntry('me', 'Khoảng hai ngày ạ');
    useSystemStore.getState().addHistoryEntry('other', 'Để tôi khám cho bạn');
    useSystemStore.getState().addHistoryEntry('me', 'Cảm ơn bác sĩ nhiều');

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
    expect(screen.queryByTestId('history-bubble-6')).toBeNull();

    // Tap bubble directly to speak
    await fireEvent.press(screen.getByTestId('history-bubble-0'));
    expect(speech.speak).toHaveBeenCalledWith(
      'Xin chào bác sĩ',
      expect.objectContaining({ language: 'vi-VN' })
    );

    speech.speak.mockClear();
    // Redundant replay button is removed; tapping latest chat bubble speaks it directly
    expect(screen.queryByTestId('replay-btn')).toBeNull();
    await fireEvent.press(screen.getByTestId('history-bubble-5'));
    expect(speech.speak).toHaveBeenCalledWith(
      'Cảm ơn bác sĩ nhiều',
      expect.objectContaining({ language: 'vi-VN' })
    );

    // Open full conversation history modal from header button and verify all 3 entries (including scrolled-off older one)
    await fireEvent.press(screen.getByTestId('open-history-modal-btn'));
    expect(screen.getByTestId('conversation-history-modal')).toBeTruthy();
    expect(screen.getByText('Câu cũ đã trượt lên')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('history-search-input'), 'bác sĩ');
    expect(screen.queryByText('Câu cũ đã trượt lên')).toBeNull();
    await fireEvent.press(screen.getByTestId('history-modal-close-btn'));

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

    expect(screen.getByText('NGUYÊN MẪU THAM CHIẾU (55 TỪ)')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('dict-group-y_te'));
    expect(screen.queryByText('NGUYÊN MẪU THAM CHIẾU (55 TỪ)')).toBeNull();
    expect(screen.getByText('Đau')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('dict-group-giao_tiep'));
    expect(screen.getByText('Đồng ý')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('dict-group-all'));
    expect(screen.getByText('NGUYÊN MẪU THAM CHIẾU (55 TỪ)')).toBeTruthy();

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
    expect(screen.getByText('Hội thoại')).toBeTruthy();
    expect(screen.getByText('Nói nhanh')).toBeTruthy();
    expect(screen.getByText('Chọn cách nói')).toBeTruthy();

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

    expect(screen.getByText('Hiển thị')).toBeTruthy();
    expect(screen.getByText('Giọng đọc tiếng Việt')).toBeTruthy();
    expect(screen.getByText('Hỗ trợ khẩn cấp')).toBeTruthy();
    expect(screen.getByText('Dữ liệu và hướng dẫn')).toBeTruthy();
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

    // Tap bubble directly -> speaking-status-bar appears for deaf user + Stop button stops TTS
    await fireEvent.press(screen.getByTestId('history-bubble-0'));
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

  test('Deaf UX upgrades: TopBar SOS, SosOverlay speak/flip, OtherSpeechSheet 1-tap, LargeText zoom, Dictionary readiness', async () => {
    // 1. TopBar exposes compact SOS on CommunicateTab
    const { unmount: unmountComm } = await render(
      <ThemeProvider>
        <CommunicateTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('topbar-sos-button')).toBeTruthy();

    // 2. OtherSpeechSheet displays stranger welcome banner + 1-tap quick reply
    await fireEvent.press(screen.getByTestId('open-other-sheet-btn'));
    expect(screen.getByTestId('other-person-welcome-banner')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('other-quick-reply-0'));
    expect(useSystemStore.getState().history.some((h) => h.speaker === 'other' && h.text === 'Có')).toBe(true);
    await unmountComm();

    // 3. LargeTextModal supports A+ / A- zoom buttons
    const RN = require('react-native');
    const { LargeTextModal } = require('../../src/core/theme/LargeTextModal.tsx');
    const { unmount: unmountLarge } = await render(
      <ThemeProvider>
        <LargeTextModal visible text="Xin chào" onClose={() => {}} />
      </ThemeProvider>
    );
    const initialSize = RN.StyleSheet.flatten(screen.getByTestId('presenter-text').props.style).fontSize;
    await fireEvent.press(screen.getByTestId('presenter-zoom-in-btn'));
    const zoomedSize = RN.StyleSheet.flatten(screen.getByTestId('presenter-text').props.style).fontSize;
    expect(zoomedSize).toBeGreaterThan(initialSize);
    await unmountLarge();

    // 4. SosOverlay shows speak-aloud & 180-deg flip controls
    useSosStore.setState({ state: 'active', progress: 1, hint: null });
    const { unmount: unmountSos } = await render(
      <ThemeProvider>
        <SosOverlay />
      </ThemeProvider>
    );
    expect(screen.getByTestId('sos-speak-button')).toBeTruthy();
    expect(screen.getByTestId('sos-flip-button')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('sos-stop-button'));
    await unmountSos();

    // 5. DictionaryTab distinguishes enabled vs experimental words clearly and hides noisy top prototype banner
    const { unmount: unmountDict } = await render(
      <ThemeProvider>
        <DictionaryTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('dict-status-xin_chao')).toBeTruthy();
    expect(screen.getByTestId('dict-status-nuoc')).toBeTruthy();
    expect(screen.queryByText(/Từ điển nguyên mẫu tham chiếu/)).toBeNull();
    await unmountDict();

    // 6. LaunchSplashView renders Zalo-style branded startup screen & progress bar
    const { LaunchSplashView } = require('../../src/core/theme/LaunchSplashView.tsx');
    const { unmount: unmountLaunch } = await render(
      <ThemeProvider>
        <LaunchSplashView statusText="Đang chuẩn bị dữ liệu trên máy..." />
      </ThemeProvider>
    );
    expect(screen.getByTestId('launch-splash-view')).toBeTruthy();
    expect(screen.getByTestId('launch-progress-fill')).toBeTruthy();
    expect(screen.getByText('HandTalk')).toBeTruthy();
    await unmountLaunch();

    // 7. Full-screen Card Editor supports sticky top Close/Save and custom topic entry
    const { unmount: unmountCards } = await render(
      <ThemeProvider>
        <CardsTab />
      </ThemeProvider>
    );
    await fireEvent.press(screen.getByText(VI_STRINGS.cards.createButton));
    expect(screen.getByTestId('card-editor-modal')).toBeTruthy();
    expect(screen.getByTestId('card-editor-close-btn')).toBeTruthy();
    expect(screen.getByTestId('card-editor-save-btn')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('card-editor-content-input'), 'Cho mình hỏi phòng học A2');
    await fireEvent.press(screen.getByTestId('card-topic-custom-btn'));
    await fireEvent.changeText(screen.getByTestId('card-custom-topic-input'), 'Trường học');
    await fireEvent.press(screen.getByTestId('card-editor-save-btn'));
    expect(screen.queryByTestId('card-editor-modal')).toBeNull();
    expect(screen.getByText('Cho mình hỏi phòng học A2')).toBeTruthy();

    // 8. Tapping a personal card opens detail modal WITH Pin / Edit / Delete + floating Undo Snackbar
    await fireEvent.press(screen.getByText('Cho mình hỏi phòng học A2'));
    expect(screen.getByTestId('presenter-pin-btn')).toBeTruthy();
    expect(screen.getByTestId('presenter-edit-btn')).toBeTruthy();
    expect(screen.getByTestId('presenter-delete-btn')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('presenter-delete-btn'));
    expect(screen.getByTestId('cards-undo-snackbar')).toBeTruthy();
    expect(screen.getByTestId('cards-undo-title')).toHaveTextContent('Đã xóa 1 thẻ');
    expect(screen.getByTestId('cards-undo-title').props.numberOfLines).toBeUndefined();
    await fireEvent.press(screen.getByTestId('cards-undo-btn'));
    expect(screen.getByText('Cho mình hỏi phòng học A2')).toBeTruthy();

    // 8b. Sequential single-card deletes show clear 2-line Undo message without truncation
    await act(async () => {
      const store = useCardsStore.getState();
      const personal = store.listCards({ scope: 'mine' });
      expect(personal.length).toBeGreaterThanOrEqual(2);
      store.deleteCard(personal[0].id);
      store.deleteCard(personal[1].id);
    });
    expect(screen.getByTestId('cards-undo-title')).toHaveTextContent('Vừa xóa 1 thẻ');
    expect(screen.getByTestId('cards-undo-subtitle')).toHaveTextContent('Tổng 2 thẻ chờ hoàn tác');
    await fireEvent.press(screen.getByTestId('cards-undo-btn'));
    expect(screen.getByTestId('cards-undo-title')).toHaveTextContent('Đã xóa 1 thẻ');
    await fireEvent.press(screen.getByTestId('cards-undo-btn'));
    expect(screen.queryByTestId('cards-undo-snackbar')).toBeNull();

    // 9. Multi-select batch delete deletes all selected personal cards and restores them in 1 Undo tap
    await fireEvent.press(screen.getByTestId('cards-multi-select-btn'));
    await fireEvent.press(screen.getByTestId('cards-select-all-btn'));
    await fireEvent.press(screen.getByTestId('cards-batch-delete-btn'));
    expect(screen.getByTestId('cards-undo-snackbar')).toBeTruthy();
    expect(screen.queryByText('Cho mình hỏi phòng học A2')).toBeNull();
    await fireEvent.press(screen.getByTestId('cards-undo-btn'));
    expect(screen.getByText('Cho mình hỏi phòng học A2')).toBeTruthy();
    await unmountCards();
  });

  test('SettingsTab & AccountAuthModal: enforces Guest honesty when disabled and exposes Email/Register/Reset/Logout/Delete when enabled', async () => {
    // 1. Default offline release mode (accountEnabled=false): no login/register buttons shown
    useSystemStore.setState({
      accountEnabled: false,
      userAccount: { isLoggedIn: false, provider: 'guest', syncStatus: 'offline' },
    });
    const { unmount: unmountOffline } = await render(
      <ThemeProvider>
        <SettingsTab />
      </ThemeProvider>
    );
    expect(screen.queryByTestId('settings-open-login-btn')).toBeNull();
    expect(screen.queryByTestId('settings-open-register-btn')).toBeNull();
    await unmountOffline();

    // 2. Cloud auth enabled + Guest -> opens AccountAuthModal (Login / Register / Reset + Continue as Guest)
    useSystemStore.setState({
      accountEnabled: true,
      userAccount: { isLoggedIn: false, provider: 'guest', syncStatus: 'offline' },
    });
    const { unmount: unmountGuest } = await render(
      <ThemeProvider>
        <SettingsTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('settings-open-login-btn')).toBeTruthy();
    expect(screen.getByTestId('settings-open-register-btn')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('settings-open-register-btn'));
    expect(screen.getByTestId('account-auth-modal')).toBeTruthy();
    expect(screen.getByTestId('auth-name-input')).toBeTruthy();
    expect(screen.getByTestId('auth-confirm-password-input')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('auth-tab-login'));
    expect(screen.getByTestId('auth-forgot-password-btn')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('auth-forgot-password-btn'));
    expect(screen.getByText('Quên mật khẩu')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('auth-continue-guest-btn'));
    expect(screen.queryByTestId('account-auth-modal')).toBeNull();
    await unmountGuest();

    // 3. Logged-in user sees opt-in History sync switch, Sync Now, 3-option Logout, and 2-step Delete Account
    useSystemStore.setState({
      accountEnabled: true,
      syncHistoryEnabled: false,
      userAccount: {
        isLoggedIn: true,
        email: 'duy@example.com',
        displayName: 'Duy',
        provider: 'google',
        syncStatus: 'synced',
      },
    });
    const { unmount: unmountLoggedIn } = await render(
      <ThemeProvider>
        <SettingsTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('settings-sync-history-switch')).toBeTruthy();
    expect(screen.getByTestId('settings-sync-now-btn')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('settings-logout-btn'));
    expect(screen.getByTestId('settings-logout-choices')).toBeTruthy();
    expect(screen.getByTestId('logout-choice-sync')).toBeTruthy();
    expect(screen.getByTestId('logout-choice-keep')).toBeTruthy();
    expect(screen.getByTestId('logout-choice-discard')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('settings-delete-account-btn'));
    expect(screen.getByTestId('settings-delete-account-confirm')).toBeTruthy();
    await unmountLoggedIn();

    // Restore clean default state
    useSystemStore.setState({
      accountEnabled: false,
      userAccount: { isLoggedIn: false, provider: 'guest', syncStatus: 'offline' },
    });
  });

  test('Continuous Vietnamese Speech-to-Text stitches long multi-sentence speech and OtherSpeechSheet renders full-screen Live Transcribe controls', async () => {
    const {
      stitchTranscriptSegment,
      composeLiveTranscript,
    } = require('../../src/features/communicate/nativeSpeechToText.ts');

    // 1. Multi-sentence stitching preserves Vietnamese capitalization and commas/sentence boundaries
    expect(stitchTranscriptSegment('', 'xin chào bác sĩ')).toBe('Xin chào bác sĩ');
    expect(stitchTranscriptSegment('Xin chào bác sĩ', 'tôi bị đau bụng từ sáng nay')).toBe(
      'Xin chào bác sĩ, tôi bị đau bụng từ sáng nay'
    );
    expect(stitchTranscriptSegment('Tôi cần uống thuốc gì?', 'uống sau khi ăn nhé')).toBe(
      'Tôi cần uống thuốc gì? Uống sau khi ăn nhé'
    );
    expect(composeLiveTranscript('Xin chào bác sĩ,', 'mời bạn ngồi xuống')).toBe(
      'Xin chào bác sĩ, mời bạn ngồi xuống'
    );

    // 2. Full-screen OtherSpeechSheet supports 180-deg flip, long speech text, clear, and graceful mic fallback
    const RN = require('react-native');
    const speech = require('expo-speech');
    speech.stop.mockClear();
    const onSubmit = jest.fn();
    const onClose = jest.fn();

    const { unmount } = await render(
      <ThemeProvider>
        <OtherSpeechSheet visible onClose={onClose} onSubmit={onSubmit} />
      </ThemeProvider>
    );

    expect(screen.getByTestId('other-speech-sheet')).toBeTruthy();
    expect(screen.getByTestId('other-speech-mic-btn')).toBeTruthy();
    expect(screen.getByTestId('other-sheet-flip-btn')).toBeTruthy();

    // Flip 180° rotates the reading canvas cleanly for cross-table viewing
    await fireEvent.press(screen.getByTestId('other-sheet-flip-btn'));
    const flippedStyle = RN.StyleSheet.flatten(screen.getByTestId('other-speech-canvas').props.style);
    expect(flippedStyle.transform).toEqual([{ rotate: '180deg' }]);

    // Tapping mic stops active TTS and shows friendly fallback banner when native Android STT module is absent in Jest
    await fireEvent.press(screen.getByTestId('other-speech-mic-btn'));
    expect(speech.stop).toHaveBeenCalled();
    expect(screen.getByTestId('other-speech-error-banner')).toBeTruthy();

    // Long multi-sentence speech (>200 chars, previously truncated) works cleanly without truncation
    const longReply =
      'Chào bạn, đơn thuốc của bạn gồm hai loại: thuốc giảm đau uống sáng tối sau khi ăn, và thuốc dạ dày uống trước ăn 30 phút. Nếu sau ba ngày không đỡ thì quay lại tái khám giúp bác sĩ nhé.';
    await fireEvent.changeText(screen.getByTestId('other-speech-input'), longReply);
    expect(screen.getByTestId('other-speech-clear-btn')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('other-sheet-submit-btn'));
    expect(onSubmit).toHaveBeenCalledWith(longReply);
    expect(onClose).toHaveBeenCalledTimes(1);

    await unmount();
  });

  test('All-age deaf/mute UX polish: bubble 1-tap expand for long messages, full-screen TypeSpeechSheet >200 chars, mic tile icon, and Dictionary quick filters', async () => {
    const longPartnerMsg =
      'Bác sĩ dặn cô uống thuốc hạ sốt mỗi ngày hai lần sau khi ăn no, nhớ uống nhiều nước ấm và nghỉ ngơi đầy đủ, nếu mai còn sốt thì quay lại khám ngay nhé.';
    useSystemStore.getState().addHistoryEntry('other', longPartnerMsg);

    const { unmount: unmountCard } = await render(
      <ThemeProvider>
        <ConversationHistoryCard />
      </ThemeProvider>
    );

    // 1. Long message shows 1-tap expand pill and opens full-screen LargeTextModal cleanly
    expect(screen.getByTestId('history-bubble-expand-0')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('history-bubble-expand-0'));
    expect(screen.getByTestId('large-text-presenter-modal')).toBeTruthy();
    expect(screen.getByTestId('presenter-text')).toHaveTextContent(longPartnerMsg);
    await fireEvent.press(screen.getByTestId('presenter-close-btn'));
    await unmountCard();

    // 2. CommunicateTab uses unmistakable mic icon inside Người kia nói tile
    const { unmount: unmountComm } = await render(
      <ThemeProvider>
        <CommunicateTab />
      </ThemeProvider>
    );
    expect(screen.getAllByTestId('icon-mic').length).toBeGreaterThanOrEqual(2);
    await unmountComm();

    // 3. Full-screen TypeSpeechSheet supports long explanations (>200 chars) without truncation
    const longSelfMsg =
      'Xin chào bác sĩ, tôi bị đau đầu và chóng mặt từ chiều hôm qua. Tôi bị dị ứng kháng sinh penicillin nên nhờ bác sĩ kê loại thuốc khác an toàn hơn giúp tôi. Tôi có mang theo bảo hiểm y tế đầy đủ ở đây rồi ạ.';
    const onTypeSubmit = jest.fn();
    const { unmount: unmountType } = await render(
      <ThemeProvider>
        <TypeSpeechSheet visible onClose={() => {}} onSubmit={onTypeSubmit} />
      </ThemeProvider>
    );
    await fireEvent.changeText(screen.getByTestId('type-speech-input'), longSelfMsg);
    await fireEvent.press(screen.getByTestId('type-sheet-submit-btn'));
    expect(onTypeSubmit).toHaveBeenCalledWith(longSelfMsg);
    await unmountType();

    // 4. DictionaryTab provides human-friendly labels & 1-tap Camera / Video quick filters
    const { unmount: unmountDict } = await render(
      <ThemeProvider>
        <DictionaryTab />
      </ThemeProvider>
    );
    expect(screen.getByTestId('dict-filter-video')).toBeTruthy();
    expect(screen.getByTestId('dict-filter-camera')).toBeTruthy();
    expect(screen.queryByText('Bộ 55 từ Nam')).toBeNull();

    await fireEvent.press(screen.getByTestId('dict-filter-camera'));
    expect(screen.queryByText('NGUYÊN MẪU THAM CHIẾU (55 TỪ)')).toBeNull();
    expect(screen.getByTestId('dict-status-xin_chao')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('dict-group-all'));
    expect(screen.getByText('NGUYÊN MẪU THAM CHIẾU (55 TỪ)')).toBeTruthy();
    await unmountDict();
  });

  test('Edge-case guards: empty submit never kicks user out, and max font x2.1 + highContrast renders full-screen sheets cleanly', async () => {
    useSystemStore.setState({ fontLevel: 'max', highContrast: true });
    const onTypeSubmit = jest.fn();
    const onTypeClose = jest.fn();
    const onOtherSubmit = jest.fn();
    const onOtherClose = jest.fn();

    const { unmount } = await render(
      <ThemeProvider>
        <TypeSpeechSheet visible onClose={onTypeClose} onSubmit={onTypeSubmit} />
        <OtherSpeechSheet visible onClose={onOtherClose} onSubmit={onOtherSubmit} />
      </ThemeProvider>
    );

    // Pressing disabled submit buttons when empty must NOT trigger submit or close the sheet
    await fireEvent.press(screen.getByTestId('type-sheet-submit-btn'));
    await fireEvent.press(screen.getByTestId('other-sheet-submit-btn'));
    expect(onTypeSubmit).not.toHaveBeenCalled();
    expect(onTypeClose).not.toHaveBeenCalled();
    expect(onOtherSubmit).not.toHaveBeenCalled();
    expect(onOtherClose).not.toHaveBeenCalled();

    await unmount();
    useSystemStore.setState({ fontLevel: 'medium', highContrast: false });
  });

  test('CameraModal expands landscape caption panel when capturing, keeps hero scrollable at x2.1, and resets cleanly on close', async () => {
    const RN = require('react-native');
    const { Camera } = require('expo-camera');
    const permSpy = jest
      .spyOn(Camera, 'getCameraPermissionsAsync')
      .mockResolvedValue({ granted: true, canAskAgain: true });
    const dimSpy = jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({
      width: 840,
      height: 390,
      scale: 2,
      fontScale: 1,
    });
    useSystemStore.setState({ fontLevel: 'max', permissionState: 'granted' });
    let unmountFn: (() => Promise<void>) | null = null;
    try {
      const { rerender, unmount } = await render(
        <ThemeProvider>
          <CameraModal visible onClose={() => {}} />
        </ThemeProvider>
      );
      unmountFn = unmount;
      // Before capture in landscape: compact 96px rail
      const railBefore = RN.StyleSheet.flatten(
        screen.getByTestId('camera-bottom-column').props.style
      );
      expect(railBefore.width).toBe(96);

      // Start capture -> bottom column expands >= 240px so live caption panel is readable in landscape
      await fireEvent.press(screen.getByTestId('camera-hero-start-btn'));
      expect(screen.getByTestId('in-camera-word-hud')).toBeTruthy();
      const railDuring = RN.StyleSheet.flatten(
        screen.getByTestId('camera-bottom-column').props.style
      );
      expect(railDuring.width).toBeGreaterThanOrEqual(240);

      // Closing CameraModal stops active capture cleanly so reopening does not leak old session state
      await rerender(
        <ThemeProvider>
          <CameraModal visible={false} onClose={() => {}} />
        </ThemeProvider>
      );
      await rerender(
        <ThemeProvider>
          <CameraModal visible onClose={() => {}} />
        </ThemeProvider>
      );
      expect(screen.getByTestId('camera-hero-start-btn')).toBeTruthy();
    } finally {
      if (unmountFn) {
        await unmountFn();
      }
      permSpy.mockRestore();
      dimSpy.mockRestore();
      useSystemStore.setState({ fontLevel: 'medium' });
    }
  });

  test('WordDetailScreen auto-plays dictionary video once, stops on completion, and replays on tap', async () => {
    const RN = require('react-native');
    const origOs = RN.Platform.OS;
    const origMod = RN.NativeModules.HandTalkSignVideo;
    const origReq = RN.requireNativeComponent;
    const MockNativeVideo = (props: any) =>
      React.createElement(RN.View, { testID: 'mock-native-sign-video', ...props });

    RN.Platform.OS = 'android';
    RN.NativeModules.HandTalkSignVideo = {
      listAvailableVideos: jest.fn(async () => ['xin_chao']),
    };
    RN.requireNativeComponent = jest.fn(() => MockNativeVideo);

    const { resetDictionaryVideoCache } = require('../../src/features/dictionary/SignVideoPlayer.tsx');
    resetDictionaryVideoCache();
    const WordDetailScreen = require('../../app/word-detail.tsx').default;
    let unmountFn: (() => Promise<void>) | null = null;
    try {
      const { unmount } = await render(
        <ThemeProvider>
          <WordDetailScreen />
        </ThemeProvider>
      );
      unmountFn = unmount;
      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByTestId('word-detail-video-box')).toBeTruthy();
      expect(screen.getByText('Đang phát mẫu')).toBeTruthy();
      expect(screen.queryByTestId('word-detail-video-replay-overlay')).toBeNull();

      // Simulate native MediaPlayer finishing playback once
      await act(async () => {
        RN.DeviceEventEmitter.emit('HandTalkSignVideoCompleted', {
          assetPath: 'dictionary-videos/xin_chao.mp4',
        });
      });
      expect(screen.getByTestId('word-detail-video-replay-overlay')).toBeTruthy();
      expect(screen.getByText('Đã phát xong · Chạm để xem lại')).toBeTruthy();

      // Tapping video box replays cleanly from start
      await fireEvent.press(screen.getByTestId('word-detail-video-box'));
      expect(screen.queryByTestId('word-detail-video-replay-overlay')).toBeNull();
      expect(screen.getByText('Đang phát mẫu')).toBeTruthy();
    } finally {
      if (unmountFn) {
        await unmountFn();
      }
      resetDictionaryVideoCache();
      RN.Platform.OS = origOs;
      RN.NativeModules.HandTalkSignVideo = origMod;
      RN.requireNativeComponent = origReq;
    }
  });

  test('Live-QA accessibility & copy regressions: SOS single-line at x2.1, short Người kia label, exact Dictionary Tập Camera count (39), and honest notes label', async () => {
    useSystemStore.setState({ fontLevel: 'max', highContrast: true });
    useSystemStore.getState().addHistoryEntry('other', 'Đợi một chút');

    try {
      // 1. SosButton compact keeps "SOS" single-line & fitted even at x2.1 + high contrast
      const { unmount: unmountSos } = await render(
        <ThemeProvider>
          <SosButton compact />
        </ThemeProvider>
      );
      const sosLabel = screen.getByText('SOS');
      expect(sosLabel.props.numberOfLines).toBe(1);
      expect(sosLabel.props.adjustsFontSizeToFit).toBe(true);
      await unmountSos();

      // 2. ConversationHistoryCard uses concise "Người kia" label & caps 3-col toolbar fontSize <= 15 at x2.1
      const RN = require('react-native');
      const { unmount: unmountConv } = await render(
        <ThemeProvider>
          <ConversationHistoryCard />
        </ThemeProvider>
      );
      expect(screen.getByText('Người kia')).toBeTruthy();
      expect(screen.queryByText('Người đối diện')).toBeNull();
      const flipTextStyle = RN.StyleSheet.flatten(screen.getByText('Lật 180°').props.style);
      expect(flipTextStyle.fontSize).toBeLessThanOrEqual(15);
      await unmountConv();

      // 3. DictionaryTab filter pill displays exact catalog count (39) instead of raw 343 model total
      const { unmount: unmountDict } = await render(
        <ThemeProvider>
          <DictionaryTab />
        </ThemeProvider>
      );
      expect(screen.getByText('Tập Camera (39)')).toBeTruthy();
      expect(screen.queryByText('Tập Camera (343)')).toBeNull();
      await unmountDict();

      // 4. Honest QIPEDC reference heading
      expect(VI_STRINGS.dictionary.learnerNotesTitle).toBe('Ghi chú đối chiếu');
    } finally {
      await act(async () => {
        useSystemStore.setState({ fontLevel: 'medium', highContrast: false });
      });
    }
  });

  test('CommunicateTab 1-tap Intro button speaks + opens 180-deg LargeTextModal and HandPoseSkeletonOverlay respects nativeCanvasEnabled', async () => {
    const { HandPoseSkeletonOverlay } = require('../../src/features/camera/HandPoseSkeletonOverlay.tsx');
    const { unmount } = await render(
      <ThemeProvider>
        <CommunicateTab />
      </ThemeProvider>
    );
    const introBtn = screen.getByTestId('communicate-intro-btn');
    await act(async () => {
      fireEvent.press(introBtn);
    });
    expect(useSystemStore.getState().history.some((h) => h.text.includes('người khiếm thính'))).toBe(true);
    expect(screen.getByTestId('large-text-presenter-modal')).toBeTruthy();
    await unmount();

    // When nativeCanvasEnabled is true, JS overlay still renders FramingCoachHint without mounting bone Views
    const { unmount: unmountOverlay } = await render(
      <ThemeProvider>
        <HandPoseSkeletonOverlay
          active
          nativeCanvasEnabled
          skeleton={{
            facing: 'front',
            imgWidth: 192,
            imgHeight: 256,
            meanLuma: 30,
            leftHand: Array(42).fill(0.5),
            rightHand: Array(42).fill(0.5),
            posePoints: Array(39).fill(0.5),
          }}
        />
      </ThemeProvider>
    );
    expect(screen.getByTestId('camera-framing-hint')).toBeTruthy();
    await unmountOverlay();
  });

  test('CommunicateTab opens Number & Money 180-deg pad and Sketchpad 180-deg sheet cleanly', async () => {
    const {
      formatNumberDisplay,
      formatNumberSpeech,
    } = require('../../src/features/communicate/NumberMoneySheet.tsx');
    expect(formatNumberDisplay('50000', 'money')).toBe('50.000 đ');
    expect(formatNumberSpeech('50000', 'money')).toBe('50.000 đồng');
    expect(formatNumberDisplay('0912345678', 'phone')).toBe('0912 345 678');
    expect(formatNumberSpeech('0912345678', 'phone')).toBe('Số điện thoại: 0 9 1 2, 3 4 5, 6 7 8');
    expect(formatNumberDisplay('1205', 'plain')).toBe('1205');
    expect(formatNumberSpeech('', 'money')).toBe('');

    const speech = require('expo-speech');
    speech.speak.mockClear();

    const { unmount } = await render(
      <ThemeProvider>
        <CommunicateTab />
      </ThemeProvider>
    );

    // 1. Open Số & Tiền pad, type 5 + 0 + .000 -> 50.000 đ, speak & log history
    await act(async () => {
      fireEvent.press(screen.getByTestId('open-number-sheet-btn'));
    });
    expect(screen.getByTestId('number-money-sheet')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId('numkey-5'));
      fireEvent.press(screen.getByTestId('numkey-0'));
      fireEvent.press(screen.getByTestId('numkey-000'));
    });
    expect(screen.getByTestId('number-display-value')).toHaveTextContent('50.000 đ');

    await act(async () => {
      fireEvent.press(screen.getByTestId('number-sheet-flip-btn'));
      fireEvent.press(screen.getByTestId('number-speak-btn'));
    });
    expect(speech.speak).toHaveBeenCalledWith('50.000 đồng', expect.any(Object));
    expect(useSystemStore.getState().history.some((h) => h.text === '50.000 đ')).toBe(true);

    await act(async () => {
      fireEvent.press(screen.getByTestId('number-sheet-close-btn'));
    });
    expect(screen.queryByTestId('number-money-sheet')).toBeNull();

    // 2. Open Bảng vẽ tay, toggle width/color/undo/clear/180° flip, and close
    await act(async () => {
      fireEvent.press(screen.getByTestId('open-sketch-sheet-btn'));
    });
    expect(screen.getByTestId('sketchpad-sheet')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId('sketch-ink-blue'));
      fireEvent.press(screen.getByTestId('sketchpad-width-btn'));
      fireEvent.press(screen.getByTestId('sketchpad-undo-btn'));
      fireEvent.press(screen.getByTestId('sketchpad-clear-btn'));
      fireEvent.press(screen.getByTestId('sketchpad-flip-btn'));
      fireEvent.press(screen.getByTestId('sketchpad-close-btn'));
    });
    expect(screen.queryByTestId('sketchpad-sheet')).toBeNull();
    await unmount();
  });

  test('DictionaryTab launches 5-word Camera Practice Challenge and completes a round cleanly', async () => {
    const { pickPracticeWords } = require('../../src/features/dictionary/PracticeChallengeModal.tsx');
    const { DICTIONARY_CATALOG } = require('../../src/features/dictionary/dictionaryDetails.ts');
    const first5 = pickPracticeWords(DICTIONARY_CATALOG, 5);
    expect(first5).toHaveLength(5);
    expect(new Set(first5.map((w: any) => w.id)).size).toBe(5);
    const second5 = pickPracticeWords(
      DICTIONARY_CATALOG,
      5,
      new Set(first5.map((w: any) => w.id))
    );
    expect(second5).toHaveLength(5);
    expect(second5.every((w: any) => !first5.some((f: any) => f.id === w.id))).toBe(true);

    const { unmount } = await render(
      <ThemeProvider>
        <DictionaryTab />
      </ThemeProvider>
    );

    await act(async () => {
      fireEvent.press(screen.getByTestId('dict-practice-challenge-btn'));
    });
    expect(screen.getByTestId('practice-challenge-modal')).toBeTruthy();
    expect(screen.getByTestId('practice-target-word')).toBeTruthy();

    // Skip 5 words to reach end-of-round summary card
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        fireEvent.press(screen.getByTestId('practice-skip-btn'));
      });
    }
    expect(screen.getByTestId('practice-summary-card')).toBeTruthy();
    expect(screen.getByText('Hoàn thành 0/5 từ!')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('practice-finish-btn'));
    });
    expect(screen.queryByTestId('practice-challenge-modal')).toBeNull();
    await unmount();
  });
});
