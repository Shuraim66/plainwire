import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => ({}));
import { loadTitle, toProfile, uiMessage } from '../src/ui/loadPanel';
import { validateProfile } from '../src/load/profile';

describe('load panel: webview profile coercion and messages', () => {
  it('untrusted profile objects are coerced; bad types fail validation', () => {
    expect(toProfile({ kind: 'ramp', vus: 3, durationSeconds: 5, rampUpSeconds: 2, rps: 0 })).toEqual({ kind: 'ramp', vus: 3, durationSeconds: 5, rampUpSeconds: 2, rps: 0 });
    expect(validateProfile(toProfile({ kind: 'evil', vus: 3, durationSeconds: 5 })!)).toMatch(/--profile/);
    expect(validateProfile(toProfile({ kind: 'fixed', vus: '3', durationSeconds: 5 })!)).toMatch(/--vus/);
    expect(toProfile(null)).toBeUndefined();
  });
  it('messages use panel wording', () => {
    expect(uiMessage('--vus must be 1 to 1000')).toBe('VUs must be 1 to 1000');
    expect(uiMessage('--base-vus must be 0 to --vus')).toBe('Base VUs must be 0 to VUs');
  });
  it('panel title never says undefined (editor posts { type, file } without a name)', () => {
    expect(loadTitle(undefined, [{ file: '/a/api/users/get.json', request: { name: 'Get user' } }], '/a/api/users/get.json')).toBe('Get user');
    expect(loadTitle(undefined, [{ file: '/a/api/users/get.json', request: {} }], '/a/api/users/get.json')).toBe('get');
    expect(loadTitle('orders', [], '/a/api/orders')).toBe('orders');
    expect(loadTitle('', [], '')).toBe('request');
  });
});

import { defaultWsMessage, toWsSettings, wsLoadTarget, wsLoadWarning } from '../src/ui/loadPanel';
import { newRequest } from '../src/model/schema';

describe('load panel: WebSocket mode', () => {
  it('a single WebSocket request is a WebSocket load run; folders and other protocols are not', () => {
    const ws = { ...newRequest('w'), protocol: 'websocket' as const, url: 'ws://localhost:1' };
    expect(wsLoadTarget([{ file: 'a', label: 'a', request: ws }])).toBe(ws);
    expect(wsLoadTarget([{ file: 'a', label: 'a', request: ws }, { file: 'b', label: 'b', request: ws }])).toBeUndefined();
    expect(wsLoadTarget([{ file: 'a', label: 'a', request: { ...ws, protocol: 'socketio' as const } }])).toBeUndefined();
    expect(wsLoadTarget([{ file: 'a', label: 'a', request: newRequest('h') }])).toBeUndefined();
  });
  it('default message: the saved message, else a JSON ping with {{$uuid}}', () => {
    const ws = { ...newRequest('w'), protocol: 'websocket' as const };
    expect(defaultWsMessage({ ...ws, body: { type: 'json', content: ' {"action":"subscribe"} ' } })).toBe('{"action":"subscribe"}');
    expect(defaultWsMessage({ ...ws, body: { type: 'none' } })).toBe('{"type":"ping","id":"{{$uuid}}"}');
  });
  it('settings coercion and connection wording', () => {
    expect(toWsSettings({ message: 'x', sendIntervalMs: 100, expectEcho: true, echoTimeoutMs: 900 })).toEqual({ message: 'x', sendIntervalMs: 100, expectEcho: true, echoTimeoutMs: 900 });
    expect(toWsSettings({ message: 1, sendIntervalMs: 100 })).toBeUndefined();
    expect(toWsSettings(null)).toBeUndefined();
    expect(uiMessage('--vus must be 1 to 1000', true)).toBe('Connections must be 1 to 1000');
    expect(uiMessage('--base-vus must be 0 to --vus', true)).toBe('Base connections must be 0 to connections');
    expect(uiMessage('--rps must be 0 (no limit) to 1000', true)).toBe('Message rate cap must be 0 (no limit) to 1000');
  });
  it('warnings: more than 100 connections; planned rate above the cap', () => {
    expect(wsLoadWarning({ kind: 'fixed', vus: 50, durationSeconds: 10, rps: 0 }, { message: 'x', sendIntervalMs: 1000, expectEcho: false })).toBeUndefined();
    expect(wsLoadWarning({ kind: 'fixed', vus: 101, durationSeconds: 10, rps: 0 }, { message: 'x', sendIntervalMs: 1000, expectEcho: false })).toMatch(/High load: 101 connections/);
    expect(wsLoadWarning({ kind: 'fixed', vus: 50, durationSeconds: 10, rps: 100 }, { message: 'x', sendIntervalMs: 100, expectEcho: false })).toMatch(/ask for 500 msg\/s; the total is capped at 100 msg\/s/);
    expect(wsLoadWarning({ kind: 'fixed', vus: 1000, durationSeconds: 10, rps: 0 }, { message: '', sendIntervalMs: 10, expectEcho: false })).not.toMatch(/msg\/s/);
  });
});
