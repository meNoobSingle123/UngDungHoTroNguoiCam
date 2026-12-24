import React, { useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  requireNativeComponent,
  StyleSheet,
  UIManager,
  View,
  type ViewProps,
} from 'react-native';
import { useKeepAwake } from 'expo-keep-awake';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { hapticLight } from '../../core/haptics/hapticFeedback.ts';
import { VI_STRINGS } from '../../core/i18n/vi.ts';
import { AppText, useAppTheme } from '../../core/theme/ThemeProvider.tsx';

interface NativeSketchpadProps extends ViewProps {
  strokeColor: string;
  canvasBgColor: string;
  strokeWidth: number;
  undoToken: number;
  clearToken: number;
}

let cachedSketchpadComponent: React.ComponentType<NativeSketchpadProps> | null | undefined;

function getNativeSketchpadComponent(): React.ComponentType<NativeSketchpadProps> | null {
  if (Platform.OS !== 'android') return null;
  if (cachedSketchpadComponent !== undefined) return cachedSketchpadComponent;
  try {
    const hasConfig = Boolean(UIManager.getViewManagerConfig?.('HandTalkSketchpadView'));
    cachedSketchpadComponent = hasConfig
      ? requireNativeComponent<NativeSketchpadProps>('HandTalkSketchpadView')
      : null;
  } catch {
    cachedSketchpadComponent = null;
  }
  return cachedSketchpadComponent;
}

export interface SketchpadSheetProps {
  visible: boolean;
  onClose: () => void;
}

const INK_COLORS = [
  { id: 'ink-black', label: 'Đen', hex: '#0F172A' },
  { id: 'ink-blue', label: 'Xanh', hex: '#0369A1' },
  { id: 'ink-red', label: 'Đỏ', hex: '#DC2626' },
] as const;

function KeepAwakeGuard(): null {
  useKeepAwake();
  return null;
}

/**
 * Full-screen offline native Android Canvas sketchpad for quick finger-drawing
 * (directions, numbers, sketches) with 180-degree flip, undo, clear, and 3 ink colors.
 */
