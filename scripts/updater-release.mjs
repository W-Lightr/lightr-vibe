import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const repository = 'W-Lightr/lightr-vibe'
const assets = 'release-assets'
const platforms = {
  'windows-x86_64-nsis': '-setup.exe',
  'windows-x86_64-msi': '.msi',
  'darwin-x86_64-app': '.app.tar.gz',
  'darwin-aarch64-app': '.app.tar.gz',
  'linux-x86_64-appimage': '.AppImage',
}

export function checkTag(tag, version) {
  if (!tag) return false
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || tag !== 'v' + version) {
    throw new Error('Expected stable tag v' + version)
  }
  return true
}

export function checkDraft(release, tag, sha) {
  if (!release.draft || release.prerelease || release.tag_name !== tag ||
      release.target_commitish !== sha) {
    throw new Error('Expected a fresh draft for ' + tag + ' at ' + sha)
  }
}

export function createManifest(version, notes, names, verifySignature) {
  const manifest = { version, notes, pub_date: new Date().toISOString(), platforms: {} }
  for (const [target, suffix] of Object.entries(platforms)) {
    const prefix = target.slice(0, target.lastIndexOf('-')) + '-'
    const files = names.filter(name => name.startsWith(prefix) && name.endsWith(suffix))
    if (files.length !== 1 || !names.includes(files[0] + '.sig')) {
      throw new Error('Expected one signed installer for ' + target)
    }
    const name = files[0]
    manifest.platforms[target] = {
      url: 'https://github.com/' + repository + '/releases/download/v' + version + '/' + encodeURIComponent(name),
      signature: verifySignature(name),
    }
  }
  return manifest
}

// Mirror the client's requireSignedVersion policy after minisign has verified the file.
export function checkSignedVersion(decoded, version) {
  const comment = decoded.split(/\r?\n/)[2]
  const fields = comment?.match(/^trusted comment: (.*)$/)?.[1].split('\t')
  const signed = fields?.find(field => field.startsWith('version:'))?.slice('version:'.length)
  if (signed !== version && signed !== 'v' + version) {
    throw new Error('Expected signed updater version ' + version)
  }
}

export function checkUploads(remote, local) {
  for (const [name, size] of local) {
    if (!size || !remote.some(file => file.name === name && file.state === 'uploaded' && file.size === size)) {
      throw new Error('Missing or incomplete upload: ' + name)
    }
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

// Empty stdout selects GitHub's generated notes. Keep Markdown indentation intact.
function releaseNotes(tag, input = '') {
  let notes = input
  if (!notes.trim()) {
    try {
      notes = readFileSync(join('releases', tag + '.md'), 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return ''
      throw error
    }
  }
  return notes.trim() ? notes.replace(/^\uFEFF/, '') : ''
}

function main(command) {
  const { RELEASE_TAG: tag, GITHUB_REPOSITORY, GITHUB_SHA, TAURI_UPDATER_PUBLIC_KEY } = process.env
  const { version } = readJson('src-tauri/tauri.conf.json')
  if (!checkTag(tag, version)) return
  if (GITHUB_REPOSITORY !== repository) throw new Error('Unexpected release repository')
  if (command === 'notes') {
    process.stdout.write(releaseNotes(tag, process.env.RELEASE_NOTES))
    return
  }
  const pubkey = TAURI_UPDATER_PUBLIC_KEY?.trim()
  if (!pubkey) throw new Error('Missing TAURI_UPDATER_PUBLIC_KEY')
  if (command === 'configure') {
    writeFileSync('updater.conf.json', JSON.stringify({
      bundle: { createUpdaterArtifacts: true },
      plugins: { updater: { pubkey } },
    }))
    return
  }

  const draft = readJson('draft.json')
  checkDraft(draft, tag, GITHUB_SHA)
  const names = readdirSync(assets)
  if (command === 'verify') {
    if (readJson(join(assets, 'latest.json')).notes !== (draft.body ?? '')) {
      throw new Error('Release notes changed after latest.json was generated')
    }
    checkUploads(draft.assets, names.map(name => [name, statSync(join(assets, name)).size]))
    return
  }
  if (command !== 'manifest' || draft.assets.length) throw new Error('Expected an empty draft')
  // Tauri wraps both minisign files in base64. Verify the actual binary before publication.
  writeFileSync('updater.pub', Buffer.from(pubkey, 'base64'))
  const manifest = createManifest(version, draft.body ?? '', names, name => {
    const file = join(assets, name)
    const signature = readFileSync(file + '.sig', 'utf8').trim()
    const decoded = Buffer.from(signature, 'base64')
    writeFileSync('installer.minisig', decoded)
    execFileSync('minisign', ['-Vm', file, '-p', 'updater.pub', '-x', 'installer.minisig'])
    checkSignedVersion(decoded.toString('utf8'), version)
    return signature
  })
  writeFileSync(join(assets, 'latest.json'), JSON.stringify(manifest, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2])
