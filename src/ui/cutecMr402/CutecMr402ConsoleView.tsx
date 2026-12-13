import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CassetteState } from '../../cassette/Cassette';
import {
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  type TrackSignalActivityTuple,
} from '../../cassette/TapeActivity';
import type { ReelGeometry } from '../../cassette/TapePosition';
import { formatMeterDb, vuRatioToVuDb } from '../../dsp/metering/ChannelMeter';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import type { KernelTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import type { AudioInputDeviceInfo, EngineLiveTelemetry } from '../../engine/AudioEngine';
import { listPreampHardwareModules } from '../../machines/HardwareModuleCatalog';
import type { MachineId } from '../../machines/Machine';
import { resolveCutecMr402StateRouting } from '../../machines/cutecMr402/CutecMr402Routing';
import {
  createIdleCutecMr402Telemetry,
  formatCutecMechanicalCounter,
} from '../../machines/cutecMr402/CutecMr402System';
import type {
  CutecMr402ChannelState,
  CutecMr402ChannelStatus,
  CutecMr402InputSource,
  CutecMr402MonitorMode,
  CutecMr402SystemSessionExtension,
  CutecMr402TelemetryData,
} from '../../machines/cutecMr402/CutecMr402Types';
import type { LoopRangeState, TransportSnapshot } from '../../session/Session';
import type { TrackState } from '../../session/Track';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { vuLinearToNeedleAngle } from '../meters/VuMeter';
import { TapeTimelinePanel } from '../transport/TapeTimelinePanel';

const MR402_VU_TICKS = [
  { a: -42, label: '20', red: false },
  { a: -24, label: '10', red: false },
  { a: -8, label: '5', red: false },
  { a: 6, label: '3', red: false },
  { a: 18, label: '0', red: true },
  { a: 36, label: '+3', red: true },
].map((t) => {
  const rad = ((t.a - 90) * Math.PI) / 180;
  const cx = 60;
  const cy = 74;
  return {
    a: t.a,
    label: t.label,
    red: t.red,
    x1: cx + Math.cos(rad) * 46,
    y1: cy + Math.sin(rad) * 46,
    x2: cx + Math.cos(rad) * 52,
    y2: cy + Math.sin(rad) * 52,
    tx: cx + Math.cos(rad) * 39,
    ty: cy + Math.sin(rad) * 39,
  };
});

const HUB_TEETH = [0, 60, 120, 180, 240, 300] as const;

interface CutecVuMeterProps {
  channelNumber: 1 | 2 | 3 | 4;
  level: number;
  mode: CutecMr402ChannelStatus;
  powerOn: boolean;
}

/**
 * Vúmetro analógico individual del CUTEC MR402 (1983):
 * Escala -20..+3 VU iluminada en ámbar cálido cuando POWER está encendido.
 * Sin LED de sobrecarga/PEAK (fiel al equipo original).
 */
const CutecAnalogVuMeter: React.FC<CutecVuMeterProps> = React.memo(
  ({ channelNumber, level, mode, powerOn }) => {
    const effectiveLevel = powerOn ? level : 0;
    const angle = vuLinearToNeedleAngle(effectiveLevel);
    const vuDb = vuRatioToVuDb(effectiveLevel);
    const modeLabel = mode === 'record' ? 'REC' : mode === 'send' ? 'SEND' : 'PLAY';

    return (
      <div
        data-testid={`cutec-vu-${channelNumber}`}
        className="flex flex-col items-center select-none w-full"
      >
        <div
          style={{
            backgroundColor: 'var(--case-vu-frame)',
            borderColor: 'var(--case-border)',
          }}
          className="relative w-full h-[54px] rounded-[4px] p-[2px] border-[1.5px]"
        >
          <div
            className="relative w-full h-full rounded-[2px] overflow-hidden"
            style={{
              backgroundColor: powerOn ? '#f6d57a' : '#7b6c4a',
              backgroundImage: powerOn
                ? 'radial-gradient(circle at 50% 78%, #fff1ba 0%, #f5d072 56%, #d9a748 100%)'
                : 'radial-gradient(circle at 50% 78%, #8f7e58 0%, #6d5f41 100%)',
              border: '1px solid rgba(0, 0, 0, 0.58)',
              boxShadow: powerOn
                ? 'inset 0 1px 4px rgba(0, 0, 0, 0.32), 0 0 6px rgba(246, 213, 122, 0.28)'
                : 'inset 0 2px 5px rgba(0, 0, 0, 0.55)',
            }}
          >
            <svg viewBox="0 0 120 76" className="w-full h-full">
              <path
                d="M 18 54 A 56 56 0 0 1 78 24"
                fill="none"
                stroke="#1b150e"
                strokeWidth="2"
                strokeLinecap="round"
              />
              <path
                d="M 78 24 A 56 56 0 0 1 102 36"
                fill="none"
                stroke="#c9261b"
                strokeWidth="3"
                strokeLinecap="round"
              />

              {MR402_VU_TICKS.map((t) => (
                <g key={t.label}>
                  <line
                    x1={t.x1}
                    y1={t.y1}
                    x2={t.x2}
                    y2={t.y2}
                    stroke={t.red ? '#c9261b' : '#1b150e'}
                    strokeWidth={t.red ? '1.6' : '1.2'}
                  />
                  <text
                    x={t.tx}
                    y={t.ty}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fontSize="7"
                    fontWeight="700"
                    fontFamily="JetBrains Mono, monospace"
                    fill={t.red ? '#c9261b' : '#1b150e'}
                  >
                    {t.label}
                  </text>
                </g>
              ))}

              <text
                x="60"
                y="53"
                textAnchor="middle"
                fontSize="9.5"
                fontWeight="700"
                fontFamily="Chakra Petch, sans-serif"
                fill="#1b150e"
                opacity="0.88"
              >
                VU
              </text>

              <text
                x="11"
                y="67"
                textAnchor="start"
                fontSize="7.5"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill="#1b150e"
                opacity="0.78"
              >
                {modeLabel}
              </text>

              <text
                x="109"
                y="67"
                textAnchor="end"
                fontSize="7.5"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill="#1b150e"
                opacity="0.78"
              >
                CH{channelNumber}
              </text>

              <g
                transform={`rotate(${angle.toFixed(2)}, 60, 74)`}
                style={{ transition: 'transform 55ms linear' }}
              >
                <line
                  x1="60"
                  y1="74"
                  x2="60"
                  y2="16"
                  stroke="#1b150e"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                />
              </g>

              <circle
                cx="60"
                cy="74"
                r="8.5"
                fill="#272420"
                stroke="#181512"
                strokeWidth="1"
              />
              <circle cx="60" cy="74" r="3.5" fill="#d9b25e" />
            </svg>
          </div>
        </div>
        <span
          className="mt-0.5 text-[7px] font-mono tabular-nums font-semibold"
          style={{ color: '#262e26' }}
        >
          {powerOn ? `${formatMeterDb(vuDb)} VU` : 'OFF'}
        </span>
      </div>
    );
  }
);

export interface CutecMr402ConsoleViewProps {
  extension: CutecMr402SystemSessionExtension;
  cassette: CassetteState;
  transport: TransportSnapshot;
  reelGeometry: ReelGeometry;
  telemetry: KernelTelemetrySnapshot;
  tracks: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  audioInputDevices: readonly AudioInputDeviceInfo[];
  availablePhysicalInputs: number;
  micConnected: boolean;
  connectedDeviceSummary: string | null;
  inputSignalLevels: readonly number[];
  recordingError: string | null;
  channelFxCounts?: readonly number[];
  hasCustomPreOrEq?: boolean;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  onUpdateExtension: (
    updater: (prev: CutecMr402SystemSessionExtension) => CutecMr402SystemSessionExtension
  ) => void;
  onChannelAudioInputChange: (
    channelIndex: number,
    deviceId: string,
    inputChannel: 1 | 2 | 3 | 4 | 5 | 6
  ) => void;
  onDetectAudioDevices: () => void;
  onTriggerSynthNote: (freq: number) => void;
  onImportTrackFile: (trackIndex: 0 | 1 | 2 | 3, file: File) => void;
  onFocusChannelFx?: (channelIndex: number) => void;
  onRestoreFactoryPreEq?: () => void;
  onPressRecordOnly: () => void;
  onPressPlayAndRecord: () => void;
  onToggleRemotePunch: () => void;
  onEjectCassette: () => void;
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRewind: () => void;
  onFastForward: () => void;
  onResetCounter: () => void;
  onSetPitch: (pitchFraction: number) => void;
  onSetMasterFader: (level: number) => void;
  onSetPhonesLevel: (level: number) => void;
  onSeekMeters: (meters: number) => void;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
  onToggleLoop?: () => void;
  onOpenCassetteDialog: () => void;
  onAutomationTouch?: (target: string, touched: boolean) => void;
}

export const CutecMr402ConsoleView: React.FC<CutecMr402ConsoleViewProps> = ({
  extension,
  cassette,
  transport,
  reelGeometry,
  telemetry,
  tracks,
  signalActivity = EMPTY_TRACK_SIGNAL_ACTIVITY,
  loop = { enabled: false, inMeters: null, outMeters: null },
  loopError = null,
  audioInputDevices,
  availablePhysicalInputs,
  micConnected,
  connectedDeviceSummary,
  inputSignalLevels,
  recordingError,
  channelFxCounts = [0, 0, 0, 0],
  hasCustomPreOrEq = false,
  subscribeLiveTelemetry,
  onUpdateExtension,
  onChannelAudioInputChange,
  onDetectAudioDevices,
  onTriggerSynthNote,
  onImportTrackFile,
  onFocusChannelFx,
  onRestoreFactoryPreEq,
  onPressRecordOnly,
  onPressPlayAndRecord,
  onToggleRemotePunch,
  onEjectCassette,
  onPlay,
  onStop,
  onPause,
  onRewind,
  onFastForward,
  onResetCounter,
  onSetPitch,
  onSetMasterFader,
  onSetPhonesLevel,
  onSeekMeters,
  onSetLoopIn,
  onSetLoopOut,
  onClearLoop,
  onToggleLoop,
  onOpenCassetteDialog,
  onAutomationTouch,
}) => {
  const leftSpoolRef = useRef<SVGGElement>(null);
  const rightSpoolRef = useRef<SVGGElement>(null);
  const angleLRef = useRef(0);
  const angleRRef = useRef(0);

  const [liveTransport, setLiveTransport] = useState<TransportSnapshot>(transport);
  const [liveReel, setLiveReel] = useState<ReelGeometry>(reelGeometry);
  const [liveCutec, setLiveCutec] = useState<CutecMr402TelemetryData>(
    () => telemetry.cutecTelemetry ?? createIdleCutecMr402Telemetry()
  );

  useEffect(() => {
    setLiveTransport(transport);
  }, [transport]);

  useEffect(() => {
    setLiveReel(reelGeometry);
  }, [reelGeometry]);

  useEffect(() => {
    if (telemetry.cutecTelemetry) {
      setLiveCutec(telemetry.cutecTelemetry);
    }
  }, [telemetry.cutecTelemetry]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      setLiveTransport(live.transport);
      setLiveReel(live.reelGeometry);
      const ct = live.telemetry.cutecTelemetry;
      if (ct) {
        setLiveCutec({
          ...ct,
          vuLevels: [...ct.vuLevels] as [number, number, number, number],
          vuModes: [...ct.vuModes] as [
            CutecMr402ChannelStatus,
            CutecMr402ChannelStatus,
            CutecMr402ChannelStatus,
            CutecMr402ChannelStatus,
          ],
          lineOutLevels: [...ct.lineOutLevels] as [number, number, number, number],
          mixdownOutLevels: [...ct.mixdownOutLevels] as [number, number],
          phonesOutLevels: [...ct.phonesOutLevels] as [number, number],
        });
      }
    });
  }, [subscribeLiveTelemetry]);

  const velL = liveReel.supplyAngularVelocityRadPerSec;
  const velR = liveReel.takeUpAngularVelocityRadPerSec;
  const isSpinning = extension.powerOn && extension.cassetteInserted && (Math.abs(velL) > 1e-4 || Math.abs(velR) > 1e-4);
  const velRef = useRef({ velL, velR });
  velRef.current.velL = velL;
  velRef.current.velR = velR;

  useEffect(() => {
    if (!isSpinning) return;
    let rafId = 0;
    let lastTs = performance.now();
    const radToDeg = 180 / Math.PI;
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const { velL: vL, velR: vR } = velRef.current;
      angleLRef.current = (angleLRef.current - vL * dt * radToDeg) % 360;
      angleRRef.current = (angleRRef.current - vR * dt * radToDeg) % 360;
      if (leftSpoolRef.current) {
        leftSpoolRef.current.setAttribute(
          'transform',
          `rotate(${angleLRef.current.toFixed(1)} 72 60)`
        );
      }
      if (rightSpoolRef.current) {
        rightSpoolRef.current.setAttribute(
          'transform',
          `rotate(${angleRRef.current.toFixed(1)} 208 60)`
        );
      }
      if (Math.abs(vL) > 1e-4 || Math.abs(vR) > 1e-4) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isSpinning]);

  const preampModules = useMemo(() => listPreampHardwareModules(), []);
  const routingCheck = useMemo(
    () => resolveCutecMr402StateRouting(extension),
    [extension]
  );

  const physicalInputOptions = useMemo(() => {
    const realDevices = audioInputDevices.filter((d) => !d.isVirtual);
    const items: Array<{
      label: string;
      deviceId: string;
      inputChannel: 1 | 2 | 3 | 4 | 5 | 6;
    }> = [];
    for (const dev of realDevices) {
      const chCount = Math.max(1, Math.min(6, dev.channelCount || availablePhysicalInputs || 2));
      for (let c = 1; c <= chCount; c++) {
        items.push({
          label: `${dev.label} · In ${c}`,
          deviceId: dev.deviceId,
          inputChannel: c as 1 | 2 | 3 | 4 | 5 | 6,
        });
      }
    }
    return items;
  }, [audioInputDevices, availablePhysicalInputs]);

  const updateChannelExt = (
    idx: 0 | 1 | 2 | 3,
    patch: Partial<CutecMr402ChannelState>
  ) => {
    onUpdateExtension((prev) => {
      const nextChannels = prev.channels.map((ch, i) =>
        i === idx ? { ...ch, ...patch } : ch
      ) as CutecMr402SystemSessionExtension['channels'];
      return { ...prev, channels: nextChannels };
    });
  };

  const handleTrackFileInput =
    (trackIndex: 0 | 1 | 2 | 3) => (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) onImportTrackFile(trackIndex, file);
    };

  const mapPackR = (rMeters: number) =>
    18 + Math.max(0, Math.min(1, (rMeters - 0.011) / 0.014)) * 18;
  const supplyPackPx = mapPackR(liveReel.supplyRadiusMeters);
  const takeUpPackPx = mapPackR(liveReel.takeUpRadiusMeters);
  const activeProfile = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];

  const counterText =
    liveCutec.mechanicalCounterDigits ||
    formatCutecMechanicalCounter(liveTransport.positionMeters, liveTransport.zeroReferenceMeters);

  const isRecActive =
    extension.powerOn &&
    (liveTransport.state === 'RECORD' ||
      (liveTransport.state === 'PLAY' && extension.remotePunchActive));
  const isPlayActive =
    extension.powerOn && (liveTransport.state === 'PLAY' || isRecActive);
  const isPauseActive =
    extension.powerOn &&
    (liveTransport.state === 'PAUSE' || liveTransport.state === 'RECORD_PAUSE');
  const isRewActive = extension.powerOn && liveTransport.state === 'REWIND';
  const isFfActive = extension.powerOn && liveTransport.state === 'FAST_FORWARD';
  const isStopActive = !extension.powerOn || liveTransport.state === 'STOP';

  const bounceRoutingActive =
    extension.channels.some((c) => c.status === 'send') &&
    extension.channels.some((c) => c.status === 'record');

  return (
    <div
      data-testid="cutec-mr402-console-view"
      className="flex-1 flex flex-col min-w-0 machine-faceplate text-[var(--case-face-ink)]"
    >
      {/* Top Brushed Metallic Nameplate */}
      <div
        style={{
          backgroundColor: 'var(--case-faceplate-header)',
          borderBottomColor: 'var(--case-accent)',
        }}
        className="px-3 py-1.5 border-b-[2px] flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            style={{ color: '#f4efe4' }}
            className="font-display font-extrabold tracking-[0.14em] text-[14px] leading-none whitespace-nowrap"
          >
            CUTEC MR402
          </span>
          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[10px] font-mono truncate"
          >
            1983 · 4-Track Cassette Multitrack · 3¾ ips (9,525 cm/s) · Type II CrO₂ (70 µs) · Sin NR / Sin EQ
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasCustomPreOrEq && onRestoreFactoryPreEq && (
            <button
              type="button"
              onClick={onRestoreFactoryPreEq}
              className="case-drawn-btn px-2 py-0.5 text-[9px] font-mono font-bold cursor-pointer whitespace-nowrap"
            >
              PRE fábrica
            </button>
          )}
          <span
            style={{ color: connectedDeviceSummary ? 'var(--case-ok)' : 'var(--case-ink-muted)' }}
            className="text-[9.5px] font-mono whitespace-nowrap"
          >
            {connectedDeviceSummary ? `Placa: ${connectedDeviceSummary}` : 'MIC −60 dBV / LINE −20 dBV'}
          </span>
        </div>
      </div>

      {/* Mechanical Interlock Flash / Recording Alert */}
      {(liveCutec.recordInterlockFlash || recordingError) && (
        <div
          role="alert"
          data-testid="cutec-interlock-alert"
          style={{
            backgroundColor: 'rgba(217, 56, 41, 0.20)',
            borderColor: 'var(--case-danger)',
            color: '#ffe8e5',
          }}
          className="mx-2.5 mt-2 px-3 py-1.5 rounded-[3px] border text-[10.5px] font-mono flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            {recordingError ??
              'Enclavamiento mecánico MR402: pulsá PLAY + REC simultáneamente para iniciar la grabación (o REMOTE FOOTSWITCH durante PLAY).'}
          </span>
        </div>
      )}

      {/* Main Console Architecture: 4 Pale-Green Channels + Center Violet Master/Monitor + Right Transport/Deck */}
      <div className="p-2.5 grid grid-cols-1 xl:grid-cols-[1.52fr_0.54fr_0.94fr] gap-2.5 flex-1">
        {/* LEFT SECTION: 4 Pale-Green Channel Strips */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {extension.channels.map((ch, idx) => {
            const cIdx = idx as 0 | 1 | 2 | 3;
            const tr = tracks[idx];
            const hasTapeAudio = Boolean(tr && tr.recordings.length > 0);
            const selectedDeviceValue = `${ch.audioInputDeviceId ?? 'default'}::${
              ch.audioInputChannel ?? ch.channelNumber
            }`;
            const vuLevel = liveCutec.vuLevels[idx] ?? 0;
            const vuMode = liveCutec.vuModes[idx] ?? ch.status;
            const preId = ch.preampModelId ?? 'cutec-mr402';

            return (
              <div
                key={ch.channelNumber}
                data-testid={`cutec-channel-${ch.channelNumber}`}
                className="cutec-green-strip rounded-[4px] p-2 flex flex-col justify-between gap-1.5"
              >
                {/* Channel Header & Individual VU Meter (No Overload LED) */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-1 border-b border-black/20 pb-1">
                    <span className="font-display font-extrabold text-[11px] tracking-wider text-[#171c17]">
                      CH {ch.channelNumber}
                    </span>
                    <div className="flex items-center gap-1">
                      <span className="text-[8.5px] font-mono font-bold text-[#253025] whitespace-nowrap">
                        {ch.status === 'record'
                          ? isRecActive
                            ? 'GRAB'
                            : 'ARM'
                          : ch.status === 'send'
                          ? 'SEND'
                          : hasTapeAudio
                          ? 'CINTA'
                          : 'PLAY'}
                      </span>
                      <button
                        type="button"
                        onClick={() => onFocusChannelFx?.(idx)}
                        title={`Abrir patchbay externo C.A.S.E. para Canal ${ch.channelNumber}`}
                        className="px-1.5 py-0 rounded-[2px] border border-black/35 bg-black/15 hover:bg-black/25 text-[8px] font-mono font-bold text-[#171c17] cursor-pointer"
                      >
                        FX{(channelFxCounts[idx] ?? 0) > 0 ? `(${channelFxCounts[idx]})` : ''}
                      </button>
                    </div>
                  </div>

                  <CutecAnalogVuMeter
                    channelNumber={ch.channelNumber}
                    level={vuLevel}
                    mode={vuMode}
                    powerOn={extension.powerOn}
                  />
                </div>

                {/* Front 1/4" MIC (-60 dBV) vs Rear RCA LINE (-20 dBV) Switch */}
                <div className="flex flex-col gap-1">
                  <div
                    role="group"
                    aria-label={`Entrada física Canal ${ch.channelNumber}`}
                    className="grid grid-cols-2 gap-0.5 p-0.5 rounded-[3px] bg-[#1e241e]"
                  >
                    {(['mic', 'line'] as const satisfies readonly CutecMr402InputSource[]).map(
                      (src) => {
                        const active = ch.inputSource === src;
                        return (
                          <button
                            key={src}
                            type="button"
                            data-testid={`cutec-ch-${ch.channelNumber}-input-${src}`}
                            aria-pressed={active}
                            onClick={() => updateChannelExt(cIdx, { inputSource: src })}
                            style={
                              active
                                ? {
                                    backgroundColor: '#e57925',
                                    color: '#190a02',
                                  }
                                : { color: '#cbd4cb' }
                            }
                            className="py-0.5 text-[8.5px] font-mono font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
                            title={
                              src === 'mic'
                                ? 'Jack frontal ¼" MIC (−60 dBV)'
                                : 'RCA posterior LINE IN (−20 dBV)'
                            }
                          >
                            {src === 'mic' ? 'MIC ¼"' : 'LINE RCA'}
                          </button>
                        );
                      }
                    )}
                  </div>

                  {/* Audio Input Device Routing + Test Synth / Placa + PRE swap */}
                  <div className="flex items-center gap-1">
                    <select
                      aria-label={`Fuente física Canal ${ch.channelNumber}`}
                      value={selectedDeviceValue}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === 'test-synth') {
                          onChannelAudioInputChange(idx, 'test-synth', 1);
                          return;
                        }
                        const [devId, chStr] = raw.split('::');
                        onChannelAudioInputChange(
                          idx,
                          devId || 'default',
                          (Number(chStr) || ch.channelNumber) as 1 | 2 | 3 | 4 | 5 | 6
                        );
                      }}
                      className="flex-1 min-w-0 px-1 py-0.5 text-[8px] font-mono rounded-[2px] border border-black/40 bg-[#252c25] text-[#f0f3ef] truncate cursor-pointer"
                    >
                      <option value={`default::${ch.channelNumber}`}>
                        In {ch.channelNumber} ({micConnected ? 'Placa' : 'Predet.'})
                      </option>
                      {physicalInputOptions.map((opt) => (
                        <option
                          key={`${opt.deviceId}::${opt.inputChannel}`}
                          value={`${opt.deviceId}::${opt.inputChannel}`}
                        >
                          {opt.label}
                        </option>
                      ))}
                      <option value="test-synth">Sinte Prueba</option>
                    </select>
                    {ch.audioInputDeviceId === 'test-synth' ? (
                      <button
                        type="button"
                        onClick={() => onTriggerSynthNote(220 * Math.pow(1.12246, idx * 2))}
                        className="px-1.5 py-0.5 rounded-[2px] bg-[#e57925] text-[#190a02] border border-black/45 text-[8px] font-mono font-bold cursor-pointer shrink-0"
                        title="Disparar nota de prueba"
                      >
                        Nota
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onDetectAudioDevices}
                        className="px-1.5 py-0.5 rounded-[2px] bg-[#252c25] text-[#f0f3ef] border border-black/40 text-[8px] font-mono cursor-pointer shrink-0"
                        title="Detectar o conectar interfaz de audio"
                      >
                        Placa
                      </button>
                    )}
                  </div>

                  {/* Optional PRE Module Selector + Track File Import */}
                  <div className="grid grid-cols-[1fr_auto] gap-1 items-center">
                    <select
                      aria-label={`Módulo PRE Canal ${ch.channelNumber}`}
                      value={preId}
                      onChange={(e) =>
                        updateChannelExt(cIdx, { preampModelId: e.target.value as MachineId })
                      }
                      title="Módulo PRE C.A.S.E. (fábrica: CUTEC MR402 sin control TRIM)"
                      className="min-w-0 px-1 py-0.5 text-[7.5px] font-mono rounded-[2px] border border-black/35 bg-[#252c25] text-[#e2e8e2] truncate cursor-pointer"
                    >
                      {preampModules.map((mod) => (
                        <option key={mod.modelId} value={mod.modelId}>
                          PRE: {mod.shortName}
                        </option>
                      ))}
                    </select>
                    <label
                      className="px-1.5 py-0.5 rounded-[2px] bg-[#252c25] hover:bg-[#313a31] text-[#f0f3ef] border border-black/40 text-[7.5px] font-mono cursor-pointer whitespace-nowrap"
                      title={`Importar WAV/MP3 directo en Pista ${ch.channelNumber}`}
                    >
                      Imp P{ch.channelNumber}
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={handleTrackFileInput(cIdx)}
                      />
                    </label>
                  </div>
                </div>

                {/* Exclusive 3-Way Channel Mode Selector: RECORD / PLAY / SEND */}
                <div
                  role="group"
                  aria-label={`Estado Canal ${ch.channelNumber}`}
                  className="grid grid-cols-3 gap-0.5 p-0.5 rounded-[3px] bg-[#1b201b]"
                >
                  {(['record', 'play', 'send'] as const satisfies readonly CutecMr402ChannelStatus[]).map(
                    (st) => {
                      const active = ch.status === st;
                      const label = st === 'record' ? 'REC' : st === 'play' ? 'PLAY' : 'SEND';
                      const activeColors =
                        st === 'record'
                          ? { backgroundColor: '#d93829', color: '#fff7f5' }
                          : st === 'send'
                          ? { backgroundColor: '#e57925', color: '#1a0b02' }
                          : { backgroundColor: '#3ea457', color: '#071b0c' };
                      return (
                        <button
                          key={st}
                          type="button"
                          data-testid={`cutec-ch-${ch.channelNumber}-status-${st}`}
                          aria-pressed={active}
                          onClick={() => updateChannelExt(cIdx, { status: st })}
                          style={active ? activeColors : { color: '#c4cec4' }}
                          className="py-1 text-[8.5px] font-mono font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
                          title={
                            st === 'record'
                              ? 'Grabar entrada y/o bus SEND hacia esta pista'
                              : st === 'play'
                              ? 'Reproducir pista desde cinta hacia Mixdown / Monitor'
                              : 'Enviar pista reproducida al bus SEND (bounce con compensación HF)'
                          }
                        >
                          {label}
                        </button>
                      );
                    }
                  )}
                </div>

                {/* Rotary PAN (Orange) & OUTPUT LEVEL (Beige/Ivory) */}
                <div className="grid grid-cols-2 gap-1 items-center justify-items-center py-0.5 border-y border-black/15">
                  <RotaryKnob
                    label="PAN"
                    value={ch.pan}
                    min={-1}
                    max={1}
                    defaultValue={0}
                    step={0.05}
                    capColor="amber"
                    size="xs"
                    centerDetent
                    formatValue={(v) =>
                      Math.abs(v) < 0.04
                        ? 'C'
                        : v < 0
                        ? `L${Math.round(Math.abs(v) * 10)}`
                        : `R${Math.round(v * 10)}`
                    }
                    onChange={(val) => updateChannelExt(cIdx, { pan: val })}
                    onTouchChange={(touched) =>
                      onAutomationTouch?.(`ch:${ch.channelNumber}:pan`, touched)
                    }
                  />

                  <RotaryKnob
                    label="OUT LVL"
                    value={ch.outputLevel}
                    min={0}
                    max={1}
                    defaultValue={0.75}
                    step={0.01}
                    capColor="ivory"
                    size="xs"
                    formatValue={(v) => `${(v * 10).toFixed(1)}`}
                    onChange={(val) => updateChannelExt(cIdx, { outputLevel: val })}
                    onTouchChange={(touched) =>
                      onAutomationTouch?.(`ch:${ch.channelNumber}:tapeCueGain`, touched)
                    }
                  />
                </div>

                {/* 45 mm Vertical RECORD LEVEL Fader (0–10) */}
                <div className="flex flex-col items-center pt-0.5">
                  <LinearFader
                    label="RECORD LEVEL"
                    value={ch.recordLevel}
                    defaultValue={0.7}
                    compact
                    onChange={(val) => updateChannelExt(cIdx, { recordLevel: val })}
                    onTouchChange={(touched) =>
                      onAutomationTouch?.(`ch:${ch.channelNumber}:fader`, touched)
                    }
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* CENTER SECTION: Signature Violet MONITOR / MIXDOWN / MASTER Panel */}
        <div
          data-testid="cutec-violet-master-section"
          className="cutec-violet-panel rounded-[4px] p-2.5 flex flex-col justify-between gap-2"
        >
          <div className="flex items-center justify-between border-b border-white/20 pb-1">
            <span className="font-display font-extrabold text-[11px] tracking-[0.1em] text-[#f6f2fa]">
              MONITOR &amp; MIXDOWN
            </span>
            <span className="text-[8px] font-mono text-[#ddd4eb]">
              −20 dBV
            </span>
          </div>

          {/* MONITOR (Mono Track Sum) vs MIXDOWN (Stereo) Switch */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[8.5px] font-mono font-bold text-[#e6def2]">
              SELECCIÓN AURICULARES
            </span>
            <div
              role="group"
              aria-label="Modo de monitorización CUTEC MR402"
              className="grid grid-cols-2 gap-1 p-0.5 rounded-[3px] bg-[#1b1424]"
            >
              {(['monitor', 'mixdown'] as const satisfies readonly CutecMr402MonitorMode[]).map(
                (m) => {
                  const active = extension.monitorMode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      data-testid={`cutec-monitor-mode-${m}`}
                      aria-pressed={active}
                      onClick={() =>
                        onUpdateExtension((prev) => ({ ...prev, monitorMode: m }))
                      }
                      style={
                        active
                          ? { backgroundColor: '#e57925', color: '#1a0b02' }
                          : { color: '#d8cef0' }
                      }
                      className="py-1 text-[8.5px] font-mono font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
                    >
                      {m === 'monitor' ? 'MONITOR (MONO)' : 'MIXDOWN (ST)'}
                    </button>
                  );
                }
              )}
            </div>

            {/* 4 Individual Latching TRACK 1..4 Monitor Bus Buttons */}
            <div className="grid grid-cols-2 gap-1">
              {([0, 1, 2, 3] as const).map((tIdx) => {
                const enabled = extension.monitorTracks[tIdx];
                return (
                  <button
                    key={tIdx}
                    type="button"
                    data-testid={`cutec-monitor-track-${tIdx + 1}`}
                    aria-pressed={enabled}
                    onClick={() =>
                      onUpdateExtension((prev) => {
                        const nextTracks = [...prev.monitorTracks] as [
                          boolean,
                          boolean,
                          boolean,
                          boolean,
                        ];
                        nextTracks[tIdx] = !nextTracks[tIdx];
                        return { ...prev, monitorTracks: nextTracks };
                      })
                    }
                    style={
                      enabled
                        ? {
                            backgroundColor:
                              extension.monitorMode === 'monitor' ? '#3ea457' : '#7b639c',
                            color: '#ffffff',
                            borderColor: '#1d1527',
                          }
                        : {
                            backgroundColor: '#292036',
                            color: '#bfb5d1',
                            borderColor: '#1d1527',
                          }
                    }
                    className="py-1 px-1.5 rounded-[2px] border text-[8.5px] font-mono font-bold cursor-pointer whitespace-nowrap"
                    title={`Incluir Pista ${tIdx + 1} en la escucha mono MONITOR`}
                  >
                    TRACK {tIdx + 1}
                  </button>
                );
              })}
            </div>
          </div>

          {/* PHONES Rotary Level (8 Ohms) */}
          <div className="flex flex-col items-center py-1 border-y border-white/15">
            <RotaryKnob
              label="PHONES (8 Ω)"
              value={extension.phonesLevel}
              min={0}
              max={1}
              defaultValue={0.7}
              step={0.01}
              capColor="silver"
              size="sm"
              darkPanel
              formatValue={(v) => `${Math.round(v * 100)}%`}
              onChange={onSetPhonesLevel}
              onTouchChange={(touched) => onAutomationTouch?.('master:phonesLevel', touched)}
            />
          </div>

          {/* Stereo Ganged MASTER Fader (MIXDOWN OUT) */}
          <div className="flex flex-col items-center">
            <LinearFader
              label="MASTER"
              value={extension.masterFader}
              defaultValue={0.75}
              variant="master"
              compact
              onChange={onSetMasterFader}
              onTouchChange={(touched) => onAutomationTouch?.('master:fader', touched)}
            />
          </div>

          {/* Bounce HF Compensation Passive Readout */}
          {(bounceRoutingActive || liveCutec.bounceHfCompensationActive) && (
            <div
              data-testid="cutec-bounce-hf-indicator"
              style={{
                backgroundColor: liveCutec.bounceHfCompensationActive
                  ? 'rgba(229, 121, 37, 0.25)'
                  : 'rgba(25, 20, 32, 0.55)',
                borderColor: liveCutec.bounceHfCompensationActive ? '#e57925' : '#3d2f52',
                color: '#f8f4fc',
              }}
              className="rounded-[3px] border px-2 py-1 text-[8px] font-mono leading-tight text-center"
            >
              Bounce SEND → REC: comp. agudos automática activa
            </div>
          )}
        </div>

        {/* RIGHT SECTION: Power, Memory Stop, Mechanical Counter, Pitch ±10%, Cassette Bay, Transport & Remote Pedal */}
        <div className="cutec-deck-plate rounded-[4px] p-2.5 flex flex-col justify-between gap-2">
          {/* Top Deck Row: POWER Rocker + MEMORY STOP + 3-Digit Mechanical Counter + RESET */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="cutec-power-switch"
                aria-pressed={extension.powerOn}
                onClick={() =>
                  onUpdateExtension((prev) => ({
                    ...prev,
                    powerOn: !prev.powerOn,
                    remotePunchActive: !prev.powerOn ? prev.remotePunchActive : false,
                  }))
                }
                style={
                  extension.powerOn
                    ? {
                        backgroundColor: '#3ea457',
                        color: '#071b0c',
                        borderColor: '#15291a',
                      }
                    : {
                        backgroundColor: '#2a2723',
                        color: '#c6bfb3',
                        borderColor: '#171512',
                      }
                }
                className="px-2 py-1 rounded-[2px] border text-[9px] font-mono font-bold cursor-pointer whitespace-nowrap"
              >
                POWER: {extension.powerOn ? 'ON' : 'OFF'}
              </button>

              <button
                type="button"
                data-testid="cutec-memory-stop-btn"
                aria-pressed={extension.memoryStopEnabled}
                onClick={() =>
                  onUpdateExtension((prev) => ({
                    ...prev,
                    memoryStopEnabled: !prev.memoryStopEnabled,
                  }))
                }
                style={
                  extension.memoryStopEnabled
                    ? {
                        backgroundColor: '#e57925',
                        color: '#1a0b02',
                        borderColor: '#2a1808',
                      }
                    : undefined
                }
                className={`${
                  extension.memoryStopEnabled ? 'border rounded-[2px]' : 'case-drawn-btn'
                } px-2 py-1 text-[9px] font-mono font-bold cursor-pointer whitespace-nowrap`}
                title="Detener FF/REW automáticamente al cruzar 000"
              >
                MEM STOP{liveCutec.memoryStopTriggered ? ' (000)' : ''}
              </button>
            </div>

            <div className="flex items-center gap-1">
              <div
                data-testid="cutec-tape-counter"
                style={{ backgroundColor: '#0e0d0c', borderColor: '#282420' }}
                className="px-2 py-1 rounded-[2px] border font-mono text-[13px] font-bold tracking-[0.18em] tabular-nums text-[#f4efe4]"
              >
                {counterText}
              </div>
              <button
                type="button"
                data-testid="cutec-counter-reset-btn"
                onClick={onResetCounter}
                className="case-drawn-btn px-1.5 py-1 text-[8.5px] font-mono cursor-pointer whitespace-nowrap"
                title="Poner contador mecánico en 000"
              >
                RESET
              </button>
            </div>
          </div>

          {/* Cassette Bay Window + EJECT + Formulation Picker Trigger */}
          <div
            data-testid="cutec-cassette-bay"
            style={{
              backgroundColor: '#191715',
              borderColor: '#2c2824',
            }}
            className="rounded-[4px] border p-2 flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[9px] font-mono text-[#dad3c6] truncate">
                {extension.cassetteInserted
                  ? `${activeProfile.shortName} · ${cassette.lengthCode} · Type II (70 µs) · Sin NR`
                  : 'COMPUERTA ABIERTA (Sin cassette)'}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={onOpenCassetteDialog}
                  className="case-drawn-btn px-1.5 py-0.5 text-[8.5px] font-mono cursor-pointer whitespace-nowrap"
                >
                  Cassettes
                </button>
                <button
                  type="button"
                  data-testid="cutec-eject-btn"
                  aria-pressed={!extension.cassetteInserted}
                  onClick={onEjectCassette}
                  style={
                    !extension.cassetteInserted
                      ? { backgroundColor: '#e57925', color: '#1a0b02' }
                      : undefined
                  }
                  className={`${
                    !extension.cassetteInserted ? 'border border-black/50 rounded-[2px]' : 'case-drawn-btn'
                  } px-2 py-0.5 text-[8.5px] font-mono font-bold cursor-pointer whitespace-nowrap`}
                >
                  {extension.cassetteInserted ? 'EJECT' : 'INSERTAR'}
                </button>
              </div>
            </div>

            {extension.cassetteInserted ? (
              <svg
                viewBox="0 0 280 112"
                className="w-full h-[104px] block rounded-[2px]"
                aria-label="Ventana de cassette CUTEC MR402"
              >
                <rect
                  x="12"
                  y="6"
                  width="256"
                  height="100"
                  rx="5"
                  fill="#141311"
                  stroke="#3a352f"
                  strokeWidth="1.2"
                />
                <rect x="34" y="14" width="212" height="22" rx="2" fill="#eee5d2" />
                <text
                  x="42"
                  y="28"
                  fill="#191613"
                  fontSize="8.5"
                  fontFamily="monospace"
                  fontWeight="bold"
                >
                  {cassette.shellState.label.slice(0, 22)} · {cassette.lengthCode} · CrO₂
                </text>
                <rect
                  x="34"
                  y="40"
                  width="212"
                  height="46"
                  rx="4"
                  fill="#0b0a09"
                  stroke="#2e2a25"
                  strokeWidth="1"
                />

                <circle
                  cx="72"
                  cy="60"
                  r={supplyPackPx}
                  fill="#241b14"
                  stroke="#413226"
                  strokeWidth="1"
                />
                <g ref={leftSpoolRef}>
                  <circle cx="72" cy="60" r="13.5" fill="#e2d9c8" stroke="#181512" strokeWidth="1.5" />
                  <circle cx="72" cy="60" r="6.8" fill="#181512" />
                  {HUB_TEETH.map((deg) => (
                    <rect
                      key={deg}
                      x="70.7"
                      y="48"
                      width="2.6"
                      height="5"
                      fill="#181512"
                      transform={`rotate(${deg} 72 60)`}
                    />
                  ))}
                </g>

                <circle
                  cx="208"
                  cy="60"
                  r={takeUpPackPx}
                  fill="#241b14"
                  stroke="#413226"
                  strokeWidth="1"
                />
                <g ref={rightSpoolRef}>
                  <circle cx="208" cy="60" r="13.5" fill="#e2d9c8" stroke="#181512" strokeWidth="1.5" />
                  <circle cx="208" cy="60" r="6.8" fill="#181512" />
                  {HUB_TEETH.map((deg) => (
                    <rect
                      key={deg}
                      x="206.7"
                      y="48"
                      width="2.6"
                      height="5"
                      fill="#181512"
                      transform={`rotate(${deg} 208 60)`}
                    />
                  ))}
                </g>

                <text
                  x="140"
                  y="99"
                  textAnchor="middle"
                  fill="#cfc7b8"
                  fontSize="7"
                  fontFamily="monospace"
                >
                  3¾ ips (9,525 cm/s) · 2 Cabezales (Borrado + R/P) · Sin NR
                </text>
              </svg>
            ) : (
              <div className="h-[104px] rounded-[2px] border border-dashed border-[#4a433b] bg-[#12100e] flex items-center justify-center text-[10px] font-mono text-[#c6bfb3]">
                Compartimento abierto · Hacé clic en INSERTAR para montar el cassette
              </div>
            )}
          </div>

          {/* Orange Rotary PITCH ±10% + REMOTE FOOTSWITCH Pedal */}
          <div
            style={{ backgroundColor: '#272420', borderColor: '#1b1815' }}
            className="rounded-[4px] border p-2 grid grid-cols-[auto_1fr] items-center gap-3"
          >
            <RotaryKnob
              label="PITCH ±10%"
              value={liveTransport.pitchFraction * 100}
              min={-10}
              max={10}
              defaultValue={0}
              step={0.5}
              capColor="amber"
              size="sm"
              centerDetent
              darkPanel
              formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`}
              onChange={(pct) => onSetPitch(pct / 100)}
            />

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[8.5px] font-mono">
                <span className="text-[#dad3c6]">
                  Velocidad: {(3.75 * (1 + liveTransport.pitchFraction)).toFixed(2)} ips
                </span>
                <button
                  type="button"
                  onClick={() => onSetPitch(0)}
                  className="case-drawn-btn px-1.5 py-0 text-[8px] cursor-pointer whitespace-nowrap"
                >
                  Centro 0%
                </button>
              </div>

              <button
                type="button"
                data-testid="cutec-remote-footswitch"
                aria-pressed={extension.remotePunchActive}
                onClick={onToggleRemotePunch}
                style={
                  extension.remotePunchActive
                    ? {
                        backgroundColor: '#d93829',
                        color: '#fff7f5',
                        borderColor: '#45120d',
                      }
                    : {
                        backgroundColor: '#36322d',
                        color: '#f4efe4',
                        borderColor: '#191714',
                      }
                }
                className="w-full py-1.5 px-2 rounded-[3px] border text-[9px] font-mono font-bold cursor-pointer whitespace-nowrap"
                title="Pedal REMOTE Punch-In/Out (activo únicamente durante PLAY con al menos 1 pista en RECORD)"
              >
                REMOTE FOOTSWITCH: {extension.remotePunchActive ? 'PUNCH IN ACTIVO' : 'PUNCH IN/OUT'}
              </button>
            </div>
          </div>

          {/* Transport Keys with Mechanical PLAY + REC Interlock */}
          <div className="flex flex-col gap-1.5">
            <div className="grid grid-cols-7 gap-1">
              <button
                type="button"
                data-testid="cutec-transport-rec-only-btn"
                aria-pressed={isRecActive}
                onClick={onPressRecordOnly}
                className={`cutec-transport-key py-2 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer ${
                  isRecActive ? 'cutec-transport-key-pressed' : ''
                }`}
                title="Tecla REC (requiere pulsación simultánea con PLAY: usá PLAY+REC)"
              >
                <span
                  style={{
                    backgroundColor: isRecActive
                      ? '#ef3324'
                      : liveCutec.recordInterlockFlash
                      ? '#ff6a55'
                      : '#451a16',
                    boxShadow:
                      isRecActive || liveCutec.recordInterlockFlash
                        ? '0 0 6px #ef3324'
                        : undefined,
                  }}
                  className="w-2.5 h-1 rounded-full"
                />
                <span className="text-[8px] font-display font-bold text-[#f2a89f] whitespace-nowrap">
                  REC
                </span>
              </button>

              <button
                type="button"
                data-testid="cutec-transport-play-rec-btn"
                aria-pressed={isRecActive}
                disabled={!extension.powerOn || !extension.cassetteInserted || !routingCheck.valid}
                onClick={onPressPlayAndRecord}
                className={`cutec-transport-key py-2 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  isRecActive ? 'cutec-transport-key-pressed' : ''
                }`}
                title="Pulsar PLAY + REC simultáneamente para iniciar grabación (1–4 pistas)"
              >
                <span
                  style={{
                    backgroundColor: isRecActive ? '#ef3324' : '#5c2620',
                    boxShadow: isRecActive ? '0 0 6px #ef3324' : undefined,
                  }}
                  className="w-2.5 h-1 rounded-full"
                />
                <span className="text-[7.5px] font-display font-extrabold text-[#e57925] whitespace-nowrap">
                  PLAY+REC
                </span>
              </button>

              <button
                type="button"
                data-testid="transport-play-btn"
                aria-pressed={isPlayActive}
                disabled={!extension.powerOn || !extension.cassetteInserted}
                onClick={onPlay}
                className={`cutec-transport-key py-2 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  isPlayActive ? 'cutec-transport-key-pressed' : ''
                }`}
              >
                <span
                  style={{
                    backgroundColor: isPlayActive ? '#4ad06b' : '#1d3623',
                    boxShadow: isPlayActive ? '0 0 6px #4ad06b' : undefined,
                  }}
                  className="w-2.5 h-1 rounded-full"
                />
                <span className="text-[8px] font-display font-bold whitespace-nowrap">PLAY</span>
              </button>

              <button
                type="button"
                data-testid="transport-pause-btn"
                aria-pressed={isPauseActive}
                disabled={!extension.powerOn || !extension.cassetteInserted}
                onClick={onPause}
                className={`cutec-transport-key py-2 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  isPauseActive ? 'cutec-transport-key-pressed' : ''
                }`}
                title="PAUSE (activo en PLAY/RECORD; inoperante en REW/FF según hardware original)"
              >
                <span
                  style={{
                    backgroundColor: isPauseActive ? '#4ad06b' : '#1d3623',
                    boxShadow: isPauseActive ? '0 0 6px #4ad06b' : undefined,
                  }}
                  className="w-2.5 h-1 rounded-full"
                />
                <span className="text-[8px] font-display font-bold whitespace-nowrap">PAUSE</span>
              </button>

              <button
                type="button"
                data-testid="transport-rew-btn"
                aria-pressed={isRewActive}
                disabled={!extension.powerOn || !extension.cassetteInserted}
                onClick={onRewind}
                className={`cutec-transport-key py-2 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  isRewActive ? 'cutec-transport-key-pressed' : ''
                }`}
              >
                <span
                  style={{ backgroundColor: isRewActive ? '#e57925' : '#2a2621' }}
                  className="w-2 h-1 rounded-full"
                />
                <span className="text-[8px] font-display font-bold whitespace-nowrap">REW</span>
              </button>

              <button
                type="button"
                data-testid="transport-ff-btn"
                aria-pressed={isFfActive}
                disabled={!extension.powerOn || !extension.cassetteInserted}
                onClick={onFastForward}
                className={`cutec-transport-key py-2 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  isFfActive ? 'cutec-transport-key-pressed' : ''
                }`}
              >
                <span
                  style={{ backgroundColor: isFfActive ? '#e57925' : '#2a2621' }}
                  className="w-2 h-1 rounded-full"
                />
                <span className="text-[8px] font-display font-bold whitespace-nowrap">FF</span>
              </button>

              <button
                type="button"
                data-testid="transport-stop-btn"
                aria-pressed={isStopActive}
                disabled={!extension.powerOn}
                onClick={onStop}
                className={`cutec-transport-key py-2 px-1 flex flex-col items-center justify-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  isStopActive ? 'cutec-transport-key-pressed' : ''
                }`}
              >
                <span
                  style={{ backgroundColor: isStopActive ? '#d4cfc4' : '#2a2621' }}
                  className="w-2 h-1 rounded-full"
                />
                <span className="text-[8px] font-display font-bold whitespace-nowrap">STOP</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Rear Panel RCA Connector Bay (LINE IN 1-4, LINE OUT 1-4, 2x Parallel MIXDOWN OUT, REMOTE) */}
      <div className="px-2.5 pb-2">
        <div
          data-testid="cutec-rear-rca-bay"
          style={{ backgroundColor: '#25221f', borderColor: '#191714' }}
          className="rounded-[4px] border px-3 py-1.5 flex flex-wrap items-center justify-between gap-3 text-[8.5px] font-mono text-[#dad3c6] tabular-nums"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-[#e57925]">PANEL POSTERIOR RCA:</span>
            <span>LINE IN 1–4 (−20 dBV)</span>
            <span aria-hidden="true">·</span>
            <span>
              LINE OUT 1–4 (−20 dBV):{' '}
              {[0, 1, 2, 3]
                .map((i) => `${i + 1}:${Math.round((liveCutec.lineOutLevels[i] ?? 0) * 100)}%`)
                .join(' ')}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span>
              2× MIXDOWN OUT PARALELO (−20 dBV): L {Math.round((liveCutec.mixdownOutLevels[0] ?? 0) * 100)}% · R{' '}
              {Math.round((liveCutec.mixdownOutLevels[1] ?? 0) * 100)}%
            </span>
            <span aria-hidden="true">·</span>
            <span>REMOTE JACK ({extension.remotePunchActive ? 'CERRADO' : 'ABIERTO'})</span>
          </div>
        </div>
      </div>

      {/* Bottom Full-Width Tape Timeline & Track Activity Scrubber */}
      <div className="px-2.5 pb-2.5">
        <TapeTimelinePanel
          cassette={cassette}
          transport={liveTransport}
          subscribeLiveTelemetry={subscribeLiveTelemetry}
          tracks={tracks}
          signalActivity={signalActivity}
          loop={loop}
          loopError={loopError}
          nominalSpeedMetersPerSec={0.09525}
          counterDigits={3}
          onSeekMeters={onSeekMeters}
          onSetLoopIn={onSetLoopIn}
          onSetLoopOut={onSetLoopOut}
          onClearLoop={onClearLoop}
          onToggleLoop={onToggleLoop}
          variant="clarion"
        />
      </div>
    </div>
  );
};
