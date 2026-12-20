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

// Legacy 7-point pose order: [0=nose, 1=lSh, 2=rSh, 3=lElbow, 4=rElbow, 5=lWrist, 6=rWrist]
const LEGACY_POSE_BONE_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 2], // shoulders
  [1, 3], [3, 5], // left arm
  [2, 4], [4, 6], // right arm
];

// Full 13-point pose order:
// [0=nose, 1=lEye, 2=rEye, 3=lEar, 4=rEar, 5=mouthL, 6=mouthR, 7=lSh, 8=rSh, 9=lElbow, 10=rElbow, 11=lWrist, 12=rWrist]
const FULL_FACE_BONE_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [3, 1], [1, 2], [2, 4], // ear - eye - eye - ear brow line
  [1, 0], [2, 0], // eyes to nose bridge
  [5, 6], // mouth line
  [0, 5], [0, 6], // nose to mouth corners
];

const FULL_BODY_BONE_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [7, 8], // shoulders
  [7, 9], [9, 11], // left arm
  [8, 10], [10, 12], // right arm
];

// 24-point FaceLandmarker expressive contour:
// [0..3] left brow, [4..7] right brow, [8..11] left eye, [12..15] right eye, [16..23] outer lips
const FACE_CONTOUR_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], // left eyebrow
  [4, 5], [5, 6], [6, 7], // right eyebrow
  [8, 9], [9, 10], [10, 11], [11, 8], // left eye
  [12, 13], [13, 14], [14, 15], [15, 12], // right eye
  [16, 17], [17, 18], [18, 19], [19, 20], [20, 21], [21, 22], [22, 23], [23, 16], // lips
];

function faceContourColor(expr: string | undefined, isNegation: boolean): string {
  if (isNegation) return 'rgba(248, 113, 113, 0.88)';
  if (expr === 'happy') return 'rgba(74, 222, 128, 0.88)';
  if (expr === 'tense') return 'rgba(251, 113, 133, 0.90)';
  if (expr === 'question') return 'rgba(250, 204, 21, 0.92)';
  if (expr === 'surprised') return 'rgba(56, 189, 248, 0.90)';
  return 'rgba(253, 224, 71, 0.70)';
}

function renderFaceContour(
  ptsFlat: readonly number[] | null | undefined,
  viewW: number,
  viewH: number,
  imgW: number,
  imgH: number,
  mirrorX: boolean,
  rotationOffsetDeg: number,
  strokeColor: string
): React.ReactNode {
  if (!ptsFlat || ptsFlat.length < 48) return null;
  const pts: Array<Point2D | null> = [];
  for (let i = 0; i < 24; i += 1) {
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
    <React.Fragment key="face-mesh-contour">
      {FACE_CONTOUR_PAIRS.map(([i, j]) => {
        const pa = pts[i];
        const pb = pts[j];
        if (!pa || !pb) return null;
        const isBrowOrLip = i <= 7 || i >= 16;
        return renderSegment(`fc-${i}-${j}`, pa, pb, strokeColor, isBrowOrLip ? 2.0 : 1.4);
      })}
    </React.Fragment>
  );
}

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

export interface FramingCoachHint {
  icon: 'sunny-outline' | 'body-outline' | 'resize-outline' | 'walk-outline' | 'scan-outline' | 'phone-portrait-outline';
  text: string;
}

/**
 * Proactive Framing Coach (0 ms extra native CPU): evaluates lighting, shoulder visibility,
 * distance, centering, and vertical tilt from the live PoseLandmarker snapshot.
 */
export function evaluateFramingHint(skeleton: RecognizerSkeletonFrame | null): FramingCoachHint | null {
  if (!skeleton) return null;

  if (Number.isFinite(skeleton.meanLuma) && skeleton.meanLuma < 48) {
    return {
      icon: 'sunny-outline',
      text: 'Thiếu sáng — hãy quay ra nơi sáng hơn',
    };
  }

  const pts = skeleton.posePoints;
  if (!pts || pts.length < 21) {
    return {
      icon: 'body-outline',
      text: 'Lùi nhẹ để thấy đủ 2 vai trong khung',
    };
  }

  const isFullFaceLayout = pts.length >= 39;
  const lIdx = isFullFaceLayout ? 7 : 1;
  const rIdx = isFullFaceLayout ? 8 : 2;

  const lVis = pts[lIdx * 3 + 2];
  const rVis = pts[rIdx * 3 + 2];
  if (!Number.isFinite(lVis) || !Number.isFinite(rVis) || lVis < 0.2 || rVis < 0.2) {
    return {
      icon: 'body-outline',
      text: 'Lùi nhẹ để thấy đủ 2 vai trong khung',
    };
  }

  const lx = pts[lIdx * 3];
  const ly = pts[lIdx * 3 + 1];
  const rx = pts[rIdx * 3];
  const ry = pts[rIdx * 3 + 1];
  const nx = pts[0];
  const ny = pts[1];
  const nVis = pts[2];
  if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(rx) || !Number.isFinite(ry)) {
    return null;
  }

  const maxDim = Math.max(skeleton.imgWidth || 1, skeleton.imgHeight || 1, 1);
  const scaleX = Math.max(skeleton.imgWidth || 1, 1) / maxDim;
  const scaleY = Math.max(skeleton.imgHeight || 1, 1) / maxDim;
  const shoulderSpan = Math.hypot((lx - rx) * scaleX, (ly - ry) * scaleY);
  const midX = (lx + rx) * 0.5;
  const midY = (ly + ry) * 0.5;

  if (shoulderSpan > 0.62) {
    return {
      icon: 'resize-outline',
      text: 'Đứng quá gần — lùi nhẹ để thấy rõ tay',
    };
  }
  if (shoulderSpan < 0.13) {
    return {
      icon: 'walk-outline',
      text: 'Đứng hơi xa — lại gần máy hơn một chút',
    };
  }
  if (Math.abs(midX - 0.5) > 0.24) {
    return {
      icon: 'scan-outline',
      text: 'Chỉnh người vào giữa khung hình',
    };
  }
  if (midY > 0.8 || (Number.isFinite(nVis) && nVis >= 0.35 && Number.isFinite(ny) && (ny < 0.06 || nx < 0.05 || nx > 0.95))) {
    return {
      icon: 'phone-portrait-outline',
      text: 'Chỉnh máy ngang tầm ngực – mắt',
    };
  }

  return null;
}

