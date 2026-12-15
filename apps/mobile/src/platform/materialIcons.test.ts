import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Metro bundles the drawables; under Node each one resolves to its own path.
createRequire(import.meta.url).extensions['.xml'] = (module, filename) => { module.exports = filename; };
const { materialIcon } = await import('./materialIcons');

const directory = join(__dirname, '../../assets/material');

describe('Android vector icons', () => {
  // Expo UI's Compose vector loader reads only pathData and fillColor, and
  // resolves @android:color/transparent to black. Stroked outlines therefore
  // render as solid filled shapes once tinted.
  it.each(readdirSync(directory).filter((file) => file.endsWith('.xml')))('%s draws with filled paths only', (file) => {
    const xml = readFileSync(join(directory, file), 'utf8');
    expect(xml).not.toMatch(/android:stroke/);
    expect(xml).not.toMatch(/fillColor="@android:color\/transparent"/);
  });

  // An unmapped SF Symbol silently renders as the info icon on Android.
  it.each([
    'person.2', 'person.2.badge.plus', 'person.badge.minus', 'person.crop.circle.badge.minus', 'crown', 'crown.fill',
    'hand.raised', 'gift', 'desktopcomputer', 'shield', 'checkmark.shield.fill', 'arrow.up.arrow.down', 'printer',
    'rectangle.on.rectangle.angled', 'music.note', 'heart', 'hourglass', 'bell.badge', 'phone', 'moon', 'sun.max',
  ])('%s has its own Android icon', (name) => {
    expect(materialIcon(name)).not.toBe(materialIcon('info'));
  });

  // The nearest bundled drawable is not always the Material glyph for the job.
  it.each([
    ['chevron.left', 'chevron_left'], ['chevron.right', 'chevron_right'], ['arrow.left', 'arrow_back'],
    ['gobackward.10', 'replay_10'], ['goforward.10', 'forward_10'],
    ['ellipsis', 'more_vert'], ['ellipsis.circle', 'more_vert'],
    ['plus.square.on.square', 'library_add'], ['doc.on.doc', 'content_copy'],
  ])('%s draws the Material %s glyph', (name, drawable) => {
    expect(materialIcon(name)).toBe(join(directory, `${drawable}.xml`));
  });
});
