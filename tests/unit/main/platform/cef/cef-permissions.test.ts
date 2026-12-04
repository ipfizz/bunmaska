import { describe, expect, test } from 'bun:test';
import {
  decideAll,
  mediaRequests,
  promptRequests,
} from '../../../../../src/main/platform/cef/cef-permissions';
import type { NativePermissionRequest } from '../../../../../src/main/platform/native';

const CAMERA = 1 << 2;
const MIC = 1 << 12;
const GEOLOCATION = 1 << 8;
const AR_SESSION = 1 << 0;

describe('promptRequests', () => {
  test("names each permission a prompt asks for as Electron does, camera and mic as one 'media'", () => {
    const requests = promptRequests(
      CAMERA | MIC | GEOLOCATION | AR_SESSION,
      'https://a.example',
      true,
    );
    expect(requests).toEqual([
      {
        permission: 'media',
        requestingUrl: 'https://a.example',
        isMainFrame: true,
        mediaTypes: ['video', 'audio'],
      },
      { permission: 'geolocation', requestingUrl: 'https://a.example', isMainFrame: true },
      { permission: 'unknown', requestingUrl: 'https://a.example', isMainFrame: true },
    ]);
  });
});

describe('mediaRequests', () => {
  test("asks 'media' for devices and 'display-capture' for the screen", () => {
    expect(mediaRequests(1 | 8, 'https://a.example/call', false)).toEqual([
      {
        permission: 'media',
        requestingUrl: 'https://a.example/call',
        isMainFrame: false,
        mediaTypes: ['audio'],
      },
      {
        permission: 'display-capture',
        requestingUrl: 'https://a.example/call',
        isMainFrame: false,
      },
    ]);
  });
});

describe('decideAll', () => {
  const request = (permission: NativePermissionRequest['permission']): NativePermissionRequest => ({
    permission,
    requestingUrl: 'https://a.example',
    isMainFrame: true,
  });

  test("grants when no handler decides, Electron's default, and only when every request is granted", () => {
    const answers: boolean[] = [];
    decideAll(
      [request('notifications')],
      (_r, decide) => decide(undefined),
      (g) => answers.push(g),
    );
    decideAll(
      [request('media'), request('geolocation')],
      (r, decide) => decide(r.permission === 'media'),
      (granted) => answers.push(granted),
    );
    expect(answers).toEqual([true, false]);
  });

  test('answers CEF once, however often a handler calls back', () => {
    const answers: boolean[] = [];
    const decisions: Array<(granted: boolean | undefined) => void> = [];
    decideAll(
      [request('notifications'), request('geolocation')],
      (_r, decide) => decisions.push(decide),
      (granted) => answers.push(granted),
    );
    decisions[0]?.(true);
    decisions[0]?.(true);
    expect(answers).toEqual([]);
    decisions[1]?.(true);
    decisions[1]?.(false);
    expect(answers).toEqual([true]);
  });
});
