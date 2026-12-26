import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings } from '../extension/core/settings.js';
import { getProvider, listProviders } from '../extension/providers/registry.js';
import { LiveTranslateSession } from '../extension/providers/gemini-live-translate.js';
import { LiveConversationalSession } from '../extension/providers/gemini-live-conversational.js';
import { CascadeProviderSession } from '../extension/providers/base.js';
import { extractInlineAudio, extractText, findModel, modelSupports, pickLiveModel } from '../extension/ai/gemini-client.js';

const settings = normalizeSettings({
  session: { targetLang: 'fa', sourceLang: 'en', systemInstruction: 'Cloud Run stays as is' },
  audio: { voiceName: 'Kore' },
});

test('registry exposes the four providers with unique ids', () => {
  const providers = listProviders();
  const ids = providers.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('gemini-live-translate'));
  assert.ok(ids.includes('gemini-cascade'));
  for (const provider of providers) {
    assert.ok(provider.labelFa && provider.labelEn);
    assert.ok(['realtime', 'cascade'].includes(provider.kind));
    assert.ok(provider.defaultModel);
  }
  assert.equal(getProvider('nope'), null);
});

test('live translate setup carries the translation config', () => {
  const session = new LiveTranslateSession({
    model: 'gemini-3.5-live-translate-preview',
    settings,
    secret: 'test-key',
  });
  const setup = session.buildSetup();
  assert.equal(setup.model, 'models/gemini-3.5-live-translate-preview');
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(setup.generationConfig.translationConfig.targetLanguageCode, 'fa');
  assert.equal(setup.generationConfig.translationConfig.echoTargetLanguage, false);
  assert.deepEqual(setup.inputAudioTranscription, {});
  assert.deepEqual(setup.outputAudioTranscription, {});
  assert.equal(
    setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    'Kore',
  );
  assert.ok(setup.systemInstruction.parts[0].text.includes('Cloud Run'));
  assert.ok(setup.contextWindowCompression.slidingWindow.targetTokens > 0);
});

test('live translate setup adds a resume handle', () => {
  const session = new LiveTranslateSession({
    model: 'gemini-4-live-translate',
    settings,
    secret: 'test-key',
  });
  const setup = session.buildSetup({ sessionHandle: 'abc123' });
  assert.equal(setup.sessionResumption.handle, 'abc123');
});

test('conversational setup uses an interpreter instruction', () => {
  const session = new LiveConversationalSession({
    model: 'gemini-live-2.5-flash-native-audio',
    settings,
    secret: 'test-key',
  });
  const setup = session.buildSetup();
  const text = setup.systemInstruction.parts[0].text;
  assert.ok(text.includes('interpreter'));
  assert.ok(text.includes('Persian'));
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.disabled, false);
});

test('server content produces subtitles without duplicates', () => {
  const events = [];
  const session = new LiveTranslateSession({
    model: 'gemini-3.5-live-translate-preview',
    settings,
    secret: 'k',
    callbacks: { onSubtitle: (event) => events.push(event) },
  });
  session.handleServerContent({ inputTranscription: { text: 'Hello' } });
  session.handleServerContent({ inputTranscription: { text: 'Hello there' } });
  session.handleServerContent({ outputTranscription: { text: 'سلام' }, turnComplete: true });
  const sourceEvents = events.filter((e) => e.stream === 'source');
  // two interim updates plus one final marker at turnComplete
  assert.equal(sourceEvents.length, 3);
  assert.equal(sourceEvents[1].text, 'Hello there');
  assert.equal(sourceEvents[2].final, true);
  assert.ok(events.some((e) => e.stream === 'target' && e.final));
});

test('base URL never contains an unencoded key', () => {
  const session = new LiveTranslateSession({
    model: 'm',
    settings,
    secret: 'a b+c',
  });
  const url = session.buildUrl();
  assert.ok(url.startsWith('wss://'));
  assert.ok(!url.includes('a b+c'), 'key must be URL encoded');
  assert.ok(url.includes(encodeURIComponent('a b+c')));
});

test('cascade session segments audio and drains in order', async () => {
  const seen = [];
  class FakeCascade extends CascadeProviderSession {
    async translateSegment(int16) {
      seen.push(int16.length);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  const session = new FakeCascade({
    model: 'gemini-2.5-flash',
    settings,
    secret: 'k',
  });
  await session.start();
  // 2 seconds of loud audio: should flush at least once
  const chunk = new Int16Array(1600).fill(3000);
  for (let i = 0; i < 20; i += 1) session.pushAudio(chunk);
  // silence to close the segment
  const silent = new Int16Array(1600);
  for (let i = 0; i < 12; i += 1) session.pushAudio(silent);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.ok(seen.length >= 1, `expected a flushed segment, got ${seen.length}`);
  session.stop();
});

test('model helpers pick a live model and read responses', () => {
  const models = [
    { name: 'gemini-2.5-flash', methods: ['generateContent'] },
    { name: 'gemini-3.5-live-translate-preview', methods: ['bidiGenerateContent'] },
  ];
  assert.equal(findModel(models, 'gemini-2.5-flash').name, 'gemini-2.5-flash');
  assert.equal(modelSupports(models[0], 'bidiGenerateContent'), false);
  assert.equal(pickLiveModel(models, 'unknown').name, 'gemini-3.5-live-translate-preview');

  const response = {
    candidates: [
      {
        content: {
          parts: [
            { text: 'hello' },
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } },
          ],
        },
      },
    ],
  };
  assert.equal(extractText(response), 'hello');
  const audio = extractInlineAudio(response);
  assert.equal(audio.sampleRate, 24000);
  assert.equal(audio.data, 'AAAA');
});
