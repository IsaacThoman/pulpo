import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

const rootRequire = createRequire(import.meta.url)

test('Electron packager, osx-sign, and universal resolve plist with working default export', async () => {
  for (const consumer of ['@electron/packager', '@electron/osx-sign', '@electron/universal']) {
    const consumerUrl = import.meta.resolve(consumer)
    await import(consumerUrl)
    const plistUrl = import.meta.resolve('plist', consumerUrl)
    const mod = await import(plistUrl)
    const plist = mod.default
    assert.equal(typeof plist.parse, 'function', `${consumer} default plist.parse`)
    assert.equal(typeof plist.build, 'function', `${consumer} default plist.build`)
    const xml = plist.build({ CFBundleName: 'Pulpo', CFBundleShortVersionString: '1.0.0' })
    assert.deepEqual(plist.parse(xml), { CFBundleName: 'Pulpo', CFBundleShortVersionString: '1.0.0' })
  }
})

test('simple-plist resolves the CommonJS plist wrapper and round-trips XML plists', () => {
  const simplePlist = rootRequire('simple-plist')
  const xml = simplePlist.stringify({ CFBundleIdentifier: 'org.pulpo.app', EnableFeature: true })
  assert.deepEqual(simplePlist.parse(xml), { CFBundleIdentifier: 'org.pulpo.app', EnableFeature: true })
})

test('react-native-svg css-select resolves patched domutils and queries custom ASTs', async () => {
  const svgRequire = createRequire(rootRequire.resolve('react-native-svg/package.json'))
  const cssSelect = (await import(pathToFileURL(svgRequire.resolve('css-select')).href)).default
  const root = {
    tag: 'svg',
    props: {},
    parent: null,
    children: [{ tag: 'path', props: { class: 'accent' }, parent: null, children: [] }],
  }
  root.children[0].parent = root
  const matches = cssSelect('path.accent', root, {
    xmlMode: true,
    adapter: {
      isTag: (node) => typeof node === 'object' && node !== null,
      getParent: (node) => node?.parent ?? null,
      getChildren: (node) => node?.children ?? [],
      getName: (elem) => elem.tag,
      getText: () => '',
      getAttributeValue: (elem, name) => elem.props?.[name] ?? null,
      hasAttrib: (elem, name) => Boolean(elem.props && name in elem.props),
      getSiblings: (node) => node?.parent?.children ?? [node],
      removeSubsets: (nodes) => nodes,
      existsOne: (testFn, elems) => elems.some(testFn),
      findOne: (testFn, elems) => elems.find(testFn) ?? null,
      findAll: (testFn, elems) => elems.flatMap((el) => [
        ...(testFn(el) ? [el] : []),
        ...(el.children ? el.children.filter(testFn) : []),
      ]),
    },
  })
  assert.equal(matches.length, 1)
  assert.equal(matches[0].tag, 'path')
})