export function SketchpadSheet({
  visible,
  onClose,
}: SketchpadSheetProps): React.ReactElement | null {
  const theme = useAppTheme();
  const highContrast = theme.isHighContrast;

  const [selectedColor, setSelectedColor] = useState<string>(INK_COLORS[0].hex);
  const [thickStroke, setThickStroke] = useState(false);
  const [isFlipped180, setIsFlipped180] = useState(false);
  const [undoToken, setUndoToken] = useState(0);
  const [clearToken, setClearToken] = useState(0);

  const NativeCanvas = useMemo(() => getNativeSketchpadComponent(), []);

  if (!visible) return null;

  const activeStrokeColor = highContrast ? '#FFD600' : selectedColor;
  const activeCanvasBg = highContrast ? '#000000' : '#FFFFFF';
  const strokeWidthDp = thickStroke ? 8.5 : 4.5;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={() => {
        hapticLight();
        setIsFlipped180(false);
        onClose();
      }}
    >
      <KeepAwakeGuard />
      <SafeAreaView
        edges={['top', 'bottom']}
        testID="sketchpad-sheet"
        style={[
          styles.root,
          { backgroundColor: highContrast ? theme.colors.bg : '#F5F8FA' },
        ]}
      >
        {/* Header gọn 1 dòng */}
        <View
          style={[
            styles.header,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderBottomColor: highContrast ? theme.colors.border : '#E2E8F0',
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.communicate.closeButton}
            testID="sketchpad-close-btn"
            onPress={() => {
              hapticLight();
              setIsFlipped180(false);
              onClose();
            }}
            style={[
              styles.iconCircle,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                borderColor: highContrast ? theme.colors.border : 'transparent',
                borderWidth: highContrast ? 1 : 0,
              },
            ]}
          >
            <Ionicons name="close" size={22} color={theme.colors.text} />
          </Pressable>

          <AppText variant="subhead" weight="700" color={theme.colors.text} style={{ flex: 1, textAlign: 'center' }}>
            {VI_STRINGS.sketchpad.title}
          </AppText>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.communicate.flip180}
            testID="sketchpad-flip-btn"
            onPress={() => {
              hapticLight();
              setIsFlipped180((prev) => !prev);
            }}
            style={[
              styles.flipPill,
              {
                backgroundColor: isFlipped180
                  ? theme.colors.primary
                  : highContrast
                    ? theme.colors.bg
                    : '#EDF6FB',
                borderColor: isFlipped180
                  ? theme.colors.primary
                  : highContrast
                    ? theme.colors.border
                    : '#BAE6FD',
              },
            ]}
          >
            <Ionicons
              name="swap-vertical"
              size={16}
              color={isFlipped180 ? theme.colors.onPrimary : theme.colors.primary}
            />
            <AppText
              variant="caption"
              weight="700"
              color={isFlipped180 ? theme.colors.onPrimary : theme.colors.primary}
            >
              180°
            </AppText>
          </Pressable>
        </View>

        {/* Vùng bảng vẽ chiếm tối đa màn hình */}
        <View style={styles.canvasWrap}>
          <View
            style={[
              styles.canvasFrame,
              {
                backgroundColor: activeCanvasBg,
                borderColor: isFlipped180
                  ? theme.colors.primary
                  : highContrast
                    ? theme.colors.border
                    : '#CBD5E1',
                borderWidth: isFlipped180 ? 2 : 1,
              },
              isFlipped180 ? { transform: [{ rotate: '180deg' }] } : null,
            ]}
          >
            {NativeCanvas ? (
              <NativeCanvas
                testID="native-sketchpad-canvas"
                style={StyleSheet.absoluteFill}
                strokeColor={activeStrokeColor}
                canvasBgColor={activeCanvasBg}
                strokeWidth={strokeWidthDp}
                undoToken={undoToken}
                clearToken={clearToken}
              />
            ) : (
              <View testID="sketchpad-fallback-canvas" style={styles.fallbackCenter}>
                <Ionicons name="brush-outline" size={32} color={theme.colors.textMuted} />
                <AppText variant="caption" color={theme.colors.textMuted}>
                  {VI_STRINGS.sketchpad.hint}
                </AppText>
              </View>
            )}

            <View pointerEvents="none" style={styles.canvasHintPill}>
              <AppText variant="caption" weight="500" color={theme.colors.textMuted}>
                {isFlipped180 ? VI_STRINGS.sketchpad.flippedHint : VI_STRINGS.sketchpad.hint}
              </AppText>
            </View>
          </View>
        </View>

        {/* Thanh công cụ vẽ gọn 1 hàng dưới cùng */}
        <View
          style={[
            styles.toolbar,
            {
              backgroundColor: highContrast ? theme.colors.surface : '#FFFFFF',
              borderTopColor: highContrast ? theme.colors.border : '#E2E8F0',
            },
          ]}
        >
          {/* Chọn màu mực (3 chấm gọn) */}
          {!highContrast ? (
            <View style={styles.colorGroup}>
              {INK_COLORS.map((c) => {
                const active = selectedColor === c.hex;
                return (
                  <Pressable
                    key={c.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Màu ${c.label}`}
                    testID={`sketch-${c.id}`}
                    onPress={() => {
                      hapticLight();
                      setSelectedColor(c.hex);
                    }}
                    style={[
                      styles.colorOuter,
                      {
                        borderColor: active ? theme.colors.primary : 'transparent',
                      },
                    ]}
                  >
                    <View style={[styles.colorDot, { backgroundColor: c.hex }]} />
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {/* Đổi độ dày nét */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={thickStroke ? VI_STRINGS.sketchpad.thickStroke : VI_STRINGS.sketchpad.thinStroke}
            testID="sketchpad-width-btn"
            onPress={() => {
              hapticLight();
              setThickStroke((prev) => !prev);
            }}
            style={[
              styles.toolChip,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                borderColor: highContrast ? theme.colors.border : '#E2E8F0',
              },
            ]}
          >
            <View
              style={[
                styles.strokePreviewDot,
                {
                  width: thickStroke ? 12 : 7,
                  height: thickStroke ? 12 : 7,
                  borderRadius: 6,
                  backgroundColor: activeStrokeColor,
                },
              ]}
            />
            <AppText variant="caption" weight="600" color={theme.colors.text}>
              {thickStroke ? VI_STRINGS.sketchpad.thickStroke : VI_STRINGS.sketchpad.thinStroke}
            </AppText>
          </Pressable>

          <View style={{ flex: 1 }} />

          {/* Hoàn tác 1 nét */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.sketchpad.undoButton}
            testID="sketchpad-undo-btn"
            onPress={() => {
              hapticLight();
              setUndoToken((t) => t + 1);
            }}
            style={[
              styles.toolIconBtn,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#F1F5F9',
                borderColor: highContrast ? theme.colors.border : '#E2E8F0',
              },
            ]}
          >
            <Ionicons name="arrow-undo-outline" size={20} color={theme.colors.text} />
          </Pressable>

          {/* Xóa sạch bảng */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={VI_STRINGS.sketchpad.clearButton}
            testID="sketchpad-clear-btn"
            onPress={() => {
              hapticLight();
              setClearToken((t) => t + 1);
            }}
            style={[
              styles.toolChip,
              {
                backgroundColor: highContrast ? theme.colors.bg : '#FEF2F2',
                borderColor: highContrast ? theme.colors.danger : '#FECACA',
              },
            ]}
          >
            <Ionicons name="trash-outline" size={18} color={theme.colors.danger} />
            <AppText variant="caption" weight="700" color={theme.colors.danger} numberOfLines={1}>
              {VI_STRINGS.sketchpad.clearButton}
            </AppText>
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flipPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
  },
  canvasWrap: {
    flex: 1,
    padding: 12,
  },
  canvasFrame: {
    flex: 1,
    borderRadius: 22,
    overflow: 'hidden',
  },
  fallbackCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  canvasHintPill: {
    position: 'absolute',
    top: 10,
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(148, 163, 184, 0.14)',
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    gap: 8,
  },
  colorGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  colorOuter: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  colorDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
  },
  toolIconBtn: {
    width: 44,
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 11,
    borderRadius: 14,
    borderWidth: 1,
  },
  strokePreviewDot: {
    marginRight: 1,
  },
});
