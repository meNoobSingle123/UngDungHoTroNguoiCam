import React, { useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '../../core/theme/ThemeProvider.tsx';
import type { RecognizerSkeletonFrame } from './nativeSignRecognizer.ts';

const HAND_BONE_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

// Overlay pose indices order in Kotlin: [0=nose, 1=lSh, 2=rSh, 3=lElbow, 4=rElbow, 5=lWrist, 6=rWrist]
const POSE_BONE_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 2], // shoulders
  [1, 3], [3, 5], // left arm
  [2, 4], [4, 6], // right arm
];

export interface HandPoseSkeletonOverlayProps {
  skeleton: RecognizerSkeletonFrame | null;
  active: boolean;
}

interface Point2D {
  x: number;
  y: number;
}

function mapNormalizedPoint(
  normX: number,
  normY: number,
  viewW: number,
  viewH: number,
  imgW: number,
  imgH: number,
  mirrorX: boolean,
  rotationOffsetDeg: number = 0
): Point2D | null {
  if (
    !Number.isFinite(normX) ||
    !Number.isFinite(normY) ||
    !Number.isFinite(viewW) ||
    !Number.isFinite(viewH) ||
    viewW <= 0 ||
    viewH <= 0 ||
    !Number.isFinite(imgW) ||
    !Number.isFinite(imgH) ||
    imgW <= 0 ||
    imgH <= 0
  ) {
    return null;
  }
  let rx = normX;
  let ry = normY;
  let effImgW = Math.max(imgW, 1);
  let effImgH = Math.max(imgH, 1);

  if (rotationOffsetDeg === 90) {
    rx = 1 - normY;
    ry = normX;
    effImgW = Math.max(imgH, 1);
    effImgH = Math.max(imgW, 1);
  } else if (rotationOffsetDeg === 180) {
    rx = 1 - normX;
    ry = 1 - normY;
  } else if (rotationOffsetDeg === 270) {
    rx = normY;
    ry = 1 - normX;
    effImgW = Math.max(imgH, 1);
    effImgH = Math.max(imgW, 1);
  }

  const scale = Math.max(viewW / effImgW, viewH / effImgH);
  const scaledW = effImgW * scale;
  const scaledH = effImgH * scale;
  const offsetX = (scaledW - viewW) * 0.5;
  const offsetY = (scaledH - viewH) * 0.5;
  const effectiveX = mirrorX ? 1 - rx : rx;
  const x = effectiveX * scaledW - offsetX;
  const y = ry * scaledH - offsetY;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  return { x, y };
}

function renderSegment(
  key: string,
  a: Point2D,
  b: Point2D,
  color: string,
  thickness: number
): React.ReactElement {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 1) return <View key={key} />;
  const angleRad = Math.atan2(dy, dx);
  const midX = (a.x + b.x) * 0.5;
  const midY = (a.y + b.y) * 0.5;
  if (!Number.isFinite(angleRad) || !Number.isFinite(midX) || !Number.isFinite(midY)) {
    return <View key={key} />;
  }
  return (
    <View
      key={key}
      style={{
        position: 'absolute',
        left: midX - length * 0.5,
        top: midY - thickness * 0.5,
        width: length,
        height: thickness,
        borderRadius: thickness * 0.5,
        backgroundColor: color,
        transform: [{ rotate: `${angleRad}rad` }],
      }}
    />
  );
}

function renderHand(
  prefix: string,
  ptsFlat: readonly number[] | null,
  viewW: number,
  viewH: number,
  imgW: number,
  imgH: number,
  mirrorX: boolean,
  rotationOffsetDeg: number,
  boneColor: string,
  jointColor: string
): React.ReactNode {
  if (!ptsFlat || ptsFlat.length < 42) return null;
  const pts: Array<Point2D | null> = [];
  for (let i = 0; i < 21; i += 1) {
    pts.push(
      mapNormalizedPoint(
        ptsFlat[i * 2],
        ptsFlat[i * 2 + 1],
        viewW,
        viewH,
        imgW,
        imgH,
        mirrorX,
        rotationOffsetDeg
      )
    );
  }
  return (
    <React.Fragment key={prefix}>
      {HAND_BONE_PAIRS.map(([i, j]) => {
        const pa = pts[i];
        const pb = pts[j];
        if (!pa || !pb) return null;
        return renderSegment(`${prefix}-b-${i}-${j}`, pa, pb, boneColor, 2.5);
      })}
      {pts.map((pt, idx) => {
        if (!pt) return null;
        const isTip = idx === 4 || idx === 8 || idx === 12 || idx === 16 || idx === 20;
        const size = idx === 0 ? 10 : isTip ? 8 : 5;
        return (
          <View
            key={`${prefix}-p-${idx}`}
            style={{
              position: 'absolute',
              left: pt.x - size * 0.5,
              top: pt.y - size * 0.5,
              width: size,
              height: size,
              borderRadius: size * 0.5,
              backgroundColor: idx === 0 ? '#FFFFFF' : jointColor,
              borderWidth: idx === 0 || isTip ? 1.5 : 0,
              borderColor: boneColor,
            }}
          />
        );
      })}
    </React.Fragment>
  );
}

