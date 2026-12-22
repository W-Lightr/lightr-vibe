import assert from 'node:assert/strict'
import test from 'node:test'
import { checkDraft, checkTag, checkSignedVersion, checkUploads, createManifest } from '../scripts/updater-release.mjs'

const files = [
  'windows-x86_64-lightr-vibe_0.1.6_x64-setup.exe',
  'windows-x86_64-lightr-vibe_0.1.6_x64_en-US.msi',
  'darwin-aarch64-lightr-vibe.app.tar.gz',
  'darwin-x86_64-lightr-vibe.app.tar.gz',
  'linux-x86_64-lightr-vibe_0.1.6_amd64.AppImage',
]
const names = files.flatMap(file => [file, file + '.sig'])

test('require a matching version in the verified trusted comment', () => {
  const prefix = 'untrusted comment: version:0.1.6\r\nsignature\r\ntrusted comment: timestamp:123\t'
  checkSignedVersion(prefix + 'version:0.1.6\r\nproof', '0.1.6')
  for (const field of ['version:0.1.5', 'file:version:0.1.6', '', 'version:0.1.5\tversion:0.1.6']) {
    assert.throws(() => checkSignedVersion(prefix + field, '0.1.6'))
  }
})

test('empty tag builds locally, only stable app version can publish', () => {
  assert.equal(checkTag('', '0.1.6'), false)
  assert.equal(checkTag('v0.1.6', '0.1.6'), true)
  for (const tag of ['v0.1.5', 'latest', 'v0.1.6-beta']) {
    assert.throws(() => checkTag(tag, '0.1.6'))
  }
})

test('reject published, reused or unrelated releases', () => {
  const draft = { draft: true, tag_name: 'v0.1.6', target_commitish: 'abc' }
  checkDraft(draft, 'v0.1.6', 'abc')
  for (const change of [{ draft: false }, { prerelease: true }, { target_commitish: 'def' }, { tag_name: 'latest' }]) {
    assert.throws(() => checkDraft({ ...draft, ...change }, 'v0.1.6', 'abc'))
  }
})

test('match five exact format-specific update targets', () => {
  const result = createManifest('0.1.6', 'notes', names, name => 'sig:' + name)
  const targets = ['windows-x86_64-nsis', 'windows-x86_64-msi', 'darwin-aarch64-app', 'darwin-x86_64-app', 'linux-x86_64-appimage']
  assert.deepEqual(Object.keys(result.platforms).sort(), [...targets].sort())
  targets.forEach((target, index) => {
    assert.deepEqual(result.platforms[target], {
      url: 'https://github.com/W-Lightr/lightr-vibe/releases/download/v0.1.6/' + files[index],
      signature: 'sig:' + files[index],
    })
  })
})

test('reject any missing, ambiguous, or unverifiable update asset', () => {
  for (const file of names) {
    assert.throws(() => createManifest('0.1.6', '', names.filter(name => name !== file), () => 'sig'), /signed installer/)
  }
  assert.throws(() => createManifest('0.1.6', '', [...names, files[0]], () => 'sig'), /signed installer/)
  assert.throws(() => createManifest('0.1.6', '', names, () => { throw new Error('signature mismatch') }), /signature mismatch/)
})

test('missing and truncated uploads prevent publication', () => {
  const remote = [{ name: 'latest.json', state: 'uploaded', size: 128 }]
  checkUploads(remote, [['latest.json', 128]])
  assert.throws(() => checkUploads(remote, [['latest.json', 129]]))
  assert.throws(() => checkUploads(remote, [[files[0], 12]]))
})
