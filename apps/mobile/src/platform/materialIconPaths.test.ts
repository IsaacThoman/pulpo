// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildMaterialIconPaths, materialIconGeometry } from '../../scripts/build-material-icon-paths.mjs';
import { MATERIAL_ICON_PATHS } from './materialIconPaths.generated';

// Metro bundles the drawables; under Node each one resolves to its own path.
createRequire(import.meta.url).extensions['.xml'] = (module, filename) => { module.exports = filename; };
const { materialIcon, materialIconPaths } = await import('./materialIcons');

describe('Android SVG icon paths', () => {
  it('match the bundled drawables', () => {
    // If this fails, run `node scripts/build-material-icon-paths.mjs` in apps/mobile and commit the result.
    expect(readFileSync(join(__dirname, 'materialIconPaths.generated.ts'), 'utf8')).toBe(buildMaterialIconPaths());
  });

  it.each(['plus', 'folder.fill', 'chevron.right', 'doc.on.doc', 'stop.circle', 'ghost', 'bot-off', 'pulpo.frown'])('draw %s from the drawable the Compose icon loads', (name) => {
    const drawable = basename(materialIcon(name) as unknown as string, '.xml');
    expect(materialIconPaths(name)).toBe(MATERIAL_ICON_PATHS[drawable]);
  });

  it('fall back to the info icon like the Compose icon does', () => {
    expect(materialIconPaths('no.such.symbol')).toBe(MATERIAL_ICON_PATHS.info);
    expect(basename(materialIcon('no.such.symbol') as unknown as string)).toBe('info.xml');
  });

  it('keep every path and the viewport of a drawable', () => {
    const geometry = materialIconGeometry(`<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="960" android:viewportHeight="960">
  <path android:fillColor="@android:color/white" android:pathData="M0,0L10,10Z"/>
  <path
      android:fillColor="@android:color/white"
      android:pathData="M5,5L6,6Z"/>
</vector>`);
    expect(geometry).toEqual({ viewBox: '0 0 960 960', paths: ['M0,0L10,10Z', 'M5,5L6,6Z'] });
  });

  it('mark the directional drawables that flip in right-to-left layouts', () => {
    const geometry = materialIconGeometry(`<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="960" android:viewportHeight="960"
    android:autoMirrored="true">
  <path android:fillColor="@android:color/white" android:pathData="M0,0L10,10Z"/>
</vector>`);
    expect(geometry).toEqual({ viewBox: '0 0 960 960', paths: ['M0,0L10,10Z'], autoMirrored: true });
    expect(materialIconPaths('chevron.right').autoMirrored).toBe(true);
    expect(materialIconPaths('plus').autoMirrored).toBeUndefined();
  });
});
