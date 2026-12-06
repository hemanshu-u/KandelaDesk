import type {
  AlertSoundCue,
  KandelaDesktopBridge,
  TradingSettingsSchema,
} from '@kandeladesk/shared-types';

export type TradingSoundCue = 'fill' | 'sl_tp' | 'stop_out';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/** Play an unobtrusive Web Audio tone cue when explicitly enabled in Trading settings. */
export function playTradingSound(
  cue: TradingSoundCue,
  settings: TradingSettingsSchema,
): void {
  const enabled =
    cue === 'fill'
      ? Boolean(settings.sound_on_fill)
      : cue === 'sl_tp'
        ? Boolean(settings.sound_on_sl_tp)
        : Boolean(settings.sound_on_stop_out);
  if (!enabled) return;

  const rawVolume = typeof settings.sound_volume === 'number' ? settings.sound_volume : 0.6;
  const gainLevel = Math.max(0, Math.min(1, rawVolume)) * 0.12;
  if (gainLevel <= 0) return;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (cue === 'fill') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(gainLevel, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.start(now);
      osc.stop(now + 0.13);
    } else if (cue === 'sl_tp') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.07);
      gain.gain.setValueAtTime(gainLevel, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.start(now);
      osc.stop(now + 0.19);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.linearRampToValueAtTime(220, now + 0.24);
      gain.gain.setValueAtTime(gainLevel * 1.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.start(now);
      osc.stop(now + 0.29);
    }
  } catch {
    // Audio playback never blocks trading UI or tests.
  }
}

let lastAlertSoundMs = 0;
let lastDesktopNotifMs = 0;

/** Play an audible Phase 9 alert cue respecting rule + global alert sound settings. */
export function playAlertSound(
  cue: AlertSoundCue,
  settings: TradingSettingsSchema,
  ruleEnabled = true,
): void {
  if (!ruleEnabled || settings.alert_sound_enabled === false) return;
  const nowEpoch = Date.now();
  if (nowEpoch - lastAlertSoundMs < 250) return;
  lastAlertSoundMs = nowEpoch;
  const rawVolume = typeof settings.sound_volume === 'number' ? settings.sound_volume : 0.6;
  const gainLevel = Math.max(0, Math.min(1, rawVolume)) * 0.14;
  if (gainLevel <= 0) return;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (cue === 'alert_chime') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(784, now);
      osc.frequency.setValueAtTime(1046.5, now + 0.08);
      gain.gain.setValueAtTime(gainLevel, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.start(now);
      osc.stop(now + 0.25);
    } else if (cue === 'alert_urgent') {
      osc.type = 'square';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(660, now + 0.09);
      osc.frequency.setValueAtTime(880, now + 0.18);
      gain.gain.setValueAtTime(gainLevel * 0.8, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.29);
      osc.start(now);
      osc.stop(now + 0.3);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1174.66, now + 0.12);
      gain.gain.setValueAtTime(gainLevel, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.start(now);
      osc.stop(now + 0.17);
    }
  } catch {
    // Ignore audio device errors
  }
}

/** Dispatch a native Electron OS desktop notification cleanly when enabled. */
export function triggerDesktopAlertNotification(
  title: string,
  body: string,
  bridge: KandelaDesktopBridge | undefined,
  settings: TradingSettingsSchema,
  ruleDesktopEnabled = true,
): void {
  if (!ruleDesktopEnabled || settings.alert_desktop_enabled === false) return;
  const nowEpoch = Date.now();
  if (nowEpoch - lastDesktopNotifMs < 400) return;
  lastDesktopNotifMs = nowEpoch;
  if (bridge?.showNotification) {
    void Promise.resolve(bridge.showNotification(title, body)).catch(() => {});
    return;
  }
  if (
    typeof window !== 'undefined' &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    try {
      new Notification(title, { body, silent: true });
    } catch {
      // Ignore notification rejection
    }
  }
}
