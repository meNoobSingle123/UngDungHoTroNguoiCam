import { Linking, PermissionsAndroid, Platform } from 'react-native';
import { Camera } from 'expo-camera';
import {
  useSystemStore,
  type PermissionCheckState,
} from '../../core/store/systemStatus.ts';

export interface PermissionPairStatus {
  camera: PermissionCheckState;
  microphone: PermissionCheckState;
}

/**
 * Checks Android (or Expo Camera fallback) runtime permission state without prompting.
 */
export async function checkCameraPermission(): Promise<PermissionCheckState> {
  const currentStored = useSystemStore.getState().permissionState;
  if (Platform.OS === 'android') {
    try {
      const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA);
      const next: PermissionCheckState = granted
        ? 'granted'
        : currentStored === 'never_ask_again'
          ? 'never_ask_again'
          : currentStored === 'denied'
            ? 'denied'
            : 'unknown';
      useSystemStore.getState().setPermissionState(next);
      return next;
    } catch {
      return currentStored;
    }
  }

  try {
    const res = await Camera.getCameraPermissionsAsync();
    const next: PermissionCheckState = res.granted
      ? 'granted'
      : res.canAskAgain === false
        ? 'never_ask_again'
        : currentStored === 'denied'
          ? 'denied'
          : 'unknown';
    useSystemStore.getState().setPermissionState(next);
    return next;
  } catch {
    return currentStored;
  }
}

/**
 * Checks both Camera and Microphone permission status for Settings Privacy section.
 */
export async function checkCameraAndMicPermissions(): Promise<PermissionPairStatus> {
  const camera = await checkCameraPermission();
  if (Platform.OS === 'android') {
    try {
      const micGranted = await PermissionsAndroid.check(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
      );
      return {
        camera,
        microphone: micGranted ? 'granted' : 'denied',
      };
    } catch {
      return { camera, microphone: 'unknown' };
    }
  }

  try {
    const micRes = await Camera.getMicrophonePermissionsAsync();
    return {
      camera,
      microphone: micRes.granted
        ? 'granted'
        : micRes.canAskAgain === false
          ? 'never_ask_again'
          : 'denied',
    };
  } catch {
    return { camera, microphone: 'unknown' };
  }
}

/**
 * Requests Android Camera runtime permission after user sees Prominent Disclosure.
 */
export async function requestCameraPermission(): Promise<PermissionCheckState> {
  if (Platform.OS === 'android') {
    try {
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
      let next: PermissionCheckState = 'denied';
      if (result === PermissionsAndroid.RESULTS.GRANTED) {
        next = 'granted';
      } else if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
        next = 'never_ask_again';
      }
      useSystemStore.getState().setPermissionState(next);
      return next;
    } catch {
      useSystemStore.getState().setPermissionState('denied');
      return 'denied';
    }
  }

  try {
    const res = await Camera.requestCameraPermissionsAsync();
    const next: PermissionCheckState = res.granted
      ? 'granted'
      : res.canAskAgain === false
        ? 'never_ask_again'
        : 'denied';
    useSystemStore.getState().setPermissionState(next);
    return next;
  } catch {
    useSystemStore.getState().setPermissionState('denied');
    return 'denied';
  }
}

/**
 * Requests Microphone runtime permission (used for Settings permission management & upcoming offline speech).
 */
export async function requestMicrophonePermission(): Promise<PermissionCheckState> {
  if (Platform.OS === 'android') {
    try {
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      if (result === PermissionsAndroid.RESULTS.GRANTED) return 'granted';
      if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) return 'never_ask_again';
      return 'denied';
    } catch {
      return 'denied';
    }
  }

  try {
    const res = await Camera.requestMicrophonePermissionsAsync();
    return res.granted ? 'granted' : res.canAskAgain === false ? 'never_ask_again' : 'denied';
  } catch {
    return 'denied';
  }
}

/**
 * Opens Android/iOS system application settings so user can re-enable blocked permissions.
 */
export async function openSystemAppSettings(): Promise<void> {
  try {
    await Linking.openSettings();
  } catch {
    // Ignore settings launch errors on restricted environments.
  }
}
