import test from 'node:test';
import assert from 'node:assert/strict';
import { game } from '../client/views.js';
import {
  generateTopics, readTopicHistory, rememberTopic, TOPIC_BANK_SIZE, TOPIC_CATEGORIES
} from '../client/topics.js';

function storage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
}

test('offline topic bank contains at least 500 unique Vietnamese topics', () => {
  const topics = generateTopics({ count: TOPIC_BANK_SIZE });
  assert.ok(TOPIC_BANK_SIZE >= 500);
  assert.equal(new Set(topics.map(topic => topic.text)).size, TOPIC_BANK_SIZE);
  assert.deepEqual(new Set(topics.map(topic => topic.category)), new Set(TOPIC_CATEGORIES.slice(0, -1)));
});

test('each category and random mode generate three distinct topic suggestions', () => {
  for (const category of TOPIC_CATEGORIES) {
    const suggestions = generateTopics({ category, random: () => 0.25 });
    assert.equal(suggestions.length, 3);
    assert.equal(new Set(suggestions.map(topic => topic.text)).size, 3);
    if (category !== 'Ngẫu nhiên') assert.ok(suggestions.every(topic => topic.category === category));
  }
});

test('used topics are excluded and history remains separate by room', () => {
  const store = storage();
  const first = generateTopics({ category: 'Hài hước', count: 1 })[0];
  rememberTopic(store, 'ABC123', first.text);
  assert.deepEqual(readTopicHistory(store, 'ABC123'), [first.text]);
  assert.deepEqual(readTopicHistory(store, 'DEF456'), []);
  assert.ok(generateTopics({ category: 'Hài hước', used: readTopicHistory(store, 'ABC123') })
    .every(topic => topic.text !== first.text));
});

test('topic buttons are available only for opening prompts and never submit the form', () => {
  const snapshot = {
    roomCode: 'ABC123', players: [], orderedPlayerIds: [], turnIndex: 0, totalTurns: 3,
    task: { kind: 'prompt' }
  };
  const prompt = game(snapshot, 'player');
  assert.match(prompt, /id="topic-open" type="button">✨ Gợi ý chủ đề/);
  assert.match(prompt, /id="topic-refresh" type="button">🔄 Gợi ý khác/);
  assert.match(prompt, /id="submit-answer">Gửi câu/);
  assert.ok(prompt.indexOf('id="topic-open"') < prompt.indexOf('id="submit-answer"'));
  assert.doesNotMatch(game({ ...snapshot, task: { kind: 'guess' } }, 'player'), /topic-open/);
});