/**
 * Pure in-RAM real-time MediaPipe hand & upper-body skeleton overlay + low-light coaching pill.
 */
export function HandPoseSkeletonOverlay({
  skeleton,
  active,
}: HandPoseSkeletonOverlayProps): React.ReactElement | null {
  const [size, setSize] = useState({ width: 0, height: 0 });

  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width !== size.width || height !== size.height) {
      setSize({ width, height });
    }
  };

  if (!active) {
    return null;
  }

  const mirrorX = skeleton?.facing !== 'back';
  const lowLight = skeleton !== null && skeleton.meanLuma < 48;
  const rotationOffsetDeg = skeleton?.rotationOffsetDeg ?? 0;

  let poseNodes: React.ReactNode = null;
  if (skeleton?.posePoints && skeleton.posePoints.length >= 21 && size.width > 0 && size.height > 0) {
    const mappedPose: Array<Point2D | null> = [];
    for (let i = 0; i < 7; i += 1) {
      const vis = skeleton.posePoints[i * 3 + 2];
      if (vis < 0.35) {
        mappedPose.push(null);
      } else {
        mappedPose.push(
          mapNormalizedPoint(
            skeleton.posePoints[i * 3],
            skeleton.posePoints[i * 3 + 1],
            size.width,
            size.height,
            skeleton.imgWidth,
            skeleton.imgHeight,
            mirrorX,
            rotationOffsetDeg
          )
        );
      }
    }
    poseNodes = (
      <>
        {POSE_BONE_PAIRS.map(([a, b]) => {
          const pa = mappedPose[a];
          const pb = mappedPose[b];
          if (!pa || !pb) return null;
          return renderSegment(`pose-b-${a}-${b}`, pa, pb, 'rgba(255, 255, 255, 0.35)', 2);
        })}
        {mappedPose.map((pt, idx) =>
          pt ? (
            <View
              key={`pose-p-${idx}`}
              style={{
                position: 'absolute',
                left: pt.x - 4,
                top: pt.y - 4,
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: idx === 0 ? 'rgba(250, 204, 21, 0.9)' : 'rgba(255, 255, 255, 0.65)',
              }}
            />
          ) : null
        )}
      </>
    );
  }

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" onLayout={handleLayout}>
      {size.width > 0 && size.height > 0 && skeleton ? (
        <>
          {poseNodes}
          {renderHand(
            'lh',
            skeleton.leftHand,
            size.width,
            size.height,
            skeleton.imgWidth,
            skeleton.imgHeight,
            mirrorX,
            rotationOffsetDeg,
            'rgba(56, 189, 248, 0.85)',
            '#38BDF8'
          )}
          {renderHand(
            'rh',
            skeleton.rightHand,
            size.width,
            size.height,
            skeleton.imgWidth,
            skeleton.imgHeight,
            mirrorX,
            rotationOffsetDeg,
            'rgba(74, 222, 128, 0.85)',
            '#4ADE80'
          )}
        </>
      ) : null}

      {lowLight ? (
        <View style={styles.lowLightPill}>
          <Ionicons name="sunny-outline" size={14} color="#FDE047" />
          <AppText variant="caption" bold color="#FEF08A">
            Thiếu sáng — hãy quay ra nơi sáng hơn
          </AppText>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  lowLightPill: {
    position: 'absolute',
    alignSelf: 'center',
    top: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.82)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(250, 204, 21, 0.45)',
  },
});
