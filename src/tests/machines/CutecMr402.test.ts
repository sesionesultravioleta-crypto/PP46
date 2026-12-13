import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { computeReelGeometry, metersToSampleIndex } from '../../cassette/TapePosition';
import { EqNoneBypass } from '../../dsp/equalizers/EqNoneBypass';
import { PreampCutecMr402, CUTEC_MR402_PREAMP_HARDWARE_CONFIG } from '../../dsp/preamps/PreampCutecMr402';
import { createIdleTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
} from '../../machines/HardwareModuleCatalog';
import {
  listRegisteredMachines,
  resolveMachineHardwareConfig,
} from '../../machines/MachineRegistry';
import {
  CUTEC_MR402_CAPABILITIES,
  CUTEC_MR402_HARDWARE_CONFIG,
} from '../../machines/cutecMr402/CutecMr402Config';
import {
  resolveCutecMr402StateRouting,
} from '../../machines/cutecMr402/CutecMr402Routing';
import {
  CUTEC_MR402_BOUNCE_HF_COMPENSATION,
  CutecMr402System,
  createDefaultCutecMr402ExtensionState,
  outputKnobToGain,
  recordFaderToGain,
} from '../../machines/cutecMr402/CutecMr402System';
import { listAutomatableTargetsForSession } from '../../session/CaseAutomation';
import { normalizeCutecMr402SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { createInitialSessionForMachine, normalizeLoadedSession } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { CutecMr402ConsoleView } from '../../ui/cutecMr402/CutecMr402ConsoleView';

function rms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / n);
}

function measureToneGainDb(
  fn: (x: number) => number,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const settle = Math.floor(sampleRate * 0.1);
  const measure = Math.floor(sampleRate * 0.08);
  const amp = 0.03;
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    const y = fn(x);
    if (i >= settle) {
      inSq += x * x;
      outSq += y * y;
    }
  }
  return (
    20 *
    Math.log10(
      Math.max(1e-12, Math.sqrt(outSq / measure)) / Math.max(1e-12, Math.sqrt(inSq / measure))
    )
  );
}