/**
 * Pure in-RAM real-time MediaPipe hand & upper-body skeleton overlay + proactive framing coach pill.
 */
export const HandPoseSkeletonOverlay = React.memo(function HandPoseSkeletonOverlay({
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
  const framingHint = evaluateFramingHint(skeleton);
  const rotationOffsetDeg = skeleton?.rotationOffsetDeg ?? 0;

  let poseNodes: React.ReactNode = null;
  if (skeleton?.posePoints && skeleton.posePoints.length >= 21 && size.width > 0 && size.height > 0) {
    const isFullFaceLayout = skeleton.posePoints.length >= 39;
    const pointCount = isFullFaceLayout ? 13 : 7;
    const mappedPose: Array<Point2D | null> = [];
    for (let i = 0; i < pointCount; i += 1) {
      const vis = skeleton.posePoints[i * 3 + 2];
      if (!Number.isFinite(vis) || vis < 0.35) {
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
    const bodyPairs = isFullFaceLayout ? FULL_BODY_BONE_PAIRS : LEGACY_POSE_BONE_PAIRS;
    const hasDetailedFace = Boolean(skeleton.face?.faceContour && skeleton.face.faceContour.length >= 48);
    poseNodes = (
      <>
        {isFullFaceLayout && !hasDetailedFace
          ? FULL_FACE_BONE_PAIRS.map(([a, b]) => {
              const pa = mappedPose[a];
              const pb = mappedPose[b];
              if (!pa || !pb) return null;
              return renderSegment(`face-b-${a}-${b}`, pa, pb, 'rgba(250, 204, 21, 0.55)', 1.6);
            })
          : null}
        {bodyPairs.map(([a, b]) => {
          const pa = mappedPose[a];
          const pb = mappedPose[b];
          if (!pa || !pb) return null;
          return renderSegment(`pose-b-${a}-${b}`, pa, pb, 'rgba(255, 255, 255, 0.38)', 2);
        })}
        {mappedPose.map((pt, idx) => {
          if (!pt) return null;
          const isFacePoint = isFullFaceLayout ? idx <= 6 : idx === 0;
          if (hasDetailedFace && isFacePoint) return null;
          const isNose = idx === 0;
          const dotSize = isNose ? 7 : isFacePoint ? 6 : 8;
          return (
            <View
              key={`pose-p-${idx}`}
              style={{
                position: 'absolute',
                left: pt.x - dotSize * 0.5,
                top: pt.y - dotSize * 0.5,
                width: dotSize,
                height: dotSize,
                borderRadius: dotSize * 0.5,
                backgroundColor: isNose
                  ? 'rgba(250, 204, 21, 0.95)'
                  : isFacePoint
                    ? 'rgba(253, 224, 71, 0.85)'
                    : 'rgba(255, 255, 255, 0.65)',
              }}
            />
          );
        })}
      </>
    );
  }

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" onLayout={handleLayout}>
      {size.width > 0 && size.height > 0 && skeleton ? (
        <>
          {poseNodes}
          {renderFaceContour(
            skeleton.face?.faceContour,
            size.width,
            size.height,
            skeleton.imgWidth,
            skeleton.imgHeight,
            mirrorX,
            rotationOffsetDeg,
            faceContourColor(skeleton.face?.expression, Boolean(skeleton.face?.isNegation))
          )}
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

      {framingHint ? (
        <View style={styles.lowLightPill} testID="camera-framing-hint">
          <Ionicons name={framingHint.icon} size={14} color="#FDE047" />
          <AppText variant="caption" bold color="#FEF08A">
            {framingHint.text}
          </AppText>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  lowLightPill: {
    position: 'absolute',
    alignSelf: 'center',
    top: 64,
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
