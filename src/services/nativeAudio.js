import { Capacitor, registerPlugin } from '@capacitor/core';

export const AurexAudio = registerPlugin('AurexAudio');

export function isNativeAndroidAudio() {
  return typeof window !== 'undefined' && Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}