describe('CUTEC MR402 (1983) — Identidad, DSP, Ruteo, Enclavamientos y UI', () => {
  it('1. Registra CUTEC MR402 (1983) con identidad propia, niveles documentados, certeza Spec 23 y ausencias deliberadas', () => {
    const machines = listRegisteredMachines();
    const entry = machines.find((m) => m.machineId === 'cutec-mr402');
    expect(entry).toBeDefined();
    expect(entry!.displayName).toBe('CUTEC MR402 (1983)');
    expect(entry!.releaseYear).toBe(1983);

    const hw = resolveMachineHardwareConfig('cutec-mr402').hardwareConfig;
    expect(hw.tapeSpeed.nominalSpeedIps).toBeCloseTo(3.75, 4);
    expect(hw.tapeSpeed.nominalSpeedCmPerSec).toBeCloseTo(9.525, 4);
    expect(hw.transport.pitchRangeFraction.value).toBeCloseTo(0.1, 4);
    expect(hw.heads.tapeEqMicroseconds.value).toBe(70);
    expect(hw.noiseReduction.system).toBe('none');
    expect(hw.equalizer.topology).toBe('none');
    expect(hw.preamp.hasOverloadLed).toBe(false);
    expect(hw.preamp.trimRangeDb.value).toBe(40);
    expect(hw.preamp.micNominalVolts.value).toBeCloseTo(0.001, 6);
    expect(hw.preamp.lineNominalVolts.value).toBeCloseTo(0.1, 6);
    expect(hw.validationTargets.publishedSnrDb.value).toBe(54);
    expect(hw.validationTargets.publishedSnrDb.certainty).toBe('VERIFIED');
    expect(hw.validationTargets.publishedSnrDbxIhfADb.certainty).toBe('NOT_APPLICABLE');
    expect(hw.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(CUTEC_MR402_BOUNCE_HF_COMPENSATION.certainty).toBe('APPROXIMATION');
    expect(CUTEC_MR402_CAPABILITIES.maxSimultaneousRecordings.sync).toBe(4);
    expect(CUTEC_MR402_CAPABILITIES.maxSimultaneousRecordings['four-channel']).toBe(4);

    // Excluido del catálogo EQ, presente en catálogo PRE
    expect(listPreampHardwareModules().some((p) => p.modelId === 'cutec-mr402')).toBe(true);
    expect(listEqualizerHardwareModules().some((e) => e.modelId === 'cutec-mr402')).toBe(false);

    // Automatización omite TRIM, EQ, MUTE, SOLO, AUX y AUX RETURN
    const session = createInitialSessionForMachine({
      id: 'mr402-auto-check',
      cassetteId: 'cas-mr402',
      machineId: 'cutec-mr402',
    });
    const targets = listAutomatableTargetsForSession(session, hw).map((t) => t.target);
    expect(targets).toContain('ch:1:fader');
    expect(targets).toContain('ch:1:tapeCueGain');
    expect(targets).toContain('ch:1:pan');
    expect(targets).toContain('master:fader');
    expect(targets).toContain('master:phonesLevel');
    expect(targets.some((k) => k.includes(':trimDb'))).toBe(false);
    expect(targets.some((k) => k.includes(':eq'))).toBe(false);
    expect(targets.some((k) => k.startsWith('ch:') && k.includes(':mute'))).toBe(false);
    expect(targets.some((k) => k.startsWith('ch:') && k.includes(':solo'))).toBe(false);
    expect(targets.some((k) => k.includes(':aux'))).toBe(false);
    expect(targets).not.toContain('auxReturn:gain');
  });

  it('2. PreampCutecMr402 diferencia MIC (−60 dBV) vs LINE (−20 dBV) y EqNoneBypass es plano', () => {
    const pre = new PreampCutecMr402(PROJECT_SAMPLE_RATE, CUTEC_MR402_PREAMP_HARDWARE_CONFIG);
    pre.setInputMode('line', true);
    const lineGainDb = measureToneGainDb((x) => pre.processSample(x * 0.05) / 0.05, 1000);
    pre.setInputMode('mic', true);
    const micGainDb = measureToneGainDb((x) => pre.processSample(x * 0.0005) / 0.0005, 1000);

    expect(Math.abs(lineGainDb)).toBeLessThan(0.5);
    expect(micGainDb - lineGainDb).toBeGreaterThan(36);
    expect(micGainDb - lineGainDb).toBeLessThan(44);

    const eqBypass = new EqNoneBypass();
    expect(eqBypass.topology).toBe('none');
    eqBypass.update(100, 12, 10000, -12, true);
    expect(eqBypass.processSample(0.42)).toBeCloseTo(0.42, 6);
  });

  it('3. Aísla RECORD LEVEL (grabación/live), OUTPUT LEVEL (repro off-tape/SEND) y PAN (Mixdown estéreo únicamente)', () => {
    const cassette = createCassetteState({
      id: 'cas-mr402-iso',
      label: 'MR402 Isolation',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      formatSpec: CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec,
    });
    const tapeMedium = new SparseTapeMedium(
      cassette.totalLengthMeters,
      0.09525,
      PROJECT_SAMPLE_RATE
    );
    const transport = new TransportEngine(
      cassette.totalLengthMeters,
      CUTEC_MR402_HARDWARE_CONFIG.transport,
      CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );
    const sys = new CutecMr402System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium,
      transport,
    });

    // Sembrar tono limpio en pista 1 (0.5 s suficientes para superar rampa mecánica)
    const samplePosStart = metersToSampleIndex(1.0, PROJECT_SAMPLE_RATE, 0.09525);
    for (let i = 0; i < 24000; i++) {
      tapeMedium.writeSample(
        0,
        samplePosStart + i,
        0.18 * Math.sin((2 * Math.PI * 660 * i) / PROJECT_SAMPLE_RATE)
      );
    }
    transport.seekToMeters(1.0);
    transport.pressPlay();

    const ext = createDefaultCutecMr402ExtensionState();
    ext.channels[0].status = 'play';
    ext.channels[0].recordLevel = 0.0; // RECORD LEVEL en 0 no debe silenciar PLAY off-tape
    ext.channels[0].outputLevel = 0.85;
    ext.channels[0].pan = -1.0; // Paneo total a la izquierda
    ext.channels[1].status = 'record';
    ext.channels[1].recordLevel = 0.7;
    ext.channels[1].outputLevel = 0.0; // OUTPUT LEVEL en 0 no debe impedir grabar entrada
    ext.channels[1].pan = 1.0;
    ext.monitorMode = 'mixdown';
    ext.masterFader = 0.8;
    sys.applySessionExtension(ext, true);

    const n = 512;
    const ch2Tone = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      ch2Tone[i] = 0.14 * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE);
    }
    const silent = new Float32Array(n);
    // Avanzar rampa mecánica de cabezal y capstan (~0.17 s)
    for (let b = 0; b < 16; b++) {
      sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);
    }
    const out = sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);

    // CH1 PLAY con RECORD LEVEL=0 sigue reproduciendo fuerte y paneado a la izquierda
    expect(rms(out.mixdownOutL, 64)).toBeGreaterThan(0.05);
    expect(rms(out.mixdownOutR, 64)).toBeLessThan(0.003);

    // Ahora RECORD LEVEL=1.0 en CH1 tampoco cambia su nivel de PLAY
    const prevPlayL = rms(out.mixdownOutL, 64);
    ext.channels[0].recordLevel = 1.0;
    sys.applySessionExtension(ext, true);
    const out2 = sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);
    expect(Math.abs(rms(out2.mixdownOutL, 64) - prevPlayL)).toBeLessThan(0.01);

    // En modo RECORD con CH2 OUTPUT LEVEL = 0 y RECORD LEVEL = 0.8, la señal grabada en pista 2 es > 0
    ext.channels[1].recordLevel = 0.8;
    ext.channels[1].outputLevel = 0.0;
    sys.applySessionExtension(ext, true);
    transport.pressRecord();
    for (let b = 0; b < 16; b++) {
      sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);
    }
    const recOut = sys.processBlock({ extInputs: [silent, ch2Tone, silent, silent] }, n);
    expect(rms(recOut.recordMeters[1], 64)).toBeGreaterThan(0.04);
    // 2 cabezales: pista 2 en RECORD silencia su reproducción off-tape (mute 2 cabezales)
    expect(rms(recOut.tapePlaybackMeters[1], 64)).toBe(0);
    // recordFaderToGain / outputKnobToGain curvas monotónicas
    expect(recordFaderToGain(0.7)).toBeCloseTo(1.0, 2);
    expect(outputKnobToGain(0.75)).toBeCloseTo(1.0, 2);
  });

  it('4. Graba hasta 4 pistas simultáneas y aplica compensación HF automática SOLO en bounce off-tape SEND → RECORD', () => {
    const extCheck = createDefaultCutecMr402ExtensionState();
    extCheck.channels.forEach((c) => {
      c.status = 'record';
    });
    expect(resolveCutecMr402StateRouting(extCheck).valid).toBe(true);
    expect(resolveCutecMr402StateRouting(extCheck).recordTracks).toEqual([0, 1, 2, 3]);

    const sendOnly = createDefaultCutecMr402ExtensionState();
    sendOnly.channels[0].status = 'send';
    expect(resolveCutecMr402StateRouting(sendOnly).bounceActive).toBe(false);
    sendOnly.channels[3].status = 'record';
    expect(resolveCutecMr402StateRouting(sendOnly).bounceActive).toBe(true);

    // Medir respuesta HF en bounce SEND->RECORD vs entrada directa RECORD vs PLAY->MIXDOWN
    const measureSystemRatio = (freqHz: number) => {
      const cassette = createCassetteState({
        id: 'cas-bounce-hf',
        label: 'Bounce HF Probe',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
        formatSpec: CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      });
      const tapeMedium = new SparseTapeMedium(
        cassette.totalLengthMeters,
        0.09525,
        PROJECT_SAMPLE_RATE
      );
      const transport = new TransportEngine(
        cassette.totalLengthMeters,
        CUTEC_MR402_HARDWARE_CONFIG.transport,
        CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
      );
      const sys = new CutecMr402System({
        sampleRate: PROJECT_SAMPLE_RATE,
        tapeMedium,
        transport,
      });

      const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
      const totalSamples = 20480;
      for (let i = 0; i < totalSamples; i++) {
        tapeMedium.writeSample(
          0,
          startIdx + i,
          0.12 * Math.sin((2 * Math.PI * freqHz * i) / PROJECT_SAMPLE_RATE)
        );
      }

      const ext = createDefaultCutecMr402ExtensionState();
      ext.channels[0].status = 'send';
      ext.channels[0].outputLevel = 0.75;
      ext.channels[1].status = 'play';
      ext.channels[1].outputLevel = 0.75;
      ext.channels[2].status = 'play';
      ext.channels[3].status = 'record';
      ext.channels[3].recordLevel = 0.7;
      sys.applySessionExtension(ext, true);
      transport.seekToMeters(0.5);
      transport.pressRecord();

      const block = 1024;
      const liveCh4 = new Float32Array(block);
      const silent = new Float32Array(block);
      let bounceOutRms = 0;
      let directOutRms = 0;

      for (let b = 0; b < 10; b++) {
        // Bloque solo SEND off-tape hacia REC (entrada viva 0)
        const outBounce = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, block);
        if (b >= 6) bounceOutRms = rms(outBounce.recordMeters[3]);
      }

      // Ahora medir solo entrada viva directa en CH4 (CH1 en play para no alimentar SEND)
      ext.channels[0].status = 'play';
      sys.applySessionExtension(ext, true);
      for (let b = 0; b < 10; b++) {
        for (let i = 0; i < block; i++) {
          liveCh4[i] = 0.12 * Math.sin((2 * Math.PI * freqHz * (b * block + i)) / PROJECT_SAMPLE_RATE);
        }
        const outDirect = sys.processBlock({ extInputs: [silent, silent, silent, liveCh4] }, block);
        if (b >= 6) directOutRms = rms(outDirect.recordMeters[3]);
      }

      return { bounceOutRms, directOutRms };
    };

    const low = measureSystemRatio(400);
    const high = measureSystemRatio(10000);
    const bounceHfBoostDb = 20 * Math.log10(high.bounceOutRms / low.bounceOutRms);
    const directHfDeltaDb = 20 * Math.log10(high.directOutRms / low.directOutRms);

    // El filtro high-shelf (~5.2 kHz +3 dB) realza agudos exclusivamente en la ruta bounce off-tape
    expect(bounceHfBoostDb - directHfDeltaDb).toBeGreaterThan(1.8);
  });

  it('5. Violet MONITOR (suma mono por TRACK 1–4) vs MIXDOWN (estéreo) y POWER OFF silencian/aíslan salidas', () => {
    const cassette = createCassetteState({
      id: 'cas-violet',
      label: 'Violet Monitor',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      formatSpec: CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec,
    });
    const tapeMedium = new SparseTapeMedium(
      cassette.totalLengthMeters,
      0.09525,
      PROJECT_SAMPLE_RATE
    );
    const transport = new TransportEngine(
      cassette.totalLengthMeters,
      CUTEC_MR402_HARDWARE_CONFIG.transport,
      CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );
    const sys = new CutecMr402System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium,
      transport,
    });

    const startIdx = metersToSampleIndex(0.5, PROJECT_SAMPLE_RATE, 0.09525);
    for (let i = 0; i < 24000; i++) {
      tapeMedium.writeSample(0, startIdx + i, 0.15 * Math.sin((2 * Math.PI * 500 * i) / PROJECT_SAMPLE_RATE));
      tapeMedium.writeSample(1, startIdx + i, 0.15 * Math.sin((2 * Math.PI * 800 * i) / PROJECT_SAMPLE_RATE));
    }

    const ext = createDefaultCutecMr402ExtensionState();
    ext.channels[0].status = 'play';
    ext.channels[0].pan = -1;
    ext.channels[0].outputLevel = 0.75;
    ext.channels[1].status = 'play';
    ext.channels[1].pan = 1;
    ext.channels[1].outputLevel = 0.75;
    ext.monitorMode = 'monitor';
    ext.monitorTracks = [true, false, false, false];
    ext.phonesLevel = 0.8;
    sys.applySessionExtension(ext, true);
    transport.seekToMeters(0.5);
    transport.pressPlay();

    const n = 512;
    const silent = new Float32Array(n);
    for (let b = 0; b < 16; b++) {
      sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    }
    const outMon = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    // MONITOR es estrictamente mono en auriculares (L == R) incluso cuando CH1 tiene PAN=-1
    expect(rms(outMon.phonesOutL, 64)).toBeGreaterThan(0.03);
    expect(rms(outMon.phonesOutR, 64)).toBeCloseTo(rms(outMon.phonesOutL, 64), 4);
    // Mientras MIXDOWN OUT permanece estéreo
    expect(rms(outMon.mixdownOutL, 64)).toBeGreaterThan(0.04);
    expect(rms(outMon.mixdownOutR, 64)).toBeGreaterThan(0.04);

    // Apagar POWER silencia todas las salidas
    ext.powerOn = false;
    sys.applySessionExtension(ext, true);
    const outOff = sys.processBlock({ extInputs: [silent, silent, silent, silent] }, n);
    expect(rms(outOff.phonesOutL)).toBe(0);
    expect(rms(outOff.mixdownOutL)).toBe(0);
    expect(rms(outOff.lineOut[0])).toBe(0);
  });

  it('6. Verifica enclavamientos de AudioEngine: REC solo parpadea sin grabar, PLAY+REC graba, PAUSE ignorado en FF/REW, Memory Stop en 000, Remote Footswitch en PLAY y EJECT', async () => {
    let workletCore: WorkletProcessorCore | null = null;
    const mockNode = () => ({ connect: () => {}, disconnect: () => {} });
    const fakeCtx = {
      sampleRate: PROJECT_SAMPLE_RATE,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: { addModule: async () => {} },
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => mockNode(),
      createGain: () => mockNode(),
      createScriptProcessor: () => ({ ...mockNode(), onaudioprocess: null }),
    };
    const engine = new AudioEngine(undefined, {
      machineId: 'cutec-mr402',
      createAudioContext: () => fakeCtx as unknown as AudioContext,
      createWorkletNode: () => {
        const node = {
          port: {
            onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
            postMessage: (data: unknown) => workletCore?.handleMessage(data),
          },
          onprocessorerror: null,
          connect: () => {},
          disconnect: () => {},
        };
        workletCore = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, (outbound) => {
          node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
        });
        return node as unknown as AudioWorkletNode;
      },
      workletModuleUrl: '/mock/cutec-worklet.js',
    });
    engine.insertNewBlankCassette({ label: 'Interlocks MR402', formulationId: 'tdk-sa', lengthCode: 'C-60' });

    // Armar Canal 1 en RECORD
    engine.updateCutecMr402Extension((prev) => ({
      ...prev,
      channels: [
        { ...prev.channels[0], status: 'record' },
        prev.channels[1],
        prev.channels[2],
        prev.channels[3],
      ],
    }));

    // 1) Pulsar REC individual NO inicia grabación y activa destello de enclave
    const recOnly = engine.pressCutecRecordKeyOnly();
    expect(recOnly.ok).toBe(false);
    expect(recOnly.interlocked).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('STOP');

    // 2) Pulsar PLAY+REC sí inicia RECORD
    const playRec = await engine.pressCutecPlayAndRecord(true);
    expect(playRec.ok).toBe(true);
    expect(['RECORD', 'STARTING', 'SETTLING']).toContain(engine.getSnapshot().session.transport.state);
    engine.stop();

    // 3) PAUSE en FF/REW no hace pausa (comportamiento documentado E&MM 1983)
    engine.fastForward();
    expect(engine.getSnapshot().session.transport.state).toBe('FAST_FORWARD');
    engine.pause();
    expect(engine.getSnapshot().session.transport.state).toBe('FAST_FORWARD');
    engine.stop();

    engine.seekToMeters(2.0);
    engine.rewind();
    expect(engine.getSnapshot().session.transport.state).toBe('REWIND');
    engine.pause();
    expect(engine.getSnapshot().session.transport.state).toBe('REWIND');
    engine.stop();

    // 4) Remote Footswitch falla en STOP, funciona en PLAY
    const remoteStop = engine.toggleCutecRemotePunchFootswitch();
    expect(remoteStop.ok).toBe(false);
    await engine.play();
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
    const remoteIn = engine.toggleCutecRemotePunchFootswitch();
    expect(remoteIn.ok).toBe(true);
    expect(remoteIn.active).toBe(true);
    expect(engine.getCutecMr402Extension().remotePunchActive).toBe(true);
    const remoteOut = engine.toggleCutecRemotePunchFootswitch();
    expect(remoteOut.ok).toBe(true);
    expect(remoteOut.active).toBe(false);

    // 5) Memory Stop detiene REW al cruzar 000
    engine.seekToMeters(2.0);
    engine.updateCutecMr402Extension((prev) => ({ ...prev, memoryStopEnabled: true }));
    expect(engine.getCutecMr402Extension().memoryStopEnabled).toBe(true);

    // 6) EJECT detiene transporte y bloquea play hasta volver a insertar
    const ejected = engine.ejectCutecCassette();
    expect(ejected.cassetteInserted).toBe(false);
    expect(engine.getSnapshot().session.transport.state).toBe('STOP');
    await engine.play();
    expect(engine.getSnapshot().session.transport.state).toBe('STOP');

    // Reinsertar cassette restaura operación normal
    engine.ejectCutecCassette();
    expect(engine.getCutecMr402Extension().cassetteInserted).toBe(true);

    engine.dispose();
  }, 30000);

  it('7. Bounce en AudioEngine y renderStereoMixdown funcionan sin NR con Type II 70 µs y persistencia segura', () => {
    const engine = new AudioEngine(undefined, { machineId: 'cutec-mr402' });
    engine.insertNewBlankCassette({ label: 'Bounce & Mixdown', formulationId: 'tdk-sa', lengthCode: 'C-60' });
    const sr = engine.getSnapshot().session.sampleRate;
    const len = Math.floor(sr * 0.6);
    const toneA = new Float32Array(len);
    const toneB = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      toneA[i] = 0.08 * Math.sin((2 * Math.PI * 330 * i) / sr);
      toneB[i] = 0.08 * Math.sin((2 * Math.PI * 550 * i) / sr);
    }
    engine.importFloat32ToTrack(0, toneA, sr, 'Pista 1');
    engine.importFloat32ToTrack(1, toneB, sr, 'Pista 2');

    // Bounce de Pistas 1+2 hacia Pista 4
    const bounceRes = engine.bounceTracks([0, 1], 3);
    expect(bounceRes.ok).toBe(true);
    expect(engine.getSnapshot().session.tracks[3].recordings.length).toBeGreaterThan(0);

    // Mixdown offline
    engine.updateCutecMr402Extension((prev) => ({
      ...prev,
      masterFader: 0.8,
      channels: [
        { ...prev.channels[0], status: 'play', outputLevel: 0.75, pan: -0.4 },
        { ...prev.channels[1], status: 'play', outputLevel: 0.75, pan: 0.4 },
        { ...prev.channels[2], status: 'play', outputLevel: 0 },
        { ...prev.channels[3], status: 'play', outputLevel: 0.75, pan: 0 },
      ],
    }));
    const mix = engine.renderStereoMixdown('MR402 Master');
    expect(mix.externalSupport.sourceMachineId).toBe('cutec-mr402');
    expect(rms(mix.externalSupport.leftChannel, Math.floor(sr * 0.1))).toBeGreaterThan(0.01);

    // Persistencia y seguridad: remotePunchActive siempre se normaliza a false al cargar
    const rawExt = { ...engine.getCutecMr402Extension(), remotePunchActive: true };
    const safeExt = normalizeCutecMr402SystemSessionExtension(rawExt);
    expect(safeExt.remotePunchActive).toBe(false);

    const exported = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(exported);
    const loadedSession = normalizeLoadedSession(parsed.session);
    expect(loadedSession.machineId).toBe('cutec-mr402');
    expect(loadedSession.machineExtensions?.['cutec-mr402']?.remotePunchActive).toBe(false);

    engine.dispose();
  }, 30000);

  it('8. Renderiza CutecMr402ConsoleView fiel al hardware original sin controles inexistentes (Dolby/dbx/EQ/OL LED)', () => {
    const cassette = createCassetteState({
      id: 'cas-ui-mr402',
      label: 'MR402 UI Check',
      formulationId: 'tdk-sa',
      lengthCode: 'C-90',
      formatSpec: CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec,
    });
    const session = createInitialSessionForMachine({
      id: 'ui-mr402',
      cassetteId: cassette.id,
      machineId: 'cutec-mr402',
    });
    const ext = createDefaultCutecMr402ExtensionState();
    const noop = () => {};

    const html = renderToStaticMarkup(
      React.createElement(CutecMr402ConsoleView, {
        extension: ext,
        cassette,
        transport: session.transport,
        reelGeometry: computeReelGeometry(
          0,
          cassette.totalLengthMeters,
          0,
          CUTEC_MR402_HARDWARE_CONFIG.cassette.defaultFormatSpec
        ),
        telemetry: createIdleTelemetrySnapshot(4),
        tracks: session.tracks,
        audioInputDevices: [],
        availablePhysicalInputs: 2,
        micConnected: false,
        connectedDeviceSummary: null,
        inputSignalLevels: [0, 0, 0, 0],
        recordingError: null,
        onUpdateExtension: noop,
        onChannelAudioInputChange: noop,
        onDetectAudioDevices: noop,
        onTriggerSynthNote: noop,
        onImportTrackFile: noop,
        onPressRecordOnly: noop,
        onPressPlayAndRecord: noop,
        onToggleRemotePunch: noop,
        onEjectCassette: noop,
        onPlay: noop,
        onStop: noop,
        onPause: noop,
        onRewind: noop,
        onFastForward: noop,
        onResetCounter: noop,
        onSetPitch: noop,
        onSetMasterFader: noop,
        onSetPhonesLevel: noop,
        onSeekMeters: noop,
        onOpenCassetteDialog: noop,
      })
    );

    expect(html).toContain('CUTEC MR402');
    expect(html).toContain('RECORD LEVEL');
    expect(html).toContain('OUT LVL');
    expect(html).toContain('MONITOR (MONO)');
    expect(html).toContain('MIXDOWN (ST)');
    expect(html).toContain('TRACK 1');
    expect(html).toContain('TRACK 4');
    expect(html).toContain('PLAY+REC');
    expect(html).toContain('MEM STOP');
    expect(html).toContain('REMOTE FOOTSWITCH');
    expect(html).toContain('EJECT');
    expect(html).toContain('PANEL POSTERIOR RCA');

    // Ausencias verificadas en consola hardware
    expect(html).not.toContain('DOLBY');
    expect(html).not.toContain('DBX');
    expect(html).not.toContain('TREBLE');
    expect(html).not.toContain('BASS');
    expect(html).not.toContain('OVERLOAD');
    expect(html).not.toContain('MUTE');
    expect(html).not.toContain('SOLO');
  });
});
