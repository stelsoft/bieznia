import assert from 'node:assert/strict';
import test from 'node:test';
import * as youtube from '../src/youtube.ts';

const scripts: string[] = [];
const last = () => scripts.splice(0).join(' ');
const tell = (message: object) => youtube.receive(JSON.stringify(message));
const at = (id: string, time: number, state = 1) => tell({ kind: 'state', id, state, time, length: 200 });
const [A, B] = ['aaaaaaaaaaa', 'bbbbbbbbbbb'];

test('the player follows the workout, and the workout waits for the player', () => {
  youtube.attach({ injectJavaScript: (script) => scripts.push(script) });
  youtube.play(A, 0);
  assert.equal(last(), '', 'the page is not ready');
  tell({ kind: 'ready' });
  youtube.play(A, 30);
  assert.match(last(), /loadVideoById.*aaaaaaaaaaa.*startSeconds:30/);
  assert.equal(youtube.isBehind(A, 30), true);
  at(B, 100);
  assert.equal(youtube.isBehind(A, 30), true, 'the one before');
  at(A, 29.5);
  assert.equal(youtube.isBehind(A, 30), false);
  youtube.play(A, 31);
  assert.equal(last(), '');
  // Moved by hand in the player.
  at(A, 90);
  youtube.play(A, 32);
  assert.match(last(), /seekTo\(32/);
  youtube.pause();
  youtube.pause();
  assert.equal(last(), 'player.pauseVideo();true');
  youtube.resume();
  assert.equal(last(), '', 'paused in the app');
  youtube.play(A, 32);
  assert.match(last(), /playVideo/);
  at(A, 180, 0);
  assert.equal(youtube.isBehind(A, 200), false, 'ended');
  tell({ kind: 'ready' });
  youtube.play(A, 33);
  assert.match(last(), /loadVideoById.*startSeconds:33/, 'after a reload');
  youtube.attach(null);
});

test('a blocked video tells about it once and lets the stage go on', () => {
  youtube.attach({ injectJavaScript: () => {} });
  tell({ kind: 'ready' });
  youtube.play(B, 0);
  tell({ kind: 'error', code: 150 });
  assert.throws(() => youtube.play(B, 1));
  youtube.play(B, 2);
  assert.equal(youtube.isBehind(B, 2), false);
  youtube.attach(null);
});

test('the list in a link', () => {
  assert.equal(youtube.listOf('https://music.youtube.com/playlist?list=PL4fGSI1p-J_6&si=x'), 'PL4fGSI1p-J_6');
  assert.equal(youtube.listOf('https://music.youtube.com/watch?v=abc&list=PL123'), 'PL123');
  assert.equal(youtube.listOf('https://youtu.be/abc'), null);
});

test('the sample is of the same song', () => {
  const sample = (artist: string, title: string, seconds: number, url = `${artist} ${title} ${seconds}`) => ({ artist, title, seconds, url });
  const best = (name: string, seconds: number, ...samples: youtube.Sample[]) => youtube.bestSample(name, seconds, samples)?.url;
  assert.equal(
    best('Dawid Podsiadło - Małomiasteczkowy', 204, sample('Dawid Podsiadło', 'Trofea', 204), sample('Dawid Podsiadło', 'Małomiasteczkowy (Live)', 234),
      sample('Dawid Podsiadło', 'Małomiasteczkowy', 203)),
    'Dawid Podsiadło Małomiasteczkowy 203',
  );
  assert.equal(best('Xavi - La Diabla', 172, sample('Romeo Santos', 'La Diabla', 172), sample('Xavi', 'La Diabla', 172, '')), undefined);
});
