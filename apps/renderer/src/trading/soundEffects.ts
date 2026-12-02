import type { TradingSettingsSchema } from '@trading-astra/shared-types';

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
