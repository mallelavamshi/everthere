import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const manifest = () => readFileSync(path.resolve(import.meta.dirname, '../android/app/src/main/AndroidManifest.xml'), 'utf8');

describe('AndroidManifest', () => {
  it.each(['POST_NOTIFICATIONS', 'CAMERA', 'RECORD_AUDIO'])('declares the %s permission', (name) => {
    expect(manifest()).toContain(`<uses-permission android:name="android.permission.${name}" />`);
  });


  it('opts out of Android backup (no session tokens or acting tokens copied into cloud backups)', () => {
    const xml = readFileSync(path.resolve(import.meta.dirname, '../android/app/src/main/AndroidManifest.xml'), 'utf8');
    expect(xml).toMatch(/android:allowBackup="false"/);
    expect(xml).not.toMatch(/android:allowBackup="true"/);
  });
});

describe('invite links', () => {
  it('manifest has an autoVerify https filter for /i/', () => {
    const xml = manifest();
    const filter = [...xml.matchAll(/<intent-filter android:autoVerify="true">([\s\S]*?)<\/intent-filter>/g)].map((m) => m[1]!).find((f) => f.includes('/i/'));
    expect(filter).toBeDefined();
    expect(filter).toContain('<action android:name="android.intent.action.VIEW" />');
    expect(filter).toContain('<category android:name="android.intent.category.DEFAULT" />');
    expect(filter).toContain('<category android:name="android.intent.category.BROWSABLE" />');
    expect(filter).toMatch(/<data android:scheme="https" android:host="\$\{appLinkHost\}" android:pathPrefix="\/i\/" \/>/);
  });

  it('the host comes from APP_LINK_HOST and the install referrer library and plugin are wired in', () => {
    const gradle = readFileSync(path.resolve(import.meta.dirname, '../android/app/build.gradle'), 'utf8');
    expect(gradle).toMatch(/manifestPlaceholders\s*=\s*\[appLinkHost: project\.findProperty\('APP_LINK_HOST'\) \?: 'everthere\.invalid'\]/);
    expect(gradle).toContain("com.android.installreferrer:installreferrer:2.2");
    const main = readFileSync(path.resolve(import.meta.dirname, '../android/app/src/main/java/app/everthere/MainActivity.java'), 'utf8');
    expect(main).toMatch(/registerPlugin\(InstallReferrerPlugin\.class\)/);
  });

  it('the install referrer plugin rejects on trouble, resolves null only when unsupported, and settles once', () => {
    const j = readFileSync(path.resolve(import.meta.dirname, '../android/app/src/main/java/app/everthere/InstallReferrerPlugin.java'), 'utf8');
    expect(j).toContain('AtomicBoolean');
    expect(j).toMatch(/FEATURE_NOT_SUPPORTED\) \{\s*settle\(call, settled, null, false\)/);
    expect(j).toContain('call.reject(');
    expect(j).toMatch(/onInstallReferrerServiceDisconnected\(\) \{\s*settle\(call, settled, null, true\)/);
    expect(j).not.toMatch(/Log\.|System\.out|printStackTrace/);
  });
});
